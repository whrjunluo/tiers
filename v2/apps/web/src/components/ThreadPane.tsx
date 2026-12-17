import { useEffect, useState } from "react";
import type {
  AgentTurnRecord,
  AgentTurnRole,
  ProviderInfo,
} from "@tiers/contracts";

interface ThreadPaneProps {
  turns: AgentTurnRecord[];
  providers: ProviderInfo[];
  liveStreams: Record<string, string>;
  draftPrompt: string;
  onDraftPromptChange: (next: string) => void;
  onRunTurns: (input: {
    agents: string[];
    role: AgentTurnRole;
    prompt: string;
    includeContext: boolean;
    resumeSession: boolean;
    autoCheckpoint: boolean;
  }) => Promise<void>;
  onCancelTurn: (turnId: string) => Promise<void>;
  onInspectCheckpointDiff?: (checkpointId: string) => void;
  busyAction: string | null;
}

const ROLE_OPTIONS: Array<{
  role: AgentTurnRole;
  label: string;
  desc: string;
  multiWriteWarning?: boolean;
}> = [
  { role: "plan", label: "Plan 架构讨论", desc: "只读 · 可多模型并行出方案" },
  { role: "implement", label: "Implement 写代码", desc: "可写工作区 · 单 Agent 专注改代码" },
  { role: "review", label: "Review 检查", desc: "只读 · 可多 Agent 联合排查" },
  { role: "fix", label: "Fix 修复问题", desc: "可写工作区 · 修复 Bug / Finding" },
];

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

