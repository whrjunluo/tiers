import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ErrorCategory } from "@tiers/contracts";
import type {
  ProviderAdapter,
  ProviderInvokeRequest,
  ProviderInvokeResult,
} from "./types.js";

export const LARGE_PROMPT_THRESHOLD_BYTES = 64 * 1024;
const MAX_BUFFER_BYTES = 64 * 1024;

function appendBounded(current: string, chunk: string, limit: number): string {
  const combined = current + chunk;
  if (Buffer.byteLength(combined, "utf8") <= limit) {
    return combined;
  }
  const buf = Buffer.from(combined, "utf8");
  return buf.subarray(buf.length - limit).toString("utf8");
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
  const killTimer = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Process already exited
      }
    }
  }, 1000);
  killTimer.unref();
}

export function classifyProcessError(params: {
  stderrTail: string;
  rawStdout: string;
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
}): ErrorCategory {
  if (params.cancelled) return "cancelled";
  if (params.timedOut) return "timeout";
  const combined = `${params.stderrTail}\n${params.rawStdout}`;
  if (
    /\b(429|rate[_ -]?limit|too many requests|quota exceeded)\b/i.test(
      combined,
    )
  ) {
    return "rate_limit";
  }
  if (
    /\b(401|403|unauthorized|unauthenticated|invalid[_ ]?api[_ ]?key|api key is disabled|no_credential|no api key found|authentication required|not logged in|not signed in|login required|ineligibletiererror)\b/i.test(
      combined,
    )
  ) {
    return "auth";
  }
  if (
    /\b(json|unexpected token|parse error|could not parse|missing session id)\b/i.test(
      combined,
    )
  ) {
    return "protocol";
  }
  return "unknown";
}

