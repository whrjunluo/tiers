import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { ProviderInfo } from "@tiers/contracts";
import {
  getDefaultSearchDirs,
  loadCustomAdapters,
  resolveExecutable,
} from "./discovery.js";
import {
  defaultHealthRecord,
  effectiveTimeoutMs,
  type HealthStore,
} from "./health.js";
import type { ProviderAdapter, ProviderParseContext } from "./types.js";

const execFileAsync = promisify(execFile);

function parseStreamJsonLines(
  lines: string[],
  extract: (record: Record<string, unknown>) => {
    sid?: string;
    chunk?: string;
  },
): { sessionId: string | null; message: string } {
  let sessionId: string | null = null;
  let message = "";
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      const got = extract(parsed);
      if (got.sid) sessionId = got.sid;
      if (got.chunk) message += got.chunk;
    } catch {
      // Ignore non-JSON lines
    }
  }
  return { sessionId, message };
}

function parseCodexOutput(ctx: ProviderParseContext) {
  const { sessionId, message } = parseStreamJsonLines(ctx.stdoutLines, (d) => {
    const item = (d.item ?? {}) as Record<string, unknown>;
    const chunk =
      item.type === "agent_message" && typeof item.text === "string"
        ? item.text
        : undefined;
    const sid = typeof d.thread_id === "string" ? d.thread_id : undefined;
    return { sid, chunk };
  });
  if (!sessionId || !message.trim()) {
    return {
      ok: false,
      sessionId,
      message: "",
      errorDetail:
        ctx.rawStderr.trim() ||
        `codex: missing session id or empty reply (lines=${ctx.stdoutLines.length})`,
    };
  }
  return { ok: true, sessionId, message };
}

function parseClaudeOutput(ctx: ProviderParseContext) {
  const raw = ctx.rawStdout.trim();
  if (!raw) {
    return {
      ok: false,
      sessionId: null,
      message: "",
      errorDetail: ctx.rawStderr.trim() || "empty output from claude",
    };
  }
  try {
    const d = JSON.parse(raw) as Record<string, unknown>;
    const sessionId =
      typeof d.session_id === "string" ? d.session_id : null;
    const message = typeof d.result === "string" ? d.result : "";
    const bad =
      Boolean(d.is_error) ||
      (d.subtype !== undefined && d.subtype !== "success");
    if (bad || !message.trim() || ctx.exitCode !== 0) {
      return {
        ok: false,
        sessionId,
        message: "",
        errorDetail:
          ctx.rawStderr.trim() ||
          (typeof d.result === "string" && d.result) ||
          "claude reported error",
      };
    }
    return { ok: true, sessionId, message };
  } catch {
    return {
      ok: false,
      sessionId: null,
      message: "",
      errorDetail: `could not parse claude JSON: ${raw.slice(0, 400)}`,
    };
  }
}

function parseCursorOutput(ctx: ProviderParseContext) {
  const raw = ctx.rawStdout.trim();
  if (!raw) {
    return {
      ok: false,
      sessionId: null,
      message: "",
      errorDetail: ctx.rawStderr.trim() || "empty output from cursor",
    };
  }
  try {
    const d = JSON.parse(raw) as Record<string, unknown>;
    const sessionId =
      typeof d.session_id === "string" ? d.session_id : null;
    const message = typeof d.result === "string" ? d.result : "";
    const bad =
      Boolean(d.is_error) ||
      (d.subtype !== undefined && d.subtype !== "success");
    if (bad || !message.trim() || !sessionId) {
      return {
        ok: false,
        sessionId,
        message: "",
        errorDetail: ctx.rawStderr.trim() || "cursor reported no clean result",
      };
    }
    return { ok: true, sessionId, message };
  } catch {
    return {
      ok: false,
      sessionId: null,
      message: "",
      errorDetail: `could not parse cursor JSON: ${raw.slice(0, 400)}`,
    };
  }
}

