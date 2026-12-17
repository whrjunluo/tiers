import { describe, expect, it } from "vitest";
import type { OrchestrationCommand } from "@tiers/contracts";
import {
  applyEvent,
  createEmptyState,
  decide,
  DomainRuleError,
  getSliceStatusView,
  replayState,
  type ControlPlaneState,
} from "./index.js";

function makeCtx() {
  let idCounter = 0;
  return {
    now: "2026-12-17T02:30:00Z",
    nextId: () => `id-${++idCounter}`,
  };
}

function dispatchInMemory(
  state: ControlPlaneState,
  command: OrchestrationCommand,
  ctx = makeCtx(),
) {
  const events = decide(state, command, ctx);
  const nextState = replayState(state, events);
  return { events, state: nextState };
}

function setupProjectAndSlice(
  riskProfile: "quick" | "standard" | "strict" = "standard",
  extras: Partial<Extract<OrchestrationCommand, { type: "slice.upsert" }>> = {},
) {
  const ctx = makeCtx();
  let state = createEmptyState();
  state = dispatchInMemory(
    state,
    {
      commandId: "cmd-p1",
      type: "project.register",
      projectId: "proj-1",
      name: "demo",
      repoRoot: "/tmp/demo",
    },
    ctx,
  ).state;

  const res = dispatchInMemory(
    state,
    {
      commandId: "cmd-s1",
      type: "slice.upsert",
      sliceId: "slice-1",
      projectId: "proj-1",
      repoRoot: "/tmp/demo",
      branch: "main",
      title: "Add export",
      goal: "Support batch export",
      riskProfile,
      scopePaths: ["src/export.ts"],
      nonGoals: ["UI redesign"],
      requireBusinessCheck: false,
      requireFidelityCheck: false,
      ...extras,
    },
    ctx,
  );
  return { state: res.state, ctx };
}

