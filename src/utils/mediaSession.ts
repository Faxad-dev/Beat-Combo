import type { TrackMetadata } from '../shared/protocol.ts';

export interface MediaSessionHandlers {
  onPlay: () => void;
  onPause: () => void;
  onNext: () => void;
  onPrev: () => void;
  onSeekTo: (timeSec: number) => void;
}

export function updateMediaSession(
  track: TrackMetadata | null,
  status: 'playing' | 'paused' | 'stopped',
  positionSec: number,
  canControl: boolean,
  handlers: MediaSessionHandlers
): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;

  const ms = navigator.mediaSession;

  if (!track) {
    ms.metadata = null;
    ms.playbackState = 'none';
    return;
  }

  try {
    ms.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album || 'SyncBeat Room',
      artwork: track.coverDataUrl
        ? [{ src: track.coverDataUrl, sizes: '320x320', type: 'image/jpeg' }]
        : [],
    });
  } catch {
    // Some browsers throw on invalid artwork URL
  }

  ms.playbackState = status === 'playing' ? 'playing' : status === 'paused' ? 'paused' : 'none';

  if (typeof ms.setPositionState === 'function' && track.durationSec > 0) {
    try {
      ms.setPositionState({
        duration: track.durationSec,
        playbackRate: 1,
        position: Math.min(track.durationSec, Math.max(0, positionSec)),
      });
    } catch {
      // ignore out-of-range position errors
    }
  }

  const safeAction = (
    action: MediaSessionAction,
    fn: MediaSessionActionHandler | null
  ) => {
    try {
      ms.setActionHandler(action, fn);
    } catch {
      // unsupported action in this browser
    }
  };

  if (canControl) {
    safeAction('play', () => handlers.onPlay());
    safeAction('pause', () => handlers.onPause());
    safeAction('nexttrack', () => handlers.onNext());
    safeAction('previoustrack', () => handlers.onPrev());
    safeAction('seekto', (details) => {
      if (typeof details.seekTime === 'number') {
        handlers.onSeekTo(details.seekTime);
      }
    });
  } else {
    safeAction('play', null);
    safeAction('pause', null);
    safeAction('nexttrack', null);
    safeAction('previoustrack', null);
    safeAction('seekto', null);
  }
}