function parseGrokOutput(ctx: ProviderParseContext) {
  const raw = ctx.rawStdout.trim();
  if (!raw) {
    return {
      ok: false,
      sessionId: null,
      message: "",
      errorDetail: ctx.rawStderr.trim() || "empty output from grok",
    };
  }
  try {
    const d = JSON.parse(raw) as Record<string, unknown>;
    if (d.type === "error") {
      return {
        ok: false,
        sessionId: null,
        message: "",
        errorDetail:
          (typeof d.message === "string" && d.message.trim()) ||
          ctx.rawStderr.trim() ||
          "grok reported error",
      };
    }
    const sessionId =
      typeof d.sessionId === "string"
        ? d.sessionId
        : typeof d.session_id === "string"
          ? d.session_id
          : null;
    const message =
      typeof d.text === "string"
        ? d.text
        : typeof d.result === "string"
          ? d.result
          : "";
    const stopReason = d.stopReason;
    const validStops = new Set([undefined, null, "", "EndTurn", "Stop", "stop", "end_turn"]);
    if (
      !validStops.has(stopReason as string | null | undefined) ||
      !message.trim() ||
      !sessionId
    ) {
      return {
        ok: false,
        sessionId,
        message: "",
        errorDetail: ctx.rawStderr.trim() || "grok reported no clean result",
      };
    }
    return { ok: true, sessionId, message };
  } catch {
    return {
      ok: false,
      sessionId: null,
      message: "",
      errorDetail: `could not parse grok JSON: ${raw.slice(0, 400)}`,
    };
  }
}

function parseAgyOutput(ctx: ProviderParseContext) {
  const raw = ctx.rawStdout.trim();
  if (!raw) {
    return {
      ok: false,
      sessionId: null,
      message: "",
      errorDetail: ctx.rawStderr.trim() || "empty output from antigravity",
    };
  }
  try {
    const d = JSON.parse(raw) as Record<string, unknown>;
    const sessionId =
      typeof d.conversation_id === "string"
        ? d.conversation_id
        : typeof d.session_id === "string"
          ? d.session_id
          : null;
    const message =
      typeof d.response === "string"
        ? d.response
        : typeof d.result === "string"
          ? d.result
          : "";
    const status = typeof d.status === "string" ? d.status : undefined;
    const bad =
      Boolean(d.is_error) ||
      (status !== undefined && status.toUpperCase() !== "SUCCESS");
    if (bad || !message.trim() || ctx.exitCode !== 0) {
      return {
        ok: false,
        sessionId,
        message: "",
        errorDetail:
          ctx.rawStderr.trim() ||
          (typeof d.error === "string" && d.error) ||
          (typeof d.message === "string" && d.message) ||
          (message.trim() || `antigravity failed (exitCode=${String(ctx.exitCode)})`),
      };
    }
    return { ok: true, sessionId, message };
  } catch {
    return {
      ok: false,
      sessionId: null,
      message: "",
      errorDetail:
        ctx.rawStderr.trim() || `could not parse antigravity JSON: ${raw.slice(0, 400)}`,
    };
  }
}

function extractStreamErrorDetail(d: Record<string, unknown>): string | null {
  if (d.type !== "error") return null;
  if (typeof d.message === "string" && d.message.trim()) {
    return d.message.trim();
  }
  const errObj =
    d.error && typeof d.error === "object"
      ? (d.error as Record<string, unknown>)
      : null;
  if (!errObj) return "provider stream error";
  const data =
    errObj.data && typeof errObj.data === "object"
      ? (errObj.data as Record<string, unknown>)
      : null;
  const msg =
    (data && typeof data.message === "string" && data.message.trim()) ||
    (typeof errObj.message === "string" && errObj.message.trim()) ||
    (typeof errObj.name === "string" && errObj.name.trim()) ||
    "provider stream error";
  const status =
    data && typeof data.statusCode === "number" ? ` (HTTP ${data.statusCode})` : "";
  return `${msg}${status}`;
}

function parseMimoOutput(ctx: ProviderParseContext) {
  const parts = new Map<string, string>();
  const order: string[] = [];
  let sessionId: string | null = null;
  let streamError: string | null = null;
  for (const line of ctx.stdoutLines) {
    try {
      const d = JSON.parse(line) as Record<string, unknown>;
      if (typeof d.sessionID === "string") sessionId = d.sessionID;
      const err = extractStreamErrorDetail(d);
      if (err) streamError = err;
      if (d.type === "text") {
        const part = (d.part ?? {}) as Record<string, unknown>;
        const pid = typeof part.id === "string" ? part.id : "";
        if (!parts.has(pid)) order.push(pid);
        parts.set(pid, typeof part.text === "string" ? part.text : "");
      }
    } catch {
      // Ignore non-JSON lines
    }
  }
  const message = order.map((id) => parts.get(id) ?? "").join("");
  if (streamError || !sessionId || !message.trim()) {
    return {
      ok: false,
      sessionId,
      message: "",
      errorDetail:
        streamError || ctx.rawStderr.trim() || "missing session id or empty reply",
    };
  }
  return { ok: true, sessionId, message };
}

