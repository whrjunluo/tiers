import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CommitSliceResponse, GitStatusResponse } from "@tiers/contracts";
import { getHeadBranch, getHeadCommitSha, GitCommandError, runGit } from "./git.js";

const INTERNAL_EXCLUDES = [
  "docs/superpowers/.workflow-state.yaml",
  "docs/superpowers/.workflow-evidence",
  "docs/superpowers/.workflow-suspended",
  ".worktrees",
];

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || `slice-${crypto.randomBytes(3).toString("hex")}`;
}

async function branchExists(repoRoot: string, branch: string): Promise<boolean> {
  try {
    await runGit(repoRoot, [
      "show-ref",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function createSliceWorktree(
  repoRoot: string,
  options: { slug: string; branch?: string },
): Promise<{ worktreePath: string; branch: string }> {
  const canonicalRoot = fs.realpathSync(repoRoot);
  const headSha = await getHeadCommitSha(canonicalRoot);
  if (!headSha) {
    throw new Error(
      "Cannot create a Git worktree on an unborn repository without an initial commit",
    );
  }

  const slug = sanitizeSlug(options.slug);
  const worktreesDir = path.join(canonicalRoot, ".worktrees");
  fs.mkdirSync(worktreesDir, { recursive: true });

  let worktreePath = path.join(worktreesDir, slug);
  if (fs.existsSync(worktreePath)) {
    worktreePath = path.join(
      worktreesDir,
      `${slug}-${crypto.randomBytes(2).toString("hex")}`,
    );
  }

  const branch = options.branch?.trim() || `tiers/${slug}`;
  if (await branchExists(canonicalRoot, branch)) {
    await runGit(canonicalRoot, ["worktree", "add", worktreePath, branch]);
  } else {
    await runGit(canonicalRoot, [
      "worktree",
      "add",
      "-b",
      branch,
      worktreePath,
    ]);
  }

  return {
    worktreePath: fs.realpathSync(worktreePath),
    branch,
  };
}

function isInternalWorkflowPath(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, "/");
  return (
    norm === ".worktrees" ||
    norm.startsWith(".worktrees/") ||
    norm.startsWith("docs/superpowers/.workflow-")
  );
}

export async function getGitStatusSummary(
  repoRoot: string,
): Promise<GitStatusResponse> {
  const { stdout } = await runGit(repoRoot, [
    "status",
    "--porcelain=v1",
    "-b",
  ]);
  const lines = stdout.split("\n").filter(Boolean);
  let branch = await getHeadBranch(repoRoot);
  let ahead = 0;
  let behind = 0;
  let changedCount = 0;

  for (const line of lines) {
    if (line.startsWith("## ")) {
      const header = line.slice(3);
      const branchPart = header.split("...")[0]?.split(" ")[0]?.trim();
      if (branchPart && branchPart !== "HEAD") {
        branch = branchPart;
      }
      const aheadMatch = /ahead (\d+)/.exec(header);
      const behindMatch = /behind (\d+)/.exec(header);
      if (aheadMatch?.[1]) ahead = Number.parseInt(aheadMatch[1], 10);
      if (behindMatch?.[1]) behind = Number.parseInt(behindMatch[1], 10);
      continue;
    }

    const rawPath = line.slice(3).trim();
    const effectivePath = rawPath.includes(" -> ")
      ? rawPath.split(" -> ").pop() ?? rawPath
      : rawPath;
    if (!isInternalWorkflowPath(effectivePath)) {
      changedCount += 1;
    }
  }

  let isWorktree = false;
  try {
    const dotGit = path.join(fs.realpathSync(repoRoot), ".git");
    isWorktree = fs.statSync(dotGit).isFile();
  } catch {
    isWorktree = false;
  }

  return {
    branch,
    clean: changedCount === 0,
    changedCount,
    ahead,
    behind,
    isWorktree,
  };
}

export async function commitAndPushRepo(
  repoRoot: string,
  options: { message: string; push?: boolean },
): Promise<CommitSliceResponse> {
  const canonicalRoot = fs.realpathSync(repoRoot);
  const headSha = await getHeadCommitSha(canonicalRoot);

  await runGit(canonicalRoot, ["add", "-A"]);
  if (headSha) {
    for (const rel of INTERNAL_EXCLUDES) {
      try {
        await runGit(canonicalRoot, ["reset", "-q", "HEAD", "--", rel]);
      } catch {
        // Ignore paths not present in index/HEAD
      }
    }
  } else {
    await runGit(canonicalRoot, [
      "rm",
      "-r",
      "--cached",
      "--ignore-unmatch",
      "--",
      ...INTERNAL_EXCLUDES,
    ]);
  }

  let hasStagedChanges = false;
  if (headSha) {
    try {
      await runGit(canonicalRoot, ["diff", "--cached", "--quiet"]);
      hasStagedChanges = false;
    } catch (err) {
      if (err instanceof GitCommandError && err.exitCode === 1) {
        hasStagedChanges = true;
      } else {
        throw err;
      }
    }
  } else {
    const { stdout } = await runGit(canonicalRoot, [
      "diff",
      "--cached",
      "--name-only",
    ]);
    hasStagedChanges = stdout.trim().length > 0;
  }

  if (!hasStagedChanges) {
    throw new Error("No workspace changes to commit");
  }

  await runGit(canonicalRoot, ["commit", "-m", options.message]);
  const commitSha = (await getHeadCommitSha(canonicalRoot)) ?? "";
  const branch = await getHeadBranch(canonicalRoot);

  let pushed = false;
  if (options.push) {
    await runGit(canonicalRoot, ["push", "-u", "origin", branch]);
    pushed = true;
  }

  const summary = pushed
    ? `Committed ${commitSha.slice(0, 8)} on ${branch} and pushed to origin`
    : `Committed ${commitSha.slice(0, 8)} on ${branch}`;

  return {
    commitSha,
    branch,
    pushed,
    summary,
  };
}
