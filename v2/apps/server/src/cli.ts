#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SqliteEventStore } from "./db/store.js";
import { startHttpServer } from "./http/app.js";
import {
  ALL_HOST_TARGETS,
  detectInstalledHostTargets,
  installMcpTargets,
  type HostTarget,
} from "./install/mcp-installer.js";
import { createMcpServer } from "./mcp/server.js";
import { migrateV1Data } from "./migrate/v1.js";
import { ControlPlaneService } from "./service/control-plane.js";

function resolveDataDir(): string {
  const custom = process.env.DEV_WORKFLOW_DATA?.trim();
  if (custom) return custom;
  return path.join(os.homedir(), ".dev-workflow");
}

function parseFlag(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  return args[index + 1];
}

function parseMultiFlag(args: string[], flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === flag && args[i + 1]) {
      values.push(args[i + 1]!);
    }
  }
  return values;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function loadOrCreateToken(tokenFile: string): string {
  fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
  if (fs.existsSync(tokenFile)) {
    const existing = fs.readFileSync(tokenFile, "utf8").trim();
    if (existing.length >= 32) {
      return existing;
    }
  }
  const generated = crypto.randomBytes(24).toString("hex");
  fs.writeFileSync(tokenFile, `${generated}\n`, { mode: 0o600 });
  return generated;
}

function currentCliPath(): string {
  return fileURLToPath(import.meta.url);
}

function detectWebDistDir(): string | undefined {
  const candidate = path.resolve(path.dirname(currentCliPath()), "../../web/dist");
  if (fs.existsSync(path.join(candidate, "index.html"))) {
    return candidate;
  }
  return undefined;
}

function detectSkillSourceDir(): string {
  return path.resolve(path.dirname(currentCliPath()), "../../../skills/tiers");
}

function printHelp(): void {
  process.stdout.write(
    [
      "tiers v2 control plane CLI",
      "",
      "Usage:",
      "  tiers serve [--port 48100] [--host 127.0.0.1] [--db <path>]",
      "  tiers mcp [--db <path>]",
      "  tiers install-mcp [--target <auto|claude|codex|cursor|antigravity|all>] [--home <dir>] [--dry-run]",
      "  tiers migrate-v1 [--data-dir <dir>] [--repo <path>]... [--db <path>] [--dry-run]",
      "  tiers gc [--older-than-days 30] [--db <path>] [--dry-run]",
      "",
    ].join("\n"),
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const subcommand = args[0] ?? "serve";
  if (subcommand === "--help" || subcommand === "-h" || hasFlag(args, "--help")) {
    printHelp();
    return;
  }

  if (subcommand === "install-mcp") {
    const homeDir = parseFlag(args, "--home") ?? os.homedir();
    const targetArg = parseFlag(args, "--target") ?? "auto";
    const targets: HostTarget[] =
      targetArg === "all"
        ? [...ALL_HOST_TARGETS]
        : targetArg === "auto"
          ? detectInstalledHostTargets(homeDir)
          : targetArg
              .split(",")
              .map((t) => t.trim())
              .filter((t): t is HostTarget =>
                (ALL_HOST_TARGETS as readonly string[]).includes(t),
              );
    if (targets.length === 0 && targetArg !== "auto") {
      process.stderr.write(
        `Invalid --target "${targetArg}". Expected auto|claude|codex|cursor|antigravity|all\n`,
      );
      process.exit(2);
    }
    const dryRun = hasFlag(args, "--dry-run");
    const results = installMcpTargets({
      targets,
      homeDir,
      serverCliPath: currentCliPath(),
      skillSourceDir: detectSkillSourceDir(),
      dryRun,
    });
    process.stdout.write(`${JSON.stringify({ detectedTargets: targets, results }, null, 2)}\n`);
    return;
  }

  const dataDir = parseFlag(args, "--data-dir") ?? resolveDataDir();
  const dbPath =
    parseFlag(args, "--db") ?? path.join(dataDir, "v2-state.sqlite");
  const customProvidersPath = path.join(dataDir, "providers.json");

  const store = new SqliteEventStore(dbPath);
  const controlPlane = new ControlPlaneService(store, {
    customProvidersPath,
  });

  if (subcommand === "mcp") {
    const mcp = createMcpServer(controlPlane);
    const transport = new StdioServerTransport();
    await mcp.connect(transport);
    return;
  }

  if (subcommand === "migrate-v1") {
    try {
      const repos = parseMultiFlag(args, "--repo");
      const report = await migrateV1Data({
        store,
        controlPlane,
        healthStore: controlPlane.getHealthStore(),
        registry: controlPlane.getRegistry(),
        dataDir,
        repos,
        dryRun: hasFlag(args, "--dry-run"),
      });
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } finally {
      store.close();
    }
    return;
  }

  if (subcommand === "gc") {
    try {
      const daysRaw = parseFlag(args, "--older-than-days") ?? "30";
      const olderThanDays = Number.parseInt(daysRaw, 10);
      const result = await controlPlane.gcCheckpoints({
        olderThanDays: Number.isNaN(olderThanDays) ? 30 : olderThanDays,
        dryRun: hasFlag(args, "--dry-run"),
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } finally {
      store.close();
    }
    return;
  }

  if (subcommand === "serve") {
    const host = parseFlag(args, "--host") ?? "127.0.0.1";
    const portRaw = parseFlag(args, "--port") ?? "48100";
    const port = Number.parseInt(portRaw, 10);
    const tokenFile =
      parseFlag(args, "--token-file") ?? path.join(dataDir, "v2-server.token");
    const token =
      process.env.TIERS_SERVER_TOKEN?.trim() || loadOrCreateToken(tokenFile);
    const webDistDir = detectWebDistDir();

    const running = await startHttpServer(controlPlane, {
      host,
      port: Number.isNaN(port) ? 48100 : port,
      token,
      webDistDir,
    });

    process.stdout.write(
      JSON.stringify({
        status: "listening",
        url: running.url,
        workbenchUrl: webDistDir ? `${running.url}/#token=${token}` : undefined,
        wsUrl: running.wsUrl,
        dbPath,
        tokenFile,
      }) + "\n",
    );

    const shutdown = async () => {
      await running.close();
      store.close();
      process.exit(0);
    };
    process.on("SIGINT", () => void shutdown());
    process.on("SIGTERM", () => void shutdown());
    return;
  }

  store.close();
  process.stderr.write(
    `Unknown command: ${subcommand}. Run with --help for usage.\n`,
  );
  process.exit(2);
}

void main();