function parseGeminiStreamOutput(ctx: ProviderParseContext) {
  const { sessionId, message } = parseStreamJsonLines(ctx.stdoutLines, (d) => ({
    sid: typeof d.session_id === "string" ? d.session_id : undefined,
    chunk:
      d.role === "assistant" && typeof d.content === "string"
        ? d.content
        : undefined,
  }));
  if (!sessionId || !message.trim()) {
    return {
      ok: false,
      sessionId,
      message: "",
      errorDetail: ctx.rawStderr.trim() || "missing session id or empty reply",
    };
  }
  return { ok: true, sessionId, message };
}

function parseGeminiCliOutput(ctx: ProviderParseContext) {
  const raw = ctx.rawStdout.trim();
  if (!raw) {
    return {
      ok: false,
      sessionId: null,
      message: "",
      errorDetail:
        ctx.rawStderr.trim() ||
        `gemini failed (exitCode=${String(ctx.exitCode)})`,
    };
  }
  try {
    const d = JSON.parse(raw) as Record<string, unknown>;
    const sessionId =
      typeof d.session_id === "string"
        ? d.session_id
        : typeof d.sessionId === "string"
          ? d.sessionId
          : null;
    const message =
      typeof d.response === "string"
        ? d.response
        : typeof d.text === "string"
          ? d.text
          : typeof d.result === "string"
            ? d.result
            : "";
    const errObj =
      d.error && typeof d.error === "object"
        ? (d.error as Record<string, unknown>)
        : null;
    const errMsg =
      (typeof d.error === "string" && d.error) ||
      (errObj && typeof errObj.message === "string" && errObj.message) ||
      undefined;
    if (ctx.exitCode !== 0 || errMsg || !message.trim()) {
      return {
        ok: false,
        sessionId,
        message: "",
        errorDetail:
          errMsg ||
          ctx.rawStderr.trim() ||
          `gemini failed (exitCode=${String(ctx.exitCode)})`,
      };
    }
    return { ok: true, sessionId, message };
  } catch {
    if (ctx.exitCode === 0 && raw) {
      return { ok: true, sessionId: null, message: raw };
    }
    return {
      ok: false,
      sessionId: null,
      message: "",
      errorDetail:
        ctx.rawStderr.trim() || `could not parse gemini JSON: ${raw.slice(0, 400)}`,
    };
  }
}

