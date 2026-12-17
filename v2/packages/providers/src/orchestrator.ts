import type { ReviewOutcome, ReviewReviewer } from "@tiers/contracts";
import type { ProviderRegistry } from "./adapters.js";
import {
  deduplicateFindings,
  extractFindingsFromOutput,
  type ExtractedFinding,
} from "./findings.js";
import {
  defaultHealthRecord,
  effectiveTimeoutMs,
  recordProviderOutcome,
  type HealthStore,
} from "./health.js";
import { runAdapterProcess } from "./process.js";
import type { CanonicalProviderEvent } from "./types.js";

export interface CrossReviewOptions {
  registry: ProviderRegistry;
  healthStore: HealthStore;
  cwd: string;
  prompt: string;
  agents?: string[];
  profile?: "standard" | "quick";
  orchestratorFamily?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (reviewers: ReviewReviewer[]) => void;
  onProviderEvent?: (event: CanonicalProviderEvent) => void;
}

export interface CrossReviewResult {
  outcome: Exclude<ReviewOutcome, "running">;
  reviewers: ReviewReviewer[];
  findings: ExtractedFinding[];
}

export async function runCrossReview(
  options: CrossReviewOptions,
): Promise<CrossReviewResult> {
  const profile = options.profile ?? "standard";
  const requested = options.agents?.map((a) => a.trim()).filter(Boolean) ?? [];

  let selectedAgents: string[];
  if (
    requested.length === 0 ||
    (requested.length === 1 && requested[0] === "auto")
  ) {
    selectedAgents = options.registry.selectAutoReviewers({
      orchestratorFamily: options.orchestratorFamily,
      profile,
      healthStore: options.healthStore,
    });
  } else {
    selectedAgents = Array.from(
      new Set(requested.map((name) => options.registry.resolveName(name))),
    );
  }

  if (selectedAgents.length < 2) {
    throw new Error("cross-review requires at least two distinct agents");
  }

  const adapters = selectedAgents.map((agent) => {
    const adapter = options.registry.getAdapter(agent);
    if (!adapter) {
      throw new Error(`Unknown provider agent: ${agent}`);
    }
    return adapter;
  });

  const distinctFamilies = new Set(adapters.map((a) => a.family));
  if (distinctFamilies.size < 2) {
    throw new Error(
      "cross-review requires agents from at least two distinct families",
    );
  }

  const reviewerState = new Map<string, ReviewReviewer>();
  for (const adapter of adapters) {
    reviewerState.set(adapter.id, {
      agent: adapter.id,
      family: adapter.family,
      status: "queued",
      durationMs: 0,
    });
  }

  const internalController = new AbortController();
  let userAborted = Boolean(options.signal?.aborted);
  const onExternalAbort = () => {
    userAborted = true;
    internalController.abort();
  };
  options.signal?.addEventListener("abort", onExternalAbort, { once: true });
  if (userAborted) {
    internalController.abort();
  }

  const emitSnapshot = () => {
    options.onProgress?.(
      adapters.map((a) => reviewerState.get(a.id)!),
    );
  };

  try {
    await Promise.all(
      adapters.map(async (adapter) => {
        const binaryPath = options.registry.findBinary(adapter);
        if (!binaryPath) {
          const detail = `${adapter.binary} not found on PATH`;
          reviewerState.set(adapter.id, {
            agent: adapter.id,
            family: adapter.family,
            status: "failed",
            durationMs: 0,
            errorCategory: "unknown",
            errorDetail: detail,
          });
          emitSnapshot();
          return;
        }

        if (adapter.probeReviewCapability) {
          const capable = await adapter.probeReviewCapability(binaryPath);
          if (!capable) {
            reviewerState.set(adapter.id, {
              agent: adapter.id,
              family: adapter.family,
              status: "failed",
              durationMs: 0,
              errorCategory: "protocol",
              errorDetail: `${adapter.id} lacks safe headless review capability`,
            });
            emitSnapshot();
            return;
          }
        }

        const health =
          options.healthStore.get(adapter.id) ??
          defaultHealthRecord(adapter.id);
        const timeoutMs = effectiveTimeoutMs(health, options.timeoutMs, profile);

        reviewerState.set(adapter.id, {
          agent: adapter.id,
          family: adapter.family,
          status: "running",
          durationMs: 0,
        });
        emitSnapshot();

        const result = await runAdapterProcess({
          adapter,
          binaryPath,
          request: {
            prompt: options.prompt,
            cwd: options.cwd,
            mode: "review",
            timeoutMs,
            signal: internalController.signal,
            onEvent: options.onProviderEvent,
          },
        });

        if (result.success) {
          recordProviderOutcome(options.healthStore, adapter.id, {
            kind: "success",
            timeoutMs,
            durationMs: result.durationMs,
          });
          reviewerState.set(adapter.id, {
            agent: adapter.id,
            family: adapter.family,
            status: "success",
            durationMs: result.durationMs,
            rawOutput: result.message,
          });
          emitSnapshot();
          if (profile === "quick") {
            internalController.abort();
          }
          return;
        }

        if (result.cancelled) {
          reviewerState.set(adapter.id, {
            agent: adapter.id,
            family: adapter.family,
            status: "cancelled",
            durationMs: result.durationMs,
            errorCategory: "cancelled",
            errorDetail: result.errorDetail,
          });
          emitSnapshot();
          return;
        }

        recordProviderOutcome(options.healthStore, adapter.id, {
          kind: result.timedOut ? "timeout" : "failure",
          timeoutMs,
          durationMs: result.durationMs,
          error: result.errorDetail ?? result.stderrTail,
          errorCategory: result.errorCategory,
        });
        reviewerState.set(adapter.id, {
          agent: adapter.id,
          family: adapter.family,
          status: result.timedOut ? "timeout" : "failed",
          durationMs: result.durationMs,
          errorCategory: result.errorCategory,
          errorDetail: result.errorDetail,
        });
        emitSnapshot();
      }),
    );
  } finally {
    options.signal?.removeEventListener("abort", onExternalAbort);
  }

  const finalReviewers = adapters.map((a) => reviewerState.get(a.id)!);
  const successful = finalReviewers.filter((r) => r.status === "success");
  const successfulFamilies = new Set(successful.map((r) => r.family));

  let outcome: Exclude<ReviewOutcome, "running">;
  if (userAborted) {
    outcome = "terminated";
  } else if (successful.length >= 2 && successfulFamilies.size >= 2) {
    outcome = "quorum";
  } else if (profile === "quick" && successful.length >= 1) {
    outcome = "degraded";
  } else {
    outcome = "failed";
  }

  const rawFindings: ExtractedFinding[] = [];
  if (outcome !== "terminated") {
    for (const r of successful) {
      if (r.rawOutput) {
        rawFindings.push(...extractFindingsFromOutput(r.agent, r.rawOutput));
      }
    }
  }

  return {
    outcome,
    reviewers: finalReviewers,
    findings: deduplicateFindings(rawFindings),
  };
}
