import React, { useState } from 'react';
import { Volume2 } from 'lucide-react';

interface AudioUnlockGateProps {
  roomCode: string;
  trackTitle?: string;
  onUnlock: () => Promise<boolean>;
  onLeave: () => void;
}

export const AudioUnlockGate: React.FC<AudioUnlockGateProps> = ({
  roomCode,
  trackTitle,
  onUnlock,
  onLeave,
}) => {
  const [unlocking, setUnlocking] = useState(false);

  const handleTap = async () => {
    setUnlocking(true);
    await onUnlock();
    setUnlocking(false);
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#07090f]/92 backdrop-blur-xl flex items-center justify-center p-5">
      <div className="w-full max-w-md p-7 rounded-3xl bg-[#0e131f] border border-white/12 text-center space-y-6 shadow-2xl">
        <div className="w-16 h-16 mx-auto rounded-2xl bg-cyan-400/15 border border-cyan-400/30 flex items-center justify-center text-cyan-300">
          <Volume2 className="w-8 h-8" aria-hidden="true" />
        </div>

        <div className="space-y-2">
          <div className="text-xs font-mono tracking-widest text-cyan-400 uppercase">
            Room {roomCode}
          </div>
          <h2 className="font-display text-2xl font-bold text-white">
            Tap to Enable Audio
          </h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            Mobile browsers require one tap before playing synchronized sound.
            {trackTitle ? ` "${trackTitle}" will begin downloading immediately.` : ''}
          </p>
        </div>

        <div className="space-y-3">
          <button
            type="button"
            onClick={handleTap}
            disabled={unlocking}
            className="w-full min-h-[56px] px-6 rounded-2xl bg-gradient-to-r from-cyan-400 to-sky-400 hover:from-cyan-300 hover:to-sky-300 text-slate-950 font-semibold text-base transition-transform active:scale-[0.98]"
          >
            {unlocking ? 'Unlocking Audio…' : 'Enable Audio & Sync'}
          </button>
          <button
            type="button"
            onClick={onLeave}
            className="w-full min-h-[44px] px-4 rounded-xl text-sm text-slate-400 hover:text-white transition-colors"
          >
            Leave Room
          </button>
        </div>

        <p className="text-xs text-slate-500">
          Make sure your phone ringer/silent switch isn’t muted on iOS and volume is turned up.
        </p>
      </div>
    </div>
  );
};
