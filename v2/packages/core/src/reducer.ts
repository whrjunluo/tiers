import type { OrchestrationEvent, SliceStatus } from "@tiers/contracts";
import type { ControlPlaneState } from "./state.js";

function deriveActiveStatus(
  state: ControlPlaneState,
  sliceId: string,
  fallback: SliceStatus,
): SliceStatus {
  const current = state.slices[sliceId];
  if (!current) return fallback;
  if (current.status === "completed" || current.status === "archived") {
    return current.status;
  }
  const hasPendingDecision = (state.decisions[sliceId] ?? []).some(
    (d) => d.status === "pending",
  );
  if (hasPendingDecision) return "framing";
  const reviews = state.reviews[sliceId] ?? [];
  const findings = state.findings[sliceId] ?? [];
  const hasRunningReview = reviews.some((r) => r.outcome === "running");
  const hasOpenHighFinding = findings.some(
    (f) => f.disposition === "open" && (f.severity === "blocker" || f.severity === "high"),
  );
  if (hasRunningReview || hasOpenHighFinding) return "reviewing";
  return fallback;
}

export function applyEvent(
  state: ControlPlaneState,
  event: OrchestrationEvent,
): ControlPlaneState {
  const next: ControlPlaneState = {
    ...state,
    lastSequence: Math.max(state.lastSequence, event.sequence),
  };

  switch (event.type) {
    case "project.registered": {
      const { project } = event.payload;
      next.projects = {
        ...state.projects,
        [project.id]: project,
      };
      return next;
    }

    case "slice.upserted": {
      const { slice } = event.payload;
      next.slices = {
        ...state.slices,
        [slice.id]: slice,
      };
      next.checkpoints = state.checkpoints[slice.id]
        ? state.checkpoints
        : { ...state.checkpoints, [slice.id]: [] };
      next.verifications = state.verifications[slice.id]
        ? state.verifications
        : { ...state.verifications, [slice.id]: [] };
      next.decisions = state.decisions[slice.id]
        ? state.decisions
        : { ...state.decisions, [slice.id]: [] };
      next.reviews = state.reviews[slice.id]
        ? state.reviews
        : { ...state.reviews, [slice.id]: [] };
      next.findings = state.findings[slice.id]
        ? state.findings
        : { ...state.findings, [slice.id]: [] };
      return next;
    }

    case "checkpoint.created": {
      const { checkpoint } = event.payload;
      const existing = state.checkpoints[event.sliceId] ?? [];
      next.checkpoints = {
        ...state.checkpoints,
        [event.sliceId]: [...existing, checkpoint],
      };
      const slice = state.slices[event.sliceId];
      if (slice) {
        next.slices = {
          ...state.slices,
          [event.sliceId]: {
            ...slice,
            latestCheckpointId: checkpoint.id,
            status: deriveActiveStatus(next, event.sliceId, "executing"),
            updatedAt: event.timestamp,
          },
        };
      }
      return next;
    }

    case "verification.recorded": {
      const { verification } = event.payload;
      const existing = state.verifications[event.sliceId] ?? [];
      next.verifications = {
        ...state.verifications,
        [event.sliceId]: [...existing, verification],
      };
      const slice = state.slices[event.sliceId];
      if (slice) {
        next.slices = {
          ...state.slices,
          [event.sliceId]: {
            ...slice,
            status: deriveActiveStatus(next, event.sliceId, "verifying"),
            updatedAt: event.timestamp,
          },
        };
      }
      return next;
    }

    case "decision.created": {
      const { decision } = event.payload;
      const existing = state.decisions[event.sliceId] ?? [];
      next.decisions = {
        ...state.decisions,
        [event.sliceId]: [...existing, decision],
      };
      const slice = state.slices[event.sliceId];
      if (slice) {
        next.slices = {
          ...state.slices,
          [event.sliceId]: {
            ...slice,
            status: "framing",
            updatedAt: event.timestamp,
          },
        };
      }
      return next;
    }

    case "decision.resolved": {
      const { decisionId, selectedOption, resolutionNote, resolvedAt } =
        event.payload;
      const existing = state.decisions[event.sliceId] ?? [];
      next.decisions = {
        ...state.decisions,
        [event.sliceId]: existing.map((d) =>
          d.id === decisionId
            ? {
                ...d,
                status: "resolved",
                selectedOption,
                resolutionNote,
                resolvedAt,
              }
            : d,
        ),
      };
      const slice = state.slices[event.sliceId];
      if (slice) {
        next.slices = {
          ...state.slices,
          [event.sliceId]: {
            ...slice,
            status: deriveActiveStatus(next, event.sliceId, "executing"),
            updatedAt: event.timestamp,
          },
        };
      }
      return next;
    }

    case "review.started": {
      const { session } = event.payload;
      const existing = state.reviews[event.sliceId] ?? [];
      next.reviews = {
        ...state.reviews,
        [event.sliceId]: [...existing, session],
      };
      const slice = state.slices[event.sliceId];
      if (slice) {
        next.slices = {
          ...state.slices,
          [event.sliceId]: {
            ...slice,
            status: deriveActiveStatus(next, event.sliceId, "reviewing"),
            updatedAt: event.timestamp,
          },
        };
      }
      return next;
    }

    case "review.updated": {
      const { reviewSessionId, reviewers } = event.payload;
      const existing = state.reviews[event.sliceId] ?? [];
      next.reviews = {
        ...state.reviews,
        [event.sliceId]: existing.map((r) =>
          r.id === reviewSessionId ? { ...r, reviewers } : r,
        ),
      };
      return next;
    }

    case "review.finished": {
      const { reviewSessionId, outcome, reviewers, findings, finishedAt } =
        event.payload;
      const existingReviews = state.reviews[event.sliceId] ?? [];
      next.reviews = {
        ...state.reviews,
        [event.sliceId]: existingReviews.map((r) =>
          r.id === reviewSessionId
            ? { ...r, outcome, reviewers, finishedAt }
            : r,
        ),
      };
      const existingFindings = state.findings[event.sliceId] ?? [];
      next.findings = {
        ...state.findings,
        [event.sliceId]: [...existingFindings, ...findings],
      };
      const slice = state.slices[event.sliceId];
      if (slice) {
        next.slices = {
          ...state.slices,
          [event.sliceId]: {
            ...slice,
            status: deriveActiveStatus(next, event.sliceId, "reviewing"),
            updatedAt: event.timestamp,
          },
        };
      }
      return next;
    }

    case "finding.adjudicated": {
      const { findingId, disposition, dispositionNote, updatedAt } =
        event.payload;
      const existing = state.findings[event.sliceId] ?? [];
      next.findings = {
        ...state.findings,
        [event.sliceId]: existing.map((f) =>
          f.id === findingId
            ? { ...f, disposition, dispositionNote, updatedAt }
            : f,
        ),
      };
      const slice = state.slices[event.sliceId];
      if (slice) {
        next.slices = {
          ...state.slices,
          [event.sliceId]: {
            ...slice,
            status: deriveActiveStatus(next, event.sliceId, "reviewing"),
            updatedAt: event.timestamp,
          },
        };
      }
      return next;
    }

    case "slice.user_verified": {
      const slice = state.slices[event.sliceId];
      if (slice) {
        next.slices = {
          ...state.slices,
          [event.sliceId]: {
            ...slice,
            userVerifiedAt: event.payload.verifiedAt,
            updatedAt: event.timestamp,
          },
        };
      }
      return next;
    }

    case "slice.completed": {
      const slice = state.slices[event.sliceId];
      if (slice) {
        next.slices = {
          ...state.slices,
          [event.sliceId]: {
            ...slice,
            status: "completed",
            completedAt: event.payload.completedAt,
            residualRisks: event.payload.residualRisks,
            updatedAt: event.timestamp,
          },
        };
      }
      return next;
    }

    case "slice.archived": {
      const slice = state.slices[event.sliceId];
      if (slice) {
        next.slices = {
          ...state.slices,
          [event.sliceId]: {
            ...slice,
            status: "archived",
            updatedAt: event.timestamp,
          },
        };
      }
      return next;
    }

    case "learning.recorded": {
      next.learnings = [...state.learnings, event.payload.learning];
      return next;
    }
  }
}

export function replayState(
  initial: ControlPlaneState,
  events: readonly OrchestrationEvent[],
): ControlPlaneState {
  let state = initial;
  for (const event of events) {
    state = applyEvent(state, event);
  }
  return state;
}
