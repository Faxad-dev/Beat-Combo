# SyncBeat — Synchronized Multi-Phone Party Speaker System

SyncBeat turns every phone in the same room into one unified, millisecond-synchronized speaker system directly in the browser—no native app install required. Each device downloads and decodes the active track into the Web Audio API (`AudioBuffer`) and schedules playback against a shared NTP-style WebSocket clock.

> For the folder layout, complete WebSocket JSON protocol, and sync algorithm pseudocode, see [`ARCHITECTURE.md`](./ARCHITECTURE.md).

---

## Features at a Glance

- **Sub-30 ms Local Wi-Fi Sync**: 18-sample initial NTP ping/pong burst (lowest-40% RTT median filter) + 5 s smoothed background re-sync + `AudioContext.getOutputTimestamp()` hardware pipeline mapping.
- **3-Tier Drift Correction**: `< 20 ms` ignored, `20–150 ms` gently steered with `playbackRate` (`0.995–1.005`), `> 150 ms` atomic restart at exact shared-clock position.
- **Bluetooth Speaker Calibration**: Per-device `-500 ms` to `+500 ms` slider (`5 ms` steps, saved in `localStorage`) + host-triggered **Calibration Beep Mode** (synchronized metronome click across all phones).
- **Mobile-First & Cross-Platform**: Works on Android Chrome and iOS Safari with mandatory autoplay unlock gate, background/screen-lock resume recovery, Media Session lock-screen metadata, and Screen Wake Lock (with graceful HTTP fallback).
- **Party Features**: Drag-and-drop queue, background next-track preloading for gapless playback, browser ID3/album-art extraction, `.lrc` synced lyrics, `AnalyserNode` visualizer (`Bars`, `Circular`, `Waveform`), and fullscreen synchronized **Party Mode** visuals.
- **Host Controls**: Kick guest, transfer host, lock room, guest permission toggles, auto-promotion of oldest guest if host disconnects, and automatic audio file cleanup when a room ends.

---

## Mode A: Local Mode (Laptop + Phones on Same Wi-Fi / Hotspot, No Internet Needed)

1. Install dependencies:
   ```bash
   npm install
   ```
2. Start the server in Local Mode:
   ```bash
   SYNCBEAT_MODE=local npm run dev
   ```
