import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { WebSocket } from 'ws';
import type {
  GuestInfo,
  GuestStatus,
  RoomSettings,
  RoomSnapshot,
  ServerMessage,
  SyncQuality,
  TrackMetadata,
} from '../src/shared/protocol.ts';
import {
  assertPathInsideRoot,
  generateRoomCode,
  sanitizeText,
} from './sanitize.ts';
import type {
  ServerGuestRecord,
  ServerRoomRecord,
  ServerTrackRecord,
} from './types.ts';

export const UPLOAD_ROOT = path.resolve(os.tmpdir(), 'syncbeat-uploads');

export function computeSyncQuality(latencyMs: number, driftMs: number, status: GuestStatus): SyncQuality {
  if (status === 'error' || status === 'out_of_sync') return 'poor';
  const absDrift = Math.abs(driftMs);
  if (absDrift > 100 || latencyMs > 180) return 'poor';
  if (absDrift > 30 || latencyMs > 85) return 'fair';
  return 'good';
}

export class RoomStore {
  private rooms = new Map<string, ServerRoomRecord>();
  readonly maxGuests: number;
  readonly maxFileSizeMb: number;

  constructor(maxGuests = 20, maxFileSizeMb = 30) {
    this.maxGuests = maxGuests;
    this.maxFileSizeMb = maxFileSizeMb;
    fs.mkdirSync(UPLOAD_ROOT, { recursive: true });
  }

  getRoom(code: string): ServerRoomRecord | undefined {
    return this.rooms.get(code);
  }

  createRoom(hostName: string, ws: WebSocket): {
    room: ServerRoomRecord;
    clientId: string;
  } {
    const existingCodes = new Set(this.rooms.keys());
    const code = generateRoomCode(existingCodes);
    const clientId = crypto.randomUUID();
    const cleanName = sanitizeText(hostName, 24, 'Host');

    const hostGuest: GuestInfo = {
      id: clientId,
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
    };

    const room: ServerRoomRecord = {
      code,
      createdAt: Date.now(),
      hostId: clientId,
      maxGuests: this.maxGuests,
      maxFileSizeMb: this.maxFileSizeMb,
      guests: new Map([
        [
          clientId,
          {
            info: hostGuest,
            ws,
            disconnectTimer: null,
            lastCommandAt: 0,
          },
        ],
      ]),
      queue: [],
      playback: {
        status: 'stopped',
        trackId: null,
        serverStartTime: Date.now(),
        positionSec: 0,
        commandSeq: 0,
      },
      settings: {
        guestsCanControlPlayback: false,
        guestsCanAddSongs: false,
        locked: false,
        shuffle: false,
        repeat: 'all',
        partyMode: false,
        calibrationActive: false,
        calibrationBpm: 120,
      },
      seq: 1,
      advanceTimer: null,
      emptyCleanupTimer: null,
      calibrationInterval: null,
      calibrationAnchorTime: 0,
    };

    const roomDir = assertPathInsideRoot(UPLOAD_ROOT, path.join(UPLOAD_ROOT, code));
    fs.mkdirSync(roomDir, { recursive: true });
    this.rooms.set(code, room);
    return { room, clientId };
  }

  joinRoom(
    code: string,
    displayName: string,
    ws: WebSocket,
    requestedClientId?: string
  ):
    | { ok: true; room: ServerRoomRecord; clientId: string; rejoined: boolean }
    | { ok: false; errorCode: 'ROOM_NOT_FOUND' | 'ROOM_LOCKED' | 'ROOM_FULL'; message: string } {
    const room = this.rooms.get(code);
    if (!room) {
      return {
        ok: false,
        errorCode: 'ROOM_NOT_FOUND',
        message: `Room "${code}" was not found or has ended.`,
      };
    }

    if (room.emptyCleanupTimer) {
      clearTimeout(room.emptyCleanupTimer);
      room.emptyCleanupTimer = null;
    }

    // Check if client is reconnecting to an existing session slot
    if (requestedClientId && room.guests.has(requestedClientId)) {
      const existing = room.guests.get(requestedClientId)!;
      if (existing.disconnectTimer) {
        clearTimeout(existing.disconnectTimer);
        existing.disconnectTimer = null;
      }
      if (existing.ws && existing.ws !== ws && existing.ws.readyState === 1) {
        try {
          existing.ws.close(1000, 'Replaced by new connection');
        } catch {
          // ignore
        }
      }
      existing.ws = ws;
      existing.info.status = 'connecting';
      return { ok: true, room, clientId: requestedClientId, rejoined: true };
    }

    if (room.settings.locked) {
      return {
        ok: false,
        errorCode: 'ROOM_LOCKED',
        message: 'This room is locked by the host.',
      };
    }

    const activeCount = room.guests.size;
    if (activeCount >= room.maxGuests) {
      return {
        ok: false,
        errorCode: 'ROOM_FULL',
        message: `Room is full (max ${room.maxGuests} devices).`,
      };
    }

    const clientId = crypto.randomUUID();
    const baseName = sanitizeText(displayName, 24, 'Guest');
    const uniqueName = this.deduplicateName(room, baseName);

    const guestInfo: GuestInfo = {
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
    };

    room.guests.set(clientId, {
      info: guestInfo,
      ws,
      disconnectTimer: null,
      lastCommandAt: 0,
    });

    return { ok: true, room, clientId, rejoined: false };
  }

