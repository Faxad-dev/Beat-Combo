import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Disc3,
  ListMusic,
  LogOut,
  QrCode,
  Sliders,
  Users,
  WifiOff,
} from 'lucide-react';
import { AudioUnlockGate } from './components/AudioUnlockGate.tsx';
import { CalibrationModal } from './components/CalibrationModal.tsx';
import { CircularPlayer } from './components/CircularPlayer.tsx';
import { LandingView } from './components/LandingView.tsx';
import { LobbyGuestsSheet } from './components/LobbyGuestsSheet.tsx';
import { PartyModeOverlay } from './components/PartyModeOverlay.tsx';
import { QueueDrawer } from './components/QueueDrawer.tsx';
import { ShareQrModal } from './components/ShareQrModal.tsx';
import { useFirebaseAuth } from './contexts/FirebaseAuthContext.tsx';
import { useSyncBeatRoom } from './hooks/useSyncBeatRoom.ts';
import type { RepeatMode } from './shared/protocol.ts';
import { generateSamplePartyBeatWav } from './utils/sampleBeatGenerator.ts';

type MobileTab = 'player' | 'queue' | 'devices';

export default function App() {
  const {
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
    uploadingTrack,
    uploadError,
    clock,
    engine,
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
    clearError,
  } = useSyncBeatRoom();

  const initialRoomCode = useMemo(() => {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams(window.location.search);
    return (params.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  }, []);

  const {
    user,
    profile,
    savedRooms,
    savedTracks,
    signInWithGoogle,
    savePreferences,
    saveRoomBookmark,
    saveTrackBookmark,
  } = useFirebaseAuth();

  const [mobileTab, setMobileTab] = useState<MobileTab>('player');
  const [calibrationOpen, setCalibrationOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [partyOptOut, setPartyOptOut] = useState(false);
  const [cloudNotice, setCloudNotice] = useState<string | null>(null);
  const appliedProfileUidRef = useRef<string | null>(null);

  // Apply cloud calibration offset and volume once when profile loads
  useEffect(() => {
    if (!profile) {
      appliedProfileUidRef.current = null;
      return;
    }
    if (appliedProfileUidRef.current === profile.ownerId) return;
    appliedProfileUidRef.current = profile.ownerId;
    if (profile.manualOffsetMs !== manualOffsetMs) {
      setManualOffset(profile.manualOffsetMs);
    }
    if (Math.abs(profile.defaultVolume - volume) > 0.01) {
      setVolume(profile.defaultVolume);
    }
  }, [profile, manualOffsetMs, setManualOffset, setVolume, volume]);

  // Debounce saving manual calibration offset & volume to Firestore (>= 1.5s, skip no-ops)
  useEffect(() => {
    if (!user || !user.emailVerified || !profile) return;
    if (
      profile.manualOffsetMs === manualOffsetMs &&
      Math.abs(profile.defaultVolume - volume) <= 0.01
    ) {
      return;
    }
    const timer = setTimeout(() => {
      void savePreferences({
        manualOffsetMs,
        defaultVolume: volume,
      });
    }, 1500);
    return () => clearTimeout(timer);
  }, [manualOffsetMs, profile, savePreferences, user, volume]);

  const savedTrackIdSet = useMemo(() => new Set(savedTracks.map((t) => t.id)), [savedTracks]);
  const isCurrentRoomSaved = useMemo(
    () => Boolean(room && savedRooms.some((r) => r.roomCode === room.code)),
    [room, savedRooms]
  );

  // Reset local Party Mode opt-out whenever host toggles Party Mode back on
  useEffect(() => {
    if (room?.settings.partyMode) {
      setPartyOptOut(false);
    }
  }, [room?.settings.partyMode]);

  // Desktop keyboard controls
  useEffect(() => {
    if (!room) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      if (e.code === 'Space' && canControlPlayback && activeTrack) {
        e.preventDefault();
        sendPlayback(
          room.playback.status === 'playing'
            ? 'pause'
            : room.playback.status === 'paused'
              ? 'resume'
              : 'play'
        );
      } else if (e.code === 'KeyM') {
        setMuted(!muted);
      } else if (e.code === 'ArrowRight' && canControlPlayback && activeTrack) {
        e.preventDefault();
        const nextPos = Math.min(
          activeTrack.durationSec || 9999,
          engine.getCurrentPlaybackPositionSec() + 5
        );
        sendPlayback('seek', { positionSec: nextPos });
      } else if (e.code === 'ArrowLeft' && canControlPlayback && activeTrack) {
        e.preventDefault();
        const prevPos = Math.max(0, engine.getCurrentPlaybackPositionSec() - 5);
        sendPlayback('seek', { positionSec: prevPos });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTrack, canControlPlayback, engine, muted, room, sendPlayback, setMuted]);

  if (!room) {
    return (
      <LandingView
        initialRoomCode={initialRoomCode}
        connectionState={connectionState}
        error={error}
        onClearError={clearError}
        onCreateRoom={createRoom}
        onJoinRoom={joinRoom}
      />
    );
  }

  const syncQuality = currentGuest?.syncQuality || 'good';
  const qualityLabel =
    syncQuality === 'good' ? 'In Sync' : syncQuality === 'fair' ? 'Fair Sync' : 'Resyncing';
  const qualityDot =
    syncQuality === 'good'
      ? 'bg-emerald-600'
      : syncQuality === 'fair'
        ? 'bg-amber-600'
        : 'bg-[#d44d44]';

  const cycleRepeat = () => {
    const order: RepeatMode[] = ['all', 'one', 'off'];
    const next = order[(order.indexOf(room.settings.repeat) + 1) % order.length];
    updateSettings({ repeat: next });
  };

  return (
    <div className="min-h-screen bg-[#f2efeb] text-[#1a1a1a] flex flex-col">
      {/* Compact Sticky Top Bar */}
      <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 bg-[#f2efeb]/95 backdrop-blur-md border-b border-[#1a1a1a]/15 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-display italic font-semibold text-2xl text-[#1a1a1a] whitespace-nowrap shrink-0">
            SyncBeat
          </span>
          <span className="text-[#1a1a1a]/30" aria-hidden="true">/</span>
          <span className="font-mono text-sm font-semibold tracking-wider text-[#d44d44] whitespace-nowrap shrink-0">
            {room.code}
          </span>
          <span className="hidden sm:inline-flex items-center gap-1.5 text-xs text-[#1a1a1a]/65 whitespace-nowrap">
            <span className={`w-2 h-2 rounded-full ${qualityDot}`} aria-hidden="true" />
            <span>{qualityLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{latencyMs} ms</span>
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {!audioUnlocked && audioGateDismissed && (
            <button
              type="button"
              onClick={() => void unlockAudio()}
              className="min-h-[40px] px-3 bg-[#d44d44] text-white font-mono text-[11px] uppercase tracking-wider font-semibold hover:bg-[#1a1a1a] transition-colors whitespace-nowrap"
            >
              Enable Audio
            </button>
          )}
          <button
            type="button"
            onClick={() => setCalibrationOpen(true)}
            aria-label="Open sync fine-tune calibration"
            className="min-w-[44px] min-h-[40px] px-3 bg-white border border-[#1a1a1a]/25 hover:border-[#1a1a1a] text-[#1a1a1a] font-mono text-[11px] uppercase tracking-wider flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Sliders className="w-3.5 h-3.5 text-[#d44d44]" aria-hidden="true" />
            <span className="hidden sm:inline">
              Sync {manualOffsetMs !== 0 ? `${manualOffsetMs > 0 ? '+' : ''}${manualOffsetMs}ms` : ''}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (!user || !user.emailVerified) {
                void signInWithGoogle();
                return;
              }
              void saveRoomBookmark({
                roomCode: room.code,
                label: activeTrack ? `${activeTrack.title} Session` : `Party ${room.code}`,
                lastRole: isHost ? 'host' : 'guest',
                guestsCanControlPlayback: room.settings.guestsCanControlPlayback,
                guestsCanAddSongs: room.settings.guestsCanAddSongs,
                partyMode: room.settings.partyMode,
                repeatMode: room.settings.repeat,
              }).then(() => {
                setCloudNotice(`Saved room ${room.code} to Cloud Profile`);
                setTimeout(() => setCloudNotice(null), 3200);
              });
            }}
            aria-label={isCurrentRoomSaved ? 'Update saved room bookmark' : 'Bookmark room to Cloud'}
            title={user ? (isCurrentRoomSaved ? 'Room saved in Cloud' : 'Bookmark room to Cloud') : 'Sign in to bookmark room'}
            className={`min-w-[40px] min-h-[40px] px-2.5 border text-xs font-mono uppercase tracking-wider flex items-center gap-1.5 transition-colors ${
              isCurrentRoomSaved
                ? 'bg-[#d44d44]/10 border-[#d44d44] text-[#d44d44]'
                : 'bg-white border-[#1a1a1a]/25 hover:border-[#1a1a1a] text-[#1a1a1a]'
            }`}
          >
            <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
            <span className="hidden md:inline">{isCurrentRoomSaved ? 'Saved' : 'Save'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShareOpen(true)}
            className="min-h-[40px] px-3.5 bg-[#1a1a1a] hover:bg-[#d44d44] text-[#f2efeb] font-mono text-[11px] uppercase tracking-wider font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Invite</span>
          </button>

          <button
            type="button"
            onClick={leaveRoom}
            aria-label="Leave room"
            title="Leave room"
            className="min-w-[40px] min-h-[40px] bg-white border border-[#1a1a1a]/25 hover:border-[#d44d44] text-[#1a1a1a] hover:text-[#d44d44] flex items-center justify-center transition-colors"
          >
            <LogOut className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Auto-reconnect banner */}
      {connectionState === 'reconnecting' && (
        <div
          role="status"
          className="bg-[#d44d44] text-white px-4 py-2 text-xs font-mono flex items-center justify-center gap-2"
        >
          <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Connection lost — reconnecting and resyncing audio automatically…</span>
        </div>
      )}

      {/* Main Responsive Stage: 3-column on desktop, tab-switched on mobile */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 py-5 sm:py-7 pb-20 lg:pb-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Queue Panel (Left on Desktop, Tab on Mobile) */}
          <div
            className={`lg:col-span-4 lg:h-[calc(100vh-8rem)] ${
              mobileTab === 'queue' ? 'block' : 'hidden lg:block'
            }`}
          >
            <QueueDrawer
              queue={room.queue}
              activeTrackId={activeTrack?.id || null}
              isPlaying={room.playback.status === 'playing'}
              canControl={canControlPlayback}
              canAddSongs={canAddSongs}
              maxFileSizeMb={room.maxFileSizeMb}
              uploading={uploadingTrack}
              uploadError={uploadError}
              savedTrackIds={savedTrackIdSet}
              onBookmarkTrack={(track) => {
                if (!user || !user.emailVerified) {
                  void signInWithGoogle();
                  return;
                }
                void saveTrackBookmark({
                  trackId: track.id,
                  title: track.title,
                  artist: track.artist,
                  album: track.album || '',
                  durationSec: track.durationSec || 0,
                  roomCode: room.code,
                  hasLyrics: Boolean(track.lrcContent),
                }).then(() => {
                  setCloudNotice(`Saved "${track.title}" to Track Log`);
                  setTimeout(() => setCloudNotice(null), 3200);
                });
              }}
              onSelectTrack={(trackId) => sendPlayback('play', { trackId, positionSec: 0 })}
              onUploadTrack={uploadTrack}
              onLoadSampleBeat={() => void uploadTrack(generateSamplePartyBeatWav())}
              onAttachLrc={attachLrcToTrack}
              onReorderQueue={reorderQueue}
              onRemoveTrack={removeTrack}
            />
          </div>

          {/* Center Player (Center on Desktop, Default Tab on Mobile) */}
          <div
            className={`lg:col-span-5 ${
              mobileTab === 'player' ? 'block' : 'hidden lg:block'
            }`}
          >
            <CircularPlayer
              track={activeTrack}
              playback={room.playback}
              settings={room.settings}
              guests={room.guests}
              isHost={isHost}
              canControl={canControlPlayback}
              engine={engine}
              volume={volume}
              muted={muted}
              onVolumeChange={setVolume}
              onToggleMute={() => setMuted(!muted)}
              onPlayback={sendPlayback}
              onToggleShuffle={() => updateSettings({ shuffle: !room.settings.shuffle })}
              onCycleRepeat={cycleRepeat}
              onTogglePartyMode={() => {
                if (isHost) {
                  updateSettings({ partyMode: !room.settings.partyMode });
                } else {
                  setPartyOptOut(false);
                }
              }}
              onOpenQueue={() => setMobileTab('queue')}
            />
          </div>

          {/* Devices / Lobby Roster (Right on Desktop, Tab on Mobile) */}
          <div
            className={`lg:col-span-3 lg:h-[calc(100vh-8rem)] ${
              mobileTab === 'devices' ? 'block' : 'hidden lg:block'
            }`}
          >
            <LobbyGuestsSheet
              guests={room.guests}
              currentClientId={clientId}
              isHost={isHost}
              settings={room.settings}
              maxGuests={room.maxGuests}
              onUpdateSettings={updateSettings}
              onKickGuest={kickGuest}
              onTransferHost={transferHost}
              onEndRoom={endRoom}
            />
          </div>
        </div>
      </main>

      {/* Mobile Bottom Navigation Bar (< lg) */}
      <nav
        aria-label="Room sections"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-[#f2efeb]/95 backdrop-blur-md border-t border-[#1a1a1a]/15 pb-safe"
      >
        <div className="grid grid-cols-3 h-14">
          <button
            type="button"
            onClick={() => setMobileTab('player')}
            className={`flex flex-col items-center justify-center gap-0.5 font-mono text-[10px] uppercase tracking-wider transition-colors ${
              mobileTab === 'player' ? 'text-[#d44d44] font-semibold' : 'text-[#1a1a1a]/60'
            }`}
          >
            <Disc3 className="w-5 h-5" aria-hidden="true" />
            <span>Player</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('queue')}
            className={`flex flex-col items-center justify-center gap-0.5 font-mono text-[10px] uppercase tracking-wider transition-colors ${
              mobileTab === 'queue' ? 'text-[#d44d44] font-semibold' : 'text-[#1a1a1a]/60'
            }`}
          >
            <ListMusic className="w-5 h-5" aria-hidden="true" />
            <span>Queue ({room.queue.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('devices')}
            className={`flex flex-col items-center justify-center gap-0.5 font-mono text-[10px] uppercase tracking-wider transition-colors ${
              mobileTab === 'devices' ? 'text-[#d44d44] font-semibold' : 'text-[#1a1a1a]/60'
            }`}
          >
            <Users className="w-5 h-5" aria-hidden="true" />
            <span>Devices ({room.guests.length})</span>
          </button>
        </div>
      </nav>

      {/* Toast Notification */}
      {(cloudNotice || toast) && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-40 px-4 py-2.5 bg-[#1a1a1a] text-[#f2efeb] font-mono text-xs shadow-xl max-w-[90vw] text-center"
        >
          {cloudNotice || toast}
        </div>
      )}

      {/* Mandatory iOS / Browser Audio Unlock Gate */}
      {!audioUnlocked && !audioGateDismissed && (
        <AudioUnlockGate
          roomCode={room.code}
          trackTitle={activeTrack?.title}
          onUnlock={unlockAudio}
          onDismiss={dismissAudioGate}
          onLeave={leaveRoom}
        />
      )}

      {/* Fullscreen Synchronized Party Mode */}
      {room.settings.partyMode && !partyOptOut && audioUnlocked && (
        <PartyModeOverlay
          clock={clock}
          engine={engine}
          playback={room.playback}
          track={activeTrack}
          isHost={isHost}
          onExit={() => {
            if (isHost) {
              updateSettings({ partyMode: false });
            } else {
              setPartyOptOut(true);
            }
          }}
        />
      )}

      {/* Calibration & Sync Fine-Tune Modal */}
      <CalibrationModal
        open={calibrationOpen}
        manualOffsetMs={manualOffsetMs}
        latencyMs={latencyMs}
        driftMs={driftMs}
        isHost={isHost}
        calibrationActive={room.settings.calibrationActive}
        calibrationBpm={room.settings.calibrationBpm}
        isSignedIn={Boolean(user && user.emailVerified)}
        cloudOffsetMs={profile?.manualOffsetMs}
        onSignIn={() => void signInWithGoogle()}
        onSaveToCloud={() =>
          void savePreferences({
            manualOffsetMs,
            defaultVolume: volume,
          })
        }
        onChangeOffset={setManualOffset}
        onToggleBeep={toggleCalibrationBeep}
        onClose={() => setCalibrationOpen(false)}
      />

      {/* QR Code & Share Modal */}
      <ShareQrModal
        open={shareOpen}
        roomCode={room.code}
        onClose={() => setShareOpen(false)}
      />
    </div>
  );
}
