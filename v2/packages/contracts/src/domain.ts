import { z } from "zod";

export const RiskProfileSchema = z.enum(["quick", "standard", "strict"]);
export type RiskProfile = z.infer<typeof RiskProfileSchema>;

export const SliceStatusSchema = z.enum([
  "framing",
  "executing",
  "verifying",
  "reviewing",
  "completed",
  "archived",
]);
export type SliceStatus = z.infer<typeof SliceStatusSchema>;

export const ObservedBySchema = z.enum(["server", "host_hook", "user"]);
export type ObservedBy = z.infer<typeof ObservedBySchema>;

export const CheckpointKindSchema = z.enum([
  "manual",
  "turn",
  "pre_delegate",
  "post_delegate",
  "pre_rollback",
]);
export type CheckpointKind = z.infer<typeof CheckpointKindSchema>;

export const VerificationKindSchema = z.enum([
  "test",
  "typecheck",
  "lint",
  "build",
  "request",
  "business",
  "fidelity",
]);
export type VerificationKind = z.infer<typeof VerificationKindSchema>;

export const DecisionStatusSchema = z.enum(["pending", "resolved"]);
export type DecisionStatus = z.infer<typeof DecisionStatusSchema>;

export const ReviewOutcomeSchema = z.enum([
  "running",
  "quorum",
  "degraded",
  "failed",
  "terminated",
]);
export type ReviewOutcome = z.infer<typeof ReviewOutcomeSchema>;

export const ReviewReviewerStatusSchema = z.enum([
  "queued",
  "running",
  "success",
  "failed",
  "timeout",
  "cancelled",
]);
export type ReviewReviewerStatus = z.infer<typeof ReviewReviewerStatusSchema>;

export const ErrorCategorySchema = z.enum([
  "auth",
  "rate_limit",
  "timeout",
  "cancelled",
  "protocol",
  "unknown",
]);
export type ErrorCategory = z.infer<typeof ErrorCategorySchema>;

export const FindingSeveritySchema = z.enum([
  "blocker",
  "high",
  "medium",
  "low",
  "nit",
]);
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;

export const FindingDispositionSchema = z.enum([
  "open",
  "accepted_fix",
  "dismissed",
  "accepted_risk",
]);
export type FindingDisposition = z.infer<typeof FindingDispositionSchema>;

export const ProjectRecordSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  repoRoot: z.string().min(1),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type ProjectRecord = z.infer<typeof ProjectRecordSchema>;

export const SliceRecordSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  repoRoot: z.string().min(1),
  branch: z.string().min(1),
  title: z.string().min(1),
  goal: z.string().min(1),
  riskProfile: RiskProfileSchema,
  status: SliceStatusSchema,
  scopePaths: z.array(z.string()),
  nonGoals: z.array(z.string()),
  requireBusinessCheck: z.boolean(),
  requireFidelityCheck: z.boolean(),
  requireCrossReview: z.boolean(),
  latestCheckpointId: z.string().nullable(),
  userVerifiedAt: z.string().nullable(),
  residualRisks: z.string().nullable(),
  completedAt: z.string().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type SliceRecord = z.infer<typeof SliceRecordSchema>;

export const CheckpointRecordSchema = z.object({
  id: z.string().min(1),
  sliceId: z.string().min(1),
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
  createdAt: z.string().min(1),
});
export type CheckpointRecord = z.infer<typeof CheckpointRecordSchema>;

export const VerificationRecordSchema = z.object({
  id: z.string().min(1),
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
  createdAt: z.string().min(1),
});
export type VerificationRecord = z.infer<typeof VerificationRecordSchema>;

export const DecisionRecordSchema = z.object({
  id: z.string().min(1),
  sliceId: z.string().min(1),
  question: z.string().min(1),
  options: z.array(z.string().min(1)),
  status: DecisionStatusSchema,
  selectedOption: z.string().nullable(),
  resolutionNote: z.string().nullable(),
  createdAt: z.string().min(1),
  resolvedAt: z.string().nullable(),
});
export type DecisionRecord = z.infer<typeof DecisionRecordSchema>;

export const ReviewReviewerSchema = z.object({
  agent: z.string().min(1),
  family: z.string().min(1),
  status: ReviewReviewerStatusSchema,
  durationMs: z.number().nonnegative(),
  errorCategory: ErrorCategorySchema.optional(),
  errorDetail: z.string().optional(),
  rawOutput: z.string().optional(),
});
export type ReviewReviewer = z.infer<typeof ReviewReviewerSchema>;

export const ReviewSessionSchema = z.object({
  id: z.string().min(1),
  sliceId: z.string().min(1),
  checkpointId: z.string().min(1),
  treeSha: z.string().min(1),
  orchestratorFamily: z.string().min(1),
  policy: z.enum(["standard", "quick"]),
  outcome: ReviewOutcomeSchema,
  reviewers: z.array(ReviewReviewerSchema),
  createdAt: z.string().min(1),
  finishedAt: z.string().nullable(),
});
export type ReviewSession = z.infer<typeof ReviewSessionSchema>;

