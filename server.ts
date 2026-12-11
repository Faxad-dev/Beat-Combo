import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import multer from 'multer';
import os from 'os';
import path from 'path';
import QRCode from 'qrcode';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { RoomStore, UPLOAD_ROOT, computeSyncQuality } from './server/roomStore.ts';
import {
  assertPathInsideRoot,
  sanitizeCoverDataUrl,
  sanitizeLrc,
  sanitizeRoomCode,
  sanitizeText,
  validateAudioFile,
} from './server/sanitize.ts';
import type { ClientMessage, GuestStatus } from './src/shared/protocol.ts';

function resolvePort(): number {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' && argv[i + 1]) {
      const p = Number(argv[i + 1]);
      if (Number.isFinite(p) && p > 0) return p;
    } else if (argv[i].startsWith('--port=')) {
      const p = Number(argv[i].split('=')[1]);
      if (Number.isFinite(p) && p > 0) return p;
    }
  }
  return Number(process.env.PORT) || 3000;
}

const PORT = resolvePort();
const MAX_FILE_SIZE_MB = Math.min(150, Math.max(5, Number(process.env.MAX_FILE_SIZE_MB) || 30));
const MAX_GUESTS_PER_ROOM = Math.min(100, Math.max(2, Number(process.env.MAX_GUESTS_PER_ROOM) || 20));
const MODE = process.env.SYNCBEAT_MODE === 'cloud' ? 'cloud' : 'local';
const IS_PROD = process.env.NODE_ENV === 'production';

const store = new RoomStore(MAX_GUESTS_PER_ROOM, MAX_FILE_SIZE_MB);

// Simple sliding-window rate limiter (no external dependency needed)
function createRateLimiter(windowMs: number, maxRequests: number) {
  const hits = new Map<string, number[]>();
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((ts) => now - ts < windowMs);
    if (recent.length >= maxRequests) {
      res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
      return;
    }
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 2000) {
      for (const [k, v] of hits.entries()) {
        if (v.length === 0 || now - v[v.length - 1] > windowMs) hits.delete(k);
      }
    }
    next();
  };
}

const app = express();
app.set('trust proxy', MODE === 'cloud' ? 1 : false);
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

const configuredOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    const allowOrigin =
      configuredOrigins.length === 0
        ? '*'
        : configuredOrigins.includes(origin)
          ? origin
          : '';
    if (allowOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowOrigin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-client-id, Range');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
      if (allowOrigin !== '*') {
        res.setHeader('Vary', 'Origin');
      }
    }
  }
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});

const apiLimiter = createRateLimiter(60_000, 240);
const uploadLimiter = createRateLimiter(5 * 60_000, 40);

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    mode: MODE,
    maxFileSizeMb: MAX_FILE_SIZE_MB,
    maxGuests: MAX_GUESTS_PER_ROOM,
  });
});

app.get('/api/rooms/:code/meta', apiLimiter, (req, res) => {
  const code = sanitizeRoomCode(req.params.code);
  const room = store.getRoom(code);
  if (!room) {
    res.status(404).json({
      exists: false,
      error: 'ROOM_NOT_FOUND',
      message: 'Room not found or has ended.',
    });
    return;
  }
  res.json({
    exists: true,
    code: room.code,
    locked: room.settings.locked,
    guestCount: room.guests.size,
    maxGuests: room.maxGuests,
    maxFileSizeMb: room.maxFileSizeMb,
    trackCount: room.queue.length,
  });
});

