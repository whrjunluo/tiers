import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  CheckpointKind,
  DiffFileEntry,
  DiffResponse,
} from "@tiers/contracts";
import {
  assertWithinRepo,
  EMPTY_TREE_SHA,
  getHeadCommitSha,
  runGit,
} from "./git.js";

const INTERNAL_EXCLUDES = [
  "docs/superpowers/.workflow-state.yaml",
  "docs/superpowers/.workflow-evidence",
  "docs/superpowers/.workflow-suspended",
  ".worktrees",
];

function validateSafeRefSegment(value: string, label: string): void {
  if (!/^[A-Za-z0-9._-]+$/.test(value) || value.includes("..")) {
    throw new Error(`Invalid ${label} for git ref: ${value}`);
  }
}

export function formatCheckpointRef(sliceId: string, sequence: number): string {
  validateSafeRefSegment(sliceId, "sliceId");
  if (!Number.isInteger(sequence) || sequence <= 0) {
    throw new Error(`Invalid checkpoint sequence: ${sequence}`);
  }
  return `refs/tiers/checkpoints/${sliceId}/${sequence}`;
}

async function withTempIndex<T>(
  fn: (indexFile: string) => Promise<T>,
): Promise<T> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tiers-idx-"));
  const indexFile = path.join(tmpDir, "index");
  try {
    return await fn(indexFile);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function getWorkingTreeSha(repoRoot: string): Promise<string> {
  return withTempIndex(async (indexFile) => {
    const env = { GIT_INDEX_FILE: indexFile };
    const headSha = await getHeadCommitSha(repoRoot);
    if (headSha) {
      await runGit(repoRoot, ["read-tree", headSha], env);
    } else {
      await runGit(repoRoot, ["read-tree", "--empty"], env);
    }
    await runGit(repoRoot, ["add", "-A"], env);
    await runGit(
      repoRoot,
      ["rm", "-r", "--cached", "--ignore-unmatch", "--", ...INTERNAL_EXCLUDES],
      env,
    );
    const { stdout } = await runGit(repoRoot, ["write-tree"], env);
    return stdout.trim();
  });
}

async function computeDiffStats(
  repoRoot: string,
  fromTreeOrCommit: string,
  toTreeOrCommit: string,
): Promise<{ changedFiles: number; insertions: number; deletions: number }> {
  const { stdout } = await runGit(repoRoot, [
    "diff",
    "--numstat",
    "-M",
    fromTreeOrCommit,
    toTreeOrCommit,
  ]);
  let changedFiles = 0;
  let insertions = 0;
  let deletions = 0;
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [insRaw, delRaw] = trimmed.split("\t");
    changedFiles += 1;
    const ins = Number.parseInt(insRaw ?? "0", 10);
    const del = Number.parseInt(delRaw ?? "0", 10);
    if (!Number.isNaN(ins)) insertions += ins;
    if (!Number.isNaN(del)) deletions += del;
  }
  return { changedFiles, insertions, deletions };
}

export interface CreateCheckpointOptions {
  sliceId: string;
  sequence: number;
  kind: CheckpointKind;
  label: string;
  parentCommitSha?: string | null;
}

export interface CreatedCheckpointData {
  sequence: number;
  kind: CheckpointKind;
  label: string;
  gitRef: string;
  commitSha: string;
  treeSha: string;
  parentCommitSha: string | null;
  changedFiles: number;
  insertions: number;
  deletions: number;
}

export async function createCheckpoint(
  repoRoot: string,
  options: CreateCheckpointOptions,
): Promise<CreatedCheckpointData> {
  const gitRef = formatCheckpointRef(options.sliceId, options.sequence);
  const treeSha = await getWorkingTreeSha(repoRoot);
  const parentCommitSha =
    options.parentCommitSha !== undefined
      ? options.parentCommitSha
      : await getHeadCommitSha(repoRoot);

  const commitArgs = ["commit-tree", treeSha];
  if (parentCommitSha) {
    commitArgs.push("-p", parentCommitSha);
  }
  commitArgs.push("-m", `[tiers:${options.kind}] ${options.label}`);

  const { stdout: commitOut } = await runGit(repoRoot, commitArgs);
  const commitSha = commitOut.trim();

  await runGit(repoRoot, ["update-ref", gitRef, commitSha]);

  const baseForStats = parentCommitSha ?? EMPTY_TREE_SHA;
  const stats = await computeDiffStats(repoRoot, baseForStats, treeSha);

  return {
    sequence: options.sequence,
    kind: options.kind,
    label: options.label,
    gitRef,
    commitSha,
    treeSha,
    parentCommitSha,
    ...stats,
  };
}

