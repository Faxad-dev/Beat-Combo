import React, { useEffect, useRef } from 'react';
import type { AudioSyncEngine } from '../audio/AudioSyncEngine.ts';
import type { VisualizerMode } from '../shared/protocol.ts';

interface AudioVisualizerProps {
  engine: AudioSyncEngine;
  mode: VisualizerMode;
  isPlaying: boolean;
}

export const AudioVisualizer: React.FC<AudioVisualizerProps> = ({
  engine,
  mode,
  isPlaying,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;

    const render = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = canvas.getBoundingClientRect();
      const targetW = Math.max(100, Math.round(rect.width * dpr));
      const targetH = Math.max(60, Math.round(rect.height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      const w = rect.width;
      const h = rect.height;
      ctx.clearRect(0, 0, w, h);

      const { freq, time } = engine.getVisualizerData();

      if (mode === 'bars') {
        const barCount = 36;
        const gap = 4;
        const barW = Math.max(2, (w - gap * (barCount - 1)) / barCount);
        const grad = ctx.createLinearGradient(0, h, 0, 0);
        grad.addColorStop(0, '#22d3ee');
        grad.addColorStop(0.6, '#38bdf8');
        grad.addColorStop(1, '#fb7185');
        ctx.fillStyle = grad;

        for (let i = 0; i < barCount; i++) {
          const bin = Math.min(freq.length - 1, Math.floor((i / barCount) * (freq.length * 0.72)));
          const val = isPlaying ? freq[bin] / 255 : 0.06;
          const barH = Math.max(4, val * (h - 6));
          const x = i * (barW + gap);
          const y = h - barH;
          ctx.beginPath();
          ctx.roundRect(x, y, barW, barH, Math.min(4, barW / 2));
          ctx.fill();
        }
      } else if (mode === 'waveform') {
        ctx.lineWidth = 2.5;
        const grad = ctx.createLinearGradient(0, 0, w, 0);
        grad.addColorStop(0, '#22d3ee');
        grad.addColorStop(0.5, '#38bdf8');
        grad.addColorStop(1, '#fb7185');
        ctx.strokeStyle = grad;
        ctx.beginPath();

        const step = Math.max(1, Math.floor(time.length / 96));
        const sliceW = w / (time.length / step);
        let x = 0;
        for (let i = 0; i < time.length; i += step) {
          const v = isPlaying ? time[i] / 128.0 : 1.0;
          const y = (v * h) / 2;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
          x += sliceW;
        }
        ctx.stroke();
      } else {
        // Circular radial bars
        const cx = w / 2;
        const cy = h / 2;
        const baseR = Math.min(w, h) * 0.28;
        const maxExtend = Math.min(w, h) * 0.19;
        const spokes = 48;

        for (let i = 0; i < spokes; i++) {
          const angle = (i / spokes) * Math.PI * 2 - Math.PI / 2;
          const bin = Math.min(freq.length - 1, Math.floor((i / spokes) * (freq.length * 0.7)));
          const val = isPlaying ? freq[bin] / 255 : 0.08;
          const len = 4 + val * maxExtend;

          const x1 = cx + Math.cos(angle) * baseR;
          const y1 = cy + Math.sin(angle) * baseR;
          const x2 = cx + Math.cos(angle) * (baseR + len);
          const y2 = cy + Math.sin(angle) * (baseR + len);

          ctx.strokeStyle = i % 2 === 0 ? 'rgba(34, 211, 238, 0.85)' : 'rgba(251, 113, 133, 0.8)';
          ctx.lineWidth = 2.5;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
      }

      ctx.restore();
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [engine, isPlaying, mode]);

  return (
    <canvas
      ref={canvasRef}
      aria-label="Live audio spectrum visualizer"
      className="w-full h-full block"
    />
  );
};
