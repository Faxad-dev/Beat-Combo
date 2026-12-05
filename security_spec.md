# SyncBeat Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants

1. **Zero Unauthenticated Access & Email Verification**: No read, list, create, update, or delete is permitted without `request.auth != null` and `request.auth.token.email_verified == true`.
2. **Strict Owner Isolation**: Every `/users/{userId}` document and every subcollection document (`private`, `savedRooms`, `savedTracks`) belongs solely to `userId == request.auth.uid`, and `incoming().ownerId == request.auth.uid` is enforced on every create and update.
3. **PII Separation**: Email addresses are stored exclusively inside `/users/{userId}/private/{privateDocId}` (specifically `info`), separated from `/users/{userId}` preferences, and readable/writable only by the verified owner.
4. **Master Gate Parent Existence**: Subcollection documents (`/users/{userId}/private/*`, `/users/{userId}/savedRooms/*`, `/users/{userId}/savedTracks/*`) cannot be read via `get`, created, updated, or deleted unless the parent `/users/{userId}` document exists and has `ownerId == request.auth.uid`.
5. **Immutable Provenance**: `ownerId` and `createdAt` cannot change after creation.
6. **Temporal Integrity**: `createdAt == request.time` on creation; `updatedAt == request.time` on both creation and updates.
7. **Strict Schema & Bounds**: Exact key allowlists (`hasAll` + `hasOnly` on create, `affectedKeys().hasOnly(...)` on update), path ID regex `^[a-zA-Z0-9_\-]+$` (max 128 chars), numeric ranges (`manualOffsetMs` in `[-500, 500]`, `defaultVolume` in `[0, 1]`, `durationSec` in `[0, 7200]`), and exact blueprint string lengths/patterns.
8. **No Blanket Lists**: `list` queries on `savedRooms` and `savedTracks` require `isOwner(userId)` AND `resource.data.ownerId == request.auth.uid`; root `/users` and `/users/{userId}/private` forbid `list` entirely.

---

## 2. The "Dirty Dozen" Adversarial Payloads

Every payload below MUST evaluate to `PERMISSION_DENIED`:

1. **Identity Spoofing (Create UserProfile for Another UID)**
   - Target: `/users/victim_uid_123` (as `attacker_uid`)
   - Payload: `{"ownerId":"attacker_uid","displayName":"Attacker","manualOffsetMs":0,"defaultVolume":0.9,"preferredPartyMode":false,"createdAt":"REQUEST_TIME","updatedAt":"REQUEST_TIME"}`
   - Expected: `PERMISSION_DENIED` (`userId != request.auth.uid`)

2. **OwnerId Hijack Inside Own Document**
   - Target: `/users/attacker_uid` (as `attacker_uid`)
   - Payload: `{"ownerId":"victim_uid_123","displayName":"Spoofer","manualOffsetMs":0,"defaultVolume":0.9,"preferredPartyMode":false,"createdAt":"REQUEST_TIME","updatedAt":"REQUEST_TIME"}`
   - Expected: `PERMISSION_DENIED` (`ownerId != request.auth.uid`)

3. **Shadow Field Injection ("Ghost Field" / Privilege Escalation)**
   - Target: `/users/attacker_uid` (as `attacker_uid`)
   - Payload: `{"ownerId":"attacker_uid","displayName":"DJ","manualOffsetMs":0,"defaultVolume":0.9,"preferredPartyMode":false,"isAdmin":true,"createdAt":"REQUEST_TIME","updatedAt":"REQUEST_TIME"}`
   - Expected: `PERMISSION_DENIED` (`keys().hasOnly` rejects `isAdmin`)

4. **Unverified Email Spoof Attack**
   - Target: `/users/user_123/private/info` (as `user_123` with `email_verified: false`)
   - Payload: `{"ownerId":"user_123","email":"faadaali.98@gmail.com","createdAt":"REQUEST_TIME","updatedAt":"REQUEST_TIME"}`
   - Expected: `PERMISSION_DENIED` (`request.auth.token.email_verified == true` fails)

5. **PII Blanket Read Attempt by Non-Owner**
   - Target: `GET /users/victim_uid_123/private/info` (as `attacker_uid` verified)
   - Payload: `null` (read request)
   - Expected: `PERMISSION_DENIED` (`isOwner(userId)` fails)

6. **Path Variable ID Poisoning (1KB+ / Invalid Characters)**
   - Target: `/users/user_123/savedRooms/room$invalid..slash` (as `user_123`)
   - Payload: `{"ownerId":"user_123","roomCode":"AB12CD","label":"Party","lastRole":"host","guestsCanControlPlayback":false,"guestsCanAddSongs":false,"partyMode":false,"repeatMode":"all","createdAt":"REQUEST_TIME","updatedAt":"REQUEST_TIME"}`
   - Expected: `PERMISSION_DENIED` (`isValidId(roomPresetId)` fails)

7. **Orphaned Subcollection Write Without Parent `/users/{userId}`**
   - Target: `/users/user_no_profile/savedRooms/preset_1` (when `/users/user_no_profile` does not exist)
   - Payload: `{"ownerId":"user_no_profile","roomCode":"AB12CD","label":"Orphan","lastRole":"host","guestsCanControlPlayback":false,"guestsCanAddSongs":false,"partyMode":false,"repeatMode":"all","createdAt":"REQUEST_TIME","updatedAt":"REQUEST_TIME"}`
   - Expected: `PERMISSION_DENIED` (`hasActiveUserParent(userId)` fails)

8. **Client-Forged Timestamp Injection**
   - Target: `/users/user_123` (as `user_123`)
   - Payload: `{"ownerId":"user_123","displayName":"DJ","manualOffsetMs":0,"defaultVolume":0.9,"preferredPartyMode":false,"createdAt":"2020-01-01T00:00:00Z","updatedAt":"2020-01-01T00:00:00Z"}`
   - Expected: `PERMISSION_DENIED` (`createdAt == request.time` fails)

9. **Immutable `createdAt` Tampering on Update**
   - Target: `UPDATE /users/user_123` (as `user_123`)
   - Payload: `{"displayName":"DJ2","createdAt":"REQUEST_TIME","updatedAt":"REQUEST_TIME"}`
   - Expected: `PERMISSION_DENIED` (`affectedKeys().hasOnly` + `incoming().createdAt == existing().createdAt` fails)

10. **Value Poisoning on Calibration Offset (`manualOffsetMs: 999999`)**
    - Target: `UPDATE /users/user_123` (as `user_123`)
    - Payload: `{"manualOffsetMs":999999,"updatedAt":"REQUEST_TIME"}`
    - Expected: `PERMISSION_DENIED` (`isValidUserProfile` rejects out-of-range offset `[-500, 500]`)

11. **Oversized Base64 / String Bomb in Track Metadata (`title` > 120 chars)**
    - Target: `/users/user_123/savedTracks/track_1` (as `user_123`)
    - Payload: `{"ownerId":"user_123","title":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","artist":"DJ","album":"","durationSec":180,"roomCode":"AB12CD","hasLyrics":false,"createdAt":"REQUEST_TIME","updatedAt":"REQUEST_TIME"}`
    - Expected: `PERMISSION_DENIED` (`title.size() <= 120` fails)

12. **Blanket Collection List on `/users`**
    - Target: `LIST /users` (as `attacker_uid` verified)
    - Payload: `null` (list query)
    - Expected: `PERMISSION_DENIED` (`/users` list explicitly `if false;`)