  private deduplicateName(room: ServerRoomRecord, baseName: string): string {
    const existingNames = new Set(
      Array.from(room.guests.values()).map((g) => g.info.name.toLowerCase())
    );
    if (!existingNames.has(baseName.toLowerCase())) {
      return baseName;
    }
    let idx = 2;
    while (existingNames.has(`${baseName} (${idx})`.toLowerCase())) {
      idx++;
    }
    return `${baseName.slice(0, 19)} (${idx})`;
  }

  handleDisconnect(code: string, clientId: string, immediate = false): void {
    const room = this.rooms.get(code);
    if (!room) return;
    const guest = room.guests.get(clientId);
    if (!guest) return;

    guest.ws = null;

    const finalizeRemoval = () => {
      const currentRoom = this.rooms.get(code);
      if (!currentRoom) return;
      const g = currentRoom.guests.get(clientId);
      if (!g || g.ws !== null) return; // reconnected during grace window

      const wasHost = g.info.isHost;
      currentRoom.guests.delete(clientId);

      if (currentRoom.guests.size === 0) {
        // Schedule full room + file cleanup if nobody reconnects within 2 minutes
        currentRoom.emptyCleanupTimer = setTimeout(() => {
          this.destroyRoom(code, 'Room expired due to inactivity');
        }, 120_000);
        return;
      }

      if (wasHost) {
        // Auto-promote the oldest remaining guest
        const sorted = Array.from(currentRoom.guests.values()).sort(
          (a, b) => a.info.joinedAt - b.info.joinedAt
        );
        const nextHost = sorted[0];
        if (nextHost) {
          nextHost.info.isHost = true;
          currentRoom.hostId = nextHost.info.id;
        }
      }

      this.broadcastState(currentRoom);
    };

    if (immediate) {
      finalizeRemoval();
    } else {
      if (guest.disconnectTimer) clearTimeout(guest.disconnectTimer);
      // 4.5s grace period so quick mobile network blips don't drop the user or steal host
      guest.disconnectTimer = setTimeout(finalizeRemoval, 4500);
    }
  }

  addTrack(code: string, track: ServerTrackRecord): boolean {
    const room = this.rooms.get(code);
    if (!room) return false;
    room.queue.push(track);
    if (!room.playback.trackId) {
      room.playback.trackId = track.meta.id;
      room.playback.positionSec = 0;
      room.playback.status = 'stopped';
    }
    this.broadcastState(room);
    return true;
  }

  getTrackFile(code: string, trackId: string): ServerTrackRecord | undefined {
    const room = this.rooms.get(code);
    if (!room) return undefined;
    return room.queue.find((t) => t.meta.id === trackId);
  }

  removeTrack(code: string, trackId: string): void {
    const room = this.rooms.get(code);
    if (!room) return;
    const idx = room.queue.findIndex((t) => t.meta.id === trackId);
    if (idx === -1) return;
    const [removed] = room.queue.splice(idx, 1);
    this.safeUnlink(removed.filePath);

    if (room.playback.trackId === trackId) {
      this.clearAdvanceTimer(room);
      const next = room.queue[idx] || room.queue[0] || null;
      room.playback = {
        status: 'stopped',
        trackId: next ? next.meta.id : null,
        serverStartTime: Date.now(),
        positionSec: 0,
        commandSeq: room.playback.commandSeq + 1,
      };
      this.broadcastPlayback(room, 'stop');
    }
    this.broadcastState(room);
  }

