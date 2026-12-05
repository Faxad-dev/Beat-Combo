import assert from 'node:assert/strict';

/**
 * SyncBeat Security Rules Adversarial Payload Specification (Phase 0 TDD)
 * Mirrors the exact invariants enforced by firestore.rules and firebase-blueprint.json
 * so every Dirty Dozen attack vector is deterministically verified against the rule model.
 */

interface MockAuth {
  uid: string;
  email_verified: boolean;
  email?: string;
}

interface RuleContext {
  auth: MockAuth | null;
  parentExists: boolean;
  parentOwnerId?: string;
  requestTime: string;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const DISPLAY_NAME_RE = /^[^\n\r]{1,24}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROOM_CODE_RE = /^[A-Z0-9]{6}$/;
const LABEL_RE = /^[^\n\r]{1,48}$/;
const ROLE_RE = /^(host|guest)$/;
const REPEAT_RE = /^(off|one|all)$/;
const TITLE_RE = /^[^\n\r]{1,120}$/;
const ARTIST_RE = /^[^\n\r]{1,80}$/;
const ALBUM_RE = /^[^\n\r]{0,80}$/;

function hasExactKeys(obj: Record<string, unknown>, required: string[], allowed: string[]): boolean {
  const keys = Object.keys(obj);
  return (
    required.every((k) => keys.includes(k)) &&
    keys.every((k) => allowed.includes(k))
  );
}

function isValidUserProfile(data: Record<string, unknown>, uid: string): boolean {
  const fields = [
    'ownerId',
    'displayName',
    'manualOffsetMs',
    'defaultVolume',
    'preferredPartyMode',
    'createdAt',
    'updatedAt',
  ];
  return (
    hasExactKeys(data, fields, fields) &&
    data.ownerId === uid &&
    typeof data.ownerId === 'string' &&
    VALID_ID_RE.test(data.ownerId) &&
    typeof data.displayName === 'string' &&
    data.displayName.length >= 1 &&
    data.displayName.length <= 24 &&
    DISPLAY_NAME_RE.test(data.displayName) &&
    typeof data.manualOffsetMs === 'number' &&
    Number.isFinite(data.manualOffsetMs) &&
    data.manualOffsetMs >= -500 &&
    data.manualOffsetMs <= 500 &&
    typeof data.defaultVolume === 'number' &&
    Number.isFinite(data.defaultVolume) &&
    data.defaultVolume >= 0 &&
    data.defaultVolume <= 1 &&
    typeof data.preferredPartyMode === 'boolean'
  );
}

function isValidPrivateInfo(data: Record<string, unknown>, uid: string): boolean {
  const fields = ['ownerId', 'email', 'createdAt', 'updatedAt'];
  return (
    hasExactKeys(data, fields, fields) &&
    data.ownerId === uid &&
    typeof data.email === 'string' &&
    data.email.length >= 3 &&
    data.email.length <= 254 &&
    EMAIL_RE.test(data.email)
  );
}

function isValidSavedRoomPreset(data: Record<string, unknown>, uid: string): boolean {
  const fields = [
    'ownerId',
    'roomCode',
    'label',
    'lastRole',
    'guestsCanControlPlayback',
    'guestsCanAddSongs',
    'partyMode',
    'repeatMode',
    'createdAt',
    'updatedAt',
  ];
  return (
    hasExactKeys(data, fields, fields) &&
    data.ownerId === uid &&
    typeof data.roomCode === 'string' &&
    data.roomCode.length === 6 &&
    ROOM_CODE_RE.test(data.roomCode) &&
    typeof data.label === 'string' &&
    data.label.length >= 1 &&
    data.label.length <= 48 &&
    LABEL_RE.test(data.label) &&
    typeof data.lastRole === 'string' &&
    ROLE_RE.test(data.lastRole) &&
    typeof data.guestsCanControlPlayback === 'boolean' &&
    typeof data.guestsCanAddSongs === 'boolean' &&
    typeof data.partyMode === 'boolean' &&
    typeof data.repeatMode === 'string' &&
    REPEAT_RE.test(data.repeatMode)
  );
}

function isValidSavedTrackMeta(data: Record<string, unknown>, uid: string): boolean {
  const fields = [
    'ownerId',
    'title',
    'artist',
    'album',
    'durationSec',
    'roomCode',
    'hasLyrics',
    'createdAt',
    'updatedAt',
  ];
  return (
    hasExactKeys(data, fields, fields) &&
    data.ownerId === uid &&
    typeof data.title === 'string' &&
    data.title.length >= 1 &&
    data.title.length <= 120 &&
    TITLE_RE.test(data.title) &&
    typeof data.artist === 'string' &&
    data.artist.length >= 1 &&
    data.artist.length <= 80 &&
    ARTIST_RE.test(data.artist) &&
    typeof data.album === 'string' &&
    data.album.length <= 80 &&
    ALBUM_RE.test(data.album) &&
    typeof data.durationSec === 'number' &&
    Number.isFinite(data.durationSec) &&
    data.durationSec >= 0 &&
    data.durationSec <= 7200 &&
    typeof data.roomCode === 'string' &&
    ROOM_CODE_RE.test(data.roomCode) &&
    typeof data.hasLyrics === 'boolean'
  );
}

function evaluateRule(
  op: 'get' | 'list' | 'create' | 'update',
  collection: 'users' | 'private' | 'savedRooms' | 'savedTracks',
  pathParams: { userId?: string; docId?: string },
  ctx: RuleContext,
  incoming?: Record<string, unknown>,
  existing?: Record<string, unknown>
): 'ALLOW' | 'PERMISSION_DENIED' {
  if (!ctx.auth || !ctx.auth.email_verified) return 'PERMISSION_DENIED';
  const uid = ctx.auth.uid;

  if (collection === 'users') {
    if (op === 'list') return 'PERMISSION_DENIED';
    if (!pathParams.userId || !VALID_ID_RE.test(pathParams.userId) || pathParams.userId !== uid) {
      return 'PERMISSION_DENIED';
    }
    if (op === 'get') return 'ALLOW';
    if (!incoming) return 'PERMISSION_DENIED';
    if (op === 'create') {
      if (incoming.createdAt !== ctx.requestTime || incoming.updatedAt !== ctx.requestTime) {
        return 'PERMISSION_DENIED';
      }
      return isValidUserProfile(incoming, uid) ? 'ALLOW' : 'PERMISSION_DENIED';
    }
    if (op === 'update' && existing) {
      const merged = { ...existing, ...incoming };
      const changed = Object.keys(incoming).filter((k) => incoming[k] !== existing[k]);
      const allowedChanged = ['displayName', 'manualOffsetMs', 'defaultVolume', 'preferredPartyMode', 'updatedAt'];
      if (
        merged.createdAt !== existing.createdAt ||
        merged.ownerId !== existing.ownerId ||
        merged.updatedAt !== ctx.requestTime ||
        !changed.every((k) => allowedChanged.includes(k)) ||
        !isValidUserProfile(merged, uid)
      ) {
        return 'PERMISSION_DENIED';
      }
      return 'ALLOW';
    }
  }

  if (!pathParams.userId || pathParams.userId !== uid || !VALID_ID_RE.test(pathParams.userId)) {
    return 'PERMISSION_DENIED';
  }

  if (collection === 'private') {
    if (op === 'list') return 'PERMISSION_DENIED';
    if (!pathParams.docId || !VALID_ID_RE.test(pathParams.docId)) return 'PERMISSION_DENIED';
    if (!ctx.parentExists || ctx.parentOwnerId !== uid) return 'PERMISSION_DENIED';
    if (op === 'get') return 'ALLOW';
    if (op === 'create' && incoming) {
      if (incoming.createdAt !== ctx.requestTime || incoming.updatedAt !== ctx.requestTime) {
        return 'PERMISSION_DENIED';
      }
      return isValidPrivateInfo(incoming, uid) ? 'ALLOW' : 'PERMISSION_DENIED';
    }
  }

  if (collection === 'savedRooms') {
    if (op === 'list') {
      return existing?.ownerId === uid ? 'ALLOW' : 'PERMISSION_DENIED';
    }
    if (!pathParams.docId || !VALID_ID_RE.test(pathParams.docId)) return 'PERMISSION_DENIED';
    if (!ctx.parentExists || ctx.parentOwnerId !== uid) return 'PERMISSION_DENIED';
    if (op === 'create' && incoming) {
      if (incoming.createdAt !== ctx.requestTime || incoming.updatedAt !== ctx.requestTime) {
        return 'PERMISSION_DENIED';
      }
      return isValidSavedRoomPreset(incoming, uid) ? 'ALLOW' : 'PERMISSION_DENIED';
    }
  }

  if (collection === 'savedTracks') {
    if (op === 'list') {
      return existing?.ownerId === uid ? 'ALLOW' : 'PERMISSION_DENIED';
    }
    if (!pathParams.docId || !VALID_ID_RE.test(pathParams.docId)) return 'PERMISSION_DENIED';
    if (!ctx.parentExists || ctx.parentOwnerId !== uid) return 'PERMISSION_DENIED';
    if (op === 'create' && incoming) {
      if (incoming.createdAt !== ctx.requestTime || incoming.updatedAt !== ctx.requestTime) {
        return 'PERMISSION_DENIED';
      }
      return isValidSavedTrackMeta(incoming, uid) ? 'ALLOW' : 'PERMISSION_DENIED';
    }
  }

  return 'PERMISSION_DENIED';
}

export function runDirtyDozenChecks(): void {
  const REQUEST_TIME = '2026-12-05T10:00:00Z';
  const attackerAuth: MockAuth = { uid: 'attacker_uid', email_verified: true };
  const userAuth: MockAuth = { uid: 'user_123', email_verified: true };

  // 1. Identity Spoofing (create another user's profile)
  assert.equal(
    evaluateRule(
      'create',
      'users',
      { userId: 'victim_uid_123' },
      { auth: attackerAuth, parentExists: false, requestTime: REQUEST_TIME },
      {
        ownerId: 'attacker_uid',
        displayName: 'Attacker',
        manualOffsetMs: 0,
        defaultVolume: 0.9,
        preferredPartyMode: false,
        createdAt: REQUEST_TIME,
        updatedAt: REQUEST_TIME,
      }
    ),
    'PERMISSION_DENIED'
  );

  // 2. OwnerId Hijack inside own document
  assert.equal(
    evaluateRule(
      'create',
      'users',
      { userId: 'attacker_uid' },
      { auth: attackerAuth, parentExists: false, requestTime: REQUEST_TIME },
      {
        ownerId: 'victim_uid_123',
        displayName: 'Spoofer',
        manualOffsetMs: 0,
        defaultVolume: 0.9,
        preferredPartyMode: false,
        createdAt: REQUEST_TIME,
        updatedAt: REQUEST_TIME,
      }
    ),
    'PERMISSION_DENIED'
  );

  // 3. Shadow field injection (isAdmin: true)
  assert.equal(
    evaluateRule(
      'create',
      'users',
      { userId: 'attacker_uid' },
      { auth: attackerAuth, parentExists: false, requestTime: REQUEST_TIME },
      {
        ownerId: 'attacker_uid',
        displayName: 'DJ',
        manualOffsetMs: 0,
        defaultVolume: 0.9,
        preferredPartyMode: false,
        isAdmin: true,
        createdAt: REQUEST_TIME,
        updatedAt: REQUEST_TIME,
      }
    ),
    'PERMISSION_DENIED'
  );

  // 4. Unverified Email Spoof Attack
  assert.equal(
    evaluateRule(
      'create',
      'private',
      { userId: 'user_123', docId: 'info' },
      {
        auth: { uid: 'user_123', email_verified: false },
        parentExists: true,
        parentOwnerId: 'user_123',
        requestTime: REQUEST_TIME,
      },
      {
        ownerId: 'user_123',
        email: 'faadaali.98@gmail.com',
        createdAt: REQUEST_TIME,
        updatedAt: REQUEST_TIME,
      }
    ),
    'PERMISSION_DENIED'
  );

  // 5. PII Blanket Read by Non-Owner
  assert.equal(
    evaluateRule(
      'get',
      'private',
      { userId: 'victim_uid_123', docId: 'info' },
      {
        auth: attackerAuth,
        parentExists: true,
        parentOwnerId: 'victim_uid_123',
        requestTime: REQUEST_TIME,
      }
    ),
    'PERMISSION_DENIED'
  );

  // 6. Path Variable ID Poisoning
  assert.equal(
    evaluateRule(
      'create',
      'savedRooms',
      { userId: 'user_123', docId: 'room$invalid..slash' },
      {
        auth: userAuth,
        parentExists: true,
        parentOwnerId: 'user_123',
        requestTime: REQUEST_TIME,
      },
      {
        ownerId: 'user_123',
        roomCode: 'AB12CD',
        label: 'Party',
        lastRole: 'host',
        guestsCanControlPlayback: false,
        guestsCanAddSongs: false,
        partyMode: false,
        repeatMode: 'all',
        createdAt: REQUEST_TIME,
        updatedAt: REQUEST_TIME,
      }
    ),
    'PERMISSION_DENIED'
  );

  // 7. Orphaned Subcollection Write Without Parent /users/{userId}
  assert.equal(
    evaluateRule(
      'create',
      'savedRooms',
      { userId: 'user_123', docId: 'preset_1' },
      {
        auth: userAuth,
        parentExists: false,
        requestTime: REQUEST_TIME,
      },
      {
        ownerId: 'user_123',
        roomCode: 'AB12CD',
        label: 'Orphan',
        lastRole: 'host',
        guestsCanControlPlayback: false,
        guestsCanAddSongs: false,
        partyMode: false,
        repeatMode: 'all',
        createdAt: REQUEST_TIME,
        updatedAt: REQUEST_TIME,
      }
    ),
    'PERMISSION_DENIED'
  );

  // 8. Client-Forged Timestamp Injection
  assert.equal(
    evaluateRule(
      'create',
      'users',
      { userId: 'user_123' },
      { auth: userAuth, parentExists: false, requestTime: REQUEST_TIME },
      {
        ownerId: 'user_123',
        displayName: 'DJ',
        manualOffsetMs: 0,
        defaultVolume: 0.9,
        preferredPartyMode: false,
        createdAt: '2020-01-01T00:00:00Z',
        updatedAt: '2020-01-01T00:00:00Z',
      }
    ),
    'PERMISSION_DENIED'
  );

  // 9. Immutable createdAt Tampering on Update
  const existingProfile = {
    ownerId: 'user_123',
    displayName: 'DJ',
    manualOffsetMs: 0,
    defaultVolume: 0.9,
    preferredPartyMode: false,
    createdAt: '2026-12-05T09:00:00Z',
    updatedAt: '2026-12-05T09:00:00Z',
  };
  assert.equal(
    evaluateRule(
      'update',
      'users',
      { userId: 'user_123' },
      { auth: userAuth, parentExists: true, parentOwnerId: 'user_123', requestTime: REQUEST_TIME },
      { displayName: 'DJ2', createdAt: REQUEST_TIME, updatedAt: REQUEST_TIME },
      existingProfile
    ),
    'PERMISSION_DENIED'
  );

  // 10. Value Poisoning on Calibration Offset
  assert.equal(
    evaluateRule(
      'update',
      'users',
      { userId: 'user_123' },
      { auth: userAuth, parentExists: true, parentOwnerId: 'user_123', requestTime: REQUEST_TIME },
      { manualOffsetMs: 999999, updatedAt: REQUEST_TIME },
      existingProfile
    ),
    'PERMISSION_DENIED'
  );

  // 11. Oversized String Bomb in Track Metadata
  assert.equal(
    evaluateRule(
      'create',
      'savedTracks',
      { userId: 'user_123', docId: 'track_1' },
      { auth: userAuth, parentExists: true, parentOwnerId: 'user_123', requestTime: REQUEST_TIME },
      {
        ownerId: 'user_123',
        title: 'A'.repeat(125),
        artist: 'DJ',
        album: '',
        durationSec: 180,
        roomCode: 'AB12CD',
        hasLyrics: false,
        createdAt: REQUEST_TIME,
        updatedAt: REQUEST_TIME,
      }
    ),
    'PERMISSION_DENIED'
  );

  // 12. Blanket Collection List on /users
  assert.equal(
    evaluateRule(
      'list',
      'users',
      {},
      { auth: attackerAuth, parentExists: false, requestTime: REQUEST_TIME }
    ),
    'PERMISSION_DENIED'
  );
}

if (typeof process !== 'undefined' && process.argv[1]?.endsWith('firestore.rules.test.ts')) {
  runDirtyDozenChecks();
  console.log('All 12 Dirty Dozen security assertions returned PERMISSION_DENIED.');
}
