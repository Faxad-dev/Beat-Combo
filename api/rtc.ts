import crypto from 'node:crypto';

interface VercelRequest {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
}

interface VercelResponse {
  status: (code: number) => VercelResponse;
  json: (body: unknown) => void;
  send: (body: string) => void;
  setHeader: (name: string, value: string) => void;
  end: () => void;
}

interface SignalEnvelope {
  guestId: string;
  kind: 'offer' | 'answer' | 'ice' | 'error';
  payload: unknown;
  createdAt: number;
}

interface RtcRoomRecord {
  code: string;
  hostSecret: string;
  createdAt: number;
  lastHeartbeatAt: number;
  locked: boolean;
  guestCount: number;
  maxGuests: number;
  maxFileSizeMb: number;
  trackCount: number;
  hostInbox: SignalEnvelope[];
  guestInboxes: Map<string, SignalEnvelope[]>;
}

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_TTL_MS = 120_000;
const MAX_GUESTS = 20;
const MAX_FILE_SIZE_MB = 30;

const globalState = globalThis as unknown as {
  __syncbeatRtcRooms?: Map<string, RtcRoomRecord>;
};

function getRoomsMap(): Map<string, RtcRoomRecord> {
  if (!globalState.__syncbeatRtcRooms) {
    globalState.__syncbeatRtcRooms = new Map();
  }
  return globalState.__syncbeatRtcRooms;
}

function pruneExpiredRooms(rooms: Map<string, RtcRoomRecord>, now = Date.now()): void {
  for (const [code, room] of rooms.entries()) {
    if (now - room.lastHeartbeatAt > ROOM_TTL_MS) {
      rooms.delete(code);
    }
  }
}