  reorderQueue(code: string, orderedIds: string[]): void {
    const room = this.rooms.get(code);
    if (!room) return;
    const byId = new Map(room.queue.map((t) => [t.meta.id, t]));
    const reordered: ServerTrackRecord[] = [];
    for (const id of orderedIds) {
      const item = byId.get(id);
      if (item) {
        reordered.push(item);
        byId.delete(id);
      }
    }
    // Preserve any tracks added concurrently that weren't in orderedIds
    for (const remaining of byId.values()) {
      reordered.push(remaining);
    }
    room.queue = reordered;
    this.broadcastState(room);
  }

  setTrackLrc(code: string, trackId: string, lrcContent: string): void {
    const room = this.rooms.get(code);
    if (!room) return;
    const track = room.queue.find((t) => t.meta.id === trackId);
    if (!track) return;
    track.meta.lrcContent = lrcContent;
    this.broadcastState(room);
  }

  getComputedPlaybackPosition(room: ServerRoomRecord, now = Date.now()): number {
    if (room.playback.status !== 'playing') {
      return room.playback.positionSec;
    }
    const elapsedSec = Math.max(0, (now - room.playback.serverStartTime) / 1000);
    return room.playback.positionSec + elapsedSec;
  }

  executePlaybackCommand(
    room: ServerRoomRecord,
    action: 'play' | 'pause' | 'resume' | 'seek' | 'next' | 'prev' | 'stop',
    opts?: { trackId?: string | null; positionSec?: number; leadTimeMs?: number }
  ): void {
    const now = Date.now();
    const leadMs = Math.min(1200, Math.max(500, opts?.leadTimeMs ?? 650));

    if (room.queue.length === 0) {
      this.clearAdvanceTimer(room);
      room.playback = {
        status: 'stopped',
        trackId: null,
        serverStartTime: now,
        positionSec: 0,
        commandSeq: room.playback.commandSeq + 1,
      };
      this.broadcastPlayback(room, 'stop');
      this.broadcastState(room);
      return;
    }

    const currentIdx = room.queue.findIndex((t) => t.meta.id === room.playback.trackId);
    const activeTrack = currentIdx >= 0 ? room.queue[currentIdx] : room.queue[0];

    if (action === 'stop') {
      this.clearAdvanceTimer(room);
      room.playback = {
        status: 'stopped',
        trackId: activeTrack.meta.id,
        serverStartTime: now + leadMs,
        positionSec: 0,
        commandSeq: room.playback.commandSeq + 1,
      };
      this.broadcastPlayback(room, 'stop');
      return;
    }

    if (action === 'pause') {
      this.clearAdvanceTimer(room);
      const currentPos = this.getComputedPlaybackPosition(room, now);
      const clampedPos =
        activeTrack.meta.durationSec > 0
          ? Math.min(currentPos, activeTrack.meta.durationSec)
          : currentPos;
      room.playback = {
        status: 'paused',
        trackId: activeTrack.meta.id,
        serverStartTime: now + 350,
        positionSec: clampedPos,
        commandSeq: room.playback.commandSeq + 1,
      };
      this.broadcastPlayback(room, 'pause');
      return;
    }

    if (action === 'resume' || action === 'play') {
      let targetTrack = activeTrack;
      let startPos = room.playback.status === 'paused' ? room.playback.positionSec : 0;

      if (opts?.trackId) {
        const found = room.queue.find((t) => t.meta.id === opts.trackId);
        if (found) {
          targetTrack = found;
          if (opts.trackId !== room.playback.trackId) {
            startPos = 0;
          }
        }
      }
      if (typeof opts?.positionSec === 'number' && Number.isFinite(opts.positionSec)) {
        startPos = Math.max(0, opts.positionSec);
      }

      const serverStartTime = now + leadMs;
      room.playback = {
        status: 'playing',
        trackId: targetTrack.meta.id,
        serverStartTime,
        positionSec: startPos,
        commandSeq: room.playback.commandSeq + 1,
      };
      this.scheduleAutoAdvance(room, targetTrack, startPos, serverStartTime);
      this.broadcastPlayback(room, action === 'resume' ? 'resume' : 'play');
      return;
    }

    if (action === 'seek') {
      const targetPos = Math.max(
        0,
        Math.min(
          opts?.positionSec ?? 0,
          activeTrack.meta.durationSec > 0 ? activeTrack.meta.durationSec : 86400
        )
      );
      const serverStartTime = now + leadMs;
      const wasPlaying = room.playback.status === 'playing';
      room.playback = {
        status: wasPlaying ? 'playing' : 'paused',
        trackId: activeTrack.meta.id,
        serverStartTime,
        positionSec: targetPos,
        commandSeq: room.playback.commandSeq + 1,
      };
      if (wasPlaying) {
        this.scheduleAutoAdvance(room, activeTrack, targetPos, serverStartTime);
      } else {
        this.clearAdvanceTimer(room);
      }
      this.broadcastPlayback(room, 'seek');
      return;
    }

    if (action === 'next' || action === 'prev') {
      const nextTrack = this.pickAdjacentTrack(room, currentIdx, action === 'next' ? 1 : -1);
      if (!nextTrack) {
        this.executePlaybackCommand(room, 'stop');
        return;
      }
      const serverStartTime = now + leadMs;
      room.playback = {
        status: 'playing',
        trackId: nextTrack.meta.id,
        serverStartTime,
        positionSec: 0,
        commandSeq: room.playback.commandSeq + 1,
      };
      this.scheduleAutoAdvance(room, nextTrack, 0, serverStartTime);
      this.broadcastPlayback(room, 'play');
    }
  }

