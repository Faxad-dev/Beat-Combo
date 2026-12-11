import type { GuestStatus, PlaybackState, TrackMetadata } from '../shared/protocol.ts';
import { getApiUrl } from '../lib/backendUrl.ts';
import type { SyncClock } from './SyncClock.ts';

const CALIBRATION_STORAGE_KEY = 'syncbeat_manual_offset_ms';
const VOLUME_STORAGE_KEY = 'syncbeat_local_volume';

export interface EngineTelemetry {
  status: GuestStatus;
  downloadProgress: number;
  driftMs: number;
  audioUnlocked: boolean;
  errorMessage?: string;
}

interface DecodedEntry {
  trackId: string;
  buffer: AudioBuffer;
  lastUsedAt: number;
}

export class AudioSyncEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private activeSource: AudioBufferSourceNode | null = null;

  private clock: SyncClock;
  private buffers = new Map<string, DecodedEntry>();
  private loadingPromises = new Map<string, Promise<AudioBuffer>>();
  private failedTrackIds = new Set<string>();

  private currentPlayback: PlaybackState = {
    status: 'stopped',
    trackId: null,
    serverStartTime: 0,
    positionSec: 0,
    commandSeq: 0,
  };
  private lastAppliedSeq = -1;

  // Accurate position integrator for drift measurement across rate nudges
  private playbackActive = false;
  private segmentStartAudioTime = 0;
  private segmentStartTrackSec = 0;
  private currentRate = 1.0;

  private manualOffsetMs = 0;
  private volume = 0.9;
  private muted = false;
  private unlocked = false;

  private driftInterval: ReturnType<typeof setInterval> | null = null;
  private calibrationTimer: ReturnType<typeof setInterval> | null = null;
  private calibrationActive = false;
  private calibrationBpm = 120;
  private calibrationAnchorServerMs = 0;
  private nextCalibrationBeatIndex = 0;

  private onTelemetry: (t: EngineTelemetry) => void;
  private onNeedResync: () => void;
  private trackDataResolver:
    | ((track: TrackMetadata, onProgress: (pct: number) => void) => Promise<ArrayBuffer>)
    | null = null;
  private latestTelemetry: EngineTelemetry = {
    status: 'connecting',
    downloadProgress: 0,
    driftMs: 0,
    audioUnlocked: false,
  };

  private freqData = new Uint8Array(128);
  private timeData = new Uint8Array(256);

  constructor(
    clock: SyncClock,
    onTelemetry: (t: EngineTelemetry) => void,
    onNeedResync: () => void
  ) {
    this.clock = clock;
    this.onTelemetry = onTelemetry;
    this.onNeedResync = onNeedResync;

    try {
      const savedOffset = localStorage.getItem(CALIBRATION_STORAGE_KEY);
      if (savedOffset !== null) {
        const parsed = Number(savedOffset);
        if (Number.isFinite(parsed)) {
          this.manualOffsetMs = Math.min(500, Math.max(-500, Math.round(parsed)));
        }
      }
      const savedVol = localStorage.getItem(VOLUME_STORAGE_KEY);
      if (savedVol !== null) {
        const parsed = Number(savedVol);
        if (Number.isFinite(parsed)) {
          this.volume = Math.min(1, Math.max(0, parsed));
        }
      }
    } catch {
      // ignore storage errors
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
      window.addEventListener('pageshow', this.handleVisibilityChange);
    }
  }

  private handleVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      void this.ensureResumed().then((resumed) => {
        if (resumed) {
          this.onNeedResync();
        }
      });
    }
  };

  setTrackDataResolver(
    resolver:
      | ((track: TrackMetadata, onProgress: (pct: number) => void) => Promise<ArrayBuffer>)
      | null
  ): void {
    this.trackDataResolver = resolver;
  }

  private emitTelemetry(partial: Partial<EngineTelemetry>): void {
    this.latestTelemetry = { ...this.latestTelemetry, ...partial };
    this.onTelemetry(this.latestTelemetry);
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.82;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;

      this.analyser.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
      this.timeData = new Uint8Array(this.analyser.fftSize);

      this.ctx.onstatechange = () => {
        if (this.ctx && this.ctx.state === 'suspended' && this.unlocked) {
          this.unlocked = false;
          this.emitTelemetry({ audioUnlocked: false });
        }
      };

      this.startDriftLoop();
    }
    return this.ctx;
  }

  /** Must be called directly inside a user tap/click handler (required by iOS Safari) */
  async unlock(): Promise<boolean> {
    try {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') {
        await Promise.race([
          ctx.resume(),
          new Promise<void>((resolve) => setTimeout(resolve, 650)),
        ]);
      }
      // Play a 1-sample silent buffer to permanently unlock hardware output on iOS Safari
      const silent = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start(0);
      src.stop(ctx.currentTime + 0.001);

      this.unlocked = ctx.state === 'running';
      this.emitTelemetry({ audioUnlocked: this.unlocked });
      return this.unlocked;
    } catch {
      this.unlocked = false;
      this.emitTelemetry({ audioUnlocked: false });
      return false;
    }
  }

  async ensureResumed(): Promise<boolean> {
    if (!this.ctx) return false;
    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        return false;
      }
    }
    const isRunning = this.ctx.state === 'running';
    if (isRunning !== this.unlocked) {
      this.unlocked = isRunning;
      this.emitTelemetry({ audioUnlocked: isRunning });
    }
    return isRunning;
  }

  isUnlocked(): boolean {
    return this.unlocked && this.ctx?.state === 'running';
  }

  getManualOffsetMs(): number {
    return this.manualOffsetMs;
  }

  setManualOffsetMs(offsetMs: number): void {
    const clamped = Math.min(500, Math.max(-500, Math.round(offsetMs / 5) * 5));
    this.manualOffsetMs = clamped;
    try {
      localStorage.setItem(CALIBRATION_STORAGE_KEY, String(clamped));
    } catch {
      // ignore
    }
    // Re-apply current playback so offset change takes effect immediately
    if (this.currentPlayback.status === 'playing' && this.currentPlayback.trackId) {
      void this.schedulePlayback(this.currentPlayback, true);
    }
  }

  getVolume(): number {
    return this.volume;
  }

  setVolume(val: number): void {
    this.volume = Math.min(1, Math.max(0, val));
    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, String(this.volume));
    } catch {
      // ignore
    }
    if (this.masterGain && this.ctx) {
      const target = this.muted ? 0 : this.volume;
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      const target = this.muted ? 0 : this.volume;
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
    }
  }

  /**
   * Maps a target performance.now() timestamp (ms) onto AudioContext.currentTime (seconds),
   * accounting for getOutputTimestamp() and hardware output latency when available.
   */
  private perfTimeToAudioTime(targetPerfMs: number): number {
    const ctx = this.ensureContext();
    const nowPerf = performance.now();
    const nowAudio = ctx.currentTime;

    if (typeof ctx.getOutputTimestamp === 'function') {
      const ts = ctx.getOutputTimestamp();
      if (
        ts &&
        typeof ts.contextTime === 'number' &&
        typeof ts.performanceTime === 'number' &&
        ts.performanceTime > 0 &&
        ts.contextTime > 0 &&
        Math.abs(ts.performanceTime - nowPerf) < 5000
      ) {
        const deltaSec = (targetPerfMs - ts.performanceTime) / 1000;
        return ts.contextTime + deltaSec;
      }
    }

    const baseLat = (ctx as AudioContext & { baseLatency?: number }).baseLatency || 0;
    const outLat = (ctx as AudioContext & { outputLatency?: number }).outputLatency || 0;
    const totalHardwareLatencySec = baseLat + outLat;
    return nowAudio + (targetPerfMs - nowPerf) / 1000 - totalHardwareLatencySec;
  }

  /**
   * Returns how many seconds of the track are currently hitting the speaker output.
   */
  getCurrentPlaybackPositionSec(): number {
    if (!this.playbackActive || !this.ctx || this.currentPlayback.status !== 'playing') {
      return this.currentPlayback.positionSec;
    }
    const elapsedAudioSec = Math.max(0, this.ctx.currentTime - this.segmentStartAudioTime);
    return this.segmentStartTrackSec + elapsedAudioSec * this.currentRate;
  }

  getExpectedServerPositionSec(): number {
    if (this.currentPlayback.status !== 'playing' || !this.clock.isSynced()) {
      return this.currentPlayback.positionSec;
    }
    const serverNow = this.clock.getServerNow();
    return Math.max(0, this.currentPlayback.positionSec + (serverNow - this.currentPlayback.serverStartTime) / 1000);
  }

  hasDecodedTrack(trackId: string): boolean {
    return this.buffers.has(trackId);
  }

  isLoadingTrack(trackId: string): boolean {
    return this.loadingPromises.has(trackId);
  }

  hasFailedTrack(trackId: string): boolean {
    return this.failedTrackIds.has(trackId);
  }

  clearFailedTrack(trackId?: string): void {
    if (trackId) {
      this.failedTrackIds.delete(trackId);
    } else {
      this.failedTrackIds.clear();
    }
  }

  getTrackDurationSec(trackId: string): number {
    return this.buffers.get(trackId)?.buffer.duration || 0;
  }

  markLobbyReady(): void {
    if (this.latestTelemetry.status === 'connecting') {
      this.emitTelemetry({ status: 'ready', downloadProgress: 100, errorMessage: undefined });
    }
  }

  resetSession(): void {
    this.stopActiveSource(0);
    this.playbackActive = false;
    this.lastAppliedSeq = -1;
    this.failedTrackIds.clear();
    this.currentPlayback = {
      status: 'stopped',
      trackId: null,
      serverStartTime: 0,
      positionSec: 0,
      commandSeq: 0,
    };
    this.setCalibrationBeep(false, 120, 0);
  }

  async ensureTrackLoaded(track: TrackMetadata, backgroundPreload = false): Promise<AudioBuffer> {
    const cached = this.buffers.get(track.id);
    if (cached) {
      cached.lastUsedAt = Date.now();
      if (!backgroundPreload) {
        this.emitTelemetry({ status: 'ready', downloadProgress: 100, errorMessage: undefined });
      }
      return cached.buffer;
    }

    const existingPromise = this.loadingPromises.get(track.id);
    if (existingPromise) {
      return existingPromise;
    }

    const promise = (async () => {
      try {
        if (!backgroundPreload) {
          this.emitTelemetry({ status: 'downloading', downloadProgress: 0, errorMessage: undefined });
        }

        let arrayBuffer: ArrayBuffer;

        if (this.trackDataResolver || track.downloadUrl.startsWith('rtc://')) {
          if (!this.trackDataResolver) {
            throw new Error('Peer audio transport is not connected.');
          }
          let lastPct = -1;
          arrayBuffer = await this.trackDataResolver(track, (pct) => {
            if (!backgroundPreload) {
              const clamped = Math.min(100, Math.max(0, Math.round(pct)));
              if (clamped >= lastPct + 4 || clamped >= 99) {
                lastPct = clamped;
                this.emitTelemetry({ status: 'downloading', downloadProgress: clamped });
              }
            }
          });
        } else {
          const response = await fetch(getApiUrl(track.downloadUrl));
          if (!response.ok) {
            throw new Error(`HTTP ${response.status} downloading track`);
          }

          const totalBytes = Number(response.headers.get('content-length')) || track.sizeBytes || 0;

          if (response.body && typeof response.body.getReader === 'function') {
            const reader = response.body.getReader();
            const chunks: Uint8Array[] = [];
            let received = 0;
            let lastPct = -1;

            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value) {
                chunks.push(value);
                received += value.byteLength;
                if (!backgroundPreload && totalBytes > 0) {
                  const pct = Math.min(99, Math.round((received / totalBytes) * 100));
                  if (pct >= lastPct + 4 || pct === 99) {
                    lastPct = pct;
                    this.emitTelemetry({ status: 'downloading', downloadProgress: pct });
                  }
                }
              }
            }

            const merged = new Uint8Array(received);
            let offset = 0;
            for (const chunk of chunks) {
              merged.set(chunk, offset);
              offset += chunk.byteLength;
            }
            arrayBuffer = merged.buffer;
          } else {
            arrayBuffer = await response.arrayBuffer();
          }
        }

        if (!backgroundPreload) {
          this.emitTelemetry({ status: 'decoding', downloadProgress: 100 });
        }

        const ctx = this.ensureContext();
        const decoded = await new Promise<AudioBuffer>((resolve, reject) => {
          const maybePromise = ctx.decodeAudioData(
            arrayBuffer.slice(0),
            (buf) => resolve(buf),
            (err) => reject(err || new Error('Failed to decode audio'))
          );
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then(resolve, reject);
          }
        });

        // Evict oldest buffers if cache exceeds 2 tracks to protect low-memory phones
        if (this.buffers.size >= 2) {
          let oldestId: string | null = null;
          let oldestTime = Infinity;
          for (const [id, entry] of this.buffers.entries()) {
            if (id !== this.currentPlayback.trackId && entry.lastUsedAt < oldestTime) {
              oldestTime = entry.lastUsedAt;
              oldestId = id;
            }
          }
          if (oldestId) {
            this.buffers.delete(oldestId);
          }
        }

        this.buffers.set(track.id, {
          trackId: track.id,
          buffer: decoded,
          lastUsedAt: Date.now(),
        });
        this.failedTrackIds.delete(track.id);

        if (!backgroundPreload) {
          this.emitTelemetry({ status: 'ready', downloadProgress: 100, errorMessage: undefined });
        }
        return decoded;
      } catch (err) {
        this.failedTrackIds.add(track.id);
        const msg =
          track.iosWarning
            ? 'This audio format (OGG/FLAC) is not supported on this device browser.'
            : err instanceof Error
              ? err.message
              : 'Failed to decode audio file';
        if (!backgroundPreload) {
          this.emitTelemetry({ status: 'error', errorMessage: msg });
        }
        throw err;
      } finally {
        this.loadingPromises.delete(track.id);
      }
    })();

    this.loadingPromises.set(track.id, promise);
    return promise;
  }

  async applyPlaybackState(playback: PlaybackState, track?: TrackMetadata): Promise<void> {
    if (playback.commandSeq < this.lastAppliedSeq) {
      return; // drop out-of-order stale command
    }

    const isSameSeq = playback.commandSeq === this.lastAppliedSeq;
    const isAlreadyPlayingSameTrack =
      this.playbackActive &&
      this.activeSource !== null &&
      playback.status === 'playing' &&
      this.currentPlayback.trackId === playback.trackId;

    // Ignore redundant room:state broadcasts if this commandSeq was already applied
    if (isSameSeq && (playback.status !== 'playing' || isAlreadyPlayingSameTrack)) {
      return;
    }

    this.lastAppliedSeq = playback.commandSeq;
    this.currentPlayback = { ...playback };

    if (!playback.trackId || playback.status === 'stopped' || playback.status === 'paused') {
      const stopPerf = playback.serverStartTime
        ? this.clock.serverTimeToPerfTime(playback.serverStartTime)
        : performance.now();
      const delaySec = Math.max(0, (stopPerf - performance.now()) / 1000);
      this.stopActiveSource(delaySec);
      this.playbackActive = false;
      this.emitTelemetry({ driftMs: 0 });
      return;
    }

    if (track) {
      try {
        await this.ensureTrackLoaded(track, false);
      } catch {
        return;
      }
    }

    // Re-check in case a newer command superseded while downloading/decoding
    if (playback.commandSeq < this.lastAppliedSeq) {
      return;
    }

    await this.schedulePlayback(playback, false);
  }

  private async schedulePlayback(playback: PlaybackState, forceImmediate: boolean): Promise<void> {
    if (!playback.trackId) return;
    const entry = this.buffers.get(playback.trackId);
    if (!entry) return;

    const ctx = this.ensureContext();
    await this.ensureResumed();

    this.stopActiveSource(0);

    const buffer = entry.buffer;
    entry.lastUsedAt = Date.now();

    // Calculate target start in performance.now() timeline including manual calibration offset
    const serverStartPerf = this.clock.serverTimeToPerfTime(playback.serverStartTime);
    const calibratedStartPerf = serverStartPerf + this.manualOffsetMs;
    const nowPerf = performance.now();
    const deltaMs = calibratedStartPerf - nowPerf;

    let startAudioTime: number;
    let startOffsetSec: number;

    if (!forceImmediate && deltaMs >= 15) {
      startAudioTime = this.perfTimeToAudioTime(calibratedStartPerf);
      // Guard against AudioContext currentTime underflow
      if (startAudioTime < ctx.currentTime + 0.01) {
        const missed = ctx.currentTime + 0.02 - startAudioTime;
        startAudioTime = ctx.currentTime + 0.02;
        startOffsetSec = playback.positionSec + missed;
      } else {
        startOffsetSec = playback.positionSec;
      }
    } else {
      // Late join / reconnect / hard resync: start 35ms ahead on AudioContext timeline
      const safetyLeadSec = 0.035;
      const elapsedSinceStartSec = Math.max(0, (nowPerf - calibratedStartPerf) / 1000);
      startAudioTime = ctx.currentTime + safetyLeadSec;
      startOffsetSec = playback.positionSec + elapsedSinceStartSec + safetyLeadSec;
    }

    if (startOffsetSec >= buffer.duration) {
      this.playbackActive = false;
      return;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = 1.0;
    source.connect(this.analyser!);

    source.onended = () => {
      if (this.activeSource === source) {
        this.activeSource = null;
      }
    };

    source.start(startAudioTime, Math.max(0, startOffsetSec));

    this.activeSource = source;
    this.playbackActive = true;
    this.segmentStartAudioTime = startAudioTime;
    this.segmentStartTrackSec = Math.max(0, startOffsetSec);
    this.currentRate = 1.0;
  }

  private stopActiveSource(delaySec = 0): void {
    const src = this.activeSource;
    this.activeSource = null;
    if (!src) return;
    try {
      const ctx = this.ctx;
      if (ctx && delaySec > 0.005) {
        src.stop(ctx.currentTime + delaySec);
      } else {
        src.stop();
      }
      src.disconnect();
    } catch {
      // source may already be stopped
    }
  }

  private startDriftLoop(): void {
    if (this.driftInterval) clearInterval(this.driftInterval);
    this.driftInterval = setInterval(() => {
      this.checkAndCorrectDrift();
    }, 3500);
  }

  private checkAndCorrectDrift(): void {
    if (
      !this.playbackActive ||
      !this.activeSource ||
      !this.ctx ||
      this.ctx.state !== 'running' ||
      this.currentPlayback.status !== 'playing' ||
      !this.clock.isSynced()
    ) {
      return;
    }

    const nowAudio = this.ctx.currentTime;
    if (nowAudio < this.segmentStartAudioTime) {
      return; // scheduled start hasn't begun yet
    }

    // Actual track position adjusted by current playbackRate
    const actualPosSec = this.getCurrentPlaybackPositionSec();

    // Expected position adjusted by manual calibration offset (positive offset = play later = expected position slightly behind)
    const serverNow = this.clock.getServerNow();
    const expectedPosSec =
      this.currentPlayback.positionSec +
      (serverNow - this.currentPlayback.serverStartTime - this.manualOffsetMs) / 1000;

    const driftMs = (actualPosSec - expectedPosSec) * 1000;
    const absDrift = Math.abs(driftMs);

    // Commit integrated position before changing rate
    this.segmentStartTrackSec = actualPosSec;
    this.segmentStartAudioTime = nowAudio;

    if (absDrift < 20) {
      if (this.currentRate !== 1.0) {
        this.currentRate = 1.0;
        this.activeSource.playbackRate.setValueAtTime(1.0, nowAudio);
      }
      this.emitTelemetry({ status: 'ready', driftMs: Math.round(driftMs) });
      return;
    }

    if (absDrift <= 150) {
      // Gradual playbackRate nudge in [0.995, 1.005]
      const rateDelta = driftMs > 0 ? -0.004 : 0.004;
      const nextRate = Math.min(1.005, Math.max(0.995, 1.0 + rateDelta));
      this.currentRate = nextRate;
      this.activeSource.playbackRate.setValueAtTime(nextRate, nowAudio);
      this.emitTelemetry({
        status: absDrift > 90 ? 'out_of_sync' : 'ready',
        driftMs: Math.round(driftMs),
      });
      return;
    }

    // Hard resync (> 150ms drift)
    this.emitTelemetry({ status: 'out_of_sync', driftMs: Math.round(driftMs) });
    void this.schedulePlayback(this.currentPlayback, true);
  }

  /** Synchronized calibration click metronome across all devices in the room */
  setCalibrationBeep(active: boolean, bpm: number, serverBeatAnchorTime: number): void {
    this.calibrationActive = active;
    this.calibrationBpm = bpm || 120;
    this.calibrationAnchorServerMs = serverBeatAnchorTime;

    if (this.calibrationTimer) {
      clearInterval(this.calibrationTimer);
      this.calibrationTimer = null;
    }
    if (!active || !serverBeatAnchorTime) return;

    const beatIntervalMs = 60_000 / this.calibrationBpm;
    const serverNow = this.clock.getServerNow();
    this.nextCalibrationBeatIndex = Math.max(
      0,
      Math.ceil((serverNow - serverBeatAnchorTime) / beatIntervalMs)
    );

    const scheduleUpcomingBeats = () => {
      if (!this.calibrationActive || !this.ctx || this.ctx.state !== 'running') return;
      const nowServer = this.clock.getServerNow();
      const lookaheadMs = 250;

      while (true) {
        const beatServerMs =
          this.calibrationAnchorServerMs + this.nextCalibrationBeatIndex * beatIntervalMs;
        if (beatServerMs > nowServer + lookaheadMs) break;

        if (beatServerMs >= nowServer - 20) {
          const perfMs =
            this.clock.serverTimeToPerfTime(beatServerMs) + this.manualOffsetMs;
          const audioTime = Math.max(this.ctx.currentTime + 0.005, this.perfTimeToAudioTime(perfMs));
          const isDownbeat = this.nextCalibrationBeatIndex % 4 === 0;
          this.triggerClickAt(audioTime, isDownbeat ? 1320 : 880);
        }
        this.nextCalibrationBeatIndex++;
      }
    };

    scheduleUpcomingBeats();
    this.calibrationTimer = setInterval(scheduleUpcomingBeats, 50);
  }

  private triggerClickAt(audioTime: number, freqHz: number): void {
    const ctx = this.ctx;
    const gainDest = this.masterGain;
    if (!ctx || !gainDest) return;

    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freqHz, audioTime);

    env.gain.setValueAtTime(0.0001, audioTime);
    env.gain.exponentialRampToValueAtTime(0.65, audioTime + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0001, audioTime + 0.045);

    osc.connect(env);
    env.connect(gainDest);
    osc.start(audioTime);
    osc.stop(audioTime + 0.055);
  }

  getVisualizerData(): { freq: Uint8Array; time: Uint8Array; energy: number } {
    if (!this.analyser || !this.playbackActive) {
      this.freqData.fill(0);
      this.timeData.fill(128);
      return { freq: this.freqData, time: this.timeData, energy: 0 };
    }
    this.analyser.getByteFrequencyData(this.freqData);
    this.analyser.getByteTimeDomainData(this.timeData);

    // Compute normalized bass/mid energy (0..1)
    let sum = 0;
    const bassBins = Math.min(24, this.freqData.length);
    for (let i = 0; i < bassBins; i++) {
      sum += this.freqData[i];
    }
    const energy = sum / (bassBins * 255);
    return { freq: this.freqData, time: this.timeData, energy };
  }

  dispose(): void {
    if (this.driftInterval) clearInterval(this.driftInterval);
    if (this.calibrationTimer) clearInterval(this.calibrationTimer);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
      window.removeEventListener('pageshow', this.handleVisibilityChange);
    }
    this.stopActiveSource(0);
    this.buffers.clear();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
