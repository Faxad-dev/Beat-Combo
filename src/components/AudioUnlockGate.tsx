import React, { useState } from 'react';
import { Volume2 } from 'lucide-react';

interface AudioUnlockGateProps {
  roomCode: string;
  trackTitle?: string;
  onUnlock: () => Promise<boolean>;
  onDismiss: () => void;
  onLeave: () => void;
}

export const AudioUnlockGate: React.FC<AudioUnlockGateProps> = ({
  roomCode,
  trackTitle,
  onUnlock,
  onDismiss,
  onLeave,
}) => {
  const [unlocking, setUnlocking] = useState(false);
  const [failedOnce, setFailedOnce] = useState(false);

  const handleTap = async () => {
    setUnlocking(true);
    const ok = await onUnlock();
    setUnlocking(false);
    if (!ok) {
      setFailedOnce(true);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#f2efeb]/95 backdrop-blur-md flex items-center justify-center p-5">
      <div className="w-full max-w-md p-8 bg-white border-[1.5px] border-[#1a1a1a] shadow-[16px_16px_0_rgba(26,26,26,0.08)] text-center space-y-6">
        <div className="w-16 h-16 mx-auto bg-[#f2efeb] border border-[#1a1a1a] flex items-center justify-center text-[#d44d44]">
          <Volume2 className="w-8 h-8" aria-hidden="true" />
        </div>

        <div className="space-y-2">
          <div className="text-xs font-mono tracking-widest text-[#d44d44] uppercase">
            Room {roomCode}
          </div>
          <h2 className="font-display text-3xl font-semibold text-[#1a1a1a]">
            Tap to Enable Audio
          </h2>
          <p className="text-sm text-[#1a1a1a]/75 leading-relaxed">
            Mobile browsers require one tap before playing synchronized sound.
            {trackTitle ? ` "${trackTitle}" will begin downloading immediately.` : ''}
          </p>
          {failedOnce && (
            <p className="text-xs text-[#d44d44] pt-1">
              Browser blocked audio output in this view. Try tapping again or continue as controller.
            </p>
          )}
        </div>

        <div className="space-y-2.5">
          <button
            type="button"
            onClick={handleTap}
            disabled={unlocking}
            className="w-full min-h-[54px] px-6 bg-[#1a1a1a] hover:bg-[#d44d44] text-white font-mono text-xs uppercase tracking-[0.2em] font-semibold transition-colors"
          >
            {unlocking ? 'Unlocking Audio…' : 'Enable Audio & Sync'}
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className="w-full min-h-[44px] px-4 text-sm text-[#1a1a1a]/70 hover:text-[#1a1a1a] hover:bg-[#f2efeb] transition-colors"
          >
            Continue without audio
          </button>
          <button
            type="button"
            onClick={onLeave}
            className="w-full min-h-[44px] px-4 text-sm text-[#1a1a1a]/55 hover:text-[#d44d44] transition-colors"
          >
            Leave Room
          </button>
        </div>

        <p className="text-xs text-[#1a1a1a]/55">
          Make sure your phone ringer/silent switch isn’t muted on iOS and volume is turned up.
        </p>
      </div>
    </div>
  );
};
