import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import type { RepeatMode } from '../shared/protocol.ts';
import { db, handleFirestoreError, OperationType } from './firebase.ts';

// Synchronized verbatim with firebase-blueprint.json & firestore.rules
export const BLUEPRINT_CONSTRAINTS = {
  OWNER_ID_MAX_LEN: 128,
  OWNER_ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  DISPLAY_NAME_MIN_LEN: 1,
  DISPLAY_NAME_MAX_LEN: 24,
  DISPLAY_NAME_PATTERN: /^[^\n\r]{1,24}$/,
  EMAIL_MIN_LEN: 3,
  EMAIL_MAX_LEN: 254,
  EMAIL_PATTERN: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  ROOM_CODE_LEN: 6,
  ROOM_CODE_PATTERN: /^[A-Z0-9]{6}$/,
  LABEL_MIN_LEN: 1,
  LABEL_MAX_LEN: 48,
  LABEL_PATTERN: /^[^\n\r]{1,48}$/,
  ROLE_PATTERN: /^(host|guest)$/,
  REPEAT_PATTERN: /^(off|one|all)$/,
  TITLE_MIN_LEN: 1,
  TITLE_MAX_LEN: 120,
  TITLE_PATTERN: /^[^\n\r]{1,120}$/,
  ARTIST_MIN_LEN: 1,
  ARTIST_MAX_LEN: 80,
  ARTIST_PATTERN: /^[^\n\r]{1,80}$/,
  ALBUM_MAX_LEN: 80,
  ALBUM_PATTERN: /^[^\n\r]{0,80}$/,
  OFFSET_MIN: -500,
  OFFSET_MAX: 500,
  VOLUME_MIN: 0,
  VOLUME_MAX: 1,
  DURATION_MIN: 0,
  DURATION_MAX: 7200,
} as const;

