export type CircuitState = 'closed' | 'open' | 'half-open';

export interface ProviderHealth {
  providerId: string;
  successCount: number;
  failureCount: number;
  consecutiveFailures: number;
  totalLatencyMs: number;
  avgLatencyMs: number;
  circuitState: CircuitState;
  openUntil?: number;
  lastFailureAt?: number;
  lastSuccessAt?: number;
}

export interface SourceHealthTrackerOptions {
  failureThreshold?: number;
  cooldownMs?: number;
  now?: () => number;
}

const DEFAULT_FAILURE_THRESHOLD = 3;
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;

interface InternalHealth {
  providerId: string;
  successCount: number;
  failureCount: number;
  consecutiveFailures: number;
  totalLatencyMs: number;
  circuitState: CircuitState;
  openUntil?: number;
  lastFailureAt?: number;
  lastSuccessAt?: number;
}

/**
 * Tracks per-source success/failure/latency and implements a circuit breaker:
 * - consecutive failures >= threshold opens the circuit for cooldownMs
 * - once cooldown expires the circuit becomes half-open (allowing a probe)
 * - a success closes the circuit, a failure re-opens it
 */
export class SourceHealthTracker {
  private readonly states = new Map<string, InternalHealth>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;

  constructor(options: SourceHealthTrackerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
    this.cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.now = options.now ?? (() => Date.now());
  }

  private ensure(providerId: string): InternalHealth {
    let state = this.states.get(providerId);
    if (!state) {
      state = {
        providerId,
        successCount: 0,
        failureCount: 0,
        consecutiveFailures: 0,
        totalLatencyMs: 0,
        circuitState: 'closed',
      };
      this.states.set(providerId, state);
    }
    return state;
  }

  /** Refresh time-based transition from open -> half-open. */
  private refresh(state: InternalHealth): InternalHealth {
    if (state.circuitState === 'open' && state.openUntil !== undefined && this.now() >= state.openUntil) {
      state.circuitState = 'half-open';
    }
    return state;
  }

  recordSuccess(providerId: string, latencyMs = 0): void {
    const state = this.refresh(this.ensure(providerId));
    state.successCount += 1;
    state.consecutiveFailures = 0;
    state.totalLatencyMs += Math.max(0, latencyMs);
    state.lastSuccessAt = this.now();
    state.circuitState = 'closed';
    state.openUntil = undefined;
  }

  recordFailure(providerId: string, latencyMs = 0): void {
    const state = this.refresh(this.ensure(providerId));
    state.failureCount += 1;
    state.consecutiveFailures += 1;
    state.totalLatencyMs += Math.max(0, latencyMs);
    state.lastFailureAt = this.now();
    if (state.circuitState === 'half-open' || state.consecutiveFailures >= this.failureThreshold) {
      state.circuitState = 'open';
      state.openUntil = this.now() + this.cooldownMs;
    }
  }

  /** Whether requests are currently allowed for this provider. */
  isAvailable(providerId: string): boolean {
    const state = this.refresh(this.ensure(providerId));
    return state.circuitState !== 'open';
  }

  getCircuitState(providerId: string): CircuitState {
    return this.refresh(this.ensure(providerId)).circuitState;
  }

  getHealth(providerId: string): ProviderHealth {
    const state = this.refresh(this.ensure(providerId));
    const total = state.successCount + state.failureCount;
    return {
      providerId,
      successCount: state.successCount,
      failureCount: state.failureCount,
      consecutiveFailures: state.consecutiveFailures,
      totalLatencyMs: state.totalLatencyMs,
      avgLatencyMs: total > 0 ? state.totalLatencyMs / total : 0,
      circuitState: state.circuitState,
      openUntil: state.openUntil,
      lastFailureAt: state.lastFailureAt,
      lastSuccessAt: state.lastSuccessAt,
    };
  }

  getAllHealth(providerIds: string[]): ProviderHealth[] {
    return providerIds.map((id) => this.getHealth(id));
  }

  /** Success rate in [0, 1]; neutral 1 for untried providers. */
  getSuccessRate(providerId: string): number {
    const state = this.ensure(providerId);
    const total = state.successCount + state.failureCount;
    if (total === 0) return 1;
    return state.successCount / total;
  }

  /**
   * Order providers from healthiest to least healthy.
   * Unavailable providers sink to the end.
   */
  rankProviders(providerIds: string[]): string[] {
    return [...providerIds].sort((a, b) => {
      const ha = this.refresh(this.ensure(a));
      const hb = this.refresh(this.ensure(b));
      const availA = ha.circuitState !== 'open' ? 1 : 0;
      const availB = hb.circuitState !== 'open' ? 1 : 0;
      if (availA !== availB) return availB - availA;
      const rateA = this.getSuccessRate(a);
      const rateB = this.getSuccessRate(b);
      if (rateB !== rateA) return rateB - rateA;
      return this.getHealth(a).avgLatencyMs - this.getHealth(b).avgLatencyMs;
    });
  }

  reset(providerId?: string): void {
    if (providerId) this.states.delete(providerId);
    else this.states.clear();
  }
}
