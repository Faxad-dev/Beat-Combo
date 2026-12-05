# SyncBeat Architecture & Synchronization Protocol

## 1. Folder Structure

```text
/
├── server.ts                        # Express HTTP, WebSocket (/ws), Range streaming, LAN QR startup
├── server/
│   ├── roomStore.ts                 # In-memory rooms, host promotion, auto-advance, temp file cleanup
│   ├── sanitize.ts                  # Room code, text, LRC, audio MIME, and path confinement checks
│   └── types.ts                     # Server-only room/track/guest types
├── public/
│   ├── icon.svg                     # Vector PWA app icon
│   └── manifest.webmanifest         # Web App Manifest
├── src/
│   ├── main.tsx                     # React entry point
│   ├── index.css                    # Tailwind CSS v4, font variables, range slider styles
│   ├── App.tsx                      # Responsive 3-column desktop / bottom-tab mobile stage
│   ├── shared/
│   │   └── protocol.ts              # Shared Client/Server WebSocket schemas & snapshot types
│   ├── audio/
│   │   ├── SyncClock.ts             # NTP-style ping/pong clock estimator + EMA smoothing
│   │   └── AudioSyncEngine.ts       # Web Audio scheduler, getOutputTimestamp, drift loop, clicker
│   ├── hooks/
│   │   └── useSyncBeatRoom.ts       # Auto-reconnect WS client, sequence guards, preload, Wake Lock
│   ├── utils/
│   │   ├── id3Parser.ts             # Browser ID3/MP4/WAV metadata & cover art extractor
│   │   ├── lrcParser.ts             # Synced .lrc parser + binary search lookup
│   │   ├── wakeLock.ts              # Screen Wake Lock API + graceful HTTP fallback
│   │   └── mediaSession.ts          # Lock-screen Media Session API metadata & transport hooks
│   └── components/
│       ├── LandingView.tsx          # Create / Join room flow with live room metadata check
│       ├── AudioUnlockGate.tsx      # Mandatory iOS/Android AudioContext unlock gesture gate
│       ├── CircularPlayer.tsx       # Circular album art, progress ring, transport, lyrics, volume
│       ├── AudioVisualizer.tsx      # Canvas AnalyserNode visualizer (bars, circular, waveform)
│       ├── PartyModeOverlay.tsx     # Fullscreen shared-clock light show + live lyrics
│       ├── QueueDrawer.tsx          # Drag-and-drop (@dnd-kit) queue + audio/.lrc upload
│       ├── LobbyGuestsSheet.tsx     # Live guest telemetry + host controls (kick/lock/transfer)
│       ├── CalibrationModal.tsx     # -500/+500 ms slider + shared Calibration Beep metronome
│       └── ShareQrModal.tsx         # QR code + Copy Link + Web Share API
├── ARCHITECTURE.md
└── README.md
```

---

## 2. WebSocket Message Protocol (`/ws`)

Every message includes a monotonic `seq` number (`number`) to discard out-of-order frames.

### Client -> Server

| Message `type` | JSON Schema |
|---|---|
| `room:create` | `{ "type": "room:create", "seq": 1, "displayName": "DJ Maya" }` |
| `room:join` | `{ "type": "room:join", "seq": 1, "code": "A7K9P2", "displayName": "Alex", "clientId": "optional-uuid-for-reconnect" }` |
| `sync:ping` | `{ "type": "sync:ping", "seq": 2, "probeId": "m1a-9x", "clientSendTime": 14820.412 }` |
| `guest:status` | `{ "type": "guest:status", "seq": 3, "status": "ready", "downloadProgress": 100, "latencyMs": 14, "driftMs": -3, "manualOffsetMs": -180, "audioUnlocked": true }` |
| `playback:command` | `{ "type": "playback:command", "seq": 4, "action": "play\|pause\|resume\|seek\|next\|prev\|stop", "trackId": "uuid", "positionSec": 42.5, "leadTimeMs": 650 }` |
| `queue:reorder` | `{ "type": "queue:reorder", "seq": 5, "orderedIds": ["id1", "id2"] }` |
| `queue:remove` | `{ "type": "queue:remove", "seq": 6, "trackId": "uuid" }` |
| `track:set_lrc` | `{ "type": "track:set_lrc", "seq": 7, "trackId": "uuid", "lrcContent": "[00:12.40]Line" }` |
| `room:update_settings` | `{ "type": "room:update_settings", "seq": 8, "settings": { "guestsCanControlPlayback": true, "guestsCanAddSongs": false, "locked": false, "shuffle": false, "repeat": "all", "partyMode": true } }` |
| `host:action` | `{ "type": "host:action", "seq": 9, "action": "kick\|transfer_host\|end_room", "targetGuestId": "uuid" }` |
| `calibration:beep` | `{ "type": "calibration:beep", "seq": 10, "active": true, "bpm": 120 }` |
| `room:resync` | `{ "type": "room:resync", "seq": 11 }` |