export interface CloudUserProfile {
  ownerId: string;
  displayName: string;
  manualOffsetMs: number;
  defaultVolume: number;
  preferredPartyMode: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CloudSavedRoom {
  id: string;
  ownerId: string;
  roomCode: string;
  label: string;
  lastRole: 'host' | 'guest';
  guestsCanControlPlayback: boolean;
  guestsCanAddSongs: boolean;
  partyMode: boolean;
  repeatMode: RepeatMode;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CloudSavedTrack {
  id: string;
  ownerId: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  roomCode: string;
  hasLyrics: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

function stripLineBreaks(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function sanitizeDisplayName(value: string, fallback = 'Listener'): string {
  const clean = stripLineBreaks(value).slice(0, BLUEPRINT_CONSTRAINTS.DISPLAY_NAME_MAX_LEN).trim();
  if (!clean || !BLUEPRINT_CONSTRAINTS.DISPLAY_NAME_PATTERN.test(clean)) {
    return fallback.slice(0, BLUEPRINT_CONSTRAINTS.DISPLAY_NAME_MAX_LEN);
  }
  return clean;
}

export function sanitizeRoomCode(value: string): string {
  const clean = value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (!BLUEPRINT_CONSTRAINTS.ROOM_CODE_PATTERN.test(clean)) {
    throw new Error('Room code must be exactly 6 uppercase alphanumeric characters.');
  }
  return clean;
}

export function sanitizeLabel(value: string, fallback = 'Saved Party'): string {
  const clean = stripLineBreaks(value).slice(0, BLUEPRINT_CONSTRAINTS.LABEL_MAX_LEN).trim();
  if (!clean || !BLUEPRINT_CONSTRAINTS.LABEL_PATTERN.test(clean)) {
    return fallback.slice(0, BLUEPRINT_CONSTRAINTS.LABEL_MAX_LEN);
  }
  return clean;
}

export function sanitizeTrackTitle(value: string): string {
  const clean = stripLineBreaks(value).slice(0, BLUEPRINT_CONSTRAINTS.TITLE_MAX_LEN).trim() || 'Untitled Track';
  return BLUEPRINT_CONSTRAINTS.TITLE_PATTERN.test(clean) ? clean : 'Untitled Track';
}

export function sanitizeTrackArtist(value: string): string {
  const clean = stripLineBreaks(value).slice(0, BLUEPRINT_CONSTRAINTS.ARTIST_MAX_LEN).trim() || 'Unknown Artist';
  return BLUEPRINT_CONSTRAINTS.ARTIST_PATTERN.test(clean) ? clean : 'Unknown Artist';
}

export function sanitizeTrackAlbum(value: string): string {
  const clean = stripLineBreaks(value).slice(0, BLUEPRINT_CONSTRAINTS.ALBUM_MAX_LEN).trim();
  return BLUEPRINT_CONSTRAINTS.ALBUM_PATTERN.test(clean) ? clean : '';
}

export function clampOffsetMs(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(BLUEPRINT_CONSTRAINTS.OFFSET_MIN, Math.min(BLUEPRINT_CONSTRAINTS.OFFSET_MAX, Math.round(val)));
}

export function clampVolume(val: number): number {
  if (!Number.isFinite(val)) return 0.9;
  return Math.max(BLUEPRINT_CONSTRAINTS.VOLUME_MIN, Math.min(BLUEPRINT_CONSTRAINTS.VOLUME_MAX, Math.round(val * 100) / 100));
}

export function clampDurationSec(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(BLUEPRINT_CONSTRAINTS.DURATION_MIN, Math.min(BLUEPRINT_CONSTRAINTS.DURATION_MAX, Math.round(val * 10) / 10));
}

export function buildSafeDocId(prefix: string, rawKey: string): string {
  const normalized = `${prefix}_${rawKey}`
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 96);
  return BLUEPRINT_CONSTRAINTS.OWNER_ID_PATTERN.test(normalized) ? normalized : `${prefix}_${Date.now()}`;
}

function timestampToMs(ts: unknown): number {
  if (ts && typeof ts === 'object' && 'toMillis' in ts && typeof (ts as Timestamp).toMillis === 'function') {
    return (ts as Timestamp).toMillis();
  }
  return Date.now();
}

function assertValidUid(uid: string): void {
  if (!uid || uid.length > BLUEPRINT_CONSTRAINTS.OWNER_ID_MAX_LEN || !BLUEPRINT_CONSTRAINTS.OWNER_ID_PATTERN.test(uid)) {
    throw new Error('Invalid Firebase user identifier.');
  }
}

export async function ensureUserProfileAndPrivateInfo(
  user: User,
  defaults?: { displayName?: string; manualOffsetMs?: number; defaultVolume?: number }
): Promise<CloudUserProfile> {
  assertValidUid(user.uid);
  const profilePath = `users/${user.uid}`;
  const profileRef = doc(db, 'users', user.uid);

  let existingProfile: CloudUserProfile | null = null;
  try {
    const snap = await getDoc(profileRef);
    if (snap.exists()) {
      const data = snap.data();
      existingProfile = {
        ownerId: String(data.ownerId || user.uid),
        displayName: sanitizeDisplayName(String(data.displayName || user.displayName || 'Listener')),
        manualOffsetMs: clampOffsetMs(Number(data.manualOffsetMs ?? 0)),
        defaultVolume: clampVolume(Number(data.defaultVolume ?? 0.9)),
        preferredPartyMode: Boolean(data.preferredPartyMode ?? false),
        createdAtMs: timestampToMs(data.createdAt),
        updatedAtMs: timestampToMs(data.updatedAt),
      };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, profilePath);
  }

  if (!existingProfile) {
    const displayName = sanitizeDisplayName(
      defaults?.displayName || user.displayName || 'Listener'
    );
    const manualOffsetMs = clampOffsetMs(defaults?.manualOffsetMs ?? 0);
    const defaultVolume = clampVolume(defaults?.defaultVolume ?? 0.9);
    const payload = {
      ownerId: user.uid,
      displayName,
      manualOffsetMs,
      defaultVolume,
      preferredPartyMode: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(profileRef, payload);
      existingProfile = {
        ownerId: user.uid,
        displayName,
        manualOffsetMs,
        defaultVolume,
        preferredPartyMode: false,
        createdAtMs: Date.now(),
        updatedAtMs: Date.now(),
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, profilePath);
    }
  }

  // Ensure isolated PII doc (/users/{uid}/private/info) exists when user has verified email
  if (user.email && BLUEPRINT_CONSTRAINTS.EMAIL_PATTERN.test(user.email)) {
    const email = user.email.trim().slice(0, BLUEPRINT_CONSTRAINTS.EMAIL_MAX_LEN);
    const privatePath = `users/${user.uid}/private/info`;
    const privateRef = doc(db, 'users', user.uid, 'private', 'info');
    try {
      const privateSnap = await getDoc(privateRef);
      if (!privateSnap.exists()) {
        try {
          await setDoc(privateRef, {
            ownerId: user.uid,
            email,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.CREATE, privatePath);
        }
      } else if (privateSnap.data().email !== email) {
        try {
          await updateDoc(privateRef, {
            email,
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, privatePath);
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, privatePath);
    }
  }

  return existingProfile;
}

export async function updateCloudUserPreferences(
  uid: string,
  updates: {
    displayName?: string;
    manualOffsetMs?: number;
    defaultVolume?: number;
    preferredPartyMode?: boolean;
  }
): Promise<void> {
  assertValidUid(uid);
  const path = `users/${uid}`;
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };

  if (updates.displayName !== undefined) {
    payload.displayName = sanitizeDisplayName(updates.displayName);
  }
  if (updates.manualOffsetMs !== undefined) {
    payload.manualOffsetMs = clampOffsetMs(updates.manualOffsetMs);
  }
  if (updates.defaultVolume !== undefined) {
    payload.defaultVolume = clampVolume(updates.defaultVolume);
  }
  if (updates.preferredPartyMode !== undefined) {
    payload.preferredPartyMode = Boolean(updates.preferredPartyMode);
  }

  try {
    await updateDoc(doc(db, 'users', uid), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function fetchSavedRooms(uid: string): Promise<CloudSavedRoom[]> {
  assertValidUid(uid);
  const path = `users/${uid}/savedRooms`;
  try {
    const q = query(
      collection(db, 'users', uid, 'savedRooms'),
      where('ownerId', '==', uid),
      limit(25)
    );
    const snap = await getDocs(q);
    const items: CloudSavedRoom[] = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        roomCode: String(data.roomCode || ''),
        label: String(data.label || ''),
        lastRole: data.lastRole === 'host' ? 'host' : 'guest',
        guestsCanControlPlayback: Boolean(data.guestsCanControlPlayback),
        guestsCanAddSongs: Boolean(data.guestsCanAddSongs),
        partyMode: Boolean(data.partyMode),
        repeatMode:
          data.repeatMode === 'off' || data.repeatMode === 'one' || data.repeatMode === 'all'
            ? data.repeatMode
            : 'all',
        createdAtMs: timestampToMs(data.createdAt),
        updatedAtMs: timestampToMs(data.updatedAt),
      };
    });
    return items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function upsertSavedRoom(
  uid: string,
  input: {
    roomCode: string;
    label: string;
    lastRole: 'host' | 'guest';
    guestsCanControlPlayback: boolean;
    guestsCanAddSongs: boolean;
    partyMode: boolean;
    repeatMode: RepeatMode;
  }
): Promise<CloudSavedRoom> {
  assertValidUid(uid);
  const roomCode = sanitizeRoomCode(input.roomCode);
  const label = sanitizeLabel(input.label, `Room ${roomCode}`);
  const lastRole = BLUEPRINT_CONSTRAINTS.ROLE_PATTERN.test(input.lastRole) ? input.lastRole : 'guest';
  const repeatMode: RepeatMode = BLUEPRINT_CONSTRAINTS.REPEAT_PATTERN.test(input.repeatMode)
    ? input.repeatMode
    : 'all';
  const docId = buildSafeDocId('room', roomCode);
  const path = `users/${uid}/savedRooms/${docId}`;
  const ref = doc(db, 'users', uid, 'savedRooms', docId);

  let exists = false;
  let createdAtMs = Date.now();
  try {
    const snap = await getDoc(ref);
    exists = snap.exists();
    if (exists) {
      createdAtMs = timestampToMs(snap.data()?.createdAt);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (exists) {
    try {
      await updateDoc(ref, {
        roomCode,
        label,
        lastRole,
        guestsCanControlPlayback: Boolean(input.guestsCanControlPlayback),
        guestsCanAddSongs: Boolean(input.guestsCanAddSongs),
        partyMode: Boolean(input.partyMode),
        repeatMode,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  } else {
    try {
      await setDoc(ref, {
        ownerId: uid,
        roomCode,
        label,
        lastRole,
        guestsCanControlPlayback: Boolean(input.guestsCanControlPlayback),
        guestsCanAddSongs: Boolean(input.guestsCanAddSongs),
        partyMode: Boolean(input.partyMode),
        repeatMode,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  return {
    id: docId,
    ownerId: uid,
    roomCode,
    label,
    lastRole,
    guestsCanControlPlayback: Boolean(input.guestsCanControlPlayback),
    guestsCanAddSongs: Boolean(input.guestsCanAddSongs),
    partyMode: Boolean(input.partyMode),
    repeatMode,
    createdAtMs,
    updatedAtMs: Date.now(),
  };
}

export async function removeSavedRoom(uid: string, docId: string): Promise<void> {
  assertValidUid(uid);
  assertValidUid(docId);
  const path = `users/${uid}/savedRooms/${docId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'savedRooms', docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchSavedTracks(uid: string): Promise<CloudSavedTrack[]> {
  assertValidUid(uid);
  const path = `users/${uid}/savedTracks`;
  try {
    const q = query(
      collection(db, 'users', uid, 'savedTracks'),
      where('ownerId', '==', uid),
      limit(25)
    );
    const snap = await getDocs(q);
    const items: CloudSavedTrack[] = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        title: String(data.title || 'Untitled Track'),
        artist: String(data.artist || 'Unknown Artist'),
        album: String(data.album || ''),
        durationSec: clampDurationSec(Number(data.durationSec ?? 0)),
        roomCode: String(data.roomCode || '000000'),
        hasLyrics: Boolean(data.hasLyrics),
        createdAtMs: timestampToMs(data.createdAt),
        updatedAtMs: timestampToMs(data.updatedAt),
      };
    });
    return items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function upsertSavedTrack(
  uid: string,
  input: {
    trackId: string;
    title: string;
    artist: string;
    album: string;
    durationSec: number;
    roomCode: string;
    hasLyrics: boolean;
  }
): Promise<CloudSavedTrack> {
  assertValidUid(uid);
  const title = sanitizeTrackTitle(input.title);
  const artist = sanitizeTrackArtist(input.artist);
  const album = sanitizeTrackAlbum(input.album);
  const durationSec = clampDurationSec(input.durationSec);
  const roomCode = sanitizeRoomCode(input.roomCode);
  const docId = buildSafeDocId('trk', input.trackId || `${title}_${artist}`);
  const path = `users/${uid}/savedTracks/${docId}`;
  const ref = doc(db, 'users', uid, 'savedTracks', docId);

  let exists = false;
  let createdAtMs = Date.now();
  try {
    const snap = await getDoc(ref);
    exists = snap.exists();
    if (exists) {
      createdAtMs = timestampToMs(snap.data()?.createdAt);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (exists) {
    try {
      await updateDoc(ref, {
        title,
        artist,
        album,
        durationSec,
        roomCode,
        hasLyrics: Boolean(input.hasLyrics),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  } else {
    try {
      await setDoc(ref, {
        ownerId: uid,
        title,
        artist,
        album,
        durationSec,
        roomCode,
        hasLyrics: Boolean(input.hasLyrics),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  return {
    id: docId,
    ownerId: uid,
    title,
    artist,
    album,
    durationSec,
    roomCode,
    hasLyrics: Boolean(input.hasLyrics),
    createdAtMs,
    updatedAtMs: Date.now(),
  };
}

export async function removeSavedTrack(uid: string, docId: string): Promise<void> {
  assertValidUid(uid);
  assertValidUid(docId);
  const path = `users/${uid}/savedTracks/${docId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'savedTracks', docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
