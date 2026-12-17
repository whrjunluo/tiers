import { z } from "zod";
import {
  CheckpointKindSchema,
  CheckpointRecordSchema,
  DecisionRecordSchema,
  FindingDispositionSchema,
  LearningRecordSchema,
  ObservedBySchema,
  ProjectRecordSchema,
  ReviewFindingSchema,
  ReviewOutcomeSchema,
  ReviewReviewerSchema,
  ReviewSessionSchema,
  RiskProfileSchema,
  SliceRecordSchema,
  VerificationKindSchema,
  VerificationRecordSchema,
} from "./domain.js";

const EventEnvelope = {
  sequence: z.number().int().positive(),
  eventId: z.string().min(1),
  commandId: z.string().min(1),
  timestamp: z.string().min(1),
  sliceId: z.string().min(1).optional(),
};

export const ProjectRegisteredEventSchema = z.object({
  ...EventEnvelope,
  type: z.literal("project.registered"),
  payload: z.object({
    project: ProjectRecordSchema,
  }),
});

export const SliceUpsertedEventSchema = z.object({
  ...EventEnvelope,
  type: z.literal("slice.upserted"),
  sliceId: z.string().min(1),
  payload: z.object({
    slice: SliceRecordSchema,
    isNew: z.boolean(),
  }),
});

export const CheckpointCreatedEventSchema = z.object({
  ...EventEnvelope,
  type: z.literal("checkpoint.created"),
  sliceId: z.string().min(1),
  payload: z.object({
    checkpoint: CheckpointRecordSchema,
  }),
});

export const VerificationRecordedEventSchema = z.object({
  ...EventEnvelope,
  type: z.literal("verification.recorded"),
  sliceId: z.string().min(1),
  payload: z.object({
    verification: VerificationRecordSchema,
  }),
});

export const DecisionCreatedEventSchema = z.object({
  ...EventEnvelope,
  type: z.literal("decision.created"),
  sliceId: z.string().min(1),
  payload: z.object({
    decision: DecisionRecordSchema,
  }),
});

export const DecisionResolvedEventSchema = z.object({
  ...EventEnvelope,
  type: z.literal("decision.resolved"),
  sliceId: z.string().min(1),
  payload: z.object({
    decisionId: z.string().min(1),
    selectedOption: z.string().min(1),
    resolutionNote: z.string().nullable(),
    resolvedAt: z.string().min(1),
  }),
});

export const ReviewStartedEventSchema = z.object({
  ...EventEnvelope,
  type: z.literal("review.started"),
  sliceId: z.string().min(1),
  payload: z.object({
    session: ReviewSessionSchema,
  }),
});

export const ReviewUpdatedEventSchema = z.object({
  ...EventEnvelope,
  type: z.literal("review.updated"),
  sliceId: z.string().min(1),
  payload: z.object({
    reviewSessionId: z.string().min(1),
    reviewers: z.array(ReviewReviewerSchema),
  }),
});

export const ReviewFinishedEventSchema = z.object({
  ...EventEnvelope,
  type: z.literal("review.finished"),
  sliceId: z.string().min(1),
  payload: z.object({
    reviewSessionId: z.string().min(1),
    outcome: ReviewOutcomeSchema,
    reviewers: z.array(ReviewReviewerSchema),
    findings: z.array(ReviewFindingSchema),
    finishedAt: z.string().min(1),
  }),
});

export const FindingAdjudicatedEventSchema = z.object({
  ...EventEnvelope,
  type: z.literal("finding.adjudicated"),
  sliceId: z.string().min(1),
  payload: z.object({
    findingId: z.string().min(1),
    disposition: FindingDispositionSchema,
    dispositionNote: z.string().optional(),
    updatedAt: z.string().min(1),
  }),
});

export const SliceUserVerifiedEventSchema = z.object({
  ...EventEnvelope,
  type: z.literal("slice.user_verified"),
  sliceId: z.string().min(1),
  payload: z.object({
    verifiedAt: z.string().min(1),
    note: z.string().optional(),
  }),
});

export const SliceCompletedEventSchema = z.object({
  ...EventEnvelope,
  type: z.literal("slice.completed"),
  sliceId: z.string().min(1),
  payload: z.object({
    completedAt: z.string().min(1),
    residualRisks: z.string().nullable(),
  }),
});

export const SliceArchivedEventSchema = z.object({
  ...EventEnvelope,
  type: z.literal("slice.archived"),
  sliceId: z.string().min(1),
  payload: z.object({
    archivedAt: z.string().min(1),
  }),
});

export const LearningRecordedEventSchema = z.object({
  ...EventEnvelope,
  type: z.literal("learning.recorded"),
  payload: z.object({
    learning: LearningRecordSchema,
  }),
});

export const OrchestrationEventSchema = z.discriminatedUnion("type", [
  ProjectRegisteredEventSchema,
  SliceUpsertedEventSchema,
  CheckpointCreatedEventSchema,
  VerificationRecordedEventSchema,
  DecisionCreatedEventSchema,
  DecisionResolvedEventSchema,
  ReviewStartedEventSchema,
  ReviewUpdatedEventSchema,
  ReviewFinishedEventSchema,
  FindingAdjudicatedEventSchema,
  SliceUserVerifiedEventSchema,
  SliceCompletedEventSchema,
  SliceArchivedEventSchema,
  LearningRecordedEventSchema,
]);
export type OrchestrationEvent = z.infer<typeof OrchestrationEventSchema>;

