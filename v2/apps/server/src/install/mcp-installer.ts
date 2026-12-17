import fs from "node:fs";
import path from "node:path";
import { getDefaultSearchDirs, resolveExecutable } from "@tiers/providers";

export type HostTarget = "claude" | "codex" | "cursor" | "antigravity";

export const ALL_HOST_TARGETS: readonly HostTarget[] = [
  "claude",
  "codex",
  "cursor",
  "antigravity",
];

const HOST_BINARY_CANDIDATES: Record<HostTarget, readonly string[]> = {
  claude: ["claude"],
  codex: ["codex"],
  cursor: ["cursor-agent", "cursor"],
  antigravity: ["agy"],
};

function hasHostConfig(homeDir: string, target: HostTarget): boolean {
  switch (target) {
    case "claude":
      return (
        fs.existsSync(path.join(homeDir, ".claude.json")) ||
        fs.existsSync(path.join(homeDir, ".claude"))
      );
    case "codex":
      return fs.existsSync(path.join(homeDir, ".codex"));
    case "cursor":
      return fs.existsSync(path.join(homeDir, ".cursor"));
    case "antigravity":
      return fs.existsSync(path.join(homeDir, ".gemini", "antigravity"));
  }
}

export function detectInstalledHostTargets(
  homeDir: string,
  searchDirs?: readonly string[],
): HostTarget[] {
  const dirs = searchDirs ?? getDefaultSearchDirs(homeDir);
  return ALL_HOST_TARGETS.filter((target) => {
    if (hasHostConfig(homeDir, target)) return true;
    return HOST_BINARY_CANDIDATES[target].some((bin) =>
      Boolean(resolveExecutable(bin, dirs)),
    );
  });
}

export interface InstallMcpOptions {
  targets: HostTarget[];
  homeDir: string;
  serverCliPath: string;
  skillSourceDir: string;
  dryRun?: boolean;
}

export interface TargetInstallResult {
  target: HostTarget;
  configPath: string;
  skillLinkPath: string;
  dryRun: boolean;
  actions: string[];
}

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function upsertCodexTomlSection(
  rawToml: string,
  serverCliPath: string,
): string {
  const escapedCli = escapeTomlString(serverCliPath);
  const blockLines = [
    "[mcp_servers.tiers]",
    'command = "node"',
    `args = ["${escapedCli}", "mcp"]`,
  ];

  const lines = rawToml.split(/\r?\n/);
  const startIdx = lines.findIndex((line) => /^\s*\[mcp_servers\.tiers\]\s*$/.test(line));

  if (startIdx !== -1) {
    let endIdx = lines.length;
    for (let i = startIdx + 1; i < lines.length; i += 1) {
      if (/^\s*\[/.test(lines[i]!)) {
        endIdx = i;
        break;
      }
    }
    const before = lines.slice(0, startIdx);
    const after = lines.slice(endIdx);
    const replacement =
      after.length > 0 && after[0] !== "" ? [...blockLines, ""] : blockLines;
    const joined = [...before, ...replacement, ...after].join("\n").trimEnd();
    return `${joined}\n`;
  }

  const trimmed = rawToml.trimEnd();
  const block = `${blockLines.join("\n")}\n`;
  return trimmed ? `${trimmed}\n\n${block}` : block;
}

function writeAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, filePath);
}

function installJsonMcp(
  configPath: string,
  serverCliPath: string,
  dryRun: boolean,
): string {
  let root: Record<string, unknown> = {};
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, "utf8").trim();
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error(`Expected JSON object in ${configPath}`);
      }
      root = parsed as Record<string, unknown>;
    }
  }

  const existingServers =
    typeof root.mcpServers === "object" &&
    root.mcpServers !== null &&
    !Array.isArray(root.mcpServers)
      ? (root.mcpServers as Record<string, unknown>)
      : {};

  root.mcpServers = {
    ...existingServers,
    tiers: {
      command: "node",
      args: [serverCliPath, "mcp"],
    },
  };

  if (!dryRun) {
    writeAtomic(configPath, `${JSON.stringify(root, null, 2)}\n`);
  }
  return dryRun
    ? `would merge mcpServers.tiers into ${configPath}`
    : `merged mcpServers.tiers into ${configPath}`;
}

function installSkillLink(
  skillSourceDir: string,
  skillLinkPath: string,
  dryRun: boolean,
): string[] {
  const actions: string[] = [];
  if (!fs.existsSync(skillSourceDir)) {
    throw new Error(`Skill source directory not found: ${skillSourceDir}`);
  }

  let hasExisting = false;
  let isSymlink = false;
  try {
    const stat = fs.lstatSync(skillLinkPath);
    hasExisting = true;
    isSymlink = stat.isSymbolicLink();
  } catch {
    hasExisting = false;
  }

  if (hasExisting && !isSymlink) {
    const backup = `${skillLinkPath}.bak.${Date.now()}`;
    if (!dryRun) {
      fs.renameSync(skillLinkPath, backup);
    }
    actions.push(
      dryRun
        ? `would backup existing ${skillLinkPath} -> ${backup}`
        : `backed up existing ${skillLinkPath} -> ${backup}`,
    );
  }

  if (!dryRun) {
    fs.mkdirSync(path.dirname(skillLinkPath), { recursive: true });
    if (isSymlink) {
      fs.unlinkSync(skillLinkPath);
    }
    fs.symlinkSync(skillSourceDir, skillLinkPath, "dir");
  }
  actions.push(
    dryRun
      ? `would symlink ${skillLinkPath} -> ${skillSourceDir}`
      : `symlinked ${skillLinkPath} -> ${skillSourceDir}`,
  );
  return actions;
}

function targetPaths(homeDir: string, target: HostTarget) {
  switch (target) {
    case "claude":
      return {
        configPath: path.join(homeDir, ".claude.json"),
        skillLinkPath: path.join(homeDir, ".claude/skills/tiers"),
      };
    case "cursor":
      return {
        configPath: path.join(homeDir, ".cursor/mcp.json"),
        skillLinkPath: path.join(homeDir, ".cursor/skills/tiers"),
      };
    case "antigravity":
      return {
        configPath: path.join(homeDir, ".gemini/antigravity/mcp_config.json"),
        skillLinkPath: path.join(homeDir, ".agents/skills/tiers"),
      };
    case "codex":
      return {
        configPath: path.join(homeDir, ".codex/config.toml"),
        skillLinkPath: path.join(homeDir, ".codex/skills/tiers"),
      };
  }
}

export function installMcpTargets(
  options: InstallMcpOptions,
): TargetInstallResult[] {
  const dryRun = Boolean(options.dryRun);
  const results: TargetInstallResult[] = [];

  for (const target of options.targets) {
    const { configPath, skillLinkPath } = targetPaths(options.homeDir, target);
    const actions: string[] = [];

    if (target === "codex") {
      const existing = fs.existsSync(configPath)
        ? fs.readFileSync(configPath, "utf8")
        : "";
      const updated = upsertCodexTomlSection(existing, options.serverCliPath);
      if (!dryRun) {
        writeAtomic(configPath, updated);
      }
      actions.push(
        dryRun
          ? `would upsert [mcp_servers.tiers] in ${configPath}`
          : `upserted [mcp_servers.tiers] in ${configPath}`,
      );
    } else {
      actions.push(installJsonMcp(configPath, options.serverCliPath, dryRun));
    }

    actions.push(
      ...installSkillLink(options.skillSourceDir, skillLinkPath, dryRun),
    );
    results.push({
      target,
      configPath,
      skillLinkPath,
      dryRun,
      actions,
    });
  }

  return results;
}
