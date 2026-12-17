import { useState } from "react";
import type {
  AgentTurnRecord,
  AgentTurnRole,
  CheckpointRecord,
  DiffResponse,
  GitStatusResponse,
  ProviderInfo,
  RiskProfile,
  SliceDetail,
} from "@tiers/contracts";
import { DiffViewer } from "./DiffViewer.js";
import { ThreadPane } from "./ThreadPane.js";

export type CenterTab = "diff" | "checkpoints" | "decisions" | "thread";

interface CenterPaneProps {
  detail: SliceDetail | null;
  diff: DiffResponse | null;
  diffLoading: boolean;
  fromRef: string;
  toRef: string;
  activeTab: CenterTab;
  onChangeTab: (tab: CenterTab) => void;
  onChangeDiffRange: (from: string, to: string) => void;
  onCreateCheckpoint: (label: string) => Promise<void>;
  onChangeRiskProfile: (riskProfile: RiskProfile) => Promise<void>;
  onRequestRollback: (cp: CheckpointRecord) => void;
  onResolveDecision: (
    decisionId: string,
    selectedOption: string,
    resolutionNote: string,
  ) => Promise<void>;
  onUserVerify: () => Promise<void>;
  onCompleteSlice: () => Promise<void>;
  turns: AgentTurnRecord[];
  providers: ProviderInfo[];
  liveThreadStreams: Record<string, string>;
  draftThreadPrompt: string;
  onDraftThreadPromptChange: (next: string) => void;
  onRunTurns: (input: {
    agents: string[];
    role: AgentTurnRole;
    prompt: string;
    includeContext: boolean;
    resumeSession: boolean;
    autoCheckpoint: boolean;
  }) => Promise<void>;
  onCancelTurn: (turnId: string) => Promise<void>;
  gitStatus: GitStatusResponse | null;
  onOpenCommitDialog: () => void;
  busyAction: string | null;
}