function sanitizeCode(raw: unknown): string {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

function generateRoomCode(existing: Map<string, RtcRoomRecord>): string {
  for (let attempt = 0; attempt < 40; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += ROOM_CODE_ALPHABET[crypto.randomInt(0, ROOM_CODE_ALPHABET.length)];
    }
    if (!existing.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function parseBody(body: unknown): Record<string, unknown> {
  if (!body) return {};
  if (typeof body === 'string') {
    try {
      const parsed = JSON.parse(body);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const rooms = getRoomsMap();
  const now = Date.now();
  pruneExpiredRooms(rooms, now);

  const rawUrl = req.url || '/';
  const parsedUrl = new URL(rawUrl, 'http://localhost');
  const pathname = parsedUrl.pathname || '/';
  const qRoute =
    (typeof req.query?.route === 'string' ? req.query.route : '') ||
    parsedUrl.searchParams.get('route') ||
    '';
  const qCode =
    (typeof req.query?.code === 'string' ? req.query.code : '') ||
    parsedUrl.searchParams.get('code') ||
    '';

  // GET /api/health
  if (req.method === 'GET' && (qRoute === 'health' || pathname.endsWith('/api/health'))) {
    res.status(200).json({
      ok: true,
      mode: 'vercel-rtc',
      maxFileSizeMb: MAX_FILE_SIZE_MB,
      maxGuests: MAX_GUESTS,
    });
    return;
  }

  // GET /api/rooms/:code/meta
  const metaMatch = /\/api\/rooms\/([A-Za-z0-9]+)\/meta\/?$/.exec(pathname);
  if (req.method === 'GET' && (qRoute === 'meta' || metaMatch)) {
    const code = sanitizeCode(qRoute === 'meta' && qCode ? qCode : metaMatch?.[1]);
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({
        exists: false,
        error: 'ROOM_NOT_FOUND',
        message: 'Room not found or host went offline.',
      });
      return;
    }
    res.status(200).json({
      exists: true,
      code: room.code,
      locked: room.locked,
      guestCount: room.guestCount,
      maxGuests: room.maxGuests,
      maxFileSizeMb: room.maxFileSizeMb,
      trackCount: room.trackCount,
    });
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const body = parseBody(req.body);
  const action = String(body.action || '');

  if (action === 'host:register') {
    const requestedCode = sanitizeCode(body.code);
    const code =
      requestedCode.length === 6 && !rooms.has(requestedCode)
        ? requestedCode
        : generateRoomCode(rooms);
    const hostSecret = crypto.randomUUID();
    const record: RtcRoomRecord = {
      code,
      hostSecret,
      createdAt: now,
      lastHeartbeatAt: now,
      locked: false,
      guestCount: 1,
      maxGuests: MAX_GUESTS,
      maxFileSizeMb: MAX_FILE_SIZE_MB,
      trackCount: 0,
      hostInbox: [],
      guestInboxes: new Map(),
    };
    rooms.set(code, record);
    res.status(200).json({ ok: true, code, hostSecret });
    return;
  }

  if (action === 'host:poll') {
    const code = sanitizeCode(body.code);
    const hostSecret = String(body.hostSecret || '');
    if (code.length !== 6 || !hostSecret) {
      res.status(400).json({ error: 'Missing room code or host secret.' });
      return;
    }

    let room = rooms.get(code);
    const meta = (body.meta && typeof body.meta === 'object' ? body.meta : {}) as Record<
      string,
      unknown
    >;

    if (!room) {
      // Auto-recover room registration after a serverless cold start
      room = {
        code,
        hostSecret,
        createdAt: now,
        lastHeartbeatAt: now,
        locked: Boolean(meta.locked),
        guestCount: Math.max(1, Number(meta.guestCount) || 1),
        maxGuests: MAX_GUESTS,
        maxFileSizeMb: MAX_FILE_SIZE_MB,
        trackCount: Math.max(0, Number(meta.trackCount) || 0),
        hostInbox: [],
        guestInboxes: new Map(),
      };
      rooms.set(code, room);
    } else if (room.hostSecret !== hostSecret) {
      res.status(403).json({ error: 'Invalid host credentials.' });
      return;
    } else {
      room.lastHeartbeatAt = now;
      if (typeof meta.locked === 'boolean') room.locked = meta.locked;
      if (typeof meta.guestCount === 'number') room.guestCount = meta.guestCount;
      if (typeof meta.trackCount === 'number') room.trackCount = meta.trackCount;
    }

    const messages = room.hostInbox.splice(0, room.hostInbox.length);
    res.status(200).json({ ok: true, messages });
    return;
  }

  if (action === 'host:signal') {
    const code = sanitizeCode(body.code);
    const hostSecret = String(body.hostSecret || '');
    const guestId = String(body.guestId || '');
    const kind = body.kind === 'answer' || body.kind === 'ice' || body.kind === 'error' ? body.kind : null;
    const room = rooms.get(code);

    if (!room || room.hostSecret !== hostSecret) {
      res.status(403).json({ error: 'Invalid room or host secret.' });
      return;
    }
    if (!guestId || !kind) {
      res.status(400).json({ error: 'Invalid signal target.' });
      return;
    }

    room.lastHeartbeatAt = now;
    const inbox = room.guestInboxes.get(guestId) || [];
    inbox.push({ guestId, kind, payload: body.payload, createdAt: now });
    if (inbox.length > 64) inbox.splice(0, inbox.length - 64);
    room.guestInboxes.set(guestId, inbox);
    res.status(200).json({ ok: true });
    return;
  }

  if (action === 'host:close') {
    const code = sanitizeCode(body.code);
    const hostSecret = String(body.hostSecret || '');
    const room = rooms.get(code);
    if (room && room.hostSecret === hostSecret) {
      rooms.delete(code);
    }
    res.status(200).json({ ok: true });
    return;
  }

  if (action === 'guest:offer') {
    const code = sanitizeCode(body.code);
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({
        errorCode: 'ROOM_NOT_FOUND',
        message: `Room "${code}" was not found or has ended.`,
      });
      return;
    }
    if (room.locked) {
      res.status(403).json({
        errorCode: 'ROOM_LOCKED',
        message: 'This room is locked by the host.',
      });
      return;
    }
    if (room.guestCount >= room.maxGuests) {
      res.status(403).json({
        errorCode: 'ROOM_FULL',
        message: `Room is full (max ${room.maxGuests} devices).`,
      });
      return;
    }

    const guestId = String(body.guestId || crypto.randomUUID()).slice(0, 64);
    if (!room.guestInboxes.has(guestId)) {
      room.guestInboxes.set(guestId, []);
    }
    room.hostInbox.push({
      guestId,
      kind: 'offer',
      payload: body.offer,
      createdAt: now,
    });
    res.status(200).json({ ok: true, guestId });
    return;
  }

  if (action === 'guest:ice') {
    const code = sanitizeCode(body.code);
    const guestId = String(body.guestId || '').slice(0, 64);
    const room = rooms.get(code);
    if (!room || !guestId) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    room.hostInbox.push({
      guestId,
      kind: 'ice',
      payload: body.candidate,
      createdAt: now,
    });
    res.status(200).json({ ok: true });
    return;
  }

  if (action === 'guest:poll') {
    const code = sanitizeCode(body.code);
    const guestId = String(body.guestId || '').slice(0, 64);
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({
        errorCode: 'ROOM_NOT_FOUND',
        message: 'Room not found or has ended.',
      });
      return;
    }
    const inbox = room.guestInboxes.get(guestId);
    const messages = inbox ? inbox.splice(0, inbox.length) : [];
    res.status(200).json({ ok: true, messages });
    return;
  }

  res.status(400).json({ error: 'Unknown RTC signaling action.' });
}
