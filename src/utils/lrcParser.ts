export interface LrcLine {
  timeSec: number;
  text: string;
}

const TIMESTAMP_REGEX = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

export function parseLrc(raw: string): LrcLine[] {
  if (!raw) return [];
  const lines: LrcLine[] = [];

  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const matches = Array.from(trimmed.matchAll(TIMESTAMP_REGEX));
    if (matches.length === 0) continue;

    const lyricText = trimmed.replace(TIMESTAMP_REGEX, '').trim();
    if (!lyricText) continue;

    for (const m of matches) {
      const minutes = Number(m[1]);
      const seconds = Number(m[2]);
      const fracStr = m[3] || '0';
      const fracSec =
        fracStr.length === 3
          ? Number(fracStr) / 1000
          : fracStr.length === 2
            ? Number(fracStr) / 100
            : Number(fracStr) / 10;

      const timeSec = minutes * 60 + seconds + fracSec;
      if (Number.isFinite(timeSec)) {
        lines.push({ timeSec, text: lyricText });
      }
    }
  }

  return lines.sort((a, b) => a.timeSec - b.timeSec);
}

export function findActiveLrcIndex(lines: LrcLine[], currentSec: number): number {
  if (lines.length === 0) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  let best = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].timeSec <= currentSec + 0.12) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}
