import React from 'react';
import { BellRing, Minus, Plus, RotateCcw, Sliders, X } from 'lucide-react';

interface CalibrationModalProps {
  open: boolean;
  manualOffsetMs: number;
  latencyMs: number;
  driftMs: number;
  isHost: boolean;
  calibrationActive: boolean;
  calibrationBpm: number;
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
  onChangeOffset,
  onToggleBeep,
  onClose,
}) => {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Sync and Bluetooth latency calibration"
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-5"
    >
      <div className="w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl bg-[#0e131f] border border-white/12 p-6 space-y-6 shadow-2xl">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Sliders className="w-5 h-5 text-cyan-400" aria-hidden="true" />
            <h2 className="font-display text-xl font-bold text-white">Sync Fine-Tune</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close calibration dialog"
            className="min-w-[44px] min-h-[44px] rounded-xl bg-white/6 hover:bg-white/12 text-slate-300 flex items-center justify-center transition-colors"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Live telemetry readout */}
        <div className="grid grid-cols-3 gap-3 p-3.5 rounded-2xl bg-[#07090f] border border-white/8 text-center">
          <div>
            <div className="text-[11px] text-slate-400">Network RTT</div>
            <div className="font-mono tabular-nums text-base font-semibold text-white">
              {latencyMs} ms
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Clock Drift</div>
            <div className="font-mono tabular-nums text-base font-semibold text-cyan-300">
              {driftMs > 0 ? `+${driftMs}` : driftMs} ms
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Your Offset</div>
            <div className="font-mono tabular-nums text-base font-semibold text-rose-300">
              {manualOffsetMs > 0 ? `+${manualOffsetMs}` : manualOffsetMs} ms
            </div>
          </div>
        </div>

        {/* Fine-tune slider (-500 to +500 ms, step 5 ms) */}
        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs text-slate-400">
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
              className="min-h-[44px] px-4 rounded-xl bg-white/8 hover:bg-white/14 text-white text-sm font-mono flex items-center gap-1.5 transition-colors"
            >
              <Minus className="w-4 h-4" aria-hidden="true" />
              <span>5 ms</span>
            </button>

            <button
              type="button"
              onClick={() => onChangeOffset(0)}
              className="min-h-[44px] px-4 rounded-xl bg-white/6 hover:bg-white/12 text-slate-300 text-xs font-medium flex items-center gap-1.5 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Reset 0 ms</span>
            </button>

            <button
              type="button"
              onClick={() => onChangeOffset(manualOffsetMs + 5)}
              className="min-h-[44px] px-4 rounded-xl bg-white/8 hover:bg-white/14 text-white text-sm font-mono flex items-center gap-1.5 transition-colors"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>5 ms</span>
            </button>
          </div>
        </div>

        {/* Shared Calibration Beep Mode */}
        <div className="p-4 rounded-2xl bg-[#07090f] border border-white/8 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <BellRing className="w-4 h-4 text-cyan-400" aria-hidden="true" />
              <span className="text-sm font-semibold text-white">Calibration Beep Mode</span>
            </div>
            <span className="text-xs font-mono text-slate-400">
              {calibrationActive ? `Active · ${calibrationBpm} BPM` : 'Off'}
            </span>
          </div>

          <p className="text-xs text-slate-400 leading-relaxed">
            Plays a sharp metronome click on the exact same shared beat across every device.
            If your Bluetooth speaker sounds late, slide left toward -150 ms to -250 ms until the clicks lock into one beat.
          </p>

          {isHost ? (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => onToggleBeep(!calibrationActive, calibrationBpm)}
                className={`flex-1 min-h-[44px] px-4 rounded-xl text-sm font-semibold transition-colors ${
                  calibrationActive
                    ? 'bg-rose-500 text-white hover:bg-rose-400'
                    : 'bg-cyan-400 text-slate-950 hover:bg-cyan-300'
                }`}
              >
                {calibrationActive ? 'Stop Calibration Beeps' : 'Start Calibration Beeps'}
              </button>
              {[90, 120, 140].map((bpm) => (
                <button
                  key={bpm}
                  type="button"
                  onClick={() => onToggleBeep(true, bpm)}
                  className={`min-h-[44px] px-3 rounded-xl text-xs font-mono border transition-colors ${
                    calibrationBpm === bpm && calibrationActive
                      ? 'bg-cyan-400/20 border-cyan-400 text-cyan-200'
                      : 'bg-white/6 border-white/10 text-slate-300 hover:text-white'
                  }`}
                >
                  {bpm}
                </button>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              Ask the host to toggle Calibration Beep Mode so you can tune by ear.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
