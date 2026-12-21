import { useState } from "react";
import type {
  LearningRecord,
  ProjectRecord,
  ProviderInfo,
  SliceRecord,
} from "@tiers/contracts";
import type { WsConnectionState } from "../api/client.js";

export type ThemePreference = "system" | "dark" | "light";

interface SidebarProps {
  wsStatus: WsConnectionState;
  theme: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
  projects: ProjectRecord[];
  slices: SliceRecord[];
  selectedSliceId: string | null;
  onSelectSlice: (sliceId: string) => void;
  onOpenNewSlice: (projectRepoRoot?: string) => void;
  providers: ProviderInfo[];
  onSelectProvider: (provider: ProviderInfo) => void;
  onRescanProviders: () => Promise<void>;
  learnings: LearningRecord[];
  onOpenLearnings: () => void;
  onOpenTokenDialog: () => void;
}

function sliceDotClass(status: SliceRecord["status"]): string {
  switch (status) {
    case "completed":
    case "archived":
      return "dot-muted";
    case "framing":
      return "dot-warn";
    case "reviewing":
    case "verifying":
    case "executing":
      return "dot-ok";
  }
}

function providerDotClass(p: ProviderInfo): string {
  if (!p.installed) return "dot-muted";
  switch (p.health.status) {
    case "healthy":
      return "dot-ok";
    case "slow":
      return "dot-warn";
    case "degraded":
      return "dot-danger";
    case "unknown":
      return "dot-muted";
  }
}

function wsDotClass(status: WsConnectionState): string {
  if (status === "connected") return "dot-ok";
  if (status === "reconnecting") return "dot-warn";
  return "dot-danger";
}

const RISK_SHORT: Record<SliceRecord["riskProfile"], string> = {
  quick: "Quick",
  standard: "Standard",
  strict: "Strict",
};

export function Sidebar({
  wsStatus,
  theme,
  onThemeChange,
  projects,
  slices,
  selectedSliceId,
  onSelectSlice,
  onOpenNewSlice,
  providers,
  onSelectProvider,
  onRescanProviders,
  learnings,
  onOpenLearnings,
  onOpenTokenDialog,
}: SidebarProps) {
  const [showUninstalled, setShowUninstalled] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const installedProviders = providers.filter((p) => p.installed);
  const uninstalledProviders = providers.filter((p) => !p.installed);
  const visibleProviders = showUninstalled ? providers : installedProviders;

  const slicesByProject = new Map<string, SliceRecord[]>();
  for (const slice of slices) {
    const list = slicesByProject.get(slice.projectId) ?? [];
    list.push(slice);
    slicesByProject.set(slice.projectId, list);
  }

  return (
    <aside className="pane sidebar" aria-label="Projects and slices">
      <div className="pane-bar">
        <h1 className="brand-title">
          <span
            className={`dot ${wsDotClass(wsStatus)}`}
            title={`WebSocket: ${wsStatus}`}
          />
          <span>tiers v2</span>
        </h1>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <select
            aria-label="Color theme"
            className="select input-inline"
            value={theme}
            onChange={(e) => onThemeChange(e.target.value as ThemePreference)}
          >
            <option value="system">System</option>
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => onOpenNewSlice()}
          >
            + Slice
          </button>
        </div>
      </div>

      <div className="sidebar-list scroller">
        {projects.length === 0 ? (
          <div className="empty-state">
            <p>暂无已注册项目。</p>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onOpenNewSlice()}
            >
              创建第一个 Slice
            </button>
          </div>
        ) : (
          projects.map((project) => {
            const projectSlices = slicesByProject.get(project.id) ?? [];
            return (
              <section key={project.id} className="project-group">
                <div className="project-heading">
                  <span title={project.repoRoot}>{project.name}</span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onOpenNewSlice(project.repoRoot)}
                    title={`Create slice in ${project.name}`}
                  >
                    +
                  </button>
                </div>
                {projectSlices.length === 0 ? (
                  <div className="muted" style={{ padding: "4px 8px", fontSize: 11 }}>
                    No slices yet
                  </div>
                ) : (
                  projectSlices.map((slice) => (
                    <button
                      key={slice.id}
                      type="button"
                      className={`slice-item${selectedSliceId === slice.id ? " active" : ""}`}
                      onClick={() => onSelectSlice(slice.id)}
                    >
                      <div className="slice-item-top">
                        <span
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                            minWidth: 0,
                          }}
                        >
                          <span className={`dot ${sliceDotClass(slice.status)}`} />
                          <span className="slice-item-title">{slice.title}</span>
                        </span>
                        <span className="muted num" style={{ fontSize: 11 }}>
                          {RISK_SHORT[slice.riskProfile]}
                        </span>
                      </div>
                      <div className="slice-item-meta">
                        <span className="mono">{slice.branch}</span>
                        <span>·</span>
                        <span>{slice.status}</span>
                      </div>
                    </button>
                  ))
                )}
              </section>
            );
          })
        )}
      </div>

      <div className="sidebar-footer">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            fontSize: 11,
            fontWeight: 600,
          }}
        >
          <span>Providers</span>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span className="muted num">
              {installedProviders.length} installed
            </span>
            <button
              type="button"
              className="btn btn-sm"
              style={{ padding: "1px 6px", fontSize: 11 }}
              title="重新扫描本机已安装的 CLI"
              aria-label="Rescan local CLIs"
              disabled={rescanning}
              onClick={async () => {
                setRescanning(true);
                try {
                  await onRescanProviders();
                } finally {
                  setRescanning(false);
                }
              }}
            >
              {rescanning ? "..." : "↻"}
            </button>
          </div>
        </div>
        <div className="provider-grid">
          {visibleProviders.length === 0 ? (
            <div className="muted" style={{ fontSize: 11, gridColumn: "1 / -1" }}>
              未检测到已安装的 CLI
            </div>
          ) : (
            visibleProviders.map((p) => {
              const title = p.installed
                ? `${p.agent} (${p.family}) · ${p.health.status}${p.health.lastError ? ` · ${p.health.lastError}` : ""}`
                : `${p.agent} (${p.family}) · not installed`;
              return (
                <button
                  key={p.agent}
                  type="button"
                  className="provider-row"
                  title={title}
                  onClick={() => onSelectProvider(p)}
                >
                  <span className={`dot ${providerDotClass(p)}`} />
                  <span className="provider-name">{p.agent}</span>
                </button>
              );
            })
          )}
        </div>
        {uninstalledProviders.length > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            style={{ width: "100%", fontSize: 11, padding: "2px 6px" }}
            onClick={() => setShowUninstalled((v) => !v)}
          >
            {showUninstalled
              ? "收起未安装"
              : `+${uninstalledProviders.length} 更多主流 Agent`}
          </button>
        )}
        <div style={{ display: "flex", gap: 6, justifyContent: "space-between" }}>
          <button
            type="button"
            className="btn btn-sm"
            style={{ flex: 1 }}
            onClick={onOpenLearnings}
          >
            规则沉淀 (<span className="num">{learnings.length}</span>)
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onOpenTokenDialog}
            title="Update local bearer token"
          >
            Token
          </button>
        </div>
      </div>
    </aside>
  );
}
