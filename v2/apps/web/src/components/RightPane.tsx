import { useState } from "react";
import type {
  FindingDisposition,
  ProviderInfo,
  SliceDetail,
  VerificationKind,
  VerificationPreset,
} from "@tiers/contracts";

interface RightPaneProps {
  detail: SliceDetail | null;
  providers: ProviderInfo[];
  presets: VerificationPreset[];
  liveVerifyLog: string;
  onRunVerification: (kind: VerificationKind, command: string) => Promise<void>;
  onRequestReview: (input: {
    agents: string[];
    profile: "standard" | "quick";
    prompt: string;
  }) => Promise<void>;
  onCancelReview: (reviewSessionId: string) => Promise<void>;
  onAdjudicateFinding: (
    findingId: string,
    disposition: Exclude<FindingDisposition, "open">,
    note?: string,
  ) => Promise<void>;
  onAssignFindingFix: (agent: string, findingId: string, prompt: string) => Promise<void>;
  onCopyFixPrompt: (text: string) => void;
  busyAction: string | null;
}

export function RightPane({
  detail,
  providers,
  presets,
  liveVerifyLog,
  onRunVerification,
  onRequestReview,
  onCancelReview,
  onAdjudicateFinding,
  onAssignFindingFix,
  onCopyFixPrompt,
  busyAction,
}: RightPaneProps) {
  const [verifyKind, setVerifyKind] = useState<VerificationKind>("test");
  const [verifyCmd, setVerifyCmd] = useState("pnpm test");
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});

  const installedProviders = providers.filter((p) => p.installed);
  const defaultFixAgent =
    installedProviders.find((p) => p.health.status === "healthy")?.agent ??
    installedProviders[0]?.agent ??
    "codex";
  const [fixAgent, setFixAgent] = useState<string>(defaultFixAgent);
  const [selectedAgents, setSelectedAgents] = useState<string[]>([]);
  const [reviewProfile, setReviewProfile] = useState<"standard" | "quick">(
    "standard",
  );
  const [reviewPrompt, setReviewPrompt] = useState(
    "Review the frozen diff for regressions, edge cases, and security boundaries.",
  );

  if (!detail) {
    return (
      <aside className="pane right-pane" aria-label="Verification and review">
        <div className="pane-bar">
          <strong style={{ fontSize: 13 }}>Gate & Review Workbench</strong>
        </div>
        <div className="empty-state">选择 Slice 后展示验证矩阵与交叉评审台。</div>
      </aside>
    );
  }

  const { statusView, reviews, findings } = detail;
  const { slice, verifications } = statusView;
  const isImmutable = slice.status === "completed" || slice.status === "archived";
  const runningReview = reviews.find((r) => r.outcome === "running");

  const toggleAgent = (agent: string) => {
    setSelectedAgents((prev) =>
      prev.includes(agent) ? prev.filter((a) => a !== agent) : [...prev, agent],
    );
  };

  const handleVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyCmd.trim()) return;
    await onRunVerification(verifyKind, verifyCmd.trim());
  };

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewPrompt.trim()) return;
    await onRequestReview({
      agents: selectedAgents,
      profile: reviewProfile,
      prompt: reviewPrompt.trim(),
    });
  };

  return (
    <aside
      className="pane right-pane scroller"
      aria-label="Verification and cross-review"
    >
      <div className="pane-bar">
        <strong style={{ fontSize: 13 }}>Gate & Review Workbench</strong>
        <span className="muted num" style={{ fontSize: 11 }}>
          {verifications.length} checks · {findings.length} findings
        </span>
      </div>

      <section className="right-section">
        <h3 className="section-title">
          <span>Verification Matrix</span>
          <span className="muted" style={{ fontWeight: 400, fontSize: 11 }}>
            server-observed
          </span>
        </h3>

        {!isImmutable && presets.length > 0 && (
          <div className="reviewer-chips" style={{ marginBottom: 8 }}>
            {presets.map((preset) => (
              <button
                key={preset.command}
                type="button"
                className="btn btn-sm"
                title={`Run: ${preset.command}`}
                disabled={busyAction !== null}
                onClick={() => {
                  setVerifyKind(preset.kind);
                  setVerifyCmd(preset.command);
                  void onRunVerification(preset.kind, preset.command);
                }}
              >
                ▶ {preset.label}
              </button>
            ))}
          </div>
        )}

        {!isImmutable && (
          <form
            onSubmit={(e) => void handleVerifySubmit(e)}
            style={{ display: "flex", gap: 6, marginBottom: 10 }}
          >
            <select
              aria-label="Verification kind"
              className="select input-inline"
              value={verifyKind}
              onChange={(e) => setVerifyKind(e.target.value as VerificationKind)}
            >
              <option value="test">test</option>
              <option value="typecheck">typecheck</option>
              <option value="lint">lint</option>
              <option value="build">build</option>
              <option value="request">request</option>
              <option value="business">business</option>
              <option value="fidelity">fidelity</option>
            </select>
            <input
              className="input mono"
              aria-label="Verification command"
              value={verifyCmd}
              onChange={(e) => setVerifyCmd(e.target.value)}
              placeholder="Command to run..."
            />
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busyAction !== null}
            >
              Run
            </button>
          </form>
        )}

        {liveVerifyLog && (
          <pre className="log-pre" style={{ marginBottom: 8 }}>
            {liveVerifyLog}
          </pre>
        )}

        <div className="list-stack">
          {verifications.length === 0 ? (
            <div className="muted" style={{ fontSize: 12 }}>
              暂无验证记录，请运行测试或构建命令。
            </div>
          ) : (
            [...verifications].reverse().map((v) => {
              const expanded = Boolean(expandedLogs[v.id]);
              return (
                <div key={v.id} className="row-item">
                  <div className="row-top">
                    <span
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      <span
                        className={`dot ${
                          v.isStale
                            ? "dot-warn"
                            : v.passed
                              ? "dot-ok"
                              : "dot-danger"
                        }`}
                      />
                      <strong className="mono" style={{ fontSize: 12 }}>
                        {v.kind}: {v.command}
                      </strong>
                    </span>
                    {!isImmutable && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busyAction !== null}
                        onClick={() => void onRunVerification(v.kind, v.command)}
                      >
                        重跑
                      </button>
                    )}
                  </div>

                  <div
                    className="muted num"
                    style={{
                      fontSize: 11,
                      display: "flex",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <span className={v.passed ? "status-ok" : "status-danger"}>
                      exit {v.exitCode ?? "timeout"}
                    </span>
                    <span>{v.durationMs}ms</span>
                    <span>by {v.observedBy}</span>
                    {v.isStale && <span className="stale-label">Stale (代码已变更)</span>}
                  </div>

                  {v.logTail && (
                    <div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          setExpandedLogs((prev) => ({
                            ...prev,
                            [v.id]: !expanded,
                          }))
                        }
                      >
                        {expanded ? "收起日志" : "查看日志"}
                      </button>
                      {expanded && <pre className="log-pre">{v.logTail}</pre>}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>

      <section className="right-section" style={{ borderBottom: "none" }}>
        <h3 className="section-title">
          <span>Cross-Review 裁决台</span>
          <span className="muted" style={{ fontWeight: 400, fontSize: 11 }}>
            ≥2 distinct families
          </span>
        </h3>

        {!isImmutable && (
          <form
            onSubmit={(e) => void handleReviewSubmit(e)}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 8,
              marginBottom: 12,
            }}
          >
            <div className="reviewer-chips">
              {installedProviders.length === 0 ? (
                <span className="muted" style={{ fontSize: 11 }}>
                  未检测到本地外部评审 CLI（仍可点击发起查看诊断）
                </span>
              ) : (
                installedProviders.map((p) => (
                  <label key={p.agent} className="reviewer-option">
                    <input
                      type="checkbox"
                      checked={selectedAgents.includes(p.agent)}
                      onChange={() => toggleAgent(p.agent)}
                    />
                    <span>
                      {p.agent} ({p.family})
                    </span>
                  </label>
                ))
              )}
            </div>

            <textarea
              className="textarea"
              rows={2}
              aria-label="Review prompt"
              value={reviewPrompt}
              onChange={(e) => setReviewPrompt(e.target.value)}
              placeholder="Review focus..."
            />

            <div style={{ display: "flex", gap: 6, justifyContent: "space-between", alignItems: "center" }}>
              <select
                aria-label="Review policy"
                className="select input-inline"
                value={reviewProfile}
                onChange={(e) =>
                  setReviewProfile(e.target.value as "standard" | "quick")
                }
              >
                <option value="standard">standard (quorum)</option>
                <option value="quick">quick (first pass)</option>
              </select>
              {runningReview ? (
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => void onCancelReview(runningReview.id)}
                >
                  中止
                </button>
              ) : (
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busyAction !== null}
                >
                  发起评审
                </button>
              )}
            </div>
          </form>
        )}

        {reviews.length > 0 && (
          <div className="list-stack" style={{ marginBottom: 12 }}>
            {[...reviews].reverse().map((r) => (
              <div key={r.id} className="row-item">
                <div className="row-top">
                  <strong style={{ fontSize: 12 }}>
                    Review ({r.policy}) ·{" "}
                    <span
                      className={
                        r.outcome === "quorum"
                          ? "status-ok"
                          : r.outcome === "degraded" || r.outcome === "running"
                            ? "status-warn"
                            : "status-danger"
                      }
                    >
                      {r.outcome}
                    </span>
                  </strong>
                  <span className="muted mono" style={{ fontSize: 11 }}>
                    tree {r.treeSha.slice(0, 8)}
                  </span>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                  {r.reviewers.map((rev) => (
                    <div
                      key={rev.agent}
                      style={{ fontSize: 11, display: "flex", gap: 6, flexWrap: "wrap" }}
                    >
                      <span className="mono">{rev.agent}</span>
                      <span className="muted">({rev.family})</span>
                      <span
                        className={
                          rev.status === "success"
                            ? "status-ok"
                            : rev.status === "running" || rev.status === "queued"
                              ? "status-warn"
                              : "status-danger"
                        }
                      >
                        {rev.status}
                      </span>
                      <span className="muted num">{rev.durationMs}ms</span>
                      {rev.errorDetail && (
                        <span className="muted" title={rev.errorDetail}>
                          — {rev.errorDetail.slice(0, 80)}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="row-top" style={{ marginBottom: 6 }}>
          <span className="muted" style={{ fontSize: 11 }}>
            Findings ({findings.length})
          </span>
          {!isImmutable && installedProviders.length > 0 && (
            <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11 }}>
              <span className="muted">自动修复派给</span>
              <select
                className="select input-inline"
                value={
                  installedProviders.some((p) => p.agent === fixAgent)
                    ? fixAgent
                    : defaultFixAgent
                }
                onChange={(e) => setFixAgent(e.target.value)}
              >
                {installedProviders.map((p) => (
                  <option key={p.agent} value={p.agent}>
                    {p.agent}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        <div className="list-stack">
          {findings.length === 0 ? (
            <div className="muted" style={{ fontSize: 12 }}>
              暂无待裁决 Finding。
            </div>
          ) : (
            findings.map((f) => {
              const fixPrompt = [
                `Fix finding [${f.severity}] ${f.title}`,
                `Location: ${f.filePath}${f.lineRange ? `:${f.lineRange[0]}-${f.lineRange[1]}` : ""}`,
                `Rationale: ${f.rationale}`,
                f.suggestedFix ? `Suggested fix: ${f.suggestedFix}` : "",
              ]
                .filter(Boolean)
                .join("\n");
              const chosenFixAgent = installedProviders.some(
                (p) => p.agent === fixAgent,
              )
                ? fixAgent
                : defaultFixAgent;

              return (
              <div key={f.id} className="row-item">
                <div className="row-top">
                  <strong style={{ fontSize: 12 }}>
                    [{f.severity.toUpperCase()}] {f.title}
                  </strong>
                  <span
                    className={
                      f.disposition === "open" ? "status-warn" : "status-ok"
                    }
                    style={{ fontSize: 11, fontWeight: 600 }}
                  >
                    {f.disposition}
                  </span>
                </div>
                <div className="muted mono" style={{ fontSize: 11 }}>
                  {f.filePath}
                  {f.lineRange ? `:${f.lineRange[0]}-${f.lineRange[1]}` : ""} ·{" "}
                  {f.sourceAgents.join(", ")}
                </div>
                <div style={{ fontSize: 12 }}>{f.rationale}</div>
                {f.suggestedFix && (
                  <div className="muted" style={{ fontSize: 11 }}>
                    建议：{f.suggestedFix}
                  </div>
                )}
                {!isImmutable && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 2 }}>
                    {installedProviders.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busyAction !== null}
                        onClick={() =>
                          void onAssignFindingFix(chosenFixAgent, f.id, fixPrompt)
                        }
                      >
                        派 {chosenFixAgent} 自动修复
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busyAction !== null}
                      onClick={async () => {
                        await onAdjudicateFinding(f.id, "accepted_fix");
                        onCopyFixPrompt(fixPrompt);
                      }}
                    >
                      采纳并复制
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busyAction !== null}
                      onClick={() => void onAdjudicateFinding(f.id, "dismissed")}
                    >
                      忽略
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void onAdjudicateFinding(f.id, "accepted_risk")
                      }
                    >
                      接受风险
                    </button>
                  </div>
                )}
              </div>
              );
            })
          )}
        </div>
      </section>
    </aside>
  );
}
