import React, { useEffect, useMemo, useState } from 'react';
import {
  Disc3,
  FileText,
  Music,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { AudioSyncEngine } from '../audio/AudioSyncEngine.ts';
import type {
  GuestInfo,
  PlaybackState,
  RoomSettings,
  TrackMetadata,
  VisualizerMode,
} from '../shared/protocol.ts';
import { findActiveLrcIndex, parseLrc } from '../utils/lrcParser.ts';
import { AudioVisualizer } from './AudioVisualizer.tsx';

interface CircularPlayerProps {
  track: TrackMetadata | null;
  playback: PlaybackState;
  settings: RoomSettings;
  guests: GuestInfo[];
  isHost: boolean;
  canControl: boolean;
  engine: AudioSyncEngine;
  volume: number;
  muted: boolean;
  onVolumeChange: (val: number) => void;
  onToggleMute: () => void;
  onPlayback: (
    action: 'play' | 'pause' | 'resume' | 'seek' | 'next' | 'prev',
    opts?: { positionSec?: number }
  ) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onTogglePartyMode: () => void;
  onOpenQueue: () => void;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export const CircularPlayer: React.FC<CircularPlayerProps> = ({
  track,
  playback,
  settings,
  guests,
  isHost,
  canControl,
  engine,
  volume,
  muted,
  onVolumeChange,
  onToggleMute,
  onPlayback,
  onToggleShuffle,
  onCycleRepeat,
  onTogglePartyMode,
  onOpenQueue,
}) => {
  const [vizMode, setVizMode] = useState<VisualizerMode>('bars');
  const [showLyrics, setShowLyrics] = useState(false);
  const [positionSec, setPositionSec] = useState(0);
  const [draggingSeek, setDraggingSeek] = useState<number | null>(null);

  const isPlaying = playback.status === 'playing';
  const duration = track?.durationSec || 0;

  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      if (draggingSeek === null) {
        if (isPlaying) {
          const pos = engine.getCurrentPlaybackPositionSec();
          setPositionSec(duration > 0 ? Math.min(duration, pos) : pos);
        } else {
          setPositionSec(playback.positionSec || 0);
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [draggingSeek, duration, engine, isPlaying, playback.positionSec]);

  const lrcLines = useMemo(() => (track?.lrcContent ? parseLrc(track.lrcContent) : []), [track?.lrcContent]);
  const activeLrcIdx = useMemo(
    () => findActiveLrcIndex(lrcLines, draggingSeek ?? positionSec),
    [draggingSeek, lrcLines, positionSec]
  );

  const displayPos = draggingSeek ?? positionSec;
  const progressFraction = duration > 0 ? Math.min(1, Math.max(0, displayPos / duration)) : 0;

  // SVG progress ring geometry
  const ringRadius = 118;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - progressFraction);

  const readyGuests = guests.filter((g) => g.status === 'ready' || g.status === 'out_of_sync').length;
  const allReady = guests.length > 0 && readyGuests === guests.length;

  return (
    <section
      aria-label="Synchronized audio player"
      className="w-full rounded-3xl bg-[#0e131f]/90 backdrop-blur-md border border-white/10 p-5 sm:p-7 flex flex-col items-center gap-6"
    >
      {/* Mode bar */}
      <div className="w-full flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label="Visualizer style"
          className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#07090f] border border-white/8"
        >
          {(['bars', 'circular', 'waveform'] as VisualizerMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setVizMode(m)}
              className={`px-3 min-h-[36px] rounded-lg text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                vizMode === m ? 'bg-white/14 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              {m}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {lrcLines.length > 0 && (
            <button
              type="button"
              onClick={() => setShowLyrics((s) => !s)}
              aria-pressed={showLyrics}
              className={`min-h-[40px] px-3 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                showLyrics
                  ? 'bg-cyan-400/18 border-cyan-400/40 text-cyan-200'
                  : 'bg-[#07090f] border-white/10 text-slate-300 hover:text-white'
              }`}
            >
              <FileText className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Lyrics</span>
            </button>
          )}
          <button
            type="button"
            onClick={onTogglePartyMode}
            disabled={!isHost && !settings.partyMode}
            className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              settings.partyMode
                ? 'bg-rose-500/20 border-rose-400/50 text-rose-200'
                : 'bg-[#07090f] border-white/10 text-slate-300 hover:text-white disabled:opacity-45'
            }`}
            title={isHost ? 'Toggle synchronized light show across all phones' : 'Party Mode'}
          >
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{settings.partyMode ? 'Party On' : 'Party Mode'}</span>
          </button>
        </div>
      </div>

      {/* Center Stage: Circular Album Art + Ring OR Synced Lyrics */}
      {!showLyrics ? (
        <div className="relative w-[256px] h-[256px] sm:w-[276px] sm:h-[276px] flex items-center justify-center">
          {vizMode === 'circular' && (
            <div className="absolute inset-0 pointer-events-none">
              <AudioVisualizer engine={engine} mode="circular" isPlaying={isPlaying} />
            </div>
          )}

          <svg
            viewBox="0 0 260 260"
            className="w-full h-full -rotate-90 pointer-events-none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="ringGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#22d3ee" />
                <stop offset="100%" stopColor="#fb7185" />
              </linearGradient>
            </defs>
            <circle
              cx="130"
              cy="130"
              r={ringRadius}
              fill="none"
              stroke="rgba(255,255,255,0.08)"
              strokeWidth="6"
            />
            <circle
              cx="130"
              cy="130"
              r={ringRadius}
              fill="none"
              stroke="url(#ringGrad)"
              strokeWidth="6"
              strokeLinecap="round"
              strokeDasharray={ringCircumference}
              strokeDashoffset={ringOffset}
            />
          </svg>

          <div
            className={`absolute w-[184px] h-[184px] sm:w-[198px] sm:h-[198px] rounded-full overflow-hidden border border-white/12 bg-[#07090f] shadow-2xl flex items-center justify-center ${
              isPlaying ? 'animate-[spin_28s_linear_infinite]' : ''
            }`}
          >
            {track?.coverDataUrl ? (
              <img
                src={track.coverDataUrl}
                alt={`${track.title} album artwork`}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full bg-gradient-to-br from-[#0d1b2a] via-[#101829] to-[#231123] flex flex-col items-center justify-center gap-2 text-slate-400">
                {track ? (
                  <Disc3 className="w-14 h-14 text-cyan-400/75" aria-hidden="true" />
                ) : (
                  <Music className="w-12 h-12 text-slate-600" aria-hidden="true" />
                )}
              </div>
            )}
            <div className="absolute w-7 h-7 rounded-full bg-[#07090f] border border-white/20" />
          </div>
        </div>
      ) : (
        <div
          aria-label="Synced lyrics"
          className="w-full h-[256px] sm:h-[276px] rounded-2xl bg-[#07090f]/80 border border-white/8 p-5 overflow-y-auto flex flex-col items-center justify-center text-center gap-3"
        >
          {lrcLines.slice(Math.max(0, activeLrcIdx - 2), activeLrcIdx + 4).map((line, i) => {
            const actualIdx = Math.max(0, activeLrcIdx - 2) + i;
            const isCurrent = actualIdx === activeLrcIdx;
            return (
              <p
                key={`${line.timeSec}-${actualIdx}`}
                className={`transition-all duration-200 leading-snug ${
                  isCurrent
                    ? 'text-lg sm:text-xl font-semibold text-cyan-300 scale-[1.02]'
                    : 'text-sm text-slate-500'
                }`}
              >
                {line.text}
              </p>
            );
          })}
        </div>
      )}

      {/* Track Metadata */}
      {track ? (
        <div className="w-full text-center space-y-1 max-w-md">
          <h2 className="font-display text-xl sm:text-2xl font-bold text-white truncate">
            {track.title}
          </h2>
          <p className="text-sm text-slate-400 truncate">
            {track.artist}
            {track.album ? ` · ${track.album}` : ''}
          </p>
          {track.iosWarning && (
            <p className="text-xs text-amber-300 pt-1">
              OGG/FLAC format may fail on iOS Safari — MP3 or M4A recommended
            </p>
          )}
        </div>
      ) : (
        <div className="w-full text-center space-y-2 py-2">
          <h2 className="font-display text-xl font-semibold text-white">No song queued yet</h2>
          <p className="text-sm text-slate-400">
            {isHost ? 'Add an MP3, M4A, or WAV file to start the party.' : 'Waiting for the host to add a song.'}
          </p>
          {isHost && (
            <button
              type="button"
              onClick={onOpenQueue}
              className="mt-2 min-h-[44px] px-5 rounded-xl bg-cyan-400 text-slate-950 font-semibold text-sm hover:bg-cyan-300 transition-colors"
            >
              Add Songs to Queue
            </button>
          )}
        </div>
      )}

      {/* Linear Visualizer Strip (when Bars or Waveform mode active) */}
      {vizMode !== 'circular' && (
        <div className="w-full h-14 px-2">
          <AudioVisualizer engine={engine} mode={vizMode} isPlaying={isPlaying} />
        </div>
      )}

      {/* Seek Bar */}
      <div className="w-full space-y-1.5">
        <input
          type="range"
          aria-label="Seek track position"
          min={0}
          max={Math.max(1, duration)}
          step={0.1}
          disabled={!track || !canControl}
          value={displayPos}
          onChange={(e) => setDraggingSeek(Number(e.target.value))}
          onMouseUp={() => {
            if (draggingSeek !== null) {
              onPlayback('seek', { positionSec: draggingSeek });
              setDraggingSeek(null);
            }
          }}
          onTouchEnd={() => {
            if (draggingSeek !== null) {
              onPlayback('seek', { positionSec: draggingSeek });
              setDraggingSeek(null);
            }
          }}
          onKeyUp={() => {
            if (draggingSeek !== null) {
              onPlayback('seek', { positionSec: draggingSeek });
              setDraggingSeek(null);
            }
          }}
          className="syncbeat-slider w-full disabled:opacity-40"
        />
        <div className="flex justify-between text-xs font-mono tabular-nums text-slate-400">
          <span>{formatTime(displayPos)}</span>
          <span>{formatTime(duration)}</span>
        </div>
      </div>

      {/* Host readiness prompt when guests are still downloading */}
      {track && !isPlaying && isHost && guests.length > 1 && !allReady && (
        <div className="w-full p-3.5 rounded-2xl bg-[#07090f] border border-amber-400/25 flex flex-wrap items-center justify-between gap-3 text-xs">
          <span className="text-amber-200">
            {readyGuests} of {guests.length} devices ready — waiting on downloads
          </span>
          <button
            type="button"
            onClick={() => onPlayback(playback.status === 'paused' ? 'resume' : 'play')}
            className="min-h-[36px] px-3.5 rounded-lg bg-amber-400 text-slate-950 font-semibold hover:bg-amber-300 transition-colors whitespace-nowrap"
          >
            Start anyway
          </button>
        </div>
      )}

      {/* Transport Controls */}
      <div className="w-full flex items-center justify-center gap-3 sm:gap-5">
        <button
          type="button"
          onClick={onToggleShuffle}
          disabled={!isHost}
          aria-label="Toggle shuffle"
          aria-pressed={settings.shuffle}
          className={`min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition-colors disabled:opacity-35 ${
            settings.shuffle ? 'text-cyan-400 bg-cyan-400/12' : 'text-slate-400 hover:text-white'
          }`}
        >
          <Shuffle className="w-5 h-5" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() => onPlayback('prev')}
          disabled={!track || !canControl}
          aria-label="Previous track"
          className="min-w-[48px] min-h-[48px] rounded-2xl bg-white/6 hover:bg-white/12 text-white flex items-center justify-center transition-colors disabled:opacity-35"
        >
          <SkipBack className="w-5 h-5" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() =>
            onPlayback(isPlaying ? 'pause' : playback.status === 'paused' ? 'resume' : 'play')
          }
          disabled={!track || !canControl}
          aria-label={isPlaying ? 'Pause playback for room' : 'Play for everyone'}
          className="w-16 h-16 rounded-full bg-gradient-to-br from-cyan-400 to-sky-400 hover:from-cyan-300 hover:to-sky-300 disabled:opacity-35 text-slate-950 flex items-center justify-center shadow-lg shadow-cyan-500/20 transition-transform active:scale-95"
        >
          {isPlaying ? (
            <Pause className="w-7 h-7 fill-current" aria-hidden="true" />
          ) : (
            <Play className="w-7 h-7 fill-current ml-0.5" aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onPlayback('next')}
          disabled={!track || !canControl}
          aria-label="Next track"
          className="min-w-[48px] min-h-[48px] rounded-2xl bg-white/6 hover:bg-white/12 text-white flex items-center justify-center transition-colors disabled:opacity-35"
        >
          <SkipForward className="w-5 h-5" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={onCycleRepeat}
          disabled={!isHost}
          aria-label={`Repeat mode: ${settings.repeat}`}
          className={`min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition-colors disabled:opacity-35 ${
            settings.repeat !== 'off'
              ? 'text-cyan-400 bg-cyan-400/12'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          {settings.repeat === 'one' ? (
            <Repeat1 className="w-5 h-5" aria-hidden="true" />
          ) : (
            <Repeat className="w-5 h-5" aria-hidden="true" />
          )}
        </button>
      </div>

      {!canControl && track && (
        <p className="text-xs text-slate-400 text-center">
          Playback is controlled by the host · Adjust your own speaker volume below
        </p>
      )}

      {/* Local Device Volume */}
      <div className="w-full max-w-sm flex items-center gap-3 pt-1">
        <button
          type="button"
          onClick={onToggleMute}
          aria-label={muted ? 'Unmute this device' : 'Mute this device'}
          className="min-w-[44px] min-h-[44px] rounded-xl bg-white/6 hover:bg-white/10 text-slate-200 flex items-center justify-center shrink-0 transition-colors"
        >
          {muted || volume === 0 ? (
            <VolumeX className="w-5 h-5 text-rose-400" aria-hidden="true" />
          ) : (
            <Volume2 className="w-5 h-5 text-cyan-400" aria-hidden="true" />
          )}
        </button>
        <input
          type="range"
          aria-label="Local phone volume"
          min={0}
          max={1}
          step={0.01}
          value={muted ? 0 : volume}
          onChange={(e) => onVolumeChange(Number(e.target.value))}
          className="syncbeat-slider flex-1"
        />
        <span className="w-10 text-right text-xs font-mono tabular-nums text-slate-400">
          {muted ? '0%' : `${Math.round(volume * 100)}%`}
        </span>
      </div>
    </section>
  );
};
