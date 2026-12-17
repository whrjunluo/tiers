import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ProviderHealthRecord, RiskProfile } from "@tiers/contracts";
import { isGitRepo, resolveCanonicalRepoRoot } from "@tiers/git-checkpoint";
import type { HealthStore, ProviderRegistry } from "@tiers/providers";
import type { SqliteEventStore } from "../db/store.js";
import type { ControlPlaneService } from "../service/control-plane.js";

export interface MigrationReport {
  dryRun: boolean;
  learningsImported: number;
  learningsSkipped: number;
  providersImported: number;
  providersSkipped: number;
  slicesImported: number;
  slicesSkipped: number;
  warnings: string[];
}

export interface MigrateV1Options {
  store: SqliteEventStore;
  controlPlane: ControlPlaneService;
  healthStore: HealthStore;
  registry: ProviderRegistry;
  dataDir: string;
  repos: string[];
  dryRun?: boolean;
}

interface ParsedLearning {
  date: string;
  category: string;
  project: string;
  note: string;
  status: string;
}

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return trimmed.replace(/\s+#.*$/, "").trim();
}

function parseSimpleYaml(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  let section: string | null = null;
  for (const rawLine of content.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith("#")) continue;
    if (!/^\s/.test(rawLine)) {
      const top = /^([A-Za-z0-9_]+):(?:\s*(.*))?$/.exec(rawLine);
      if (!top) continue;
      const key = top[1]!;
      const rest = top[2] ?? "";
      if (!rest.trim() || rest.trim().startsWith("#")) {
        section = key;
      } else {
        section = null;
        out[key] = unquoteYamlScalar(rest);
      }
      continue;
    }
    if (section) {
      const nested = /^\s+([A-Za-z0-9_]+):(?:\s*(.*))?$/.exec(rawLine);
      if (nested) {
        out[`${section}.${nested[1]!}`] = unquoteYamlScalar(nested[2] ?? "");
      }
    }
  }
  return out;
}

function parseLearningsMarkdown(content: string): ParsedLearning[] {
  const lines = content.split(/\r?\n/);
  let inRecords = false;
  let inFence = false;
  const items: ParsedLearning[] = [];
  let current: Partial<ParsedLearning> | null = null;

  const flush = () => {
    if (current?.category && current.note) {
      items.push({
        date: current.date ?? "",
        category: current.category,
        project: current.project ?? "",
        note: current.note,
        status: current.status ?? "pending",
      });
    }
    current = null;
  };

  for (const line of lines) {
    if (!inRecords) {
      if (/^##\s*进化记录/.test(line)) {
        inRecords = true;
      }
      continue;
    }
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^##\s+/.test(line)) {
      break;
    }
    const startMatch = /^\s*-\s+date:\s*(.*)$/.exec(line);
    if (startMatch) {
      flush();
      current = { date: unquoteYamlScalar(startMatch[1] ?? "") };
      continue;
    }
    if (!current) continue;
    const kv = /^\s+(category|project|note|status):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1] as "category" | "project" | "note" | "status";
    const val = kv[2] ?? "";
    current[key] =
      key === "note"
        ? val.trim().replace(/^['"]|['"]$/g, "")
        : unquoteYamlScalar(val);
  }
  flush();
  return items;
}

function mapLevelToRiskProfile(level: string): RiskProfile {
  if (level === "L0" || level === "L1") return "strict";
  if (level === "L4") return "quick";
  return "standard";
}

