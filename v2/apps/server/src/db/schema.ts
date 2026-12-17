import type { DatabaseSync } from "node:sqlite";

export function initializeSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      command_id TEXT NOT NULL,
      type TEXT NOT NULL,
      slice_id TEXT,
      timestamp TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_events_slice_seq ON events(slice_id, sequence);
    CREATE INDEX IF NOT EXISTS idx_events_command ON events(command_id);

    CREATE TABLE IF NOT EXISTS command_receipts (
      command_id TEXT PRIMARY KEY,
      command_type TEXT NOT NULL,
      first_sequence INTEGER NOT NULL,
      last_sequence INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      repo_root TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS slices (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id),
      repo_root TEXT NOT NULL,
      branch TEXT NOT NULL,
      title TEXT NOT NULL,
      goal TEXT NOT NULL,
      risk_profile TEXT NOT NULL,
      status TEXT NOT NULL,
      scope_paths_json TEXT NOT NULL,
      non_goals_json TEXT NOT NULL,
      require_business_check INTEGER NOT NULL,
      require_fidelity_check INTEGER NOT NULL,
      require_cross_review INTEGER NOT NULL,
      latest_checkpoint_id TEXT,
      user_verified_at TEXT,
      residual_risks TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_slices_project ON slices(project_id, updated_at);

    CREATE TABLE IF NOT EXISTS checkpoints (
      id TEXT PRIMARY KEY,
      slice_id TEXT NOT NULL REFERENCES slices(id),
      sequence INTEGER NOT NULL,
      kind TEXT NOT NULL,
      label TEXT NOT NULL,
      git_ref TEXT NOT NULL,
      commit_sha TEXT NOT NULL,
      tree_sha TEXT NOT NULL,
      parent_commit_sha TEXT,
      changed_files INTEGER NOT NULL,
      insertions INTEGER NOT NULL,
      deletions INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(slice_id, sequence)
    );

    CREATE TABLE IF NOT EXISTS verifications (
      id TEXT PRIMARY KEY,
      slice_id TEXT NOT NULL REFERENCES slices(id),
      checkpoint_id TEXT NOT NULL REFERENCES checkpoints(id),
      tree_sha TEXT NOT NULL,
      kind TEXT NOT NULL,
      command TEXT NOT NULL,
      exit_code INTEGER,
      passed INTEGER NOT NULL,
      observed_by TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      summary TEXT NOT NULL,
      log_tail TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_verifications_slice ON verifications(slice_id, created_at);

    CREATE TABLE IF NOT EXISTS decisions (
      id TEXT PRIMARY KEY,
      slice_id TEXT NOT NULL REFERENCES slices(id),
      question TEXT NOT NULL,
      options_json TEXT NOT NULL,
      status TEXT NOT NULL,
      selected_option TEXT,
      resolution_note TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY,
      slice_id TEXT NOT NULL REFERENCES slices(id),
      checkpoint_id TEXT NOT NULL REFERENCES checkpoints(id),
      tree_sha TEXT NOT NULL,
      orchestrator_family TEXT NOT NULL,
      policy TEXT NOT NULL,
      outcome TEXT NOT NULL,
      reviewers_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS findings (
      id TEXT PRIMARY KEY,
      review_session_id TEXT NOT NULL REFERENCES reviews(id),
      slice_id TEXT NOT NULL REFERENCES slices(id),
      source_agents_json TEXT NOT NULL,
      severity TEXT NOT NULL,
      file_path TEXT NOT NULL,
      line_range_json TEXT,
      title TEXT NOT NULL,
      rationale TEXT NOT NULL,
      suggested_fix TEXT,
      disposition TEXT NOT NULL,
      disposition_note TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS learnings (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      category TEXT NOT NULL,
      note TEXT NOT NULL,
      source_slice_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS provider_health (
      agent TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      routing_priority TEXT NOT NULL,
      recommended_timeout_ms INTEGER NOT NULL,
      recent_outcomes_json TEXT NOT NULL,
      timeout_count INTEGER NOT NULL,
      consecutive_failures INTEGER NOT NULL,
      consecutive_successes INTEGER NOT NULL,
      last_duration_ms INTEGER,
      last_error TEXT,
      last_error_category TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS agent_turns (
      id TEXT PRIMARY KEY,
      slice_id TEXT NOT NULL REFERENCES slices(id),
      agent TEXT NOT NULL,
      family TEXT NOT NULL,
      role TEXT NOT NULL,
      mode TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL,
      provider_session_id TEXT,
      response TEXT NOT NULL,
      error_category TEXT,
      error_detail TEXT,
      duration_ms INTEGER NOT NULL,
      checkpoint_id TEXT,
      created_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_agent_turns_slice ON agent_turns(slice_id, created_at);
  `);
}
