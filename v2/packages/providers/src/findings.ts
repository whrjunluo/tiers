import {
  FindingSeveritySchema,
  type FindingSeverity,
  type ReviewFinding,
} from "@tiers/contracts";
import { z } from "zod";

export type ExtractedFinding = Omit<
  ReviewFinding,
  "id" | "reviewSessionId" | "sliceId" | "disposition" | "updatedAt"
>;

const RawFindingSchema = z.object({
  severity: FindingSeveritySchema.default("medium"),
  filePath: z.string().min(1).default("REVIEW_SUMMARY"),
  lineRange: z
    .tuple([z.number().int().positive(), z.number().int().positive()])
    .optional(),
  title: z.string().min(1),
  rationale: z.string().min(1),
  suggestedFix: z.string().optional(),
});

const RawFindingsEnvelopeSchema = z.object({
  findings: z.array(RawFindingSchema),
});

const SEVERITY_WEIGHT: Record<FindingSeverity, number> = {
  blocker: 5,
  high: 4,
  medium: 3,
  low: 2,
  nit: 1,
};

export function buildReviewPrompt(
  userPrompt: string,
  diffSummary: string,
  patch: string,
  learnings?: readonly string[],
): string {
  const maxPatchChars = 120_000;
  const trimmedPatch =
    patch.length > maxPatchChars
      ? `${patch.slice(0, maxPatchChars)}\n\n[diff truncated at ${maxPatchChars} chars]`
      : patch;

  const cleanLearnings = (learnings ?? [])
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 15);

  const sections = [
    "You are performing a strict read-only code review on a frozen repository snapshot.",
    "Do not modify files. Report only concrete, evidence-backed issues.",
    "",
    "Return a JSON block matching this schema:",
    "```json",
    '{"findings":[{"severity":"blocker|high|medium|low|nit","filePath":"path/to/file.ts","lineRange":[10,20],"title":"short summary","rationale":"why this matters","suggestedFix":"optional concrete fix"}]}',
    "```",
    'If there are no issues, return ```json {"findings": []} ```.',
    "",
  ];

  if (cleanLearnings.length > 0) {
    sections.push(
      "## Project & Workflow Learnings",
      "Respect these established rules and avoid repeating dismissed false-positive patterns:",
      ...cleanLearnings.map((l) => `- ${l}`),
      "",
    );
  }

  sections.push(
    "## User Review Request",
    userPrompt,
    "",
    "## Diff Summary",
    diffSummary || "(no changed files summary)",
    "",
    "## Frozen Diff",
    trimmedPatch || "(empty diff)",
  );

  return sections.join("\n");
}

function tryParseJsonCandidate(raw: string): ExtractedFinding[] | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const obj = RawFindingsEnvelopeSchema.safeParse(parsed);
    if (obj.success) {
      return obj.data.findings.map((f) => ({ ...f, sourceAgents: [] }));
    }
    const arr = z.array(RawFindingSchema).safeParse(parsed);
    if (arr.success) {
      return arr.data.map((f) => ({ ...f, sourceAgents: [] }));
    }
    return null;
  } catch {
    return null;
  }
}

export function extractFindingsFromOutput(
  agent: string,
  rawText: string,
): ExtractedFinding[] {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return [];
  }

  // 1. Try fenced ```json ... ``` blocks (last valid block wins if multiple)
  const fenceRegex = /```(?:json)?\s*\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  let parsed: ExtractedFinding[] | null = null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    const candidate = tryParseJsonCandidate(match[1] ?? "");
    if (candidate !== null) {
      parsed = candidate;
    }
  }

  // 2. Try raw JSON text directly
  if (parsed === null) {
    parsed = tryParseJsonCandidate(trimmed);
  }

  if (parsed !== null) {
    return parsed.map((f) => ({
      ...f,
      sourceAgents: [agent],
    }));
  }

  // 3. Fallback: preserve plain-text review feedback as one structured card
  return [
    {
      sourceAgents: [agent],
      severity: "medium",
      filePath: "REVIEW_SUMMARY",
      title: `Review feedback from ${agent}`,
      rationale: trimmed.slice(0, 4000),
    },
  ];
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

function normalizeTitle(t: string): string {
  return t.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "");
}

function rangesOverlap(
  a?: [number, number],
  b?: [number, number],
): boolean {
  if (!a || !b) return false;
  return Math.max(a[0], b[0]) <= Math.min(a[1], b[1]) + 2;
}

export function deduplicateFindings(
  findings: ExtractedFinding[],
): ExtractedFinding[] {
  const merged: ExtractedFinding[] = [];

  for (const item of findings) {
    const normPath = normalizePath(item.filePath);
    const normTitle = normalizeTitle(item.title);
    const existing = merged.find((m) => {
      if (normalizePath(m.filePath) !== normPath) return false;
      if (normalizeTitle(m.title) === normTitle) return true;
      if (
        normPath !== "REVIEW_SUMMARY" &&
        rangesOverlap(m.lineRange, item.lineRange)
      ) {
        return true;
      }
      return false;
    });

    if (!existing) {
      merged.push({
        ...item,
        filePath: normPath,
        sourceAgents: Array.from(new Set(item.sourceAgents)).sort(),
      });
      continue;
    }

    existing.sourceAgents = Array.from(
      new Set([...existing.sourceAgents, ...item.sourceAgents]),
    ).sort();
    if (SEVERITY_WEIGHT[item.severity] > SEVERITY_WEIGHT[existing.severity]) {
      existing.severity = item.severity;
    }
    if (!existing.suggestedFix && item.suggestedFix) {
      existing.suggestedFix = item.suggestedFix;
    }
    if (item.rationale.length > existing.rationale.length) {
      existing.rationale = item.rationale;
    }
  }

  return merged.sort(
    (a, b) => SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity],
  );
}
