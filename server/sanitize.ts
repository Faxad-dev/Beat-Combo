import path from 'path';

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const ALLOWED_AUDIO_EXTS = new Set([
  '.mp3',
  '.m4a',
  '.aac',
  '.wav',
  '.ogg',
  '.flac',
  '.mp4',
]);

const MIME_BY_EXT: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.mp4': 'audio/mp4',
};

export function generateRoomCode(existing: Set<string>): string {
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
    }
    if (!existing.has(code)) {
      return code;
    }
  }
  return Date.now().toString(36).toUpperCase().slice(-6).padStart(6, 'S');
}

export function sanitizeRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

export function sanitizeText(raw: unknown, maxLen: number, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function sanitizeLrc(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F<>]/g, '')
    .slice(0, 250_000)
    .trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

export function sanitizeCoverDataUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  if (raw.length > 600_000) return undefined;
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(raw)) {
    return raw;
  }
  return undefined;
}

export function validateAudioFile(originalName: string, mimeType: string): {
  valid: boolean;
  ext: string;
  normalizedMime: string;
  iosWarning: boolean;
} {
  const ext = path.extname(originalName || '').toLowerCase();
  if (!ALLOWED_AUDIO_EXTS.has(ext)) {
    return { valid: false, ext, normalizedMime: '', iosWarning: false };
  }
  const normalizedMime =
    mimeType && mimeType.startsWith('audio/') ? mimeType : MIME_BY_EXT[ext] || 'audio/mpeg';
  const iosWarning = ext === '.ogg' || ext === '.flac' || normalizedMime.includes('ogg') || normalizedMime.includes('flac');
  return { valid: true, ext, normalizedMime, iosWarning };
}

export function assertPathInsideRoot(rootDir: string, targetPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  if (
    resolvedTarget !== resolvedRoot &&
    !resolvedTarget.startsWith(resolvedRoot + path.sep)
  ) {
    throw new Error('Path traversal attempt blocked');
  }
  return resolvedTarget;
}
