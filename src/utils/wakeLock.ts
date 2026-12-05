/**
 * Screen Wake Lock manager with graceful fallback on plain HTTP or unsupported iOS versions.
 * Note: navigator.wakeLock requires a secure context (HTTPS or localhost).
 */

type WakeLockSentinelLike = {
  released: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
};

export class WakeLockController {
  private sentinel: WakeLockSentinelLike | null = null;
  private activeRequested = false;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibility);
    }
  }

  private onVisibility = () => {
    if (document.visibilityState === 'visible' && this.activeRequested) {
      void this.acquire();
    }
  };

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'wakeLock' in navigator && window.isSecureContext;
  }

  async setEnabled(enabled: boolean): Promise<{ active: boolean; secureContext: boolean }> {
    this.activeRequested = enabled;
    if (!enabled) {
      await this.release();
      return { active: false, secureContext: typeof window !== 'undefined' ? window.isSecureContext : false };
    }
    const acquired = await this.acquire();
    return { active: acquired, secureContext: typeof window !== 'undefined' ? window.isSecureContext : false };
  }

  private async acquire(): Promise<boolean> {
    if (this.isSupported()) {
      try {
        const nav = navigator as Navigator & {
          wakeLock: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
        };
        if (this.sentinel && !this.sentinel.released) return true;
        this.sentinel = await nav.wakeLock.request('screen');
        return true;
      } catch {
        // Fall through to gentle fallback
      }
    }

    // Minimal silent NoSleep timer fallback when Wake Lock API isn't available
    if (!this.keepAliveTimer && typeof window !== 'undefined') {
      this.keepAliveTimer = setInterval(() => {
        // Keeps JS event loop active while tab is foregrounded
      }, 15_000);
    }
    return false;
  }

  async release(): Promise<void> {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.sentinel && !this.sentinel.released) {
      try {
        await this.sentinel.release();
      } catch {
        // ignore
      }
    }
    this.sentinel = null;
  }

  dispose(): void {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibility);
    }
    void this.release();
  }
}
