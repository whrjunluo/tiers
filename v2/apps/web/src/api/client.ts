import type {
  AgentTurnMode,
  AgentTurnRecord,
  AgentTurnRole,
  CheckpointKind,
  CheckpointRecord,
  CommitSliceResponse,
  DecisionRecord,
  DiffResponse,
  ErrorCategory,
  FindingDisposition,
  GitStatusResponse,
  HealthResponse,
  LearningRecord,
  OrchestrationEvent,
  ProjectRecord,
  ProviderActionResponse,
  ProviderInfo,
  ReviewFinding,
  ReviewSession,
  RiskProfile,
  RollbackResponse,
  SliceDetail,
  SliceRecord,
  VerificationKind,
  VerificationPreset,
  VerificationRecord,
  WsServerMessage,
} from "@tiers/contracts";

export interface ProviderProbeResult {
  agent: string;
  success: boolean;
  durationMs: number;
  sessionId: string | null;
  messagePreview: string;
  errorCategory?: ErrorCategory;
  errorDetail?: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export class TiersApiClient {
  private token: string;
  private onUnauthorized?: () => void;

  constructor(token: string, onUnauthorized?: () => void) {
    this.token = token;
    this.onUnauthorized = onUnauthorized;
  }

  setToken(token: string): void {
    this.token = token;
  }

  getToken(): string {
    return this.token;
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    skipAuth = false,
  ): Promise<T> {
    const headers = new Headers(init.headers);
    if (!skipAuth && this.token) {
      headers.set("authorization", `Bearer ${this.token}`);
    }
    if (init.body && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }

    const res = await fetch(path, { ...init, headers });
    if (res.status === 401) {
      this.onUnauthorized?.();
    }

    const text = await res.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok) {
      throw new ApiError(
        res.status,
        typeof json.error === "string" ? json.error : "HTTP_ERROR",
        typeof json.message === "string" ? json.message : `HTTP ${res.status}`,
      );
    }
    return json as T;
  }

  health(): Promise<HealthResponse> {
    return this.request<HealthResponse>("/api/v1/health", {}, true);
  }

  async listProjects(): Promise<ProjectRecord[]> {
    const res = await this.request<{ projects: ProjectRecord[] }>(
      "/api/v1/projects",
    );
    return res.projects;
  }

