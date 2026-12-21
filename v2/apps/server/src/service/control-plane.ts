import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentTurnMode,
  AgentTurnRecord,
  AgentTurnRole,
  CheckpointKind,
  CheckpointRecord,
  CommitSliceResponse,
  DiffResponse,
  ErrorCategory,
  FindingDisposition,
  GitStatusResponse,
  LearningRecord,
  OrchestrationEvent,
  ProjectRecord,
  ProviderActionResponse,
  ProviderInfo,
  ReviewFinding,
  ReviewOutcome,
  ReviewReviewer,
  ReviewSession,
  RiskProfile,
  RollbackResponse,
  SliceDetail,
  SliceRecord,
  SliceStatusView,
  VerificationKind,
  VerificationPreset,
  VerificationRecord,
} from "@tiers/contracts";
import { DomainRuleError, getSliceStatusView } from "@tiers/core";
import {
  commitAndPushRepo,
  createCheckpoint,
  createSliceWorktree,
  deleteCheckpointRefs,
  diffRefs,
  EMPTY_TREE_SHA,
  getGitStatusSummary,
  getHeadBranch,
  getWorkingTreeSha,
  isGitRepo,
  listCheckpointRefs,
  resolveCanonicalRepoRoot,
  rollbackToCheckpoint,
} from "@tiers/git-checkpoint";
import {
  buildReviewPrompt,
  defaultHealthRecord,
  effectiveTimeoutMs,
  getDefaultSearchDirs,
  ProviderRegistry,
  recordProviderOutcome,
  resetProviderHealth as resetHealthStore,
  runAdapterProcess,
  runCrossReview,
  type HealthStore,
} from "@tiers/providers";
import { SqliteHealthStore } from "../db/health-store.js";
import { SqliteEventStore } from "../db/store.js";
import { SqliteThreadStore } from "../db/thread-store.js";
import {
  detectVerificationPresets,
  runVerificationCommand,
} from "../runner/verify.js";

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export class InvalidInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidInputError";
  }
}

export interface ReviewExecutionInput {
  slice: SliceRecord;
  checkpoint: CheckpointRecord;
  agents: string[];
  profile: "standard" | "quick";
  orchestratorFamily: string;
  prompt: string;
  signal: AbortSignal;
  onProgress: (reviewers: ReviewReviewer[]) => void;
  onProviderEvent: (payload: Record<string, unknown>) => void;
}

export interface ReviewExecutionOutput {
  outcome: Exclude<ReviewOutcome, "running">;
  reviewers: ReviewReviewer[];
  findings: Array<
    Omit<
      ReviewFinding,
      "id" | "reviewSessionId" | "sliceId" | "disposition" | "updatedAt"
    >
  >;
}

export type ReviewExecutor = (
  input: ReviewExecutionInput,
) => Promise<ReviewExecutionOutput>;

export class ControlPlaneService extends EventEmitter {
  private readonly store: SqliteEventStore;
  private readonly registry: ProviderRegistry;
  private readonly healthStore: HealthStore;
  private readonly threadStore: SqliteThreadStore;
  private readonly customReviewExecutor?: ReviewExecutor;
  private readonly activeReviewAborts = new Map<string, AbortController>();
  private readonly activeTurnAborts = new Map<string, AbortController>();

  constructor(
    store: SqliteEventStore,
    options?: {
      reviewExecutor?: ReviewExecutor;
      registry?: ProviderRegistry;
      healthStore?: HealthStore;
      customProvidersPath?: string;
    },
  ) {
    super();
    this.store = store;
    this.registry =
      options?.registry ??
      new ProviderRegistry({
        customProvidersPath: options?.customProvidersPath,
      });
    this.healthStore =
      options?.healthStore ?? new SqliteHealthStore(store.getDatabase());
    this.threadStore = new SqliteThreadStore(store.getDatabase());
    this.customReviewExecutor = options?.reviewExecutor;
  }

  async listProviders(): Promise<ProviderInfo[]> {
    return this.registry.listProviders(this.healthStore);
  }

  async rescanProviders(): Promise<ProviderInfo[]> {
    this.registry.reloadCustomProviders();
    return this.listProviders();
  }

  async installOrUpgradeProvider(
    agent: string,
    action: "install" | "upgrade",
  ): Promise<ProviderActionResponse> {
    const adapter = this.registry.getAdapter(agent);
    if (!adapter) {
      throw new NotFoundError(`Provider not found: ${agent}`);
    }
    if (adapter.source === "custom") {
      throw new InvalidInputError(
        "Custom providers must be installed or upgraded manually",
      );
    }
    const command =
      action === "install"
        ? adapter.installCommand
        : adapter.upgradeCommand ?? adapter.installCommand;
    if (!command) {
      throw new InvalidInputError(
        `No official ${action} command is configured for ${adapter.id}`,
      );
    }

    const enrichedPath = getDefaultSearchDirs().join(path.delimiter);
    const result = await runVerificationCommand({
      repoRoot: os.homedir(),
      command,
      timeoutMs: 300_000,
      env: { ...process.env, PATH: enrichedPath },
    });

    const providers = await this.rescanProviders();
    const provider = providers.find((p) => p.agent === adapter.id);
    if (!provider) {
      throw new NotFoundError(`Provider missing after ${action}: ${adapter.id}`);
    }

    return {
      agent: adapter.id,
      action,
      success: result.passed,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      command,
      outputTail: result.logTail,
      provider,
      providers,
    };
  }

