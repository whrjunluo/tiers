import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { ProviderAdapter, ProviderParseContext } from "./types.js";

function parseSemverParts(name: string): [number, number, number] {
  const cleaned = name.replace(/^v/i, "");
  const parts = cleaned.split(".").map((n) => Number.parseInt(n, 10));
  return [
    Number.isFinite(parts[0]) ? parts[0]! : 0,
    Number.isFinite(parts[1]) ? parts[1]! : 0,
    Number.isFinite(parts[2]) ? parts[2]! : 0,
  ];
}

function listNvmBinDirs(homeDir: string): string[] {
  const nvmBase = path.join(homeDir, ".nvm", "versions", "node");
  try {
    if (!fs.existsSync(nvmBase)) return [];
    const entries = fs
      .readdirSync(nvmBase, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => {
        const [a0, a1, a2] = parseSemverParts(a);
        const [b0, b1, b2] = parseSemverParts(b);
        return b0 - a0 || b1 - a1 || b2 - a2 || b.localeCompare(a);
      });
    return entries.map((name) => path.join(nvmBase, name, "bin"));
  } catch {
    return [];
  }
}

export function getDefaultSearchDirs(
  homeDir: string = os.homedir(),
  pathEnv: string = process.env.PATH ?? "",
): string[] {
  const candidates = [
    ...pathEnv.split(path.delimiter).filter(Boolean),
    path.join(homeDir, ".local", "bin"),
    path.join(homeDir, ".opencode", "bin"),
    path.join(homeDir, ".grok", "bin"),
    path.join(homeDir, ".kimi-code", "bin"),
    path.join(homeDir, ".mimocode", "bin"),
    path.join(homeDir, ".hermes", "node", "bin"),
    path.join(homeDir, ".volta", "bin"),
    path.join(homeDir, ".bun", "bin"),
    path.join(homeDir, ".asdf", "shims"),
    path.join(homeDir, ".mise", "shims"),
    path.join(homeDir, ".cargo", "bin"),
    path.join(homeDir, "go", "bin"),
    ...listNvmBinDirs(homeDir),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];

  const seen = new Set<string>();
  const result: string[] = [];
  for (const dir of candidates) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    result.push(dir);
  }
  return result;
}

export function resolveExecutable(
  binary: string,
  searchDirs: readonly string[],
): string | null {
  if (path.isAbsolute(binary)) {
    try {
      const stat = fs.statSync(binary);
      if (!stat.isFile()) return null;
      fs.accessSync(binary, fs.constants.X_OK);
      return binary;
    } catch {
      return null;
    }
  }

  for (const dir of searchDirs) {
    if (!dir) continue;
    const candidate = path.join(dir, binary);
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile()) {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      }
    } catch {
      // Not executable or missing
    }
  }
  return null;
}

export const CustomProviderSpecSchema = z.object({
  id: z.string().min(1),
  aliases: z.array(z.string().min(1)).default([]),
  binary: z.string().min(1),
  family: z.string().min(1).default("custom"),
  autoEligible: z.boolean().default(false),
  supportsResume: z.boolean().default(false),
  supportsStdinPrompt: z.boolean().default(false),
  args: z.array(z.string()),
  reviewArgs: z.array(z.string()).optional(),
  env: z.record(z.string()).optional(),
  outputMode: z.enum(["text", "json"]).default("text"),
  jsonTextField: z.string().min(1).default("result"),
  jsonSessionField: z.string().min(1).default("session_id"),
});
export type CustomProviderSpec = z.infer<typeof CustomProviderSpecSchema>;

const CustomProvidersFileSchema = z.union([
  z.object({ providers: z.array(CustomProviderSpecSchema) }),
  z.array(CustomProviderSpecSchema),
]);

function substituteTemplate(
  template: string,
  vars: Record<string, string>,
): string {
  return template.replace(
    /\{\{(prompt|cwd|model|sessionId)\}\}/g,
    (_, key: string) => vars[key] ?? "",
  );
}

