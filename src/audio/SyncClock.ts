/**
 * NTP-style clock synchronization over WebSocket.
 * Maps server epoch time (ms) onto monotonic local performance.now() time (ms).
 */

export interface SyncSample {
  rttMs: number;
  offsetMs: number; // serverTime - performance.now()
  receivedAtPerf: number;
}

export class SyncClock {
  private samples: SyncSample[] = [];
  private offsetMs = 0;
  private medianRttMs = 0;
  private initialized = false;
  private pendingProbes = new Map<string, number>();

  private readonly maxWindowSamples = 20;

  createProbe(): { probeId: string; clientSendTime: number } {
    const probeId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const clientSendTime = performance.now();
    this.pendingProbes.set(probeId, clientSendTime);
    if (this.pendingProbes.size > 60) {
      const oldestKey = this.pendingProbes.keys().next().value;
      if (oldestKey) this.pendingProbes.delete(oldestKey);
    }
    return { probeId, clientSendTime };
  }

  handlePong(
    probeId: string,
    clientSendTime: number,
    serverReceiveTime: number,
    serverSendTime: number
  ): { rttMs: number; offsetMs: number } | null {
    const t0 = this.pendingProbes.get(probeId) ?? clientSendTime;
    this.pendingProbes.delete(probeId);

    const t3 = performance.now();
    if (!Number.isFinite(t0) || t0 <= 0 || t3 < t0) return null;

    const serverProcessingMs = Math.max(0, serverSendTime - serverReceiveTime);
    const rttMs = Math.max(0.1, t3 - t0 - serverProcessingMs);
    const serverMid = (serverReceiveTime + serverSendTime) / 2;
    const clientMidPerf = t0 + (t3 - t0) / 2;
    const sampleOffset = serverMid - clientMidPerf;

    this.samples.push({
      rttMs,
      offsetMs: sampleOffset,
      receivedAtPerf: t3,
    });
    if (this.samples.length > this.maxWindowSamples) {
      this.samples.shift();
    }

    this.recomputeOffset();
    return { rttMs: this.medianRttMs, offsetMs: this.offsetMs };
  }

  private recomputeOffset(): void {
    if (this.samples.length === 0) return;

    // Sort by lowest RTT and keep the best 40% (at least 1, up to 8 samples)
    const sortedByRtt = [...this.samples].sort((a, b) => a.rttMs - b.rttMs);
    const keepCount = Math.max(1, Math.min(8, Math.ceil(sortedByRtt.length * 0.4)));
    const best = sortedByRtt.slice(0, keepCount);

    const rtts = best.map((s) => s.rttMs).sort((a, b) => a - b);
    const offsets = best.map((s) => s.offsetMs).sort((a, b) => a - b);

    const midIdx = Math.floor(offsets.length / 2);
    const targetOffset =
      offsets.length % 2 === 1
        ? offsets[midIdx]
        : (offsets[midIdx - 1] + offsets[midIdx]) / 2;

    const midRttIdx = Math.floor(rtts.length / 2);
    this.medianRttMs =
      rtts.length % 2 === 1
        ? rtts[midRttIdx]
        : (rtts[midRttIdx - 1] + rtts[midRttIdx]) / 2;

    if (!this.initialized) {
      this.offsetMs = targetOffset;
      this.initialized = true;
      return;
    }

    // Smooth background drift without sudden jumps unless clock diverged wildly (>250ms)
    const diff = targetOffset - this.offsetMs;
    if (Math.abs(diff) > 250) {
      this.offsetMs = targetOffset;
    } else {
      const clampedStep = Math.max(-8, Math.min(8, diff * 0.25));
      this.offsetMs += clampedStep;
    }
  }

  reset(): void {
    this.samples = [];
    this.pendingProbes.clear();
    this.initialized = false;
  }

  isSynced(): boolean {
    return this.initialized;
  }

  getOffsetMs(): number {
    return this.offsetMs;
  }

  getMedianRttMs(): number {
    return this.medianRttMs;
  }

  /** Estimated authoritative server epoch time (ms) right now */
  getServerNow(): number {
    return performance.now() + this.offsetMs;
  }

  /** Convert an authoritative server epoch timestamp (ms) to local performance.now() time (ms) */
  serverTimeToPerfTime(serverEpochMs: number): number {
    return serverEpochMs - this.offsetMs;
  }
}
