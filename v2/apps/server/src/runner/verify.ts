import { spawn } from "node:child_process";

const MAX_LOG_BYTES = 32 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;

export interface VerificationRunOptions {
  repoRoot: string;
  command: string;
  timeoutMs?: number;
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
      env: process.env,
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