function readNestedField(
  obj: Record<string, unknown>,
  fieldPath: string,
): unknown {
  const parts = fieldPath.split(".");
  let current: unknown = obj;
  for (const part of parts) {
    if (typeof current !== "object" || current === null) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function parseCustomJsonOutput(
  ctx: ProviderParseContext,
  spec: CustomProviderSpec,
) {
  const raw = ctx.rawStdout.trim();
  if (!raw) {
    return {
      ok: false,
      sessionId: null,
      message: "",
      errorDetail: ctx.rawStderr.trim() || `empty output from ${spec.id}`,
    };
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const sidRaw = readNestedField(parsed, spec.jsonSessionField);
    const sessionId = typeof sidRaw === "string" ? sidRaw : null;
    const textRaw = readNestedField(parsed, spec.jsonTextField);
    const message =
      typeof textRaw === "string"
        ? textRaw
        : typeof parsed.response === "string"
          ? parsed.response
          : typeof parsed.text === "string"
            ? parsed.text
            : typeof parsed.result === "string"
              ? parsed.result
              : "";
    if (ctx.exitCode !== 0 || !message.trim()) {
      return {
        ok: false,
        sessionId,
        message: "",
        errorDetail:
          ctx.rawStderr.trim() ||
          (typeof parsed.error === "string" && parsed.error) ||
          (typeof parsed.message === "string" && parsed.message) ||
          `${spec.id} failed (exitCode=${String(ctx.exitCode)})`,
      };
    }
    return { ok: true, sessionId, message };
  } catch {
    return {
      ok: false,
      sessionId: null,
      message: "",
      errorDetail:
        ctx.rawStderr.trim() ||
        `could not parse ${spec.id} JSON: ${raw.slice(0, 400)}`,
    };
  }
}

export function buildCustomAdapter(spec: CustomProviderSpec): ProviderAdapter {
  return {
    id: spec.id,
    aliases: spec.aliases,
    binary: spec.binary,
    family: spec.family,
    source: "custom",
    autoEligible: spec.autoEligible,
    supportsResume: spec.supportsResume,
    supportsStdinPrompt: spec.supportsStdinPrompt,
    buildCommand: ({ prompt, cwd, mode, model, sessionId, useStdin }) => {
      const vars = {
        prompt: useStdin ? "" : prompt,
        cwd,
        model: model ?? "",
        sessionId: sessionId ?? "",
      };
      const baseArgs =
        mode === "review" && spec.reviewArgs ? spec.reviewArgs : spec.args;
      const expanded: string[] = [];
      for (const token of baseArgs) {
        const hadModel = token.includes("{{model}}");
        const hadSession = token.includes("{{sessionId}}");
        if (hadModel && !model) continue;
        if (hadSession && !sessionId) continue;
        const resolved = substituteTemplate(token, vars);
        if (useStdin && token.trim() === "{{prompt}}") continue;
        expanded.push(resolved);
      }
      return {
        args: expanded,
        env: spec.env,
        stdinText: useStdin ? prompt : undefined,
      };
    },
    parseOutput: (ctx) => {
      if (spec.outputMode === "json") {
        return parseCustomJsonOutput(ctx, spec);
      }
      const out = ctx.rawStdout.trim();
      if (ctx.exitCode !== 0 || !out) {
        return {
          ok: false,
          sessionId: null,
          message: "",
          errorDetail:
            ctx.rawStderr.trim() ||
            out ||
            `${spec.id} failed (exitCode=${String(ctx.exitCode)})`,
        };
      }
      return { ok: true, sessionId: null, message: out };
    },
  };
}

export function loadCustomAdapters(configPath: string): ProviderAdapter[] {
  if (!fs.existsSync(configPath)) {
    return [];
  }
  const raw = fs.readFileSync(configPath, "utf8").trim();
  if (!raw) return [];
  const parsed = CustomProvidersFileSchema.parse(JSON.parse(raw) as unknown);
  const specs = Array.isArray(parsed) ? parsed : parsed.providers;
  return specs.map(buildCustomAdapter);
}