  async resetProviderHealth(agent?: string): Promise<ProviderInfo[]> {
    if (agent) {
      const adapter = this.registry.getAdapter(agent);
      if (!adapter) {
        throw new NotFoundError(`Provider not found: ${agent}`);
      }
      resetHealthStore(this.healthStore, adapter.id);
    } else {
      resetHealthStore(this.healthStore);
    }
    return this.listProviders();
  }

  async probeProvider(
    agent: string,
    options?: { timeoutMs?: number },
  ): Promise<{
    provider: ProviderInfo;
    probe: {
      agent: string;
      success: boolean;
      durationMs: number;
      sessionId: string | null;
      messagePreview: string;
      errorCategory?: ErrorCategory;
      errorDetail?: string;
    };
    providers: ProviderInfo[];
  }> {
    const adapter = this.registry.getAdapter(agent);
    if (!adapter) {
      throw new NotFoundError(`Provider not found: ${agent}`);
    }
    const binaryPath = this.registry.findBinary(adapter);
    if (!binaryPath) {
      throw new InvalidInputError(`Provider is not installed: ${adapter.id}`);
    }
    const timeoutMs = Math.min(
      Math.max(options?.timeoutMs ?? 45_000, 5_000),
      180_000,
    );
    const result = await runAdapterProcess({
      adapter,
      binaryPath,
      request: {
        prompt: "Health check probe. Reply with exactly OK and nothing else.",
        cwd: os.tmpdir(),
        mode: "review",
        timeoutMs,
      },
    });
    recordProviderOutcome(this.healthStore, adapter.id, {
      kind: result.success ? "success" : result.timedOut ? "timeout" : "failure",
      timeoutMs,
      durationMs: result.durationMs,
      error: result.errorDetail,
      errorCategory: result.errorCategory,
    });
    const providers = await this.listProviders();
    const provider = providers.find((p) => p.agent === adapter.id);
    if (!provider) {
      throw new NotFoundError(`Provider not found after probe: ${adapter.id}`);
    }
    return {
      provider,
      probe: {
        agent: adapter.id,
        success: result.success,
        durationMs: result.durationMs,
        sessionId: result.sessionId,
        messagePreview: result.message.slice(0, 300),
        errorCategory: result.errorCategory,
        errorDetail: result.errorDetail,
      },
      providers,
    };
  }

