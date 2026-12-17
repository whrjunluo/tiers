import { z } from "zod";
import {
  CheckpointKindSchema,
  RiskProfileSchema,
  VerificationKindSchema,
} from "./domain.js";

export const McpSliceUpsertInputSchema = z.object({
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
  blockingQuestion: z
    .object({
      question: z.string().min(1),
      options: z.array(z.string().min(1)).optional(),
    })
    .optional(),
});
export type McpSliceUpsertInput = z.infer<typeof McpSliceUpsertInputSchema>;

export const McpCheckpointCreateInputSchema = z.object({
  sliceId: z.string().min(1),
  label: z.string().min(1),
  kind: CheckpointKindSchema.optional(),
});
export type McpCheckpointCreateInput = z.infer<typeof McpCheckpointCreateInputSchema>;

export const McpVerifyRunInputSchema = z.object({
  sliceId: z.string().min(1),
  kind: VerificationKindSchema,
  command: z.string().min(1),
  timeoutMs: z.number().int().positive().max(600_000).optional(),
});
export type McpVerifyRunInput = z.infer<typeof McpVerifyRunInputSchema>;

export const McpReviewRequestInputSchema = z.object({
  sliceId: z.string().min(1),
  checkpointId: z.string().min(1).optional(),
  agents: z.array(z.string().min(1)).optional(),
  profile: z.enum(["standard", "quick"]).optional(),
  orchestratorFamily: z.string().min(1).optional(),
  prompt: z.string().min(1),
});
export type McpReviewRequestInput = z.infer<typeof McpReviewRequestInputSchema>;

export const McpSliceStatusInputSchema = z
  .object({
    sliceId: z.string().min(1).optional(),
    repoRoot: z.string().min(1).optional(),
  })
  .refine((val) => Boolean(val.sliceId || val.repoRoot), {
    message: "Either sliceId or repoRoot must be provided",
  });
export type McpSliceStatusInput = z.infer<typeof McpSliceStatusInputSchema>;

export const McpSliceCompleteInputSchema = z.object({
  sliceId: z.string().min(1),
  residualRisks: z.string().optional(),
  allowUnverified: z.boolean().optional(),
});
export type McpSliceCompleteInput = z.infer<typeof McpSliceCompleteInputSchema>;
