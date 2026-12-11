import type {
  ClientMessage,
  ClientMessagePayload,
  GuestInfo,
  GuestStatus,
  PlaybackState,
  RoomSettings,
  RoomSnapshot,
  ServerMessage,
  SyncQuality,
  TrackMetadata,
} from '../shared/protocol.ts';

const RTC_CONFIG: RTCConfiguration = {
  iceCandidatePoolSize: 2,
  iceServers: [
    {
      urls: [
        'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302',
        'stun:stun.cloudflare.com:3478',
      ],
    },
  ],
};

const CHUNK_BYTES = 16 * 1024; // 16 KB SCTP-safe chunk size across Chrome & iOS Safari
const MAX_BUFFERED_BYTES = 128 * 1024;
const RELAY_CHUNK_BYTES = 350 * 1024; // 350 KB raw -> ~467 KB base64 JSON (< 4.5 MB Vercel limit)

function computeSyncQuality(latencyMs: number, driftMs: number, status: GuestStatus): SyncQuality {
  if (status === 'error' || status === 'out_of_sync') return 'poor';
  const absDrift = Math.abs(driftMs);
  if (absDrift > 100 || latencyMs > 180) return 'poor';
  if (absDrift > 30 || latencyMs > 85) return 'fair';
  return 'good';
}

function sanitizeTextClient(input: unknown, maxLen: number, fallback = ''): string {
  const str = typeof input === 'string' ? input : '';
  const cleaned = str.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
  return cleaned || fallback;
}

function sanitizeLrcClient(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  const cleaned = input.replace(/\u0000/g, '').trim().slice(0, 80_000);
  return cleaned || undefined;
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const sliceSize = 4096;
  for (let i = 0; i < bytes.byteLength; i += sliceSize) {
    const slice = bytes.subarray(i, Math.min(bytes.byteLength, i + sliceSize));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function waitForIceGathering(pc: RTCPeerConnection, maxWaitMs = 1100): Promise<void> {
  if (pc.iceGatheringState === 'complete') return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      pc.removeEventListener('icegatheringstatechange', onState);
      resolve();
    }, maxWaitMs);
    const onState = () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', onState);
        resolve();
      }
    };
    pc.addEventListener('icegatheringstatechange', onState);
  });
}

async function sendChunkedArrayBuffer(
  dc: RTCDataChannel,
  startMsg: Record<string, unknown>,
  endMsg: Record<string, unknown>,
  buffer: ArrayBuffer
): Promise<void> {
  if (dc.readyState !== 'open') {
    throw new Error('Audio DataChannel closed during transfer.');
  }
  dc.send(JSON.stringify(startMsg));

  const view = new Uint8Array(buffer);
  let sentSinceYield = 0;
  for (let offset = 0; offset < view.byteLength; offset += CHUNK_BYTES) {
    if (dc.readyState !== 'open') {
      throw new Error('Audio DataChannel closed during transfer.');
    }
    if (dc.bufferedAmount > MAX_BUFFERED_BYTES) {
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          dc.removeEventListener('bufferedamountlow', finish);
          dc.removeEventListener('close', finish);
          resolve();
        };
        dc.bufferedAmountLowThreshold = MAX_BUFFERED_BYTES / 2;
        dc.addEventListener('bufferedamountlow', finish);
        dc.addEventListener('close', finish);
        setTimeout(finish, 80);
      });
    }
    const slice = buffer.slice(offset, Math.min(view.byteLength, offset + CHUNK_BYTES));
    dc.send(slice);
    sentSinceYield++;
    // Periodically yield so WebRTC keepalives and UI rendering stay responsive on mobile/desktop
    if (sentSinceYield >= 12) {
      sentSinceYield = 0;
      await new Promise<void>((resolve) => setTimeout(resolve, 4));
    }
  }

  if (dc.readyState === 'open') {
    dc.send(JSON.stringify(endMsg));
  }
}

async function toArrayBuffer(data: unknown): Promise<ArrayBuffer | null> {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    const copy = new Uint8Array(data.byteLength);
    copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    return copy.buffer;
  }
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return await data.arrayBuffer();
  }
  return null;
}

interface PeerSlot {
  guestId: string;
  clientId: string | null;
  isRelay: boolean;
  lastSeenAt: number;
  pc: RTCPeerConnection | null;
  controlDc: RTCDataChannel | null;
  audioDc: RTCDataChannel | null;
  pendingIce: RTCIceCandidateInit[];
  audioSendChain: Promise<void>;
  incomingUpload: {
    meta: TrackMetadata;
    chunks: ArrayBuffer[];
    receivedBytes: number;
  } | null;
}

interface HostGuestEntry {
  info: GuestInfo;
  peerGuestId: string | null;
  lastCommandAt: number;
}

interface RelayUploadCompleteMsg {
  type: 'relay:upload_complete';
  seq?: number;
  uploadId: string;
  totalChunks: number;
  meta: Omit<TrackMetadata, 'id' | 'addedBy' | 'addedAt' | 'downloadUrl'>;
}

export class WebRtcHostEngine {
  private code = '';
  private hostSecret = '';
  private hostClientId = makeUuid();
  private seq = 1;
  private createdAt = Date.now();
  private maxGuests = 20;
  private maxFileSizeMb = 30;

  private guests = new Map<string, HostGuestEntry>();
  private queue: TrackMetadata[] = [];
  private audioFiles = new Map<string, ArrayBuffer>();
  private playback: PlaybackState = {
    status: 'stopped',
    trackId: null,
    serverStartTime: Date.now(),
    positionSec: 0,
    commandSeq: 0,
  };
  private settings: RoomSettings = {
    guestsCanControlPlayback: false,
    guestsCanAddSongs: false,
    locked: false,
    shuffle: false,
    repeat: 'all',
    partyMode: false,
    calibrationActive: false,
    calibrationBpm: 120,
  };

  private peers = new Map<string, PeerSlot>();
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private advanceTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private outSeq = 1;

  // Clock offset relative to Vercel serverless clock for fast relay:ping responses
  private clockSamples: Array<{ rtt: number; offset: number }> = [];
  private hostClockOffsetMs = 0;

  // Queued relay outbox & track uploads so Lambda concurrency stays sequential
  private relayOutbox: Array<{ guestId: string; payload: ServerMessage }> = [];
  private relayFlushScheduled = false;
  private relayPushChain: Promise<void> = Promise.resolve();
  private relayUploadChain: Promise<void> = Promise.resolve();
  private relayLastTrackPushAt = new Map<string, number>();
  private statusBroadcastTimer: ReturnType<typeof setTimeout> | null = null;

  private onServerMessage: (msg: ServerMessage) => void;
  private onFatalError: (code: string, message: string) => void;

  constructor(
    displayName: string,
    onServerMessage: (msg: ServerMessage) => void,
    onFatalError: (code: string, message: string) => void
  ) {
    this.onServerMessage = onServerMessage;
    this.onFatalError = onFatalError;

    const cleanName = sanitizeTextClient(displayName, 24, 'Host');
    this.guests.set(this.hostClientId, {
      info: {
        id: this.hostClientId,
        name: cleanName,
        isHost: true,
        joinedAt: Date.now(),
        status: 'ready',
        downloadProgress: 100,
        latencyMs: 0,
        driftMs: 0,
        syncQuality: 'good',
        manualOffsetMs: 0,
        audioUnlocked: true,
      },
      peerGuestId: null,
      lastCommandAt: 0,
    });
  }

