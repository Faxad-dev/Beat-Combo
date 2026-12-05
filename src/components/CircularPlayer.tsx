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
  const duration = track
    ? track.durationSec > 0
      ? track.durationSec
      : engine.getTrackDurationSec(track.id)
    : 0;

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

  const ringRadius = 118;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - progressFraction);

  const readyGuests = guests.filter((g) => g.status === 'ready' || g.status === 'out_of_sync').length;
  const allReady = guests.length > 0 && readyGuests === guests.length;

  return (
    <section
      aria-label="Synchronized audio player"
      className="w-full bg-white border-[1.5px] border-[#1a1a1a] shadow-[12px_12px_0_rgba(26,26,26,0.08)] p-5 sm:p-7 flex flex-col items-center gap-6"
    >
      {/* Mode bar */}
      <div className="w-full flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#1a1a1a]/10">
        <div
          role="group"
          aria-label="Visualizer style"
          className="inline-flex items-center gap-1 p-1 bg-[#f2efeb] border border-[#1a1a1a]/15"
        >
          {(['bars', 'circular', 'waveform'] as VisualizerMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setVizMode(m)}
              className={`px-3 min-h-[36px] font-mono text-[11px] uppercase tracking-wider transition-colors whitespace-nowrap ${
                vizMode === m
                  ? 'bg-[#1a1a1a] text-[#f2efeb] font-medium'
                  : 'text-[#1a1a1a]/65 hover:text-[#1a1a1a]'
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
              className={`min-h-[40px] px-3 font-mono text-[11px] uppercase tracking-wider border flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                showLyrics
                  ? 'bg-[#1a1a1a] border-[#1a1a1a] text-white'
                  : 'bg-[#f2efeb] border-[#1a1a1a]/20 text-[#1a1a1a] hover:border-[#1a1a1a]'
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
            className={`min-h-[40px] px-3.5 font-mono text-[11px] uppercase tracking-wider border flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              settings.partyMode
                ? 'bg-[#d44d44] border-[#d44d44] text-white'
                : 'bg-[#f2efeb] border-[#1a1a1a]/20 text-[#1a1a1a] hover:border-[#1a1a1a] disabled:opacity-40'
            }`}
            title={isHost ? 'Toggle synchronized light show across all phones' : 'Party Mode'}
          >
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{settings.partyMode ? 'Party On' : 'Party Mode'}</span>
          </button>
        </div>
      </div>

      {/* Center Stage: Circular Album Art + Progress Ring OR Synced Lyrics */}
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
            <circle
              cx="130"
              cy="130"
              r={ringRadius}
              fill="none"
              stroke="rgba(26,26,26,0.12)"
              strokeWidth="4"
            />
            <circle
              cx="130"
              cy="130"
              r={ringRadius}
              fill="none"
              stroke="#d44d44"
              strokeWidth="4.5"
              strokeLinecap="round"
              strokeDasharray={ringCircumference}
              strokeDashoffset={ringOffset}
            />
          </svg>

          <div
            className={`absolute w-[184px] h-[184px] sm:w-[198px] sm:h-[198px] rounded-full overflow-hidden border-[1.5px] border-[#1a1a1a] bg-[#f2efeb] shadow-md flex items-center justify-center ${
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
              <div className="w-full h-full bg-[#1a1a1a] flex flex-col items-center justify-center gap-2 text-[#f2efeb]">
                {track ? (
                  <Disc3 className="w-14 h-14 text-[#d44d44]" aria-hidden="true" />
                ) : (
                  <Music className="w-12 h-12 text-[#f2efeb]/45" aria-hidden="true" />
                )}
              </div>
            )}
            <div className="absolute w-7 h-7 rounded-full bg-[#f2efeb] border-[1.5px] border-[#1a1a1a]" />
          </div>
        </div>
      ) : (
        <div
          aria-label="Synced lyrics"
          className="w-full h-[256px] sm:h-[276px] bg-[#f2efeb] border border-[#1a1a1a]/15 p-5 overflow-y-auto flex flex-col items-center justify-center text-center gap-3"
        >
          {lrcLines.slice(Math.max(0, activeLrcIdx - 2), activeLrcIdx + 4).map((line, i) => {
            const actualIdx = Math.max(0, activeLrcIdx - 2) + i;
            const isCurrent = actualIdx === activeLrcIdx;
            return (
              <p
                key={`${line.timeSec}-${actualIdx}`}
                className={`transition-all duration-200 leading-snug ${
                  isCurrent
                    ? 'font-display italic text-2xl sm:text-3xl font-semibold text-[#d44d44]'
                    : 'text-sm text-[#1a1a1a]/45'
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
          <h2 className="font-display text-2xl sm:text-3xl font-semibold text-[#1a1a1a] truncate">
            {track.title}
          </h2>
          <p className="text-sm text-[#1a1a1a]/65 truncate">
            {track.artist}
            {track.album ? ` · ${track.album}` : ''}
          </p>
          {track.iosWarning && (
            <p className="font-mono text-[11px] text-[#d44d44] pt-1">
              OGG/FLAC format may fail on iOS Safari — MP3 or M4A recommended
            </p>
          )}
        </div>
      ) : (
        <div className="w-full text-center space-y-2 py-2">
          <h2 className="font-display italic text-2xl font-semibold text-[#1a1a1a]">
            No song queued yet
          </h2>
          <p className="text-sm text-[#1a1a1a]/60">
            {isHost ? 'Add an MP3, M4A, WAV, or sample beat to start the room.' : 'Waiting for the host to add a song.'}
          </p>
          {isHost && (
            <button
              type="button"
              onClick={onOpenQueue}
              className="mt-2 min-h-[44px] px-5 bg-[#1a1a1a] hover:bg-[#d44d44] text-white font-mono text-xs uppercase tracking-widest transition-colors"
            >
              Add Songs to Queue
            </button>
          )}
        </div>
      )}

      {/* Linear Visualizer Strip (when Bars or Waveform mode active) */}
      {vizMode !== 'circular' && (
        <div className="w-full h-14 px-1">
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
        <div className="flex justify-between text-xs font-mono tabular-nums text-[#1a1a1a]/60">
          <span>{formatTime(displayPos)}</span>
          <span>{formatTime(duration)}</span>
        </div>
      </div>

      {/* Host readiness prompt when guests are still downloading */}
      {track && !isPlaying && isHost && guests.length > 1 && !allReady && (
        <div className="w-full p-3.5 bg-[#f2efeb] border border-[#1a1a1a]/25 flex flex-wrap items-center justify-between gap-3 text-xs">
          <span className="text-[#1a1a1a]">
            {readyGuests} of {guests.length} devices ready — waiting on downloads
          </span>
          <button
            type="button"
            onClick={() => onPlayback(playback.status === 'paused' ? 'resume' : 'play')}
            className="min-h-[36px] px-3.5 bg-[#d44d44] text-white font-mono text-[11px] uppercase tracking-wider hover:bg-[#1a1a1a] transition-colors whitespace-nowrap"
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
          className={`min-w-[44px] min-h-[44px] flex items-center justify-center transition-colors disabled:opacity-30 ${
            settings.shuffle ? 'text-[#d44d44] bg-[#d44d44]/10' : 'text-[#1a1a1a]/55 hover:text-[#1a1a1a]'
          }`}
        >
          <Shuffle className="w-5 h-5" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() => onPlayback('prev')}
          disabled={!track || !canControl}
          aria-label="Previous track"
          className="min-w-[48px] min-h-[48px] border border-[#1a1a1a]/20 hover:border-[#1a1a1a] bg-[#f2efeb] text-[#1a1a1a] flex items-center justify-center transition-colors disabled:opacity-30"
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
          className="w-16 h-16 rounded-full bg-[#1a1a1a] hover:bg-[#d44d44] disabled:opacity-30 text-[#f2efeb] flex items-center justify-center transition-colors active:scale-95"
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
          className="min-w-[48px] min-h-[48px] border border-[#1a1a1a]/20 hover:border-[#1a1a1a] bg-[#f2efeb] text-[#1a1a1a] flex items-center justify-center transition-colors disabled:opacity-30"
        >
          <SkipForward className="w-5 h-5" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={onCycleRepeat}
          disabled={!isHost}
          aria-label={`Repeat mode: ${settings.repeat}`}
          className={`min-w-[44px] min-h-[44px] flex items-center justify-center transition-colors disabled:opacity-30 ${
            settings.repeat !== 'off'
              ? 'text-[#d44d44] bg-[#d44d44]/10'
              : 'text-[#1a1a1a]/55 hover:text-[#1a1a1a]'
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
        <p className="text-xs text-[#1a1a1a]/60 text-center">
          Playback is controlled by the host · Adjust your own speaker volume below
        </p>
      )}

      {/* Local Device Volume */}
      <div className="w-full max-w-sm flex items-center gap-3 pt-1">
        <button
          type="button"
          onClick={onToggleMute}
          aria-label={muted ? 'Unmute this device' : 'Mute this device'}
          className="min-w-[44px] min-h-[44px] border border-[#1a1a1a]/20 hover:border-[#1a1a1a] bg-[#f2efeb] text-[#1a1a1a] flex items-center justify-center shrink-0 transition-colors"
        >
          {muted || volume === 0 ? (
            <VolumeX className="w-5 h-5 text-[#d44d44]" aria-hidden="true" />
          ) : (
            <Volume2 className="w-5 h-5 text-[#1a1a1a]" aria-hidden="true" />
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
        <span className="w-10 text-right text-xs font-mono tabular-nums text-[#1a1a1a]/65">
          {muted ? '0%' : `${Math.round(volume * 100)}%`}
        </span>
      </div>
    </section>
  );
};
