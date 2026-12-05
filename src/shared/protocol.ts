/**
 * Shared SyncBeat WebSocket protocol, room schemas, and constants.
 * Used identically by both the Node.js server and React Web Audio client.
 */

export type GuestStatus =
  | 'connecting'
  | 'downloading'
  | 'decoding'
  | 'ready'
  | 'out_of_sync'
  | 'error';

export type SyncQuality = 'good' | 'fair' | 'poor';

export type RepeatMode = 'off' | 'all' | 'one';

export type VisualizerMode = 'bars' | 'circular' | 'waveform';

export interface GuestInfo {
  id: string;
  name: string;
  isHost: boolean;
  joinedAt: number;
  status: GuestStatus;
  downloadProgress: number; // 0-100
  latencyMs: number; // median RTT in ms
  driftMs: number; // last reported playback drift in ms
  syncQuality: SyncQuality;
  manualOffsetMs: number;
  audioUnlocked: boolean;
}

export interface TrackMetadata {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  addedBy: string;
  addedAt: number;
  downloadUrl: string;
  coverDataUrl?: string;
  lrcContent?: string;
  iosWarning?: boolean;
}

export interface RoomSettings {
  guestsCanControlPlayback: boolean;
  guestsCanAddSongs: boolean;
  locked: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  partyMode: boolean;
  calibrationActive: boolean;
  calibrationBpm: number;
}

export interface PlaybackState {
  status: 'stopped' | 'playing' | 'paused';
  trackId: string | null;
  /** Authoritative server timestamp (epoch ms) when track position was anchorPositionSec */
  serverStartTime: number;
  /** Position in seconds at serverStartTime */
  positionSec: number;
  /** Monotonic command counter to drop out-of-order commands */
  commandSeq: number;
}

export interface RoomSnapshot {
  code: string;
  hostId: string;
  createdAt: number;
  maxGuests: number;
  maxFileSizeMb: number;
  guests: GuestInfo[];
  queue: TrackMetadata[];
  playback: PlaybackState;
  settings: RoomSettings;
}

/* ============================================================================
 * Client -> Server WebSocket Messages
 * ============================================================================ */

export interface ClientCreateRoomMsg {
  type: 'room:create';
  seq: number;
  displayName: string;
}

export interface ClientJoinRoomMsg {
  type: 'room:join';
  seq: number;
  code: string;
  displayName: string;
  clientId?: string;
}

export interface ClientPingMsg {
  type: 'sync:ping';
  seq: number;
  probeId: string;
  clientSendTime: number;
}

export interface ClientStatusMsg {
  type: 'guest:status';
  seq: number;
  status: GuestStatus;
  downloadProgress: number;
  latencyMs: number;
  driftMs: number;
  manualOffsetMs: number;
  audioUnlocked: boolean;
}

export interface ClientPlaybackCmdMsg {
  type: 'playback:command';
  seq: number;
  action: 'play' | 'pause' | 'resume' | 'seek' | 'next' | 'prev' | 'stop';
  trackId?: string | null;
  positionSec?: number;
  /** Future lead time requested in ms (server enforces 500-800ms safety window) */
  leadTimeMs?: number;
}

export interface ClientQueueReorderMsg {
  type: 'queue:reorder';
  seq: number;
  orderedIds: string[];
}

export interface ClientQueueRemoveMsg {
  type: 'queue:remove';
  seq: number;
  trackId: string;
}

export interface ClientTrackLrcMsg {
  type: 'track:set_lrc';
  seq: number;
  trackId: string;
  lrcContent: string;
}

export interface ClientRoomSettingsMsg {
  type: 'room:update_settings';
  seq: number;
  settings: Partial<RoomSettings>;
}

export interface ClientHostActionMsg {
  type: 'host:action';
  seq: number;
  action: 'kick' | 'transfer_host' | 'end_room';
  targetGuestId?: string;
}

export interface ClientCalibrationBeepMsg {
  type: 'calibration:beep';
  seq: number;
  active: boolean;
  bpm?: number;
}

export interface ClientSyncRequestMsg {
  type: 'room:resync';
  seq: number;
}

export type ClientMessage =
  | ClientCreateRoomMsg
  | ClientJoinRoomMsg
  | ClientPingMsg
  | ClientStatusMsg
  | ClientPlaybackCmdMsg
  | ClientQueueReorderMsg
  | ClientQueueRemoveMsg
  | ClientTrackLrcMsg
  | ClientRoomSettingsMsg
  | ClientHostActionMsg
  | ClientCalibrationBeepMsg
  | ClientSyncRequestMsg;

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type ClientMessagePayload = DistributiveOmit<ClientMessage, 'seq'>;

/* ============================================================================
 * Server -> Client WebSocket Messages
 * ============================================================================ */

export interface ServerWelcomeMsg {
  type: 'room:welcome';
  seq: number;
  serverTime: number;
  clientId: string;
  room: RoomSnapshot;
}

export interface ServerPongMsg {
  type: 'sync:pong';
  seq: number;
  probeId: string;
  clientSendTime: number;
  serverReceiveTime: number;
  serverSendTime: number;
}

export interface ServerStateSyncMsg {
  type: 'room:state';
  seq: number;
  serverTime: number;
  room: RoomSnapshot;
}

export interface ServerPlaybackEventMsg {
  type: 'playback:event';
  seq: number;
  serverTime: number;
  action: 'play' | 'pause' | 'resume' | 'seek' | 'stop';
  playback: PlaybackState;
}

export interface ServerCalibrationEventMsg {
  type: 'calibration:event';
  seq: number;
  active: boolean;
  bpm: number;
  /** First beat timestamp on the server clock */
  serverBeatAnchorTime: number;
}

export interface ServerKickedMsg {
  type: 'room:kicked';
  seq: number;
  reason: string;
}

export interface ServerRoomClosedMsg {
  type: 'room:closed';
  seq: number;
  reason: string;
}

export interface ServerErrorMsg {
  type: 'error';
  seq: number;
  code:
    | 'ROOM_NOT_FOUND'
    | 'ROOM_LOCKED'
    | 'ROOM_FULL'
    | 'UNAUTHORIZED'
    | 'RATE_LIMITED'
    | 'BAD_REQUEST'
    | 'TRACK_NOT_FOUND';
  message: string;
}

export type ServerMessage =
  | ServerWelcomeMsg
  | ServerPongMsg
  | ServerStateSyncMsg
  | ServerPlaybackEventMsg
  | ServerCalibrationEventMsg
  | ServerKickedMsg
  | ServerRoomClosedMsg
  | ServerErrorMsg;