export function ThreadPane({
  turns,
  providers,
  liveStreams,
  draftPrompt,
  onDraftPromptChange,
  onRunTurns,
  onCancelTurn,
  onInspectCheckpointDiff,
  busyAction,
}: ThreadPaneProps) {
  const installedProviders = providers.filter((p) => p.installed);
  const defaultAgent =
    installedProviders.find((p) => p.health.status === "healthy")?.agent ??
    installedProviders[0]?.agent ??
    "codex";

  const [role, setRole] = useState<AgentTurnRole>("plan");
  const [selectedAgents, setSelectedAgents] = useState<string[]>([defaultAgent]);
  const [includeContext, setIncludeContext] = useState(true);
  const [resumeSession, setResumeSession] = useState(true);
  const [autoCheckpoint, setAutoCheckpoint] = useState(true);

  const isReadOnlyRole = role === "plan" || role === "review";

  useEffect(() => {
    const valid = selectedAgents.filter((a) =>
      installedProviders.some((p) => p.agent === a),
    );
    if (valid.length === 0 && defaultAgent) {
      setSelectedAgents([defaultAgent]);
    } else if (!isReadOnlyRole && valid.length > 1) {
      setSelectedAgents([valid[0]!]);
    }
  }, [installedProviders.length, isReadOnlyRole, defaultAgent]);

  const toggleAgent = (agent: string) => {
    if (!isReadOnlyRole) {
      setSelectedAgents([agent]);
      return;
    }
    setSelectedAgents((prev) =>
      prev.includes(agent)
        ? prev.length > 1
          ? prev.filter((a) => a !== agent)
          : prev
        : [...prev, agent],
    );
  };

  const handleHandoff = (turn: AgentTurnRecord) => {
    const snippet = turn.response.trim().slice(0, 600);
    setRole(turn.role === "plan" ? "implement" : "review");
    const otherHealthy = installedProviders.find(
      (p) => p.agent !== turn.agent && p.health.status === "healthy",
    );
    if (otherHealthy) {
      setSelectedAgents([otherHealthy.agent]);
    }
    onDraftPromptChange(
      `Based on ${turn.agent}'s ${turn.role} output below, continue the next step:\n\n> ${snippet.replace(/\n/g, "\n> ")}\n\nNext action: `,
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftPrompt.trim() || selectedAgents.length === 0) return;
    const text = draftPrompt.trim();
    onDraftPromptChange("");
    await onRunTurns({
      agents: selectedAgents,
      role,
      prompt: text,
      includeContext,
      resumeSession,
      autoCheckpoint,
    });
  };

  const runningTurns = turns.filter((t) => t.status === "running");

  return (
    <div className="thread-pane">
      <form className="row-item thread-composer" onSubmit={(e) => void handleSubmit(e)}>
        <div className="thread-role-bar">
          {ROLE_OPTIONS.map((opt) => (
            <button
              key={opt.role}
              type="button"
              className={`btn btn-sm${role === opt.role ? " btn-primary" : ""}`}
              title={opt.desc}
              onClick={() => setRole(opt.role)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="reviewer-chips" style={{ marginBottom: 0 }}>
          {installedProviders.length === 0 ? (
            <span className="muted" style={{ fontSize: 11 }}>
              未检测到本地已安装 CLI
            </span>
          ) : (
            installedProviders.map((p) => {
              const checked = selectedAgents.includes(p.agent);
              return (
                <label key={p.agent} className="reviewer-option">
                  <input
                    type={isReadOnlyRole ? "checkbox" : "radio"}
                    name="thread-agent"
                    checked={checked}
                    onChange={() => toggleAgent(p.agent)}
                  />
                  <span className={`dot ${providerDotClass(p)}`} />
                  <span>{p.agent}</span>
                  <span className="muted" style={{ fontSize: 10 }}>
                    ({p.family})
                  </span>
                </label>
              );
            })
          )}
        </div>

        <textarea
          className="textarea"
          rows={3}
          aria-label="Collaborative agent prompt"
          value={draftPrompt}
          onChange={(e) => onDraftPromptChange(e.target.value)}
          placeholder={
            isReadOnlyRole
              ? "输入问题或规划目标，可同时勾选多个 Agent 协同分析..."
              : "输入实现或修复指令，完成后会自动创建安全快照..."
          }
        />

        <div className="thread-composer-footer">
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 11 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <input
                type="checkbox"
                checked={includeContext}
                onChange={(e) => setIncludeContext(e.target.checked)}
              />
              <span>带协作上下文/规则</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <input
                type="checkbox"
                checked={resumeSession}
                onChange={(e) => setResumeSession(e.target.checked)}
              />
              <span>续接会话</span>
            </label>
            {!isReadOnlyRole && (
              <label style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <input
                  type="checkbox"
                  checked={autoCheckpoint}
                  onChange={(e) => setAutoCheckpoint(e.target.checked)}
                />
                <span>改后自动快照</span>
              </label>
            )}
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={
              busyAction !== null ||
              !draftPrompt.trim() ||
              selectedAgents.length === 0
            }
          >
            {busyAction === "thread"
              ? "执行中..."
              : isReadOnlyRole && selectedAgents.length > 1
                ? `并发派发 (${selectedAgents.length})`
                : `派发给 ${selectedAgents[0] ?? "Agent"}`}
          </button>
        </div>
      </form>

      <div className="list-stack">
        {turns.length === 0 && runningTurns.length === 0 ? (
          <div className="empty-state">
            暂无协作对话记录。可先选 Plan 让多模型并发评估方案，再派给单一 Agent 实现代码。
          </div>
        ) : (
          turns.map((t) => {
            const liveChunk = liveStreams[t.id] ?? "";
            const bodyText =
              t.status === "running"
                ? liveChunk || "Agent 正在执行中..."
                : t.response || t.errorDetail || "(empty output)";
            return (
              <article key={t.id} className="row-item">
                <div className="row-top">
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span
                      className={`dot ${
                        t.status === "completed"
                          ? "dot-ok"
                          : t.status === "running"
                            ? "dot-warn"
                            : "dot-danger"
                      }`}
                    />
                    <strong className="mono" style={{ fontSize: 12 }}>
                      {t.agent}
                    </strong>
                    <span className="badge">{t.role}</span>
                    <span className="badge">{t.mode}</span>
                    <span className="muted num" style={{ fontSize: 11 }}>
                      {t.durationMs > 0 ? `${t.durationMs}ms` : "running"}
                    </span>
                    {t.providerSessionId && (
                      <span className="muted mono" style={{ fontSize: 10 }}>
                        sess:{t.providerSessionId.slice(0, 8)}
                      </span>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    {t.status === "running" && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => void onCancelTurn(t.id)}
                      >
                        中止
                      </button>
                    )}
                    {t.status === "completed" && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleHandoff(t)}
                      >
                        交给其他 Agent 继续
                      </button>
                    )}
                    {t.checkpointId && onInspectCheckpointDiff && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onInspectCheckpointDiff(t.checkpointId!)}
                      >
                        查看改动 Diff
                      </button>
                    )}
                  </div>
                </div>

                <div className="muted" style={{ fontSize: 12 }}>
                  指令：{t.prompt}
                </div>

                <pre className="log-pre scroller" style={{ maxHeight: 240 }}>
                  {bodyText}
                </pre>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