export function createBuiltinAdapters(): ProviderAdapter[] {
  return [
    {
      id: "claude",
      aliases: [],
      binary: "claude",
      family: "anthropic",
      autoEligible: true,
      supportsResume: true,
      supportsStdinPrompt: true,
      buildCommand: ({ prompt, mode, model, sessionId, useStdin }) => {
        const args = [
          "-p",
          "--output-format",
          "json",
          "--permission-mode",
          mode === "review" ? "plan" : "acceptEdits",
        ];
        if (model) args.push("--model", model);
        if (sessionId) args.push("--resume", sessionId);
        if (!useStdin) args.push(prompt);
        return { args, stdinText: useStdin ? prompt : undefined };
      },
      parseOutput: parseClaudeOutput,
    },
    {
      id: "codex",
      aliases: [],
      binary: "codex",
      family: "openai",
      autoEligible: true,
      supportsResume: true,
      supportsStdinPrompt: true,
      buildCommand: ({ prompt, cwd, mode, model, sessionId, useStdin }) => {
        const sandbox = mode === "delegate" ? "workspace-write" : "read-only";
        const args = [
          "exec",
          "--json",
          "--skip-git-repo-check",
          "--sandbox",
          sandbox,
          "-c",
          'approval_policy="never"',
          "--cd",
          cwd,
        ];
        if (model) args.push("--model", model);
        if (sessionId) args.push("resume", sessionId);
        if (useStdin) {
          args.push("-");
        } else {
          args.push("--", prompt);
        }
        return {
          args,
          stdinText: useStdin ? prompt : undefined,
          streaming: true,
          sentinelType: "turn.completed",
        };
      },
      parseOutput: parseCodexOutput,
    },
    {
      id: "antigravity",
      aliases: ["agy"],
      binary: "agy",
      family: "google",
      autoEligible: true,
      supportsResume: true,
      supportsStdinPrompt: false,
      buildCommand: ({ prompt, mode, model, sessionId }) => {
        const args = [
          "--output-format",
          "json",
          "--mode",
          mode === "review" ? "plan" : "auto",
        ];
        if (model) args.push("--model", model);
        if (sessionId) args.push("--resume", sessionId);
        args.push(`--print=${prompt}`);
        return { args };
      },
      parseOutput: parseAgyOutput,
    },
    {
      id: "cursor",
      aliases: ["cursor-agent"],
      binary: "cursor-agent",
      family: "cursor",
      autoEligible: true,
      supportsResume: true,
      supportsStdinPrompt: false,
      buildCommand: ({ prompt, mode, model, sessionId }) => {
        const args = ["-p", "--output-format", "json", "--trust"];
        if (mode === "review") {
          args.push("--mode", "ask", "--sandbox", "enabled");
        } else {
          args.push("--force");
        }
        if (model) args.push("--model", model);
        if (sessionId) args.push("--resume", sessionId);
        args.push(prompt);
        return { args };
      },
      parseOutput: parseCursorOutput,
    },
    {
      id: "grok",
      aliases: [],
      binary: "grok",
      family: "xai",
      autoEligible: true,
      supportsResume: true,
      supportsStdinPrompt: false,
      supportsPromptFile: true,
      buildCommand: ({ prompt, promptFilePath, cwd, mode, model, sessionId }) => {
        const perm = mode === "review" ? "plan" : "default";
        const args = promptFilePath
          ? ["--prompt-file", promptFilePath]
          : ["-p", prompt];
        args.push("--output-format", "json", "--cwd", cwd, "--permission-mode", perm);
        if (mode === "review") {
          args.push("--no-memory", "--no-subagents");
        }
        if (model) args.push("--model", model);
        if (sessionId) args.push("--resume", sessionId);
        return { args };
      },
      parseOutput: parseGrokOutput,
    },
    {
      id: "mimo",
      aliases: [],
      binary: "mimo",
      family: "xiaomi",
      autoEligible: true,
      supportsResume: true,
      supportsStdinPrompt: false,
      buildCommand: ({ prompt, cwd, model, sessionId }) => {
        const args = ["run", "--format", "json", "--dir", cwd];
        if (model) args.push("--model", model);
        if (sessionId) args.push("--session", sessionId);
        args.push(prompt);
        return { args, streaming: true };
      },
      parseOutput: parseMimoOutput,
    },
    {
      id: "opencode",
      aliases: [],
      binary: "opencode",
      family: "configurable",
      autoEligible: false,
      supportsResume: true,
      supportsStdinPrompt: false,
      buildCommand: ({ prompt, cwd, model, sessionId }) => {
        const args = ["run", "--format", "json", "--dir", cwd];
        if (model) args.push("--model", model);
        if (sessionId) args.push("--session", sessionId);
        args.push(prompt);
        return { args, streaming: true };
      },
      parseOutput: parseMimoOutput,
    },
    {
      id: "kimi",
      aliases: [],
      binary: "kimi",
      family: "configurable",
      autoEligible: false,
      supportsResume: true,
      supportsStdinPrompt: false,
      probeReviewCapability: async (binaryPath) => {
        try {
          const res = await execFileAsync(binaryPath, ["--help"], {
            timeout: 5000,
            env: { ...process.env, KIMI_CODE_EXPERIMENTAL_FLAG: "1" },
            encoding: "utf8",
          });
          return `${res.stdout}\n${res.stderr}`.includes("--agent-file");
        } catch {
          return false;
        }
      },
      buildCommand: ({ prompt, mode, model, sessionId }) => {
        const args = ["--prompt", prompt, "--output-format", "stream-json"];
        const env: Record<string, string> = {};
        if (mode === "review") {
          env.KIMI_CODE_EXPERIMENTAL_FLAG = "1";
          const cwdCandidate = path.resolve(
            process.cwd(),
            "assets/kimi-readonly-reviewer.md",
          );
          const moduleDir = path.dirname(fileURLToPath(import.meta.url));
          const repoAssetCandidate = path.resolve(
            moduleDir,
            "../../../../assets/kimi-readonly-reviewer.md",
          );
          const assetPath = fs.existsSync(cwdCandidate)
            ? cwdCandidate
            : fs.existsSync(repoAssetCandidate)
              ? repoAssetCandidate
              : null;
          if (assetPath) {
            args.push("--agent-file", assetPath);
          }
        }
        if (model) args.push("--model", model);
        if (sessionId) args.push("--session", sessionId);
        return { args, env, streaming: true };
      },
      parseOutput: parseGeminiStreamOutput,
    },
    {
      id: "gemini",
      aliases: ["gemini-cli"],
      binary: "gemini",
      family: "google",
      autoEligible: false,
      supportsResume: true,
      supportsStdinPrompt: true,
      buildCommand: ({ prompt, mode, model, sessionId, useStdin }) => {
        const args = [
          "--output-format",
          "json",
          "--approval-mode",
          mode === "review" ? "plan" : "auto_edit",
          "--skip-trust",
        ];
        if (model) args.push("--model", model);
        if (sessionId) args.push("--resume", sessionId);
        if (useStdin) {
          args.push("-p", "");
          return { args, stdinText: prompt };
        }
        args.push("-p", prompt);
        return { args };
      },
      parseOutput: parseGeminiCliOutput,
    },
    {
      id: "qwen",
      aliases: ["qwen-code"],
      binary: "qwen",
      family: "alibaba",
      autoEligible: false,
      supportsResume: true,
      supportsStdinPrompt: false,
      buildCommand: ({ prompt, mode, model, sessionId }) => {
        const args = [
          "-p",
          prompt,
          "--output-format",
          "json",
          "--approval-mode",
          mode === "review" ? "plan" : "auto-edit",
        ];
        if (model) args.push("--model", model);
        if (sessionId) args.push("--resume", sessionId);
        return { args };
      },
      parseOutput: parseGeminiCliOutput,
    },
    {
      id: "aider",
      aliases: [],
      binary: "aider",
      family: "configurable",
      autoEligible: false,
      supportsResume: false,
      supportsStdinPrompt: false,
      buildCommand: ({ prompt, model }) => {
        const args = ["--no-auto-commits", "--yes", "--message", prompt];
        if (model) args.push("--model", model);
        return { args };
      },
      parseOutput: (ctx) => {
        const out = ctx.rawStdout.trim();
        if (ctx.exitCode !== 0 || !out) {
          return {
            ok: false,
            sessionId: null,
            message: "",
            errorDetail:
              ctx.rawStderr.trim() ||
              out ||
              `aider failed (exitCode=${String(ctx.exitCode)})`,
          };
        }
        return { ok: true, sessionId: null, message: out };
      },
    },
  ];
}

