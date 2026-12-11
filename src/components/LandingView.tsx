import React, { useEffect, useRef, useState } from 'react';
import { Bookmark, Cloud, Disc3, LogIn, LogOut, Radio, Smartphone, Trash2, Wifi } from 'lucide-react';
import { useFirebaseAuth } from '../contexts/FirebaseAuthContext.tsx';
import type { SyncBeatError } from '../hooks/useSyncBeatRoom.ts';
import { getApiUrl } from '../lib/backendUrl.ts';
import { BLUEPRINT_CONSTRAINTS } from '../lib/firestoreSyncBeat.ts';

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

function formatSec(sec: number): string {
  if (!sec || !Number.isFinite(sec)) return '--:--';
  const total = Math.floor(sec);
  return `${Math.floor(total / 60)}:${(total % 60).toString().padStart(2, '0')}`;
}

export const LandingView: React.FC<LandingViewProps> = ({
  initialRoomCode,
  connectionState,
  error,
  onClearError,
  onCreateRoom,
  onJoinRoom,
}) => {
  const {
    authReady,
    user,
    profile,
    savedRooms,
    savedTracks,
    loadingData,
    authBusy,
    authError,
    clearAuthError,
    signInWithGoogle,
    signOutUser,
    savePreferences,
    deleteRoomBookmark,
    deleteTrackBookmark,
  } = useFirebaseAuth();

  const [tab, setTab] = useState<'create' | 'join'>(initialRoomCode ? 'join' : 'create');
  const [libraryTab, setLibraryTab] = useState<'rooms' | 'tracks'>('rooms');
  const [displayName, setDisplayName] = useState(() => {
    try {
      return localStorage.getItem('syncbeat_display_name') || '';
    } catch {
      return '';
    }
  });
  const [roomCode, setRoomCode] = useState(initialRoomCode);
  const [metaCheck, setMetaCheck] = useState<RoomMetaCheck>({ checking: false });
  const prefilledFromCloudRef = useRef(false);

  useEffect(() => {
    if (initialRoomCode) {
      setTab('join');
      setRoomCode(initialRoomCode);
    }
  }, [initialRoomCode]);

  useEffect(() => {
    if (!prefilledFromCloudRef.current && profile?.displayName && !displayName.trim()) {
      prefilledFromCloudRef.current = true;
      setDisplayName(profile.displayName);
    }
  }, [profile?.displayName, displayName]);

  useEffect(() => {
    const clean = roomCode.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (tab !== 'join' || clean.length !== 6) {
      setMetaCheck({ checking: false });
      return;
    }

    let cancelled = false;
    setMetaCheck({ checking: true });
    fetch(getApiUrl(`/api/rooms/${clean}/meta`))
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
    const nameToUse = (displayName.trim() || (tab === 'create' ? 'Host' : 'Guest')).slice(
      0,
      BLUEPRINT_CONSTRAINTS.DISPLAY_NAME_MAX_LEN
    );
    try {
      localStorage.setItem('syncbeat_display_name', nameToUse);
    } catch {
      // ignore
    }
    if (user && user.emailVerified && profile && profile.displayName !== nameToUse) {
      void savePreferences({ displayName: nameToUse });
    }
    if (tab === 'create') {
      onCreateRoom(nameToUse);
    } else {
      onJoinRoom(roomCode, nameToUse);
    }
  };

  const isBusy = connectionState === 'connecting';

  return (
    <div className="min-h-screen bg-[#f2efeb] text-[#1a1a1a] flex flex-col justify-between">
      {/* Top Bar Contract: Brand — Nav Links — Primary Action */}
      <header className="w-full max-w-[1440px] mx-auto px-6 sm:px-[6vw] py-6 sm:py-10 flex items-center justify-between gap-4 sm:gap-8">
        <a
          href="/"
          className="font-display italic font-semibold text-3xl sm:text-4xl tracking-tight text-[#1a1a1a] whitespace-nowrap shrink-0"
        >
          SyncBeat
        </a>

        <nav className="hidden md:flex items-center gap-10">
          <a
            href="#how-it-works"
            className="text-xs uppercase tracking-[0.15em] font-semibold text-[#1a1a1a]/60 hover:text-[#1a1a1a] transition-colors whitespace-nowrap shrink-0"
          >
            Technology
          </a>
          <a
            href="#sync-tech"
            className="text-xs uppercase tracking-[0.15em] font-semibold text-[#1a1a1a]/60 hover:text-[#1a1a1a] transition-colors whitespace-nowrap shrink-0"
          >
            Precision
          </a>
          <a
            href="#compatibility"
            className="text-xs uppercase tracking-[0.15em] font-semibold text-[#1a1a1a]/60 hover:text-[#1a1a1a] transition-colors whitespace-nowrap shrink-0"
          >
            Hardware
          </a>
        </nav>

        <div className="flex items-center gap-2.5 shrink-0">
          {authReady && !user && (
            <button
              type="button"
              disabled={authBusy}
              onClick={() => void signInWithGoogle()}
              className="min-h-[44px] px-4 bg-white border-[1.5px] border-[#1a1a1a] hover:border-[#d44d44] hover:text-[#d44d44] text-[#1a1a1a] text-[11px] uppercase tracking-[0.12em] font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap disabled:opacity-50"
            >
              <LogIn className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{authBusy ? 'Signing In…' : 'Sign In'}</span>
            </button>
          )}
          {authReady && user && (
            <button
              type="button"
              onClick={() => void signOutUser()}
              title={`Signed in as ${user.displayName || user.email || 'Listener'} — click to sign out`}
              className="min-h-[44px] px-3.5 bg-white border-[1.5px] border-[#1a1a1a] hover:border-[#d44d44] hover:text-[#d44d44] text-[#1a1a1a] text-[11px] uppercase tracking-[0.12em] font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Cloud className="w-3.5 h-3.5 text-[#d44d44]" aria-hidden="true" />
              <span className="hidden sm:inline max-w-[110px] truncate">
                {profile?.displayName || user.displayName || 'Synced'}
              </span>
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setTab('join');
              onClearError();
            }}
            className="min-h-[44px] px-5 sm:px-7 bg-[#1a1a1a] hover:bg-[#d44d44] text-[#f2efeb] text-[11px] uppercase tracking-[0.15em] font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            Entry Code
          </button>
        </div>
      </header>

      {/* Main Editorial Split */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto px-6 sm:px-[6vw] pb-12 flex items-center">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-16 items-start">
          {/* Left Editorial Column */}
          <div className="lg:col-span-7 space-y-8 lg:pt-4">
            <h1 className="font-display font-semibold text-5xl sm:text-7xl xl:text-[5.75rem] leading-[0.88] tracking-[-0.02em] text-[#1a1a1a] [text-wrap:balance]">
              Harmonious audio on every device.
            </h1>

            <p className="text-base sm:text-lg leading-relaxed max-w-lg text-[#1a1a1a]/85">
              Host a listening room from your browser, share the QR code, and play local audio tracks
              in millisecond-accurate unison across phones, headphones, and Bluetooth speakers.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 border-t border-[#1a1a1a] pt-7">
              <div id="how-it-works" className="space-y-2.5">
                <div className="font-mono text-[11px] uppercase tracking-wider text-[#d44d44] flex items-center gap-2">
                  <Wifi className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Network</span>
                </div>
                <p className="text-sm leading-snug font-medium text-[#1a1a1a]">
                  Local Wi-Fi or WebSockets for universal reach.
                </p>
              </div>

              <div id="sync-tech" className="space-y-2.5">
                <div className="font-mono text-[11px] uppercase tracking-wider text-[#d44d44] flex items-center gap-2">
                  <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Timing</span>
                </div>
                <p className="text-sm leading-snug font-medium text-[#1a1a1a]">
                  Sample-accurate scheduling via Web Audio.
                </p>
              </div>

              <div id="compatibility" className="space-y-2.5">
                <div className="font-mono text-[11px] uppercase tracking-wider text-[#d44d44] flex items-center gap-2">
                  <Smartphone className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Drift</span>
                </div>
                <p className="text-sm leading-snug font-medium text-[#1a1a1a]">
                  Per-device calibration for Bluetooth latency.
                </p>
              </div>
            </div>
          </div>

          {/* Right Action Pane + Optional Cloud Library */}
          <div className="lg:col-span-5 space-y-6">
            <div className="bg-white border-[1.5px] border-[#1a1a1a] p-7 sm:p-10 shadow-[14px_14px_0_rgba(26,26,26,0.08)] sm:shadow-[20px_20px_0_rgba(26,26,26,0.08)]">
              <div
                role="tablist"
                aria-label="Room action"
                className="flex items-center gap-7 mb-8 border-b border-[#1a1a1a]/10 pb-2.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'create'}
                  onClick={() => {
                    setTab('create');
                    onClearError();
                  }}
                  className={`min-h-[44px] font-display italic text-2xl transition-colors whitespace-nowrap ${
                    tab === 'create'
                      ? 'text-[#1a1a1a] underline underline-offset-[10px] decoration-1'
                      : 'text-[#1a1a1a]/45 hover:text-[#1a1a1a]'
                  }`}
                >
                  Create Party
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'join'}
                  onClick={() => {
                    setTab('join');
                    onClearError();
                  }}
                  className={`min-h-[44px] font-display italic text-2xl transition-colors whitespace-nowrap ${
                    tab === 'join'
                      ? 'text-[#1a1a1a] underline underline-offset-[10px] decoration-1'
                      : 'text-[#1a1a1a]/45 hover:text-[#1a1a1a]'
                  }`}
                >
                  Join
                </button>
              </div>

              {(error || authError) && (
                <div
                  role="alert"
                  className="mb-6 p-3.5 border border-[#d44d44] bg-[#d44d44]/8 text-sm text-[#1a1a1a] flex items-start justify-between gap-3"
                >
                  <span>{error?.message || authError}</span>
                  <button
                    type="button"
                    onClick={() => {
                      onClearError();
                      clearAuthError();
                    }}
                    className="font-mono text-xs uppercase text-[#d44d44] underline shrink-0"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-7">
                <div>
                  <label
                    htmlFor="display-name"
                    className="block font-mono text-[11px] uppercase tracking-[0.12em] text-[#1a1a1a]/60 mb-2"
                  >
                    Identifying Name
                  </label>
                  <input
                    id="display-name"
                    type="text"
                    maxLength={BLUEPRINT_CONSTRAINTS.DISPLAY_NAME_MAX_LEN}
                    autoComplete="nickname"
                    placeholder={tab === 'create' ? 'DJ Maya' : 'Alex'}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="w-full min-h-[48px] border-b-[1.5px] border-[#1a1a1a] py-2.5 text-lg bg-transparent text-[#1a1a1a] placeholder:text-[#1a1a1a]/35 focus:outline-none focus:border-[#d44d44] transition-colors"
                  />
                </div>

                {tab === 'join' && (
                  <div>
                    <label
                      htmlFor="room-code"
                      className="block font-mono text-[11px] uppercase tracking-[0.12em] text-[#1a1a1a]/60 mb-2"
                    >
                      6-Character Entry Code
                    </label>
                    <input
                      id="room-code"
                      type="text"
                      maxLength={BLUEPRINT_CONSTRAINTS.ROOM_CODE_LEN}
                      autoCapitalize="characters"
                      autoCorrect="off"
                      spellCheck={false}
                      placeholder="A7K9P2"
                      value={roomCode}
                      onChange={(e) =>
                        setRoomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))
                      }
                      className="w-full min-h-[52px] border-b-[1.5px] border-[#1a1a1a] py-2.5 font-mono text-2xl tracking-[0.28em] bg-transparent text-[#1a1a1a] uppercase placeholder:text-[#1a1a1a]/25 focus:outline-none focus:border-[#d44d44] transition-colors"
                    />
                    <div className="min-h-[20px] mt-2 font-mono text-[11px]">
                      {metaCheck.checking && (
                        <span className="text-[#1a1a1a]/60">Checking room…</span>
                      )}
                      {!metaCheck.checking && metaCheck.exists === true && (
                        <span className="text-emerald-700">
                          Room active · {metaCheck.guestCount}/{metaCheck.maxGuests} devices
                          {metaCheck.locked ? ' · Locked' : ''}
                        </span>
                      )}
                      {!metaCheck.checking && metaCheck.exists === false && (
                        <span className="text-[#d44d44]">{metaCheck.message}</span>
                      )}
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isBusy || (tab === 'join' && roomCode.length !== 6)}
                  className="w-full min-h-[56px] px-6 bg-[#1a1a1a] hover:bg-[#d44d44] disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs uppercase tracking-[0.2em] font-semibold transition-colors"
                >
                  {isBusy
                    ? tab === 'create'
                      ? 'Creating Room…'
                      : 'Joining Room…'
                    : tab === 'create'
                      ? 'Create Room'
                      : 'Join Room'}
                </button>
              </form>

              <div className="mt-7 font-mono text-[11px] text-[#1a1a1a]/60 text-center leading-relaxed">
                No app required · Works directly in mobile browsers
              </div>
            </div>

            {/* Signed-In Cloud Preferences & Saved Library */}
            {user && (
              <section
                aria-label="Cloud library and saved calibration"
                className="bg-white border-[1.5px] border-[#1a1a1a] p-5 shadow-[10px_10px_0_rgba(26,26,26,0.08)] space-y-4"
              >
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#1a1a1a]/12">
                  <div className="flex items-center gap-2">
                    <Cloud className="w-4 h-4 text-[#d44d44]" aria-hidden="true" />
                    <span className="font-display italic text-xl font-semibold text-[#1a1a1a]">
                      Cloud Profile
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-[#1a1a1a]/65">
                    Offset: {profile?.manualOffsetMs ? `${profile.manualOffsetMs > 0 ? '+' : ''}${profile.manualOffsetMs}` : 0} ms
                  </span>
                </div>

                <div className="flex items-center gap-4 border-b border-[#1a1a1a]/10 pb-2">
                  <button
                    type="button"
                    onClick={() => setLibraryTab('rooms')}
                    className={`min-h-[36px] font-mono text-[11px] uppercase tracking-wider flex items-center gap-1.5 ${
                      libraryTab === 'rooms'
                        ? 'text-[#d44d44] font-semibold'
                        : 'text-[#1a1a1a]/55 hover:text-[#1a1a1a]'
                    }`}
                  >
                    <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Saved Rooms ({savedRooms.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLibraryTab('tracks')}
                    className={`min-h-[36px] font-mono text-[11px] uppercase tracking-wider flex items-center gap-1.5 ${
                      libraryTab === 'tracks'
                        ? 'text-[#d44d44] font-semibold'
                        : 'text-[#1a1a1a]/55 hover:text-[#1a1a1a]'
                    }`}
                  >
                    <Disc3 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Track Log ({savedTracks.length})</span>
                  </button>
                </div>

                {loadingData ? (
                  <p className="font-mono text-xs text-[#1a1a1a]/55 py-2">Loading saved records…</p>
                ) : libraryTab === 'rooms' ? (
                  savedRooms.length === 0 ? (
                    <p className="text-xs text-[#1a1a1a]/60 leading-relaxed">
                      Bookmark any active room to recall its entry code and speaker setup later.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-44 overflow-y-auto pr-1">
                      {savedRooms.map((item) => (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-2 p-2.5 bg-[#f2efeb] border border-[#1a1a1a]/15"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setTab('join');
                              setRoomCode(item.roomCode);
                              onClearError();
                            }}
                            className="flex-1 min-w-0 text-left"
                          >
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-xs font-semibold text-[#d44d44]">
                                {item.roomCode}
                              </span>
                              <span className="text-xs font-semibold text-[#1a1a1a] truncate">
                                {item.label}
                              </span>
                            </div>
                            <div className="font-mono text-[10px] text-[#1a1a1a]/55 uppercase">
                              {item.lastRole} · repeat {item.repeatMode}
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteRoomBookmark(item.id)}
                            aria-label={`Delete saved room ${item.label}`}
                            className="min-w-[36px] min-h-[36px] flex items-center justify-center text-[#1a1a1a]/45 hover:text-[#d44d44]"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )
                ) : savedTracks.length === 0 ? (
                  <p className="text-xs text-[#1a1a1a]/60 leading-relaxed">
                    Bookmark tracks from the queue inside any room to build your listening log.
                  </p>
                ) : (
                  <div className="space-y-2 max-h-44 overflow-y-auto pr-1">
                    {savedTracks.map((trk) => (
                      <div
                        key={trk.id}
                        className="flex items-center justify-between gap-2 p-2.5 bg-[#f2efeb] border border-[#1a1a1a]/15"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-[#1a1a1a] truncate">
                            {trk.title}
                          </div>
                          <div className="font-mono text-[10px] text-[#1a1a1a]/60 truncate">
                            {trk.artist} · {formatSec(trk.durationSec)} · Room {trk.roomCode}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void deleteTrackBookmark(trk.id)}
                          aria-label={`Delete saved track ${trk.title}`}
                          className="min-w-[36px] min-h-[36px] flex items-center justify-center text-[#1a1a1a]/45 hover:text-[#d44d44]"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}
          </div>
        </div>
      </main>

      <footer className="w-full max-w-[1440px] mx-auto px-6 sm:px-[6vw] py-6 flex flex-wrap items-center justify-between gap-3 font-mono text-[11px] uppercase tracking-[0.1em] text-[#1a1a1a]/60">
        <span>SyncBeat · Multi-Device Synchronization</span>
        <span>MP3 · M4A · AAC · WAV — iOS & Android Compatible</span>
      </footer>
    </div>
  );
};