describe("@tiers/core decider & state projections", () => {
  it("registers a project and creates a slice in executing status", () => {
    const { state } = setupProjectAndSlice("standard");
    expect(state.projects["proj-1"]?.name).toBe("demo");
    expect(state.slices["slice-1"]?.status).toBe("executing");
    expect(state.slices["slice-1"]?.requireCrossReview).toBe(false);
  });

  it("sets strict slices to require cross-review by default", () => {
    const { state } = setupProjectAndSlice("strict");
    expect(state.slices["slice-1"]?.requireCrossReview).toBe(true);
  });

  it("blocks completion when a blocking decision is pending and unblocks after resolution", () => {
    const { state: s1, ctx } = setupProjectAndSlice("quick", {
      blockingQuestion: {
        question: "Use CSV or XLSX as default?",
        options: ["CSV", "XLSX"],
      },
    });
    expect(s1.slices["slice-1"]?.status).toBe("framing");
    const decisions = s1.decisions["slice-1"] ?? [];
    expect(decisions).toHaveLength(1);

    const cpState = dispatchInMemory(
      s1,
      {
        commandId: "cmd-cp1",
        type: "checkpoint.create",
        sliceId: "slice-1",
        checkpointId: "cp-1",
        sequence: 1,
        kind: "manual",
        label: "initial",
        gitRef: "refs/tiers/checkpoints/slice-1/1",
        commitSha: "commit-1",
        treeSha: "tree-1",
        parentCommitSha: null,
        changedFiles: 1,
        insertions: 10,
        deletions: 0,
      },
      ctx,
    ).state;

    const verState = dispatchInMemory(
      cpState,
      {
        commandId: "cmd-v1",
        type: "verification.record",
        sliceId: "slice-1",
        checkpointId: "cp-1",
        treeSha: "tree-1",
        kind: "test",
        command: "pnpm test",
        exitCode: 0,
        passed: true,
        observedBy: "server",
        durationMs: 120,
        summary: "ok",
        logTail: "all green",
      },
      ctx,
    ).state;

    expect(() =>
      decide(
        verState,
        {
          commandId: "cmd-complete-fail",
          type: "slice.complete",
          sliceId: "slice-1",
          residualRisks: null,
          allowUnverified: false,
        },
        ctx,
      ),
    ).toThrow(DomainRuleError);

    const resolvedState = dispatchInMemory(
      verState,
      {
        commandId: "cmd-res",
        type: "decision.resolve",
        sliceId: "slice-1",
        decisionId: decisions[0].id,
        selectedOption: "CSV",
        resolutionNote: "Confirmed by owner",
      },
      ctx,
    ).state;

    expect(resolvedState.slices["slice-1"]?.status).toBe("executing");
    const completed = dispatchInMemory(
      resolvedState,
      {
        commandId: "cmd-complete-ok",
        type: "slice.complete",
        sliceId: "slice-1",
        residualRisks: "none",
        allowUnverified: false,
      },
      ctx,
    ).state;
    expect(completed.slices["slice-1"]?.status).toBe("completed");
  });

  it("marks prior verifications stale when a new checkpoint with a different treeSha arrives", () => {
    const { state: s0, ctx } = setupProjectAndSlice("standard");
    const s1 = dispatchInMemory(
      s0,
      {
        commandId: "cmd-cp1",
        type: "checkpoint.create",
        sliceId: "slice-1",
        checkpointId: "cp-1",
        sequence: 1,
        kind: "turn",
        label: "edit 1",
        gitRef: "refs/tiers/checkpoints/slice-1/1",
        commitSha: "c1",
        treeSha: "tree-1",
        parentCommitSha: null,
        changedFiles: 1,
        insertions: 5,
        deletions: 1,
      },
      ctx,
    ).state;

    const s2 = dispatchInMemory(
      s1,
      {
        commandId: "cmd-v1",
        type: "verification.record",
        sliceId: "slice-1",
        checkpointId: "cp-1",
        treeSha: "tree-1",
        kind: "test",
        command: "pnpm test",
        exitCode: 0,
        passed: true,
        observedBy: "server",
        durationMs: 100,
        summary: "passed",
        logTail: "",
      },
      ctx,
    ).state;

    expect(getSliceStatusView(s2, "slice-1")?.canComplete).toBe(true);

    const s3 = dispatchInMemory(
      s2,
      {
        commandId: "cmd-cp2",
        type: "checkpoint.create",
        sliceId: "slice-1",
        checkpointId: "cp-2",
        sequence: 2,
        kind: "turn",
        label: "edit 2",
        gitRef: "refs/tiers/checkpoints/slice-1/2",
        commitSha: "c2",
        treeSha: "tree-2",
        parentCommitSha: "c1",
        changedFiles: 1,
        insertions: 2,
        deletions: 0,
      },
      ctx,
    ).state;

    const view = getSliceStatusView(s3, "slice-1");
    expect(view?.verifications[0]?.isStale).toBe(true);
    expect(view?.canComplete).toBe(false);
    expect(view?.missingGates[0]).toContain("fresh passing verification");
  });

  it("also marks verifications stale if currentTreeSha diverges from checkpoint treeSha", () => {
    const { state: s0, ctx } = setupProjectAndSlice("standard");
    const s1 = dispatchInMemory(
      s0,
      {
        commandId: "cmd-cp1",
        type: "checkpoint.create",
        sliceId: "slice-1",
        checkpointId: "cp-1",
        sequence: 1,
        kind: "manual",
        label: "cp",
        gitRef: "refs/tiers/checkpoints/slice-1/1",
        commitSha: "c1",
        treeSha: "tree-1",
        parentCommitSha: null,
        changedFiles: 1,
        insertions: 1,
        deletions: 0,
      },
      ctx,
    ).state;
    const s2 = dispatchInMemory(
      s1,
      {
        commandId: "cmd-v1",
        type: "verification.record",
        sliceId: "slice-1",
        checkpointId: "cp-1",
        treeSha: "tree-1",
        kind: "test",
        command: "pnpm test",
        exitCode: 0,
        passed: true,
        observedBy: "server",
        durationMs: 50,
        summary: "ok",
        logTail: "",
      },
      ctx,
    ).state;

    const dirtyView = getSliceStatusView(s2, "slice-1", {
      currentTreeSha: "tree-dirty",
    });
    expect(dirtyView?.verifications[0]?.isStale).toBe(true);
    expect(dirtyView?.canComplete).toBe(false);
  });

  it("rejects completing a standard slice with only host_hook verification", () => {
    const { state: s0, ctx } = setupProjectAndSlice("standard");
    const s1 = dispatchInMemory(
      s0,
      {
        commandId: "cmd-cp1",
        type: "checkpoint.create",
        sliceId: "slice-1",
        checkpointId: "cp-1",
        sequence: 1,
        kind: "manual",
        label: "cp",
        gitRef: "refs/tiers/checkpoints/slice-1/1",
        commitSha: "c1",
        treeSha: "tree-1",
        parentCommitSha: null,
        changedFiles: 1,
        insertions: 1,
        deletions: 0,
      },
      ctx,
    ).state;

    const s2 = dispatchInMemory(
      s1,
      {
        commandId: "cmd-v1",
        type: "verification.record",
        sliceId: "slice-1",
        checkpointId: "cp-1",
        treeSha: "tree-1",
        kind: "test",
        command: "pnpm test",
        exitCode: 0,
        passed: true,
        observedBy: "host_hook",
        durationMs: 50,
        summary: "hook",
        logTail: "",
      },
      ctx,
    ).state;

    expect(getSliceStatusView(s2, "slice-1")?.canComplete).toBe(false);
  });

  it("enforces cross-review quorum, finding adjudication, and user verification on strict slices", () => {
    const { state: s0, ctx } = setupProjectAndSlice("strict");
    let state = dispatchInMemory(
      s0,
      {
        commandId: "cmd-cp1",
        type: "checkpoint.create",
        sliceId: "slice-1",
        checkpointId: "cp-1",
        sequence: 1,
        kind: "manual",
        label: "cp",
        gitRef: "refs/tiers/checkpoints/slice-1/1",
        commitSha: "c1",
        treeSha: "tree-1",
        parentCommitSha: null,
        changedFiles: 2,
        insertions: 20,
        deletions: 3,
      },
      ctx,
    ).state;

    state = dispatchInMemory(
      state,
      {
        commandId: "cmd-v1",
        type: "verification.record",
        sliceId: "slice-1",
        checkpointId: "cp-1",
        treeSha: "tree-1",
        kind: "test",
        command: "pnpm test",
        exitCode: 0,
        passed: true,
        observedBy: "server",
        durationMs: 200,
        summary: "ok",
        logTail: "",
      },
      ctx,
    ).state;

    state = dispatchInMemory(
      state,
      {
        commandId: "cmd-r1",
        type: "review.start",
        reviewSessionId: "rev-1",
        sliceId: "slice-1",
        checkpointId: "cp-1",
        treeSha: "tree-1",
        orchestratorFamily: "anthropic",
        policy: "standard",
        reviewers: [
          { agent: "codex", family: "openai", status: "running", durationMs: 0 },
          { agent: "agy", family: "google", status: "running", durationMs: 0 },
        ],
      },
      ctx,
    ).state;

    expect(() =>
      decide(
        state,
        {
          commandId: "cmd-r-bad-quorum",
          type: "review.finish",
          sliceId: "slice-1",
          reviewSessionId: "rev-1",
          outcome: "quorum",
          reviewers: [
            { agent: "codex", family: "openai", status: "success", durationMs: 500 },
            { agent: "agy", family: "google", status: "failed", durationMs: 200 },
          ],
          findings: [],
        },
        ctx,
      ),
    ).toThrow(DomainRuleError);

    state = dispatchInMemory(
      state,
      {
        commandId: "cmd-r-ok",
        type: "review.finish",
        sliceId: "slice-1",
        reviewSessionId: "rev-1",
        outcome: "quorum",
        reviewers: [
          { agent: "codex", family: "openai", status: "success", durationMs: 500 },
          { agent: "agy", family: "google", status: "success", durationMs: 650 },
        ],
        findings: [
          {
            id: "f-1",
            sourceAgents: ["codex", "agy"],
            severity: "high",
            filePath: "src/export.ts",
            lineRange: [12, 20],
            title: "Missing tenant check",
            rationale: "Allows cross-tenant read",
            disposition: "open",
          },
        ],
      },
      ctx,
    ).state;

    // Blocked by open high finding and missing user verify
    let view = getSliceStatusView(state, "slice-1");
    expect(view?.openBlockingFindings).toHaveLength(1);
    expect(view?.canComplete).toBe(false);

    state = dispatchInMemory(
      state,
      {
        commandId: "cmd-f1",
        type: "finding.adjudicate",
        sliceId: "slice-1",
        findingId: "f-1",
        disposition: "accepted_risk",
        dispositionNote: "Internal CLI only",
      },
      ctx,
    ).state;

    // Still blocked by strict user verification unless allowUnverified or user_verify
    view = getSliceStatusView(state, "slice-1");
    expect(view?.canComplete).toBe(false);
    expect(view?.advisories[0]).toContain("not been user-verified");

    // Explicitly passing allowUnverified allows completion without forging userVerifiedAt
    const bypassedView = getSliceStatusView(state, "slice-1", {
      allowUnverified: true,
    });
    expect(bypassedView?.canComplete).toBe(true);

    // Or user verification unlocks completion cleanly
    state = dispatchInMemory(
      state,
      {
        commandId: "cmd-uv",
        type: "slice.user_verify",
        sliceId: "slice-1",
        note: "Looks good",
      },
      ctx,
    ).state;
    expect(getSliceStatusView(state, "slice-1")?.canComplete).toBe(true);

    state = dispatchInMemory(
      state,
      {
        commandId: "cmd-done",
        type: "slice.complete",
        sliceId: "slice-1",
        residualRisks: "Internal CLI only",
        allowUnverified: false,
      },
      ctx,
    ).state;
    expect(state.slices["slice-1"]?.status).toBe("completed");

    // Completed slice refuses further modifications
    expect(() =>
      decide(
        state,
        {
          commandId: "cmd-after-done",
          type: "checkpoint.create",
          sliceId: "slice-1",
          sequence: 2,
          kind: "manual",
          label: "after",
          gitRef: "refs/tiers/checkpoints/slice-1/2",
          commitSha: "c2",
          treeSha: "t2",
          parentCommitSha: "c1",
          changedFiles: 0,
          insertions: 0,
          deletions: 0,
        },
        ctx,
      ),
    ).toThrow(DomainRuleError);
  });

  it("enforces business and fidelity checks when flagged on the slice", () => {
    const { state: s0, ctx } = setupProjectAndSlice("standard", {
      requireBusinessCheck: true,
      requireFidelityCheck: true,
    });
    let state = dispatchInMemory(
      s0,
      {
        commandId: "cmd-cp1",
        type: "checkpoint.create",
        sliceId: "slice-1",
        checkpointId: "cp-1",
        sequence: 1,
        kind: "manual",
        label: "cp",
        gitRef: "refs/tiers/checkpoints/slice-1/1",
        commitSha: "c1",
        treeSha: "tree-1",
        parentCommitSha: null,
        changedFiles: 1,
        insertions: 5,
        deletions: 0,
      },
      ctx,
    ).state;

    state = dispatchInMemory(
      state,
      {
        commandId: "cmd-v-test",
        type: "verification.record",
        sliceId: "slice-1",
        checkpointId: "cp-1",
        treeSha: "tree-1",
        kind: "test",
        command: "pnpm test",
        exitCode: 0,
        passed: true,
        observedBy: "server",
        durationMs: 100,
        summary: "unit ok",
        logTail: "",
      },
      ctx,
    ).state;

    expect(getSliceStatusView(state, "slice-1")?.missingGates).toHaveLength(2);

    state = dispatchInMemory(
      state,
      {
        commandId: "cmd-v-biz",
        type: "verification.record",
        sliceId: "slice-1",
        checkpointId: "cp-1",
        treeSha: "tree-1",
        kind: "request",
        command: "curl -sf http://localhost:3000/health",
        exitCode: 0,
        passed: true,
        observedBy: "server",
        durationMs: 80,
        summary: "200 OK",
        logTail: "",
      },
      ctx,
    ).state;

    state = dispatchInMemory(
      state,
      {
        commandId: "cmd-v-fid",
        type: "verification.record",
        sliceId: "slice-1",
        checkpointId: "cp-1",
        treeSha: "tree-1",
        kind: "fidelity",
        command: "playwright-fidelity",
        exitCode: 0,
        passed: true,
        observedBy: "server",
        durationMs: 300,
        summary: "pixel check ok",
        logTail: "",
      },
      ctx,
    ).state;

    expect(getSliceStatusView(state, "slice-1")?.canComplete).toBe(true);
  });

  it("replays events deterministically and records learnings", () => {
    const { state: s0, ctx } = setupProjectAndSlice("quick");
    const events = decide(
      s0,
      {
        commandId: "cmd-learn",
        type: "learning.record",
        projectId: "proj-1",
        category: "risk-calibration",
        note: "Shared UI primitives need standard profile",
        sourceSliceId: "slice-1",
      },
      ctx,
    );
    const s1 = applyEvent(s0, events[0]);
    const replayed = replayState(s0, events);
    expect(s1).toEqual(replayed);
    expect(s1.learnings).toHaveLength(1);
    expect(s1.learnings[0]?.category).toBe("risk-calibration");
  });
});
