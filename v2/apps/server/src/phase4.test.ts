import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listCheckpointRefs } from "@tiers/git-checkpoint";
import {
  ALL_HOST_TARGETS,
  ControlPlaneService,
  detectInstalledHostTargets,
  installMcpTargets,
  migrateV1Data,
  SqliteEventStore,
  upsertCodexTomlSection,
} from "./index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return fs.realpathSync(dir);
}

function makeTempGitRepo(): string {
  const dir = makeTempDir("tiers-p4-repo-");
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "config", "user.email", "test@example.invalid"]);
  execFileSync("git", ["-C", dir, "config", "user.name", "Test User"]);
  fs.writeFileSync(path.join(dir, "app.ts"), "export const v = 1;\n", "utf8");
  execFileSync("git", ["-C", dir, "add", "app.ts"]);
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

describe("Phase 4: migrate-v1, install-mcp, and gc", () => {
  it("migrates v1 learnings, provider health (clearing stale slow taint), and unfinished slices idempotently", async () => {
    const dataDir = makeTempDir("tiers-v1-data-");
    const repo = makeTempGitRepo();
    const doneRepo = makeTempGitRepo();

    fs.writeFileSync(
      path.join(dataDir, "LEARNINGS.md"),
      [
        "# dev-workflow 进化日志",
        "",
        "## 进化记录（从这里开始追加）",
        "",
        "- date: 2026-08-01",
        "  category: 判级/行为守卫",
        "  project: alpha",
        "  note: 我原判 L3，用户纠正为 L2，因为改了共享守卫",
        "  status: pending",
        "",
        "- date: 2026-08-02",
        "  category: 流程/阶段跳关",
        "  project: beta",
        "  note: 缺少真实请求验证",
        "  status: folded",
        "",
      ].join("\n"),
      "utf8",
    );

    fs.writeFileSync(
      path.join(dataDir, "external-agent-health.json"),
      JSON.stringify({
        version: 1,
        agents: {
          agy: {
            status: "slow",
            recommended_timeout_seconds: 120,
            timeout_count: 1,
            consecutive_failures: 0,
            last_duration_seconds: 42.5,
          },
          grok: {
            status: "degraded",
            recommended_timeout_seconds: 900,
            timeout_count: 2,
            consecutive_failures: 3,
            last_error: "auth expired",
          },
        },
      }),
      "utf8",
    );

    // Unfinished active + suspended v1 states in repo
    fs.mkdirSync(path.join(repo, "docs/superpowers/.workflow-suspended"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(repo, "docs/superpowers/.workflow-state.yaml"),
      [
        "task: 'add batch export'",
        "level: L2",
        "phase: execute",
        "context:",
        "  target: 'orders export'",
        "requirements:",
        "  business: true",
        "  fidelity: false",
        "  external_review: false",
        "next: 'run integration tests'",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(repo, "docs/superpowers/.workflow-suspended/arch.yaml"),
      [
        "task: 'migrate auth'",
        "level: L0",
        "phase: align",
        "requirements:",
        "  business: false",
        "  fidelity: false",
        "  external_review: true",
      ].join("\n"),
      "utf8",
    );

    // Completed v1 state in doneRepo should be skipped
    fs.mkdirSync(path.join(doneRepo, "docs/superpowers"), { recursive: true });
    fs.writeFileSync(
      path.join(doneRepo, "docs/superpowers/.workflow-state.yaml"),
      [
        "task: 'finished task'",
        "level: L3",
        "phase: done",
        "completion:",
        "  completed_at: 2026-08-10T10:00:00Z",
      ].join("\n"),
      "utf8",
    );

    const store = new SqliteEventStore(":memory:");
    const controlPlane = new ControlPlaneService(store);

    // Dry run writes nothing
    const dryReport = await migrateV1Data({
      store,
      controlPlane,
      healthStore: controlPlane.getHealthStore(),
      registry: controlPlane.getRegistry(),
      dataDir,
      repos: [repo, doneRepo],
      dryRun: true,
    });
    expect(dryReport.dryRun).toBe(true);
    expect(dryReport.learningsImported).toBe(2);
    expect(dryReport.providersImported).toBe(2);
    expect(dryReport.slicesImported).toBe(2);
    expect(dryReport.slicesSkipped).toBe(1);
    expect(store.listLearnings()).toHaveLength(0);
    expect(store.listSlices()).toHaveLength(0);

    // Real migration
    const report1 = await migrateV1Data({
      store,
      controlPlane,
      healthStore: controlPlane.getHealthStore(),
      registry: controlPlane.getRegistry(),
      dataDir,
      repos: [repo, doneRepo],
    });
    expect(report1.learningsImported).toBe(2);
    expect(report1.providersImported).toBe(2);
    expect(report1.slicesImported).toBe(2);
    expect(report1.slicesSkipped).toBe(1);

    const learnings = store.listLearnings();
    expect(learnings).toHaveLength(2);
    expect(learnings[0]?.note).toContain("[v1:2026-08-01/alpha/pending]");

    // agy alias resolved -> antigravity and slow taint cleared (0 consecutive failures)
    const agyHealth = controlPlane.getHealthStore().get("antigravity");
    expect(agyHealth?.status).toBe("healthy");
    expect(agyHealth?.routingPriority).toBe("normal");

    // grok kept degraded because consecutive_failures >= 2, and timeout capped at 600s
    const grokHealth = controlPlane.getHealthStore().get("grok");
    expect(grokHealth?.status).toBe("degraded");
    expect(grokHealth?.recommendedTimeoutMs).toBe(600_000);

    const slices = store.listSlices();
    expect(slices).toHaveLength(2);
    const active = slices.find((s) => s.title === "add batch export");
    expect(active?.riskProfile).toBe("standard");
    expect(active?.requireBusinessCheck).toBe(true);
    const arch = slices.find((s) => s.title === "migrate auth");
    expect(arch?.riskProfile).toBe("strict");
    expect(arch?.requireCrossReview).toBe(true);

    // Second run is 100% idempotent
    const report2 = await migrateV1Data({
      store,
      controlPlane,
      healthStore: controlPlane.getHealthStore(),
      registry: controlPlane.getRegistry(),
      dataDir,
      repos: [repo, doneRepo],
    });
    expect(report2.learningsImported).toBe(0);
    expect(report2.learningsSkipped).toBe(2);
    expect(report2.providersImported).toBe(0);
    expect(report2.providersSkipped).toBe(2);
    expect(report2.slicesImported).toBe(0);
    expect(report2.slicesSkipped).toBe(3);

    store.close();
  });

  it("installs MCP configs and skill symlinks safely for all 4 hosts without clobbering existing settings", () => {
    const homeDir = makeTempDir("tiers-home-");
    const skillSrc = makeTempDir("tiers-skill-src-");
    fs.writeFileSync(path.join(skillSrc, "SKILL.md"), "# tiers\n", "utf8");
    const cliPath = path.join(skillSrc, "cli.js");

    // Pre-populate existing host configs and an existing non-symlink skill dir
    fs.writeFileSync(
      path.join(homeDir, ".claude.json"),
      JSON.stringify({
        theme: "dark",
        mcpServers: { other: { command: "other-cmd" } },
      }),
      "utf8",
    );
    fs.mkdirSync(path.join(homeDir, ".codex"), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, ".codex/config.toml"),
      [
        'model = "gpt-5"',
        "",
        "[mcp_servers.tiers]",
        'command = "node"',
        'args = ["/old/cli.js", "mcp"]',
        "",
        "[other_section]",
        "enabled = true",
        "",
      ].join("\n"),
      "utf8",
    );
    fs.mkdirSync(path.join(homeDir, ".cursor/skills/tiers"), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, ".cursor/skills/tiers/old.txt"),
      "legacy",
      "utf8",
    );

    // Dry run makes zero writes
    const dryResults = installMcpTargets({
      targets: [...ALL_HOST_TARGETS],
      homeDir,
      serverCliPath: cliPath,
      skillSourceDir: skillSrc,
      dryRun: true,
    });
    expect(dryResults).toHaveLength(4);
    expect(fs.existsSync(path.join(homeDir, ".gemini/antigravity/mcp_config.json"))).toBe(
      false,
    );

    // Real install
    installMcpTargets({
      targets: [...ALL_HOST_TARGETS],
      homeDir,
      serverCliPath: cliPath,
      skillSourceDir: skillSrc,
    });

    const claudeCfg = JSON.parse(
      fs.readFileSync(path.join(homeDir, ".claude.json"), "utf8"),
    ) as { theme: string; mcpServers: Record<string, unknown> };
    expect(claudeCfg.theme).toBe("dark");
    expect(claudeCfg.mcpServers.other).toEqual({ command: "other-cmd" });
    expect(claudeCfg.mcpServers.tiers).toEqual({
      command: "node",
      args: [cliPath, "mcp"],
    });

    const codexToml = fs.readFileSync(
      path.join(homeDir, ".codex/config.toml"),
      "utf8",
    );
    expect(codexToml).toContain('model = "gpt-5"');
    expect(codexToml).toContain("[other_section]");
    expect(codexToml.match(/\[mcp_servers\.tiers\]/g)).toHaveLength(1);
    expect(codexToml).toContain(cliPath);
    expect(codexToml).not.toContain("/old/cli.js");

    // Verify Cursor legacy skill dir was backed up and symlink created
    const cursorBackup = fs
      .readdirSync(path.join(homeDir, ".cursor/skills"))
      .find((name) => name.startsWith("tiers.bak."));
    expect(cursorBackup).toBeDefined();
    expect(
      fs.lstatSync(path.join(homeDir, ".cursor/skills/tiers")).isSymbolicLink(),
    ).toBe(true);
    expect(
      fs.readlinkSync(path.join(homeDir, ".agents/skills/tiers")),
    ).toBe(skillSrc);

    // Verify upsertCodexTomlSection helper is idempotent
    const twice = upsertCodexTomlSection(codexToml, cliPath);
    expect(twice.match(/\[mcp_servers\.tiers\]/g)).toHaveLength(1);
  });

  it("auto-detects only installed host CLIs and host config directories", () => {
    const fakeHome = makeTempDir("tiers-detect-hosts-");
    const fakeBin = path.join(fakeHome, "bin");
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.mkdirSync(path.join(fakeHome, ".codex"), { recursive: true });

    const agyBin = path.join(fakeBin, "agy");
    fs.writeFileSync(agyBin, "#!/bin/sh\necho ok\n", { mode: 0o755 });

    const detected = detectInstalledHostTargets(fakeHome, [fakeBin]);
    expect(detected).toEqual(["codex", "antigravity"]);
  });

  it("cleans hidden checkpoint refs only for completed/archived slices during gcCheckpoints", async () => {
    const repo = makeTempGitRepo();
    const store = new SqliteEventStore(":memory:");
    const cp = new ControlPlaneService(store);

    const activeSlice = await cp.upsertSlice({
      repoRoot: repo,
      title: "Active slice",
      goal: "Keep checkpoints",
      riskProfile: "quick",
    });
    fs.writeFileSync(path.join(repo, "app.ts"), "export const v = 2;\n", "utf8");
    await cp.createCheckpoint({ sliceId: activeSlice.id, label: "active cp" });

    const doneSlice = await cp.upsertSlice({
      repoRoot: repo,
      title: "Done slice",
      goal: "Clean checkpoints",
      riskProfile: "quick",
    });
    await cp.createCheckpoint({ sliceId: doneSlice.id, label: "done cp" });
    await cp.runVerification({
      sliceId: doneSlice.id,
      kind: "test",
      command: "node -e 'process.exit(0)'",
    });
    await cp.completeSlice({ sliceId: doneSlice.id });

    const dryGc = await cp.gcCheckpoints({ olderThanDays: 0, dryRun: true });
    expect(dryGc.slicesCleaned).toBe(1);
    expect(dryGc.refsDeleted).toBe(1);
    expect(await listCheckpointRefs(repo, doneSlice.id)).toHaveLength(1);

    const realGc = await cp.gcCheckpoints({ olderThanDays: 0, dryRun: false });
    expect(realGc.slicesCleaned).toBe(1);
    expect(realGc.refsDeleted).toBe(1);
    expect(await listCheckpointRefs(repo, doneSlice.id)).toHaveLength(0);
    expect(await listCheckpointRefs(repo, activeSlice.id)).toHaveLength(1);

    store.close();
  });
});