// Multer storage targeting confined per-room temp folder
const storage = multer.diskStorage({
  destination: (req, _file, cb) => {
    const code = sanitizeRoomCode(req.params.code);
    const room = store.getRoom(code);
    if (!room) {
      cb(new Error('ROOM_NOT_FOUND'), '');
      return;
    }
    try {
      const roomDir = assertPathInsideRoot(UPLOAD_ROOT, path.join(UPLOAD_ROOT, code));
      fs.mkdirSync(roomDir, { recursive: true });
      cb(null, roomDir);
    } catch (err) {
      cb(err as Error, '');
    }
  },
  filename: (_req, file, cb) => {
    const check = validateAudioFile(file.originalname, file.mimetype);
    const id = crypto.randomUUID();
    cb(null, `${id}${check.ext || '.audio'}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_SIZE_MB * 1024 * 1024,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const check = validateAudioFile(file.originalname, file.mimetype);
    if (!check.valid) {
      cb(new Error('UNSUPPORTED_FORMAT'));
      return;
    }
    cb(null, true);
  },
});

app.post('/api/rooms/:code/upload', uploadLimiter, (req, res) => {
  const code = sanitizeRoomCode(req.params.code);
  const room = store.getRoom(code);
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }

  const clientId = typeof req.headers['x-client-id'] === 'string' ? req.headers['x-client-id'] : '';
  const guest = room.guests.get(clientId);
  if (!guest) {
    res.status(401).json({ error: 'Join the room before uploading tracks.' });
    return;
  }
  if (!guest.info.isHost && !room.settings.guestsCanAddSongs) {
    res.status(403).json({ error: 'Only the host can add songs right now.' });
    return;
  }

  upload.single('audio')(req, res, (err) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: `File exceeds ${MAX_FILE_SIZE_MB} MB limit.`,
        });
        return;
      }
      if (err.message === 'UNSUPPORTED_FORMAT') {
        res.status(400).json({
          error: 'Unsupported audio format. Use MP3, M4A/AAC, WAV, OGG, or FLAC.',
        });
        return;
      }
      res.status(400).json({ error: err.message || 'Audio upload failed.' });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: 'No audio file received.' });
      return;
    }

    const fileCheck = validateAudioFile(req.file.originalname, req.file.mimetype);
    const trackId = path.basename(req.file.filename, path.extname(req.file.filename));
    const safeFilePath = assertPathInsideRoot(UPLOAD_ROOT, req.file.path);

    const parsedDuration = Number(req.body?.durationSec);
    const durationSec =
      Number.isFinite(parsedDuration) && parsedDuration > 0 && parsedDuration < 36_000
        ? parsedDuration
        : 0;

    const fallbackTitle = path.basename(req.file.originalname, path.extname(req.file.originalname));
    const title = sanitizeText(req.body?.title, 120, fallbackTitle || 'Untitled Track');
    const artist = sanitizeText(req.body?.artist, 90, 'Unknown Artist');
    const album = sanitizeText(req.body?.album, 90, '');
    const coverDataUrl = sanitizeCoverDataUrl(req.body?.coverDataUrl);
    const lrcContent = sanitizeLrc(req.body?.lrcContent);

    const trackMeta = {
      id: trackId,
      title,
      artist,
      album,
      durationSec,
      fileName: sanitizeText(req.file.originalname, 120, 'track'),
      mimeType: fileCheck.normalizedMime,
      sizeBytes: req.file.size,
      addedBy: guest.info.name,
      addedAt: Date.now(),
      downloadUrl: `/api/tracks/${room.code}/${trackId}`,
      coverDataUrl,
      lrcContent,
      iosWarning: fileCheck.iosWarning,
    };

    store.addTrack(room.code, {
      meta: trackMeta,
      filePath: safeFilePath,
    });

    res.status(201).json({ track: trackMeta });
  });
});

// HTTP Range-capable audio streaming endpoint
app.get('/api/tracks/:roomCode/:trackId', apiLimiter, (req, res) => {
  const roomCode = sanitizeRoomCode(req.params.roomCode);
  const trackId = sanitizeText(req.params.trackId, 64).replace(/[^a-zA-Z0-9-]/g, '');
  if (!roomCode || !trackId) {
    res.status(400).json({ error: 'Invalid track reference.' });
    return;
  }

  const record = store.getTrackFile(roomCode, trackId);
  if (!record) {
    res.status(404).json({ error: 'Track not found or room closed.' });
    return;
  }

  let safePath: string;
  try {
    safePath = assertPathInsideRoot(UPLOAD_ROOT, record.filePath);
  } catch {
    res.status(403).json({ error: 'Forbidden path.' });
    return;
  }

  if (!fs.existsSync(safePath)) {
    res.status(404).json({ error: 'Audio file missing.' });
    return;
  }

  const stat = fs.statSync(safePath);
  const totalSize = stat.size;
  const rangeHeader = req.headers.range;

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', record.meta.mimeType || 'audio/mpeg');
  res.setHeader('Cache-Control', 'public, max-age=3600, immutable');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), totalSize - 1) : totalSize - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
      res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
      return;
    }
    const chunkSize = end - start + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
    res.setHeader('Content-Length', chunkSize);
    fs.createReadStream(safePath, { start, end }).pipe(res);
    return;
  }

  res.status(200);
  res.setHeader('Content-Length', totalSize);
  fs.createReadStream(safePath).pipe(res);
});

const httpServer = http.createServer(app);

// WebSocket synchronization server on /ws
interface SocketSession {
  roomCode: string | null;
  clientId: string | null;
  isAlive: boolean;
  msgTimestamps: number[];
}

const wss = new WebSocketServer({ server: httpServer, path: '/ws', maxPayload: 512 * 1024 });
const sessions = new WeakMap<WebSocket, SocketSession>();

wss.on('connection', (ws) => {
  sessions.set(ws, {
    roomCode: null,
    clientId: null,
    isAlive: true,
    msgTimestamps: [],
  });

  ws.on('pong', () => {
    const s = sessions.get(ws);
    if (s) s.isAlive = true;
  });

  ws.on('message', (raw) => {
    const serverReceiveTime = Date.now();
    const session = sessions.get(ws);
    if (!session) return;

    // WebSocket per-socket rate limit (max 90 messages / sec)
    session.msgTimestamps = session.msgTimestamps.filter((t) => serverReceiveTime - t < 1000);
    if (session.msgTimestamps.length >= 90) {
      store.sendToSocket(ws, {
        type: 'error',
        seq: 0,
        code: 'RATE_LIMITED',
        message: 'Too many messages sent too fast.',
      });
      return;
    }
    session.msgTimestamps.push(serverReceiveTime);

    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw.toString()) as ClientMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    // Fast path for NTP-style clock ping/pong
    if (msg.type === 'sync:ping') {
      store.sendToSocket(ws, {
        type: 'sync:pong',
        seq: msg.seq || 0,
        probeId: sanitizeText(msg.probeId, 48, 'probe'),
        clientSendTime: Number(msg.clientSendTime) || 0,
        serverReceiveTime,
        serverSendTime: Date.now(),
      });
      return;
    }

    if (msg.type === 'room:create') {
      const { room, clientId } = store.createRoom(msg.displayName, ws);
      session.roomCode = room.code;
      session.clientId = clientId;
      store.sendToSocket(ws, {
        type: 'room:welcome',
        seq: room.seq++,
        serverTime: Date.now(),
        clientId,
        room: store.toSnapshot(room),
      });
      return;
    }

    if (msg.type === 'room:join') {
      const code = sanitizeRoomCode(msg.code);
      const result = store.joinRoom(code, msg.displayName, ws, msg.clientId);
      if (!result.ok) {
        store.sendToSocket(ws, {
          type: 'error',
          seq: 0,
          code: result.errorCode,
          message: result.message,
        });
        return;
      }
      session.roomCode = result.room.code;
      session.clientId = result.clientId;
      store.sendToSocket(ws, {
        type: 'room:welcome',
        seq: result.room.seq++,
        serverTime: Date.now(),
        clientId: result.clientId,
        room: store.toSnapshot(result.room),
      });
      store.broadcastState(result.room);
      return;
    }

    // All subsequent commands require an active room session
    if (!session.roomCode || !session.clientId) return;
    const room = store.getRoom(session.roomCode);
    if (!room) return;
    const guest = room.guests.get(session.clientId);
    if (!guest) return;

    if (msg.type === 'room:resync') {
      store.sendToSocket(ws, {
        type: 'room:state',
        seq: room.seq++,
        serverTime: Date.now(),
        room: store.toSnapshot(room),
      });
      return;
    }

    if (msg.type === 'guest:status') {
      const validStatuses = new Set<GuestStatus>([
        'connecting',
        'downloading',
        'decoding',
        'ready',
        'out_of_sync',
        'error',
      ]);
      const nextStatus = validStatuses.has(msg.status) ? msg.status : guest.info.status;
      const progress = Math.min(100, Math.max(0, Math.round(Number(msg.downloadProgress) || 0)));
      const latency = Math.min(5000, Math.max(0, Math.round(Number(msg.latencyMs) || 0)));
      const drift = Math.min(5000, Math.max(-5000, Math.round(Number(msg.driftMs) || 0)));
      const manualOffset = Math.min(500, Math.max(-500, Math.round(Number(msg.manualOffsetMs) || 0)));

      guest.info.status = nextStatus;
      guest.info.downloadProgress = progress;
      guest.info.latencyMs = latency;
      guest.info.driftMs = drift;
      guest.info.manualOffsetMs = manualOffset;
      guest.info.audioUnlocked = Boolean(msg.audioUnlocked);
      guest.info.syncQuality = computeSyncQuality(latency, drift, nextStatus);

      store.broadcastState(room);
      return;
    }

    if (msg.type === 'playback:command') {
      if (!guest.info.isHost && !room.settings.guestsCanControlPlayback) {
        store.sendToSocket(ws, {
          type: 'error',
          seq: room.seq++,
          code: 'UNAUTHORIZED',
          message: 'Host has locked playback controls.',
        });
        return;
      }
      // Debounce rapid play/pause spam (120ms per client)
      const now = Date.now();
      if (now - guest.lastCommandAt < 120) {
        return;
      }
      guest.lastCommandAt = now;
      store.executePlaybackCommand(room, msg.action, {
        trackId: msg.trackId,
        positionSec: msg.positionSec,
        leadTimeMs: msg.leadTimeMs,
      });
      return;
    }

    if (msg.type === 'queue:reorder') {
      if (!guest.info.isHost && !room.settings.guestsCanControlPlayback) return;
      if (!Array.isArray(msg.orderedIds)) return;
      store.reorderQueue(
        room.code,
        msg.orderedIds.map((id) => sanitizeText(id, 64))
      );
      return;
    }

    if (msg.type === 'queue:remove') {
      if (!guest.info.isHost && !room.settings.guestsCanAddSongs) return;
      store.removeTrack(room.code, sanitizeText(msg.trackId, 64));
      return;
    }

    if (msg.type === 'track:set_lrc') {
      if (!guest.info.isHost && !room.settings.guestsCanAddSongs) return;
      const cleanLrc = sanitizeLrc(msg.lrcContent);
      if (cleanLrc) {
        store.setTrackLrc(room.code, sanitizeText(msg.trackId, 64), cleanLrc);
      }
      return;
    }

    if (msg.type === 'room:update_settings') {
      if (!guest.info.isHost) {
        store.sendToSocket(ws, {
          type: 'error',
          seq: room.seq++,
          code: 'UNAUTHORIZED',
          message: 'Only the host can change room settings.',
        });
        return;
      }
      const s = msg.settings || {};
      if (typeof s.guestsCanControlPlayback === 'boolean') {
        room.settings.guestsCanControlPlayback = s.guestsCanControlPlayback;
      }
      if (typeof s.guestsCanAddSongs === 'boolean') {
        room.settings.guestsCanAddSongs = s.guestsCanAddSongs;
      }
      if (typeof s.locked === 'boolean') {
        room.settings.locked = s.locked;
      }
      if (typeof s.shuffle === 'boolean') {
        room.settings.shuffle = s.shuffle;
      }
      if (s.repeat === 'off' || s.repeat === 'all' || s.repeat === 'one') {
        room.settings.repeat = s.repeat;
      }
      if (typeof s.partyMode === 'boolean') {
        room.settings.partyMode = s.partyMode;
      }
      store.broadcastState(room);
      return;
    }

    if (msg.type === 'calibration:beep') {
      if (!guest.info.isHost) return;
      store.toggleCalibrationBeep(room, Boolean(msg.active), msg.bpm);
      return;
    }

    if (msg.type === 'host:action') {
      if (!guest.info.isHost) return;
      if (msg.action === 'kick' && msg.targetGuestId) {
        store.kickGuest(room, sanitizeText(msg.targetGuestId, 64));
      } else if (msg.action === 'transfer_host' && msg.targetGuestId) {
        store.transferHost(room, sanitizeText(msg.targetGuestId, 64));
      } else if (msg.action === 'end_room') {
        store.destroyRoom(room.code, 'Room closed by host.');
      }
    }
  });

  ws.on('close', (code) => {
    const session = sessions.get(ws);
    if (!session || !session.roomCode || !session.clientId) return;
    // Normal intentional close (1000) removes immediately unless replaced; unexpected drop uses 4.5s grace
    store.handleDisconnect(session.roomCode, session.clientId, code === 1000);
  });
});

// Keepalive ping for mobile sockets
const wsHeartbeat = setInterval(() => {
  for (const client of wss.clients) {
    const s = sessions.get(client);
    if (!s) continue;
    if (!s.isAlive) {
      client.terminate();
      continue;
    }
    s.isAlive = false;
    client.ping();
  }
}, 25_000);

wss.on('close', () => clearInterval(wsHeartbeat));

function getLanAddresses(): string[] {
  const nets = os.networkInterfaces();
  const addrs: string[] = [];
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) {
        addrs.push(net.address);
      }
    }
  }
  return addrs;
}

async function startServer() {
  const distDir = path.resolve(process.cwd(), 'dist');
  const useProdStatic = IS_PROD && fs.existsSync(path.join(distDir, 'index.html'));

  if (!useProdStatic) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer, path: '/vite-hmr' },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', async () => {
    console.log(`\nSyncBeat server listening on http://localhost:${PORT} (mode: ${MODE})`);
    console.log(`Limits: max ${MAX_FILE_SIZE_MB} MB/track, max ${MAX_GUESTS_PER_ROOM} devices/room`);

    if (MODE === 'local') {
      const lanIps = getLanAddresses();
      const primaryUrl =
        process.env.PUBLIC_URL ||
        (lanIps.length > 0 ? `http://${lanIps[0]}:${PORT}` : `http://localhost:${PORT}`);
      if (lanIps.length > 0) {
        console.log('LAN URLs (join from phones on same Wi-Fi/hotspot):');
        for (const ip of lanIps) {
          console.log(`  http://${ip}:${PORT}`);
        }
      }
      try {
        const qrAscii = await QRCode.toString(primaryUrl, { type: 'terminal', small: true });
        console.log(`\nScan to open SyncBeat on your phone (${primaryUrl}):\n${qrAscii}`);
      } catch {
        // ignore terminal QR rendering error
      }
    }
  });
}

process.on('SIGINT', () => {
  store.cleanupAll();
  process.exit(0);
});
process.on('SIGTERM', () => {
  store.cleanupAll();
  process.exit(0);
});

startServer().catch((err) => {
  console.error('Failed to start SyncBeat server:', err);
  process.exit(1);
});
