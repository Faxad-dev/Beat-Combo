import React, { useState } from 'react';
import { Crown, Lock, ShieldCheck, Unlock, UserMinus, Users } from 'lucide-react';
import type { GuestInfo, GuestStatus, RoomSettings, SyncQuality } from '../shared/protocol.ts';

interface LobbyGuestsSheetProps {
  guests: GuestInfo[];
  currentClientId: string | null;
  isHost: boolean;
  settings: RoomSettings;
  maxGuests: number;
  onUpdateSettings: (s: Partial<RoomSettings>) => void;
  onKickGuest: (guestId: string) => void;
  onTransferHost: (guestId: string) => void;
  onEndRoom: () => void;
}

function formatGuestStatus(status: GuestStatus, progress: number): string {
  switch (status) {
    case 'connecting':
      return 'Connecting';
    case 'downloading':
      return `Downloading ${progress}%`;
    case 'decoding':
      return 'Decoding audio';
    case 'ready':
      return 'Ready';
    case 'out_of_sync':
      return 'Resyncing';
    case 'error':
      return 'Decode error';
  }
}

function getQualityMeta(quality: SyncQuality): { label: string; colorClass: string; dotClass: string } {
  switch (quality) {
    case 'good':
      return { label: 'Good', colorClass: 'text-emerald-400', dotClass: 'bg-emerald-400' };
    case 'fair':
      return { label: 'Fair', colorClass: 'text-amber-400', dotClass: 'bg-amber-400' };
    case 'poor':
      return { label: 'Drift', colorClass: 'text-rose-400', dotClass: 'bg-rose-400' };
  }
}

export const LobbyGuestsSheet: React.FC<LobbyGuestsSheetProps> = ({
  guests,
  currentClientId,
  isHost,
  settings,
  maxGuests,
  onUpdateSettings,
  onKickGuest,
  onTransferHost,
  onEndRoom,
}) => {
  const [confirmEnd, setConfirmEnd] = useState(false);

  return (
    <section
      aria-label="Room devices and host controls"
      className="rounded-3xl bg-[#0e131f]/90 backdrop-blur-md border border-white/10 p-5 flex flex-col gap-5 h-full"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Users className="w-5 h-5 text-cyan-400" aria-hidden="true" />
          <h2 className="font-display text-lg font-bold text-white">Devices</h2>
        </div>
        <span className="text-xs font-mono tabular-nums text-slate-400">
          {guests.length}/{maxGuests} online
        </span>
      </div>

      {/* Host Room Toggles */}
      {isHost && (
        <div className="space-y-2.5 pb-4 border-b border-white/8">
          <label className="flex items-center justify-between gap-3 min-h-[44px] cursor-pointer">
            <span className="text-sm text-slate-200">Guests can control playback</span>
            <input
              type="checkbox"
              checked={settings.guestsCanControlPlayback}
              onChange={(e) => onUpdateSettings({ guestsCanControlPlayback: e.target.checked })}
              className="w-5 h-5 accent-cyan-400 rounded cursor-pointer"
            />
          </label>
          <label className="flex items-center justify-between gap-3 min-h-[44px] cursor-pointer">
            <span className="text-sm text-slate-200">Guests can add songs</span>
            <input
              type="checkbox"
              checked={settings.guestsCanAddSongs}
              onChange={(e) => onUpdateSettings({ guestsCanAddSongs: e.target.checked })}
              className="w-5 h-5 accent-cyan-400 rounded cursor-pointer"
            />
          </label>
          <button
            type="button"
            onClick={() => onUpdateSettings({ locked: !settings.locked })}
            className={`w-full min-h-[44px] px-4 rounded-xl text-sm font-medium border flex items-center justify-center gap-2 transition-colors ${
              settings.locked
                ? 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                : 'bg-[#07090f] border-white/10 text-slate-300 hover:text-white'
            }`}
          >
            {settings.locked ? (
              <>
                <Lock className="w-4 h-4" aria-hidden="true" />
                <span>Room Locked (Tap to Unlock)</span>
              </>
            ) : (
              <>
                <Unlock className="w-4 h-4" aria-hidden="true" />
                <span>Lock Room to New Joiners</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* Guest List */}
      <div className="flex-1 overflow-y-auto divide-y divide-white/8 -mx-1 px-1">
        {guests.map((guest) => {
          const isMe = guest.id === currentClientId;
          const q = getQualityMeta(guest.syncQuality);
          return (
            <div key={guest.id} className="py-3 first:pt-0 last:pb-0 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 flex items-center gap-2">
                  <span className="font-medium text-sm text-white truncate">
                    {guest.name}
                  </span>
                  <span className="text-xs text-slate-400 whitespace-nowrap">
                    {guest.isHost ? 'Host' : ''}
                    {guest.isHost && isMe ? ' · ' : ''}
                    {isMe ? 'You' : ''}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0 text-xs font-mono tabular-nums">
                  <span className={`w-2 h-2 rounded-full ${q.dotClass}`} aria-hidden="true" />
                  <span className={q.colorClass}>{q.label}</span>
                  <span className="text-slate-500" aria-hidden="true">·</span>
                  <span className="text-slate-300">{guest.latencyMs} ms</span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                <div className="flex items-center gap-2 flex-wrap">
                  <span>{formatGuestStatus(guest.status, guest.downloadProgress)}</span>
                  {guest.driftMs !== 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        drift {guest.driftMs > 0 ? `+${guest.driftMs}` : guest.driftMs} ms
                      </span>
                    </>
                  )}
                  {!guest.audioUnlocked && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-amber-300">Audio muted/locked</span>
                    </>
                  )}
                </div>

                {isHost && !guest.isHost && (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onTransferHost(guest.id)}
                      title={`Transfer host to ${guest.name}`}
                      aria-label={`Transfer host to ${guest.name}`}
                      className="min-w-[36px] min-h-[36px] rounded-lg hover:bg-white/10 text-slate-400 hover:text-cyan-300 flex items-center justify-center transition-colors"
                    >
                      <Crown className="w-4 h-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onKickGuest(guest.id)}
                      title={`Remove ${guest.name}`}
                      aria-label={`Remove ${guest.name} from room`}
                      className="min-w-[36px] min-h-[36px] rounded-lg hover:bg-rose-500/15 text-slate-400 hover:text-rose-300 flex items-center justify-center transition-colors"
                    >
                      <UserMinus className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Host End Room Footer */}
      {isHost && (
        <div className="pt-3 border-t border-white/8">
          {!confirmEnd ? (
            <button
              type="button"
              onClick={() => setConfirmEnd(true)}
              className="w-full min-h-[44px] rounded-xl bg-rose-500/12 hover:bg-rose-500/20 border border-rose-500/25 text-rose-300 text-sm font-medium transition-colors"
            >
              End Room for Everyone
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onEndRoom}
                className="flex-1 min-h-[44px] rounded-xl bg-rose-500 hover:bg-rose-400 text-white text-sm font-semibold transition-colors"
              >
                Confirm End
              </button>
              <button
                type="button"
                onClick={() => setConfirmEnd(false)}
                className="min-h-[44px] px-4 rounded-xl bg-white/8 text-slate-300 text-sm hover:text-white transition-colors"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}

      {!isHost && (
        <div className="pt-2 border-t border-white/8 text-xs text-slate-400 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-cyan-400 shrink-0" aria-hidden="true" />
          <span>If the host leaves, the oldest guest becomes host automatically.</span>
        </div>
      )}
    </section>
  );
};
