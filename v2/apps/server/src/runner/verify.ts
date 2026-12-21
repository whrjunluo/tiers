import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { VerificationKind, VerificationPreset } from "@tiers/contracts";

const MAX_LOG_BYTES = 32 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;

export interface VerificationRunOptions {
  repoRoot: string;
  command: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  onLogChunk?: (chunk: string) => void;
}

export interface VerificationRunResult {
  exitCode: number | null;
  passed: boolean;
  durationMs: number;
  summary: string;
  logTail: string;
  timedOut: boolean;
}

function appendBounded(current: string, chunk: string): string {
  const combined = current + chunk;
  if (Buffer.byteLength(combined, "utf8") <= MAX_LOG_BYTES) {
    return combined;
  }
  const buf = Buffer.from(combined, "utf8");
  return buf.subarray(buf.length - MAX_LOG_BYTES).toString("utf8");
}

function terminateProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return;
    }
  }
  const timer = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already exited
      }
    }
  }, 1000);
  timer.unref();
}

export async function runVerificationCommand(
  options: VerificationRunOptions,
): Promise<VerificationRunResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const started = Date.now();

  return new Promise<VerificationRunResult>((resolve, reject) => {
    const child = spawn("sh", ["-c", options.command], {
      cwd: options.repoRoot,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: options.env ?? process.env,
    });

    let logTail = "";
    let timedOut = false;

    const handleChunk = (data: Buffer) => {
      const text = data.toString("utf8");
      logTail = appendBounded(logTail, text);
      options.onLogChunk?.(text);
    };

    child.stdout?.on("data", handleChunk);
    child.stderr?.on("data", handleChunk);

    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) {
        terminateProcessGroup(child.pid);
      }
    }, timeoutMs);
    timer.unref();

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const durationMs = Date.now() - started;
      const passed = !timedOut && code === 0;
      const summary = timedOut
        ? `Command timed out after ${timeoutMs}ms`
        : code === 0
          ? `Exited 0 in ${durationMs}ms`
          : `Exited ${code ?? signal ?? "unknown"} in ${durationMs}ms`;

      resolve({
        exitCode: timedOut ? null : code,
        passed,
        durationMs,
        summary,
        logTail: logTail.trim(),
        timedOut,
      });
    });
  });
}

function readPackageScripts(
  pkgPath: string,
): Record<string, string> {
  try {
    if (!fs.existsSync(pkgPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      scripts?: Record<string, unknown>;
    };
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed.scripts ?? {})) {
      if (typeof v === "string" && v.trim()) {
        out[k] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

function inferNodeRunner(dir: string): "pnpm" | "yarn" | "npm" {
  if (fs.existsSync(path.join(dir, "pnpm-lock.yaml"))) return "pnpm";
  if (fs.existsSync(path.join(dir, "yarn.lock"))) return "yarn";
  return "npm";
}

function scriptCommand(
  runner: "pnpm" | "yarn" | "npm",
  scriptName: string,
  subDir?: string,
): string {
  if (subDir) {
    if (runner === "pnpm") return `pnpm -C ${subDir} ${scriptName}`;
    if (runner === "yarn") return `yarn --cwd ${subDir} ${scriptName}`;
    return `npm --prefix ${subDir} run ${scriptName}`;
  }
  if (runner === "npm") return `npm run ${scriptName}`;
  return `${runner} ${scriptName}`;
}

export function detectVerificationPresets(
  repoRoot: string,
): VerificationPreset[] {
  const presets: VerificationPreset[] = [];
  const seen = new Set<string>();
  const add = (kind: VerificationKind, label: string, command: string) => {
    if (seen.has(command) || presets.length >= 8) return;
    seen.add(command);
    presets.push({ kind, label, command });
  };

  const scriptMappings: Array<[string, VerificationKind]> = [
    ["test", "test"],
    ["typecheck", "typecheck"],
    ["check", "typecheck"],
    ["lint", "lint"],
    ["build", "build"],
  ];

  const rootScripts = readPackageScripts(path.join(repoRoot, "package.json"));
  const rootRunner = inferNodeRunner(repoRoot);
  for (const [name, kind] of scriptMappings) {
    if (rootScripts[name]) {
      add(kind, name, scriptCommand(rootRunner, name));
    }
  }

  const v2Scripts = readPackageScripts(path.join(repoRoot, "v2", "package.json"));
  const v2Runner = fs.existsSync(path.join(repoRoot, "v2", "pnpm-lock.yaml"))
    ? "pnpm"
    : rootRunner;
  for (const [name, kind] of scriptMappings) {
    if (v2Scripts[name]) {
      add(kind, `v2:${name}`, scriptCommand(v2Runner, name, "v2"));
    }
  }

  if (fs.existsSync(path.join(repoRoot, "tests", "all.sh"))) {
    add("test", "tests/all.sh", "bash tests/all.sh");
  } else if (fs.existsSync(path.join(repoRoot, "pyproject.toml")) || fs.existsSync(path.join(repoRoot, "pytest.ini"))) {
    add("test", "pytest", "pytest");
  }

  if (fs.existsSync(path.join(repoRoot, "Cargo.toml"))) {
    add("test", "cargo test", "cargo test");
  }
  if (fs.existsSync(path.join(repoRoot, "go.mod"))) {
    add("test", "go test", "go test ./...");
  }

  const makefilePath = path.join(repoRoot, "Makefile");
  if (fs.existsSync(makefilePath)) {
    try {
      const mk = fs.readFileSync(makefilePath, "utf8");
      if (/^test\s*:/m.test(mk)) add("test", "make test", "make test");
      if (/^lint\s*:/m.test(mk)) add("lint", "make lint", "make lint");
      if (/^build\s*:/m.test(mk)) add("build", "make build", "make build");
    } catch {
      // Ignore unreadable Makefile
    }
  }

  return presets;
}
