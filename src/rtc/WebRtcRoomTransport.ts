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
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ],
};

const CHUNK_BYTES = 24 * 1024; // 24 KB SCTP-safe chunk size across Chrome & iOS Safari
const MAX_BUFFERED_BYTES = 256 * 1024;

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

async function waitForIceGathering(pc: RTCPeerConnection, maxWaitMs = 550): Promise<void> {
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
  pc: RTCPeerConnection;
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

  async start(): Promise<void> {
    try {
      const res = await fetch('/api/rtc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'host:register' }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        code?: string;
        hostSecret?: string;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.code || !data.hostSecret) {
        throw new Error(data.error || 'Could not register WebRTC room on Vercel.');
      }
      if (this.disposed) return;

      this.code = data.code;
      this.hostSecret = data.hostSecret;

      this.onServerMessage({
        type: 'room:welcome',
        seq: this.seq++,
        serverTime: Date.now(),
        clientId: this.hostClientId,
        room: this.toSnapshot(),
      });

      this.schedulePoll(300);
    } catch (err) {
      this.onFatalError(
        'RTC_INIT_FAILED',
        err instanceof Error ? err.message : 'Failed to initialize Vercel WebRTC room.'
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

  addLocalTrack(metaInput: Omit<TrackMetadata, 'id' | 'addedBy' | 'addedAt' | 'downloadUrl'>, buffer: ArrayBuffer): TrackMetadata {
    const trackId = makeUuid();
    const hostGuest = this.guests.get(this.hostClientId);
    const meta: TrackMetadata = {
      ...metaInput,
      id: trackId,
      addedBy: hostGuest?.info.name || 'Host',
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

  private schedulePoll(delayMs = 900): void {
    if (this.disposed) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => void this.pollSignals(), delayMs);
  }

  private async pollSignals(): Promise<void> {
    if (this.disposed || !this.code || !this.hostSecret) return;
    try {
      const res = await fetch('/api/rtc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'host:poll',
          code: this.code,
          hostSecret: this.hostSecret,
          meta: {
            locked: this.settings.locked,
            guestCount: this.guests.size,
            trackCount: this.queue.length,
          },
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          messages?: Array<{ guestId: string; kind: string; payload: unknown }>;
        };
        if (Array.isArray(data.messages)) {
          for (const item of data.messages) {
            await this.handleSignalEnvelope(item);
          }
        }
      }
    } catch {
      // transient poll error; retry on next cycle
    } finally {
      this.schedulePoll(900);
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

  private async handleSignalEnvelope(env: {
    guestId: string;
    kind: string;
    payload: unknown;
  }): Promise<void> {
    if (env.kind === 'offer') {
      const existing = this.peers.get(env.guestId);
      if (existing) {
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
        clientId: null,
        pc,
        controlDc: null,
        audioDc: null,
        pendingIce: [],
        audioSendChain: Promise.resolve(),
        incomingUpload: null,
      };
      this.peers.set(env.guestId, slot);

      pc.onicecandidate = (e) => {
        if (e.candidate) {
          void this.sendHostSignal(env.guestId, 'ice', e.candidate.toJSON());
        }
      };

      pc.onconnectionstatechange = () => {
        if (
          pc.connectionState === 'failed' ||
          pc.connectionState === 'closed' ||
          pc.connectionState === 'disconnected'
        ) {
          if (pc.connectionState === 'disconnected') {
            setTimeout(() => {
              if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
                this.cleanupPeer(env.guestId);
              }
            }, 4500);
          } else {
            this.cleanupPeer(env.guestId);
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
          dc.onclose = () => this.cleanupPeer(env.guestId);
        } else if (dc.label === 'audio') {
          dc.binaryType = 'arraybuffer';
          slot.audioDc = dc;
          dc.onmessage = (msgEvt) => {
            void this.handlePeerAudioMessage(slot, msgEvt.data);
          };
        }
      };

      await pc.setRemoteDescription(new RTCSessionDescription(env.payload as RTCSessionDescriptionInit));
      for (const cand of slot.pendingIce.splice(0)) {
        await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      }

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await waitForIceGathering(pc, 450);

      await this.sendHostSignal(env.guestId, 'answer', pc.localDescription?.toJSON() || answer);
      return;
    }

    if (env.kind === 'ice') {
      const slot = this.peers.get(env.guestId);
      if (!slot) return;
      const cand = env.payload as RTCIceCandidateInit;
      if (slot.pc.remoteDescription) {
        await slot.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      } else {
        slot.pendingIce.push(cand);
      }
    }
  }

  private cleanupPeer(peerGuestId: string): void {
    const slot = this.peers.get(peerGuestId);
    if (!slot) return;
    this.peers.delete(peerGuestId);
    try {
      slot.pc.close();
    } catch {
      // ignore
    }
    if (slot.clientId && this.guests.has(slot.clientId)) {
      this.guests.delete(slot.clientId);
      this.broadcastState();
    }
  }

  private sendToPeer(slot: PeerSlot, msg: ServerMessage): void {
    if (!slot.controlDc || slot.controlDc.readyState !== 'open') return;
    try {
      slot.controlDc.send(JSON.stringify(msg));
    } catch {
      // ignore
    }
  }

  private handlePeerControlMessage(slot: PeerSlot, msg: ClientMessage): void {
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
      let clientId = msg.clientId && existingGuest ? msg.clientId : makeUuid();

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
      this.broadcastState();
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
          message: 'Host transfer is unavailable in serverless peer mode because your device holds the audio stream.',
        });
      } else if (msg.action === 'end_room') {
        this.dispose('Room closed by host.');
      }
    }
  }

  private deduplicateName(baseName: string): string {
    const existingNames = new Set(Array.from(this.guests.values()).map((g) => g.info.name.toLowerCase()));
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

  private scheduleAutoAdvance(track: TrackMetadata, startPosSec: number, serverStartTime: number): void {
    this.clearAdvanceTimer();
    if (!track.durationSec || track.durationSec <= 0) return;
    const remainingMs = Math.max(200, (track.durationSec - startPosSec) * 1000);
    const delay = Math.max(200, serverStartTime - Date.now() + remainingMs);
    this.advanceTimer = setTimeout(() => {
      if (this.disposed || this.playback.status !== 'playing' || this.playback.trackId !== track.id) return;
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

  private broadcastState(): void {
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
    this.clearAdvanceTimer();
    for (const slot of this.peers.values()) {
      this.sendToPeer(slot, { type: 'room:closed', seq: this.seq++, reason });
      try {
        slot.pc.close();
      } catch {
        // ignore
      }
    }
    this.peers.clear();
    this.audioFiles.clear();

    if (this.code && this.hostSecret) {
      void fetch('/api/rtc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'host:close', code: this.code, hostSecret: this.hostSecret }),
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
  private disposed = false;
  private outSeq = 1;
  private connectedOnce = false;
  private pendingRemoteIce: RTCIceCandidateInit[] = [];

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
      if (joinedSent || !controlReady || controlDc.readyState !== 'open') return;
      joinedSent = true;
      this.connectedOnce = true;
      this.sendMessage({
        type: 'room:join',
        code: this.code,
        displayName: this.displayName,
        clientId: this.clientId,
      });
    };

    controlDc.onopen = () => {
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
          this.clientId = msg.clientId;
        }
        this.onServerMessage(msg);
      } catch {
        // ignore
      }
    };

    controlDc.onclose = () => {
      if (!this.disposed) this.onConnectionLost();
    };

    audioDc.onmessage = (evt) => {
      void this.handleAudioMessage(evt.data);
    };

    pc.onicecandidate = (e) => {
      if (e.candidate && this.connectedOnce === false && !this.disposed) {
        void fetch('/api/rtc', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'guest:ice',
            code: this.code,
            guestId: this.guestId,
            candidate: e.candidate.toJSON(),
          }),
        }).catch(() => {});
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        if (!this.disposed) this.onConnectionLost();
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc, 600);

    // Retry offer up to 3 times on 404 in case host heartbeat just re-registered after cold start
    let offerAccepted = false;
    for (let attempt = 0; attempt < 3; attempt++) {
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
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 950));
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
      this.schedulePoll(350);
    }
  }

  private schedulePoll(delayMs = 550): void {
    if (this.disposed || this.connectedOnce) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => void this.pollSignals(), delayMs);
  }

  private async pollSignals(): Promise<void> {
    if (this.disposed || this.connectedOnce) return;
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
      if (res.ok && this.pc) {
        const data = (await res.json()) as {
          messages?: Array<{ kind: string; payload: unknown }>;
        };
        if (Array.isArray(data.messages)) {
          for (const msg of data.messages) {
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
    } catch {
      // retry next poll
    } finally {
      this.schedulePoll(550);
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
    if (!this.controlDc || this.controlDc.readyState !== 'open') return false;
    this.controlDc.send(JSON.stringify({ ...payload, seq: this.outSeq++ }));
    return true;
  }

  fetchTrackBuffer(track: TrackMetadata, onProgress: (pct: number) => void): Promise<ArrayBuffer> {
    const run = async (): Promise<ArrayBuffer> => {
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
    try {
      this.pc?.close();
    } catch {
      // ignore
    }
    this.pc = null;
  }
}
