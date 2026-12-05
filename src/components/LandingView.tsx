import React, { useEffect, useState } from 'react';
import { ArrowRight, Radio, Speaker, Users, Wifi } from 'lucide-react';
import type { SyncBeatError } from '../hooks/useSyncBeatRoom.ts';

interface LandingViewProps {
  initialRoomCode: string;
  connectionState: string;
  error: SyncBeatError | null;
  onClearError: () => void;
  onCreateRoom: (displayName: string) => void;
  onJoinRoom: (code: string, displayName: string) => void;
}

interface RoomMetaCheck {
  checking: boolean;
  exists?: boolean;
  locked?: boolean;
  guestCount?: number;
  maxGuests?: number;
  message?: string;
}

export const LandingView: React.FC<LandingViewProps> = ({
  initialRoomCode,
  connectionState,
  error,
  onClearError,
  onCreateRoom,
  onJoinRoom,
}) => {
  const [tab, setTab] = useState<'create' | 'join'>(initialRoomCode ? 'join' : 'create');
  const [displayName, setDisplayName] = useState(() => {
    try {
      return localStorage.getItem('syncbeat_display_name') || '';
    } catch {
      return '';
    }
  });
  const [roomCode, setRoomCode] = useState(initialRoomCode);
  const [metaCheck, setMetaCheck] = useState<RoomMetaCheck>({ checking: false });

  useEffect(() => {
    if (initialRoomCode) {
      setTab('join');
      setRoomCode(initialRoomCode);
    }
  }, [initialRoomCode]);

  useEffect(() => {
    const clean = roomCode.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (tab !== 'join' || clean.length !== 6) {
      setMetaCheck({ checking: false });
      return;
    }

    let cancelled = false;
    setMetaCheck({ checking: true });
    fetch(`/api/rooms/${clean}/meta`)
      .then(async (res) => {
        const data = (await res.json()) as {
          exists?: boolean;
          locked?: boolean;
          guestCount?: number;
          maxGuests?: number;
          message?: string;
        };
        if (cancelled) return;
        if (!res.ok || !data.exists) {
          setMetaCheck({
            checking: false,
            exists: false,
            message: data.message || 'Room not found.',
          });
        } else {
          setMetaCheck({
            checking: false,
            exists: true,
            locked: data.locked,
            guestCount: data.guestCount,
            maxGuests: data.maxGuests,
          });
        }
      })
      .catch(() => {
        if (!cancelled) setMetaCheck({ checking: false });
      });

    return () => {
      cancelled = true;
    };
  }, [roomCode, tab]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const nameToUse = displayName.trim() || (tab === 'create' ? 'Host' : 'Guest');
    try {
      localStorage.setItem('syncbeat_display_name', nameToUse);
    } catch {
      // ignore
    }
    if (tab === 'create') {
      onCreateRoom(nameToUse);
    } else {
      onJoinRoom(roomCode, nameToUse);
    }
  };

  const isBusy = connectionState === 'connecting';

  return (
    <div className="min-h-screen bg-[#07090f] text-slate-100 flex flex-col justify-between relative overflow-hidden">
      {/* Subtle ambient acoustic gradient */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-40 left-1/2 -translate-x-1/2 w-[780px] h-[420px] rounded-full bg-gradient-to-r from-cyan-500/12 via-sky-500/10 to-rose-500/12 blur-3xl"
      />

      <header className="relative z-10 w-full max-w-6xl mx-auto px-5 sm:px-8 py-5 flex items-center justify-between gap-8">
        <a
          href="/"
          className="font-display text-xl font-bold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          SyncBeat
        </a>
        <nav className="hidden md:flex items-center gap-6 text-sm text-slate-400">
          <a href="#how-it-works" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
            How it works
          </a>
          <a href="#sync-tech" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
            Clock sync
          </a>
          <a href="#compatibility" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
            Devices
          </a>
        </nav>
        <button
          type="button"
          onClick={() => setTab('join')}
          className="px-4 py-2 min-h-[44px] rounded-xl text-sm font-medium bg-white/8 hover:bg-white/14 text-white border border-white/10 transition-colors whitespace-nowrap shrink-0"
        >
          Join with code
        </button>
      </header>

      <main className="relative z-10 flex-1 w-full max-w-6xl mx-auto px-5 sm:px-8 py-8 lg:py-14 flex items-center">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          {/* Left Hero Column */}
          <div className="lg:col-span-7 space-y-6">
            <h1 className="font-display text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-white leading-[1.08] [text-wrap:balance]">
              Turn every phone in the room into one speaker system.
            </h1>
            <p className="text-base sm:text-lg text-slate-300 max-w-xl leading-relaxed">
              Host a listening room from your browser, share the QR code, and play local audio tracks
              in millisecond-accurate unison across phones, headphones, and Bluetooth speakers.
            </p>

            <div
              id="how-it-works"
              className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 text-sm text-slate-300"
            >
              <div className="p-4 rounded-2xl bg-[#0e131f] border border-white/8 space-y-1.5">
                <Wifi className="w-5 h-5 text-cyan-400" aria-hidden="true" />
                <div className="font-semibold text-white">Local or Cloud</div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Works on shared Wi-Fi, mobile hotspot, or over the internet via WebSockets.
                </p>
              </div>
              <div id="sync-tech" className="p-4 rounded-2xl bg-[#0e131f] border border-white/8 space-y-1.5">
                <Radio className="w-5 h-5 text-cyan-400" aria-hidden="true" />
                <div className="font-semibold text-white">NTP + Web Audio</div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Decodes full tracks into memory and schedules playback down to the sample.
                </p>
              </div>
              <div id="compatibility" className="p-4 rounded-2xl bg-[#0e131f] border border-white/8 space-y-1.5">
                <Speaker className="w-5 h-5 text-rose-400" aria-hidden="true" />
                <div className="font-semibold text-white">Bluetooth Tuning</div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Per-device calibration slider and shared metronome click align external speakers.
                </p>
              </div>
            </div>
          </div>

          {/* Right Action Card */}
          <div className="lg:col-span-5">
            <div className="p-6 sm:p-7 rounded-3xl bg-[#0e131f]/95 backdrop-blur-md border border-white/10 shadow-2xl shadow-black/40">
              <div
                role="tablist"
                aria-label="Room action"
                className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-[#07090f] border border-white/8 mb-6"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'create'}
                  onClick={() => {
                    setTab('create');
                    onClearError();
                  }}
                  className={`min-h-[44px] rounded-xl text-sm font-semibold transition-colors whitespace-nowrap ${
                    tab === 'create'
                      ? 'bg-cyan-400 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Create Room
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'join'}
                  onClick={() => {
                    setTab('join');
                    onClearError();
                  }}
                  className={`min-h-[44px] rounded-xl text-sm font-semibold transition-colors whitespace-nowrap ${
                    tab === 'join'
                      ? 'bg-cyan-400 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Join Room
                </button>
              </div>

              {error && (
                <div
                  role="alert"
                  className="mb-5 p-3.5 rounded-2xl bg-rose-500/12 border border-rose-400/30 text-sm text-rose-200 flex items-start justify-between gap-3"
                >
                  <span>{error.message}</span>
                  <button
                    type="button"
                    onClick={onClearError}
                    className="text-xs text-rose-300 underline shrink-0"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label htmlFor="display-name" className="block text-sm font-medium text-slate-200 mb-1.5">
                    Your Display Name
                  </label>
                  <input
                    id="display-name"
                    type="text"
                    maxLength={24}
                    autoComplete="nickname"
                    placeholder={tab === 'create' ? 'DJ Maya' : 'Alex'}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="w-full min-h-[48px] px-4 rounded-xl bg-[#07090f] border border-white/12 text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-400 transition-colors"
                  />
                </div>

                {tab === 'join' && (
                  <div>
                    <label htmlFor="room-code" className="block text-sm font-medium text-slate-200 mb-1.5">
                      6-Character Room Code
                    </label>
                    <input
                      id="room-code"
                      type="text"
                      maxLength={6}
                      autoCapitalize="characters"
                      autoCorrect="off"
                      spellCheck={false}
                      placeholder="A7K9P2"
                      value={roomCode}
                      onChange={(e) =>
                        setRoomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))
                      }
                      className="w-full min-h-[52px] px-4 rounded-xl bg-[#07090f] border border-white/12 text-white font-mono text-xl tracking-[0.25em] text-center uppercase placeholder:text-slate-600 focus:outline-none focus:border-cyan-400 transition-colors"
                    />
                    <div className="min-h-[22px] mt-1.5 text-xs">
                      {metaCheck.checking && <span className="text-slate-400">Checking room…</span>}
                      {!metaCheck.checking && metaCheck.exists === true && (
                        <span className="text-emerald-400">
                          Room active · {metaCheck.guestCount}/{metaCheck.maxGuests} devices
                          {metaCheck.locked ? ' · Locked' : ''}
                        </span>
                      )}
                      {!metaCheck.checking && metaCheck.exists === false && (
                        <span className="text-rose-400">{metaCheck.message}</span>
                      )}
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isBusy || (tab === 'join' && roomCode.length !== 6)}
                  className="w-full min-h-[52px] px-6 rounded-2xl bg-gradient-to-r from-cyan-400 to-sky-400 hover:from-cyan-300 hover:to-sky-300 disabled:opacity-45 disabled:cursor-not-allowed text-slate-950 font-semibold text-base flex items-center justify-center gap-2 transition-all active:scale-[0.99]"
                >
                  <span>
                    {isBusy
                      ? tab === 'create'
                        ? 'Creating room…'
                        : 'Joining room…'
                      : tab === 'create'
                        ? 'Create Party Room'
                        : 'Join Party Room'}
                  </span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </form>

              <p className="mt-4 text-xs text-slate-400 flex items-center justify-center gap-2">
                <Users className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                <span>No account or app install required · Works in mobile browsers</span>
              </p>
            </div>
          </div>
        </div>
      </main>

      <footer className="relative z-10 w-full max-w-6xl mx-auto px-5 sm:px-8 py-5 text-xs text-slate-500 flex flex-wrap items-center justify-between gap-2 border-t border-white/6">
        <span>SyncBeat · Web Audio Multi-Device Speaker Sync</span>
        <span>Supports MP3, M4A/AAC, and WAV across iOS Safari & Android Chrome</span>
      </footer>
    </div>
  );
};