export function CenterPane({
  detail,
  diff,
  diffLoading,
  fromRef,
  toRef,
  activeTab,
  onChangeTab,
  onChangeDiffRange,
  onCreateCheckpoint,
  onChangeRiskProfile,
  onRequestRollback,
  onResolveDecision,
  onUserVerify,
  onCompleteSlice,
  turns,
  providers,
  liveThreadStreams,
  draftThreadPrompt,
  onDraftThreadPromptChange,
  onRunTurns,
  onCancelTurn,
  gitStatus,
  onOpenCommitDialog,
  busyAction,
}: CenterPaneProps) {
  const [cpLabel, setCpLabel] = useState("");
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>({});

  if (!detail) {
    return (
      <main className="pane center-pane">
        <div className="empty-state" style={{ marginTop: 64 }}>
          <h2 style={{ margin: "0 0 8px", fontSize: 16 }}>选择一个 Slice 或新建任务</h2>
          <p className="muted">
            通过左栏切换项目与 Slice，查看隐藏 Git Ref Checkpoint Diff、真实验证矩阵与交叉评审裁决台。
          </p>
        </div>
      </main>
    );
  }

  const { statusView, checkpoints, decisions } = detail;
  const { slice, pendingDecisions, missingGates, advisories, canComplete } = statusView;
  const isImmutable = slice.status === "completed" || slice.status === "archived";

  const handleQuickCheckpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = cpLabel.trim() || `manual snapshot #${checkpoints.length + 1}`;
    await onCreateCheckpoint(label);
    setCpLabel("");
  };

  return (
    <main className="pane center-pane">
      <header className="slice-header">
        <div className="slice-header-top">
          <div style={{ minWidth: 0, flex: 1 }}>
            <h2 className="slice-title">{slice.title}</h2>
            <p className="slice-goal">
              {slice.goal}{" "}
              <span className="mono muted">
                ({detail.project.name} · {gitStatus?.branch ?? slice.branch}
                {gitStatus?.isWorktree ? " · worktree" : ""} · {slice.status})
              </span>
            </p>
            {slice.nonGoals.length > 0 && (
              <p className="muted" style={{ margin: "4px 0 0", fontSize: 11 }}>
                Non-goals: {slice.nonGoals.join(" · ")}
              </p>
            )}
          </div>

          <div className="slice-actions">
            <select
              aria-label="Risk profile"
              className="select input-inline"
              value={slice.riskProfile}
              disabled={isImmutable || busyAction !== null}
              onChange={(e) =>
                void onChangeRiskProfile(e.target.value as RiskProfile)
              }
            >
              <option value="quick">Quick</option>
              <option value="standard">Standard</option>
              <option value="strict">Strict</option>
            </select>

            <button
              type="button"
              className="btn btn-ok"
              disabled={
                isImmutable || Boolean(slice.userVerifiedAt) || busyAction !== null
              }
              onClick={() => void onUserVerify()}
              title={
                slice.userVerifiedAt
                  ? `Verified at ${slice.userVerifiedAt}`
                  : "Mark slice as human-verified"
              }
            >
              {slice.userVerifiedAt ? "✓ User Verified" : "User Verified"}
            </button>

            <button
              type="button"
              className="btn"
              disabled={busyAction !== null}
              onClick={onOpenCommitDialog}
              title="Commit & Push workspace changes"
            >
              Commit / Push
              {gitStatus && !gitStatus.clean ? (
                <span className="status-warn num"> ({gitStatus.changedCount})</span>
              ) : null}
            </button>

            <button
              type="button"
              className="btn btn-primary"
              disabled={!canComplete || busyAction !== null}
              onClick={() => void onCompleteSlice()}
              title={
                missingGates.length > 0
                  ? missingGates.join("\n")
                  : "Seal and complete this slice"
              }
            >
              {slice.status === "completed" ? "Completed" : "Complete Slice"}
            </button>
          </div>
        </div>

        {(missingGates.length > 0 || advisories.length > 0) &&
          !isImmutable && (
            <div className="gate-banner">
              {missingGates.map((gate, i) => (
                <div key={i}>• Gate: {gate}</div>
              ))}
              {advisories.map((adv, i) => (
                <div key={`adv-${i}`} className="muted">
                  • Note: {adv}
                </div>
              ))}
            </div>
          )}
      </header>

      <nav className="tabs" aria-label="Slice views">
        <button
          type="button"
          className={`tab-btn${activeTab === "diff" ? " active" : ""}`}
          onClick={() => onChangeTab("diff")}
        >
          Diff
        </button>
        <button
          type="button"
          className={`tab-btn${activeTab === "thread" ? " active" : ""}`}
          onClick={() => onChangeTab("thread")}
        >
          Thread (<span className="num">{turns.length}</span>)
        </button>
        <button
          type="button"
          className={`tab-btn${activeTab === "checkpoints" ? " active" : ""}`}
          onClick={() => onChangeTab("checkpoints")}
        >
          Checkpoints (<span className="num">{checkpoints.length}</span>)
        </button>
        <button
          type="button"
          className={`tab-btn${activeTab === "decisions" ? " active" : ""}`}
          onClick={() => onChangeTab("decisions")}
        >
          Decisions (
          <span className="num">{pendingDecisions.length}</span>)
        </button>
      </nav>

      <div className="center-body scroller">
        {activeTab === "diff" && (
          <div>
            <div className="toolbar">
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                <span className="muted">From</span>
                <select
                  className="select input-inline mono"
                  value={fromRef}
                  onChange={(e) => onChangeDiffRange(e.target.value, toRef)}
                >
                  <option value="HEAD">HEAD</option>
                  {checkpoints.map((cp) => (
                    <option key={cp.id} value={cp.gitRef}>
                      cp#{cp.sequence} ({cp.label})
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                <span className="muted">To</span>
                <select
                  className="select input-inline mono"
                  value={toRef}
                  onChange={(e) => onChangeDiffRange(fromRef, e.target.value)}
                >
                  <option value="WORKING_TREE">Working Tree</option>
                  {checkpoints.map((cp) => (
                    <option key={cp.id} value={cp.gitRef}>
                      cp#{cp.sequence} ({cp.label})
                    </option>
                  ))}
                </select>
              </label>

              {!isImmutable && (
                <form
                  onSubmit={(e) => void handleQuickCheckpoint(e)}
                  style={{ display: "flex", gap: 6, marginLeft: "auto" }}
                >
                  <input
                    className="input input-inline"
                    style={{ width: 170 }}
                    placeholder="Checkpoint label..."
                    value={cpLabel}
                    onChange={(e) => setCpLabel(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="btn"
                    disabled={busyAction !== null}
                  >
                    + Snapshot
                  </button>
                </form>
              )}
            </div>

            <DiffViewer
              diff={diff}
              loading={diffLoading}
              onSendCommentsToThread={
                !isImmutable
                  ? (promptText) => {
                      onDraftThreadPromptChange(promptText);
                      onChangeTab("thread");
                    }
                  : undefined
              }
            />
          </div>
        )}

        {activeTab === "checkpoints" && (
          <div className="list-stack">
            {checkpoints.length === 0 ? (
              <div className="empty-state">尚无 Checkpoint 快照。</div>
            ) : (
              [...checkpoints].reverse().map((cp) => (
                <div key={cp.id} className="row-item">
                  <div className="row-top">
                    <div>
                      <strong className="mono">cp#{cp.sequence}</strong>{" "}
                      <span>{cp.label}</span>{" "}
                      <span className="muted" style={{ fontSize: 11 }}>
                        ({cp.kind})
                      </span>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          onChangeDiffRange(cp.gitRef, "WORKING_TREE");
                          onChangeTab("diff");
                        }}
                      >
                        对比工作区
                      </button>
                      {!isImmutable && (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={busyAction !== null}
                          onClick={() => onRequestRollback(cp)}
                        >
                          回滚到此快照
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="muted mono" style={{ fontSize: 11 }}>
                    tree {cp.treeSha.slice(0, 10)} · {cp.changedFiles} files ·{" "}
                    <span className="status-ok">+{cp.insertions}</span>{" "}
                    <span className="status-danger">-{cp.deletions}</span> ·{" "}
                    {new Date(cp.createdAt).toLocaleString()}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {activeTab === "decisions" && (
          <div className="list-stack">
            {decisions.length === 0 ? (
              <div className="empty-state">当前没有阻塞决策记录。</div>
            ) : (
              decisions.map((d) => {
                const chosen =
                  selectedOptions[d.id] ?? d.options[0] ?? "Confirm";
                return (
                  <div key={d.id} className="row-item">
                    <div className="row-top">
                      <strong>{d.question}</strong>
                      <span
                        className={
                          d.status === "pending" ? "status-warn" : "status-ok"
                        }
                        style={{ fontSize: 11, fontWeight: 600 }}
                      >
                        {d.status}
                      </span>
                    </div>

                    {d.status === "pending" ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {d.options.length > 0 ? (
                          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            {d.options.map((opt) => (
                              <label key={opt} className="reviewer-option">
                                <input
                                  type="radio"
                                  name={`dec-${d.id}`}
                                  checked={chosen === opt}
                                  onChange={() =>
                                    setSelectedOptions((prev) => ({
                                      ...prev,
                                      [d.id]: opt,
                                    }))
                                  }
                                />
                                <span>{opt}</span>
                              </label>
                            ))}
                          </div>
                        ) : (
                          <input
                            className="input"
                            placeholder="Decision choice..."
                            value={chosen}
                            onChange={(e) =>
                              setSelectedOptions((prev) => ({
                                ...prev,
                                [d.id]: e.target.value,
                              }))
                            }
                          />
                        )}
                        <div style={{ display: "flex", gap: 8 }}>
                          <input
                            className="input"
                            placeholder="Optional rationale / note..."
                            value={decisionNotes[d.id] ?? ""}
                            onChange={(e) =>
                              setDecisionNotes((prev) => ({
                                ...prev,
                                [d.id]: e.target.value,
                              }))
                            }
                          />
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={busyAction !== null}
                            onClick={() =>
                              void onResolveDecision(
                                d.id,
                                chosen,
                                decisionNotes[d.id] ?? "",
                              )
                            }
                          >
                            确认决策
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="muted" style={{ fontSize: 12 }}>
                        已选择：<strong>{d.selectedOption}</strong>
                        {d.resolutionNote ? ` — ${d.resolutionNote}` : ""}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {activeTab === "thread" && (
          <ThreadPane
            turns={turns}
            providers={providers}
            liveStreams={liveThreadStreams}
            draftPrompt={draftThreadPrompt}
            onDraftPromptChange={onDraftThreadPromptChange}
            onRunTurns={onRunTurns}
            onCancelTurn={onCancelTurn}
            onInspectCheckpointDiff={(cpId) => {
              const idx = checkpoints.findIndex((c) => c.id === cpId);
              if (idx === -1) return;
              const targetCp = checkpoints[idx]!;
              const prevRef = idx > 0 ? checkpoints[idx - 1]!.gitRef : "HEAD";
              onChangeDiffRange(prevRef, targetCp.gitRef);
              onChangeTab("diff");
            }}
            busyAction={busyAction}
          />
        )}
      </div>
    </main>
  );
}
