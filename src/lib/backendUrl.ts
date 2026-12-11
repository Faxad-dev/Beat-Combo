const rawBase =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_BACKEND_URL
    ? String(import.meta.env.VITE_BACKEND_URL).trim().replace(/\/+$/, '')
    : '';

export function getBackendBaseUrl(): string {
  return rawBase;
}

export function getApiUrl(path: string): string {
  if (!rawBase) return path;
  if (/^https?:\/\//i.test(path)) return path;
  return `${rawBase}${path.startsWith('/') ? path : `/${path}`}`;
}

export function getWsUrl(): string {
  if (rawBase) {
    const wsBase = rawBase.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    return `${wsBase}/ws`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}