export async function runAdapterProcess(params: {
  adapter: ProviderAdapter;
  binaryPath: string;
  request: ProviderInvokeRequest;
}): Promise<ProviderInvokeResult> {
  const { adapter, binaryPath, request } = params;
  const startedAt = Date.now();
  const promptBytes = Buffer.byteLength(request.prompt, "utf8");
  const useStdin =
    adapter.supportsStdinPrompt && promptBytes > LARGE_PROMPT_THRESHOLD_BYTES;

  let tempPromptDir: string | null = null;
  let promptFilePath: string | undefined;
  let effectivePrompt = request.prompt;
  if (!useStdin && promptBytes > LARGE_PROMPT_THRESHOLD_BYTES) {
    tempPromptDir = fs.mkdtempSync(path.join(os.tmpdir(), "tiers-prompt-"));
    const tempFile = path.join(tempPromptDir, "prompt.md");
    fs.writeFileSync(tempFile, request.prompt, {
      encoding: "utf8",
      mode: 0o600,
    });
    promptFilePath = tempFile;
    effectivePrompt = [
      `The full review prompt and diff exceed CLI argument limits and have been saved to: ${tempFile}`,
      "Read that file in full first, perform the read-only review requested inside it, and return your final response.",
    ].join("\n");
  }

  const spec = adapter.buildCommand({
    prompt: effectivePrompt,
    promptFilePath: adapter.supportsPromptFile ? promptFilePath : undefined,
    cwd: request.cwd,
    mode: request.mode,
    model: request.model,
    sessionId: request.sessionId,
    useStdin,
  });

  const stdinText =
    spec.stdinText ?? (useStdin ? request.prompt : undefined);

  request.onEvent?.({
    type: "started",
    agent: adapter.id,
    family: adapter.family,
    timestamp: new Date().toISOString(),
  });

  try {
    return await new Promise<ProviderInvokeResult>((resolve) => {
      const child = spawn(binaryPath, spec.args, {
        cwd: request.cwd,
        env: spec.env ? { ...process.env, ...spec.env } : process.env,
        detached: true,
        stdio: [stdinText !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      });

      let rawStdout = "";
      let stderrTail = "";
      let lineRemainder = "";
      const stdoutLines: string[] = [];
      let timedOut = false;
      let cancelled = false;
      let sentinelMatched = false;
      let settled = false;

      if (stdinText !== undefined && child.stdin) {
        child.stdin.on("error", () => {
          // Ignore EPIPE if child closes early
        });
        child.stdin.end(stdinText, "utf8");
      }

      const handleStdoutLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        stdoutLines.push(trimmed);
        request.onEvent?.({
          type: "message_delta",
          agent: adapter.id,
          text: trimmed,
        });
        if (spec.sentinelType && !sentinelMatched) {
          try {
            const parsed = JSON.parse(trimmed) as { type?: unknown };
            if (parsed.type === spec.sentinelType) {
              sentinelMatched = true;
              if (child.pid) {
                terminateProcessGroup(child.pid);
              }
            }
          } catch {
            // Non-JSON line while streaming
          }
        }
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        rawStdout = appendBounded(rawStdout, text, MAX_BUFFER_BYTES * 4);
        lineRemainder += text;
        let idx = lineRemainder.indexOf("\n");
        while (idx !== -1) {
          const line = lineRemainder.slice(0, idx);
          lineRemainder = lineRemainder.slice(idx + 1);
          handleStdoutLine(line);
          idx = lineRemainder.indexOf("\n");
        }
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        stderrTail = appendBounded(
          stderrTail,
          chunk.toString("utf8"),
          MAX_BUFFER_BYTES,
        );
      });

      const onAbort = () => {
        if (settled || timedOut) return;
        cancelled = true;
        if (child.pid) {
          terminateProcessGroup(child.pid);
        }
      };

      if (request.signal) {
        if (request.signal.aborted) {
          onAbort();
        } else {
          request.signal.addEventListener("abort", onAbort, { once: true });
        }
      }

      const timeoutHandle = setTimeout(() => {
        if (settled || cancelled) return;
        timedOut = true;
        if (child.pid) {
          terminateProcessGroup(child.pid);
        }
      }, request.timeoutMs);
      timeoutHandle.unref();

      const cleanup = () => {
        clearTimeout(timeoutHandle);
        if (request.signal) {
          request.signal.removeEventListener("abort", onAbort);
        }
      };

      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        const durationMs = Date.now() - startedAt;
        const detail = err.message;
        const errorCategory = classifyProcessError({
          stderrTail: `${stderrTail}\n${detail}`,
          rawStdout,
          exitCode: null,
          timedOut,
          cancelled,
        });
        request.onEvent?.({
          type: "failed",
          agent: adapter.id,
          errorCategory,
          errorDetail: detail,
          durationMs,
        });
        resolve({
          agent: adapter.id,
          family: adapter.family,
          success: false,
          sessionId: null,
          message: "",
          durationMs,
          errorCategory,
          errorDetail: detail,
          stderrTail: stderrTail.trim(),
          cancelled,
          timedOut,
        });
      });

      child.on("close", (exitCode) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (lineRemainder.trim()) {
          handleStdoutLine(lineRemainder);
        }
        const durationMs = Date.now() - startedAt;

        if (cancelled) {
          request.onEvent?.({
            type: "cancelled",
            agent: adapter.id,
            durationMs,
          });
          resolve({
            agent: adapter.id,
            family: adapter.family,
            success: false,
            sessionId: null,
            message: "",
            durationMs,
            errorCategory: "cancelled",
            errorDetail: "review cancelled",
            stderrTail: stderrTail.trim(),
            cancelled: true,
            timedOut: false,
          });
          return;
        }

        if (timedOut) {
          const detail = `${adapter.id} timed out after ${request.timeoutMs}ms`;
          request.onEvent?.({
            type: "failed",
            agent: adapter.id,
            errorCategory: "timeout",
            errorDetail: detail,
            durationMs,
          });
          resolve({
            agent: adapter.id,
            family: adapter.family,
            success: false,
            sessionId: null,
            message: "",
            durationMs,
            errorCategory: "timeout",
            errorDetail: detail,
            stderrTail: stderrTail.trim(),
            cancelled: false,
            timedOut: true,
          });
          return;
        }

        const parsed = adapter.parseOutput({
          stdoutLines,
          rawStdout,
          rawStderr: stderrTail,
          exitCode: sentinelMatched ? 0 : exitCode,
        });

        if (parsed.ok && parsed.message.trim()) {
          request.onEvent?.({
            type: "completed",
            agent: adapter.id,
            sessionId: parsed.sessionId,
            message: parsed.message,
            durationMs,
          });
          resolve({
            agent: adapter.id,
            family: adapter.family,
            success: true,
            sessionId: parsed.sessionId,
            message: parsed.message,
            durationMs,
            stderrTail: stderrTail.trim(),
            cancelled: false,
            timedOut: false,
          });
          return;
        }

        const detail =
          parsed.errorDetail ||
          stderrTail.trim() ||
          `${adapter.id} failed (exitCode=${String(exitCode)})`;
        const errorCategory = classifyProcessError({
          stderrTail: `${stderrTail}\n${detail}`,
          rawStdout,
          exitCode,
          timedOut: false,
          cancelled: false,
        });
        request.onEvent?.({
          type: "failed",
          agent: adapter.id,
          errorCategory,
          errorDetail: detail,
          durationMs,
        });
        resolve({
          agent: adapter.id,
          family: adapter.family,
          success: false,
          sessionId: parsed.sessionId,
          message: "",
          durationMs,
          errorCategory,
          errorDetail: detail,
          stderrTail: stderrTail.trim(),
          cancelled: false,
          timedOut: false,
        });
      });
    });
  } finally {
    if (tempPromptDir) {
      fs.rmSync(tempPromptDir, { recursive: true, force: true });
    }
  }
}
