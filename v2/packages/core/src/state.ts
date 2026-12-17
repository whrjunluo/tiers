import type {
  CheckpointRecord,
  DecisionRecord,
  LearningRecord,
  ProjectRecord,
  ReviewFinding,
  ReviewSession,
  SliceRecord,
  SliceStatusView,
  VerificationRecord,
  VerificationView,
} from "@tiers/contracts";

export interface ControlPlaneState {
  lastSequence: number;
  projects: Record<string, ProjectRecord>;
  slices: Record<string, SliceRecord>;
  checkpoints: Record<string, CheckpointRecord[]>;
  verifications: Record<string, VerificationRecord[]>;
  decisions: Record<string, DecisionRecord[]>;
  reviews: Record<string, ReviewSession[]>;
  findings: Record<string, ReviewFinding[]>;
  learnings: LearningRecord[];
}

export function createEmptyState(): ControlPlaneState {
  return {
    lastSequence: 0,
    projects: {},
    slices: {},
    checkpoints: {},
    verifications: {},
    decisions: {},
    reviews: {},
    findings: {},
    learnings: [],
  };
}

export interface SliceGateOptions {
  currentTreeSha?: string | null;
  allowUnverified?: boolean;
}

export function getSliceStatusView(
  state: ControlPlaneState,
  sliceId: string,
  options: SliceGateOptions = {},
): SliceStatusView | null {
  const slice = state.slices[sliceId];
  if (!slice) {
    return null;
  }

  const checkpoints = state.checkpoints[sliceId] ?? [];
  const latestCheckpoint =
    (slice.latestCheckpointId
      ? checkpoints.find((cp) => cp.id === slice.latestCheckpointId)
      : undefined) ??
    checkpoints[checkpoints.length - 1] ??
    null;

  const effectiveTreeSha =
    options.currentTreeSha !== undefined
      ? options.currentTreeSha
      : latestCheckpoint?.treeSha ?? null;

  const rawVerifications = state.verifications[sliceId] ?? [];
  const verifications: VerificationView[] = rawVerifications.map((v) => ({
    ...v,
    isStale: effectiveTreeSha !== null ? v.treeSha !== effectiveTreeSha : false,
  }));

  const decisions = state.decisions[sliceId] ?? [];
  const pendingDecisions = decisions.filter((d) => d.status === "pending");

  const findings = state.findings[sliceId] ?? [];
  const openBlockingFindings = findings.filter(
    (f) => f.disposition === "open" && (f.severity === "blocker" || f.severity === "high"),
  );

  const reviews = state.reviews[sliceId] ?? [];
  const missingGates: string[] = [];
  const advisories: string[] = [];

  if (pendingDecisions.length > 0) {
    missingGates.push(
      `pending blocking decisions (${pendingDecisions.length}) must be resolved`,
    );
  }

  if (openBlockingFindings.length > 0) {
    missingGates.push(
      `open blocker/high review findings (${openBlockingFindings.length}) must be adjudicated`,
    );
  }

  const runningReviews = reviews.filter((r) => r.outcome === "running");
  if (runningReviews.length > 0) {
    missingGates.push("cross-review is still running");
  }

  if (slice.riskProfile === "quick") {
    const hasFreshQuickPass = verifications.some(
      (v) =>
        !v.isStale &&
        v.passed &&
        (v.observedBy === "server" || v.observedBy === "host_hook"),
    );
    if (!hasFreshQuickPass) {
      missingGates.push(
        "quick slice requires at least one fresh passing verification observed by server or host_hook",
      );
    }
  } else {
    const hasFreshServerPass = verifications.some(
      (v) => !v.isStale && v.passed && v.observedBy === "server",
    );
    if (!hasFreshServerPass) {
      missingGates.push(
        `${slice.riskProfile} slice requires at least one fresh passing verification observed by server`,
      );
    }
  }

  if (slice.requireBusinessCheck) {
    const hasBusinessPass = verifications.some(
      (v) =>
        !v.isStale &&
        v.passed &&
        v.observedBy === "server" &&
        (v.kind === "business" || v.kind === "request"),
    );
    if (!hasBusinessPass) {
      missingGates.push(
        "business/request verification required and must pass on latest tree",
      );
    }
  }

  if (slice.requireFidelityCheck) {
    const hasFidelityPass = verifications.some(
      (v) => !v.isStale && v.passed && v.kind === "fidelity",
    );
    if (!hasFidelityPass) {
      missingGates.push(
        "UI fidelity verification required and must pass on latest tree",
      );
    }
  }

  if (slice.requireCrossReview) {
    const matchingReviews = reviews.filter((r) =>
      effectiveTreeSha !== null ? r.treeSha === effectiveTreeSha : true,
    );
    const hasPassingReview = matchingReviews.some(
      (r) =>
        r.outcome === "quorum" ||
        (slice.riskProfile === "quick" && r.outcome === "degraded"),
    );
    if (!hasPassingReview) {
      missingGates.push(
        slice.riskProfile === "quick"
          ? "cross-review (quorum or degraded) required on latest tree"
          : "cross-review quorum (2+ distinct families) required on latest tree",
      );
    }
  }

  if (slice.riskProfile === "strict" && !slice.userVerifiedAt) {
    advisories.push(
      "strict slice has not been user-verified yet; verify in UI or pass allowUnverified explicitly",
    );
    if (!options.allowUnverified) {
      missingGates.push("user verification required for strict slice");
    }
  }

  return {
    slice,
    currentTreeSha: effectiveTreeSha,
    latestCheckpoint,
    verifications,
    pendingDecisions,
    openBlockingFindings,
    missingGates,
    advisories,
    canComplete:
      slice.status !== "completed" &&
      slice.status !== "archived" &&
      missingGates.length === 0,
  };
}
