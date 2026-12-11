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
  kind:
    | 'offer'
    | 'answer'
    | 'ice'
    | 'error'
    | 'relay:c2s'
    | 'relay:s2c'
    | 'relay:track_needed';
  payload: unknown;
  createdAt: number;
}

interface RelayTrackCacheEntry {
  trackId: string;
  totalChunks: number;
  totalBytes: number;
  chunks: Map<number, string>;
  approxBytes: number;
  updatedAt: number;
}

interface RelayGuestUploadEntry {
  uploadId: string;
  totalChunks: number;
  chunks: Map<number, string>;
  approxBytes: number;
  updatedAt: number;
}

interface RtcRoomRecord {
  code: string;
  hostSecret: string;
  createdAt: number;
  lastHeartbeatAt: number;
  hostClockOffsetMs: number;
  locked: boolean;
  guestCount: number;
  maxGuests: number;
  maxFileSizeMb: number;
  trackCount: number;
  hostInbox: SignalEnvelope[];
  guestInboxes: Map<string, SignalEnvelope[]>;
  trackCache: Map<string, RelayTrackCacheEntry>;
  trackRequestCooldown: Map<string, number>;
  guestUploads: Map<string, RelayGuestUploadEntry>;
}

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_TTL_MS = 5 * 60_000;
const MAX_GUESTS = 20;
const MAX_FILE_SIZE_MB = 30;
const MAX_ROOM_CACHE_BYTES = 42 * 1024 * 1024;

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

function pushGuestInbox(room: RtcRoomRecord, guestId: string, env: SignalEnvelope): void {
  const inbox = room.guestInboxes.get(guestId) || [];
  inbox.push(env);
  if (inbox.length > 96) inbox.splice(0, inbox.length - 96);
  room.guestInboxes.set(guestId, inbox);
}

