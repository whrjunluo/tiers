import type {
  ErrorCategory,
  ProviderHealthRecord,
  ProviderHealthStatus,
  ProviderOutcomeKind,
  ProviderRoutingPriority,
} from "@tiers/contracts";

export const DEFAULT_STANDARD_TIMEOUT_MS = 600_000;
export const DEFAULT_QUICK_TIMEOUT_MS = 90_000;
export const MAX_RECOMMENDED_TIMEOUT_MS = 3_600_000;
export const SLIDING_WINDOW_SIZE = 5;
export const RECOVERY_SUCCESS_STREAK = 3;

export interface HealthStore {
  get(agent: string): ProviderHealthRecord | undefined;
  set(agent: string, record: ProviderHealthRecord): void;
  delete(agent: string): void;
  clear(): void;
  getAll(): Record<string, ProviderHealthRecord>;
}

export class InMemoryHealthStore implements HealthStore {
  private readonly records = new Map<string, ProviderHealthRecord>();

  get(agent: string): ProviderHealthRecord | undefined {
    return this.records.get(agent);
  }

  set(agent: string, record: ProviderHealthRecord): void {
    this.records.set(agent, record);
  }

  delete(agent: string): void {
    this.records.delete(agent);
  }

  clear(): void {
    this.records.clear();
  }

  getAll(): Record<string, ProviderHealthRecord> {
    const out: Record<string, ProviderHealthRecord> = {};
    for (const [k, v] of this.records.entries()) {
      out[k] = v;
    }
    return out;
  }
}

export function resetProviderHealth(store: HealthStore, agent?: string): void {
  if (agent) {
    store.delete(agent);
    return;
  }
  store.clear();
}

export function defaultHealthRecord(agent: string): ProviderHealthRecord {
  return {
    agent,
    status: "unknown",
    routingPriority: "normal",
    recommendedTimeoutMs: DEFAULT_STANDARD_TIMEOUT_MS,
    recentOutcomes: [],
    timeoutCount: 0,
    consecutiveFailures: 0,
    consecutiveSuccesses: 0,
    lastDurationMs: null,
    lastError: null,
    lastErrorCategory: null,
    updatedAt: null,
  };
}

export interface ProviderOutcomeUpdate {
  kind: ProviderOutcomeKind;
  timeoutMs: number;
  durationMs: number;
  error?: string;
  errorCategory?: ErrorCategory;
  now?: string;
}

export function recordProviderOutcome(
  store: HealthStore,
  agent: string,
  outcome: ProviderOutcomeUpdate,
): ProviderHealthRecord {
  const prev = store.get(agent) ?? defaultHealthRecord(agent);
  const recentOutcomes = [...prev.recentOutcomes, outcome.kind].slice(
    -SLIDING_WINDOW_SIZE,
  );
  const updatedAt = outcome.now ?? new Date().toISOString();
  const lastDurationMs = Math.round(outcome.durationMs);

  let status: ProviderHealthStatus = prev.status;
  let routingPriority: ProviderRoutingPriority = prev.routingPriority;
  let recommendedTimeoutMs = prev.recommendedTimeoutMs;
  let timeoutCount = prev.timeoutCount;
  let consecutiveFailures = prev.consecutiveFailures;
  let consecutiveSuccesses = prev.consecutiveSuccesses;
  let lastError = prev.lastError;
  let lastErrorCategory = prev.lastErrorCategory;

  if (outcome.kind === "timeout") {
    timeoutCount += 1;
    consecutiveFailures += 1;
    consecutiveSuccesses = 0;
    recommendedTimeoutMs = Math.min(
      MAX_RECOMMENDED_TIMEOUT_MS,
      Math.max(prev.recommendedTimeoutMs, outcome.timeoutMs * 2),
    );
    status = consecutiveFailures >= 2 ? "degraded" : "slow";
    routingPriority = "deprioritized";
    lastError = (outcome.error ?? `timed out after ${outcome.timeoutMs}ms`).slice(
      0,
      1000,
    );
    lastErrorCategory = outcome.errorCategory ?? "timeout";
  } else if (outcome.kind === "failure") {
    consecutiveFailures += 1;
    consecutiveSuccesses = 0;
    status = consecutiveFailures >= 2 ? "degraded" : prev.status;
    routingPriority = "deprioritized";
    lastError = (outcome.error ?? "provider failure").slice(0, 1000);
    lastErrorCategory = outcome.errorCategory ?? "unknown";
  } else {
    consecutiveFailures = 0;
    consecutiveSuccesses += 1;
    lastError = null;
    lastErrorCategory = null;

    if (prev.status === "unknown" || prev.status === "healthy") {
      status = "healthy";
      routingPriority = "normal";
    } else if (consecutiveSuccesses >= RECOVERY_SUCCESS_STREAK) {
      status = "healthy";
      routingPriority = "normal";
      recommendedTimeoutMs = Math.min(
        prev.recommendedTimeoutMs,
        DEFAULT_STANDARD_TIMEOUT_MS,
      );
    } else {
      // Clear failure streak while waiting for 3 consecutive successes to fully heal
      status = prev.status;
      routingPriority = "deprioritized";
    }
  }

  const next: ProviderHealthRecord = {
    agent,
    status,
    routingPriority,
    recommendedTimeoutMs,
    recentOutcomes,
    timeoutCount,
    consecutiveFailures,
    consecutiveSuccesses,
    lastDurationMs,
    lastError,
    lastErrorCategory,
    updatedAt,
  };
  store.set(agent, next);
  return next;
}

export function effectiveTimeoutMs(
  health: ProviderHealthRecord,
  explicitTimeoutMs: number | undefined,
  profile: "standard" | "quick" = "standard",
): number {
  if (explicitTimeoutMs !== undefined) {
    return explicitTimeoutMs;
  }
  if (profile === "quick") {
    return DEFAULT_QUICK_TIMEOUT_MS;
  }
  return Math.min(health.recommendedTimeoutMs, DEFAULT_STANDARD_TIMEOUT_MS);
}