export const OrchestrationCommandSchema = z.discriminatedUnion("type", [
  z.object({
    commandId: z.string().min(1),
    type: z.literal("project.register"),
    projectId: z.string().min(1).optional(),
    name: z.string().min(1),
    repoRoot: z.string().min(1),
  }),
  z.object({
    commandId: z.string().min(1),
    type: z.literal("slice.upsert"),
    sliceId: z.string().min(1).optional(),
    projectId: z.string().min(1),
    repoRoot: z.string().min(1),
    branch: z.string().min(1),
    title: z.string().min(1),
    goal: z.string().min(1),
    riskProfile: RiskProfileSchema,
    scopePaths: z.array(z.string()).default([]),
    nonGoals: z.array(z.string()).default([]),
    requireBusinessCheck: z.boolean().default(false),
    requireFidelityCheck: z.boolean().default(false),
    requireCrossReview: z.boolean().optional(),
    blockingQuestion: z
      .object({
        question: z.string().min(1),
        options: z.array(z.string().min(1)).default([]),
      })
      .optional(),
  }),
  z.object({
    commandId: z.string().min(1),
    type: z.literal("checkpoint.create"),
    sliceId: z.string().min(1),
    checkpointId: z.string().min(1).optional(),
    sequence: z.number().int().positive(),
    kind: CheckpointKindSchema,
    label: z.string().min(1),
    gitRef: z.string().min(1),
    commitSha: z.string().min(1),
    treeSha: z.string().min(1),
    parentCommitSha: z.string().nullable(),
    changedFiles: z.number().int().nonnegative(),
    insertions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
  }),
  z.object({
    commandId: z.string().min(1),
    type: z.literal("verification.record"),
    sliceId: z.string().min(1),
    checkpointId: z.string().min(1),
    treeSha: z.string().min(1),
    kind: VerificationKindSchema,
    command: z.string().min(1),
    exitCode: z.number().int().nullable(),
    passed: z.boolean(),
    observedBy: ObservedBySchema,
    durationMs: z.number().nonnegative(),
    summary: z.string(),
    logTail: z.string(),
  }),
  z.object({
    commandId: z.string().min(1),
    type: z.literal("decision.create"),
    sliceId: z.string().min(1),
    question: z.string().min(1),
    options: z.array(z.string().min(1)).default([]),
  }),
  z.object({
    commandId: z.string().min(1),
    type: z.literal("decision.resolve"),
    sliceId: z.string().min(1),
    decisionId: z.string().min(1),
    selectedOption: z.string().min(1),
    resolutionNote: z.string().nullable().default(null),
  }),
  z.object({
    commandId: z.string().min(1),
    type: z.literal("review.start"),
    reviewSessionId: z.string().min(1).optional(),
    sliceId: z.string().min(1),
    checkpointId: z.string().min(1),
    treeSha: z.string().min(1),
    orchestratorFamily: z.string().min(1),
    policy: z.enum(["standard", "quick"]),
    reviewers: z.array(ReviewReviewerSchema),
  }),
  z.object({
    commandId: z.string().min(1),
    type: z.literal("review.update"),
    sliceId: z.string().min(1),
    reviewSessionId: z.string().min(1),
    reviewers: z.array(ReviewReviewerSchema),
  }),
  z.object({
    commandId: z.string().min(1),
    type: z.literal("review.finish"),
    sliceId: z.string().min(1),
    reviewSessionId: z.string().min(1),
    outcome: ReviewOutcomeSchema,
    reviewers: z.array(ReviewReviewerSchema),
    findings: z.array(
      ReviewFindingSchema.omit({
        id: true,
        reviewSessionId: true,
        sliceId: true,
        disposition: true,
        updatedAt: true,
      }).extend({
        id: z.string().min(1).optional(),
        disposition: FindingDispositionSchema.default("open"),
      }),
    ),
  }),
  z.object({
    commandId: z.string().min(1),
    type: z.literal("finding.adjudicate"),
    sliceId: z.string().min(1),
    findingId: z.string().min(1),
    disposition: FindingDispositionSchema.exclude(["open"]),
    dispositionNote: z.string().optional(),
  }),
  z.object({
    commandId: z.string().min(1),
    type: z.literal("slice.user_verify"),
    sliceId: z.string().min(1),
    note: z.string().optional(),
  }),
  z.object({
    commandId: z.string().min(1),
    type: z.literal("slice.complete"),
    sliceId: z.string().min(1),
    currentTreeSha: z.string().min(1).optional(),
    residualRisks: z.string().nullable().default(null),
    allowUnverified: z.boolean().default(false),
  }),
  z.object({
    commandId: z.string().min(1),
    type: z.literal("slice.archive"),
    sliceId: z.string().min(1),
  }),
  z.object({
    commandId: z.string().min(1),
    type: z.literal("learning.record"),
    projectId: z.string().nullable().default(null),
    category: z.string().min(1),
    note: z.string().min(1),
    sourceSliceId: z.string().nullable().default(null),
  }),
]);
export type OrchestrationCommand = z.infer<typeof OrchestrationCommandSchema>;
