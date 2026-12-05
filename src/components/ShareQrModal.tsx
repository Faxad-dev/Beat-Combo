import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Share2, X } from 'lucide-react';

interface ShareQrModalProps {
  open: boolean;
  roomCode: string;
  onClose: () => void;
}

export const ShareQrModal: React.FC<ShareQrModalProps> = ({ open, roomCode, onClose }) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  const joinUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?room=${encodeURIComponent(roomCode)}`
      : '';

  useEffect(() => {
    if (!open || !joinUrl) return;
    QRCode.toDataURL(joinUrl, {
      width: 260,
      margin: 2,
      color: { dark: '#07090f', light: '#f8fafc' },
    })
      .then((url) => setQrDataUrl(url))
      .catch(() => setQrDataUrl(''));
  }, [joinUrl, open]);

  if (!open) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(joinUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `Join SyncBeat Room ${roomCode}`,
          text: `Join my SyncBeat party speaker room (${roomCode})`,
          url: joinUrl,
        });
      } catch {
        // user cancelled
      }
    } else {
      await handleCopy();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Invite friends to room"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-5"
    >
      <div className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl bg-[#0e131f] border border-white/12 p-6 space-y-5 text-center shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-xl font-bold text-white">Invite Devices</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close invite dialog"
            className="min-w-[44px] min-h-[44px] rounded-xl bg-white/6 hover:bg-white/12 text-slate-300 flex items-center justify-center"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <div className="p-4 rounded-2xl bg-slate-50 inline-block mx-auto">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`QR code for room ${roomCode}`}
              className="w-52 h-52 block"
            />
          ) : (
            <div className="w-52 h-52 flex items-center justify-center text-slate-500 text-xs">
              Generating QR…
            </div>
          )}
        </div>

        <div className="space-y-1">
          <div className="text-xs text-slate-400">Room Code</div>
          <div className="font-mono text-3xl font-bold tracking-[0.28em] text-cyan-300">
            {roomCode}
          </div>
          <p className="text-xs text-slate-400 break-all pt-1">{joinUrl}</p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={handleCopy}
            className="min-h-[48px] px-4 rounded-xl bg-white/8 hover:bg-white/14 text-white text-sm font-medium flex items-center justify-center gap-2 transition-colors"
          >
            {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
            <span>{copied ? 'Copied' : 'Copy Link'}</span>
          </button>

          <button
            type="button"
            onClick={handleShare}
            className="min-h-[48px] px-4 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
          >
            <Share2 className="w-4 h-4" aria-hidden="true" />
            <span>Share</span>
          </button>
        </div>
      </div>
    </div>
  );
};
