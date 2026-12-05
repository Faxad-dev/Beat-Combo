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
      color: { dark: '#1a1a1a', light: '#f2efeb' },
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
      className="fixed inset-0 z-50 bg-[#1a1a1a]/45 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-5"
    >
      <div className="w-full sm:max-w-sm bg-white border-[1.5px] border-[#1a1a1a] shadow-[16px_16px_0_rgba(26,26,26,0.12)] p-6 space-y-5 text-center">
        <div className="flex items-center justify-between pb-2 border-b border-[#1a1a1a]/10">
          <h2 className="font-display italic text-2xl font-semibold text-[#1a1a1a]">
            Invite Devices
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close invite dialog"
            className="min-w-[44px] min-h-[44px] bg-[#f2efeb] hover:bg-[#1a1a1a] text-[#1a1a1a] hover:text-white flex items-center justify-center transition-colors"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <div className="p-3 bg-[#f2efeb] border border-[#1a1a1a]/20 inline-block mx-auto">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`QR code for room ${roomCode}`}
              className="w-52 h-52 block"
            />
          ) : (
            <div className="w-52 h-52 flex items-center justify-center text-[#1a1a1a]/60 text-xs">
              Generating QR…
            </div>
          )}
        </div>

        <div className="space-y-1">
          <div className="font-mono text-[11px] uppercase tracking-widest text-[#1a1a1a]/60">
            Entry Code
          </div>
          <div className="font-mono text-3xl font-semibold tracking-[0.28em] text-[#d44d44]">
            {roomCode}
          </div>
          <p className="text-xs text-[#1a1a1a]/60 break-all pt-1">{joinUrl}</p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={handleCopy}
            className="min-h-[48px] px-4 bg-[#f2efeb] border border-[#1a1a1a] hover:bg-[#1a1a1a] text-[#1a1a1a] hover:text-white text-xs font-mono uppercase tracking-wider flex items-center justify-center gap-2 transition-colors"
          >
            {copied ? <Check className="w-4 h-4 text-emerald-700" /> : <Copy className="w-4 h-4" />}
            <span>{copied ? 'Copied' : 'Copy Link'}</span>
          </button>

          <button
            type="button"
            onClick={handleShare}
            className="min-h-[48px] px-4 bg-[#1a1a1a] hover:bg-[#d44d44] text-white text-xs font-mono uppercase tracking-wider font-semibold flex items-center justify-center gap-2 transition-colors"
          >
            <Share2 className="w-4 h-4" aria-hidden="true" />
            <span>Share</span>
          </button>
        </div>
      </div>
    </div>
  );
};
