---
name: tiers
description: Use for development tasks to frame the slice, record real checkpoints, run server-observed verification, and trigger cross-provider review when needed.
---

# tiers v2

You have `tiers` MCP tools backed by a local control plane. Keep state in the server—never hand-edit state files or claim test passes without server-observed output.

1. **Frame**: Call `tiers_slice_upsert` once at task start with goal and `riskProfile` (`quick` | `standard` | `strict`). If a genuine product or irreversible boundary is ambiguous, pass `blockingQuestion` and pause until resolved.
2. **Checkpoint**: Before and after substantial edits (or risky refactors), call `tiers_checkpoint_create` so the workspace has clean Git ref snapshots.
3. **Verify**: Run checks via `tiers_verify_run` (not raw claim). Never report passing unless `passed: true` on the latest code tree.
4. **Review & Complete**: For `strict` changes or when requested, run `tiers_review_request` and resolve open findings before calling `tiers_slice_complete`.
