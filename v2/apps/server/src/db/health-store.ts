import type { DatabaseSync } from "node:sqlite";
import {
  ProviderHealthRecordSchema,
  type ProviderHealthRecord,
} from "@tiers/contracts";
import type { HealthStore } from "@tiers/providers";

interface ProviderHealthRow {
  agent: string;
  status: string;
  routing_priority: string;
  recommended_timeout_ms: number;
  recent_outcomes_json: string;
  timeout_count: number;
  consecutive_failures: number;
  consecutive_successes: number;
  last_duration_ms: number | null;
  last_error: string | null;
  last_error_category: string | null;
  updated_at: string | null;
}

function rowToRecord(row: ProviderHealthRow): ProviderHealthRecord {
  return ProviderHealthRecordSchema.parse({
    agent: row.agent,
    status: row.status,
    routingPriority: row.routing_priority,
    recommendedTimeoutMs: row.recommended_timeout_ms,
    recentOutcomes: JSON.parse(row.recent_outcomes_json) as unknown,
    timeoutCount: row.timeout_count,
    consecutiveFailures: row.consecutive_failures,
    consecutiveSuccesses: row.consecutive_successes,
    lastDurationMs: row.last_duration_ms,
    lastError: row.last_error,
    lastErrorCategory: row.last_error_category,
    updatedAt: row.updated_at,
  });
}

export class SqliteHealthStore implements HealthStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  get(agent: string): ProviderHealthRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM provider_health WHERE agent = ?")
      .get(agent) as unknown as ProviderHealthRow | undefined;
    return row ? rowToRecord(row) : undefined;
  }

  set(agent: string, record: ProviderHealthRecord): void {
    this.db
      .prepare(
        `INSERT INTO provider_health (
           agent, status, routing_priority, recommended_timeout_ms, recent_outcomes_json,
           timeout_count, consecutive_failures, consecutive_successes,
           last_duration_ms, last_error, last_error_category, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(agent) DO UPDATE SET
           status = excluded.status,
           routing_priority = excluded.routing_priority,
           recommended_timeout_ms = excluded.recommended_timeout_ms,
           recent_outcomes_json = excluded.recent_outcomes_json,
           timeout_count = excluded.timeout_count,
           consecutive_failures = excluded.consecutive_failures,
           consecutive_successes = excluded.consecutive_successes,
           last_duration_ms = excluded.last_duration_ms,
           last_error = excluded.last_error,
           last_error_category = excluded.last_error_category,
           updated_at = excluded.updated_at`,
      )
      .run(
        agent,
        record.status,
        record.routingPriority,
        record.recommendedTimeoutMs,
        JSON.stringify(record.recentOutcomes),
        record.timeoutCount,
        record.consecutiveFailures,
        record.consecutiveSuccesses,
        record.lastDurationMs,
        record.lastError,
        record.lastErrorCategory,
        record.updatedAt,
      );
  }

  delete(agent: string): void {
    this.db.prepare("DELETE FROM provider_health WHERE agent = ?").run(agent);
  }

  clear(): void {
    this.db.prepare("DELETE FROM provider_health").run();
  }

  getAll(): Record<string, ProviderHealthRecord> {
    const rows = this.db
      .prepare("SELECT * FROM provider_health")
      .all() as unknown as ProviderHealthRow[];
    const result: Record<string, ProviderHealthRecord> = {};
    for (const row of rows) {
      result[row.agent] = rowToRecord(row);
    }
    return result;
  }
}