export async function migrateV1Data(
  options: MigrateV1Options,
): Promise<MigrationReport> {
  const dryRun = Boolean(options.dryRun);
  const report: MigrationReport = {
    dryRun,
    learningsImported: 0,
    learningsSkipped: 0,
    providersImported: 0,
    providersSkipped: 0,
    slicesImported: 0,
    slicesSkipped: 0,
    warnings: [],
  };

  // 1. Migrate global LEARNINGS.md (read-only)
  const learningsPath = path.join(options.dataDir, "LEARNINGS.md");
  if (fs.existsSync(learningsPath)) {
    const entries = parseLearningsMarkdown(
      fs.readFileSync(learningsPath, "utf8"),
    );
    const existingKeys = new Set(
      options.store.listLearnings().map((l) => `${l.category}\0${l.note}`),
    );
    for (const entry of entries) {
      const prefix = [entry.date, entry.project, entry.status]
        .filter(Boolean)
        .join("/");
      const formattedNote = prefix ? `[v1:${prefix}] ${entry.note}` : entry.note;
      const dedupeKey = `${entry.category}\0${formattedNote}`;
      if (existingKeys.has(dedupeKey)) {
        report.learningsSkipped += 1;
        continue;
      }
      if (!dryRun) {
        const commandId = `v1-learning-${sha256Hex(
          `${entry.date}\0${entry.category}\0${entry.project}\0${entry.note}`,
        ).slice(0, 24)}`;
        options.store.dispatch({
          commandId,
          type: "learning.record",
          projectId: null,
          category: entry.category,
          note: formattedNote,
          sourceSliceId: null,
        });
      }
      existingKeys.add(dedupeKey);
      report.learningsImported += 1;
    }
  }

  // 2. Migrate external-agent-health.json without inheriting permanent slow taint
  const healthPath = path.join(options.dataDir, "external-agent-health.json");
  if (fs.existsSync(healthPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(healthPath, "utf8")) as {
        agents?: Record<string, Record<string, unknown>>;
      };
      const agents = parsed.agents ?? {};
      for (const [rawAgent, rawEntry] of Object.entries(agents)) {
        const agent = options.registry.resolveName(rawAgent);
        if (options.healthStore.get(agent)) {
          report.providersSkipped += 1;
          continue;
        }
        const consecutiveFailures = Math.max(
          0,
          Number(rawEntry.consecutive_failures ?? 0) || 0,
        );
        const isDegraded = consecutiveFailures >= 2;
        const recommendedSec = Number(
          rawEntry.recommended_timeout_seconds ?? 600,
        );
        const recommendedTimeoutMs = Math.min(
          600_000,
          Math.max(
            10_000,
            Number.isFinite(recommendedSec) ? Math.round(recommendedSec * 1000) : 600_000,
          ),
        );
        const lastDurationSec = Number(rawEntry.last_duration_seconds);
        const record: ProviderHealthRecord = {
          agent,
          status: isDegraded ? "degraded" : "healthy",
          routingPriority: isDegraded ? "deprioritized" : "normal",
          recommendedTimeoutMs,
          recentOutcomes: isDegraded ? ["failure", "failure"] : [],
          timeoutCount: Math.max(0, Number(rawEntry.timeout_count ?? 0) || 0),
          consecutiveFailures: isDegraded ? consecutiveFailures : 0,
          consecutiveSuccesses: 0,
          lastDurationMs:
            Number.isFinite(lastDurationSec) && lastDurationSec >= 0
              ? Math.round(lastDurationSec * 1000)
              : null,
          lastError:
            isDegraded && typeof rawEntry.last_error === "string"
              ? rawEntry.last_error.slice(0, 1000)
              : null,
          lastErrorCategory: isDegraded ? "unknown" : null,
          updatedAt:
            typeof rawEntry.updated_at === "string"
              ? rawEntry.updated_at
              : new Date().toISOString(),
        };
        if (!dryRun) {
          options.healthStore.set(agent, record);
        }
        report.providersImported += 1;
      }
    } catch (err) {
      report.warnings.push(
        `Failed to parse ${healthPath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // 3. Scan requested repositories for unfinished v1 workflow states
  for (const repoInput of options.repos) {
    if (!fs.existsSync(repoInput) || !(await isGitRepo(repoInput))) {
      report.warnings.push(`Skipped non-git repo path: ${repoInput}`);
      continue;
    }
    const repoRoot = await resolveCanonicalRepoRoot(repoInput);
    const candidates: Array<{ filePath: string; sourceLabel: string }> = [];
    const activeState = path.join(
      repoRoot,
      "docs/superpowers/.workflow-state.yaml",
    );
    if (fs.existsSync(activeState)) {
      candidates.push({ filePath: activeState, sourceLabel: "active" });
    }
    const suspendedDir = path.join(
      repoRoot,
      "docs/superpowers/.workflow-suspended",
    );
    if (fs.existsSync(suspendedDir)) {
      for (const entry of fs.readdirSync(suspendedDir).sort()) {
        if (entry.endsWith(".yaml")) {
          candidates.push({
            filePath: path.join(suspendedDir, entry),
            sourceLabel: `suspended:${entry}`,
          });
        }
      }
    }

    for (const candidate of candidates) {
      const fields = parseSimpleYaml(fs.readFileSync(candidate.filePath, "utf8"));
      const task = (fields.task ?? "").trim();
      const phase = (fields.phase ?? "").trim();
      const completedAt = (fields["completion.completed_at"] ?? "").trim();
      if (!task || phase === "done" || completedAt) {
        report.slicesSkipped += 1;
        continue;
      }

      const sliceId = `v1-${sha256Hex(`${repoRoot}\0${candidate.sourceLabel}\0${task}`).slice(0, 12)}`;
      if (options.store.getState().slices[sliceId]) {
        report.slicesSkipped += 1;
        continue;
      }

      if (!dryRun) {
        const goalParts = [
          fields["context.target"] ? `target: ${fields["context.target"]}` : "",
          fields.next ? `next: ${fields.next}` : "",
          `migrated from v1 (${candidate.sourceLabel}, phase=${phase || "align"})`,
        ].filter(Boolean);

        await options.controlPlane.upsertSlice({
          repoRoot,
          sliceId,
          title: task,
          goal: goalParts.join(" · "),
          riskProfile: mapLevelToRiskProfile(fields.level ?? ""),
          requireBusinessCheck: fields["requirements.business"] === "true",
          requireFidelityCheck: fields["requirements.fidelity"] === "true",
          requireCrossReview: fields["requirements.external_review"] === "true",
          commandId: `v1-slice-${sliceId}`,
        });
      }
      report.slicesImported += 1;
    }
  }

  return report;
}
