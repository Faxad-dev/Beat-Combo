import React from 'react';
import { BellRing, Cloud, LogIn, Minus, Plus, RotateCcw, Sliders, X } from 'lucide-react';

interface CalibrationModalProps {
  open: boolean;
  manualOffsetMs: number;
  latencyMs: number;
  driftMs: number;
  isHost: boolean;
  calibrationActive: boolean;
  calibrationBpm: number;
  isSignedIn: boolean;
  cloudOffsetMs?: number;
  onSignIn?: () => void;
  onSaveToCloud?: () => void;
  onChangeOffset: (ms: number) => void;
  onToggleBeep: (active: boolean, bpm?: number) => void;
  onClose: () => void;
}

export const CalibrationModal: React.FC<CalibrationModalProps> = ({
  open,
  manualOffsetMs,
  latencyMs,
  driftMs,
  isHost,
  calibrationActive,
  calibrationBpm,
  isSignedIn,
  cloudOffsetMs,
  onSignIn,
  onSaveToCloud,
  onChangeOffset,
  onToggleBeep,
  onClose,
}) => {
  if (!open) return null;

  const isCloudSynced = isSignedIn && cloudOffsetMs === manualOffsetMs;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Sync and Bluetooth latency calibration"
      className="fixed inset-0 z-50 bg-[#1a1a1a]/45 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-5"
    >
      <div className="w-full sm:max-w-lg bg-white border-[1.5px] border-[#1a1a1a] shadow-[16px_16px_0_rgba(26,26,26,0.12)] p-6 space-y-6">
        <div className="flex items-center justify-between gap-4 pb-3 border-b border-[#1a1a1a]/12">
          <div className="flex items-center gap-2.5">
            <Sliders className="w-5 h-5 text-[#d44d44]" aria-hidden="true" />
            <h2 className="font-display italic text-2xl font-semibold text-[#1a1a1a]">
              Sync Fine-Tune
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close calibration dialog"
            className="min-w-[44px] min-h-[44px] bg-[#f2efeb] hover:bg-[#1a1a1a] text-[#1a1a1a] hover:text-white flex items-center justify-center transition-colors"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Live telemetry readout */}
        <div className="grid grid-cols-3 gap-3 p-3.5 bg-[#f2efeb] border border-[#1a1a1a]/15 text-center">
          <div>
            <div className="font-mono text-[10px] uppercase tracking-wider text-[#1a1a1a]/60">
              Network RTT
            </div>
            <div className="font-mono tabular-nums text-base font-semibold text-[#1a1a1a]">
              {latencyMs} ms
            </div>
          </div>
          <div>
            <div className="font-mono text-[10px] uppercase tracking-wider text-[#1a1a1a]/60">
              Clock Drift
            </div>
            <div className="font-mono tabular-nums text-base font-semibold text-[#1a1a1a]">
              {driftMs > 0 ? `+${driftMs}` : driftMs} ms
            </div>
          </div>
          <div>
            <div className="font-mono text-[10px] uppercase tracking-wider text-[#1a1a1a]/60">
              Your Offset
            </div>
            <div className="font-mono tabular-nums text-base font-semibold text-[#d44d44]">
              {manualOffsetMs > 0 ? `+${manualOffsetMs}` : manualOffsetMs} ms
            </div>
          </div>
        </div>

        {/* Fine-tune slider (-500 to +500 ms, step 5 ms) */}
        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs text-[#1a1a1a]/65">
            <span>Earlier (-500 ms · Bluetooth lag)</span>
            <span>Later (+500 ms)</span>
          </div>

          <input
            type="range"
            aria-label="Manual sync offset in milliseconds"
            min={-500}
            max={500}
            step={5}
            value={manualOffsetMs}
            onChange={(e) => onChangeOffset(Number(e.target.value))}
            className="syncbeat-slider w-full"
          />

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() => onChangeOffset(manualOffsetMs - 5)}
              className="min-h-[44px] px-4 bg-[#f2efeb] border border-[#1a1a1a]/25 hover:border-[#1a1a1a] text-[#1a1a1a] text-sm font-mono flex items-center gap-1.5 transition-colors"
            >
              <Minus className="w-4 h-4" aria-hidden="true" />
              <span>5 ms</span>
            </button>

            <button
              type="button"
              onClick={() => onChangeOffset(0)}
              className="min-h-[44px] px-4 bg-[#f2efeb] hover:bg-[#1a1a1a] text-[#1a1a1a] hover:text-white text-xs font-mono uppercase tracking-wider flex items-center gap-1.5 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Reset 0 ms</span>
            </button>

            <button
              type="button"
              onClick={() => onChangeOffset(manualOffsetMs + 5)}
              className="min-h-[44px] px-4 bg-[#f2efeb] border border-[#1a1a1a]/25 hover:border-[#1a1a1a] text-[#1a1a1a] text-sm font-mono flex items-center gap-1.5 transition-colors"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>5 ms</span>
            </button>
          </div>
        </div>

        {/* Cloud Calibration Profile Sync */}
        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-[#f2efeb] border border-[#1a1a1a]/15">
          <div className="flex items-center gap-2 text-xs text-[#1a1a1a]/80">
            <Cloud className="w-4 h-4 text-[#d44d44] shrink-0" aria-hidden="true" />
            <span>
              {isSignedIn
                ? isCloudSynced
                  ? 'Calibration synced to your Cloud Profile'
                  : 'Unsaved offset change'
                : 'Sign in to save Bluetooth offset across devices'}
            </span>
          </div>
          {isSignedIn ? (
            !isCloudSynced &&
            onSaveToCloud && (
              <button
                type="button"
                onClick={onSaveToCloud}
                className="min-h-[36px] px-3 bg-[#1a1a1a] hover:bg-[#d44d44] text-white font-mono text-[10px] uppercase tracking-wider shrink-0 transition-colors"
              >
                Save Now
              </button>
            )
          ) : (
            onSignIn && (
              <button
                type="button"
                onClick={onSignIn}
                className="min-h-[36px] px-3 bg-[#1a1a1a] hover:bg-[#d44d44] text-white font-mono text-[10px] uppercase tracking-wider inline-flex items-center gap-1.5 shrink-0 transition-colors"
              >
                <LogIn className="w-3 h-3" aria-hidden="true" />
                <span>Sign In</span>
              </button>
            )
          )}
        </div>

        {/* Shared Calibration Beep Mode */}
        <div className="p-4 bg-[#f2efeb] border border-[#1a1a1a]/15 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <BellRing className="w-4 h-4 text-[#d44d44]" aria-hidden="true" />
              <span className="text-sm font-semibold text-[#1a1a1a]">Calibration Beep Mode</span>
            </div>
            <span className="text-xs font-mono text-[#1a1a1a]/60">
              {calibrationActive ? `Active · ${calibrationBpm} BPM` : 'Off'}
            </span>
          </div>

          <p className="text-xs text-[#1a1a1a]/70 leading-relaxed">
            Plays a sharp metronome click on the exact same shared beat across every device.
            If your Bluetooth speaker sounds late, slide left toward -150 ms to -250 ms until the clicks lock into one beat.
          </p>

          {isHost ? (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => onToggleBeep(!calibrationActive, calibrationBpm)}
                className={`flex-1 min-h-[44px] px-4 font-mono text-xs uppercase tracking-wider font-semibold transition-colors ${
                  calibrationActive
                    ? 'bg-[#d44d44] text-white hover:bg-[#1a1a1a]'
                    : 'bg-[#1a1a1a] text-white hover:bg-[#d44d44]'
                }`}
              >
                {calibrationActive ? 'Stop Calibration Beeps' : 'Start Calibration Beeps'}
              </button>
              {[90, 120, 140].map((bpm) => (
                <button
                  key={bpm}
                  type="button"
                  onClick={() => onToggleBeep(true, bpm)}
                  className={`min-h-[44px] px-3 text-xs font-mono border transition-colors ${
                    calibrationBpm === bpm && calibrationActive
                      ? 'bg-[#d44d44] border-[#d44d44] text-white'
                      : 'bg-white border-[#1a1a1a]/25 text-[#1a1a1a] hover:border-[#1a1a1a]'
                  }`}
                >
                  {bpm}
                </button>
              ))}
            </div>
          ) : (
            <p className="text-xs text-[#1a1a1a]/55">
              Ask the host to toggle Calibration Beep Mode so you can tune by ear.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
