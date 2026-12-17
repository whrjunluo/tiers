import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export class GitCommandError extends Error {
  readonly args: string[];
  readonly exitCode: number | null;
  readonly stderr: string;

  constructor(
    message: string,
    args: string[],
    exitCode: number | null,
    stderr: string,
  ) {
    super(message);
    this.name = "GitCommandError";
    this.args = args;
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

export async function runGit(
  repoRoot: string,
  args: string[],
  envOverrides?: Record<string, string | undefined>,
): Promise<{ stdout: string; stderr: string }> {
  try {
    const env = envOverrides ? { ...process.env, ...envOverrides } : process.env;
    const result = await execFileAsync("git", ["-C", repoRoot, ...args], {
      env,
      maxBuffer: 32 * 1024 * 1024,
      encoding: "utf8",
    });
    return {
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  } catch (err: unknown) {
    const e = err as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    const stderr = (e.stderr ?? "").trim();
    const exitCode = typeof e.code === "number" ? e.code : null;
    throw new GitCommandError(
      `git ${args.join(" ")} failed${stderr ? `: ${stderr}` : ""}`,
      args,
      exitCode,
      stderr,
    );
  }
}

export function assertWithinRepo(repoRoot: string, targetPath: string): string {
  const canonicalRoot = fs.realpathSync(repoRoot);
  const resolved = path.resolve(canonicalRoot, targetPath);
  const rel = path.relative(canonicalRoot, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path escapes repository boundary: ${targetPath}`);
  }
  return resolved;
}

export async function isGitRepo(dir: string): Promise<boolean> {
  try {
    const { stdout } = await runGit(dir, ["rev-parse", "--is-inside-work-tree"]);
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

export async function resolveCanonicalRepoRoot(dir: string): Promise<string> {
  const resolvedDir = fs.realpathSync(dir);
  try {
    const { stdout } = await runGit(resolvedDir, [
      "rev-parse",
      "--show-toplevel",
    ]);
    const top = stdout.trim();
    return top ? fs.realpathSync(top) : resolvedDir;
  } catch {
    return resolvedDir;
  }
}

export async function getHeadBranch(repoRoot: string): Promise<string> {
  try {
    const { stdout } = await runGit(repoRoot, [
      "symbolic-ref",
      "--quiet",
      "--short",
      "HEAD",
    ]);
    return stdout.trim() || "detached";
  } catch {
    return "detached";
  }
}

export async function getHeadCommitSha(
  repoRoot: string,
): Promise<string | null> {
  try {
    const { stdout } = await runGit(repoRoot, [
      "rev-parse",
      "--verify",
      "HEAD",
    ]);
    const sha = stdout.trim();
    return sha || null;
  } catch {
    return null;
  }
}
