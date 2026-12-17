import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  McpCheckpointCreateInputSchema,
  McpReviewRequestInputSchema,
  McpSliceCompleteInputSchema,
  McpSliceStatusInputSchema,
  McpSliceUpsertInputSchema,
  McpVerifyRunInputSchema,
} from "@tiers/contracts";
import { z } from "zod";
import { ControlPlaneService } from "../service/control-plane.js";

function jsonResult(value: unknown, isError = false) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(value, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

export function createMcpServer(controlPlane: ControlPlaneService): McpServer {
  const server = new McpServer({
    name: "tiers-control-plane",
    version: "0.1.0",
  });

  server.registerTool(
    "tiers_slice_upsert",
    {
      description:
        "Create or update a tracked development slice with goal, riskProfile (quick|standard|strict), and optional blockingQuestion.",
      inputSchema: McpSliceUpsertInputSchema.shape,
    },
    async (args) => {
      try {
        const parsed = McpSliceUpsertInputSchema.parse(args);
        const slice = await controlPlane.upsertSlice(parsed);
        const statusView = await controlPlane.getSliceStatus({
          sliceId: slice.id,
        });
        return jsonResult(statusView);
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true,
        );
      }
    },
  );

  server.registerTool(
    "tiers_checkpoint_create",
    {
      description:
        "Create a hidden Git ref checkpoint snapshot (refs/tiers/checkpoints/...) of the current working tree without touching branch or stash.",
      inputSchema: McpCheckpointCreateInputSchema.shape,
    },
    async (args) => {
      try {
        const parsed = McpCheckpointCreateInputSchema.parse(args);
        const checkpoint = await controlPlane.createCheckpoint(parsed);
        return jsonResult({ checkpoint });
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true,
        );
      }
    },
  );

  server.registerTool(
    "tiers_verify_run",
    {
      description:
        "Execute a real verification command inside the repository, record observed exit code and logs bound to the current tree snapshot.",
      inputSchema: McpVerifyRunInputSchema.shape,
    },
    async (args) => {
      try {
        const parsed = McpVerifyRunInputSchema.parse(args);
        const verification = await controlPlane.runVerification(parsed);
        return jsonResult({ verification }, !verification.passed);
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true,
        );
      }
    },
  );

  server.registerTool(
    "tiers_review_request",
    {
      description:
        "Request a cross-provider review on a frozen checkpoint tree snapshot.",
      inputSchema: McpReviewRequestInputSchema.shape,
    },
    async (args) => {
      try {
        const parsed = McpReviewRequestInputSchema.parse(args);
        const session = await controlPlane.requestReview(parsed);
        return jsonResult(
          { session },
          session.outcome === "failed" || session.outcome === "terminated",
        );
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true,
        );
      }
    },
  );

  const statusShape = {
    sliceId: z.string().min(1).optional(),
    repoRoot: z.string().min(1).optional(),
  };

  server.registerTool(
    "tiers_slice_status",
    {
      description:
        "Read-only status check for a slice, including stale verifications, pending decisions, open findings, and missing completion gates.",
      inputSchema: statusShape,
    },
    async (args) => {
      try {
        const parsed = McpSliceStatusInputSchema.parse(args);
        const statusView = await controlPlane.getSliceStatus(parsed);
        return jsonResult(statusView);
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true,
        );
      }
    },
  );

  server.registerTool(
    "tiers_slice_complete",
    {
      description:
        "Attempt to seal and complete a slice after verifying all required gates on the current working tree.",
      inputSchema: McpSliceCompleteInputSchema.shape,
    },
    async (args) => {
      try {
        const parsed = McpSliceCompleteInputSchema.parse(args);
        const slice = await controlPlane.completeSlice(parsed);
        return jsonResult({ slice });
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true,
        );
      }
    },
  );

  return server;
}