  private pickAdjacentTrack(
    room: ServerRoomRecord,
    currentIdx: number,
    direction: 1 | -1
  ): ServerTrackRecord | null {
    if (room.queue.length === 0) return null;
    if (room.settings.shuffle && room.queue.length > 1) {
      const candidates = room.queue.filter((_, idx) => idx !== currentIdx);
      return candidates[Math.floor(Math.random() * candidates.length)] || room.queue[0];
    }
    const safeIdx = currentIdx < 0 ? 0 : currentIdx;
    const nextIdx = safeIdx + direction;
    if (nextIdx >= 0 && nextIdx < room.queue.length) {
      return room.queue[nextIdx];
    }
    if (room.settings.repeat === 'all') {
      return direction === 1 ? room.queue[0] : room.queue[room.queue.length - 1];
    }
    return null;
  }

  private clearAdvanceTimer(room: ServerRoomRecord): void {
    if (room.advanceTimer) {
      clearTimeout(room.advanceTimer);
      room.advanceTimer = null;
    }
  }

  private scheduleAutoAdvance(
    room: ServerRoomRecord,
    track: ServerTrackRecord,
    startPosSec: number,
    serverStartTime: number
  ): void {
    this.clearAdvanceTimer(room);
    if (!track.meta.durationSec || track.meta.durationSec <= 0) return;

    const remainingMs = Math.max(200, (track.meta.durationSec - startPosSec) * 1000);
    const triggerDelay = Math.max(200, serverStartTime - Date.now() + remainingMs);

    room.advanceTimer = setTimeout(() => {
      const currentRoom = this.rooms.get(room.code);
      if (!currentRoom || currentRoom.playback.status !== 'playing') return;
      if (currentRoom.playback.trackId !== track.meta.id) return;

      if (currentRoom.settings.repeat === 'one') {
        this.executePlaybackCommand(currentRoom, 'play', {
          trackId: track.meta.id,
          positionSec: 0,
          leadTimeMs: 550,
        });
        return;
      }

      const idx = currentRoom.queue.findIndex((t) => t.meta.id === track.meta.id);
      const next = this.pickAdjacentTrack(currentRoom, idx, 1);
      if (next) {
        this.executePlaybackCommand(currentRoom, 'play', {
          trackId: next.meta.id,
          positionSec: 0,
          leadTimeMs: 550,
        });
      } else {
        this.executePlaybackCommand(currentRoom, 'stop');
      }
    }, triggerDelay);
  }

