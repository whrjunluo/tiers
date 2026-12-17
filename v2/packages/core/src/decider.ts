import type {
  OrchestrationCommand,
  OrchestrationEvent,
  SliceRecord,
} from "@tiers/contracts";
import { getSliceStatusView, type ControlPlaneState } from "./state.js";

export class DomainRuleError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DomainRuleError";
    this.code = code;
  }
}

export interface DeciderContext {
  now: string;
  nextId: () => string;
}

function assertMutableSlice(
  state: ControlPlaneState,
  sliceId: string,
): SliceRecord {
  const slice = state.slices[sliceId];
  if (!slice) {
    throw new DomainRuleError("SLICE_NOT_FOUND", `Slice not found: ${sliceId}`);
  }
  if (slice.status === "completed" || slice.status === "archived") {
    throw new DomainRuleError(
      "SLICE_IMMUTABLE",
      `Slice ${sliceId} is ${slice.status} and cannot be modified`,
    );
  }
  return slice;
}

export function decide(
  state: ControlPlaneState,
  command: OrchestrationCommand,
  ctx: DeciderContext,
): OrchestrationEvent[] {
  let seq = state.lastSequence;
  const nextSequence = () => ++seq;

  switch (command.type) {
    case "project.register": {
      const existing = Object.values(state.projects).find(
        (p) => p.repoRoot === command.repoRoot,
      );
      const id = command.projectId ?? existing?.id ?? ctx.nextId();
      return [
        {
          sequence: nextSequence(),
          eventId: ctx.nextId(),
          commandId: command.commandId,
          timestamp: ctx.now,
          type: "project.registered",
          payload: {
            project: {
              id,
              name: command.name,
              repoRoot: command.repoRoot,
              createdAt: existing?.createdAt ?? ctx.now,
              updatedAt: ctx.now,
            },
          },
        },
      ];
    }

    case "slice.upsert": {
      const project = state.projects[command.projectId];
      if (!project) {
        throw new DomainRuleError(
          "PROJECT_NOT_FOUND",
          `Project not found: ${command.projectId}`,
        );
      }
      const existing = command.sliceId
        ? state.slices[command.sliceId]
        : undefined;
      if (
        existing &&
        (existing.status === "completed" || existing.status === "archived")
      ) {
        throw new DomainRuleError(
          "SLICE_IMMUTABLE",
          `Slice ${existing.id} is ${existing.status} and cannot be updated`,
        );
      }
      const sliceId = command.sliceId ?? ctx.nextId();
      const isNew = !existing;
      const hasPendingDecisions = (state.decisions[sliceId] ?? []).some(
        (d) => d.status === "pending",
      );
      const requireCrossReview =
        command.requireCrossReview ??
        existing?.requireCrossReview ??
        command.riskProfile === "strict";

      const nextStatus =
        command.blockingQuestion || hasPendingDecisions
          ? "framing"
          : existing?.status ?? "executing";

      const slice: SliceRecord = {
        id: sliceId,
        projectId: command.projectId,
        repoRoot: command.repoRoot,
        branch: command.branch,
        title: command.title,
        goal: command.goal,
        riskProfile: command.riskProfile,
        status: nextStatus,
        scopePaths: command.scopePaths,
        nonGoals: command.nonGoals,
        requireBusinessCheck: command.requireBusinessCheck,
        requireFidelityCheck: command.requireFidelityCheck,
        requireCrossReview,
        latestCheckpointId: existing?.latestCheckpointId ?? null,
        userVerifiedAt: existing?.userVerifiedAt ?? null,
        residualRisks: existing?.residualRisks ?? null,
        completedAt: existing?.completedAt ?? null,
        createdAt: existing?.createdAt ?? ctx.now,
        updatedAt: ctx.now,
      };

      const events: OrchestrationEvent[] = [
        {
          sequence: nextSequence(),
          eventId: ctx.nextId(),
          commandId: command.commandId,
          timestamp: ctx.now,
          sliceId,
          type: "slice.upserted",
          payload: { slice, isNew },
        },
      ];

      if (command.blockingQuestion) {
        events.push({
          sequence: nextSequence(),
          eventId: ctx.nextId(),
          commandId: command.commandId,
          timestamp: ctx.now,
          sliceId,
          type: "decision.created",
          payload: {
            decision: {
              id: ctx.nextId(),
              sliceId,
              question: command.blockingQuestion.question,
              options: command.blockingQuestion.options,
              status: "pending",
              selectedOption: null,
              resolutionNote: null,
              createdAt: ctx.now,
              resolvedAt: null,
            },
          },
        });
      }

      return events;
    }

    case "checkpoint.create": {
      assertMutableSlice(state, command.sliceId);
      const existing = state.checkpoints[command.sliceId] ?? [];
      const maxSeq = existing.reduce((max, cp) => Math.max(max, cp.sequence), 0);
      if (command.sequence <= maxSeq) {
        throw new DomainRuleError(
          "CHECKPOINT_SEQUENCE_CONFLICT",
          `Checkpoint sequence ${command.sequence} must exceed ${maxSeq}`,
        );
      }
      return [
        {
          sequence: nextSequence(),
          eventId: ctx.nextId(),
          commandId: command.commandId,
          timestamp: ctx.now,
          sliceId: command.sliceId,
          type: "checkpoint.created",
          payload: {
            checkpoint: {
              id: command.checkpointId ?? ctx.nextId(),
              sliceId: command.sliceId,
              sequence: command.sequence,
              kind: command.kind,
              label: command.label,
              gitRef: command.gitRef,
              commitSha: command.commitSha,
              treeSha: command.treeSha,
              parentCommitSha: command.parentCommitSha,
              changedFiles: command.changedFiles,
              insertions: command.insertions,
              deletions: command.deletions,
              createdAt: ctx.now,
            },
          },
        },
      ];
    }

    case "verification.record": {
      assertMutableSlice(state, command.sliceId);
      const checkpoints = state.checkpoints[command.sliceId] ?? [];
      const cp = checkpoints.find((c) => c.id === command.checkpointId);
      if (!cp) {
        throw new DomainRuleError(
          "CHECKPOINT_NOT_FOUND",
          `Checkpoint ${command.checkpointId} does not belong to slice ${command.sliceId}`,
        );
      }
      if (cp.treeSha !== command.treeSha) {
        throw new DomainRuleError(
          "CHECKPOINT_TREE_MISMATCH",
          `Verification treeSha ${command.treeSha} does not match checkpoint ${cp.id}`,
        );
      }
      return [
        {
          sequence: nextSequence(),
          eventId: ctx.nextId(),
          commandId: command.commandId,
          timestamp: ctx.now,
          sliceId: command.sliceId,
          type: "verification.recorded",
          payload: {
            verification: {
              id: ctx.nextId(),
              sliceId: command.sliceId,
              checkpointId: command.checkpointId,
              treeSha: command.treeSha,
              kind: command.kind,
              command: command.command,
              exitCode: command.exitCode,
              passed: command.passed,
              observedBy: command.observedBy,
              durationMs: command.durationMs,
              summary: command.summary,
              logTail: command.logTail,
              createdAt: ctx.now,
            },
          },
        },
      ];
    }

    case "decision.create": {
      assertMutableSlice(state, command.sliceId);
      return [
        {
          sequence: nextSequence(),
          eventId: ctx.nextId(),
          commandId: command.commandId,
          timestamp: ctx.now,
          sliceId: command.sliceId,
          type: "decision.created",
          payload: {
            decision: {
              id: ctx.nextId(),
              sliceId: command.sliceId,
              question: command.question,
              options: command.options,
              status: "pending",
              selectedOption: null,
              resolutionNote: null,
              createdAt: ctx.now,
              resolvedAt: null,
            },
          },
        },
      ];
    }

    case "decision.resolve": {
      assertMutableSlice(state, command.sliceId);
      const decision = (state.decisions[command.sliceId] ?? []).find(
        (d) => d.id === command.decisionId,
      );
      if (!decision) {
        throw new DomainRuleError(
          "DECISION_NOT_FOUND",
          `Decision not found: ${command.decisionId}`,
        );
      }
      if (decision.status === "resolved") {
        throw new DomainRuleError(
          "DECISION_ALREADY_RESOLVED",
          `Decision ${command.decisionId} is already resolved`,
        );
      }
      return [
        {
          sequence: nextSequence(),
          eventId: ctx.nextId(),
          commandId: command.commandId,
          timestamp: ctx.now,
          sliceId: command.sliceId,
          type: "decision.resolved",
          payload: {
            decisionId: command.decisionId,
            selectedOption: command.selectedOption,
            resolutionNote: command.resolutionNote,
            resolvedAt: ctx.now,
          },
        },
      ];
    }

    case "review.start": {
      assertMutableSlice(state, command.sliceId);
      const cp = (state.checkpoints[command.sliceId] ?? []).find(
        (c) => c.id === command.checkpointId,
      );
      if (!cp) {
        throw new DomainRuleError(
          "CHECKPOINT_NOT_FOUND",
          `Checkpoint ${command.checkpointId} not found on slice ${command.sliceId}`,
        );
      }
      if (cp.treeSha !== command.treeSha) {
        throw new DomainRuleError(
          "CHECKPOINT_TREE_MISMATCH",
          "Review treeSha must match frozen checkpoint treeSha",
        );
      }
      return [
        {
          sequence: nextSequence(),
          eventId: ctx.nextId(),
          commandId: command.commandId,
          timestamp: ctx.now,
          sliceId: command.sliceId,
          type: "review.started",
          payload: {
            session: {
              id: command.reviewSessionId ?? ctx.nextId(),
              sliceId: command.sliceId,
              checkpointId: command.checkpointId,
              treeSha: command.treeSha,
              orchestratorFamily: command.orchestratorFamily,
              policy: command.policy,
              outcome: "running",
              reviewers: command.reviewers,
              createdAt: ctx.now,
              finishedAt: null,
            },
          },
        },
      ];
    }

    case "review.update": {
      assertMutableSlice(state, command.sliceId);
      const session = (state.reviews[command.sliceId] ?? []).find(
        (r) => r.id === command.reviewSessionId,
      );
      if (!session) {
        throw new DomainRuleError(
          "REVIEW_NOT_FOUND",
          `Review session not found: ${command.reviewSessionId}`,
        );
      }
      if (session.outcome !== "running") {
        throw new DomainRuleError(
          "REVIEW_ALREADY_FINISHED",
          `Review session ${session.id} already finished (${session.outcome})`,
        );
      }
      return [
        {
          sequence: nextSequence(),
          eventId: ctx.nextId(),
          commandId: command.commandId,
          timestamp: ctx.now,
          sliceId: command.sliceId,
          type: "review.updated",
          payload: {
            reviewSessionId: command.reviewSessionId,
            reviewers: command.reviewers,
          },
        },
      ];
    }

    case "review.finish": {
      assertMutableSlice(state, command.sliceId);
      const session = (state.reviews[command.sliceId] ?? []).find(
        (r) => r.id === command.reviewSessionId,
      );
      if (!session) {
        throw new DomainRuleError(
          "REVIEW_NOT_FOUND",
          `Review session not found: ${command.reviewSessionId}`,
        );
      }
      if (session.outcome !== "running") {
        throw new DomainRuleError(
          "REVIEW_ALREADY_FINISHED",
          `Review session ${session.id} already finished (${session.outcome})`,
        );
      }
      if (command.outcome === "running") {
        throw new DomainRuleError(
          "INVALID_REVIEW_OUTCOME",
          "Finished review outcome cannot be running",
        );
      }
      if (command.outcome === "quorum") {
        const families = new Set(
          command.reviewers
            .filter((r) => r.status === "success")
            .map((r) => r.family),
        );
        if (families.size < 2) {
          throw new DomainRuleError(
            "QUORUM_NOT_MET",
            "Outcome quorum requires at least 2 distinct successful families",
          );
        }
      }
      return [
        {
          sequence: nextSequence(),
          eventId: ctx.nextId(),
          commandId: command.commandId,
          timestamp: ctx.now,
          sliceId: command.sliceId,
          type: "review.finished",
          payload: {
            reviewSessionId: command.reviewSessionId,
            outcome: command.outcome,
            reviewers: command.reviewers,
            findings: command.findings.map((f) => ({
              ...f,
              id: f.id ?? ctx.nextId(),
              reviewSessionId: command.reviewSessionId,
              sliceId: command.sliceId,
              updatedAt: ctx.now,
            })),
            finishedAt: ctx.now,
          },
        },
      ];
    }

    case "finding.adjudicate": {
      assertMutableSlice(state, command.sliceId);
      const finding = (state.findings[command.sliceId] ?? []).find(
        (f) => f.id === command.findingId,
      );
      if (!finding) {
        throw new DomainRuleError(
          "FINDING_NOT_FOUND",
          `Finding not found: ${command.findingId}`,
        );
      }
      return [
        {
          sequence: nextSequence(),
          eventId: ctx.nextId(),
          commandId: command.commandId,
          timestamp: ctx.now,
          sliceId: command.sliceId,
          type: "finding.adjudicated",
          payload: {
            findingId: command.findingId,
            disposition: command.disposition,
            dispositionNote: command.dispositionNote,
            updatedAt: ctx.now,
          },
        },
      ];
    }

    case "slice.user_verify": {
      assertMutableSlice(state, command.sliceId);
      return [
        {
          sequence: nextSequence(),
          eventId: ctx.nextId(),
          commandId: command.commandId,
          timestamp: ctx.now,
          sliceId: command.sliceId,
          type: "slice.user_verified",
          payload: {
            verifiedAt: ctx.now,
            note: command.note,
          },
        },
      ];
    }

    case "slice.complete": {
      assertMutableSlice(state, command.sliceId);
      const view = getSliceStatusView(state, command.sliceId, {
        currentTreeSha: command.currentTreeSha,
        allowUnverified: command.allowUnverified,
      });
      if (!view) {
        throw new DomainRuleError(
          "SLICE_NOT_FOUND",
          `Slice not found: ${command.sliceId}`,
        );
      }
      if (view.missingGates.length > 0) {
        throw new DomainRuleError(
          "COMPLETION_GATES_FAILED",
          `Completion gates not satisfied: ${view.missingGates.join("; ")}`,
        );
      }
      return [
        {
          sequence: nextSequence(),
          eventId: ctx.nextId(),
          commandId: command.commandId,
          timestamp: ctx.now,
          sliceId: command.sliceId,
          type: "slice.completed",
          payload: {
            completedAt: ctx.now,
            residualRisks: command.residualRisks,
          },
        },
      ];
    }

    case "slice.archive": {
      const slice = state.slices[command.sliceId];
      if (!slice) {
        throw new DomainRuleError(
          "SLICE_NOT_FOUND",
          `Slice not found: ${command.sliceId}`,
        );
      }
      if (slice.status === "archived") {
        throw new DomainRuleError(
          "SLICE_ALREADY_ARCHIVED",
          `Slice ${command.sliceId} is already archived`,
        );
      }
      return [
        {
          sequence: nextSequence(),
          eventId: ctx.nextId(),
          commandId: command.commandId,
          timestamp: ctx.now,
          sliceId: command.sliceId,
          type: "slice.archived",
          payload: {
            archivedAt: ctx.now,
          },
        },
      ];
    }

    case "learning.record": {
      if (command.projectId && !state.projects[command.projectId]) {
        throw new DomainRuleError(
          "PROJECT_NOT_FOUND",
          `Project not found: ${command.projectId}`,
        );
      }
      return [
        {
          sequence: nextSequence(),
          eventId: ctx.nextId(),
          commandId: command.commandId,
          timestamp: ctx.now,
          type: "learning.recorded",
          payload: {
            learning: {
              id: ctx.nextId(),
              projectId: command.projectId,
              category: command.category,
              note: command.note,
              sourceSliceId: command.sourceSliceId,
              createdAt: ctx.now,
            },
          },
        },
      ];
    }
  }
}
