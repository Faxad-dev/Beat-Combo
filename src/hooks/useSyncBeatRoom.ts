import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioSyncEngine, type EngineTelemetry } from '../audio/AudioSyncEngine.ts';
import { SyncClock } from '../audio/SyncClock.ts';
import type {
  ClientMessagePayload,
  GuestInfo,
  PlaybackState,
  RoomSettings,
  RoomSnapshot,
  ServerMessage,
  TrackMetadata,
} from '../shared/protocol.ts';
import { extractAudioMetadata, isSupportedAudioFile } from '../utils/id3Parser.ts';
import { getApiUrl, getBackendBaseUrl, getWsUrl } from '../lib/backendUrl.ts';
import { WebRtcGuestTransport, WebRtcHostEngine } from '../rtc/WebRtcRoomTransport.ts';
import { updateMediaSession } from '../utils/mediaSession.ts';
import { WakeLockController } from '../utils/wakeLock.ts';

export type ConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected';

export interface SyncBeatError {
  code: string;
  message: string;
}

export function useSyncBeatRoom() {
  const [connectionState, setConnectionState] = useState<ConnectionState>('idle');
  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [clientId, setClientId] = useState<string | null>(null);
  const [error, setError] = useState<SyncBeatError | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [audioGateDismissed, setAudioGateDismissed] = useState(false);
  const [manualOffsetMs, setManualOffsetMs] = useState(0);
  const [volume, setVolumeState] = useState(0.9);
  const [muted, setMutedState] = useState(false);
  const [latencyMs, setLatencyMs] = useState(0);
  const [driftMs, setDriftMs] = useState(0);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [isSecureContextState, setIsSecureContextState] = useState(
    typeof window !== 'undefined' ? window.isSecureContext : false
  );
  const [uploadingTrack, setUploadingTrack] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const rtcHostRef = useRef<WebRtcHostEngine | null>(null);
  const rtcGuestRef = useRef<WebRtcGuestTransport | null>(null);
  const transportModeRef = useRef<'ws' | 'vercel-rtc' | null>(null);
  const outSeqRef = useRef(1);
  const lastRoomSeqRef = useRef(-1);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bgSyncIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const intentLeaveRef = useRef(false);
  const lastPlaybackTapRef = useRef(0);

  // Session credentials preserved across socket drops for seamless reconnect
  const sessionRef = useRef<{
    mode: 'create' | 'join';
    code?: string;
    displayName: string;
    clientId?: string;
  } | null>(null);

  const roomRef = useRef<RoomSnapshot | null>(null);
  roomRef.current = room;

  const clockRef = useRef<SyncClock | null>(null);
  if (!clockRef.current) {
    clockRef.current = new SyncClock();
  }

  const wakeLockRef = useRef<WakeLockController | null>(null);
  if (!wakeLockRef.current) {
    wakeLockRef.current = new WakeLockController();
  }

  const telemetryRef = useRef<EngineTelemetry>({
    status: 'connecting',
    downloadProgress: 0,
    driftMs: 0,
    audioUnlocked: false,
  });

  const sendRaw = useCallback((payload: ClientMessagePayload) => {
    if (rtcHostRef.current) {
      rtcHostRef.current.sendFromHost(payload);
      return true;
    }
    if (rtcGuestRef.current) {
      return rtcGuestRef.current.sendMessage(payload);
    }
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    const msg = { ...payload, seq: outSeqRef.current++ };
    ws.send(JSON.stringify(msg));
    return true;
  }, []);

  const lastStatusPushRef = useRef<{ ts: number; status: string; unlocked: boolean }>({
    ts: 0,
    status: '',
    unlocked: false,
  });

  const pushStatusUpdate = useCallback(
    (force = false) => {
      const t = telemetryRef.current;
      const rtt = Math.round(clockRef.current?.getMedianRttMs() || 0);
      setLatencyMs(rtt);
      setDriftMs(t.driftMs);
      const now = Date.now();
      const prev = lastStatusPushRef.current;
      if (
        !force &&
        t.status === prev.status &&
        t.audioUnlocked === prev.unlocked &&
        now - prev.ts < 450
      ) {
        return;
      }
      lastStatusPushRef.current = {
        ts: now,
        status: t.status,
        unlocked: t.audioUnlocked,
      };
      sendRaw({
        type: 'guest:status',
        status: t.status,
        downloadProgress: t.downloadProgress,
        latencyMs: rtt,
        driftMs: t.driftMs,
        manualOffsetMs: engineRef.current?.getManualOffsetMs() || 0,
        audioUnlocked: t.audioUnlocked,
      });
    },
    [sendRaw]
  );

  const runClockSyncBurst = useCallback(
    (sampleCount: number, intervalMs = 60) => {
      let sent = 0;
      const fire = () => {
        const probe = clockRef.current!.createProbe();
        const ok = sendRaw({
          type: 'sync:ping',
          probeId: probe.probeId,
          clientSendTime: probe.clientSendTime,
        });
        if (!ok) return;
        sent++;
        if (sent < sampleCount) {
          setTimeout(fire, intervalMs);
        }
      };
      fire();
    },
    [sendRaw]
  );

  const engineRef = useRef<AudioSyncEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new AudioSyncEngine(
      clockRef.current,
      (telemetry) => {
        telemetryRef.current = telemetry;
        setAudioUnlocked(telemetry.audioUnlocked);
        setDriftMs(telemetry.driftMs);
        pushStatusUpdate(false);
      },
      () => {
        // Triggered on visibility return from background/screen lock on mobile
        runClockSyncBurst(8, 55);
        sendRaw({ type: 'room:resync' });
      }
    );
  }

  const teardownTransports = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (bgSyncIntervalRef.current) {
      clearInterval(bgSyncIntervalRef.current);
      bgSyncIntervalRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.close(1000, 'Reset');
      wsRef.current = null;
    }
    if (rtcHostRef.current) {
      rtcHostRef.current.dispose('Host closed the session.');
      rtcHostRef.current = null;
    }
    if (rtcGuestRef.current) {
      rtcGuestRef.current.dispose();
      rtcGuestRef.current = null;
    }
    engineRef.current?.setTrackDataResolver(null);
  }, []);

  useEffect(() => {
    intentLeaveRef.current = false;
    const engine = engineRef.current!;
    setManualOffsetMs(engine.getManualOffsetMs());
    setVolumeState(engine.getVolume());
    setMutedState(engine.isMuted());

    return () => {
      intentLeaveRef.current = true;
      teardownTransports();
      engine.dispose();
      engineRef.current = null;
      wakeLockRef.current?.dispose();
      wakeLockRef.current = null;
    };
  }, [teardownTransports]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3800);
  }, []);

  const syncTracksAndPlayback = useCallback(
    async (snapshot: RoomSnapshot, playbackOverride?: PlaybackState) => {
      const engine = engineRef.current;
      if (!engine || !engine.isUnlocked()) return;

      const pb = playbackOverride || snapshot.playback;
      const activeTrack =
        snapshot.queue.find((t) => t.id === pb.trackId) || snapshot.queue[0] || undefined;

      if (!activeTrack) {
        engine.markLobbyReady();
        await engine.applyPlaybackState(pb, undefined);
        return;
      }

      try {
        await engine.ensureTrackLoaded(activeTrack, false);
      } catch {
        return;
      }

      if (pb.trackId) {
        await engine.applyPlaybackState(pb, activeTrack);
      } else {
        await engine.applyPlaybackState(pb, undefined);
      }

      // Background preload the next track in queue for gapless transitions
      if (snapshot.queue.length > 1) {
        const idx = snapshot.queue.findIndex((t) => t.id === activeTrack.id);
        const nextIdx = (idx + 1) % snapshot.queue.length;
        const nextTrack = snapshot.queue[nextIdx];
        if (nextTrack && nextTrack.id !== activeTrack.id && !engine.hasDecodedTrack(nextTrack.id)) {
          void engine.ensureTrackLoaded(nextTrack, true).catch(() => {});
        }
      }
    },
    []
  );

  const handleServerMessage = useCallback(
    (msg: ServerMessage) => {
      if (msg.type === 'sync:pong') {
        const res = clockRef.current!.handlePong(
          msg.probeId,
          msg.clientSendTime,
          msg.serverReceiveTime,
          msg.serverSendTime
        );
        if (res) {
          setLatencyMs(Math.round(res.rttMs));
        }
        return;
      }

      if (msg.type === 'error') {
        if (
          msg.code === 'ROOM_NOT_FOUND' ||
          msg.code === 'ROOM_LOCKED' ||
          msg.code === 'ROOM_FULL'
        ) {
          intentLeaveRef.current = true;
          setError({ code: msg.code, message: msg.message });
          setConnectionState('idle');
        } else {
          showToast(msg.message);
        }
        return;
      }

      if (msg.type === 'room:kicked' || msg.type === 'room:closed') {
        intentLeaveRef.current = true;
        if (bgSyncIntervalRef.current) clearInterval(bgSyncIntervalRef.current);
        engineRef.current?.resetSession();
        setError({
          code: msg.type === 'room:kicked' ? 'KICKED' : 'ROOM_CLOSED',
          message: msg.reason,
        });
        setRoom(null);
        setClientId(null);
        setAudioGateDismissed(false);
        setConnectionState('idle');
        return;
      }

      if (msg.type === 'room:welcome') {
        lastRoomSeqRef.current = msg.seq;
        reconnectAttemptRef.current = 0;
        setError(null);
        setConnectionState('connected');
        setClientId(msg.clientId);
        setRoom(msg.room);

        if (sessionRef.current) {
          sessionRef.current = {
            mode: 'join',
            code: msg.room.code,
            displayName: sessionRef.current.displayName,
            clientId: msg.clientId,
          };
        }

        // Update browser URL cleanly without page reload so refresh/share works
        if (typeof window !== 'undefined') {
          const url = new URL(window.location.href);
          url.searchParams.set('room', msg.room.code);
          window.history.replaceState({}, '', url.toString());
        }

        // Start 18-sample NTP clock sync burst immediately on join
        runClockSyncBurst(18, 55);
        pushStatusUpdate();

        if (bgSyncIntervalRef.current) clearInterval(bgSyncIntervalRef.current);
        bgSyncIntervalRef.current = setInterval(() => {
          runClockSyncBurst(5, 70);
          pushStatusUpdate();
        }, 5000);

        // Download & sync current playback once audio is unlocked
        void syncTracksAndPlayback(msg.room);
        return;
      }

      if (msg.type === 'room:state') {
        if (msg.seq < lastRoomSeqRef.current) return;
        lastRoomSeqRef.current = msg.seq;

        const prevTrackId = roomRef.current?.playback.trackId;
        const prevCmdSeq = roomRef.current?.playback.commandSeq ?? -1;
        const nextTrackId = msg.room.playback.trackId;
        const nextCmdSeq = msg.room.playback.commandSeq;

        setRoom(msg.room);

        const trackChanged = prevTrackId !== nextTrackId;
        const cmdAdvanced = nextCmdSeq > prevCmdSeq;
        if (trackChanged || cmdAdvanced) {
          engineRef.current?.clearFailedTrack(nextTrackId || undefined);
        }

        const shouldLoadActive =
          Boolean(nextTrackId) &&
          !engineRef.current?.hasDecodedTrack(nextTrackId!) &&
          !engineRef.current?.isLoadingTrack(nextTrackId!) &&
          !engineRef.current?.hasFailedTrack(nextTrackId!);

        if (trackChanged || cmdAdvanced || shouldLoadActive) {
          void syncTracksAndPlayback(msg.room);
        } else if (msg.room.queue.length > 0 && engineRef.current?.isUnlocked()) {
          // Ensure first track or newly added next track preloads
          const currentIdx = msg.room.queue.findIndex((t) => t.id === nextTrackId);
          const next = msg.room.queue[(currentIdx + 1) % msg.room.queue.length];
          if (
            next &&
            !engineRef.current.hasDecodedTrack(next.id) &&
            !engineRef.current.isLoadingTrack(next.id) &&
            !engineRef.current.hasFailedTrack(next.id)
          ) {
            void engineRef.current.ensureTrackLoaded(next, true).catch(() => {});
          }
        }
        return;
      }

      if (msg.type === 'playback:event') {
        if (msg.playback.trackId) {
          engineRef.current?.clearFailedTrack(msg.playback.trackId);
        }
        setRoom((prev) => {
          if (!prev) return prev;
          if (msg.playback.commandSeq < prev.playback.commandSeq) return prev;
          const updated: RoomSnapshot = { ...prev, playback: msg.playback };
          void syncTracksAndPlayback(updated, msg.playback);
          return updated;
        });
        return;
      }

      if (msg.type === 'calibration:event') {
        engineRef.current?.setCalibrationBeep(msg.active, msg.bpm, msg.serverBeatAnchorTime);
      }
    },
    [pushStatusUpdate, runClockSyncBurst, showToast, syncTracksAndPlayback]
  );

  const handleServerMessageRef = useRef(handleServerMessage);
  handleServerMessageRef.current = handleServerMessage;

  const detectTransportMode = useCallback(async (): Promise<'ws' | 'vercel-rtc'> => {
    if (getBackendBaseUrl()) {
      transportModeRef.current = 'ws';
      return 'ws';
    }
    if (transportModeRef.current) return transportModeRef.current;
    try {
      const res = await fetch(getApiUrl('/api/health'), { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { mode?: string };
        if (data.mode === 'vercel-rtc') {
          transportModeRef.current = 'vercel-rtc';
          return 'vercel-rtc';
        }
      }
    } catch {
      // fall back to ws
    }
    transportModeRef.current = 'ws';
    return 'ws';
  }, []);

  const connectRtcGuest = useCallback(
    (code: string, displayName: string, existingClientId?: string) => {
      if (rtcGuestRef.current) {
        rtcGuestRef.current.dispose();
        rtcGuestRef.current = null;
      }
      const guest = new WebRtcGuestTransport(
        code,
        displayName,
        existingClientId,
        (msg) => handleServerMessageRef.current(msg),
        () => {
          if (bgSyncIntervalRef.current) {
            clearInterval(bgSyncIntervalRef.current);
            bgSyncIntervalRef.current = null;
          }
          if (intentLeaveRef.current) {
            setConnectionState('idle');
            return;
          }
          const attempt = reconnectAttemptRef.current++;
          if (attempt >= 3) {
            intentLeaveRef.current = true;
            sessionRef.current = null;
            rtcGuestRef.current?.dispose();
            rtcGuestRef.current = null;
            engineRef.current?.setTrackDataResolver(null);
            setConnectionState('idle');
            setError({
              code: 'RTC_DISCONNECTED',
              message:
                'Could not reach the host room. Make sure the host tab is still open and try joining again.',
            });
            return;
          }
          setConnectionState('reconnecting');
          const delayMs = Math.min(8000, 800 * Math.pow(2, attempt));
          if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = setTimeout(() => {
            if (!intentLeaveRef.current && sessionRef.current?.code) {
              connectRtcGuest(
                sessionRef.current.code,
                sessionRef.current.displayName,
                sessionRef.current.clientId
              );
            }
          }, delayMs);
        }
      );

      rtcGuestRef.current = guest;
      engineRef.current?.setTrackDataResolver((track, onProgress) =>
        guest.fetchTrackBuffer(track, onProgress)
      );
      void guest.connect().catch((err) => {
        if (intentLeaveRef.current) return;
        intentLeaveRef.current = true;
        setConnectionState('idle');
        setError({
          code: 'RTC_CONNECT_FAILED',
          message: err instanceof Error ? err.message : 'Failed to establish peer audio connection.',
        });
      });
    },
    []
  );

  const openSocket = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.close();
    }

    const wsUrl = getWsUrl();
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      const sess = sessionRef.current;
      if (!sess) return;
      if (sess.mode === 'create') {
        sendRaw({ type: 'room:create', displayName: sess.displayName });
      } else if (sess.code) {
        sendRaw({
          type: 'room:join',
          code: sess.code,
          displayName: sess.displayName,
          clientId: sess.clientId,
        });
      }
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string) as ServerMessage;
        handleServerMessage(msg);
      } catch {
        // ignore malformed frames
      }
    };

    ws.onerror = () => {
      // onclose handles reconnection
    };

    ws.onclose = () => {
      if (bgSyncIntervalRef.current) {
        clearInterval(bgSyncIntervalRef.current);
        bgSyncIntervalRef.current = null;
      }
      if (intentLeaveRef.current) {
        setConnectionState('idle');
        return;
      }
      const attempt = reconnectAttemptRef.current++;
      // If we haven't entered a room yet and /ws fails repeatedly, stop silently spinning and show a clear error
      if (!roomRef.current && attempt >= 1) {
        intentLeaveRef.current = true;
        sessionRef.current = null;
        setConnectionState('idle');
        setError({
          code: 'WS_UNAVAILABLE',
          message:
            'Could not connect to the SyncBeat server. Refresh the page and try again.',
        });
        return;
      }
      setConnectionState('reconnecting');
      const delayMs = Math.min(10_000, 600 * Math.pow(2, attempt)) + Math.random() * 350;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = setTimeout(() => {
        if (!intentLeaveRef.current && sessionRef.current) {
          openSocket();
        }
      }, delayMs);
    };
  }, [handleServerMessage, sendRaw]);

  const createRoom = useCallback(
    (displayName: string) => {
      intentLeaveRef.current = false;
      reconnectAttemptRef.current = 0;
      lastRoomSeqRef.current = -1;
      setError(null);
      setAudioGateDismissed(false);
      setConnectionState('connecting');
      teardownTransports();
      clockRef.current?.reset();
      engineRef.current?.resetSession();
      // Trigger AudioContext unlock synchronously inside user click without blocking connection setup
      void engineRef.current?.unlock();
      const cleanName = displayName.trim() || 'Host';
      sessionRef.current = {
        mode: 'create',
        displayName: cleanName,
      };

      void (async () => {
        const mode = await detectTransportMode();
        if (intentLeaveRef.current) return;
        if (mode === 'vercel-rtc') {
          const host = new WebRtcHostEngine(
            cleanName,
            (msg) => handleServerMessageRef.current(msg),
            (code, message) => {
              intentLeaveRef.current = true;
              rtcHostRef.current = null;
              engineRef.current?.setTrackDataResolver(null);
              setError({ code, message });
              setConnectionState('idle');
            }
          );
          rtcHostRef.current = host;
          engineRef.current?.setTrackDataResolver(async (track, onProgress) => {
            const buf = host.getTrackBuffer(track.id);
            if (!buf) throw new Error('Track audio buffer is not available on host.');
            onProgress(100);
            return buf;
          });
          await host.start();
        } else {
          engineRef.current?.setTrackDataResolver(null);
          openSocket();
        }
      })();
    },
    [detectTransportMode, openSocket, teardownTransports]
  );

  const joinRoom = useCallback(
    (code: string, displayName: string) => {
      intentLeaveRef.current = false;
      reconnectAttemptRef.current = 0;
      lastRoomSeqRef.current = -1;
      setError(null);
      setAudioGateDismissed(false);
      const cleanCode = code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      if (cleanCode.length !== 6) {
        setError({ code: 'BAD_CODE', message: 'Enter a valid 6-character room code.' });
        return;
      }
      setConnectionState('connecting');
      teardownTransports();
      clockRef.current?.reset();
      engineRef.current?.resetSession();
      void engineRef.current?.unlock();
      const cleanName = displayName.trim() || 'Guest';
      sessionRef.current = {
        mode: 'join',
        code: cleanCode,
        displayName: cleanName,
      };

      void (async () => {
        const mode = await detectTransportMode();
        if (intentLeaveRef.current) return;
        if (mode === 'vercel-rtc') {
          connectRtcGuest(cleanCode, cleanName);
        } else {
          engineRef.current?.setTrackDataResolver(null);
          openSocket();
        }
      })();
    },
    [connectRtcGuest, detectTransportMode, openSocket, teardownTransports]
  );

  const leaveRoom = useCallback(() => {
    intentLeaveRef.current = true;
    teardownTransports();
    engineRef.current?.resetSession();
    sessionRef.current = null;
    setRoom(null);
    setClientId(null);
    setAudioGateDismissed(false);
    setConnectionState('idle');
    void wakeLockRef.current?.setEnabled(false);
    setWakeLockActive(false);

    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('room');
      window.history.replaceState({}, '', url.toString());
    }
  }, [teardownTransports]);

  const unlockAudio = useCallback(async () => {
    const ok = await engineRef.current?.unlock();
    if (ok) {
      setAudioUnlocked(true);
      setAudioGateDismissed(true);
      pushStatusUpdate();
      if (roomRef.current) {
        void syncTracksAndPlayback(roomRef.current);
      }
    }
    return Boolean(ok);
  }, [pushStatusUpdate, syncTracksAndPlayback]);

  const dismissAudioGate = useCallback(() => {
    setAudioGateDismissed(true);
  }, []);

  // Keep Wake Lock synced with playback state
  useEffect(() => {
    const isPlaying = room?.playback.status === 'playing';
    void wakeLockRef.current?.setEnabled(Boolean(isPlaying)).then((res) => {
      setWakeLockActive(res.active);
      setIsSecureContextState(res.secureContext);
    });
  }, [room?.playback.status]);

  const sendPlayback = useCallback(
    (
      action: 'play' | 'pause' | 'resume' | 'seek' | 'next' | 'prev' | 'stop',
      opts?: { trackId?: string | null; positionSec?: number; leadTimeMs?: number }
    ) => {
      const now = Date.now();
      if (now - lastPlaybackTapRef.current < 130) return;
      lastPlaybackTapRef.current = now;
      sendRaw({
        type: 'playback:command',
        action,
        trackId: opts?.trackId,
        positionSec: opts?.positionSec,
        leadTimeMs: opts?.leadTimeMs ?? 650,
      });
    },
    [sendRaw]
  );

  const currentGuest: GuestInfo | null = useMemo(() => {
    if (!room || !clientId) return null;
    return room.guests.find((g) => g.id === clientId) || null;
  }, [room, clientId]);

  const isHost = Boolean(currentGuest?.isHost);
  const canControlPlayback = Boolean(isHost || room?.settings.guestsCanControlPlayback);
  const canAddSongs = Boolean(isHost || room?.settings.guestsCanAddSongs);

  const activeTrack: TrackMetadata | null = useMemo(() => {
    if (!room || room.queue.length === 0) return null;
    return room.queue.find((t) => t.id === room.playback.trackId) || room.queue[0] || null;
  }, [room]);

  // Update Media Session lock-screen metadata
  useEffect(() => {
    const engine = engineRef.current;
    const pos = engine ? engine.getCurrentPlaybackPositionSec() : 0;
    updateMediaSession(
      activeTrack,
      room?.playback.status || 'stopped',
      pos,
      canControlPlayback,
      {
        onPlay: () => sendPlayback(room?.playback.status === 'paused' ? 'resume' : 'play'),
        onPause: () => sendPlayback('pause'),
        onNext: () => sendPlayback('next'),
        onPrev: () => sendPlayback('prev'),
        onSeekTo: (sec) => sendPlayback('seek', { positionSec: sec }),
      }
    );
  }, [activeTrack, canControlPlayback, room?.playback.status, sendPlayback]);

  const uploadTrack = useCallback(
    async (file: File, lrcFile?: File | null) => {
      if (!roomRef.current || !clientId) return;
      setUploadError(null);

      const maxBytes = roomRef.current.maxFileSizeMb * 1024 * 1024;
      if (file.size > maxBytes) {
        const msg = `"${file.name}" is too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Max allowed is ${roomRef.current.maxFileSizeMb} MB.`;
        setUploadError(msg);
        showToast(msg);
        return;
      }

      const fmt = isSupportedAudioFile(file);
      if (!fmt.supported) {
        const msg = `Unsupported audio file "${file.name}". Please upload MP3, M4A/AAC, or WAV.`;
        setUploadError(msg);
        showToast(msg);
        return;
      }

      if (fmt.iosWarning) {
        showToast(`Heads up: ${fmt.ext.toUpperCase()} may fail to decode on iOS Safari. MP3 or M4A works everywhere.`);
      }

      setUploadingTrack(true);
      try {
        const meta = await extractAudioMetadata(file);
        let lrcContent: string | undefined;
        if (lrcFile) {
          lrcContent = await lrcFile.text();
        }

        if (rtcHostRef.current || rtcGuestRef.current) {
          const arrayBuffer = await file.arrayBuffer();
          const trackMeta = {
            title: meta.title,
            artist: meta.artist,
            album: meta.album,
            durationSec: meta.durationSec || 0,
            fileName: file.name,
            mimeType: file.type || 'audio/mpeg',
            sizeBytes: file.size,
            coverDataUrl: meta.coverDataUrl,
            lrcContent,
            iosWarning: fmt.iosWarning,
          };
          if (rtcHostRef.current) {
            rtcHostRef.current.addLocalTrack(trackMeta, arrayBuffer);
          } else if (rtcGuestRef.current) {
            await rtcGuestRef.current.uploadTrackBuffer(trackMeta, arrayBuffer);
          }
          showToast(`Added "${meta.title}" to queue`);
          return;
        }

        const form = new FormData();
        form.append('audio', file);
        form.append('title', meta.title);
        form.append('artist', meta.artist);
        form.append('album', meta.album);
        form.append('durationSec', String(meta.durationSec || 0));
        if (meta.coverDataUrl) form.append('coverDataUrl', meta.coverDataUrl);
        if (lrcContent) form.append('lrcContent', lrcContent);

        const res = await fetch(getApiUrl(`/api/rooms/${roomRef.current.code}/upload`), {
          method: 'POST',
          headers: {
            'x-client-id': clientId,
          },
          body: form,
        });

        const data = (await res.json()) as { track?: TrackMetadata; error?: string };
        if (!res.ok) {
          throw new Error(data.error || 'Upload failed');
        }
        showToast(`Added "${meta.title}" to queue`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to upload track.';
        setUploadError(msg);
        showToast(msg);
      } finally {
        setUploadingTrack(false);
      }
    },
    [clientId, showToast]
  );

  const attachLrcToTrack = useCallback(
    async (trackId: string, lrcFile: File) => {
      const text = await lrcFile.text();
      sendRaw({ type: 'track:set_lrc', trackId, lrcContent: text });
      showToast('Synced lyrics attached');
    },
    [sendRaw, showToast]
  );

  const setManualOffset = useCallback(
    (ms: number) => {
      engineRef.current?.setManualOffsetMs(ms);
      setManualOffsetMs(engineRef.current?.getManualOffsetMs() || 0);
      pushStatusUpdate();
    },
    [pushStatusUpdate]
  );

  const setVolume = useCallback((val: number) => {
    engineRef.current?.setVolume(val);
    setVolumeState(val);
  }, []);

  const setMuted = useCallback((nextMuted: boolean) => {
    engineRef.current?.setMuted(nextMuted);
    setMutedState(nextMuted);
  }, []);

  const updateSettings = useCallback(
    (settings: Partial<RoomSettings>) => {
      sendRaw({ type: 'room:update_settings', settings });
    },
    [sendRaw]
  );

  const reorderQueue = useCallback(
    (orderedIds: string[]) => {
      sendRaw({ type: 'queue:reorder', orderedIds });
    },
    [sendRaw]
  );

  const removeTrack = useCallback(
    (trackId: string) => {
      sendRaw({ type: 'queue:remove', trackId });
    },
    [sendRaw]
  );

  const kickGuest = useCallback(
    (targetGuestId: string) => {
      sendRaw({ type: 'host:action', action: 'kick', targetGuestId });
    },
    [sendRaw]
  );

  const transferHost = useCallback(
    (targetGuestId: string) => {
      sendRaw({ type: 'host:action', action: 'transfer_host', targetGuestId });
    },
    [sendRaw]
  );

  const endRoom = useCallback(() => {
    intentLeaveRef.current = true;
    sendRaw({ type: 'host:action', action: 'end_room' });
    leaveRoom();
  }, [leaveRoom, sendRaw]);

  const toggleCalibrationBeep = useCallback(
    (active: boolean, bpm = 120) => {
      sendRaw({ type: 'calibration:beep', active, bpm });
    },
    [sendRaw]
  );

  return {
    connectionState,
    room,
    clientId,
    currentGuest,
    isHost,
    canControlPlayback,
    canAddSongs,
    activeTrack,
    error,
    toast,
    audioUnlocked,
    audioGateDismissed,
    manualOffsetMs,
    volume,
    muted,
    latencyMs,
    driftMs,
    wakeLockActive,
    isSecureContextState,
    uploadingTrack,
    uploadError,
    clock: clockRef.current!,
    engine: engineRef.current!,
    createRoom,
    joinRoom,
    leaveRoom,
    unlockAudio,
    dismissAudioGate,
    sendPlayback,
    uploadTrack,
    attachLrcToTrack,
    setManualOffset,
    setVolume,
    setMuted,
    updateSettings,
    reorderQueue,
    removeTrack,
    kickGuest,
    transferHost,
    endRoom,
    toggleCalibrationBeep,
    clearError: () => setError(null),
  };
}
