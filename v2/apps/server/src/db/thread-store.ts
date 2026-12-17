import type { DatabaseSync } from "node:sqlite";
import {
  AgentTurnRecordSchema,
  type AgentTurnRecord,
  type AgentTurnStatus,
  type ErrorCategory,
} from "@tiers/contracts";

interface AgentTurnRow {
  id: string;
  slice_id: string;
  agent: string;
  family: string;
  role: string;
  mode: string;
  prompt: string;
  status: string;
  provider_session_id: string | null;
  response: string;
  error_category: string | null;
  error_detail: string | null;
  duration_ms: number;
  checkpoint_id: string | null;
  created_at: string;
  finished_at: string | null;
}

function rowToRecord(row: AgentTurnRow): AgentTurnRecord {
  return AgentTurnRecordSchema.parse({
    id: row.id,
    sliceId: row.slice_id,
    agent: row.agent,
    family: row.family,
    role: row.role,
    mode: row.mode,
    prompt: row.prompt,
    status: row.status,
    providerSessionId: row.provider_session_id,
    response: row.response,
    errorCategory: row.error_category,
    errorDetail: row.error_detail,
    durationMs: row.duration_ms,
    checkpointId: row.checkpoint_id,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  });
}

export class SqliteThreadStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  insert(turn: AgentTurnRecord): void {
    this.db
      .prepare(
        `INSERT INTO agent_turns (
           id, slice_id, agent, family, role, mode, prompt, status,
           provider_session_id, response, error_category, error_detail,
           duration_ms, checkpoint_id, created_at, finished_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        turn.id,
        turn.sliceId,
        turn.agent,
        turn.family,
        turn.role,
        turn.mode,
        turn.prompt,
        turn.status,
        turn.providerSessionId,
        turn.response,
        turn.errorCategory,
        turn.errorDetail,
        turn.durationMs,
        turn.checkpointId,
        turn.createdAt,
        turn.finishedAt,
      );
  }

  update(
    id: string,
    patch: {
      status: AgentTurnStatus;
      providerSessionId: string | null;
      response: string;
      errorCategory: ErrorCategory | null;
      errorDetail: string | null;
      durationMs: number;
      checkpointId: string | null;
      finishedAt: string | null;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE agent_turns SET
           status = ?,
           provider_session_id = ?,
           response = ?,
           error_category = ?,
           error_detail = ?,
           duration_ms = ?,
           checkpoint_id = ?,
           finished_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.status,
        patch.providerSessionId,
        patch.response,
        patch.errorCategory,
        patch.errorDetail,
        patch.durationMs,
        patch.checkpointId,
        patch.finishedAt,
        id,
      );
  }

  get(id: string): AgentTurnRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM agent_turns WHERE id = ?")
      .get(id) as unknown as AgentTurnRow | undefined;
    return row ? rowToRecord(row) : undefined;
  }

  listBySlice(sliceId: string): AgentTurnRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM agent_turns WHERE slice_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(sliceId) as unknown as AgentTurnRow[];
    return rows.map(rowToRecord);
  }

  getLatestSessionId(sliceId: string, agent: string): string | null {
    const row = this.db
      .prepare(
        `SELECT provider_session_id FROM agent_turns
         WHERE slice_id = ? AND agent = ? AND provider_session_id IS NOT NULL
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(sliceId, agent) as { provider_session_id?: string } | undefined;
    return row?.provider_session_id ?? null;
  }
}