export async function diffRefs(
  repoRoot: string,
  fromRef: string,
  toRefOrWorkingTree: string = "WORKING_TREE",
): Promise<DiffResponse> {
  const resolvedTo =
    toRefOrWorkingTree === "WORKING_TREE"
      ? await getWorkingTreeSha(repoRoot)
      : toRefOrWorkingTree;

  const [numstatRes, nameStatusRes, patchRes] = await Promise.all([
    runGit(repoRoot, ["diff", "--numstat", "-M", fromRef, resolvedTo]),
    runGit(repoRoot, ["diff", "--name-status", "-M", fromRef, resolvedTo]),
    runGit(repoRoot, ["diff", "--no-ext-diff", fromRef, resolvedTo]),
  ]);

  const statusMap = new Map<string, string>();
  for (const line of nameStatusRes.stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("\t");
    const status = parts[0] ?? "M";
    const filePath = parts[parts.length - 1] ?? "";
    if (filePath) {
      statusMap.set(filePath, status);
    }
  }

  const files: DiffFileEntry[] = [];
  for (const line of numstatRes.stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("\t");
    const ins = Number.parseInt(parts[0] ?? "0", 10);
    const del = Number.parseInt(parts[1] ?? "0", 10);
    const filePath = parts.slice(2).join("\t");
    files.push({
      path: filePath,
      status: statusMap.get(filePath) ?? "M",
      insertions: Number.isNaN(ins) ? 0 : ins,
      deletions: Number.isNaN(del) ? 0 : del,
    });
  }

  return {
    fromRef,
    toRef: toRefOrWorkingTree,
    files,
    patch: patchRes.stdout,
  };
}

export interface RollbackOptions {
  sliceId: string;
  targetRef: string;
  preRollbackSequence: number;
}

export interface RollbackResult {
  preRollbackCheckpoint: CreatedCheckpointData;
  restoredTreeSha: string;
}

export async function rollbackToCheckpoint(
  repoRoot: string,
  options: RollbackOptions,
): Promise<RollbackResult> {
  const canonicalRoot = fs.realpathSync(repoRoot);
  const preRollbackCheckpoint = await createCheckpoint(canonicalRoot, {
    sliceId: options.sliceId,
    sequence: options.preRollbackSequence,
    kind: "pre_rollback",
    label: `pre-rollback before restoring ${options.targetRef}`,
  });

  const { stdout: treeOut } = await runGit(canonicalRoot, [
    "rev-parse",
    "--verify",
    `${options.targetRef}^{tree}`,
  ]);
  const targetTreeSha = treeOut.trim();

  // Remove files present in current working tree that do not exist in target tree
  const { stdout: diffZ } = await runGit(canonicalRoot, [
    "diff",
    "--name-status",
    "-z",
    preRollbackCheckpoint.treeSha,
    targetTreeSha,
  ]);

  const tokens = diffZ.split("\0").filter((t) => t.length > 0);
  for (let i = 0; i < tokens.length; ) {
    const status = tokens[i] ?? "";
    if (status.startsWith("R") || status.startsWith("C")) {
      const oldPath = tokens[i + 1];
      if (oldPath) {
        const absOld = assertWithinRepo(canonicalRoot, oldPath);
        fs.rmSync(absOld, { force: true });
      }
      i += 3;
      continue;
    }
    const filePath = tokens[i + 1];
    if (status === "D" && filePath) {
      const absPath = assertWithinRepo(canonicalRoot, filePath);
      fs.rmSync(absPath, { force: true });
    }
    i += 2;
  }

  // Restore target tree contents using an isolated index without touching .git/index or HEAD
  await withTempIndex(async (indexFile) => {
    const env = { GIT_INDEX_FILE: indexFile };
    await runGit(canonicalRoot, ["read-tree", targetTreeSha], env);
    const prefix = canonicalRoot.endsWith(path.sep)
      ? canonicalRoot
      : `${canonicalRoot}${path.sep}`;
    await runGit(
      canonicalRoot,
      ["checkout-index", "-a", "-f", `--prefix=${prefix}`],
      env,
    );
  });

  return {
    preRollbackCheckpoint,
    restoredTreeSha: targetTreeSha,
  };
}

export async function listCheckpointRefs(
  repoRoot: string,
  sliceId?: string,
): Promise<Array<{ gitRef: string; commitSha: string }>> {
  if (sliceId) {
    validateSafeRefSegment(sliceId, "sliceId");
  }
  const prefix = sliceId
    ? `refs/tiers/checkpoints/${sliceId}`
    : "refs/tiers/checkpoints";
  const { stdout } = await runGit(repoRoot, [
    "for-each-ref",
    "--format=%(refname)\t%(objectname)",
    prefix,
  ]);
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [gitRef, commitSha] = line.split("\t");
      return { gitRef: gitRef ?? "", commitSha: commitSha ?? "" };
    });
}

export async function deleteCheckpointRefs(
  repoRoot: string,
  sliceId: string,
): Promise<number> {
  const refs = await listCheckpointRefs(repoRoot, sliceId);
  for (const ref of refs) {
    await runGit(repoRoot, ["update-ref", "-d", ref.gitRef]);
  }
  return refs.length;
}