  async registerProject(input: {
    repoRoot: string;
    name?: string;
  }): Promise<ProjectRecord> {
    const res = await this.request<{ project: ProjectRecord }>(
      "/api/v1/projects",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return res.project;
  }

  async listSlices(filter?: {
    projectId?: string;
    status?: string;
  }): Promise<SliceRecord[]> {
    const params = new URLSearchParams();
    if (filter?.projectId) params.set("projectId", filter.projectId);
    if (filter?.status) params.set("status", filter.status);
    const qs = params.toString();
    const res = await this.request<{ slices: SliceRecord[] }>(
      `/api/v1/slices${qs ? `?${qs}` : ""}`,
    );
    return res.slices;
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
  }): Promise<SliceRecord> {
    const res = await this.request<{ slice: SliceRecord }>("/api/v1/slices", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return res.slice;
  }

  getSliceDetail(sliceId: string): Promise<SliceDetail> {
    return this.request<SliceDetail>(
      `/api/v1/slices/${encodeURIComponent(sliceId)}`,
    );
  }

  async createCheckpoint(
    sliceId: string,
    input: { label: string; kind?: CheckpointKind },
  ): Promise<CheckpointRecord> {
    const res = await this.request<{ checkpoint: CheckpointRecord }>(
      `/api/v1/slices/${encodeURIComponent(sliceId)}/checkpoints`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return res.checkpoint;
  }

  getDiff(
    sliceId: string,
    from?: string,
    to: string = "WORKING_TREE",
  ): Promise<DiffResponse> {
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    return this.request<DiffResponse>(
      `/api/v1/slices/${encodeURIComponent(sliceId)}/diff?${params.toString()}`,
    );
  }

  rollback(sliceId: string, checkpointId: string): Promise<RollbackResponse> {
    return this.request<RollbackResponse>(
      `/api/v1/slices/${encodeURIComponent(sliceId)}/rollback`,
      {
        method: "POST",
        body: JSON.stringify({ checkpointId }),
      },
    );
  }

  async runVerification(
    sliceId: string,
    input: { kind: VerificationKind; command: string; timeoutMs?: number },
  ): Promise<VerificationRecord> {
    const res = await this.request<{ verification: VerificationRecord }>(
      `/api/v1/slices/${encodeURIComponent(sliceId)}/verify`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return res.verification;
  }

  async requestReview(
    sliceId: string,
    input: {
      checkpointId?: string;
      agents?: string[];
      profile?: "standard" | "quick";
      orchestratorFamily?: string;
      prompt: string;
    },
  ): Promise<ReviewSession> {
    const res = await this.request<{ session: ReviewSession }>(
      `/api/v1/slices/${encodeURIComponent(sliceId)}/reviews`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return res.session;
  }

  async cancelReview(reviewSessionId: string): Promise<boolean> {
    const res = await this.request<{ cancelled: boolean }>(
      `/api/v1/reviews/${encodeURIComponent(reviewSessionId)}/cancel`,
      { method: "POST" },
    );
    return res.cancelled;
  }

  async adjudicateFinding(
    findingId: string,
    input: {
      disposition: Exclude<FindingDisposition, "open">;
      dispositionNote?: string;
    },
  ): Promise<ReviewFinding> {
    const res = await this.request<{ finding: ReviewFinding }>(
      `/api/v1/findings/${encodeURIComponent(findingId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
      },
    );
    return res.finding;
  }

  async resolveDecision(
    decisionId: string,
    input: { selectedOption: string; resolutionNote?: string | null },
  ): Promise<DecisionRecord> {
    const res = await this.request<{ decision: DecisionRecord }>(
      `/api/v1/decisions/${encodeURIComponent(decisionId)}/resolve`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return res.decision;
  }

  async userVerify(sliceId: string, note?: string): Promise<SliceRecord> {
    const res = await this.request<{ slice: SliceRecord }>(
      `/api/v1/slices/${encodeURIComponent(sliceId)}/user-verify`,
      {
        method: "POST",
        body: JSON.stringify({ note }),
      },
    );
    return res.slice;
  }

  async completeSlice(
    sliceId: string,
    input: { residualRisks?: string | null; allowUnverified?: boolean } = {},
  ): Promise<SliceRecord> {
    const res = await this.request<{ slice: SliceRecord }>(
      `/api/v1/slices/${encodeURIComponent(sliceId)}/complete`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return res.slice;
  }

  async listProviders(): Promise<ProviderInfo[]> {
    const res = await this.request<{ providers: ProviderInfo[] }>(
      "/api/v1/providers",
    );
    return res.providers;
  }

  async rescanProviders(): Promise<ProviderInfo[]> {
    const res = await this.request<{ providers: ProviderInfo[] }>(
      "/api/v1/providers/rescan",
      { method: "POST" },
    );
    return res.providers;
  }

  async resetProviderHealth(agent?: string): Promise<ProviderInfo[]> {
    const path = agent
      ? `/api/v1/providers/${encodeURIComponent(agent)}/reset`
      : "/api/v1/providers/reset";
    const res = await this.request<{ providers: ProviderInfo[] }>(path, {
      method: "POST",
    });
    return res.providers;
  }

  async probeProvider(
    agent: string,
    timeoutMs?: number,
  ): Promise<{
    provider: ProviderInfo;
    probe: ProviderProbeResult;
    providers: ProviderInfo[];
  }> {
    return this.request<{
      provider: ProviderInfo;
      probe: ProviderProbeResult;
      providers: ProviderInfo[];
    }>(`/api/v1/providers/${encodeURIComponent(agent)}/probe`, {
      method: "POST",
      body: timeoutMs !== undefined ? JSON.stringify({ timeoutMs }) : undefined,
    });
  }

  async installProvider(agent: string): Promise<ProviderActionResponse> {
    return this.request<ProviderActionResponse>(
      `/api/v1/providers/${encodeURIComponent(agent)}/install`,
      { method: "POST" },
    );
  }

  async upgradeProvider(agent: string): Promise<ProviderActionResponse> {
    return this.request<ProviderActionResponse>(
      `/api/v1/providers/${encodeURIComponent(agent)}/upgrade`,
      { method: "POST" },
    );
  }

  async listLearnings(projectId?: string): Promise<LearningRecord[]> {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    const res = await this.request<{ learnings: LearningRecord[] }>(
      `/api/v1/learnings${qs}`,
    );
    return res.learnings;
  }

  async recordLearning(input: {
    projectId?: string | null;
    category: string;
    note: string;
    sourceSliceId?: string | null;
  }): Promise<LearningRecord> {
    const res = await this.request<{ learning: LearningRecord }>(
      "/api/v1/learnings",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return res.learning;
  }

  async listTurns(sliceId: string): Promise<AgentTurnRecord[]> {
    const res = await this.request<{ turns: AgentTurnRecord[] }>(
      `/api/v1/slices/${encodeURIComponent(sliceId)}/turns`,
    );
    return res.turns;
  }

  async runTurns(
    sliceId: string,
    input: {
      agents: string[];
      role: AgentTurnRole;
      mode?: AgentTurnMode;
      prompt: string;
      includeContext?: boolean;
      resumeSession?: boolean;
      autoCheckpoint?: boolean;
      findingId?: string;
      timeoutMs?: number;
    },
  ): Promise<AgentTurnRecord[]> {
    const res = await this.request<{ turns: AgentTurnRecord[] }>(
      `/api/v1/slices/${encodeURIComponent(sliceId)}/turns`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return res.turns;
  }

  async cancelTurn(turnId: string): Promise<boolean> {
    const res = await this.request<{ cancelled: boolean }>(
      `/api/v1/turns/${encodeURIComponent(turnId)}/cancel`,
      { method: "POST" },
    );
    return res.cancelled;
  }

  async getVerificationPresets(sliceId: string): Promise<VerificationPreset[]> {
    const res = await this.request<{ presets: VerificationPreset[] }>(
      `/api/v1/slices/${encodeURIComponent(sliceId)}/presets`,
    );
    return res.presets;
  }

  async getGitStatus(sliceId: string): Promise<GitStatusResponse> {
    const res = await this.request<{ gitStatus: GitStatusResponse }>(
      `/api/v1/slices/${encodeURIComponent(sliceId)}/git-status`,
    );
    return res.gitStatus;
  }

  async commitSlice(
    sliceId: string,
    input: { message: string; push?: boolean },
  ): Promise<CommitSliceResponse> {
    const res = await this.request<{ commit: CommitSliceResponse }>(
      `/api/v1/slices/${encodeURIComponent(sliceId)}/commit`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return res.commit;
  }
}

export type WsConnectionState = "connected" | "reconnecting" | "disconnected";

export interface TiersWsHandlers {
  onStatusChange: (status: WsConnectionState) => void;
  onEvent: (event: OrchestrationEvent) => void;
  onReplayComplete: (lastSequence: number) => void;
  onProgress: (msg: Extract<WsServerMessage, { type: "progress" }>) => void;
  onAuthFailure?: () => void;
}

export class TiersWsConnection {
  private ws: WebSocket | null = null;
  private token: string;
  private lastSequence = 0;
  private closed = false;
  private attempt = 0;
  private reconnectTimer: number | null = null;
  private readonly handlers: TiersWsHandlers;

  constructor(token: string, handlers: TiersWsHandlers) {
    this.token = token;
    this.handlers = handlers;
  }

  setLastSequence(seq: number): void {
    this.lastSequence = Math.max(this.lastSequence, seq);
  }

  connect(): void {
    if (this.closed || !this.token) {
      this.handlers.onStatusChange("disconnected");
      return;
    }
    this.cleanupSocket();
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(this.token)}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.addEventListener("open", () => {
      this.attempt = 0;
      this.handlers.onStatusChange("connected");
      ws.send(
        JSON.stringify({
          type: "subscribe",
          lastSequence: this.lastSequence,
        }),
      );
    });

    ws.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as WsServerMessage;
        if (msg.type === "event") {
          this.lastSequence = Math.max(this.lastSequence, msg.event.sequence);
          this.handlers.onEvent(msg.event);
        } else if (msg.type === "replay_complete") {
          this.lastSequence = Math.max(this.lastSequence, msg.lastSequence);
          this.handlers.onReplayComplete(msg.lastSequence);
        } else if (msg.type === "progress") {
          this.handlers.onProgress(msg);
        }
      } catch {
        // Ignore malformed WS message
      }
    });

    ws.addEventListener("close", (ev) => {
      if (this.closed) {
        this.handlers.onStatusChange("disconnected");
        return;
      }
      if (ev.code === 1008) {
        this.handlers.onStatusChange("disconnected");
        this.handlers.onAuthFailure?.();
        return;
      }
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    this.handlers.onStatusChange("reconnecting");
    const delay = Math.min(1000 * 2 ** this.attempt, 10_000);
    this.attempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.connect();
    }, delay);
  }

  private cleanupSocket(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  close(): void {
    this.closed = true;
    this.cleanupSocket();
    this.handlers.onStatusChange("disconnected");
  }
}