const PRIORITY_RANK: Record<string, number> = { normal: 0, deprioritized: 1 };
const HEALTH_RANK: Record<string, number> = {
  healthy: 0,
  unknown: 1,
  slow: 2,
  degraded: 3,
};

export interface ProviderRegistryOptions {
  adapters?: ProviderAdapter[];
  binaryOverrides?: Record<string, string>;
  searchDirs?: string[];
  homeDir?: string;
  customProvidersPath?: string;
}

export class ProviderRegistry {
  private readonly adapters = new Map<string, ProviderAdapter>();
  private readonly aliases = new Map<string, string>();
  private readonly binaryOverrides: Record<string, string>;
  private readonly explicitSearchDirs?: string[];
  private readonly homeDir?: string;
  private readonly customProvidersPath?: string;
  private readonly probeCache = new Map<string, boolean>();

  constructor(options: ProviderRegistryOptions = {}) {
    this.binaryOverrides = options.binaryOverrides ?? {};
    this.explicitSearchDirs = options.searchDirs;
    this.homeDir = options.homeDir;
    this.customProvidersPath = options.customProvidersPath;
    const list = options.adapters ?? createBuiltinAdapters();
    for (const adapter of list) {
      this.register(adapter);
    }
    if (!options.adapters && this.customProvidersPath) {
      this.reloadCustomProviders();
    }
  }

  register(adapter: ProviderAdapter): void {
    this.adapters.set(adapter.id, adapter);
    for (const alias of adapter.aliases) {
      this.aliases.set(alias, adapter.id);
    }
  }