  private recordServerTimeSample(t0: number, t1: number, serverTime?: number): void {
    if (typeof serverTime !== 'number' || !Number.isFinite(serverTime)) return;
    const rtt = Math.max(0, t1 - t0);
    if (rtt > 1500) return;
    const offset = serverTime - (t0 + rtt / 2);
    this.clockSamples.push({ rtt, offset });
    if (this.clockSamples.length > 10) {
      this.clockSamples.shift();
    }
    const sorted = [...this.clockSamples].sort((a, b) => a.rtt - b.rtt);
    const keep = sorted.slice(0, Math.min(4, sorted.length));
    const mids = keep.map((s) => s.offset).sort((a, b) => a - b);
    const mid = mids[Math.floor(mids.length / 2)];
    if (typeof mid === 'number' && Number.isFinite(mid)) {
      this.hostClockOffsetMs = Math.round(mid);
    }
  }

  async start(): Promise<void> {
    try {
      const t0 = Date.now();
      const res = await fetch('/api/rtc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'host:register' }),
      });
      const t1 = Date.now();
      const data = (await res.json()) as {
        ok?: boolean;
        code?: string;
        hostSecret?: string;
        serverTime?: number;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.code || !data.hostSecret) {
        throw new Error(data.error || 'Could not register room on Vercel.');
      }
      if (this.disposed) return;

      this.recordServerTimeSample(t0, t1, data.serverTime);
      this.code = data.code;
      this.hostSecret = data.hostSecret;

      this.onServerMessage({
        type: 'room:welcome',
        seq: this.seq++,
        serverTime: Date.now(),
        clientId: this.hostClientId,
        room: this.toSnapshot(),
      });

      this.schedulePoll(250);
    } catch (err) {
      this.onFatalError(
        'RTC_INIT_FAILED',
        err instanceof Error ? err.message : 'Failed to initialize room on Vercel.'
      );
    }
  }

  getRoomCode(): string {
    return this.code;
  }

  getClientId(): string {
    return this.hostClientId;
  }

  getTrackBuffer(trackId: string): ArrayBuffer | null {
    return this.audioFiles.get(trackId) || null;
  }

  addLocalTrack(
    metaInput: Omit<TrackMetadata, 'id' | 'addedBy' | 'addedAt' | 'downloadUrl'>,
    buffer: ArrayBuffer
  ): TrackMetadata {
    const hostGuest = this.guests.get(this.hostClientId);
    return this.addTrackForUser(hostGuest?.info.name || 'Host', metaInput, buffer);
  }

  private addTrackForUser(
    addedBy: string,
    metaInput: Omit<TrackMetadata, 'id' | 'addedBy' | 'addedAt' | 'downloadUrl'>,
    buffer: ArrayBuffer
  ): TrackMetadata {
    const trackId = makeUuid();
    const meta: TrackMetadata = {
      ...metaInput,
      id: trackId,
      addedBy,
      addedAt: Date.now(),
      downloadUrl: `rtc://${this.code}/${trackId}`,
    };
    this.audioFiles.set(trackId, buffer);
    this.queue.push(meta);
    if (!this.playback.trackId) {
      this.playback.trackId = meta.id;
      this.playback.positionSec = 0;
      this.playback.status = 'stopped';
    }
    this.broadcastState();
    return meta;
  }

  sendFromHost(payload: ClientMessagePayload): void {
    const msg = { ...payload, seq: this.outSeq++ } as ClientMessage;
    this.handleClientMessage(this.hostClientId, msg);
  }

  private hasActiveRelayPeers(): boolean {
    for (const slot of this.peers.values()) {
      if (slot.isRelay) return true;
    }
    return false;
  }

  private schedulePoll(delayMs = 750): void {
    if (this.disposed) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => void this.pollSignals(), delayMs);
  }

  private async pollSignals(): Promise<void> {
    if (this.disposed || !this.code || !this.hostSecret) return;
    try {
      // Prune stale relay peers that silently closed their browser tab (> 35s without heartbeat/status)
      const now = Date.now();
      for (const slot of Array.from(this.peers.values())) {
        if (slot.isRelay && now - slot.lastSeenAt > 35_000) {
          this.cleanupPeer(slot.guestId);
        }
      }

      const t0 = Date.now();
      const res = await fetch('/api/rtc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'host:poll',
          code: this.code,
          hostSecret: this.hostSecret,
          hostClockOffsetMs: this.hostClockOffsetMs,
          meta: {
            locked: this.settings.locked,
            guestCount: this.guests.size,
            trackCount: this.queue.length,
          },
        }),
      });
      const t1 = Date.now();
      if (res.ok) {
        const data = (await res.json()) as {
          serverTime?: number;
          messages?: Array<{ guestId: string; kind: string; payload: unknown }>;
        };
        this.recordServerTimeSample(t0, t1, data.serverTime);
        if (Array.isArray(data.messages)) {
          for (const item of data.messages) {
            await this.handleSignalEnvelope(item);
          }
        }
      }
    } catch {
      // transient poll error; retry on next cycle
    } finally {
      this.schedulePoll(this.hasActiveRelayPeers() ? 550 : 750);
    }
  }

  private async sendHostSignal(
    guestId: string,
    kind: 'answer' | 'ice' | 'error',
    payload: unknown
  ): Promise<void> {
    if (this.disposed) return;
    try {
      await fetch('/api/rtc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'host:signal',
          code: this.code,
          hostSecret: this.hostSecret,
          guestId,
          kind,
          payload,
        }),
      });
    } catch {
      // ignore transient signal error
    }
  }

  private queueRelayOutbox(guestId: string, payload: ServerMessage): void {
    this.relayOutbox.push({ guestId, payload });
    if (this.relayFlushScheduled) return;
    this.relayFlushScheduled = true;
    queueMicrotask(() => {
      this.relayFlushScheduled = false;
      const batch = this.relayOutbox.splice(0, this.relayOutbox.length);
      if (batch.length === 0 || this.disposed || !this.code || !this.hostSecret) return;
      this.relayPushChain = this.relayPushChain
        .then(async () => {
          if (this.disposed) return;
          await fetch('/api/rtc', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'host:relay_push',
              code: this.code,
              hostSecret: this.hostSecret,
              items: batch,
            }),
          });
        })
        .catch(() => {});
    });
  }

  private queueTrackRelayUpload(trackId: string): void {
    const now = Date.now();
    const lastPush = this.relayLastTrackPushAt.get(trackId) || 0;
    if (now - lastPush < 2500) return;

    const buffer = this.audioFiles.get(trackId);
    if (!buffer) return;

    this.relayLastTrackPushAt.set(trackId, now);
    this.relayUploadChain = this.relayUploadChain
      .then(async () => {
        if (this.disposed) return;
        const totalBytes = buffer.byteLength;
        const totalChunks = Math.max(1, Math.ceil(totalBytes / RELAY_CHUNK_BYTES));
        for (let i = 0; i < totalChunks; i++) {
          if (this.disposed) return;
          const start = i * RELAY_CHUNK_BYTES;
          const end = Math.min(totalBytes, start + RELAY_CHUNK_BYTES);
          const slice = buffer.slice(start, end);
          const dataB64 = arrayBufferToBase64(slice);
          await fetch('/api/rtc', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'host:track_chunk',
              code: this.code,
              hostSecret: this.hostSecret,
              trackId,
              chunkIndex: i,
              totalChunks,
              totalBytes,
              dataB64,
            }),
          });
        }
      })
      .catch(() => {});
  }

  private async handleSignalEnvelope(env: {
    guestId: string;
    kind: string;
    payload: unknown;
  }): Promise<void> {
    if (env.kind === 'relay:track_needed') {
      const p = env.payload as { trackId?: string };
      if (p?.trackId) {
        this.queueTrackRelayUpload(p.trackId);
      }
      return;
    }

    if (env.kind === 'relay:c2s') {
      let slot = this.peers.get(env.guestId);
      if (!slot) {
        slot = {
          guestId: env.guestId,
          clientId: null,
          isRelay: true,
          lastSeenAt: Date.now(),
          pc: null,
          controlDc: null,
          audioDc: null,
          pendingIce: [],
          audioSendChain: Promise.resolve(),
          incomingUpload: null,
        };
        this.peers.set(env.guestId, slot);
      } else {
        slot.isRelay = true;
        slot.lastSeenAt = Date.now();
        if (slot.pc) {
          slot.pc.onconnectionstatechange = null;
          try {
            slot.pc.close();
          } catch {
            // ignore
          }
          slot.pc = null;
          slot.controlDc = null;
          slot.audioDc = null;
        }
      }

      const rawMsg = env.payload as ClientMessage | RelayUploadCompleteMsg;
      if (rawMsg && rawMsg.type === 'relay:upload_complete') {
        void this.handleRelayGuestUpload(slot, rawMsg);
        return;
      }
      this.handlePeerControlMessage(slot, rawMsg);
      return;
    }

    if (env.kind === 'offer') {
      const existing = this.peers.get(env.guestId);
      if (existing?.pc) {
        existing.pc.onconnectionstatechange = null;
        try {
          existing.pc.close();
        } catch {
          // ignore
        }
        this.peers.delete(env.guestId);
      }

      const pc = new RTCPeerConnection(RTC_CONFIG);
      const slot: PeerSlot = {
        guestId: env.guestId,
        clientId: existing?.clientId || null,
        isRelay: false,
        lastSeenAt: Date.now(),
        pc,
        controlDc: null,
        audioDc: null,
        pendingIce: [],
        audioSendChain: Promise.resolve(),
        incomingUpload: null,
      };
      this.peers.set(env.guestId, slot);

      pc.onicecandidate = (e) => {
        if (e.candidate && !slot.isRelay) {
          void this.sendHostSignal(env.guestId, 'ice', e.candidate.toJSON());
        }
      };

      pc.onconnectionstatechange = () => {
        if (slot.isRelay) return;
        if (
          pc.connectionState === 'failed' ||
          pc.connectionState === 'closed' ||
          pc.connectionState === 'disconnected'
        ) {
          if (pc.connectionState === 'disconnected') {
            setTimeout(() => {
              if (
                !slot.isRelay &&
                (pc.connectionState === 'disconnected' || pc.connectionState === 'failed')
              ) {
                this.cleanupPeer(env.guestId);
              }
            }, 4500);
          } else {
            // Do not immediately delete if peer hasn't joined yet — it may switch to relay
            if (slot.clientId) {
              this.cleanupPeer(env.guestId);
            }
          }
        }
      };

      pc.ondatachannel = (event) => {
        const dc = event.channel;
        if (dc.label === 'control') {
          slot.controlDc = dc;
          dc.onmessage = (msgEvt) => {
            if (typeof msgEvt.data !== 'string') return;
            try {
              const clientMsg = JSON.parse(msgEvt.data) as ClientMessage;
              this.handlePeerControlMessage(slot, clientMsg);
            } catch {
              // ignore malformed JSON
            }
          };
          dc.onclose = () => {
            if (!slot.isRelay && slot.clientId) {
              this.cleanupPeer(env.guestId);
            }
          };
        } else if (dc.label === 'audio') {
          dc.binaryType = 'arraybuffer';
          slot.audioDc = dc;
          dc.onmessage = (msgEvt) => {
            void this.handlePeerAudioMessage(slot, msgEvt.data);
          };
        }
      };

      await pc.setRemoteDescription(
        new RTCSessionDescription(env.payload as RTCSessionDescriptionInit)
      );
      for (const cand of slot.pendingIce.splice(0)) {
        await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      }

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await waitForIceGathering(pc, 700);

      await this.sendHostSignal(env.guestId, 'answer', pc.localDescription?.toJSON() || answer);
      return;
    }

    if (env.kind === 'ice') {
      const slot = this.peers.get(env.guestId);
      if (!slot || !slot.pc || slot.isRelay) return;
      const cand = env.payload as RTCIceCandidateInit;
      if (slot.pc.remoteDescription) {
        await slot.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      } else {
        slot.pendingIce.push(cand);
      }
    }
  }

  private async handleRelayGuestUpload(
    slot: PeerSlot,
    msg: RelayUploadCompleteMsg
  ): Promise<void> {
    if (!slot.clientId) return;
    const guest = this.guests.get(slot.clientId);
    if (!guest || (!guest.info.isHost && !this.settings.guestsCanAddSongs)) return;

    try {
      const parts: Uint8Array[] = [];
      let totalLen = 0;
      for (let i = 0; i < msg.totalChunks; i++) {
        slot.lastSeenAt = Date.now();
        let chunkDataB64: string | undefined;
        for (let attempt = 0; attempt < 3; attempt++) {
          const res = await fetch(
            `/api/rtc?route=upload_chunk&code=${encodeURIComponent(this.code)}&uploadId=${encodeURIComponent(msg.uploadId)}&index=${i}`
          );
          if (res.ok) {
            const data = (await res.json()) as { dataB64?: string };
            if (data.dataB64) {
              chunkDataB64 = data.dataB64;
              break;
            }
          }
          await new Promise((r) => setTimeout(r, 300));
        }
        if (!chunkDataB64) throw new Error('Missing chunk data.');
        const bytes = base64ToUint8Array(chunkDataB64);
        parts.push(bytes);
        totalLen += bytes.byteLength;
      }
      const merged = new Uint8Array(totalLen);
      let offset = 0;
      for (const p of parts) {
        merged.set(p, offset);
        offset += p.byteLength;
      }
      slot.lastSeenAt = Date.now();
      this.addTrackForUser(guest.info.name, msg.meta, merged.buffer);
    } catch {
      // ignore failed relay upload
    }
  }

  private cleanupPeer(peerGuestId: string): void {
    const slot = this.peers.get(peerGuestId);
    if (!slot) return;
    this.peers.delete(peerGuestId);
    if (slot.pc) {
      slot.pc.onconnectionstatechange = null;
      try {
        slot.pc.close();
      } catch {
        // ignore
      }
    }
    if (slot.clientId && this.guests.has(slot.clientId)) {
      this.guests.delete(slot.clientId);
      this.broadcastState();
    }
  }

  private sendToPeer(slot: PeerSlot, msg: ServerMessage): void {
    if (slot.isRelay) {
      this.queueRelayOutbox(slot.guestId, msg);
      return;
    }
    if (!slot.controlDc || slot.controlDc.readyState !== 'open') return;
    try {
      slot.controlDc.send(JSON.stringify(msg));
    } catch {
      // ignore
    }
  }

  private handlePeerControlMessage(slot: PeerSlot, msg: ClientMessage): void {
    slot.lastSeenAt = Date.now();
    if (msg.type === 'sync:ping') {
      const serverReceiveTime = Date.now();
      this.sendToPeer(slot, {
        type: 'sync:pong',
        seq: msg.seq || 0,
        probeId: sanitizeTextClient(msg.probeId, 48, 'probe'),
        clientSendTime: Number(msg.clientSendTime) || 0,
        serverReceiveTime,
        serverSendTime: Date.now(),
      });
      return;
    }

    if (msg.type === 'room:join') {
      if (this.settings.locked && (!msg.clientId || !this.guests.has(msg.clientId))) {
        this.sendToPeer(slot, {
          type: 'error',
          seq: 0,
          code: 'ROOM_LOCKED',
          message: 'This room is locked by the host.',
        });
        return;
      }
      if (this.guests.size >= this.maxGuests && (!msg.clientId || !this.guests.has(msg.clientId))) {
        this.sendToPeer(slot, {
          type: 'error',
          seq: 0,
          code: 'ROOM_FULL',
          message: `Room is full (max ${this.maxGuests} devices).`,
        });
        return;
      }

      const existingGuest = msg.clientId ? this.guests.get(msg.clientId) : undefined;
      const clientId = msg.clientId && existingGuest ? msg.clientId : makeUuid();

      if (existingGuest) {
        existingGuest.peerGuestId = slot.guestId;
        existingGuest.info.status = 'connecting';
      } else {
        const baseName = sanitizeTextClient(msg.displayName, 24, 'Guest');
        const uniqueName = this.deduplicateName(baseName);
        this.guests.set(clientId, {
          info: {
            id: clientId,
            name: uniqueName,
            isHost: false,
            joinedAt: Date.now(),
            status: 'connecting',
            downloadProgress: 0,
            latencyMs: 0,
            driftMs: 0,
            syncQuality: 'good',
            manualOffsetMs: 0,
            audioUnlocked: false,
          },
          peerGuestId: slot.guestId,
          lastCommandAt: 0,
        });
      }

      slot.clientId = clientId;
      this.sendToPeer(slot, {
        type: 'room:welcome',
        seq: this.seq++,
        serverTime: Date.now(),
        clientId,
        room: this.toSnapshot(),
      });
      this.broadcastState();
      return;
    }

    if (!slot.clientId) return;
    this.handleClientMessage(slot.clientId, msg, slot);
  }

  private async handlePeerAudioMessage(slot: PeerSlot, raw: unknown): Promise<void> {
    slot.lastSeenAt = Date.now();
    if (typeof raw === 'string') {
      try {
        const msg = JSON.parse(raw) as {
          kind?: string;
          trackId?: string;
          meta?: Omit<TrackMetadata, 'id' | 'addedBy' | 'addedAt' | 'downloadUrl'>;
        };
        if (msg.kind === 'rtc:request_track' && msg.trackId && slot.audioDc) {
          const buf = this.audioFiles.get(msg.trackId);
          if (!buf) {
            this.sendToPeer(slot, {
              type: 'error',
              seq: this.seq++,
              code: 'TRACK_NOT_FOUND',
              message: 'Track is no longer available from host.',
            });
            return;
          }
          const dc = slot.audioDc;
          const trackId = msg.trackId;
          slot.audioSendChain = slot.audioSendChain
            .then(() =>
              sendChunkedArrayBuffer(
                dc,
                { kind: 'rtc:track_start', trackId, sizeBytes: buf.byteLength },
                { kind: 'rtc:track_end', trackId },
                buf
              )
            )
            .catch(() => {});
          return;
        }

        if (msg.kind === 'rtc:upload_start' && msg.meta && slot.clientId) {
          const guest = this.guests.get(slot.clientId);
          if (!guest || (!guest.info.isHost && !this.settings.guestsCanAddSongs)) return;
          const id = makeUuid();
          slot.incomingUpload = {
            meta: {
              ...msg.meta,
              id,
              addedBy: guest.info.name,
              addedAt: Date.now(),
              downloadUrl: `rtc://${this.code}/${id}`,
            },
            chunks: [],
            receivedBytes: 0,
          };
          return;
        }

        if (msg.kind === 'rtc:upload_end' && slot.incomingUpload) {
          const up = slot.incomingUpload;
          slot.incomingUpload = null;
          const merged = new Uint8Array(up.receivedBytes);
          let offset = 0;
          for (const chunk of up.chunks) {
            merged.set(new Uint8Array(chunk), offset);
            offset += chunk.byteLength;
          }
          this.audioFiles.set(up.meta.id, merged.buffer);
          this.queue.push(up.meta);
          if (!this.playback.trackId) {
            this.playback.trackId = up.meta.id;
            this.playback.positionSec = 0;
            this.playback.status = 'stopped';
          }
          this.broadcastState();
        }
      } catch {
        // ignore invalid control frame
      }
      return;
    }

    if (slot.incomingUpload) {
      const ab = await toArrayBuffer(raw);
      if (ab) {
        if (slot.incomingUpload.receivedBytes + ab.byteLength > this.maxFileSizeMb * 1024 * 1024) {
          slot.incomingUpload = null;
          return;
        }
        slot.incomingUpload.chunks.push(ab);
        slot.incomingUpload.receivedBytes += ab.byteLength;
      }
    }
  }

  private handleClientMessage(clientId: string, msg: ClientMessage, peerSlot?: PeerSlot): void {
    const guest = this.guests.get(clientId);
    if (!guest) return;

    if (msg.type === 'sync:ping') {
      const now = Date.now();
      this.onServerMessage({
        type: 'sync:pong',
        seq: msg.seq || 0,
        probeId: msg.probeId,
        clientSendTime: msg.clientSendTime,
        serverReceiveTime: now,
        serverSendTime: now,
      });
      return;
    }

    if (msg.type === 'room:resync') {
      const stateMsg: ServerMessage = {
        type: 'room:state',
        seq: this.seq++,
        serverTime: Date.now(),
        room: this.toSnapshot(),
      };
      if (peerSlot) {
        this.sendToPeer(peerSlot, stateMsg);
      } else {
        this.onServerMessage(stateMsg);
      }
      return;
    }

    if (msg.type === 'guest:status') {
      const valid = new Set<GuestStatus>([
        'connecting',
        'downloading',
        'decoding',
        'ready',
        'out_of_sync',
        'error',
      ]);
      const nextStatus = valid.has(msg.status) ? msg.status : guest.info.status;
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
      this.scheduleStatusBroadcast();
      return;
    }

    if (msg.type === 'playback:command') {
      if (!guest.info.isHost && !this.settings.guestsCanControlPlayback) {
        if (peerSlot) {
          this.sendToPeer(peerSlot, {
            type: 'error',
            seq: this.seq++,
            code: 'UNAUTHORIZED',
            message: 'Host has locked playback controls.',
          });
        }
        return;
      }
      const now = Date.now();
      if (now - guest.lastCommandAt < 120) return;
      guest.lastCommandAt = now;
      this.executePlaybackCommand(msg.action, {
        trackId: msg.trackId,
        positionSec: msg.positionSec,
        leadTimeMs: msg.leadTimeMs,
      });
      return;
    }

    if (msg.type === 'queue:reorder') {
      if (!guest.info.isHost && !this.settings.guestsCanControlPlayback) return;
      if (!Array.isArray(msg.orderedIds)) return;
      const byId = new Map(this.queue.map((t) => [t.id, t]));
      const next: TrackMetadata[] = [];
      for (const id of msg.orderedIds) {
        const item = byId.get(id);
        if (item) {
          next.push(item);
          byId.delete(id);
        }
      }
      for (const rest of byId.values()) next.push(rest);
      this.queue = next;
      this.broadcastState();
      return;
    }

    if (msg.type === 'queue:remove') {
      if (!guest.info.isHost && !this.settings.guestsCanAddSongs) return;
      const idx = this.queue.findIndex((t) => t.id === msg.trackId);
      if (idx === -1) return;
      this.queue.splice(idx, 1);
      this.audioFiles.delete(msg.trackId);
      this.relayLastTrackPushAt.delete(msg.trackId);
      if (this.code && this.hostSecret) {
        void fetch('/api/rtc', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'host:track_remove',
            code: this.code,
            hostSecret: this.hostSecret,
            trackId: msg.trackId,
          }),
        }).catch(() => {});
      }
      if (this.playback.trackId === msg.trackId) {
        this.clearAdvanceTimer();
        const nextTrack = this.queue[idx] || this.queue[0] || null;
        this.playback = {
          status: 'stopped',
          trackId: nextTrack ? nextTrack.id : null,
          serverStartTime: Date.now(),
          positionSec: 0,
          commandSeq: this.playback.commandSeq + 1,
        };
        this.broadcastPlayback('stop');
      }
      this.broadcastState();
      return;
    }

    if (msg.type === 'track:set_lrc') {
      if (!guest.info.isHost && !this.settings.guestsCanAddSongs) return;
      const track = this.queue.find((t) => t.id === msg.trackId);
      const cleanLrc = sanitizeLrcClient(msg.lrcContent);
      if (track && cleanLrc) {
        track.lrcContent = cleanLrc;
        this.broadcastState();
      }
      return;
    }

    if (msg.type === 'room:update_settings') {
      if (!guest.info.isHost) return;
      const s = msg.settings || {};
      if (typeof s.guestsCanControlPlayback === 'boolean') {
        this.settings.guestsCanControlPlayback = s.guestsCanControlPlayback;
      }
      if (typeof s.guestsCanAddSongs === 'boolean') {
        this.settings.guestsCanAddSongs = s.guestsCanAddSongs;
      }
      if (typeof s.locked === 'boolean') this.settings.locked = s.locked;
      if (typeof s.shuffle === 'boolean') this.settings.shuffle = s.shuffle;
      if (s.repeat === 'off' || s.repeat === 'all' || s.repeat === 'one') {
        this.settings.repeat = s.repeat;
      }
      if (typeof s.partyMode === 'boolean') this.settings.partyMode = s.partyMode;
      this.broadcastState();
      return;
    }

    if (msg.type === 'calibration:beep') {
      if (!guest.info.isHost) return;
      const safeBpm = Math.min(180, Math.max(60, Math.round(msg.bpm || 120)));
      this.settings.calibrationActive = Boolean(msg.active);
      this.settings.calibrationBpm = safeBpm;
      const anchor = msg.active ? Date.now() + 600 : 0;
      this.broadcast({
        type: 'calibration:event',
        seq: this.seq++,
        active: Boolean(msg.active),
        bpm: safeBpm,
        serverBeatAnchorTime: anchor,
      });
      this.broadcastState();
      return;
    }

    if (msg.type === 'host:action') {
      if (!guest.info.isHost) return;
      if (msg.action === 'kick' && msg.targetGuestId) {
        const target = this.guests.get(msg.targetGuestId);
        if (!target || target.info.isHost) return;
        if (target.peerGuestId) {
          const slot = this.peers.get(target.peerGuestId);
          if (slot) {
            this.sendToPeer(slot, {
              type: 'room:kicked',
              seq: this.seq++,
              reason: 'Removed from the room by the host.',
            });
            this.cleanupPeer(slot.guestId);
          }
        }
        this.guests.delete(msg.targetGuestId);
        this.broadcastState();
      } else if (msg.action === 'transfer_host') {
        this.onServerMessage({
          type: 'error',
          seq: this.seq++,
          code: 'BAD_REQUEST',
          message:
            'Host transfer is unavailable in serverless peer mode because your device holds the audio stream.',
        });
      } else if (msg.action === 'end_room') {
        this.dispose('Room closed by host.');
      }
    }
  }

  private deduplicateName(baseName: string): string {
    const existingNames = new Set(
      Array.from(this.guests.values()).map((g) => g.info.name.toLowerCase())
    );
    if (!existingNames.has(baseName.toLowerCase())) return baseName;
    let idx = 2;
    while (existingNames.has(`${baseName} (${idx})`.toLowerCase())) idx++;
    return `${baseName.slice(0, 19)} (${idx})`;
  }

  private executePlaybackCommand(
    action: 'play' | 'pause' | 'resume' | 'seek' | 'next' | 'prev' | 'stop',
    opts?: { trackId?: string | null; positionSec?: number; leadTimeMs?: number }
  ): void {
    const now = Date.now();
    const leadMs = Math.min(1200, Math.max(500, opts?.leadTimeMs ?? 650));

    if (this.queue.length === 0) {
      this.clearAdvanceTimer();
      this.playback = {
        status: 'stopped',
        trackId: null,
        serverStartTime: now,
        positionSec: 0,
        commandSeq: this.playback.commandSeq + 1,
      };
      this.broadcastPlayback('stop');
      this.broadcastState();
      return;
    }

    const currentIdx = this.queue.findIndex((t) => t.id === this.playback.trackId);
    const activeTrack = currentIdx >= 0 ? this.queue[currentIdx] : this.queue[0];

    if (action === 'stop') {
      this.clearAdvanceTimer();
      this.playback = {
        status: 'stopped',
        trackId: activeTrack.id,
        serverStartTime: now + leadMs,
        positionSec: 0,
        commandSeq: this.playback.commandSeq + 1,
      };
      this.broadcastPlayback('stop');
      return;
    }

    if (action === 'pause') {
      this.clearAdvanceTimer();
      const currentPos =
        this.playback.status === 'playing'
          ? this.playback.positionSec + Math.max(0, (now - this.playback.serverStartTime) / 1000)
          : this.playback.positionSec;
      const clampedPos =
        activeTrack.durationSec > 0 ? Math.min(currentPos, activeTrack.durationSec) : currentPos;
      this.playback = {
        status: 'paused',
        trackId: activeTrack.id,
        serverStartTime: now + 350,
        positionSec: clampedPos,
        commandSeq: this.playback.commandSeq + 1,
      };
      this.broadcastPlayback('pause');
      return;
    }

    if (action === 'resume' || action === 'play') {
      let targetTrack = activeTrack;
      let startPos = this.playback.status === 'paused' ? this.playback.positionSec : 0;
      if (opts?.trackId) {
        const found = this.queue.find((t) => t.id === opts.trackId);
        if (found) {
          targetTrack = found;
          if (opts.trackId !== this.playback.trackId) startPos = 0;
        }
      }
      if (typeof opts?.positionSec === 'number' && Number.isFinite(opts.positionSec)) {
        startPos = Math.max(0, opts.positionSec);
      }
      const serverStartTime = now + leadMs;
      this.playback = {
        status: 'playing',
        trackId: targetTrack.id,
        serverStartTime,
        positionSec: startPos,
        commandSeq: this.playback.commandSeq + 1,
      };
      this.scheduleAutoAdvance(targetTrack, startPos, serverStartTime);
      this.broadcastPlayback(action === 'resume' ? 'resume' : 'play');
      return;
    }

    if (action === 'seek') {
      const targetPos = Math.max(
        0,
        Math.min(opts?.positionSec ?? 0, activeTrack.durationSec > 0 ? activeTrack.durationSec : 86400)
      );
      const serverStartTime = now + leadMs;
      const wasPlaying = this.playback.status === 'playing';
      this.playback = {
        status: wasPlaying ? 'playing' : 'paused',
        trackId: activeTrack.id,
        serverStartTime,
        positionSec: targetPos,
        commandSeq: this.playback.commandSeq + 1,
      };
      if (wasPlaying) {
        this.scheduleAutoAdvance(activeTrack, targetPos, serverStartTime);
      } else {
        this.clearAdvanceTimer();
      }
      this.broadcastPlayback('seek');
      return;
    }

    if (action === 'next' || action === 'prev') {
      const nextTrack = this.pickAdjacentTrack(currentIdx, action === 'next' ? 1 : -1);
      if (!nextTrack) {
        this.executePlaybackCommand('stop');
        return;
      }
      const serverStartTime = now + leadMs;
      this.playback = {
        status: 'playing',
        trackId: nextTrack.id,
        serverStartTime,
        positionSec: 0,
        commandSeq: this.playback.commandSeq + 1,
      };
      this.scheduleAutoAdvance(nextTrack, 0, serverStartTime);
      this.broadcastPlayback('play');
    }
  }

  private pickAdjacentTrack(currentIdx: number, dir: 1 | -1): TrackMetadata | null {
    if (this.queue.length === 0) return null;
    if (this.settings.shuffle && this.queue.length > 1) {
      const pool = this.queue.filter((_, idx) => idx !== currentIdx);
      return pool[Math.floor(Math.random() * pool.length)] || this.queue[0];
    }
    const safeIdx = currentIdx < 0 ? 0 : currentIdx;
    const nextIdx = safeIdx + dir;
    if (nextIdx >= 0 && nextIdx < this.queue.length) return this.queue[nextIdx];
    if (this.settings.repeat === 'all') {
      return dir === 1 ? this.queue[0] : this.queue[this.queue.length - 1];
    }
    return null;
  }

  private clearAdvanceTimer(): void {
    if (this.advanceTimer) {
      clearTimeout(this.advanceTimer);
      this.advanceTimer = null;
    }
  }

  private scheduleAutoAdvance(
    track: TrackMetadata,
    startPosSec: number,
    serverStartTime: number
  ): void {
    this.clearAdvanceTimer();
    if (!track.durationSec || track.durationSec <= 0) return;
    const remainingMs = Math.max(200, (track.durationSec - startPosSec) * 1000);
    const delay = Math.max(200, serverStartTime - Date.now() + remainingMs);
    this.advanceTimer = setTimeout(() => {
      if (this.disposed || this.playback.status !== 'playing' || this.playback.trackId !== track.id)
        return;
      if (this.settings.repeat === 'one') {
        this.executePlaybackCommand('play', { trackId: track.id, positionSec: 0, leadTimeMs: 550 });
        return;
      }
      const idx = this.queue.findIndex((t) => t.id === track.id);
      const next = this.pickAdjacentTrack(idx, 1);
      if (next) {
        this.executePlaybackCommand('play', { trackId: next.id, positionSec: 0, leadTimeMs: 550 });
      } else {
        this.executePlaybackCommand('stop');
      }
    }, delay);
  }

  private toSnapshot(): RoomSnapshot {
    return {
      code: this.code,
      hostId: this.hostClientId,
      createdAt: this.createdAt,
      maxGuests: this.maxGuests,
      maxFileSizeMb: this.maxFileSizeMb,
      guests: Array.from(this.guests.values()).map((g) => ({ ...g.info })),
      queue: this.queue.map((t) => ({ ...t })),
      playback: { ...this.playback },
      settings: { ...this.settings },
    };
  }

  private broadcast(msg: ServerMessage): void {
    this.onServerMessage(msg);
    for (const slot of this.peers.values()) {
      this.sendToPeer(slot, msg);
    }
  }

  private scheduleStatusBroadcast(): void {
    if (this.disposed || this.statusBroadcastTimer) return;
    this.statusBroadcastTimer = setTimeout(() => {
      this.statusBroadcastTimer = null;
      if (!this.disposed) {
        this.broadcastState();
      }
    }, 150);
  }

  private broadcastState(): void {
    if (this.statusBroadcastTimer) {
      clearTimeout(this.statusBroadcastTimer);
      this.statusBroadcastTimer = null;
    }
    this.broadcast({
      type: 'room:state',
      seq: this.seq++,
      serverTime: Date.now(),
      room: this.toSnapshot(),
    });
  }

  private broadcastPlayback(action: 'play' | 'pause' | 'resume' | 'seek' | 'stop'): void {
    this.broadcast({
      type: 'playback:event',
      seq: this.seq++,
      serverTime: Date.now(),
      action,
      playback: { ...this.playback },
    });
  }

  dispose(reason = 'Room ended by host'): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.statusBroadcastTimer) clearTimeout(this.statusBroadcastTimer);
    this.clearAdvanceTimer();
    for (const slot of this.peers.values()) {
      this.sendToPeer(slot, { type: 'room:closed', seq: this.seq++, reason });
      if (slot.pc) {
        slot.pc.onconnectionstatechange = null;
        try {
          slot.pc.close();
        } catch {
          // ignore
        }
      }
    }
    this.peers.clear();
    this.audioFiles.clear();

    if (this.code && this.hostSecret) {
      void fetch('/api/rtc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'host:close',
          code: this.code,
          hostSecret: this.hostSecret,
        }),
      }).catch(() => {});
    }
  }
}

