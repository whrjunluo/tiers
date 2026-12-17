import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  commitAndPushRepo,
  createCheckpoint,
  createSliceWorktree,
  deleteCheckpointRefs,
  diffRefs,
  getGitStatusSummary,
  getWorkingTreeSha,
  listCheckpointRefs,
  resolveCanonicalRepoRoot,
  rollbackToCheckpoint,
} from "./index.js";

const tempDirs: string[] = [];

function makeTempRepo(withInitialCommit = true): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tiers-git-test-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "config", "user.email", "test@example.invalid"]);
  execFileSync("git", ["-C", dir, "config", "user.name", "Test User"]);
  if (withInitialCommit) {
    fs.writeFileSync(path.join(dir, "README.md"), "# demo\n", "utf8");
    execFileSync("git", ["-C", dir, "add", "README.md"]);
    execFileSync("git", ["-C", dir, "commit", "-q", "-m", "initial"]);
  }
  return fs.realpathSync(dir);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@tiers/git-checkpoint", () => {
  it("creates hidden ref checkpoints without polluting git status, log, or stash", async () => {
    const repo = makeTempRepo(true);
    fs.writeFileSync(path.join(repo, "app.ts"), "export const x = 1;\n", "utf8");

    const statusBefore = execFileSync("git", ["-C", repo, "status", "--porcelain"], {
      encoding: "utf8",
    });
    const logBefore = execFileSync("git", ["-C", repo, "log", "--oneline"], {
      encoding: "utf8",
    });

    const cp1 = await createCheckpoint(repo, {
      sliceId: "slice-1",
      sequence: 1,
      kind: "turn",
      label: "add app.ts",
    });

    expect(cp1.gitRef).toBe("refs/tiers/checkpoints/slice-1/1");
    expect(cp1.changedFiles).toBe(1);
    expect(cp1.insertions).toBe(1);

    const statusAfter = execFileSync("git", ["-C", repo, "status", "--porcelain"], {
      encoding: "utf8",
    });
    const logAfter = execFileSync("git", ["-C", repo, "log", "--oneline"], {
      encoding: "utf8",
    });
    const stashAfter = execFileSync("git", ["-C", repo, "stash", "list"], {
      encoding: "utf8",
    });

    expect(statusAfter).toBe(statusBefore);
    expect(logAfter).toBe(logBefore);
    expect(stashAfter).toBe("");
  });

  it("supports unborn repositories without an initial commit", async () => {
    const repo = makeTempRepo(false);
    fs.writeFileSync(path.join(repo, "init.txt"), "hello\n", "utf8");

    const cp = await createCheckpoint(repo, {
      sliceId: "slice-unborn",
      sequence: 1,
      kind: "manual",
      label: "first snapshot",
    });

    expect(cp.parentCommitSha).toBeNull();
    expect(cp.changedFiles).toBe(1);
    expect(await listCheckpointRefs(repo, "slice-unborn")).toHaveLength(1);
  });

  it("excludes internal workflow files from working tree sha", async () => {
    const repo = makeTempRepo(true);
    const sha1 = await getWorkingTreeSha(repo);

    fs.mkdirSync(path.join(repo, "docs/superpowers/.workflow-evidence"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(repo, "docs/superpowers/.workflow-state.yaml"),
      "task: demo\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(repo, "docs/superpowers/.workflow-evidence/test.txt"),
      "result: PASS\n",
      "utf8",
    );

    const sha2 = await getWorkingTreeSha(repo);
    expect(sha2).toBe(sha1);
  });

  it("diffs checkpoints and safely rolls back with pre_rollback snapshot", async () => {
    const repo = makeTempRepo(true);
    fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 1;\n", "utf8");

    const cp1 = await createCheckpoint(repo, {
      sliceId: "slice-rb",
      sequence: 1,
      kind: "manual",
      label: "v1",
    });

    fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 2;\n", "utf8");
    fs.writeFileSync(path.join(repo, "extra.ts"), "export const extra = true;\n", "utf8");

    const diffWorking = await diffRefs(repo, cp1.gitRef, "WORKING_TREE");
    expect(diffWorking.files.map((f) => f.path).sort()).toEqual(["a.ts", "extra.ts"]);
    expect(diffWorking.patch).toContain("export const a = 2;");

    const rollback = await rollbackToCheckpoint(repo, {
      sliceId: "slice-rb",
      targetRef: cp1.gitRef,
      preRollbackSequence: 2,
    });

    expect(rollback.restoredTreeSha).toBe(cp1.treeSha);
    expect(fs.readFileSync(path.join(repo, "a.ts"), "utf8")).toBe(
      "export const a = 1;\n",
    );
    expect(fs.existsSync(path.join(repo, "extra.ts"))).toBe(false);

    // Pre-rollback snapshot preserved the rolled-back state cleanly
    const diffBack = await diffRefs(
      repo,
      cp1.gitRef,
      rollback.preRollbackCheckpoint.gitRef,
    );
    expect(diffBack.files.map((f) => f.path).sort()).toEqual(["a.ts", "extra.ts"]);

    const deleted = await deleteCheckpointRefs(repo, "slice-rb");
    expect(deleted).toBe(2);
    expect(await listCheckpointRefs(repo, "slice-rb")).toHaveLength(0);
    expect(await resolveCanonicalRepoRoot(repo)).toBe(repo);
  });

  it("creates isolated worktrees, summarizes git status, and commits/pushes cleanly", async () => {
    const bareRemote = fs.mkdtempSync(
      path.join(os.tmpdir(), "tiers-git-remote-"),
    );
    tempDirs.push(bareRemote);
    execFileSync("git", ["init", "--bare", "-q", bareRemote]);

    const repo = makeTempRepo(true);
    execFileSync("git", ["-C", repo, "remote", "add", "origin", bareRemote]);

    const wt = await createSliceWorktree(repo, {
      slug: "Feature Auth Flow!",
    });
    expect(wt.branch).toBe("tiers/feature-auth-flow");
    expect(wt.worktreePath).toContain(".worktrees");
    expect(fs.existsSync(path.join(wt.worktreePath, "README.md"))).toBe(true);

    // Editing inside the worktree does not dirty the main repository working tree
    fs.writeFileSync(
      path.join(wt.worktreePath, "auth.ts"),
      "export const ok = true;\n",
      "utf8",
    );
    const mainStatus = await getGitStatusSummary(repo);
    expect(mainStatus.clean).toBe(true);
    expect(mainStatus.isWorktree).toBe(false);

    const wtStatus = await getGitStatusSummary(wt.worktreePath);
    expect(wtStatus.clean).toBe(false);
    expect(wtStatus.changedCount).toBe(1);
    expect(wtStatus.branch).toBe("tiers/feature-auth-flow");
    expect(wtStatus.isWorktree).toBe(true);

    const committed = await commitAndPushRepo(wt.worktreePath, {
      message: "feat: add auth helper",
      push: true,
    });
    expect(committed.pushed).toBe(true);
    expect(committed.branch).toBe("tiers/feature-auth-flow");
    expect(committed.commitSha).toMatch(/^[0-9a-f]{40}$/);

    const wtAfter = await getGitStatusSummary(wt.worktreePath);
    expect(wtAfter.clean).toBe(true);

    const remoteBranch = execFileSync(
      "git",
      ["--git-dir", bareRemote, "rev-parse", "--verify", "refs/heads/tiers/feature-auth-flow"],
      { encoding: "utf8" },
    ).trim();
    expect(remoteBranch).toBe(committed.commitSha);
  });
});
