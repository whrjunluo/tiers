import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  OrchestrationEventSchema,
  type LearningRecord,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type ProjectRecord,
  type SliceRecord,
} from "@tiers/contracts";
import {
  createEmptyState,
  decide,
  replayState,
  type ControlPlaneState,
} from "@tiers/core";
import { initializeSchema } from "./schema.js";

interface EventRow {
  sequence: number;
  event_id: string;
  command_id: string;
  type: string;
  slice_id: string | null;
  timestamp: string;
  payload_json: string;
}

interface ReceiptRow {
  command_id: string;
  first_sequence: number;
  last_sequence: number;
}

export class SqliteEventStore {
  private readonly db: DatabaseSync;
  private state: ControlPlaneState;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath, { timeout: 5000 });
    initializeSchema(this.db);
    this.state = this.loadStateFromEvents();
  }

  close(): void {
    this.db.close();
  }

  getDatabase(): DatabaseSync {
    return this.db;
  }

  getState(): ControlPlaneState {
    return this.state;
  }

  private loadStateFromEvents(): ControlPlaneState {
    const rows = this.db
      .prepare(
        "SELECT sequence, event_id, command_id, type, slice_id, timestamp, payload_json FROM events ORDER BY sequence ASC",
      )
      .all() as unknown as EventRow[];

    const events = rows.map((row) => this.rowToEvent(row));
    return replayState(createEmptyState(), events);
  }

  private rowToEvent(row: EventRow): OrchestrationEvent {
    const raw: Record<string, unknown> = {
      sequence: row.sequence,
      eventId: row.event_id,
      commandId: row.command_id,
      timestamp: row.timestamp,
      type: row.type,
      payload: JSON.parse(row.payload_json) as unknown,
    };
    if (row.slice_id !== null) {
      raw.sliceId = row.slice_id;
    }
    return OrchestrationEventSchema.parse(raw);
  }

  replayEvents(fromSequenceExclusive: number): OrchestrationEvent[] {
    const rows = this.db
      .prepare(
        "SELECT sequence, event_id, command_id, type, slice_id, timestamp, payload_json FROM events WHERE sequence > ? ORDER BY sequence ASC",
      )
      .all(fromSequenceExclusive) as unknown as EventRow[];
    return rows.map((row) => this.rowToEvent(row));
  }

  dispatch(command: OrchestrationCommand): OrchestrationEvent[] {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existingReceipt = this.db
        .prepare(
          "SELECT command_id, first_sequence, last_sequence FROM command_receipts WHERE command_id = ?",
        )
        .get(command.commandId) as unknown as ReceiptRow | undefined;

      if (existingReceipt) {
        const existingRows = this.db
          .prepare(
            "SELECT sequence, event_id, command_id, type, slice_id, timestamp, payload_json FROM events WHERE sequence >= ? AND sequence <= ? ORDER BY sequence ASC",
          )
          .all(
            existingReceipt.first_sequence,
            existingReceipt.last_sequence,
          ) as unknown as EventRow[];
        this.db.exec("COMMIT");
        return existingRows.map((row) => this.rowToEvent(row));
      }

      const now = new Date().toISOString();
      const events = decide(this.state, command, {
        now,
        nextId: () => crypto.randomUUID(),
      });

      if (events.length === 0) {
        this.db.exec("COMMIT");
        return [];
      }

      const insertEvent = this.db.prepare(
        "INSERT INTO events (sequence, event_id, command_id, type, slice_id, timestamp, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
      );

      for (const event of events) {
        insertEvent.run(
          event.sequence,
          event.eventId,
          event.commandId,
          event.type,
          event.sliceId ?? null,
          event.timestamp,
          JSON.stringify(event.payload),
        );
        this.projectEvent(event);
      }

      this.db
        .prepare(
          "INSERT INTO command_receipts (command_id, command_type, first_sequence, last_sequence, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(
          command.commandId,
          command.type,
          events[0]!.sequence,
          events[events.length - 1]!.sequence,
          now,
        );

      this.db.exec("COMMIT");
      this.state = replayState(this.state, events);
      return events;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure if transaction already aborted
      }
      throw err;
    }
  }

  private projectEvent(event: OrchestrationEvent): void {
    switch (event.type) {
      case "project.registered": {
        const p = event.payload.project;
        this.db
          .prepare(
            `INSERT INTO projects (id, name, repo_root, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               repo_root = excluded.repo_root,
               updated_at = excluded.updated_at`,
          )
          .run(p.id, p.name, p.repoRoot, p.createdAt, p.updatedAt);
        return;
      }

      case "slice.upserted": {
        const s = event.payload.slice;
        this.db
          .prepare(
            `INSERT INTO slices (
               id, project_id, repo_root, branch, title, goal, risk_profile, status,
               scope_paths_json, non_goals_json, require_business_check, require_fidelity_check,
               require_cross_review, latest_checkpoint_id, user_verified_at, residual_risks,
               completed_at, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               branch = excluded.branch,
               title = excluded.title,
               goal = excluded.goal,
               risk_profile = excluded.risk_profile,
               status = excluded.status,
               scope_paths_json = excluded.scope_paths_json,
               non_goals_json = excluded.non_goals_json,
               require_business_check = excluded.require_business_check,
               require_fidelity_check = excluded.require_fidelity_check,
               require_cross_review = excluded.require_cross_review,
               updated_at = excluded.updated_at`,
          )
          .run(
            s.id,
            s.projectId,
            s.repoRoot,
            s.branch,
            s.title,
            s.goal,
            s.riskProfile,
            s.status,
            JSON.stringify(s.scopePaths),
            JSON.stringify(s.nonGoals),
            s.requireBusinessCheck ? 1 : 0,
            s.requireFidelityCheck ? 1 : 0,
            s.requireCrossReview ? 1 : 0,
            s.latestCheckpointId,
            s.userVerifiedAt,
            s.residualRisks,
            s.completedAt,
            s.createdAt,
            s.updatedAt,
          );
        return;
      }

      case "checkpoint.created": {
        const cp = event.payload.checkpoint;
        this.db
          .prepare(
            `INSERT INTO checkpoints (
               id, slice_id, sequence, kind, label, git_ref, commit_sha, tree_sha,
               parent_commit_sha, changed_files, insertions, deletions, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            cp.id,
            cp.sliceId,
            cp.sequence,
            cp.kind,
            cp.label,
            cp.gitRef,
            cp.commitSha,
            cp.treeSha,
            cp.parentCommitSha,
            cp.changedFiles,
            cp.insertions,
            cp.deletions,
            cp.createdAt,
          );
        this.db
          .prepare(
            "UPDATE slices SET latest_checkpoint_id = ?, updated_at = ? WHERE id = ?",
          )
          .run(cp.id, event.timestamp, cp.sliceId);
        return;
      }

      case "verification.recorded": {
        const v = event.payload.verification;
        this.db
          .prepare(
            `INSERT INTO verifications (
               id, slice_id, checkpoint_id, tree_sha, kind, command, exit_code, passed,
               observed_by, duration_ms, summary, log_tail, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            v.id,
            v.sliceId,
            v.checkpointId,
            v.treeSha,
            v.kind,
            v.command,
            v.exitCode,
            v.passed ? 1 : 0,
            v.observedBy,
            v.durationMs,
            v.summary,
            v.logTail,
            v.createdAt,
          );
        this.db
          .prepare("UPDATE slices SET updated_at = ? WHERE id = ?")
          .run(event.timestamp, v.sliceId);
        return;
      }

      case "decision.created": {
        const d = event.payload.decision;
        this.db
          .prepare(
            `INSERT INTO decisions (
               id, slice_id, question, options_json, status, selected_option,
               resolution_note, created_at, resolved_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            d.id,
            d.sliceId,
            d.question,
            JSON.stringify(d.options),
            d.status,
            d.selectedOption,
            d.resolutionNote,
            d.createdAt,
            d.resolvedAt,
          );
        this.db
          .prepare("UPDATE slices SET status = 'framing', updated_at = ? WHERE id = ?")
          .run(event.timestamp, d.sliceId);
        return;
      }

      case "decision.resolved": {
        const p = event.payload;
        this.db
          .prepare(
            `UPDATE decisions
             SET status = 'resolved', selected_option = ?, resolution_note = ?, resolved_at = ?
             WHERE id = ?`,
          )
          .run(p.selectedOption, p.resolutionNote, p.resolvedAt, p.decisionId);
        this.db
          .prepare("UPDATE slices SET updated_at = ? WHERE id = ?")
          .run(event.timestamp, event.sliceId);
        return;
      }

      case "review.started": {
        const r = event.payload.session;
        this.db
          .prepare(
            `INSERT INTO reviews (
               id, slice_id, checkpoint_id, tree_sha, orchestrator_family, policy,
               outcome, reviewers_json, created_at, finished_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            r.id,
            r.sliceId,
            r.checkpointId,
            r.treeSha,
            r.orchestratorFamily,
            r.policy,
            r.outcome,
            JSON.stringify(r.reviewers),
            r.createdAt,
            r.finishedAt,
          );
        return;
      }

      case "review.updated": {
        this.db
          .prepare("UPDATE reviews SET reviewers_json = ? WHERE id = ?")
          .run(
            JSON.stringify(event.payload.reviewers),
            event.payload.reviewSessionId,
          );
        return;
      }

      case "review.finished": {
        const p = event.payload;
        this.db
          .prepare(
            "UPDATE reviews SET outcome = ?, reviewers_json = ?, finished_at = ? WHERE id = ?",
          )
          .run(
            p.outcome,
            JSON.stringify(p.reviewers),
            p.finishedAt,
            p.reviewSessionId,
          );
        const insertFinding = this.db.prepare(
          `INSERT INTO findings (
             id, review_session_id, slice_id, source_agents_json, severity,
             file_path, line_range_json, title, rationale, suggested_fix,
             disposition, disposition_note, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const f of p.findings) {
          insertFinding.run(
            f.id,
            f.reviewSessionId,
            f.sliceId,
            JSON.stringify(f.sourceAgents),
            f.severity,
            f.filePath,
            f.lineRange ? JSON.stringify(f.lineRange) : null,
            f.title,
            f.rationale,
            f.suggestedFix ?? null,
            f.disposition,
            f.dispositionNote ?? null,
            f.updatedAt,
          );
        }
        return;
      }

      case "finding.adjudicated": {
        const p = event.payload;
        this.db
          .prepare(
            "UPDATE findings SET disposition = ?, disposition_note = ?, updated_at = ? WHERE id = ?",
          )
          .run(p.disposition, p.dispositionNote ?? null, p.updatedAt, p.findingId);
        return;
      }

      case "slice.user_verified": {
        this.db
          .prepare(
            "UPDATE slices SET user_verified_at = ?, updated_at = ? WHERE id = ?",
          )
          .run(event.payload.verifiedAt, event.timestamp, event.sliceId);
        return;
      }

      case "slice.completed": {
        this.db
          .prepare(
            "UPDATE slices SET status = 'completed', completed_at = ?, residual_risks = ?, updated_at = ? WHERE id = ?",
          )
          .run(
            event.payload.completedAt,
            event.payload.residualRisks,
            event.timestamp,
            event.sliceId,
          );
        return;
      }

      case "slice.archived": {
        this.db
          .prepare("UPDATE slices SET status = 'archived', updated_at = ? WHERE id = ?")
          .run(event.timestamp, event.sliceId);
        return;
      }

      case "learning.recorded": {
        const l = event.payload.learning;
        this.db
          .prepare(
            `INSERT INTO learnings (id, project_id, category, note, source_slice_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            l.id,
            l.projectId,
            l.category,
            l.note,
            l.sourceSliceId,
            l.createdAt,
          );
        return;
      }
    }
  }

  // Read-only queries (zero write locks, zero disk side effects)
  listProjects(): ProjectRecord[] {
    return Object.values(this.state.projects).sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
  }

  findProjectByRepoRoot(repoRoot: string): ProjectRecord | null {
    return (
      Object.values(this.state.projects).find((p) => p.repoRoot === repoRoot) ??
      null
    );
  }

  listSlices(filter?: { projectId?: string; status?: string }): SliceRecord[] {
    return Object.values(this.state.slices)
      .filter((s) => {
        if (filter?.projectId && s.projectId !== filter.projectId) return false;
        if (filter?.status && s.status !== filter.status) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  listLearnings(projectId?: string): LearningRecord[] {
    return this.state.learnings.filter((l) =>
      projectId ? l.projectId === projectId || l.projectId === null : true,
    );
  }
}
