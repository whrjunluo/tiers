import { z } from "zod";
import {
  AgentTurnModeSchema,
  AgentTurnRoleSchema,
  CheckpointKindSchema,
  CheckpointRecordSchema,
  DecisionRecordSchema,
  FindingDispositionSchema,
  LearningRecordSchema,
  ProjectRecordSchema,
  ProviderInfoSchema,
  ReviewFindingSchema,
  ReviewSessionSchema,
  RiskProfileSchema,
  SliceRecordSchema,
  VerificationKindSchema,
  VerificationRecordSchema,
} from "./domain.js";
import { OrchestrationEventSchema } from "./events.js";

export const VerificationViewSchema = VerificationRecordSchema.extend({
  isStale: z.boolean(),
});
export type VerificationView = z.infer<typeof VerificationViewSchema>;

export const SliceStatusViewSchema = z.object({
  slice: SliceRecordSchema,
  currentTreeSha: z.string().nullable(),
  latestCheckpoint: CheckpointRecordSchema.nullable(),
  verifications: z.array(VerificationViewSchema),
  pendingDecisions: z.array(DecisionRecordSchema),
  openBlockingFindings: z.array(ReviewFindingSchema),
  missingGates: z.array(z.string()),
  advisories: z.array(z.string()),
  canComplete: z.boolean(),
});
export type SliceStatusView = z.infer<typeof SliceStatusViewSchema>;

export const SliceDetailSchema = z.object({
  project: ProjectRecordSchema,
  statusView: SliceStatusViewSchema,
  checkpoints: z.array(CheckpointRecordSchema),
  decisions: z.array(DecisionRecordSchema),
  reviews: z.array(ReviewSessionSchema),
  findings: z.array(ReviewFindingSchema),
});
export type SliceDetail = z.infer<typeof SliceDetailSchema>;

export const DiffFileEntrySchema = z.object({
  path: z.string(),
  status: z.string(),
  insertions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});
export type DiffFileEntry = z.infer<typeof DiffFileEntrySchema>;

export const DiffResponseSchema = z.object({
  fromRef: z.string(),
  toRef: z.string(),
  files: z.array(DiffFileEntrySchema),
  patch: z.string(),
});
export type DiffResponse = z.infer<typeof DiffResponseSchema>;

export const RegisterProjectRequestSchema = z.object({
  name: z.string().min(1).optional(),
  repoRoot: z.string().min(1),
});

export const UpsertSliceRequestSchema = z.object({
  repoRoot: z.string().min(1),
  sliceId: z.string().min(1).optional(),
  title: z.string().min(1),
  goal: z.string().min(1),
  riskProfile: RiskProfileSchema,
  scopePaths: z.array(z.string()).optional(),
  nonGoals: z.array(z.string()).optional(),
  requireBusinessCheck: z.boolean().optional(),
  requireFidelityCheck: z.boolean().optional(),
  requireCrossReview: z.boolean().optional(),
  useWorktree: z.boolean().optional(),
  worktreeBranch: z.string().min(1).optional(),
  blockingQuestion: z
    .object({
      question: z.string().min(1),
      options: z.array(z.string().min(1)).optional(),
    })
    .optional(),
});

export const CreateCheckpointRequestSchema = z.object({
  label: z.string().min(1),
  kind: CheckpointKindSchema.optional(),
});

export const RollbackRequestSchema = z.object({
  checkpointId: z.string().min(1),
});

export const RollbackResponseSchema = z.object({
  preRollbackCheckpoint: CheckpointRecordSchema,
  restoredTreeSha: z.string().min(1),
});
export type RollbackResponse = z.infer<typeof RollbackResponseSchema>;

export const VerifyRequestSchema = z.object({
  kind: VerificationKindSchema,
  command: z.string().min(1),
  timeoutMs: z.number().int().positive().max(600_000).optional(),
});

export const ReviewRequestSchema = z.object({
  checkpointId: z.string().min(1).optional(),
  agents: z.array(z.string().min(1)).optional(),
  profile: z.enum(["standard", "quick"]).optional(),
  orchestratorFamily: z.string().min(1).optional(),
  prompt: z.string().min(1),
});

export const AdjudicateFindingRequestSchema = z.object({
  disposition: FindingDispositionSchema.exclude(["open"]),
  dispositionNote: z.string().optional(),
});

export const ResolveDecisionRequestSchema = z.object({
  selectedOption: z.string().min(1),
  resolutionNote: z.string().nullable().optional(),
});

export const UserVerifyRequestSchema = z.object({
  note: z.string().optional(),
});

export const CompleteSliceRequestSchema = z.object({
  residualRisks: z.string().nullable().optional(),
  allowUnverified: z.boolean().optional(),
});

export const RecordLearningRequestSchema = z.object({
  projectId: z.string().nullable().optional(),
  category: z.string().min(1),
  note: z.string().min(1),
  sourceSliceId: z.string().nullable().optional(),
});

export const RunAgentTurnRequestSchema = z.object({
  agents: z.array(z.string().min(1)).min(1),
  role: AgentTurnRoleSchema.default("implement"),
  mode: AgentTurnModeSchema.optional(),
  prompt: z.string().min(1),
  includeContext: z.boolean().default(true),
  resumeSession: z.boolean().default(true),
  autoCheckpoint: z.boolean().default(true),
  findingId: z.string().min(1).optional(),
  timeoutMs: z.number().int().positive().max(1_800_000).optional(),
});
export type RunAgentTurnRequest = z.infer<typeof RunAgentTurnRequestSchema>;

export const CommitSliceRequestSchema = z.object({
  message: z.string().min(1),
  push: z.boolean().default(false),
});
export type CommitSliceRequest = z.infer<typeof CommitSliceRequestSchema>;

export const CommitSliceResponseSchema = z.object({
  commitSha: z.string().min(1),
  branch: z.string().min(1),
  pushed: z.boolean(),
  summary: z.string(),
});
export type CommitSliceResponse = z.infer<typeof CommitSliceResponseSchema>;

export const HealthResponseSchema = z.object({
  ok: z.literal(true),
  version: z.string(),
  lastSequence: z.number().int().nonnegative(),
  learningCount: z.number().int().nonnegative(),
  installedProviders: z.number().int().nonnegative(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const ProvidersListResponseSchema = z.object({
  providers: z.array(ProviderInfoSchema),
});
export type ProvidersListResponse = z.infer<typeof ProvidersListResponseSchema>;

export const ProviderActionResponseSchema = z.object({
  agent: z.string().min(1),
  action: z.enum(["install", "upgrade"]),
  success: z.boolean(),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().nonnegative(),
  command: z.string().min(1),
  outputTail: z.string(),
  provider: ProviderInfoSchema,
  providers: z.array(ProviderInfoSchema),
});
export type ProviderActionResponse = z.infer<
  typeof ProviderActionResponseSchema
>;

export const LearningsListResponseSchema = z.object({
  learnings: z.array(LearningRecordSchema),
});

export const WsClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("subscribe"),
    lastSequence: z.number().int().nonnegative().default(0),
  }),
  z.object({
    type: z.literal("ping"),
  }),
]);
export type WsClientMessage = z.infer<typeof WsClientMessageSchema>;

export const WsServerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("event"),
    event: OrchestrationEventSchema,
  }),
  z.object({
    type: z.literal("replay_complete"),
    lastSequence: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("progress"),
    sliceId: z.string().min(1),
    channel: z.enum(["verify", "review", "thread"]),
    payload: z.record(z.unknown()),
  }),
  z.object({
    type: z.literal("pong"),
  }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
  }),
]);
export type WsServerMessage = z.infer<typeof WsServerMessageSchema>;
