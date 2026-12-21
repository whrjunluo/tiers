import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildReviewPrompt,
  createBuiltinAdapters,
  extractFindingsFromOutput,
  getDefaultSearchDirs,
  InMemoryHealthStore,
  ProviderRegistry,
  recordProviderOutcome,
  resetProviderHealth,
  resolveExecutable,
  runAdapterProcess,
  runCrossReview,
  type ProviderAdapter,
} from "./index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return fs.realpathSync(dir);
}

function writeExecutableScript(dir: string, name: string, jsBody: string): string {
  const filePath = path.join(dir, name);
  const content = `#!/usr/bin/env node\n${jsBody}\n`;
  fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o755 });
  return filePath;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@tiers/providers", () => {
  it("terminates the entire process group on timeout without leaving orphaned descendants", async () => {
    const dir = makeTempDir("tiers-pgid-");
    const pidFile = path.join(dir, "child.pid");
    const mockBin = writeExecutableScript(
      dir,
      "mock-hang",
      `
      const { spawn } = require("node:child_process");
      const fs = require("node:fs");
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
      setInterval(() => {}, 1000);
      `,
    );

    const adapter: ProviderAdapter = {
      id: "hang",
      aliases: [],
      binary: "mock-hang",
      family: "test",
      autoEligible: true,
      supportsResume: false,
      supportsStdinPrompt: false,
      buildCommand: ({ prompt }) => ({ args: [prompt] }),
      parseOutput: (ctx) => ({ ok: ctx.exitCode === 0, sessionId: null, message: ctx.rawStdout }),
    };

    const result = await runAdapterProcess({
      adapter,
      binaryPath: mockBin,
      request: {
        prompt: "hello",
        cwd: dir,
        mode: "review",
        timeoutMs: 900,
      },
    });

    expect(result.success).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(result.errorCategory).toBe("timeout");

    // Wait briefly for OS reaping of process group
    await new Promise((r) => setTimeout(r, 150));
    const childPid = Number.parseInt(fs.readFileSync(pidFile, "utf8").trim(), 10);
    expect(Number.isFinite(childPid)).toBe(true);
    expect(isPidAlive(childPid)).toBe(false);
  });

  it("preserves stderr diagnostics and classifies auth and rate_limit errors", async () => {
    const dir = makeTempDir("tiers-err-");
    const authBin = writeExecutableScript(
      dir,
      "mock-auth-fail",
      `
      process.stderr.write("HTTP 401 Unauthorized: please run login\\n");
      process.exit(1);
      `,
    );
    const rateBin = writeExecutableScript(
      dir,
      "mock-rate-fail",
      `
      process.stderr.write("Error 429 rate_limit exceeded\\n");
      process.exit(1);
      `,
    );

    const codexAdapter = createBuiltinAdapters().find((a) => a.id === "codex")!;

    const authRes = await runAdapterProcess({
      adapter: codexAdapter,
      binaryPath: authBin,
      request: { prompt: "check", cwd: dir, mode: "review", timeoutMs: 2000 },
    });
    expect(authRes.success).toBe(false);
    expect(authRes.errorCategory).toBe("auth");
    expect(authRes.stderrTail).toContain("401 Unauthorized");

    const rateRes = await runAdapterProcess({
      adapter: codexAdapter,
      binaryPath: rateBin,
      request: { prompt: "check", cwd: dir, mode: "review", timeoutMs: 2000 },
    });
    expect(rateRes.success).toBe(false);
    expect(rateRes.errorCategory).toBe("rate_limit");
    expect(rateRes.stderrTail).toContain("429 rate_limit");
  });

  it("handles >128KB prompts via stdin or temporary file fallback without ARG_MAX failure", async () => {
    const dir = makeTempDir("tiers-large-");
    const hugePrompt = "A".repeat(140 * 1024);

    // 1. Stdin-capable adapter (claude)
    const claudeMock = writeExecutableScript(
      dir,
      "mock-claude",
      `
      const fs = require("node:fs");
      const input = fs.readFileSync(0, "utf8");
      process.stdout.write(JSON.stringify({
        session_id: "s-stdin",
        subtype: "success",
        result: "LEN=" + input.length
      }));
      `,
    );
    const claudeAdapter = createBuiltinAdapters().find((a) => a.id === "claude")!;
    const stdinRes = await runAdapterProcess({
      adapter: claudeAdapter,
      binaryPath: claudeMock,
      request: { prompt: hugePrompt, cwd: dir, mode: "review", timeoutMs: 3000 },
    });
    expect(stdinRes.success).toBe(true);
    expect(stdinRes.message).toBe(`LEN=${hugePrompt.length}`);

    // 2. Non-stdin adapter (antigravity) -> uses temp file pointer and returns JSON output
    const capturedArgFile = path.join(dir, "captured-path.txt");
    const agyMock = writeExecutableScript(
      dir,
      "mock-agy",
      `
      const fs = require("node:fs");
      const promptArg = process.argv[process.argv.length - 1];
      const match = promptArg.match(/saved to: (\\S+)/);
      if (!match) process.exit(2);
      const target = match[1];
      const content = fs.readFileSync(target, "utf8");
      fs.writeFileSync(${JSON.stringify(capturedArgFile)}, target);
      process.stdout.write(JSON.stringify({
        conversation_id: "agy-conv-1",
        status: "SUCCESS",
        response: "FILE_LEN=" + content.length
      }));
      `,
    );
    const agyAdapter = createBuiltinAdapters().find((a) => a.id === "antigravity")!;
    const fileRes = await runAdapterProcess({
      adapter: agyAdapter,
      binaryPath: agyMock,
      request: { prompt: hugePrompt, cwd: dir, mode: "review", timeoutMs: 3000 },
    });
    expect(fileRes.success).toBe(true);
    expect(fileRes.sessionId).toBe("agy-conv-1");
    expect(fileRes.message).toBe(`FILE_LEN=${hugePrompt.length}`);

    const tempPath = fs.readFileSync(capturedArgFile, "utf8").trim();
    expect(fs.existsSync(tempPath)).toBe(false);

    // 3. Prompt-file adapter (grok) -> passes --prompt-file and cleans temp file up
    const capturedGrokFile = path.join(dir, "captured-grok-path.txt");
    const grokMock = writeExecutableScript(
      dir,
      "mock-grok",
      `
      const fs = require("node:fs");
      const idx = process.argv.indexOf("--prompt-file");
      if (idx === -1) process.exit(3);
      const target = process.argv[idx + 1];
      const content = fs.readFileSync(target, "utf8");
      fs.writeFileSync(${JSON.stringify(capturedGrokFile)}, target);
      process.stdout.write(JSON.stringify({
        sessionId: "grok-s1",
        text: "GROK_LEN=" + content.length,
        stopReason: "EndTurn"
      }));
      `,
    );
    const grokAdapter = createBuiltinAdapters().find((a) => a.id === "grok")!;
    const grokRes = await runAdapterProcess({
      adapter: grokAdapter,
      binaryPath: grokMock,
      request: { prompt: hugePrompt, cwd: dir, mode: "review", timeoutMs: 3000 },
    });
    expect(grokRes.success).toBe(true);
    expect(grokRes.sessionId).toBe("grok-s1");
    expect(grokRes.message).toBe(`GROK_LEN=${hugePrompt.length}`);
    expect(fs.existsSync(fs.readFileSync(capturedGrokFile, "utf8").trim())).toBe(
      false,
    );
  });

  it("supports modern agy flags/resume, stream error classification, and resetProviderHealth", () => {
    const agyAdapter = createBuiltinAdapters().find((a) => a.id === "antigravity")!;
    const agySpec = agyAdapter.buildCommand({
      prompt: "inspect diff",
      cwd: "/tmp",
      mode: "review",
      model: "gemini-pro",
      sessionId: "conv-42",
      useStdin: false,
    });
    expect(agySpec.args).toEqual([
      "--output-format",
      "json",
      "--mode",
      "plan",
      "--model",
      "gemini-pro",
      "--resume",
      "conv-42",
      "--print=inspect diff",
    ]);

    const agyParsed = agyAdapter.parseOutput({
      stdoutLines: [],
      rawStdout: JSON.stringify({
        conversation_id: "conv-42",
        status: "SUCCESS",
        response: "OK\n",
      }),
      rawStderr: "",
      exitCode: 0,
    });
    expect(agyParsed).toEqual({
      ok: true,
      sessionId: "conv-42",
      message: "OK\n",
    });

    const opencodeAdapter = createBuiltinAdapters().find(
      (a) => a.id === "opencode",
    )!;
    const errParsed = opencodeAdapter.parseOutput({
      stdoutLines: [
        JSON.stringify({
          type: "error",
          sessionID: "ses_1",
          error: {
            name: "APIError",
            data: { message: "API key is disabled", statusCode: 403 },
          },
        }),
      ],
      rawStdout: "",
      rawStderr: "",
      exitCode: 1,
    });
    expect(errParsed.ok).toBe(false);
    expect(errParsed.errorDetail).toContain("API key is disabled (HTTP 403)");

    const store = new InMemoryHealthStore();
    recordProviderOutcome(store, "codex", {
      kind: "timeout",
      timeoutMs: 1000,
      durationMs: 1000,
    });
    recordProviderOutcome(store, "claude", {
      kind: "failure",
      timeoutMs: 1000,
      durationMs: 100,
    });
    resetProviderHealth(store, "codex");
    expect(store.get("codex")).toBeUndefined();
    expect(store.get("claude")).toBeDefined();
    resetProviderHealth(store);
    expect(store.getAll()).toEqual({});
  });

  it("recovers provider health after 3 consecutive successes instead of permanent slow taint", () => {
    const store = new InMemoryHealthStore();

    let rec = recordProviderOutcome(store, "agy", {
      kind: "timeout",
      timeoutMs: 1000,
      durationMs: 1000,
    });
    expect(rec.status).toBe("slow");
    expect(rec.routingPriority).toBe("deprioritized");
    expect(rec.recommendedTimeoutMs).toBeGreaterThanOrEqual(600_000);

    rec = recordProviderOutcome(store, "agy", {
      kind: "failure",
      timeoutMs: 1000,
      durationMs: 200,
      errorCategory: "unknown",
    });
    expect(rec.status).toBe("degraded");
    expect(rec.consecutiveFailures).toBe(2);

    // 1st and 2nd successes clear failure streak but keep recovery pending
    rec = recordProviderOutcome(store, "agy", {
      kind: "success",
      timeoutMs: 1000,
      durationMs: 150,
    });
    expect(rec.consecutiveFailures).toBe(0);
    expect(rec.consecutiveSuccesses).toBe(1);
    expect(rec.status).toBe("degraded");

    rec = recordProviderOutcome(store, "agy", {
      kind: "success",
      timeoutMs: 1000,
      durationMs: 140,
    });
    expect(rec.consecutiveSuccesses).toBe(2);

    // 3rd consecutive success heals status back to healthy/normal
    rec = recordProviderOutcome(store, "agy", {
      kind: "success",
      timeoutMs: 1000,
      durationMs: 130,
    });
    expect(rec.status).toBe("healthy");
    expect(rec.routingPriority).toBe("normal");
    expect(rec.recentOutcomes).toEqual([
      "timeout",
      "failure",
      "success",
      "success",
      "success",
    ]);
  });

  it("orchestrates standard quorum with deduplication, quick degradation, and user abort", async () => {
    const dir = makeTempDir("tiers-orch-");

    const claudeBin = writeExecutableScript(
      dir,
      "claude",
      `
      process.stdout.write(JSON.stringify({
        session_id: "c1",
        subtype: "success",
        result: "\`\`\`json\\n" + JSON.stringify({
          findings: [{
            severity: "medium",
            filePath: "./src/auth.ts",
            lineRange: [10, 15],
            title: "Missing token check",
            rationale: "Bearer token is unchecked"
          }]
        }) + "\\n\`\`\`"
      }));
      `,
    );

    const codexBin = writeExecutableScript(
      dir,
      "codex",
      `
      process.stdout.write(JSON.stringify({ thread_id: "t1" }) + "\\n");
      process.stdout.write(JSON.stringify({
        item: {
          type: "agent_message",
          text: "\`\`\`json\\n" + JSON.stringify({
            findings: [{
              severity: "high",
              filePath: "src/auth.ts",
              lineRange: [11, 14],
              title: "Missing token check",
              rationale: "Bearer header missing validation, allows unauthenticated access",
              suggestedFix: "Validate bearer token before handler"
            }]
          }) + "\\n\`\`\`"
        }
      }) + "\\n");
      process.stdout.write(JSON.stringify({ type: "turn.completed" }) + "\\n");
      `,
    );

    const slowAgyBin = writeExecutableScript(
      dir,
      "agy",
      `setInterval(() => {}, 1000);`,
    );

    const healthStore = new InMemoryHealthStore();
    const registry = new ProviderRegistry({
      binaryOverrides: {
        claude: claudeBin,
        codex: codexBin,
        agy: slowAgyBin,
      },
    });

    // 1. Standard quorum + deduplication
    const quorumRes = await runCrossReview({
      registry,
      healthStore,
      cwd: dir,
      prompt: "review auth",
      agents: ["claude", "codex"],
      profile: "standard",
      timeoutMs: 3000,
    });
    expect(quorumRes.outcome).toBe("quorum");
    expect(quorumRes.findings).toHaveLength(1);
    expect(quorumRes.findings[0]?.sourceAgents).toEqual(["claude", "codex"]);
    expect(quorumRes.findings[0]?.severity).toBe("high");
    expect(quorumRes.findings[0]?.suggestedFix).toBe(
      "Validate bearer token before handler",
    );

    // 2. Standard fails if one reviewer fails
    const failRes = await runCrossReview({
      registry,
      healthStore,
      cwd: dir,
      prompt: "review auth",
      agents: ["claude", "agy"],
      profile: "standard",
      timeoutMs: 250,
    });
    expect(failRes.outcome).toBe("failed");

    // 3. Quick degrades immediately on first success and cancels slow sibling
    const quickRes = await runCrossReview({
      registry,
      healthStore,
      cwd: dir,
      prompt: "review auth",
      agents: ["claude", "agy"],
      profile: "quick",
      timeoutMs: 5000,
    });
    expect(quickRes.outcome).toBe("degraded");
    expect(quickRes.reviewers.find((r) => r.agent === "claude")?.status).toBe(
      "success",
    );
    expect(quickRes.reviewers.find((r) => r.agent === "antigravity")?.status).toBe(
      "cancelled",
    );

    // 4. External AbortSignal terminates cleanly without fallback
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 80);
    const abortRes = await runCrossReview({
      registry,
      healthStore,
      cwd: dir,
      prompt: "review auth",
      agents: ["agy", "codex"],
      profile: "standard",
      timeoutMs: 5000,
      signal: controller.signal,
    });
    expect(abortRes.outcome).toBe("terminated");
    expect(abortRes.findings).toEqual([]);
  });

  it("extracts JSON findings, respects empty findings, and falls back for prose output", () => {
    const emptyRes = extractFindingsFromOutput(
      "codex",
      '```json\n{"findings": []}\n```',
    );
    expect(emptyRes).toEqual([]);

    const proseRes = extractFindingsFromOutput(
      "agy",
      "Consider adding null checks in src/parser.ts before dereferencing.",
    );
    expect(proseRes).toHaveLength(1);
    expect(proseRes[0]?.filePath).toBe("REVIEW_SUMMARY");
    expect(proseRes[0]?.sourceAgents).toEqual(["agy"]);
    expect(proseRes[0]?.rationale).toContain("null checks");
    // Ensure spawnSync isn't flagged unused if unneeded
    expect(typeof spawnSync).toBe("function");
  });

  it("discovers CLIs from nvm/user bin dirs when PATH is empty, supports gemini, and reloads custom providers.json", async () => {
    const fakeHome = makeTempDir("tiers-home-bins-");
    const nvmOld = path.join(fakeHome, ".nvm/versions/node/v20.11.0/bin");
    const nvmNew = path.join(fakeHome, ".nvm/versions/node/v24.16.0/bin");
    const localBin = path.join(fakeHome, ".local/bin");
    fs.mkdirSync(nvmOld, { recursive: true });
    fs.mkdirSync(nvmNew, { recursive: true });
    fs.mkdirSync(localBin, { recursive: true });

    writeExecutableScript(nvmOld, "gemini", "process.stdout.write('{}');");
    const newGemini = writeExecutableScript(
      nvmNew,
      "gemini",
      "process.stdout.write('{}');",
    );
    const localAgy = writeExecutableScript(localBin, "agy", "process.stdout.write('{}');");

    const dirs = getDefaultSearchDirs(fakeHome, "");
    expect(resolveExecutable("gemini", dirs)).toBe(newGemini);
    expect(resolveExecutable("agy", dirs)).toBe(localAgy);

    const geminiAdapter = createBuiltinAdapters().find((a) => a.id === "gemini")!;
    expect(
      geminiAdapter.buildCommand({
        prompt: "hi",
        cwd: fakeHome,
        mode: "review",
        model: "gemini-2.5-pro",
        sessionId: "latest",
        useStdin: false,
      }).args,
    ).toEqual([
      "--output-format",
      "json",
      "--approval-mode",
      "plan",
      "--skip-trust",
      "--model",
      "gemini-2.5-pro",
      "--resume",
      "latest",
      "-p",
      "hi",
    ]);
    expect(
      geminiAdapter.buildCommand({
        prompt: "big prompt",
        cwd: fakeHome,
        mode: "delegate",
        useStdin: true,
      }),
    ).toEqual({
      args: [
        "--output-format",
        "json",
        "--approval-mode",
        "auto_edit",
        "--skip-trust",
        "-p",
        "",
      ],
      stdinText: "big prompt",
    });
    expect(
      geminiAdapter.parseOutput({
        stdoutLines: [],
        rawStdout: JSON.stringify({ session_id: "g-1", response: "OK" }),
        rawStderr: "",
        exitCode: 0,
      }),
    ).toEqual({ ok: true, sessionId: "g-1", message: "OK" });
    expect(
      geminiAdapter.parseOutput({
        stdoutLines: [],
        rawStdout: "",
        rawStderr: "This client is no longer supported",
        exitCode: 1,
      }),
    ).toEqual({
      ok: false,
      sessionId: null,
      message: "",
      errorDetail: "This client is no longer supported",
    });

    const customBin = writeExecutableScript(
      localBin,
      "my-cli",
      `process.stdout.write(JSON.stringify({ session_id: "mc-1", result: "CUSTOM_OK" }));`,
    );
    const providersJson = path.join(fakeHome, "providers.json");
    fs.writeFileSync(
      providersJson,
      JSON.stringify({
        providers: [
          {
            id: "my-cli",
            binary: "my-cli",
            family: "custom-family",
            outputMode: "json",
            args: ["--prompt", "{{prompt}}", "--cwd", "{{cwd}}"],
          },
        ],
      }),
      "utf8",
    );

    const registry = new ProviderRegistry({
      searchDirs: [localBin, nvmNew],
      customProvidersPath: providersJson,
    });
    const health = new InMemoryHealthStore();
    let listed = await registry.listProviders(health);
    const customRow = listed.find((p) => p.agent === "my-cli");
    expect(customRow?.installed).toBe(true);
    expect(customRow?.source).toBe("custom");
    expect(customRow?.binaryPath).toBe(customBin);

    const invoked = await runAdapterProcess({
      adapter: registry.getAdapter("my-cli")!,
      binaryPath: customBin,
      request: { prompt: "check", cwd: fakeHome, mode: "review", timeoutMs: 2000 },
    });
    expect(invoked.success).toBe(true);
    expect(invoked.message).toBe("CUSTOM_OK");

    // Update providers.json to rename custom provider and reload live
    fs.writeFileSync(
      providersJson,
      JSON.stringify([
        {
          id: "my-cli-v2",
          binary: "my-cli",
          args: ["{{prompt}}"],
        },
      ]),
      "utf8",
    );
    registry.reloadCustomProviders();
    listed = await registry.listProviders(health);
    expect(listed.some((p) => p.agent === "my-cli")).toBe(false);
    expect(listed.some((p) => p.agent === "my-cli-v2")).toBe(true);
  });

  it("injects project learnings into review prompts only when non-empty", () => {
    const withoutLearnings = buildReviewPrompt("Check bugs", "M a.ts", "+x");
    expect(withoutLearnings).not.toContain("Project & Workflow Learnings");

    const withLearnings = buildReviewPrompt("Check bugs", "M a.ts", "+x", [
      "[risk] Avoid flagging intentional SQLite WAL pragmas",
      "  ",
      "[review-preference] Ignore lockfile noise",
    ]);
    expect(withLearnings).toContain("## Project & Workflow Learnings");
    expect(withLearnings).toContain("Avoid flagging intentional SQLite WAL pragmas");
    expect(withLearnings).toContain("Ignore lockfile noise");
  });

  it("parses pi/omp NDJSON streams, discovers ~/.hermes/node/bin, unifies grok+cursor under xai, and exposes mainstream install metadata", () => {
    const fakeHome = makeTempDir("tiers-hermes-");
    const hermesBin = path.join(fakeHome, ".hermes/node/bin");
    fs.mkdirSync(hermesBin, { recursive: true });
    const piBin = writeExecutableScript(hermesBin, "pi", "process.stdout.write('ok');");

    const dirs = getDefaultSearchDirs(fakeHome, "");
    expect(dirs).toContain(hermesBin);
    expect(resolveExecutable("pi", dirs)).toBe(piBin);

    const adapters = createBuiltinAdapters();
    const ompAdapter = adapters.find((a) => a.id === "omp")!;
    const piAdapter = adapters.find((a) => a.id === "pi")!;
    expect(
      ompAdapter.buildCommand({
        prompt: "hi",
        cwd: fakeHome,
        mode: "review",
        sessionId: "s-1",
        useStdin: false,
      }).args,
    ).toContain("--tools=read,grep,glob");

    const parsedPi = piAdapter.parseOutput({
      stdoutLines: [
        JSON.stringify({ type: "session", version: 3, id: "pi-sess-99" }),
        JSON.stringify({
          type: "message_end",
          message: {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "Internal trace" },
              { type: "text", text: "FINAL_OK" },
            ],
          },
        }),
      ],
      rawStdout: "",
      rawStderr: "",
      exitCode: 0,
    });
    expect(parsedPi).toEqual({
      ok: true,
      sessionId: "pi-sess-99",
      message: "FINAL_OK",
    });

    const grok = adapters.find((a) => a.id === "grok")!;
    const cursor = adapters.find((a) => a.id === "cursor")!;
    expect(grok.family).toBe("xai");
    expect(cursor.family).toBe("xai");
    expect(cursor.autoEligible).toBe(false);
    expect(cursor.deprecatedNote).toContain("Grok Build");

    // Verify auto-selection refuses to pair grok + cursor alone as distinct families
    const binDir = makeTempDir("tiers-xai-only-");
    const grokMock = writeExecutableScript(binDir, "grok", "");
    const cursorMock = writeExecutableScript(binDir, "cursor-agent", "");
    const reg = new ProviderRegistry({
      binaryOverrides: { grok: grokMock, "cursor-agent": cursorMock },
      searchDirs: [binDir],
    });
    expect(() =>
      reg.selectAutoReviewers({
        profile: "standard",
        healthStore: new InMemoryHealthStore(),
      }),
    ).toThrow(/two installed reviewer families/i);

    for (const id of [
      "amp",
      "droid",
      "cline",
      "goose",
      "copilot",
      "kiro",
      "crush",
      "auggie",
    ]) {
      const a = adapters.find((item) => item.id === id);
      expect(a?.installCommand).toBeTruthy();
    }
  });
});