  reloadCustomProviders(): void {
    this.probeCache.clear();
    if (!this.customProvidersPath) return;

    for (const [id, adapter] of this.adapters.entries()) {
      if (adapter.source === "custom") {
        this.adapters.delete(id);
        for (const [alias, target] of this.aliases.entries()) {
          if (target === id) this.aliases.delete(alias);
        }
      }
    }

    for (const custom of loadCustomAdapters(this.customProvidersPath)) {
      this.register(custom);
    }
  }

  resolveName(name: string): string {
    return this.aliases.get(name) ?? name;
  }

  getAdapter(name: string): ProviderAdapter | undefined {
    return this.adapters.get(this.resolveName(name));
  }

  getAllAdapters(): ProviderAdapter[] {
    return Array.from(this.adapters.values());
  }

  private getSearchDirs(): string[] {
    return this.explicitSearchDirs ?? getDefaultSearchDirs(this.homeDir);
  }

  findBinary(adapter: ProviderAdapter): string | null {
    const dirs = this.getSearchDirs();
    const override =
      this.binaryOverrides[adapter.id] ?? this.binaryOverrides[adapter.binary];
    if (override) {
      return resolveExecutable(override, dirs);
    }
    return resolveExecutable(adapter.binary, dirs);
  }

  async listProviders(healthStore: HealthStore): Promise<ProviderInfo[]> {
    const rows: ProviderInfo[] = [];
    for (const adapter of this.adapters.values()) {
      const binaryPath = this.findBinary(adapter);
      const installed = Boolean(binaryPath);
      let reviewCapable = false;
      if (installed && binaryPath) {
        if (!adapter.probeReviewCapability) {
          reviewCapable = true;
        } else {
          const cacheKey = `${adapter.id}:${binaryPath}`;
          if (this.probeCache.has(cacheKey)) {
            reviewCapable = this.probeCache.get(cacheKey) ?? false;
          } else {
            reviewCapable = await adapter.probeReviewCapability(binaryPath);
            this.probeCache.set(cacheKey, reviewCapable);
          }
        }
      }
      const health = healthStore.get(adapter.id) ?? defaultHealthRecord(adapter.id);
      rows.push({
        agent: adapter.id,
        aliases: [...adapter.aliases],
        binary: adapter.binary,
        family: adapter.family,
        source: adapter.source ?? "builtin",
        installed,
        binaryPath,
        reviewCapable,
        autoEligible: adapter.autoEligible,
        supportsResume: adapter.supportsResume,
        supportsStdinPrompt: adapter.supportsStdinPrompt,
        health,
      });
    }
    return rows;
  }

  selectAutoReviewers(params: {
    orchestratorFamily?: string;
    profile: "standard" | "quick";
    healthStore: HealthStore;
  }): string[] {
    const candidates: Array<{
      agent: string;
      family: string;
      priorityRank: number;
      healthRank: number;
      timeoutMs: number;
      lastDurationMs: number;
    }> = [];

    for (const adapter of this.adapters.values()) {
      if (!adapter.autoEligible) continue;
      if (adapter.family === "configurable") continue;
      if (
        params.orchestratorFamily &&
        adapter.family === params.orchestratorFamily
      ) {
        continue;
      }
      if (!this.findBinary(adapter)) continue;
      const health =
        params.healthStore.get(adapter.id) ?? defaultHealthRecord(adapter.id);
      candidates.push({
        agent: adapter.id,
        family: adapter.family,
        priorityRank: PRIORITY_RANK[health.routingPriority] ?? 99,
        healthRank: HEALTH_RANK[health.status] ?? 99,
        timeoutMs: effectiveTimeoutMs(health, undefined, params.profile),
        lastDurationMs: health.lastDurationMs ?? Number.POSITIVE_INFINITY,
      });
    }

    candidates.sort(
      (a, b) =>
        a.priorityRank - b.priorityRank ||
        a.healthRank - b.healthRank ||
        a.timeoutMs - b.timeoutMs ||
        a.lastDurationMs - b.lastDurationMs ||
        a.agent.localeCompare(b.agent),
    );

    const first = candidates[0];
    if (!first) {
      throw new Error("auto cross-review requires two installed reviewer families");
    }
    const second = candidates.find((c) => c.family !== first.family);
    if (!second) {
      throw new Error("auto cross-review requires two installed reviewer families");
    }
    return [first.agent, second.agent];
  }
}
