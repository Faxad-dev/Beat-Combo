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
      return { label: 'Good', colorClass: 'text-emerald-700', dotClass: 'bg-emerald-600' };
    case 'fair':
      return { label: 'Fair', colorClass: 'text-amber-700', dotClass: 'bg-amber-600' };
    case 'poor':
      return { label: 'Drift', colorClass: 'text-[#d44d44]', dotClass: 'bg-[#d44d44]' };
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
      className="bg-white border-[1.5px] border-[#1a1a1a] shadow-[10px_10px_0_rgba(26,26,26,0.08)] p-5 flex flex-col gap-5 h-full"
    >
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#1a1a1a]/12">
        <div className="flex items-center gap-2.5">
          <Users className="w-5 h-5 text-[#d44d44]" aria-hidden="true" />
          <h2 className="font-display italic text-2xl font-semibold text-[#1a1a1a]">Devices</h2>
        </div>
        <span className="text-xs font-mono tabular-nums text-[#1a1a1a]/60">
          {guests.length}/{maxGuests} online
        </span>
      </div>

      {/* Host Room Toggles */}
      {isHost && (
        <div className="space-y-2.5 pb-4 border-b border-[#1a1a1a]/12">
          <label className="flex items-center justify-between gap-3 min-h-[44px] cursor-pointer">
            <span className="text-sm text-[#1a1a1a]">Guests can control playback</span>
            <input
              type="checkbox"
              checked={settings.guestsCanControlPlayback}
              onChange={(e) => onUpdateSettings({ guestsCanControlPlayback: e.target.checked })}
              className="w-5 h-5 accent-[#d44d44] cursor-pointer"
            />
          </label>
          <label className="flex items-center justify-between gap-3 min-h-[44px] cursor-pointer">
            <span className="text-sm text-[#1a1a1a]">Guests can add songs</span>
            <input
              type="checkbox"
              checked={settings.guestsCanAddSongs}
              onChange={(e) => onUpdateSettings({ guestsCanAddSongs: e.target.checked })}
              className="w-5 h-5 accent-[#d44d44] cursor-pointer"
            />
          </label>
          <button
            type="button"
            onClick={() => onUpdateSettings({ locked: !settings.locked })}
            className={`w-full min-h-[44px] px-4 font-mono text-[11px] uppercase tracking-wider border flex items-center justify-center gap-2 transition-colors ${
              settings.locked
                ? 'bg-[#d44d44] border-[#d44d44] text-white'
                : 'bg-[#f2efeb] border-[#1a1a1a]/25 text-[#1a1a1a] hover:border-[#1a1a1a]'
            }`}
          >
            {settings.locked ? (
              <>
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Room Locked (Unlock)</span>
              </>
            ) : (
              <>
                <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Lock Room</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* Guest List */}
      <div className="flex-1 overflow-y-auto divide-y divide-[#1a1a1a]/10 -mx-1 px-1">
        {guests.map((guest) => {
          const isMe = guest.id === currentClientId;
          const q = getQualityMeta(guest.syncQuality);
          return (
            <div key={guest.id} className="py-3 first:pt-0 last:pb-0 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 flex items-center gap-2">
                  <span className="font-semibold text-sm text-[#1a1a1a] truncate">
                    {guest.name}
                  </span>
                  <span className="font-mono text-[11px] text-[#1a1a1a]/55 whitespace-nowrap">
                    {guest.isHost ? 'Host' : ''}
                    {guest.isHost && isMe ? ' · ' : ''}
                    {isMe ? 'You' : ''}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0 text-xs font-mono tabular-nums">
                  <span className={`w-2 h-2 rounded-full ${q.dotClass}`} aria-hidden="true" />
                  <span className={q.colorClass}>{q.label}</span>
                  <span className="text-[#1a1a1a]/30" aria-hidden="true">·</span>
                  <span className="text-[#1a1a1a]/70">{guest.latencyMs} ms</span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-xs text-[#1a1a1a]/60">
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
                      <span className="text-[#d44d44]">Audio muted/locked</span>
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
                      className="min-w-[36px] min-h-[36px] hover:bg-[#f2efeb] text-[#1a1a1a]/55 hover:text-[#1a1a1a] flex items-center justify-center transition-colors"
                    >
                      <Crown className="w-4 h-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onKickGuest(guest.id)}
                      title={`Remove ${guest.name}`}
                      aria-label={`Remove ${guest.name} from room`}
                      className="min-w-[36px] min-h-[36px] hover:bg-[#d44d44]/12 text-[#1a1a1a]/55 hover:text-[#d44d44] flex items-center justify-center transition-colors"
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
        <div className="pt-3 border-t border-[#1a1a1a]/12">
          {!confirmEnd ? (
            <button
              type="button"
              onClick={() => setConfirmEnd(true)}
              className="w-full min-h-[44px] bg-[#f2efeb] hover:bg-[#d44d44] border border-[#1a1a1a]/25 hover:border-[#d44d44] text-[#1a1a1a] hover:text-white font-mono text-[11px] uppercase tracking-wider font-semibold transition-colors"
            >
              End Room for Everyone
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onEndRoom}
                className="flex-1 min-h-[44px] bg-[#d44d44] hover:bg-[#1a1a1a] text-white font-mono text-[11px] uppercase tracking-wider font-semibold transition-colors"
              >
                Confirm End
              </button>
              <button
                type="button"
                onClick={() => setConfirmEnd(false)}
                className="min-h-[44px] px-4 bg-[#f2efeb] text-[#1a1a1a] text-xs font-medium hover:bg-[#1a1a1a]/10 transition-colors"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}

      {!isHost && (
        <div className="pt-2 border-t border-[#1a1a1a]/12 text-xs text-[#1a1a1a]/60 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[#d44d44] shrink-0" aria-hidden="true" />
          <span>If the host leaves, the oldest guest becomes host automatically.</span>
        </div>
      )}
    </section>
  );
};