export const ReviewFindingSchema = z.object({
  id: z.string().min(1),
  reviewSessionId: z.string().min(1),
  sliceId: z.string().min(1),
  sourceAgents: z.array(z.string().min(1)),
  severity: FindingSeveritySchema,
  filePath: z.string().min(1),
  lineRange: z.tuple([z.number().int().positive(), z.number().int().positive()]).optional(),
  title: z.string().min(1),
  rationale: z.string().min(1),
  suggestedFix: z.string().optional(),
  disposition: FindingDispositionSchema,
  dispositionNote: z.string().optional(),
  updatedAt: z.string().min(1),
});
export type ReviewFinding = z.infer<typeof ReviewFindingSchema>;

export const LearningRecordSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().nullable(),
  category: z.string().min(1),
  note: z.string().min(1),
  sourceSliceId: z.string().nullable(),
  createdAt: z.string().min(1),
});
export type LearningRecord = z.infer<typeof LearningRecordSchema>;

export const ProviderHealthStatusSchema = z.enum([
  "healthy",
  "unknown",
  "slow",
  "degraded",
]);
export type ProviderHealthStatus = z.infer<typeof ProviderHealthStatusSchema>;

export const ProviderRoutingPrioritySchema = z.enum(["normal", "deprioritized"]);
export type ProviderRoutingPriority = z.infer<
  typeof ProviderRoutingPrioritySchema
>;

export const ProviderOutcomeKindSchema = z.enum([
  "success",
  "timeout",
  "failure",
]);
export type ProviderOutcomeKind = z.infer<typeof ProviderOutcomeKindSchema>;

export const ProviderHealthRecordSchema = z.object({
  agent: z.string().min(1),
  status: ProviderHealthStatusSchema,
  routingPriority: ProviderRoutingPrioritySchema,
  recommendedTimeoutMs: z.number().int().positive(),
  recentOutcomes: z.array(ProviderOutcomeKindSchema),
  timeoutCount: z.number().int().nonnegative(),
  consecutiveFailures: z.number().int().nonnegative(),
  consecutiveSuccesses: z.number().int().nonnegative(),
  lastDurationMs: z.number().nonnegative().nullable(),
  lastError: z.string().nullable(),
  lastErrorCategory: ErrorCategorySchema.nullable(),
  updatedAt: z.string().nullable(),
});
export type ProviderHealthRecord = z.infer<typeof ProviderHealthRecordSchema>;

export const ProviderInfoSchema = z.object({
  agent: z.string().min(1),
  aliases: z.array(z.string()),
  binary: z.string().min(1),
  family: z.string().min(1),
  source: z.enum(["builtin", "custom"]).default("builtin"),
  displayName: z.string().optional(),
  description: z.string().optional(),
  homepage: z.string().optional(),
  installCommand: z.string().nullable().default(null),
  upgradeCommand: z.string().nullable().default(null),
  deprecatedNote: z.string().nullable().default(null),
  installed: z.boolean(),
  binaryPath: z.string().nullable(),
  reviewCapable: z.boolean(),
  autoEligible: z.boolean(),
  supportsResume: z.boolean(),
  supportsStdinPrompt: z.boolean(),
  health: ProviderHealthRecordSchema,
});
export type ProviderInfo = z.infer<typeof ProviderInfoSchema>;

export const AgentTurnRoleSchema = z.enum([
  "plan",
  "implement",
  "review",
  "fix",
  "custom",
]);
export type AgentTurnRole = z.infer<typeof AgentTurnRoleSchema>;

export const AgentTurnModeSchema = z.enum(["review", "delegate"]);
export type AgentTurnMode = z.infer<typeof AgentTurnModeSchema>;

export const AgentTurnStatusSchema = z.enum([
  "running",
  "completed",
  "failed",
  "cancelled",
]);
export type AgentTurnStatus = z.infer<typeof AgentTurnStatusSchema>;

export const AgentTurnRecordSchema = z.object({
  id: z.string().min(1),
  sliceId: z.string().min(1),
  agent: z.string().min(1),
  family: z.string().min(1),
  role: AgentTurnRoleSchema,
  mode: AgentTurnModeSchema,
  prompt: z.string().min(1),
  status: AgentTurnStatusSchema,
  providerSessionId: z.string().nullable(),
  response: z.string(),
  errorCategory: ErrorCategorySchema.nullable(),
  errorDetail: z.string().nullable(),
  durationMs: z.number().nonnegative(),
  checkpointId: z.string().nullable(),
  createdAt: z.string().min(1),
  finishedAt: z.string().nullable(),
});
export type AgentTurnRecord = z.infer<typeof AgentTurnRecordSchema>;

export const VerificationPresetSchema = z.object({
  kind: VerificationKindSchema,
  label: z.string().min(1),
  command: z.string().min(1),
});
export type VerificationPreset = z.infer<typeof VerificationPresetSchema>;

export const GitStatusResponseSchema = z.object({
  branch: z.string().min(1),
  clean: z.boolean(),
  changedCount: z.number().int().nonnegative(),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  isWorktree: z.boolean(),
});
export type GitStatusResponse = z.infer<typeof GitStatusResponseSchema>;