export class WebRtcGuestTransport {
  private code: string;
  private displayName: string;
  private clientId?: string;
  private guestId = makeUuid();
  private pc: RTCPeerConnection | null = null;
  private controlDc: RTCDataChannel | null = null;
  private audioDc: RTCDataChannel | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private p2pFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private iceFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingIceOut: RTCIceCandidateInit[] = [];
  private disposed = false;
  private outSeq = 1;
  private connectedOnce = false;
  private welcomed = false;
  private transportMode: 'webrtc' | 'relay' = 'webrtc';
  private pendingRemoteIce: RTCIceCandidateInit[] = [];
  private relaySendChain: Promise<void> = Promise.resolve();
  private consecutivePollNotFound = 0;

  private pendingTrackRequests = new Map<
    string,
    {
      resolve: (buf: ArrayBuffer) => void;
      reject: (err: Error) => void;
      onProgress: (pct: number) => void;
      expectedBytes: number;
      receivedBytes: number;
      chunks: ArrayBuffer[];
    }
  >();
  private activeTrackId: string | null = null;
  private trackQueueChain: Promise<ArrayBuffer> = Promise.resolve(new ArrayBuffer(0));

  private onServerMessage: (msg: ServerMessage) => void;
  private onConnectionLost: () => void;

  constructor(
    code: string,
    displayName: string,
    clientId: string | undefined,
    onServerMessage: (msg: ServerMessage) => void,
    onConnectionLost: () => void
  ) {
    this.code = code;
    this.displayName = displayName;
    this.clientId = clientId;
    this.onServerMessage = onServerMessage;
    this.onConnectionLost = onConnectionLost;
  }

