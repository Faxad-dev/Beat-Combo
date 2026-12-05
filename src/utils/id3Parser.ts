import { parseBlob } from 'music-metadata';

export interface ParsedAudioMeta {
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  coverDataUrl?: string;
  iosWarning: boolean;
  unsupportedReason?: string;
}

const SUPPORTED_EXTENSIONS = ['.mp3', '.m4a', '.aac', '.wav', '.mp4', '.ogg', '.flac'];

export function isSupportedAudioFile(file: File): {
  supported: boolean;
  iosWarning: boolean;
  ext: string;
} {
  const lower = file.name.toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lower.slice(dotIdx) : '';
  const supported = SUPPORTED_EXTENSIONS.includes(ext) || file.type.startsWith('audio/');
  const iosWarning =
    ext === '.ogg' ||
    ext === '.flac' ||
    file.type.includes('ogg') ||
    file.type.includes('flac');
  return { supported, iosWarning, ext };
}

async function resizeImageToDataUrl(bytes: Uint8Array, mime: string): Promise<string | undefined> {
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: mime || 'image/jpeg' });
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });
      const maxDim = 320;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return undefined;
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL('image/jpeg', 0.82);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return undefined;
  }
}

async function probeDurationViaElement(file: File): Promise<number> {
  const url = URL.createObjectURL(file);
  try {
    return await new Promise<number>((resolve) => {
      const audio = document.createElement('audio');
      audio.preload = 'metadata';
      const timer = setTimeout(() => resolve(0), 2500);
      audio.onloadedmetadata = () => {
        clearTimeout(timer);
        resolve(Number.isFinite(audio.duration) ? audio.duration : 0);
      };
      audio.onerror = () => {
        clearTimeout(timer);
        resolve(0);
      };
      audio.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function extractAudioMetadata(file: File): Promise<ParsedAudioMeta> {
  const { iosWarning } = isSupportedAudioFile(file);
  const rawBaseName = file.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim();

  // Attempt smart "Artist - Title" fallback from filename
  let fallbackArtist = 'Unknown Artist';
  let fallbackTitle = rawBaseName || 'Untitled Track';
  const dashSplit = rawBaseName.split(' - ');
  if (dashSplit.length >= 2) {
    fallbackArtist = dashSplit[0].trim() || fallbackArtist;
    fallbackTitle = dashSplit.slice(1).join(' - ').trim() || fallbackTitle;
  }

  try {
    const metadata = await parseBlob(file, { duration: true, skipPostHeaders: false });
    const title = metadata.common.title?.trim() || fallbackTitle;
    const artist = metadata.common.artist?.trim() || fallbackArtist;
    const album = metadata.common.album?.trim() || '';
    let durationSec = metadata.format.duration || 0;

    if (!durationSec || !Number.isFinite(durationSec)) {
      durationSec = await probeDurationViaElement(file);
    }

    let coverDataUrl: string | undefined;
    const pic = metadata.common.picture?.[0];
    if (pic && pic.data?.length) {
      coverDataUrl = await resizeImageToDataUrl(pic.data, pic.format);
    }

    return {
      title,
      artist,
      album,
      durationSec,
      coverDataUrl,
      iosWarning,
    };
  } catch {
    const durationSec = await probeDurationViaElement(file);
    return {
      title: fallbackTitle,
      artist: fallbackArtist,
      album: '',
      durationSec,
      iosWarning,
    };
  }
}