3. On startup, SyncBeat detects your laptop's LAN IPv4 address (for example `http://192.168.1.42:3000`) and prints both the URL and a **scannable QR code** directly in your terminal.
4. Connect all phones to the same Wi-Fi network (or a phone's personal hotspot), scan the terminal QR code, and tap **Create Room** or **Join Room**.

> **Tip for Best Local Sync**: Put the host laptop on 5 GHz Wi-Fi (or connect all phones to a dedicated phone hotspot) and disable router "AP/Client Isolation" if phones cannot reach the laptop IP.

---

## Mode B: Cloud Mode (Render / Railway / Fly.io over HTTPS)

1. Build the frontend bundle:
   ```bash
   npm run build
   ```
2. Set environment variables:
   ```bash
   NODE_ENV=production
   SYNCBEAT_MODE=cloud
   PORT=3000
   MAX_FILE_SIZE_MB=30
   MAX_GUESTS_PER_ROOM=20
   ```
3. Start the production server:
   ```bash
   npm start
   ```
4. Ensure your platform proxies WebSockets (`Upgrade: websocket`) on `/ws` over `wss://` (Render, Railway, and Fly.io support this automatically on HTTPS).

---

## Getting HTTPS in Local Mode (Wake Lock & PWA Install)

Modern browsers require a **secure context (`HTTPS`)** for `navigator.wakeLock` (keeping the phone screen awake) and PWA home-screen installation. SyncBeat works over plain `http://<LAN_IP>:3000` with graceful fallbacks, or you can enable HTTPS in 2 minutes:

### Option 1: Cloudflare Quick Tunnel (Easiest if internet is available)
```bash
cloudflared tunnel --url http://localhost:3000
```
Share the printed `https://*.trycloudflare.com` URL (or scan the in-app Invite QR code once opened on that URL).

### Option 2: `mkcert` + Reverse Proxy (100% Offline LAN HTTPS)
1. Install `mkcert` on your laptop and generate a local trusted cert for your LAN IP:
   ```bash
   mkcert -install
   mkcert 192.168.1.42 localhost 127.0.0.1
   ```
2. Run Caddy or Nginx in front of port `3000` using that cert, and install the `mkcert` root CA (`rootCA.pem`) on guest phones if you want zero browser certificate warnings.

---

## How to Calibrate Sync with Bluetooth Speakers

Bluetooth speakers add **100 ms to 300 ms** of wireless DSP latency after the phone outputs audio, which makes a Bluetooth speaker sound slightly behind phones playing from their built-in speakers.

1. Pair your Bluetooth speaker in your phone's normal OS Bluetooth settings (do **not** use Web Bluetooth).
2. Tap **Sync** in the SyncBeat top bar to open **Sync Fine-Tune**.
3. Have the host tap **Start Calibration Beeps** (120 BPM metronome click played simultaneously on every device).
4. Place the Bluetooth speaker next to a reference phone playing through its built-in speaker.
5. Drag the Bluetooth phone's slider **to the left** (negative offset, typically `-150 ms` to `-240 ms`) using `5 ms` fine-tune taps until the two clicks merge into one sharp single click.
6. Your offset is automatically saved in `localStorage` for future songs.

---

## Troubleshooting

- **No sound on iPhone / iOS Safari**:
  1. Ensure you tapped **Enable Audio & Sync** on the unlock prompt.
  2. Flip the physical **Silent/Ring switch** on the side of the iPhone off (or connect headphones/Bluetooth), and raise media volume.
  3. If the track is `.ogg` or `.flac`, re-encode or upload `.mp3` / `.m4a` (AAC) / `.wav`—iOS Safari's `decodeAudioData` does not reliably decode OGG/FLAC.
- **Music pauses when screen locks**:
  - Web Audio playback in mobile browsers can suspend if the OS aggressively sleeps background tabs. Keep the browser foregrounded; use HTTPS (`cloudflared` or `mkcert`) so Screen Wake Lock keeps the display awake automatically.
- **One phone drifts out of sync**:
  - Tap **Sync** -> check **Network RTT** and **Clock Drift**. If Wi-Fi power-saving mode caused a spike, switching tabs off/back or waiting 5 seconds triggers automatic drift correction (`>150 ms` snaps immediately).
- **Upload fails ("File exceeds 30 MB")**:
  - Increase `MAX_FILE_SIZE_MB` in `.env` and restart the server, or compress large WAV files to 256 kbps MP3 / M4A.

---

## Manual Test Plan

### 1. 2-Device Test (Baseline & Bluetooth Offset)
1. **Setup**: Laptop (Host, Chrome) + 1 Phone (Guest, iOS Safari or Android Chrome) on same Wi-Fi.
2. **Join & Unlock**: Create room on laptop, scan QR on phone, tap **Enable Audio & Sync**.
3. **Upload & Play**: Upload a 3–5 minute MP3 with embedded cover art + optional `.lrc` lyrics. Verify both show `"Ready"`, then press **Play**.
4. **Verify**:
   - Confirm zero echo/flanging when phones are side-by-side.
   - Test **Pause**, **Seek** to `1:30`, **Resume**, and **Party Mode** color transitions.
   - Lock the guest phone screen for 10 seconds, unlock it, return to Safari/Chrome, and verify it automatically resumes and re-aligns within 2 seconds.
   - Pair a Bluetooth speaker to Phone 2, enable **Calibration Beep Mode**, and dial in `-180 ms` until unified.

### 2. 5-Device Test (Mixed iOS + Android + Late Joiner + Disconnects)
1. **Setup**: 1 Host + 4 Guests (mix of iPhone Safari and Android Chrome).
2. **Pre-Start Readiness**: Upload two tracks (`Track A` and `Track B`). Verify the lobby shows `Downloading X%` -> `Decoding` -> `Ready` for all 5 devices, and `Track B` preloads silently once `Track A` starts.
3. **Late Joiner**: Have a 5th phone join **mid-song** at `0:45`. Verify it downloads `Track A`, unlocks audio, and drops straight into `0:48` in sync without interrupting the other 4 devices.
4. **Reconnect & Host Promotion**:
   - Toggle Airplane Mode on Guest 3 for 6 seconds, then turn it off -> confirm automatic WebSocket reconnect (`reconnecting` banner clears) and automatic mid-song resync.
   - Close the Host tab completely -> verify after ~4.5 seconds the oldest remaining guest is promoted to Host automatically.

### 3. 10-Device Stress Test (Hotspot / Party Load)
1. **Setup**: 10 phones connected to a local router or 5 GHz hotspot, server running with `SYNCBEAT_MODE=local`.
2. **Queue & Permissions**: Upload 5 songs, reorder tracks via drag-and-drop, toggle **Guests can add songs**, and test **Lock room** (confirm an 11th device receives `"This room is locked by the host"`).
3. **Verify**: All 10 devices maintain `In Sync` / `Good` (`< 30 ms` drift) across track transitions and **Party Mode** flashes in unison across all 10 screens.

### 4. Measuring Objective Sync Accuracy (Waveform Offset Method)
To measure exact millisecond sync accuracy between two phones:
1. Enable **Calibration Beep Mode** at `120 BPM` (or play a sharp percussive click track).
2. Place **Phone A** 10 cm to the left of a third recording device (laptop mic or voice recorder) and **Phone B** 10 cm to the right (or record a stereo voice memo / Audacity capture with both speakers equidistant from the mic).
3. Record 10 seconds of clicks (about 20 beats).
4. Open the recorded `.wav` / `.m4a` in **Audacity** (or any DAW), zoom into individual beat transients at millisecond resolution:
   - If the two speakers are slightly out of sync, you will see two distinct transient spikes per beat.
   - Measure `Δt` in milliseconds from the start of spike 1 to spike 2 across 10 beats and compute the average (`mean |Δt|`).
   - Target on local 5 GHz Wi-Fi: **`< 30 ms`** (typically `5–18 ms` after initial NTP convergence).
