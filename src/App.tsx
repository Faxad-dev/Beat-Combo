import { useEffect, useMemo, useState } from 'react';
import {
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
import { useSyncBeatRoom } from './hooks/useSyncBeatRoom.ts';
import type { RepeatMode } from './shared/protocol.ts';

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

  const [mobileTab, setMobileTab] = useState<MobileTab>('player');
  const [calibrationOpen, setCalibrationOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [partyOptOut, setPartyOptOut] = useState(false);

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
      ? 'bg-emerald-400'
      : syncQuality === 'fair'
        ? 'bg-amber-400'
        : 'bg-rose-400';

  const cycleRepeat = () => {
    const order: RepeatMode[] = ['all', 'one', 'off'];
    const next = order[(order.indexOf(room.settings.repeat) + 1) % order.length];
    updateSettings({ repeat: next });
  };

  return (
    <div className="min-h-screen bg-[#07090f] text-slate-100 flex flex-col">
      {/* Compact Sticky Top Bar */}
      <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 bg-[#07090f]/90 backdrop-blur-md border-b border-white/8 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-display font-bold text-lg text-white whitespace-nowrap shrink-0">
            SyncBeat
          </span>
          <span className="text-slate-600" aria-hidden="true">/</span>
          <span className="font-mono text-sm font-semibold tracking-wider text-cyan-300 whitespace-nowrap shrink-0">
            {room.code}
          </span>
          <span className="hidden sm:inline-flex items-center gap-1.5 text-xs text-slate-400 whitespace-nowrap">
            <span className={`w-2 h-2 rounded-full ${qualityDot}`} aria-hidden="true" />
            <span>{qualityLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{latencyMs} ms</span>
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setCalibrationOpen(true)}
            aria-label="Open sync fine-tune calibration"
            className="min-w-[44px] min-h-[40px] px-3 rounded-xl bg-white/6 hover:bg-white/12 text-slate-200 text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Sliders className="w-4 h-4 text-cyan-400" aria-hidden="true" />
            <span className="hidden sm:inline">
              Sync {manualOffsetMs !== 0 ? `${manualOffsetMs > 0 ? '+' : ''}${manualOffsetMs}ms` : ''}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShareOpen(true)}
            className="min-h-[40px] px-3.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <QrCode className="w-4 h-4" aria-hidden="true" />
            <span>Invite</span>
          </button>

          <button
            type="button"
            onClick={leaveRoom}
            aria-label="Leave room"
            title="Leave room"
            className="min-w-[40px] min-h-[40px] rounded-xl bg-white/6 hover:bg-rose-500/20 text-slate-300 hover:text-rose-200 flex items-center justify-center transition-colors"
          >
            <LogOut className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Auto-reconnect banner */}
      {connectionState === 'reconnecting' && (
        <div
          role="status"
          className="bg-amber-500/15 border-b border-amber-400/25 px-4 py-2 text-xs text-amber-200 flex items-center justify-center gap-2"
        >
          <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Connection lost — reconnecting and resyncing audio automatically…</span>
        </div>
      )}

      {/* Main Responsive Stage: 3-column on desktop, tab-switched on mobile */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-4 sm:py-6 pb-20 lg:pb-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
          {/* Queue Panel (Left on Desktop, Tab on Mobile) */}
          <div
            className={`lg:col-span-4 lg:h-[calc(100vh-7.5rem)] ${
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
              onSelectTrack={(trackId) => sendPlayback('play', { trackId, positionSec: 0 })}
              onUploadTrack={uploadTrack}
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
            className={`lg:col-span-3 lg:h-[calc(100vh-7.5rem)] ${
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
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-[#07090f]/95 backdrop-blur-md border-t border-white/10 pb-safe"
      >
        <div className="grid grid-cols-3 h-14">
          <button
            type="button"
            onClick={() => setMobileTab('player')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
              mobileTab === 'player' ? 'text-cyan-400' : 'text-slate-400'
            }`}
          >
            <Disc3 className="w-5 h-5" aria-hidden="true" />
            <span>Player</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('queue')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
              mobileTab === 'queue' ? 'text-cyan-400' : 'text-slate-400'
            }`}
          >
            <ListMusic className="w-5 h-5" aria-hidden="true" />
            <span>Queue ({room.queue.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('devices')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
              mobileTab === 'devices' ? 'text-cyan-400' : 'text-slate-400'
            }`}
          >
            <Users className="w-5 h-5" aria-hidden="true" />
            <span>Devices ({room.guests.length})</span>
          </button>
        </div>
      </nav>

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-40 px-4 py-2.5 rounded-2xl bg-[#131a2b] border border-white/15 text-sm text-white shadow-xl max-w-[90vw] text-center"
        >
          {toast}
        </div>
      )}

      {/* Mandatory iOS / Browser Audio Unlock Gate */}
      {!audioUnlocked && (
        <AudioUnlockGate
          roomCode={room.code}
          trackTitle={activeTrack?.title}
          onUnlock={unlockAudio}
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
