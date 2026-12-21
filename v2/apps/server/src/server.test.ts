import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { DomainRuleError } from "@tiers/core";
import { ProviderRegistry } from "@tiers/providers";
import {
  ControlPlaneService,
  createMcpServer,
  SqliteEventStore,
  SqliteHealthStore,
  startHttpServer,
} from "./index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return fs.realpathSync(dir);
}

function makeTempGitRepo(): string {
  const dir = makeTempDir("tiers-srv-repo-");
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "config", "user.email", "test@example.invalid"]);
  execFileSync("git", ["-C", dir, "config", "user.name", "Test User"]);
  fs.writeFileSync(path.join(dir, "index.ts"), "export const v = 1;\n", "utf8");
  execFileSync("git", ["-C", dir, "add", "index.ts"]);
  execFileSync("git", ["-C", dir, "commit", "-q", "-m", "initial"]);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@tiers/server control plane", () => {
  it("persists events atomically in SQLite, guarantees commandId idempotency, and replays across reopen", () => {
    const dataDir = makeTempDir("tiers-db-");
    const dbPath = path.join(dataDir, "state.sqlite");

    const store1 = new SqliteEventStore(dbPath);
    const ev1 = store1.dispatch({
      commandId: "cmd-reg-1",
      type: "project.register",
      projectId: "proj-a",
      name: "alpha",
      repoRoot: "/tmp/alpha",
    });
    const ev2 = store1.dispatch({
      commandId: "cmd-reg-1",
      type: "project.register",
      projectId: "proj-a",
      name: "alpha",
      repoRoot: "/tmp/alpha",
    });

    expect(ev1).toHaveLength(1);
    expect(ev2).toEqual(ev1);
    expect(store1.replayEvents(0)).toHaveLength(1);
    store1.close();

    const store2 = new SqliteEventStore(dbPath);
    expect(store2.listProjects()).toHaveLength(1);
    expect(store2.getState().lastSequence).toBe(1);
    store2.close();
  });

  it("enforces stale verification invalidation and rollback on a real git repo", async () => {
    const repo = makeTempGitRepo();
    const store = new SqliteEventStore(":memory:");
    const cp = new ControlPlaneService(store);

    const slice = await cp.upsertSlice({
      repoRoot: repo,
      title: "Fix export",
      goal: "Ensure deterministic exit",
      riskProfile: "standard",
    });

    fs.writeFileSync(path.join(repo, "index.ts"), "export const v = 2;\n", "utf8");
    const cp1 = await cp.createCheckpoint({
      sliceId: slice.id,
      label: "edit v2",
    });

    const verification = await cp.runVerification({
      sliceId: slice.id,
      kind: "test",
      command: "node -e 'process.exit(0)'",
    });
    expect(verification.passed).toBe(true);
    expect(verification.exitCode).toBe(0);
    expect(verification.observedBy).toBe("server");

    // Mutate file after verification -> status becomes stale & complete fails
    fs.writeFileSync(path.join(repo, "index.ts"), "export const v = 3;\n", "utf8");
    const staleStatus = await cp.getSliceStatus({ sliceId: slice.id });
    expect(staleStatus.verifications[0]?.isStale).toBe(true);
    expect(staleStatus.canComplete).toBe(false);

    await expect(cp.completeSlice({ sliceId: slice.id })).rejects.toThrow(
      DomainRuleError,
    );

    // Rollback back to cp1 restores v = 2 and matches verification treeSha again
    const rb = await cp.rollback(slice.id, cp1.id);
    expect(rb.restoredTreeSha).toBe(cp1.treeSha);
    expect(fs.readFileSync(path.join(repo, "index.ts"), "utf8")).toBe(
      "export const v = 2;\n",
    );

    const reVerified = await cp.runVerification({
      sliceId: slice.id,
      kind: "test",
      command: "node -e 'console.log(\"ok\")'",
    });
    expect(reVerified.passed).toBe(true);
    expect(reVerified.logTail).toContain("ok");

    const completed = await cp.completeSlice({
      sliceId: slice.id,
      residualRisks: "none",
    });
    expect(completed.status).toBe("completed");
    store.close();
  });

  it("enforces bearer auth on HTTP/WS and streams replay + live events", async () => {
    const repo = makeTempGitRepo();
    const store = new SqliteEventStore(":memory:");
    const controlPlane = new ControlPlaneService(store, {
      reviewExecutor: async () => ({
        outcome: "quorum",
        reviewers: [
          { agent: "codex", family: "openai", status: "success", durationMs: 10 },
          { agent: "agy", family: "google", status: "success", durationMs: 12 },
        ],
        findings: [
          {
            sourceAgents: ["codex", "agy"],
            severity: "high",
            filePath: "index.ts",
            lineRange: [1, 1],
            title: "Check boundary",
            rationale: "Needs validation",
          },
        ],
      }),
    });

    const token = "test-secret-token-0123456789abcdef";
    const running = await startHttpServer(controlPlane, {
      token,
      host: "127.0.0.1",
      port: 0,
    });

    try {
      const healthRes = await fetch(`${running.url}/api/v1/health`);
      expect(healthRes.status).toBe(200);

      const unauthRes = await fetch(`${running.url}/api/v1/slices`);
      expect(unauthRes.status).toBe(401);

      const createRes = await fetch(`${running.url}/api/v1/slices`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          repoRoot: repo,
          title: "HTTP slice",
          goal: "Test HTTP and WS",
          riskProfile: "strict",
        }),
      });
      expect(createRes.status).toBe(201);
      const { slice } = (await createRes.json()) as { slice: { id: string } };

      // Connect WS and subscribe from sequence 0
      const receivedTypes: string[] = [];
      const ws = new WebSocket(`${running.wsUrl}?token=${token}`);
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => {
          ws.send(JSON.stringify({ type: "subscribe", lastSequence: 0 }));
        });
        ws.on("message", (raw) => {
          const msg = JSON.parse(raw.toString("utf8")) as {
            type: string;
            event?: { type: string };
          };
          if (msg.type === "event" && msg.event) {
            receivedTypes.push(msg.event.type);
          } else if (msg.type === "replay_complete") {
            resolve();
          }
        });
        ws.once("error", reject);
      });

      expect(receivedTypes).toContain("project.registered");
      expect(receivedTypes).toContain("slice.upserted");

      // Trigger live checkpoint + review via HTTP and confirm WS receives live events
      const livePromise = new Promise<void>((resolve) => {
        ws.on("message", (raw) => {
          const msg = JSON.parse(raw.toString("utf8")) as {
            type: string;
            event?: { type: string };
          };
          if (msg.type === "event" && msg.event) {
            receivedTypes.push(msg.event.type);
            if (msg.event.type === "review.finished") {
              resolve();
            }
          }
        });
      });

      const cpRes = await fetch(
        `${running.url}/api/v1/slices/${slice.id}/checkpoints`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ label: "before review" }),
        },
      );
      expect(cpRes.status).toBe(201);

      const revRes = await fetch(
        `${running.url}/api/v1/slices/${slice.id}/reviews`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ prompt: "review diff" }),
        },
      );
      expect(revRes.status).toBe(201);
      await livePromise;
      expect(receivedTypes).toContain("checkpoint.created");
      expect(receivedTypes).toContain("review.finished");

      // Adjudicate finding and verify via HTTP
      const detailRes = await fetch(
        `${running.url}/api/v1/slices/${slice.id}`,
        {
          headers: { authorization: `Bearer ${token}` },
        },
      );
      const detail = (await detailRes.json()) as {
        findings: Array<{ id: string }>;
      };
      expect(detail.findings).toHaveLength(1);

      const adjRes = await fetch(
        `${running.url}/api/v1/findings/${detail.findings[0]!.id}`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            disposition: "accepted_risk",
            dispositionNote: "Covered upstream",
          }),
        },
      );
      expect(adjRes.status).toBe(200);

      ws.close();
    } finally {
      await running.close();
      store.close();
    }
  });

  it("exposes all 6 MCP tools and executes an end-to-end slice workflow", async () => {
    const repo = makeTempGitRepo();
    const store = new SqliteEventStore(":memory:");
    const controlPlane = new ControlPlaneService(store);
    const mcpServer = createMcpServer(controlPlane);
    const client = new Client({ name: "test-client", version: "0.1.0" });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await Promise.all([
      mcpServer.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    try {
      const listed = await client.listTools();
      const toolNames = listed.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        "tiers_checkpoint_create",
        "tiers_review_request",
        "tiers_slice_complete",
        "tiers_slice_status",
        "tiers_slice_upsert",
        "tiers_verify_run",
      ]);

      const upsertRes = await client.callTool({
        name: "tiers_slice_upsert",
        arguments: {
          repoRoot: repo,
          title: "MCP quick fix",
          goal: "Verify via MCP",
          riskProfile: "quick",
        },
      });
      const upsertJson = JSON.parse(
        (upsertRes.content as Array<{ text: string }>)[0]!.text,
      ) as { slice: { id: string } };
      const sliceId = upsertJson.slice.id;

      const cpRes = await client.callTool({
        name: "tiers_checkpoint_create",
        arguments: {
          sliceId,
          label: "mcp snapshot",
        },
      });
      expect(cpRes.isError).not.toBe(true);

      const verRes = await client.callTool({
        name: "tiers_verify_run",
        arguments: {
          sliceId,
          kind: "test",
          command: "node -e 'process.exit(0)'",
        },
      });
      expect(verRes.isError).not.toBe(true);

      const statusRes = await client.callTool({
        name: "tiers_slice_status",
        arguments: { sliceId },
      });
      const statusJson = JSON.parse(
        (statusRes.content as Array<{ text: string }>)[0]!.text,
      ) as { canComplete: boolean };
      expect(statusJson.canComplete).toBe(true);

      const doneRes = await client.callTool({
        name: "tiers_slice_complete",
        arguments: { sliceId, residualRisks: "none" },
      });
      expect(doneRes.isError).not.toBe(true);
      const doneJson = JSON.parse(
        (doneRes.content as Array<{ text: string }>)[0]!.text,
      ) as { slice: { status: string } };
      expect(doneJson.slice.status).toBe("completed");
    } finally {
      await client.close();
      await mcpServer.close();
      store.close();
    }
  });

  it("runs real ProviderRegistry cross-review via HTTP, persists SQLite provider_health, and exposes /api/v1/providers", async () => {
    const repo = makeTempGitRepo();
    const binDir = makeTempDir("tiers-srv-bins-");
    const dbDir = makeTempDir("tiers-srv-db-");
    const dbPath = path.join(dbDir, "state.sqlite");

    const writeMock = (name: string, body: string) => {
      const p = path.join(binDir, name);
      fs.writeFileSync(p, `#!/usr/bin/env node\n${body}\n`, {
        encoding: "utf8",
        mode: 0o755,
      });
      return p;
    };

    const claudeBin = writeMock(
      "claude",
      `
      process.stdout.write(JSON.stringify({
        session_id: "c-srv",
        subtype: "success",
        result: "\`\`\`json\\n" + JSON.stringify({
          findings: [{
            severity: "high",
            filePath: "index.ts",
            lineRange: [1, 1],
            title: "Magic constant",
            rationale: "Needs config"
          }]
        }) + "\\n\`\`\`"
      }));
      `,
    );

    const codexBin = writeMock(
      "codex",
      `
      process.stdout.write(JSON.stringify({ thread_id: "t-srv" }) + "\\n");
      process.stdout.write(JSON.stringify({
        item: {
          type: "agent_message",
          text: "\`\`\`json\\n" + JSON.stringify({
            findings: [{
              severity: "high",
              filePath: "index.ts",
              lineRange: [1, 1],
              title: "Magic constant",
              rationale: "Exported constant should be typed"
            }]
          }) + "\\n\`\`\`"
        }
      }) + "\\n");
      process.stdout.write(JSON.stringify({ type: "turn.completed" }) + "\\n");
      `,
    );

    const providersJsonPath = path.join(dbDir, "providers.json");
    const store1 = new SqliteEventStore(dbPath);
    const registry = new ProviderRegistry({
      binaryOverrides: { claude: claudeBin, codex: codexBin },
      searchDirs: [binDir],
      customProvidersPath: providersJsonPath,
    });
    const cp = new ControlPlaneService(store1, { registry });
    const token = "srv-provider-token-0123456789abcdef";
    const running = await startHttpServer(cp, {
      token,
      host: "127.0.0.1",
      port: 0,
    });

    try {
      const providersRes = await fetch(`${running.url}/api/v1/providers`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(providersRes.status).toBe(200);
      const providersJson = (await providersRes.json()) as {
        providers: Array<{ agent: string; installed: boolean; health: { status: string } }>;
      };
      expect(
        providersJson.providers.find((p) => p.agent === "claude")?.installed,
      ).toBe(true);

      const slice = await cp.upsertSlice({
        repoRoot: repo,
        title: "Real provider review",
        goal: "Verify cross-review end-to-end",
        riskProfile: "strict",
      });
      fs.writeFileSync(path.join(repo, "index.ts"), "export const v = 99;\n", "utf8");
      await cp.createCheckpoint({ sliceId: slice.id, label: "ready for review" });

      const revRes = await fetch(
        `${running.url}/api/v1/slices/${slice.id}/reviews`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            agents: ["claude", "codex"],
            prompt: "Review frozen diff",
          }),
        },
      );
      expect(revRes.status).toBe(201);
      const { session } = (await revRes.json()) as {
        session: { outcome: string };
      };
      expect(session.outcome).toBe("quorum");

      const detail = cp.getSliceDetail(slice.id);
      expect(detail.findings).toHaveLength(1);
      expect(detail.findings[0]?.sourceAgents).toEqual(["claude", "codex"]);

      const cancelRes = await fetch(
        `${running.url}/api/v1/reviews/nonexistent/cancel`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        },
      );
      expect(cancelRes.status).toBe(200);
      expect(((await cancelRes.json()) as { cancelled: boolean }).cancelled).toBe(
        false,
      );

      // Reset single provider health, then probe it, then reset all
      const resetOneRes = await fetch(
        `${running.url}/api/v1/providers/claude/reset`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        },
      );
      expect(resetOneRes.status).toBe(200);
      const resetOneJson = (await resetOneRes.json()) as {
        providers: Array<{ agent: string; health: { status: string } }>;
      };
      expect(
        resetOneJson.providers.find((p) => p.agent === "claude")?.health.status,
      ).toBe("unknown");
      expect(
        resetOneJson.providers.find((p) => p.agent === "codex")?.health.status,
      ).toBe("healthy");

      const probeRes = await fetch(
        `${running.url}/api/v1/providers/claude/probe`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        },
      );
      expect(probeRes.status).toBe(200);
      const probeJson = (await probeRes.json()) as {
        probe: { agent: string; success: boolean };
        provider: { agent: string; health: { status: string } };
      };
      expect(probeJson.probe.agent).toBe("claude");
      expect(probeJson.probe.success).toBe(true);
      expect(probeJson.provider.health.status).toBe("healthy");

      const resetAllRes = await fetch(`${running.url}/api/v1/providers/reset`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(resetAllRes.status).toBe(200);
      const resetAllJson = (await resetAllRes.json()) as {
        providers: Array<{ agent: string; health: { status: string } }>;
      };
      expect(
        resetAllJson.providers.find((p) => p.agent === "claude")?.health.status,
      ).toBe("unknown");
      expect(
        resetAllJson.providers.find((p) => p.agent === "codex")?.health.status,
      ).toBe("unknown");

      // Write custom providers.json and hot-rescan via HTTP
      const customBin = writeMock(
        "local-custom-ai",
        `process.stdout.write("CUSTOM_RESCAN_OK");`,
      );
      fs.writeFileSync(
        providersJsonPath,
        JSON.stringify({
          providers: [
            {
              id: "local-custom-ai",
              binary: customBin,
              args: ["{{prompt}}"],
            },
          ],
        }),
        "utf8",
      );
      const rescanRes = await fetch(
        `${running.url}/api/v1/providers/rescan`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        },
      );
      expect(rescanRes.status).toBe(200);
      const rescanJson = (await rescanRes.json()) as {
        providers: Array<{ agent: string; installed: boolean; source: string }>;
      };
      const foundCustom = rescanJson.providers.find(
        (p) => p.agent === "local-custom-ai",
      );
      expect(foundCustom?.installed).toBe(true);
      expect(foundCustom?.source).toBe("custom");
    } finally {
      await running.close();
      store1.close();
    }

    // Reopen DB and confirm reset cleared persisted provider_health rows
    const store2 = new SqliteEventStore(dbPath);
    const health2 = new SqliteHealthStore(store2.getDatabase());
    expect(health2.get("claude")).toBeUndefined();
    expect(health2.get("codex")).toBeUndefined();
    store2.close();
  });

  it("serves static webDistDir safely, blocks path traversal, and keeps /api/v1 auth intact", async () => {
    const webDistDir = makeTempDir("tiers-web-dist-");
    fs.mkdirSync(path.join(webDistDir, "assets"), { recursive: true });
    fs.writeFileSync(
      path.join(webDistDir, "index.html"),
      "<!doctype html><html><body>tiers-web</body></html>",
      "utf8",
    );
    fs.writeFileSync(
      path.join(webDistDir, "assets/app.js"),
      "console.log('ok');",
      "utf8",
    );

    const store = new SqliteEventStore(":memory:");
    const cp = new ControlPlaneService(store);
    const token = "static-host-token-0123456789abcdef";
    const running = await startHttpServer(cp, {
      token,
      host: "127.0.0.1",
      port: 0,
      webDistDir,
    });

    try {
      const indexRes = await fetch(`${running.url}/`);
      expect(indexRes.status).toBe(200);
      expect(indexRes.headers.get("content-type")).toContain("text/html");
      expect(await indexRes.text()).toContain("tiers-web");

      const assetRes = await fetch(`${running.url}/assets/app.js`);
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get("content-type")).toContain("application/javascript");
      expect(await assetRes.text()).toContain("console.log");

      const secretParentFile = path.join(path.dirname(webDistDir), "secret.txt");
      fs.writeFileSync(secretParentFile, "TOP_SECRET", "utf8");

      const traversalRes = await fetch(`${running.url}/%2e%2e/secret.txt`);
      expect([403, 404]).toContain(traversalRes.status);
      expect(await traversalRes.text()).not.toContain("TOP_SECRET");

      const unauthApi = await fetch(`${running.url}/api/v1/slices`);
      expect(unauthApi.status).toBe(401);
    } finally {
      await running.close();
      store.close();
    }
  });

  it("orchestrates collaborative multi-agent turns, auto-checkpoints, presets, and slice commit", async () => {
    const repo = makeTempGitRepo();
    fs.writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "collab-demo",
        scripts: { test: "node -e 'process.exit(0)'", typecheck: "tsc --noEmit" },
      }),
      "utf8",
    );
    execFileSync("git", ["-C", repo, "add", "package.json"]);
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "add package.json"]);

    const binDir = makeTempDir("tiers-collab-bins-");
    const dbDir = makeTempDir("tiers-collab-db-");
    const promptCapture = path.join(dbDir, "captured-codex-prompt.txt");
    const resumeCapture = path.join(dbDir, "captured-resume.txt");

    const writeMock = (name: string, body: string) => {
      const p = path.join(binDir, name);
      fs.writeFileSync(p, `#!/usr/bin/env node\n${body}\n`, {
        encoding: "utf8",
        mode: 0o755,
      });
      return p;
    };

    const claudeBin = writeMock(
      "claude",
      `
      process.stdout.write(JSON.stringify({
        session_id: "claude-plan-1",
        subtype: "success",
        result: "PLAN_BY_CLAUDE: create helper.ts"
      }));
      `,
    );
    const codexBin = writeMock(
      "codex",
      `
      const fs = require("node:fs");
      const path = require("node:path");
      const prompt = process.argv[process.argv.length - 1] || "";
      fs.writeFileSync(${JSON.stringify(promptCapture)}, prompt);
      const resumeIdx = process.argv.indexOf("resume");
      if (resumeIdx !== -1) {
        fs.writeFileSync(${JSON.stringify(resumeCapture)}, process.argv[resumeIdx + 1] || "");
      }
      if (!process.argv.includes("read-only")) {
        fs.writeFileSync(path.join(process.cwd(), "helper.ts"), "export const ok = 42;\\n");
      }
      process.stdout.write(JSON.stringify({ thread_id: "codex-sess-1" }) + "\\n");
      process.stdout.write(JSON.stringify({
        item: { type: "agent_message", text: "CODEX_DONE" }
      }) + "\\n");
      process.stdout.write(JSON.stringify({ type: "turn.completed" }) + "\\n");
      `,
    );

    const store = new SqliteEventStore(path.join(dbDir, "state.sqlite"));
    const registry = new ProviderRegistry({
      binaryOverrides: { claude: claudeBin, codex: codexBin },
      searchDirs: [binDir],
    });
    const cp = new ControlPlaneService(store, { registry });
    const token = "collab-token-0123456789abcdef";
    const running = await startHttpServer(cp, { token, host: "127.0.0.1", port: 0 });

    try {
      cp.recordLearning({
        category: "architecture",
        note: "Always export typed helpers",
      });

      const slice = await cp.upsertSlice({
        repoRoot: repo,
        title: "Collab helper",
        goal: "Plan with 2 agents then implement with codex",
        riskProfile: "standard",
        useWorktree: true,
      });
      expect(slice.repoRoot).toContain(".worktrees");

      // 1. Parallel read-only plan with claude + codex
      const planRes = await fetch(`${running.url}/api/v1/slices/${slice.id}/turns`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          agents: ["claude", "codex"],
          role: "plan",
          prompt: "Outline the helper design",
        }),
      });
      expect(planRes.status).toBe(201);
      const planJson = (await planRes.json()) as {
        turns: Array<{ agent: string; status: string; mode: string }>;
      };
      expect(planJson.turns).toHaveLength(2);
      expect(planJson.turns.every((t) => t.status === "completed" && t.mode === "review")).toBe(
        true,
      );

      // 2. Delegate implement to codex -> receives previous turn handoff + learnings + resumes session + auto-checkpoints
      const implRes = await fetch(`${running.url}/api/v1/slices/${slice.id}/turns`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          agents: ["codex"],
          role: "implement",
          prompt: "Write helper.ts",
          includeContext: true,
          resumeSession: true,
          autoCheckpoint: true,
        }),
      });
      expect(implRes.status).toBe(201);
      const implJson = (await implRes.json()) as {
        turns: Array<{ checkpointId: string | null; providerSessionId: string | null }>;
      };
      expect(implJson.turns[0]?.checkpointId).toBeTruthy();
      expect(implJson.turns[0]?.providerSessionId).toBe("codex-sess-1");

      const capturedPrompt = fs.readFileSync(promptCapture, "utf8");
      expect(capturedPrompt).toContain("PLAN_BY_CLAUDE: create helper.ts");
      expect(capturedPrompt).toContain("Always export typed helpers");
      expect(fs.readFileSync(resumeCapture, "utf8")).toBe("codex-sess-1");

      // 3. Reject multiple simultaneous write agents
      const badMultiWrite = await fetch(
        `${running.url}/api/v1/slices/${slice.id}/turns`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            agents: ["claude", "codex"],
            role: "implement",
            prompt: "Both write",
          }),
        },
      );
      expect(badMultiWrite.status).toBe(400);

      // 4. Presets, git status, and commit
      const presetsRes = await fetch(`${running.url}/api/v1/slices/${slice.id}/presets`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(presetsRes.status).toBe(200);
      const presetsJson = (await presetsRes.json()) as {
        presets: Array<{ kind: string; command: string }>;
      };
      expect(presetsJson.presets.some((p) => p.kind === "test")).toBe(true);

      const statusRes = await fetch(
        `${running.url}/api/v1/slices/${slice.id}/git-status`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      const statusJson = (await statusRes.json()) as {
        gitStatus: { clean: boolean; changedCount: number; isWorktree: boolean };
      };
      expect(statusJson.gitStatus.clean).toBe(false);
      expect(statusJson.gitStatus.isWorktree).toBe(true);

      const commitRes = await fetch(`${running.url}/api/v1/slices/${slice.id}/commit`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: "feat: add helper.ts", push: false }),
      });
      expect(commitRes.status).toBe(201);
      const commitJson = (await commitRes.json()) as {
        commit: { commitSha: string; pushed: boolean };
      };
      expect(commitJson.commit.commitSha).toMatch(/^[0-9a-f]{40}$/);
      expect(commitJson.commit.pushed).toBe(false);
    } finally {
      await running.close();
      store.close();
    }
  });

  it("installs a built-in provider using its trusted installCommand and rescans automatically", async () => {
    const binDir = makeTempDir("tiers-install-bin-");
    const targetBin = path.join(binDir, "demo-agent");
    const store = new SqliteEventStore(":memory:");
    const registry = new ProviderRegistry({
      adapters: [
        {
          id: "demo-agent",
          aliases: [],
          binary: "demo-agent",
          family: "demo",
          autoEligible: false,
          supportsResume: false,
          supportsStdinPrompt: false,
          installCommand: `printf '#!/bin/sh\\necho installed\\n' > ${JSON.stringify(targetBin)} && chmod +x ${JSON.stringify(targetBin)}`,
          buildCommand: ({ prompt }) => ({ args: [prompt] }),
          parseOutput: (ctx) => ({
            ok: ctx.exitCode === 0,
            sessionId: null,
            message: ctx.rawStdout,
          }),
        },
      ],
      searchDirs: [binDir],
    });
    const cp = new ControlPlaneService(store, { registry });
    const token = "install-token-0123456789abcdef";
    const running = await startHttpServer(cp, { token, host: "127.0.0.1", port: 0 });

    try {
      const before = await cp.listProviders();
      expect(before[0]?.installed).toBe(false);

      const installRes = await fetch(
        `${running.url}/api/v1/providers/demo-agent/install`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        },
      );
      expect(installRes.status).toBe(200);
      const json = (await installRes.json()) as {
        action: string;
        success: boolean;
        provider: { installed: boolean; binaryPath: string | null };
      };
      expect(json.action).toBe("install");
      expect(json.success).toBe(true);
      expect(json.provider.installed).toBe(true);
      expect(json.provider.binaryPath).toBe(targetBin);

      const missingRes = await fetch(
        `${running.url}/api/v1/providers/does-not-exist/install`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        },
      );
      expect(missingRes.status).toBe(404);
    } finally {
      await running.close();
      store.close();
    }
  });
});