function enforceTrackCacheBudget(room: RtcRoomRecord, preserveTrackId?: string): void {
  let total = 0;
  for (const entry of room.trackCache.values()) {
    total += entry.approxBytes;
  }
  if (total <= MAX_ROOM_CACHE_BYTES) return;

  const sorted = Array.from(room.trackCache.values()).sort((a, b) => a.updatedAt - b.updatedAt);
  for (const entry of sorted) {
    if (total <= MAX_ROOM_CACHE_BYTES) break;
    if (entry.trackId === preserveTrackId && sorted.length > 1) continue;
    room.trackCache.delete(entry.trackId);
    total -= entry.approxBytes;
  }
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
  const getParam = (name: string): string => {
    const qVal = req.query?.[name];
    if (typeof qVal === 'string') return qVal;
    if (Array.isArray(qVal) && typeof qVal[0] === 'string') return qVal[0];
    return parsedUrl.searchParams.get(name) || '';
  };

  const qRoute = getParam('route');
  const qCode = getParam('code');

  // GET /api/health
  if (req.method === 'GET' && (qRoute === 'health' || pathname.endsWith('/api/health'))) {
    res.status(200).json({
      ok: true,
      mode: 'vercel-rtc',
      maxFileSizeMb: MAX_FILE_SIZE_MB,
      maxGuests: MAX_GUESTS,
      serverTime: now,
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

  // GET /api/rtc?route=chunk&code=...&trackId=...&index=...
  if (req.method === 'GET' && qRoute === 'chunk') {
    const code = sanitizeCode(qCode);
    const trackId = getParam('trackId');
    const index = Number(getParam('index'));
    const room = rooms.get(code);
    const entry = room?.trackCache.get(trackId);
    if (!room || !entry || !Number.isInteger(index) || index < 0) {
      res.status(404).json({ error: 'Track chunk not cached yet.' });
      return;
    }
    const dataB64 = entry.chunks.get(index);
    if (typeof dataB64 !== 'string') {
      res.status(404).json({ error: 'Chunk index missing.' });
      return;
    }
    entry.updatedAt = now;
    res.status(200).json({
      ok: true,
      trackId,
      index,
      totalChunks: entry.totalChunks,
      totalBytes: entry.totalBytes,
      dataB64,
    });
    return;
  }

  // GET /api/rtc?route=upload_chunk&code=...&uploadId=...&index=...
  if (req.method === 'GET' && qRoute === 'upload_chunk') {
    const code = sanitizeCode(qCode);
    const uploadId = getParam('uploadId');
    const index = Number(getParam('index'));
    const room = rooms.get(code);
    const upload = room?.guestUploads.get(uploadId);
    if (!room || !upload || !Number.isInteger(index) || index < 0) {
      res.status(404).json({ error: 'Upload chunk not found.' });
      return;
    }
    const dataB64 = upload.chunks.get(index);
    if (typeof dataB64 !== 'string') {
      res.status(404).json({ error: 'Upload chunk index missing.' });
      return;
    }
    if (index === upload.totalChunks - 1) {
      room.guestUploads.delete(uploadId);
    }
    res.status(200).json({
      ok: true,
      uploadId,
      index,
      totalChunks: upload.totalChunks,
      dataB64,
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
      hostClockOffsetMs: 0,
      locked: false,
      guestCount: 1,
      maxGuests: MAX_GUESTS,
      maxFileSizeMb: MAX_FILE_SIZE_MB,
      trackCount: 0,
      hostInbox: [],
      guestInboxes: new Map(),
      trackCache: new Map(),
      trackRequestCooldown: new Map(),
      guestUploads: new Map(),
    };
    rooms.set(code, record);
    res.status(200).json({ ok: true, code, hostSecret, serverTime: Date.now() });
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
    const offset =
      typeof body.hostClockOffsetMs === 'number' && Number.isFinite(body.hostClockOffsetMs)
        ? body.hostClockOffsetMs
        : undefined;

    if (!room) {
      room = {
        code,
        hostSecret,
        createdAt: now,
        lastHeartbeatAt: now,
        hostClockOffsetMs: offset ?? 0,
        locked: Boolean(meta.locked),
        guestCount: Math.max(1, Number(meta.guestCount) || 1),
        maxGuests: MAX_GUESTS,
        maxFileSizeMb: MAX_FILE_SIZE_MB,
        trackCount: Math.max(0, Number(meta.trackCount) || 0),
        hostInbox: [],
        guestInboxes: new Map(),
        trackCache: new Map(),
        trackRequestCooldown: new Map(),
        guestUploads: new Map(),
      };
      rooms.set(code, room);
    } else if (room.hostSecret !== hostSecret) {
      res.status(403).json({ error: 'Invalid host credentials.' });
      return;
    } else {
      room.lastHeartbeatAt = now;
      if (offset !== undefined) room.hostClockOffsetMs = offset;
      if (typeof meta.locked === 'boolean') room.locked = meta.locked;
      if (typeof meta.guestCount === 'number') room.guestCount = meta.guestCount;
      if (typeof meta.trackCount === 'number') room.trackCount = meta.trackCount;
    }

    const messages = room.hostInbox.splice(0, room.hostInbox.length);
    res.status(200).json({ ok: true, messages, serverTime: Date.now() });
    return;
  }

  if (action === 'host:signal') {
    const code = sanitizeCode(body.code);
    const hostSecret = String(body.hostSecret || '');
    const guestId = String(body.guestId || '');
    const kind =
      body.kind === 'answer' ||
      body.kind === 'ice' ||
      body.kind === 'error' ||
      body.kind === 'relay:s2c'
        ? body.kind
        : null;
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
    pushGuestInbox(room, guestId, { guestId, kind, payload: body.payload, createdAt: now });
    res.status(200).json({ ok: true });
    return;
  }

  if (action === 'host:relay_push') {
    const code = sanitizeCode(body.code);
    const hostSecret = String(body.hostSecret || '');
    const room = rooms.get(code);
    if (!room || room.hostSecret !== hostSecret) {
      res.status(403).json({ error: 'Invalid room or host secret.' });
      return;
    }
    room.lastHeartbeatAt = now;
    const items = Array.isArray(body.items) ? body.items : [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as { guestId?: unknown; payload?: unknown };
      const gid = String(obj.guestId || '').slice(0, 64);
      if (!gid) continue;
      pushGuestInbox(room, gid, {
        guestId: gid,
        kind: 'relay:s2c',
        payload: obj.payload,
        createdAt: now,
      });
    }
    res.status(200).json({ ok: true });
    return;
  }

  if (action === 'host:track_chunk') {
    const code = sanitizeCode(body.code);
    const hostSecret = String(body.hostSecret || '');
    const room = rooms.get(code);
    if (!room || room.hostSecret !== hostSecret) {
      res.status(403).json({ error: 'Invalid room or host secret.' });
      return;
    }
    const trackId = String(body.trackId || '').slice(0, 128);
    const chunkIndex = Number(body.chunkIndex);
    const totalChunks = Number(body.totalChunks);
    const totalBytes = Number(body.totalBytes);
    const dataB64 = typeof body.dataB64 === 'string' ? body.dataB64 : '';

    if (
      !trackId ||
      !Number.isInteger(chunkIndex) ||
      !Number.isInteger(totalChunks) ||
      totalChunks <= 0 ||
      chunkIndex < 0 ||
      chunkIndex >= totalChunks ||
      !dataB64
    ) {
      res.status(400).json({ error: 'Invalid track chunk payload.' });
      return;
    }

    room.lastHeartbeatAt = now;
    let entry = room.trackCache.get(trackId);
    if (!entry || entry.totalChunks !== totalChunks || entry.totalBytes !== totalBytes) {
      entry = {
        trackId,
        totalChunks,
        totalBytes,
        chunks: new Map(),
        approxBytes: 0,
        updatedAt: now,
      };
      room.trackCache.set(trackId, entry);
    }
    if (!entry.chunks.has(chunkIndex)) {
      entry.approxBytes += dataB64.length;
    }
    entry.chunks.set(chunkIndex, dataB64);
    entry.updatedAt = now;
    enforceTrackCacheBudget(room, trackId);

    res.status(200).json({
      ok: true,
      uploadedChunks: entry.chunks.size,
      totalChunks: entry.totalChunks,
    });
    return;
  }

  if (action === 'host:track_remove') {
    const code = sanitizeCode(body.code);
    const hostSecret = String(body.hostSecret || '');
    const trackId = String(body.trackId || '');
    const room = rooms.get(code);
    if (room && room.hostSecret === hostSecret && trackId) {
      room.trackCache.delete(trackId);
    }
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
    const candidates = Array.isArray(body.candidates)
      ? body.candidates
      : body.candidate
        ? [body.candidate]
        : [];
    for (const candidate of candidates) {
      room.hostInbox.push({
        guestId,
        kind: 'ice',
        payload: candidate,
        createdAt: now,
      });
    }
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

  if (action === 'relay:send') {
    const code = sanitizeCode(body.code);
    const guestId = String(body.guestId || '').slice(0, 64);
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({
        errorCode: 'ROOM_NOT_FOUND',
        message: `Room "${code}" was not found or has ended.`,
      });
      return;
    }
    if (!guestId || !body.message || typeof body.message !== 'object') {
      res.status(400).json({ error: 'Invalid relay message.' });
      return;
    }
    if (!room.guestInboxes.has(guestId)) {
      room.guestInboxes.set(guestId, []);
    }
    room.hostInbox.push({
      guestId,
      kind: 'relay:c2s',
      payload: body.message,
      createdAt: now,
    });
    res.status(200).json({ ok: true });
    return;
  }

  if (action === 'relay:ping') {
    const code = sanitizeCode(body.code);
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({
        errorCode: 'ROOM_NOT_FOUND',
        message: 'Room not found or has ended.',
      });
      return;
    }
    const recvHostTime = Date.now() - room.hostClockOffsetMs;
    res.status(200).json({
      ok: true,
      pong: {
        type: 'sync:pong',
        seq: Number(body.seq) || 0,
        probeId: String(body.probeId || 'probe').slice(0, 48),
        clientSendTime: Number(body.clientSendTime) || 0,
        serverReceiveTime: recvHostTime,
        serverSendTime: Date.now() - room.hostClockOffsetMs,
      },
    });
    return;
  }

  if (action === 'relay:track_status') {
    const code = sanitizeCode(body.code);
    const guestId = String(body.guestId || 'relay-guest').slice(0, 64);
    const trackId = String(body.trackId || '').slice(0, 128);
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({
        errorCode: 'ROOM_NOT_FOUND',
        message: 'Room not found or has ended.',
      });
      return;
    }
    const entry = room.trackCache.get(trackId);
    const ready = Boolean(entry && entry.chunks.size >= entry.totalChunks && entry.totalChunks > 0);
    if (!ready && body.requestIfMissing !== false) {
      const lastReq = room.trackRequestCooldown.get(trackId) || 0;
      if (now - lastReq > 2500) {
        room.trackRequestCooldown.set(trackId, now);
        room.hostInbox.push({
          guestId,
          kind: 'relay:track_needed',
          payload: { trackId },
          createdAt: now,
        });
      }
    }
    res.status(200).json({
      ok: true,
      ready,
      totalChunks: entry?.totalChunks || 0,
      totalBytes: entry?.totalBytes || 0,
      uploadedChunks: entry?.chunks.size || 0,
    });
    return;
  }

  if (action === 'relay:upload_chunk') {
    const code = sanitizeCode(body.code);
    const uploadId = String(body.uploadId || '').slice(0, 96);
    const chunkIndex = Number(body.chunkIndex);
    const totalChunks = Number(body.totalChunks);
    const dataB64 = typeof body.dataB64 === 'string' ? body.dataB64 : '';
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({ errorCode: 'ROOM_NOT_FOUND', message: 'Room not found.' });
      return;
    }
    if (
      !uploadId ||
      !Number.isInteger(chunkIndex) ||
      !Number.isInteger(totalChunks) ||
      totalChunks <= 0 ||
      chunkIndex < 0 ||
      chunkIndex >= totalChunks ||
      !dataB64
    ) {
      res.status(400).json({ error: 'Invalid upload chunk.' });
      return;
    }
    let entry = room.guestUploads.get(uploadId);
    if (!entry) {
      entry = {
        uploadId,
        totalChunks,
        chunks: new Map(),
        approxBytes: 0,
        updatedAt: now,
      };
      room.guestUploads.set(uploadId, entry);
    }
    if (!entry.chunks.has(chunkIndex)) {
      entry.approxBytes += dataB64.length;
    }
    entry.chunks.set(chunkIndex, dataB64);
    entry.updatedAt = now;
    res.status(200).json({ ok: true, uploadedChunks: entry.chunks.size });
    return;
  }

  res.status(400).json({ error: 'Unknown RTC signaling action.' });
}