  cancelReview(reviewSessionId: string): boolean {
    const controller = this.activeReviewAborts.get(reviewSessionId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  private emitEvents(events: OrchestrationEvent[]): void {
    for (const event of events) {
      this.emit("event", event);
    }
  }

  replayEvents(fromSequenceExclusive: number): OrchestrationEvent[] {
    return this.store.replayEvents(fromSequenceExclusive);
  }

  getLastSequence(): number {
    return this.store.getState().lastSequence;
  }

  listProjects(): ProjectRecord[] {
    return this.store.listProjects();
  }

  listSlices(filter?: { projectId?: string; status?: string }): SliceRecord[] {
    return this.store.listSlices(filter);
  }

  listLearnings(projectId?: string): LearningRecord[] {
    return this.store.listLearnings(projectId);
  }

  async registerProject(input: {
    repoRoot: string;
    name?: string;
    commandId?: string;
  }): Promise<ProjectRecord> {
    if (!(await isGitRepo(input.repoRoot))) {
      throw new InvalidInputError(
        `repoRoot must be an existing Git repository: ${input.repoRoot}`,
      );
    }
    const canonicalRoot = await resolveCanonicalRepoRoot(input.repoRoot);
    const existing = this.store.findProjectByRepoRoot(canonicalRoot);
    if (existing && (!input.name || input.name === existing.name)) {
      return existing;
    }
    const events = this.store.dispatch({
      commandId: input.commandId ?? crypto.randomUUID(),
      type: "project.register",
      projectId: existing?.id,
      name: input.name ?? path.basename(canonicalRoot),
      repoRoot: canonicalRoot,
    });
    this.emitEvents(events);
    const project = this.store.findProjectByRepoRoot(canonicalRoot);
    if (!project) {
      throw new Error("Failed to load registered project");
    }
    return project;
  }

  async upsertSlice(input: {
    repoRoot: string;
    sliceId?: string;
    title: string;
    goal: string;
    riskProfile: RiskProfile;
    scopePaths?: string[];
    nonGoals?: string[];
    requireBusinessCheck?: boolean;
    requireFidelityCheck?: boolean;
    requireCrossReview?: boolean;
    useWorktree?: boolean;
    worktreeBranch?: string;
    blockingQuestion?: { question: string; options?: string[] };
    commandId?: string;
  }): Promise<SliceRecord> {
    const project = await this.registerProject({ repoRoot: input.repoRoot });
    let effectiveRepoRoot = project.repoRoot;
    let effectiveBranch = await getHeadBranch(project.repoRoot);

    if (input.useWorktree && !input.sliceId) {
      try {
        const wt = await createSliceWorktree(project.repoRoot, {
          slug: input.title,
          branch: input.worktreeBranch,
        });
        effectiveRepoRoot = wt.worktreePath;
        effectiveBranch = wt.branch;
      } catch (err) {
        throw new InvalidInputError(
          err instanceof Error ? err.message : String(err),
        );
      }
    }

    const events = this.store.dispatch({
      commandId: input.commandId ?? crypto.randomUUID(),
      type: "slice.upsert",
      sliceId: input.sliceId,
      projectId: project.id,
      repoRoot: effectiveRepoRoot,
      branch: effectiveBranch,
      title: input.title,
      goal: input.goal,
      riskProfile: input.riskProfile,
      scopePaths: input.scopePaths ?? [],
      nonGoals: input.nonGoals ?? [],
      requireBusinessCheck: input.requireBusinessCheck ?? false,
      requireFidelityCheck: input.requireFidelityCheck ?? false,
      requireCrossReview: input.requireCrossReview,
      blockingQuestion: input.blockingQuestion
        ? {
            question: input.blockingQuestion.question,
            options: input.blockingQuestion.options ?? [],
          }
        : undefined,
    });
    this.emitEvents(events);
    const upserted = events.find((e) => e.type === "slice.upserted");
    if (!upserted || upserted.type !== "slice.upserted") {
      throw new Error("Missing slice.upserted event");
    }
    return upserted.payload.slice;
  }

  async createCheckpoint(input: {
    sliceId: string;
    label: string;
    kind?: CheckpointKind;
    commandId?: string;
  }): Promise<CheckpointRecord> {
    const state = this.store.getState();
    const slice = state.slices[input.sliceId];
    if (!slice) {
      throw new NotFoundError(`Slice not found: ${input.sliceId}`);
    }
    if (slice.status === "completed" || slice.status === "archived") {
      throw new DomainRuleError(
        "SLICE_IMMUTABLE",
        `Slice ${slice.id} is ${slice.status}`,
      );
    }
    const existing = state.checkpoints[slice.id] ?? [];
    const nextSeq =
      existing.reduce((max, cp) => Math.max(max, cp.sequence), 0) + 1;
    const latestCp = existing[existing.length - 1];

    const cpData = await createCheckpoint(slice.repoRoot, {
      sliceId: slice.id,
      sequence: nextSeq,
      kind: input.kind ?? "manual",
      label: input.label,
      parentCommitSha: latestCp?.commitSha,
    });

    const events = this.store.dispatch({
      commandId: input.commandId ?? crypto.randomUUID(),
      type: "checkpoint.create",
      sliceId: slice.id,
      ...cpData,
    });
    this.emitEvents(events);
    const created = events.find((e) => e.type === "checkpoint.created");
    if (!created || created.type !== "checkpoint.created") {
      throw new Error("Missing checkpoint.created event");
    }
    return created.payload.checkpoint;
  }

  async getDiff(
    sliceId: string,
    fromRef?: string,
    toRef: string = "WORKING_TREE",
  ): Promise<DiffResponse> {
    const state = this.store.getState();
    const slice = state.slices[sliceId];
    if (!slice) {
      throw new NotFoundError(`Slice not found: ${sliceId}`);
    }
    const checkpoints = state.checkpoints[sliceId] ?? [];
    const baseRef = fromRef ?? checkpoints[0]?.gitRef ?? "HEAD";
    return diffRefs(slice.repoRoot, baseRef, toRef);
  }

  async rollback(
    sliceId: string,
    checkpointId: string,
  ): Promise<RollbackResponse> {
    const state = this.store.getState();
    const slice = state.slices[sliceId];
    if (!slice) {
      throw new NotFoundError(`Slice not found: ${sliceId}`);
    }
    if (slice.status === "completed" || slice.status === "archived") {
      throw new DomainRuleError(
        "SLICE_IMMUTABLE",
        `Slice ${slice.id} is ${slice.status}`,
      );
    }
    const checkpoints = state.checkpoints[sliceId] ?? [];
    const target = checkpoints.find((c) => c.id === checkpointId);
    if (!target) {
      throw new NotFoundError(`Checkpoint not found: ${checkpointId}`);
    }
    const nextSeq =
      checkpoints.reduce((max, cp) => Math.max(max, cp.sequence), 0) + 1;

    const result = await rollbackToCheckpoint(slice.repoRoot, {
      sliceId: slice.id,
      targetRef: target.gitRef,
      preRollbackSequence: nextSeq,
    });

    const events = this.store.dispatch({
      commandId: crypto.randomUUID(),
      type: "checkpoint.create",
      sliceId: slice.id,
      ...result.preRollbackCheckpoint,
    });
    this.emitEvents(events);
    const created = events.find((e) => e.type === "checkpoint.created");
    if (!created || created.type !== "checkpoint.created") {
      throw new Error("Missing pre_rollback checkpoint event");
    }
    return {
      preRollbackCheckpoint: created.payload.checkpoint,
      restoredTreeSha: result.restoredTreeSha,
    };
  }

  async runVerification(input: {
    sliceId: string;
    kind: VerificationKind;
    command: string;
    timeoutMs?: number;
    commandId?: string;
  }): Promise<VerificationRecord> {
    const state = this.store.getState();
    const slice = state.slices[input.sliceId];
    if (!slice) {
      throw new NotFoundError(`Slice not found: ${input.sliceId}`);
    }
    if (slice.status === "completed" || slice.status === "archived") {
      throw new DomainRuleError(
        "SLICE_IMMUTABLE",
        `Slice ${slice.id} is ${slice.status}`,
      );
    }

    const currentTreeSha = await getWorkingTreeSha(slice.repoRoot);
    const checkpoints = state.checkpoints[slice.id] ?? [];
    let targetCheckpoint = checkpoints[checkpoints.length - 1];
    if (!targetCheckpoint || targetCheckpoint.treeSha !== currentTreeSha) {
      targetCheckpoint = await this.createCheckpoint({
        sliceId: slice.id,
        kind: "turn",
        label: `auto-snapshot before ${input.kind}`,
      });
    }

    const result = await runVerificationCommand({
      repoRoot: slice.repoRoot,
      command: input.command,
      timeoutMs: input.timeoutMs,
      onLogChunk: (chunk) => {
        this.emit("progress", {
          sliceId: slice.id,
          channel: "verify",
          payload: { command: input.command, chunk },
        });
      },
    });

    const events = this.store.dispatch({
      commandId: input.commandId ?? crypto.randomUUID(),
      type: "verification.record",
      sliceId: slice.id,
      checkpointId: targetCheckpoint.id,
      treeSha: targetCheckpoint.treeSha,
      kind: input.kind,
      command: input.command,
      exitCode: result.exitCode,
      passed: result.passed,
      observedBy: "server",
      durationMs: result.durationMs,
      summary: result.summary,
      logTail: result.logTail,
    });
    this.emitEvents(events);
    const recorded = events.find((e) => e.type === "verification.recorded");
    if (!recorded || recorded.type !== "verification.recorded") {
      throw new Error("Missing verification.recorded event");
    }
    return recorded.payload.verification;
  }

  async requestReview(input: {
    sliceId: string;
    checkpointId?: string;
    agents?: string[];
    profile?: "standard" | "quick";
    orchestratorFamily?: string;
    prompt: string;
  }): Promise<ReviewSession> {
    const state = this.store.getState();
    const slice = state.slices[input.sliceId];
    if (!slice) {
      throw new NotFoundError(`Slice not found: ${input.sliceId}`);
    }
    const checkpoints = state.checkpoints[slice.id] ?? [];
    const checkpoint = input.checkpointId
      ? checkpoints.find((c) => c.id === input.checkpointId)
      : checkpoints[checkpoints.length - 1];
    if (!checkpoint) {
      throw new InvalidInputError(
        "Create a checkpoint before requesting a cross-review",
      );
    }

    const profile =
      input.profile ?? (slice.riskProfile === "quick" ? "quick" : "standard");
    const orchestratorFamily = input.orchestratorFamily ?? "unknown";

    let agents: string[];
    if (input.agents?.length) {
      agents = Array.from(
        new Set(input.agents.map((a) => this.registry.resolveName(a))),
      );
    } else if (this.customReviewExecutor) {
      agents = ["codex", "antigravity"];
    } else {
      try {
        agents = this.registry.selectAutoReviewers({
          orchestratorFamily,
          profile,
          healthStore: this.healthStore,
        });
      } catch (err) {
        throw new InvalidInputError(
          err instanceof Error ? err.message : String(err),
        );
      }
    }

    const startEvents = this.store.dispatch({
      commandId: crypto.randomUUID(),
      type: "review.start",
      sliceId: slice.id,
      checkpointId: checkpoint.id,
      treeSha: checkpoint.treeSha,
      orchestratorFamily,
      policy: profile,
      reviewers: agents.map((agent) => ({
        agent,
        family: this.registry.getAdapter(agent)?.family ?? "pending",
        status: "queued",
        durationMs: 0,
      })),
    });
    this.emitEvents(startEvents);
    const started = startEvents.find((e) => e.type === "review.started");
    if (!started || started.type !== "review.started") {
      throw new Error("Missing review.started event");
    }
    const session = started.payload.session;

    const controller = new AbortController();
    this.activeReviewAborts.set(session.id, controller);

    const onProgress = (reviewers: ReviewReviewer[]) => {
      const updateEvents = this.store.dispatch({
        commandId: crypto.randomUUID(),
        type: "review.update",
        sliceId: slice.id,
        reviewSessionId: session.id,
        reviewers,
      });
      this.emitEvents(updateEvents);
    };

    const onProviderEvent = (payload: Record<string, unknown>) => {
      this.emit("progress", {
        sliceId: slice.id,
        channel: "review",
        payload: { reviewSessionId: session.id, ...payload },
      });
    };

    let output: ReviewExecutionOutput;
    try {
      if (this.customReviewExecutor) {
        output = await this.customReviewExecutor({
          slice,
          checkpoint,
          agents,
          profile,
          orchestratorFamily,
          prompt: input.prompt,
          signal: controller.signal,
          onProgress,
          onProviderEvent,
        });
      } else {
        const baseRef = checkpoints[0]?.parentCommitSha ?? EMPTY_TREE_SHA;
        const diff = await diffRefs(slice.repoRoot, baseRef, checkpoint.gitRef);
        const diffSummary = diff.files
          .map((f) => `${f.status}\t${f.path} (+${f.insertions}/-${f.deletions})`)
          .join("\n");
        const relevantLearnings = this.store
          .listLearnings()
          .filter((l) => l.projectId === null || l.projectId === slice.projectId)
          .slice(-15)
          .map((l) => `[${l.category}] ${l.note}`);
        const frozenPrompt = buildReviewPrompt(
          input.prompt,
          diffSummary,
          diff.patch,
          relevantLearnings,
        );
        output = await runCrossReview({
          registry: this.registry,
          healthStore: this.healthStore,
          cwd: slice.repoRoot,
          prompt: frozenPrompt,
          agents,
          profile,
          orchestratorFamily,
          signal: controller.signal,
          onProgress,
          onProviderEvent: (ev) => onProviderEvent(ev as Record<string, unknown>),
        });
      }
    } catch (err) {
      output = {
        outcome: controller.signal.aborted ? "terminated" : "failed",
        reviewers: agents.map((agent) => ({
          agent,
          family: this.registry.getAdapter(agent)?.family ?? "unknown",
          status: controller.signal.aborted ? "cancelled" : "failed",
          durationMs: 0,
          errorCategory: controller.signal.aborted ? "cancelled" : "unknown",
          errorDetail: err instanceof Error ? err.message : String(err),
        })),
        findings: [],
      };
    } finally {
      this.activeReviewAborts.delete(session.id);
    }

    const finishEvents = this.store.dispatch({
      commandId: crypto.randomUUID(),
      type: "review.finish",
      sliceId: slice.id,
      reviewSessionId: session.id,
      outcome: output.outcome,
      reviewers: output.reviewers,
      findings: output.findings.map((f) => ({
        ...f,
        disposition: "open",
      })),
    });
    this.emitEvents(finishEvents);
    const finished = finishEvents.find((e) => e.type === "review.finished");
    if (!finished || finished.type !== "review.finished") {
      throw new Error("Missing review.finished event");
    }
    return {
      ...session,
      outcome: finished.payload.outcome,
      reviewers: finished.payload.reviewers,
      finishedAt: finished.payload.finishedAt,
    };
  }

  adjudicateFinding(input: {
    sliceId?: string;
    findingId: string;
    disposition: Exclude<FindingDisposition, "open">;
    dispositionNote?: string;
  }): ReviewFinding {
    const sliceId =
      input.sliceId ?? this.findSliceIdForFinding(input.findingId);
    if (!sliceId) {
      throw new NotFoundError(`Finding not found: ${input.findingId}`);
    }
    const events = this.store.dispatch({
      commandId: crypto.randomUUID(),
      type: "finding.adjudicate",
      sliceId,
      findingId: input.findingId,
      disposition: input.disposition,
      dispositionNote: input.dispositionNote,
    });
    this.emitEvents(events);
    const finding = (this.store.getState().findings[sliceId] ?? []).find(
      (f) => f.id === input.findingId,
    );
    if (!finding) {
      throw new NotFoundError(`Finding not found: ${input.findingId}`);
    }
    return finding;
  }

  resolveDecision(input: {
    sliceId?: string;
    decisionId: string;
    selectedOption: string;
    resolutionNote?: string | null;
  }) {
    const sliceId =
      input.sliceId ?? this.findSliceIdForDecision(input.decisionId);
    if (!sliceId) {
      throw new NotFoundError(`Decision not found: ${input.decisionId}`);
    }
    const events = this.store.dispatch({
      commandId: crypto.randomUUID(),
      type: "decision.resolve",
      sliceId,
      decisionId: input.decisionId,
      selectedOption: input.selectedOption,
      resolutionNote: input.resolutionNote ?? null,
    });
    this.emitEvents(events);
    return (this.store.getState().decisions[sliceId] ?? []).find(
      (d) => d.id === input.decisionId,
    );
  }

  private findSliceIdForFinding(findingId: string): string | null {
    for (const [sliceId, list] of Object.entries(this.store.getState().findings)) {
      if (list.some((f) => f.id === findingId)) {
        return sliceId;
      }
    }
    return null;
  }

  private findSliceIdForDecision(decisionId: string): string | null {
    for (const [sliceId, list] of Object.entries(this.store.getState().decisions)) {
      if (list.some((d) => d.id === decisionId)) {
        return sliceId;
      }
    }
    return null;
  }

  userVerifySlice(sliceId: string, note?: string): SliceRecord {
    const events = this.store.dispatch({
      commandId: crypto.randomUUID(),
      type: "slice.user_verify",
      sliceId,
      note,
    });
    this.emitEvents(events);
    const slice = this.store.getState().slices[sliceId];
    if (!slice) {
      throw new NotFoundError(`Slice not found: ${sliceId}`);
    }
    return slice;
  }

  async getSliceStatus(input: {
    sliceId?: string;
    repoRoot?: string;
  }): Promise<SliceStatusView> {
    const state = this.store.getState();
    let sliceId = input.sliceId;
    if (!sliceId && input.repoRoot) {
      const canonical = await resolveCanonicalRepoRoot(input.repoRoot).catch(
        () => path.resolve(input.repoRoot!),
      );
      const match = this.store
        .listSlices()
        .find((s) => s.repoRoot === canonical && s.status !== "archived");
      sliceId = match?.id;
    }
    if (!sliceId) {
      throw new NotFoundError("No matching slice found");
    }
    const slice = state.slices[sliceId];
    if (!slice) {
      throw new NotFoundError(`Slice not found: ${sliceId}`);
    }
    const currentTreeSha = await getWorkingTreeSha(slice.repoRoot).catch(
      () => null,
    );
    const view = getSliceStatusView(state, sliceId, { currentTreeSha });
    if (!view) {
      throw new NotFoundError(`Slice not found: ${sliceId}`);
    }
    return view;
  }

  getSliceDetail(sliceId: string): SliceDetail {
    const state = this.store.getState();
    const slice = state.slices[sliceId];
    if (!slice) {
      throw new NotFoundError(`Slice not found: ${sliceId}`);
    }
    const project = state.projects[slice.projectId];
    const statusView = getSliceStatusView(state, sliceId);
    if (!project || !statusView) {
      throw new NotFoundError(`Slice detail incomplete: ${sliceId}`);
    }
    return {
      project,
      statusView,
      checkpoints: state.checkpoints[sliceId] ?? [],
      decisions: state.decisions[sliceId] ?? [],
      reviews: state.reviews[sliceId] ?? [],
      findings: state.findings[sliceId] ?? [],
    };
  }

  async getSliceDetailLive(sliceId: string): Promise<SliceDetail> {
    const detail = this.getSliceDetail(sliceId);
    const currentTreeSha = await getWorkingTreeSha(
      detail.statusView.slice.repoRoot,
    ).catch(() => null);
    const statusView = getSliceStatusView(this.store.getState(), sliceId, {
      currentTreeSha,
    });
    return {
      ...detail,
      statusView: statusView ?? detail.statusView,
    };
  }

  async completeSlice(input: {
    sliceId: string;
    residualRisks?: string | null;
    allowUnverified?: boolean;
    commandId?: string;
  }): Promise<SliceRecord> {
    const state = this.store.getState();
    const slice = state.slices[input.sliceId];
    if (!slice) {
      throw new NotFoundError(`Slice not found: ${input.sliceId}`);
    }
    const currentTreeSha = await getWorkingTreeSha(slice.repoRoot);
    const events = this.store.dispatch({
      commandId: input.commandId ?? crypto.randomUUID(),
      type: "slice.complete",
      sliceId: slice.id,
      currentTreeSha,
      residualRisks: input.residualRisks ?? null,
      allowUnverified: input.allowUnverified ?? false,
    });
    this.emitEvents(events);
    const updated = this.store.getState().slices[slice.id];
    if (!updated) {
      throw new Error("Slice missing after completion");
    }
    return updated;
  }

  recordLearning(input: {
    projectId?: string | null;
    category: string;
    note: string;
    sourceSliceId?: string | null;
  }): LearningRecord {
    const events = this.store.dispatch({
      commandId: crypto.randomUUID(),
      type: "learning.record",
      projectId: input.projectId ?? null,
      category: input.category,
      note: input.note,
      sourceSliceId: input.sourceSliceId ?? null,
    });
    this.emitEvents(events);
    const created = events.find((e) => e.type === "learning.recorded");
    if (!created || created.type !== "learning.recorded") {
      throw new Error("Missing learning.recorded event");
    }
    return created.payload.learning;
  }

  listAgentTurns(sliceId: string): AgentTurnRecord[] {
    const slice = this.store.getState().slices[sliceId];
    if (!slice) {
      throw new NotFoundError(`Slice not found: ${sliceId}`);
    }
    return this.threadStore.listBySlice(sliceId);
  }

  cancelAgentTurn(turnId: string): boolean {
    const controller = this.activeTurnAborts.get(turnId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  async runAgentTurns(input: {
    sliceId: string;
    agents: string[];
    role: AgentTurnRole;
    mode?: AgentTurnMode;
    prompt: string;
    includeContext?: boolean;
    resumeSession?: boolean;
    autoCheckpoint?: boolean;
    findingId?: string;
    timeoutMs?: number;
  }): Promise<AgentTurnRecord[]> {
    const slice = this.store.getState().slices[input.sliceId];
    if (!slice) {
      throw new NotFoundError(`Slice not found: ${input.sliceId}`);
    }
    const mode: AgentTurnMode =
      input.mode ??
      (input.role === "plan" || input.role === "review"
        ? "review"
        : "delegate");

    const requestedAgents = Array.from(
      new Set(
        input.agents
          .map((a) => this.registry.resolveName(a.trim()))
          .filter(Boolean),
      ),
    );
    if (requestedAgents.length === 0) {
      throw new InvalidInputError("Select at least one installed agent");
    }
    if (mode === "delegate" && requestedAgents.length > 1) {
      throw new InvalidInputError(
        "Only one agent may run in write (delegate) mode at a time to prevent concurrent file conflicts; select multiple agents in Plan/Review mode or isolate via Worktree",
      );
    }

    const targets = requestedAgents.map((agent) => {
      const adapter = this.registry.getAdapter(agent);
      if (!adapter) {
        throw new NotFoundError(`Provider not found: ${agent}`);
      }
      const binaryPath = this.registry.findBinary(adapter);
      if (!binaryPath) {
        throw new InvalidInputError(`Provider is not installed: ${adapter.id}`);
      }
      return { adapter, binaryPath };
    });

    if (input.findingId) {
      const existingFinding = (
        this.store.getState().findings[slice.id] ?? []
      ).find((f) => f.id === input.findingId);
      if (existingFinding && existingFinding.disposition === "open") {
        this.adjudicateFinding({
          sliceId: slice.id,
          findingId: existingFinding.id,
          disposition: "accepted_fix",
          dispositionNote: `Assigned to ${targets[0]!.adapter.id}`,
        });
      }
    }

    const includeContext = input.includeContext ?? true;
    const resumeSession = input.resumeSession ?? true;
    const autoCheckpoint = input.autoCheckpoint ?? true;

    let effectivePrompt = input.prompt;
    if (includeContext) {
      const learnings = this.store
        .listLearnings()
        .filter((l) => l.projectId === null || l.projectId === slice.projectId)
        .slice(-8)
        .map((l) => `- [${l.category}] ${l.note}`);
      const recentTurns = this.threadStore
        .listBySlice(slice.id)
        .filter((t) => t.status === "completed" && t.response.trim())
        .slice(-2)
        .map((t) => {
          const snippet =
            t.response.length > 1500
              ? `${t.response.slice(0, 1500)}...`
              : t.response;
          return `### ${t.agent} (${t.role})\n${snippet}`;
        });

      const contextLines = [
        "## Collaborative Slice Context",
        `- Title: ${slice.title}`,
        `- Goal: ${slice.goal}`,
        `- Branch: ${slice.branch} | Risk: ${slice.riskProfile}`,
      ];
      if (learnings.length > 0) {
        contextLines.push("", "## Project Learnings", ...learnings);
      }
      if (recentTurns.length > 0) {
        contextLines.push("", "## Recent Agent Handoffs", ...recentTurns);
      }
      contextLines.push("", `## Task (${input.role})`, input.prompt);
      effectivePrompt = contextLines.join("\n");
    }

    const executeOne = async (target: {
      adapter: NonNullable<ReturnType<ProviderRegistry["getAdapter"]>>;
      binaryPath: string;
    }): Promise<AgentTurnRecord> => {
      const turnId = `turn-${crypto.randomUUID().slice(0, 12)}`;
      const createdAt = new Date().toISOString();
      const health =
        this.healthStore.get(target.adapter.id) ??
        defaultHealthRecord(target.adapter.id);
      const timeoutMs = effectiveTimeoutMs(health, input.timeoutMs, "standard");
      const sessionId =
        resumeSession && target.adapter.supportsResume
          ? this.threadStore.getLatestSessionId(slice.id, target.adapter.id) ??
            undefined
          : undefined;

      const initialTurn: AgentTurnRecord = {
        id: turnId,
        sliceId: slice.id,
        agent: target.adapter.id,
        family: target.adapter.family,
        role: input.role,
        mode,
        prompt: input.prompt,
        status: "running",
        providerSessionId: sessionId ?? null,
        response: "",
        errorCategory: null,
        errorDetail: null,
        durationMs: 0,
        checkpointId: null,
        createdAt,
        finishedAt: null,
      };
      this.threadStore.insert(initialTurn);
      this.emit("progress", {
        sliceId: slice.id,
        channel: "thread",
        payload: {
          turnId,
          agent: target.adapter.id,
          role: input.role,
          status: "running",
        },
      });

      const controller = new AbortController();
      this.activeTurnAborts.set(turnId, controller);

      const beforeTreeSha =
        mode === "delegate" && autoCheckpoint
          ? await getWorkingTreeSha(slice.repoRoot).catch(() => null)
          : null;

      let result;
      try {
        result = await runAdapterProcess({
          adapter: target.adapter,
          binaryPath: target.binaryPath,
          request: {
            prompt: effectivePrompt,
            cwd: slice.repoRoot,
            mode,
            sessionId,
            timeoutMs,
            signal: controller.signal,
            onEvent: (ev) => {
              if (ev.type === "message_delta") {
                this.emit("progress", {
                  sliceId: slice.id,
                  channel: "thread",
                  payload: {
                    turnId,
                    agent: target.adapter.id,
                    chunk: `${ev.text}\n`,
                  },
                });
              }
            },
          },
        });
      } finally {
        this.activeTurnAborts.delete(turnId);
      }

      if (!result.cancelled) {
        recordProviderOutcome(this.healthStore, target.adapter.id, {
          kind: result.success
            ? "success"
            : result.timedOut
              ? "timeout"
              : "failure",
          timeoutMs,
          durationMs: result.durationMs,
          error: result.errorDetail ?? result.stderrTail,
          errorCategory: result.errorCategory,
        });
      }

      let checkpointId: string | null = null;
      if (result.success && mode === "delegate" && autoCheckpoint) {
        const afterTreeSha = await getWorkingTreeSha(slice.repoRoot).catch(
          () => null,
        );
        if (afterTreeSha && afterTreeSha !== beforeTreeSha) {
          const cp = await this.createCheckpoint({
            sliceId: slice.id,
            kind: "post_delegate",
            label: `agent:${target.adapter.id} ${input.role}`,
          });
          checkpointId = cp.id;
        }
      }

      const finalStatus: AgentTurnRecord["status"] = result.success
        ? "completed"
        : result.cancelled
          ? "cancelled"
          : "failed";
      const finishedAt = new Date().toISOString();
      const nextSessionId = result.sessionId ?? sessionId ?? null;

      this.threadStore.update(turnId, {
        status: finalStatus,
        providerSessionId: nextSessionId,
        response: result.message,
        errorCategory: result.errorCategory ?? null,
        errorDetail: result.errorDetail ?? null,
        durationMs: result.durationMs,
        checkpointId,
        finishedAt,
      });

      this.emit("progress", {
        sliceId: slice.id,
        channel: "thread",
        payload: {
          turnId,
          agent: target.adapter.id,
          status: finalStatus,
          done: true,
        },
      });

      return {
        ...initialTurn,
        status: finalStatus,
        providerSessionId: nextSessionId,
        response: result.message,
        errorCategory: result.errorCategory ?? null,
        errorDetail: result.errorDetail ?? null,
        durationMs: result.durationMs,
        checkpointId,
        finishedAt,
      };
    };

    return Promise.all(targets.map(executeOne));
  }

  getVerificationPresets(sliceId: string): VerificationPreset[] {
    const slice = this.store.getState().slices[sliceId];
    if (!slice) {
      throw new NotFoundError(`Slice not found: ${sliceId}`);
    }
    return detectVerificationPresets(slice.repoRoot);
  }

  async getSliceGitStatus(sliceId: string): Promise<GitStatusResponse> {
    const slice = this.store.getState().slices[sliceId];
    if (!slice) {
      throw new NotFoundError(`Slice not found: ${sliceId}`);
    }
    return getGitStatusSummary(slice.repoRoot);
  }

  async commitSlice(
    sliceId: string,
    input: { message: string; push?: boolean },
  ): Promise<CommitSliceResponse> {
    const slice = this.store.getState().slices[sliceId];
    if (!slice) {
      throw new NotFoundError(`Slice not found: ${sliceId}`);
    }
    try {
      return await commitAndPushRepo(slice.repoRoot, input);
    } catch (err) {
      throw new InvalidInputError(
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  getRegistry(): ProviderRegistry {
    return this.registry;
  }

  getHealthStore(): HealthStore {
    return this.healthStore;
  }

  async gcCheckpoints(options: {
    olderThanDays?: number;
    dryRun?: boolean;
  } = {}): Promise<{
    dryRun: boolean;
    slicesScanned: number;
    slicesCleaned: number;
    refsDeleted: number;
  }> {
    const olderThanDays = options.olderThanDays ?? 30;
    const dryRun = Boolean(options.dryRun);
    const cutoffMs = Date.now() - olderThanDays * 86_400_000;
    const slices = this.store.listSlices();

    let slicesScanned = 0;
    let slicesCleaned = 0;
    let refsDeleted = 0;

    for (const slice of slices) {
      if (slice.status !== "completed" && slice.status !== "archived") {
        continue;
      }
      slicesScanned += 1;
      const updatedMs = Date.parse(slice.updatedAt);
      if (Number.isFinite(updatedMs) && updatedMs > cutoffMs) {
        continue;
      }
      if (!fs.existsSync(slice.repoRoot) || !(await isGitRepo(slice.repoRoot))) {
        continue;
      }
      const refs = await listCheckpointRefs(slice.repoRoot, slice.id);
      if (refs.length === 0) continue;
      slicesCleaned += 1;
      if (dryRun) {
        refsDeleted += refs.length;
      } else {
        refsDeleted += await deleteCheckpointRefs(slice.repoRoot, slice.id);
      }
    }

    return {
      dryRun,
      slicesScanned,
      slicesCleaned,
      refsDeleted,
    };
  }
}
