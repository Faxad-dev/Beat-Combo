import type { WebSocket } from 'ws';
import type {
  GuestInfo,
  PlaybackState,
  RoomSettings,
  TrackMetadata,
} from '../src/shared/protocol.ts';

export interface ServerTrackRecord {
  meta: TrackMetadata;
  filePath: string;
}

export interface ServerGuestRecord {
  info: GuestInfo;
  ws: WebSocket | null;
  disconnectTimer: ReturnType<typeof setTimeout> | null;
  lastCommandAt: number;
}

export interface ServerRoomRecord {
  code: string;
  createdAt: number;
  hostId: string;
  maxGuests: number;
  maxFileSizeMb: number;
  guests: Map<string, ServerGuestRecord>;
  queue: ServerTrackRecord[];
  playback: PlaybackState;
  settings: RoomSettings;
  seq: number;
  advanceTimer: ReturnType<typeof setTimeout> | null;
  emptyCleanupTimer: ReturnType<typeof setTimeout> | null;
  calibrationInterval: ReturnType<typeof setInterval> | null;
  calibrationAnchorTime: number;
}