  private flushIceCandidates(): void {
    if (this.iceFlushTimer) {
      clearTimeout(this.iceFlushTimer);
      this.iceFlushTimer = null;
    }
    if (this.pendingIceOut.length === 0 || this.disposed || this.transportMode === 'relay') {
      return;
    }
    const candidates = this.pendingIceOut.splice(0, this.pendingIceOut.length);
    void fetch('/api/rtc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'guest:ice',
        code: this.code,
        guestId: this.guestId,
        candidates,
      }),
    }).catch(() => {});
  }

  private detachWebRtc(): void {
    if (this.p2pFallbackTimer) {
      clearTimeout(this.p2pFallbackTimer);
      this.p2pFallbackTimer = null;
    }
    if (this.iceFlushTimer) {
      clearTimeout(this.iceFlushTimer);
      this.iceFlushTimer = null;
    }
    this.pendingIceOut = [];
    if (this.controlDc) {
      this.controlDc.onopen = null;
      this.controlDc.onmessage = null;
      this.controlDc.onclose = null;
      this.controlDc = null;
    }
    if (this.audioDc) {
      this.audioDc.onmessage = null;
      this.audioDc = null;
    }
    if (this.pc) {
      this.pc.onicecandidate = null;
      this.pc.onconnectionstatechange = null;
      try {
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }
  }

  private switchToRelayMode(): void {
    if (this.disposed || this.transportMode === 'relay') return;
    this.transportMode = 'relay';
    this.detachWebRtc();

    const joinMsg: ClientMessage = {
      type: 'room:join',
      seq: this.outSeq++,
      code: this.code,
      displayName: this.displayName,
      clientId: this.clientId,
    };

    void this.sendRelayControl(joinMsg).then((ok) => {
      if (ok && !this.disposed) {
        this.connectedOnce = true;
        this.schedulePoll(200);
      }
    });
  }

  private sendRelayControl(msg: ClientMessage | RelayUploadCompleteMsg): Promise<boolean> {
    const task = async (): Promise<boolean> => {
      if (this.disposed) return false;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (this.disposed) return false;
        try {
          const res = await fetch('/api/rtc', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'relay:send',
              code: this.code,
              guestId: this.guestId,
              message: msg,
            }),
          });
          if (res.ok) return true;
          if (res.status === 404 && attempt === 2) {
            this.onServerMessage({
              type: 'error',
              seq: 0,
              code: 'ROOM_NOT_FOUND',
              message: `Room "${this.code}" was not found or host is offline.`,
            });
            return false;
          }
        } catch {
          // retry
        }
        await new Promise((r) => setTimeout(r, 650));
      }
      return false;
    };

    const result = this.relaySendChain.then(task, task);
    this.relaySendChain = result.then(() => undefined, () => undefined);
    return result;
  }

  async connect(): Promise<void> {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    this.pc = pc;

    const controlDc = pc.createDataChannel('control', { ordered: true });
    const audioDc = pc.createDataChannel('audio', { ordered: true });
    audioDc.binaryType = 'arraybuffer';
    this.controlDc = controlDc;
    this.audioDc = audioDc;

    let controlReady = false;
    let joinedSent = false;
    const maybeSendJoin = () => {
      if (
        joinedSent ||
        !controlReady ||
        controlDc.readyState !== 'open' ||
        this.transportMode !== 'webrtc'
      ) {
        return;
      }
      joinedSent = true;
      this.connectedOnce = true;
      if (this.p2pFallbackTimer) {
        clearTimeout(this.p2pFallbackTimer);
        this.p2pFallbackTimer = null;
      }
      this.sendMessage({
        type: 'room:join',
        code: this.code,
        displayName: this.displayName,
        clientId: this.clientId,
      });
    };

    controlDc.onopen = () => {
      if (this.transportMode !== 'webrtc') return;
      controlReady = true;
      if (this.pollTimer) {
        clearTimeout(this.pollTimer);
        this.pollTimer = null;
      }
      maybeSendJoin();
    };

    controlDc.onmessage = (evt) => {
      if (typeof evt.data !== 'string') return;
      try {
        const msg = JSON.parse(evt.data) as ServerMessage;
        if (msg.type === 'room:welcome') {
          this.welcomed = true;
          this.clientId = msg.clientId;
        }
        this.onServerMessage(msg);
      } catch {
        // ignore
      }
    };

    controlDc.onclose = () => {
      if (this.disposed || this.transportMode !== 'webrtc') return;
      if (!this.welcomed) {
        this.switchToRelayMode();
      } else {
        this.onConnectionLost();
      }
    };

    audioDc.onmessage = (evt) => {
      void this.handleAudioMessage(evt.data);
    };

    pc.onicecandidate = (e) => {
      if (e.candidate && this.connectedOnce === false && !this.disposed && this.transportMode === 'webrtc') {
        this.pendingIceOut.push(e.candidate.toJSON());
        if (!this.iceFlushTimer) {
          this.iceFlushTimer = setTimeout(() => this.flushIceCandidates(), 300);
        }
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.disposed || this.transportMode !== 'webrtc') return;
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        if (!this.welcomed) {
          // NAT/cellular CGNAT blocked P2P — seamlessly switch to Vercel HTTP Relay!
          this.switchToRelayMode();
        } else {
          this.onConnectionLost();
        }
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc, 1100);

    // Retry offer up to 4 times on 404 in case host heartbeat just re-registered after cold start
    let offerAccepted = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (this.disposed) return;
      const res = await fetch('/api/rtc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'guest:offer',
          code: this.code,
          guestId: this.guestId,
          offer: pc.localDescription?.toJSON() || offer,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        errorCode?: 'ROOM_NOT_FOUND' | 'ROOM_LOCKED' | 'ROOM_FULL';
        message?: string;
      };
      if (res.ok && data.ok) {
        offerAccepted = true;
        break;
      }
      if (data.errorCode === 'ROOM_LOCKED' || data.errorCode === 'ROOM_FULL') {
        this.onServerMessage({
          type: 'error',
          seq: 0,
          code: data.errorCode,
          message: data.message || 'Cannot join room.',
        });
        return;
      }
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 750));
      } else {
        this.onServerMessage({
          type: 'error',
          seq: 0,
          code: 'ROOM_NOT_FOUND',
          message: data.message || `Room "${this.code}" was not found or host is offline.`,
        });
        return;
      }
    }

    if (offerAccepted && !this.disposed) {
      // Automatically fall back to Vercel HTTP Relay if P2P ICE takes > 3.8s
      this.p2pFallbackTimer = setTimeout(() => {
        if (!this.disposed && !this.welcomed && this.transportMode === 'webrtc') {
          this.switchToRelayMode();
        }
      }, 3800);
      this.schedulePoll(250);
    }
  }

  private schedulePoll(delayMs = 450): void {
    if (this.disposed) return;
    if (this.transportMode === 'webrtc' && this.connectedOnce) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => void this.pollSignals(), delayMs);
  }

  private async pollSignals(): Promise<void> {
    if (this.disposed) return;
    if (this.transportMode === 'webrtc' && this.connectedOnce) return;
    try {
      const res = await fetch('/api/rtc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'guest:poll',
          code: this.code,
          guestId: this.guestId,
        }),
      });
      if (res.status === 404 && this.transportMode === 'relay') {
        this.consecutivePollNotFound++;
        if (this.consecutivePollNotFound >= 14) {
          const metaRes = await fetch(`/api/rooms/${encodeURIComponent(this.code)}/meta`).catch(
            () => null
          );
          if (metaRes && metaRes.ok) {
            this.consecutivePollNotFound = 0;
          } else {
            this.onServerMessage({
              type: 'room:closed',
              seq: 0,
              reason: `Room "${this.code}" ended or host went offline.`,
            });
            this.dispose();
            return;
          }
        }
      } else if (res.ok) {
        this.consecutivePollNotFound = 0;
        const data = (await res.json()) as {
          messages?: Array<{ kind: string; payload: unknown }>;
        };
        if (Array.isArray(data.messages)) {
          for (const msg of data.messages) {
            if (msg.kind === 'relay:s2c') {
              const serverMsg = msg.payload as ServerMessage;
              if (serverMsg.type === 'room:welcome') {
                this.welcomed = true;
                this.clientId = serverMsg.clientId;
              }
              this.onServerMessage(serverMsg);
            } else if (this.pc && this.transportMode === 'webrtc') {
              if (msg.kind === 'answer') {
                await this.pc.setRemoteDescription(
                  new RTCSessionDescription(msg.payload as RTCSessionDescriptionInit)
                );
                for (const cand of this.pendingRemoteIce.splice(0)) {
                  await this.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
                }
              } else if (msg.kind === 'ice') {
                const cand = msg.payload as RTCIceCandidateInit;
                if (this.pc.remoteDescription) {
                  await this.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
                } else {
                  this.pendingRemoteIce.push(cand);
                }
              } else if (msg.kind === 'error') {
                this.onServerMessage({
                  type: 'error',
                  seq: 0,
                  code: 'ROOM_NOT_FOUND',
                  message: String(msg.payload || 'Connection rejected by host.'),
                });
              }
            }
          }
        }
      }
    } catch {
      // retry next poll
    } finally {
      this.schedulePoll(this.transportMode === 'relay' ? (this.welcomed ? 500 : 300) : 450);
    }
  }

  private async waitForAudioChannel(timeoutMs = 3000): Promise<RTCDataChannel> {
    const dc = this.audioDc;
    if (!dc) {
      throw new Error('Peer audio channel unavailable.');
    }
    if (dc.readyState === 'open') return dc;
    if (dc.readyState === 'closing' || dc.readyState === 'closed') {
      throw new Error('Peer audio channel is closed.');
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        dc.removeEventListener('open', onOpen);
        dc.removeEventListener('close', onClose);
        reject(new Error('Peer audio channel timed out opening.'));
      }, timeoutMs);
      const onOpen = () => {
        clearTimeout(timer);
        dc.removeEventListener('close', onClose);
        resolve();
      };
      const onClose = () => {
        clearTimeout(timer);
        dc.removeEventListener('open', onOpen);
        reject(new Error('Peer audio channel closed before opening.'));
      };
      dc.addEventListener('open', onOpen);
      dc.addEventListener('close', onClose);
    });
    return dc;
  }

  sendMessage(payload: ClientMessagePayload): boolean {
    if (this.transportMode === 'relay') {
      const seq = this.outSeq++;
      if (payload.type === 'sync:ping') {
        void fetch('/api/rtc', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'relay:ping',
            code: this.code,
            seq,
            probeId: payload.probeId,
            clientSendTime: payload.clientSendTime,
          }),
        })
          .then(async (res) => {
            if (!res.ok || this.disposed) return;
            const data = (await res.json()) as { ok?: boolean; pong?: ServerMessage };
            if (data.ok && data.pong) {
              this.onServerMessage(data.pong);
            }
          })
          .catch(() => {});
        return true;
      }

      void this.sendRelayControl({ ...payload, seq });
      return true;
    }

    if (!this.controlDc || this.controlDc.readyState !== 'open') return false;
    this.controlDc.send(JSON.stringify({ ...payload, seq: this.outSeq++ }));
    return true;
  }

  private async fetchTrackBufferViaRelay(
    track: TrackMetadata,
    onProgress: (pct: number) => void
  ): Promise<ArrayBuffer> {
    let totalChunks = 0;
    const deadline = Date.now() + 60_000;

    while (!this.disposed && Date.now() < deadline) {
      const statusRes = await fetch('/api/rtc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'relay:track_status',
          code: this.code,
          guestId: this.guestId,
          trackId: track.id,
          requestIfMissing: true,
        }),
      });
      if (!statusRes.ok) {
        throw new Error('Could not reach host track relay.');
      }
      const status = (await statusRes.json()) as {
        ready?: boolean;
        totalChunks?: number;
        uploadedChunks?: number;
      };
      if (status.ready && status.totalChunks && status.totalChunks > 0) {
        totalChunks = status.totalChunks;
        break;
      }
      if (status.totalChunks && status.totalChunks > 0 && status.uploadedChunks) {
        const prepPct = Math.min(20, Math.round((status.uploadedChunks / status.totalChunks) * 20));
        onProgress(prepPct);
      }
      await new Promise((r) => setTimeout(r, 350));
    }

    if (this.disposed) throw new Error('Disconnected.');
    if (totalChunks <= 0) throw new Error('Timed out waiting for host audio stream.');

    const parts: Uint8Array[] = [];
    let totalLen = 0;
    for (let i = 0; i < totalChunks; i++) {
      if (this.disposed) throw new Error('Disconnected.');
      const chunkRes = await fetch(
        `/api/rtc?route=chunk&code=${encodeURIComponent(this.code)}&trackId=${encodeURIComponent(track.id)}&index=${i}`
      );
      if (!chunkRes.ok) {
        throw new Error(`Failed to download audio chunk ${i + 1}/${totalChunks}.`);
      }
      const chunkData = (await chunkRes.json()) as { dataB64?: string };
      if (!chunkData.dataB64) {
        throw new Error('Empty audio chunk received.');
      }
      const bytes = base64ToUint8Array(chunkData.dataB64);
      parts.push(bytes);
      totalLen += bytes.byteLength;
      onProgress(Math.min(99, Math.round(((i + 1) / totalChunks) * 99)));
    }

    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const p of parts) {
      merged.set(p, offset);
      offset += p.byteLength;
    }
    onProgress(100);
    return merged.buffer;
  }

  fetchTrackBuffer(track: TrackMetadata, onProgress: (pct: number) => void): Promise<ArrayBuffer> {
    const run = async (): Promise<ArrayBuffer> => {
      if (this.transportMode === 'relay') {
        return await this.fetchTrackBufferViaRelay(track, onProgress);
      }
      const dc = await this.waitForAudioChannel();
      return await new Promise<ArrayBuffer>((resolve, reject) => {
        this.pendingTrackRequests.set(track.id, {
          resolve,
          reject,
          onProgress,
          expectedBytes: track.sizeBytes || 0,
          receivedBytes: 0,
          chunks: [],
        });
        dc.send(JSON.stringify({ kind: 'rtc:request_track', trackId: track.id }));
      });
    };

    const chained = this.trackQueueChain.then(run, run);
    this.trackQueueChain = chained.catch(() => new ArrayBuffer(0));
    return chained;
  }

  async uploadTrackBuffer(
    meta: Omit<TrackMetadata, 'id' | 'addedBy' | 'addedAt' | 'downloadUrl'>,
    buffer: ArrayBuffer
  ): Promise<void> {
    if (this.transportMode === 'relay') {
      const uploadId = makeUuid();
      const totalBytes = buffer.byteLength;
      const totalChunks = Math.max(1, Math.ceil(totalBytes / RELAY_CHUNK_BYTES));
      for (let i = 0; i < totalChunks; i++) {
        const slice = buffer.slice(
          i * RELAY_CHUNK_BYTES,
          Math.min(totalBytes, (i + 1) * RELAY_CHUNK_BYTES)
        );
        const dataB64 = arrayBufferToBase64(slice);
        let uploaded = false;
        for (let attempt = 0; attempt < 3; attempt++) {
          if (this.disposed) throw new Error('Disconnected.');
          try {
            const res = await fetch('/api/rtc', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'relay:upload_chunk',
                code: this.code,
                uploadId,
                chunkIndex: i,
                totalChunks,
                dataB64,
              }),
            });
            if (res.ok) {
              uploaded = true;
              break;
            }
          } catch {
            // retry
          }
          await new Promise((r) => setTimeout(r, 450));
        }
        if (!uploaded) throw new Error('Failed to upload track chunk via relay.');
        await new Promise((r) => setTimeout(r, 12));
      }
      const ok = await this.sendRelayControl({
        type: 'relay:upload_complete',
        seq: this.outSeq++,
        uploadId,
        totalChunks,
        meta,
      });
      if (!ok) throw new Error('Could not complete track upload.');
      return;
    }

    const dc = await this.waitForAudioChannel();
    await sendChunkedArrayBuffer(
      dc,
      { kind: 'rtc:upload_start', meta },
      { kind: 'rtc:upload_end' },
      buffer
    );
  }

  private async handleAudioMessage(raw: unknown): Promise<void> {
    if (typeof raw === 'string') {
      try {
        const msg = JSON.parse(raw) as { kind?: string; trackId?: string; sizeBytes?: number };
        if (msg.kind === 'rtc:track_start' && msg.trackId) {
          this.activeTrackId = msg.trackId;
          const req = this.pendingTrackRequests.get(msg.trackId);
          if (req && msg.sizeBytes) {
            req.expectedBytes = msg.sizeBytes;
          }
          return;
        }
        if (msg.kind === 'rtc:track_end' && msg.trackId) {
          const req = this.pendingTrackRequests.get(msg.trackId);
          this.pendingTrackRequests.delete(msg.trackId);
          this.activeTrackId = null;
          if (req) {
            const merged = new Uint8Array(req.receivedBytes);
            let offset = 0;
            for (const chunk of req.chunks) {
              merged.set(new Uint8Array(chunk), offset);
              offset += chunk.byteLength;
            }
            req.onProgress(100);
            req.resolve(merged.buffer);
          }
        }
      } catch {
        // ignore
      }
      return;
    }

    if (this.activeTrackId) {
      const req = this.pendingTrackRequests.get(this.activeTrackId);
      if (!req) return;
      const ab = await toArrayBuffer(raw);
      if (!ab) return;
      req.chunks.push(ab);
      req.receivedBytes += ab.byteLength;
      if (req.expectedBytes > 0) {
        req.onProgress(Math.min(99, Math.round((req.receivedBytes / req.expectedBytes) * 100)));
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    for (const req of this.pendingTrackRequests.values()) {
      req.reject(new Error('Disconnected from host.'));
    }
    this.pendingTrackRequests.clear();
    this.detachWebRtc();
  }
}