  toggleCalibrationBeep(room: ServerRoomRecord, active: boolean, bpm = 120): void {
    const safeBpm = Math.min(180, Math.max(60, Math.round(bpm)));
    room.settings.calibrationActive = active;
    room.settings.calibrationBpm = safeBpm;
    room.calibrationAnchorTime = active ? Date.now() + 600 : 0;

    this.broadcast(room, {
      type: 'calibration:event',
      seq: room.seq++,
      active,
      bpm: safeBpm,
      serverBeatAnchorTime: room.calibrationAnchorTime,
    });
    this.broadcastState(room);
  }

  kickGuest(room: ServerRoomRecord, targetId: string): void {
    const guest = room.guests.get(targetId);
    if (!guest || guest.info.isHost) return;
    if (guest.disconnectTimer) clearTimeout(guest.disconnectTimer);
    if (guest.ws && guest.ws.readyState === 1) {
      this.sendToSocket(guest.ws, {
        type: 'room:kicked',
        seq: room.seq++,
        reason: 'Removed from the room by the host.',
      });
      guest.ws.close(1000, 'Kicked by host');
    }
    room.guests.delete(targetId);
    this.broadcastState(room);
  }

  transferHost(room: ServerRoomRecord, targetId: string): void {
    const currentHost = room.guests.get(room.hostId);
    const target = room.guests.get(targetId);
    if (!target) return;
    if (currentHost) currentHost.info.isHost = false;
    target.info.isHost = true;
    room.hostId = target.info.id;
    this.broadcastState(room);
  }

  destroyRoom(code: string, reason = 'Room ended by host'): void {
    const room = this.rooms.get(code);
    if (!room) return;
    this.clearAdvanceTimer(room);
    if (room.emptyCleanupTimer) clearTimeout(room.emptyCleanupTimer);
    if (room.calibrationInterval) clearInterval(room.calibrationInterval);

    for (const guest of room.guests.values()) {
      if (guest.disconnectTimer) clearTimeout(guest.disconnectTimer);
      if (guest.ws && guest.ws.readyState === 1) {
        this.sendToSocket(guest.ws, {
          type: 'room:closed',
          seq: room.seq++,
          reason,
        });
        guest.ws.close(1000, reason);
      }
    }

    for (const track of room.queue) {
      this.safeUnlink(track.filePath);
    }

    try {
      const roomDir = assertPathInsideRoot(UPLOAD_ROOT, path.join(UPLOAD_ROOT, code));
      fs.rmSync(roomDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }

    this.rooms.delete(code);
  }

  private safeUnlink(filePath: string): void {
    try {
      const safe = assertPathInsideRoot(UPLOAD_ROOT, filePath);
      if (fs.existsSync(safe)) {
        fs.unlinkSync(safe);
      }
    } catch {
      // ignore
    }
  }

  toSnapshot(room: ServerRoomRecord): RoomSnapshot {
    return {
      code: room.code,
      hostId: room.hostId,
      createdAt: room.createdAt,
      maxGuests: room.maxGuests,
      maxFileSizeMb: room.maxFileSizeMb,
      guests: Array.from(room.guests.values()).map((g) => ({ ...g.info })),
      queue: room.queue.map((t): TrackMetadata => ({ ...t.meta })),
      playback: { ...room.playback },
      settings: { ...room.settings },
    };
  }

  sendToSocket(ws: WebSocket | null, msg: ServerMessage): void {
    if (!ws || ws.readyState !== 1) return;
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // ignore closed socket error
    }
  }

  broadcast(room: ServerRoomRecord, msg: ServerMessage): void {
    const payload = JSON.stringify(msg);
    for (const guest of room.guests.values()) {
      if (guest.ws && guest.ws.readyState === 1) {
        try {
          guest.ws.send(payload);
        } catch {
          // ignore
        }
      }
    }
  }

  broadcastState(room: ServerRoomRecord): void {
    this.broadcast(room, {
      type: 'room:state',
      seq: room.seq++,
      serverTime: Date.now(),
      room: this.toSnapshot(room),
    });
  }

  broadcastPlayback(
    room: ServerRoomRecord,
    action: 'play' | 'pause' | 'resume' | 'seek' | 'stop'
  ): void {
    this.broadcast(room, {
      type: 'playback:event',
      seq: room.seq++,
      serverTime: Date.now(),
      action,
      playback: { ...room.playback },
    });
  }

  cleanupAll(): void {
    for (const code of Array.from(this.rooms.keys())) {
      this.destroyRoom(code, 'Server shutting down');
    }
  }
}