### Server -> Client

| Message `type` | JSON Schema |
|---|---|
| `room:welcome` | `{ "type": "room:welcome", "seq": 1, "serverTime": 1796450000000, "clientId": "uuid", "room": RoomSnapshot }` |
| `sync:pong` | `{ "type": "sync:pong", "seq": 2, "probeId": "m1a-9x", "clientSendTime": 14820.412, "serverReceiveTime": 1796450000010, "serverSendTime": 1796450000011 }` |
| `room:state` | `{ "type": "room:state", "seq": 3, "serverTime": 1796450000120, "room": RoomSnapshot }` |
| `playback:event` | `{ "type": "playback:event", "seq": 4, "serverTime": 1796450000200, "action": "play\|pause\|resume\|seek\|stop", "playback": { "status": "playing", "trackId": "uuid", "serverStartTime": 1796450000850, "positionSec": 0, "commandSeq": 4 } }` |
| `calibration:event` | `{ "type": "calibration:event", "seq": 5, "active": true, "bpm": 120, "serverBeatAnchorTime": 1796450001000 }` |
| `room:kicked` | `{ "type": "room:kicked", "seq": 6, "reason": "Removed from the room by the host." }` |
| `room:closed` | `{ "type": "room:closed", "seq": 7, "reason": "Room closed by host." }` |
| `error` | `{ "type": "error", "seq": 0, "code": "ROOM_NOT_FOUND\|ROOM_LOCKED\|ROOM_FULL\|UNAUTHORIZED\|RATE_LIMITED\|BAD_REQUEST", "message": "..." }` |

---

## 3. Synchronization Algorithm (Pseudocode)

```text
// 1. NTP-Style Clock Estimation (SyncClock)
onJoinOrReconnect():
  send 18 sync:ping probes spaced 55 ms apart, recording t0 = performance.now()

onPong(probeId, t0, serverRx, serverTx):
  t3 = performance.now()
  rtt = max(0.1, (t3 - t0) - max(0, serverTx - serverRx))
  serverMid = (serverRx + serverTx) / 2
  clientMid = t0 + (t3 - t0) / 2
  offsetSample = serverMid - clientMid
  samples.push({ rtt, offsetSample }) (keep sliding window of 20)

  best = lowest 40% RTT samples sorted by rtt
  targetOffset = median(best.offsetSample)
  if !initialized:
    offsetMs = targetOffset
  else:
    // Smooth background updates every 5s (max 8 ms step) so audio never jumps
    offsetMs += clamp((targetOffset - offsetMs) * 0.25, -8, +8)

// 2. Scheduled Playback (AudioSyncEngine)
applyPlayback(serverStartTime, positionSec):
  calibratedPerfStart = (serverStartTime - offsetMs) + manualOffsetMs
  deltaMs = calibratedPerfStart - performance.now()

  if deltaMs >= 15:
    // Map performance.now() onto AudioContext timeline using getOutputTimestamp()
    ts = audioCtx.getOutputTimestamp()
    audioWhen = ts.contextTime + (calibratedPerfStart - ts.performanceTime) / 1000
    source.start(audioWhen, positionSec)
  else:
    // Late joiner or reconnect: jump directly to live position + 35 ms safety buffer
    elapsedSec = max(0, (performance.now() - calibratedPerfStart) / 1000)
    source.start(audioCtx.currentTime + 0.035, positionSec + elapsedSec + 0.035)

// 3. Drift Correction Loop (runs every 3.5 seconds while playing)
checkDrift():
  actualPosSec = segmentStartTrackSec + (audioCtx.currentTime - segmentStartAudioTime) * currentRate
  expectedPosSec = playback.positionSec + ((performance.now() + offsetMs) - playback.serverStartTime - manualOffsetMs) / 1000
  driftMs = (actualPosSec - expectedPosSec) * 1000

  if abs(driftMs) < 20:
    source.playbackRate = 1.0                          // In sync: do nothing
  else if abs(driftMs) <= 150:
    nudge = (driftMs > 0) ? 0.996 : 1.004              // Smooth pitch-imperceptible catchup
    source.playbackRate.setValueAtTime(nudge, audioCtx.currentTime)
  else:
    schedulePlayback(playback, forceImmediate = true)  // Hard atomic jump (>150 ms)
```
