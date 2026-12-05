import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { AudioSyncEngine } from '../audio/AudioSyncEngine.ts';
import type { SyncClock } from '../audio/SyncClock.ts';
import type { PlaybackState, TrackMetadata } from '../shared/protocol.ts';
import { findActiveLrcIndex, parseLrc } from '../utils/lrcParser.ts';

interface PartyModeOverlayProps {
  clock: SyncClock;
  engine: AudioSyncEngine;
  playback: PlaybackState;
  track: TrackMetadata | null;
  isHost: boolean;
  onExit: () => void;
}

const PARTY_PALETTES = [
  ['#06b6d4', '#0ea5e9'], // Cyan / Sky
  ['#f43f5e', '#fb7185'], // Rose / Coral
  ['#10b981', '#14b8a6'], // Emerald / Teal
  ['#f59e0b', '#f97316'], // Amber / Orange
];

export const PartyModeOverlay: React.FC<PartyModeOverlayProps> = ({
  clock,
  engine,
  playback,
  track,
  isHost,
  onExit,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pulseRingRef = useRef<HTMLDivElement | null>(null);
  const [lyricLine, setLyricLine] = useState<string>('');

  const lrcLines = useMemo(
    () => (track?.lrcContent ? parseLrc(track.lrcContent) : []),
    [track?.lrcContent]
  );

  useEffect(() => {
    let rafId = 0;
    const beatMs = 500; // 120 BPM shared visual clock reference

    const frame = () => {
      const serverNow = clock.getServerNow();
      const elapsedMs =
        playback.status === 'playing'
          ? Math.max(0, serverNow - playback.serverStartTime + playback.positionSec * 1000)
          : serverNow;

      // Deterministic phase across every device in the room
      const beatNumber = Math.floor(elapsedMs / beatMs);
      const beatPhase = (elapsedMs % beatMs) / beatMs; // 0..1
      const paletteIdx = Math.floor(beatNumber / 8) % PARTY_PALETTES.length;
      const [c1, c2] = PARTY_PALETTES[paletteIdx];

      const { energy } = engine.getVisualizerData();
      const beatDecay = Math.pow(1 - beatPhase, 2.2);
      const intensity = playback.status === 'playing' ? Math.min(1, 0.25 + beatDecay * 0.45 + energy * 0.6) : 0.2;

      if (containerRef.current) {
        containerRef.current.style.background = `radial-gradient(circle at 50% 45%, ${c1}${Math.round(
          intensity * 88
        )
          .toString(16)
          .padStart(2, '0')}, ${c2}22 45%, #07090f 82%)`;
      }

      if (pulseRingRef.current) {
        const scale = 0.88 + intensity * 0.34;
        pulseRingRef.current.style.transform = `scale(${scale.toFixed(3)})`;
        pulseRingRef.current.style.opacity = `${(0.35 + intensity * 0.65).toFixed(2)}`;
        pulseRingRef.current.style.borderColor = c1;
      }

      if (lrcLines.length > 0 && playback.status === 'playing') {
        const pos = engine.getCurrentPlaybackPositionSec();
        const idx = findActiveLrcIndex(lrcLines, pos);
        setLyricLine(idx >= 0 ? lrcLines[idx].text : '');
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [clock, engine, lrcLines, playback.positionSec, playback.serverStartTime, playback.status]);

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label="Synchronized Party Mode visual display"
      className="fixed inset-0 z-50 bg-[#07090f] flex flex-col items-center justify-between p-6 sm:p-10 select-none"
    >
      <div className="w-full flex items-center justify-between">
        <span className="text-xs font-mono tracking-widest uppercase text-white/70">
          Party Mode · Synced Visuals
        </span>
        <button
          type="button"
          onClick={onExit}
          aria-label={isHost ? 'Turn off Party Mode for room' : 'Exit Party Mode on this phone'}
          className="min-w-[44px] min-h-[44px] px-4 rounded-xl bg-black/40 border border-white/15 text-white text-xs font-medium flex items-center gap-2 hover:bg-black/60 transition-colors"
        >
          <X className="w-4 h-4" aria-hidden="true" />
          <span>{isHost ? 'End Party Mode' : 'Exit'}</span>
        </button>
      </div>

      <div className="relative flex items-center justify-center w-64 h-64 sm:w-80 sm:h-80">
        <div
          ref={pulseRingRef}
          className="w-full h-full rounded-full border-4 transition-none flex items-center justify-center"
        >
          {track?.coverDataUrl ? (
            <img
              src={track.coverDataUrl}
              alt={track.title}
              referrerPolicy="no-referrer"
              className="w-40 h-40 sm:w-48 sm:h-48 rounded-full object-cover border border-white/20 shadow-2xl"
            />
          ) : (
            <div className="w-36 h-36 rounded-full bg-white/10 border border-white/20" />
          )}
        </div>
      </div>

      <div className="w-full max-w-2xl text-center space-y-3 pb-4">
        {lyricLine ? (
          <p className="font-display text-2xl sm:text-4xl font-bold text-white leading-tight [text-wrap:balance]">
            {lyricLine}
          </p>
        ) : null}
        {track && (
          <div className="text-sm text-white/75">
            <span className="font-semibold text-white">{track.title}</span>
            <span aria-hidden="true"> · </span>
            <span>{track.artist}</span>
          </div>
        )}
      </div>
    </div>
  );
};
