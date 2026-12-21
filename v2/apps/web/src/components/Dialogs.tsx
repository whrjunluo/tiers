import { useEffect, useId, useRef, useState } from "react";
import type {
  CheckpointRecord,
  GitStatusResponse,
  LearningRecord,
  ProjectRecord,
  ProviderActionResponse,
  ProviderInfo,
  RiskProfile,
} from "@tiers/contracts";
import type { ProviderProbeResult } from "../api/client.js";

interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  titleId: string;
  children: React.ReactNode;
}

function ModalShell({ open, onClose, titleId, children }: ModalShellProps) {
  const ref = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={() => {
        if (ref.current) {
          ref.current.returnValue = "";
        }
        onClose();
      }}
    >
      {open ? children : null}
    </dialog>
  );
}

export function SafeRollbackDialog({
  checkpoint,
  onClose,
  onConfirm,
}: {
  checkpoint: CheckpointRecord | null;
  onClose: () => void;
  onConfirm: (cp: CheckpointRecord) => Promise<void>;
}) {
  const titleId = useId();
  const [submitting, setSubmitting] = useState(false);

  return (
    <ModalShell open={Boolean(checkpoint)} onClose={onClose} titleId={titleId}>
      {checkpoint && (
        <div className="dialog-body">
          <h1 id={titleId} className="dialog-title">
            回滚工作区到 cp#{checkpoint.sequence}？
          </h1>
          <p style={{ margin: 0, fontSize: 12 }}>
            将把当前工作区文件恢复为快照{" "}
            <strong className="mono">{checkpoint.label}</strong>（tree{" "}
            <span className="mono">{checkpoint.treeSha.slice(0, 10)}</span>）。
            回滚前服务端会自动保存一个 <span className="mono">pre_rollback</span>{" "}
            安全快照，不会破坏当前分支历史或 stash。
          </p>
          <div className="dialog-actions">
            <button
              type="button"
              className="btn"
              autoFocus
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={submitting}
              onClick={async () => {
                setSubmitting(true);
                try {
                  await onConfirm(checkpoint);
                  onClose();
                } finally {
                  setSubmitting(false);
                }
              }}
            >
              {submitting ? "正在回滚..." : "确认安全回滚"}
            </button>
          </div>
        </div>
      )}
    </ModalShell>
  );
}

export function NewSliceDialog({
  open,
  projects,
  defaultRepoRoot,
  onClose,
  onSubmit,
}: {
  open: boolean;
  projects: ProjectRecord[];
  defaultRepoRoot?: string;
  onClose: () => void;
  onSubmit: (input: {
    repoRoot: string;
    title: string;
    goal: string;
    riskProfile: RiskProfile;
    useWorktree?: boolean;
    worktreeBranch?: string;
    blockingQuestion?: { question: string; options?: string[] };
  }) => Promise<void>;
}) {
  const titleId = useId();
  const [repoRoot, setRepoRoot] = useState(
    defaultRepoRoot ?? projects[0]?.repoRoot ?? "",
  );
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [riskProfile, setRiskProfile] = useState<RiskProfile>("standard");
  const [useWorktree, setUseWorktree] = useState(false);
  const [worktreeBranch, setWorktreeBranch] = useState("");
  const [question, setQuestion] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setRepoRoot(defaultRepoRoot ?? projects[0]?.repoRoot ?? "");
      setError("");
    }
  }, [open, defaultRepoRoot, projects]);

  return (
    <ModalShell open={open} onClose={onClose} titleId={titleId}>
      <form
        className="dialog-body"
        onSubmit={async (e) => {
          e.preventDefault();
          setError("");
          setSubmitting(true);
          try {
            await onSubmit({
              repoRoot: repoRoot.trim(),
              title: title.trim(),
              goal: goal.trim(),
              riskProfile,
              useWorktree,
              worktreeBranch: worktreeBranch.trim() || undefined,
              blockingQuestion: question.trim()
                ? { question: question.trim(), options: ["Proceed", "Revise"] }
                : undefined,
            });
            setTitle("");
            setGoal("");
            setUseWorktree(false);
            setWorktreeBranch("");
            setQuestion("");
            onClose();
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          } finally {
            setSubmitting(false);
          }
        }}
      >
        <h1 id={titleId} className="dialog-title">
          新建 Slice
        </h1>

        <label className="field">
          <span>Git 仓库路径</span>
          <input
            className="input mono"
            required
            autoFocus
            value={repoRoot}
            onChange={(e) => setRepoRoot(e.target.value)}
            placeholder="/path/to/git/repo"
            list="registered-repos"
          />
          <datalist id="registered-repos">
            {projects.map((p) => (
              <option key={p.id} value={p.repoRoot}>
                {p.name}
              </option>
            ))}
          </datalist>
        </label>

        <label className="field">
          <span>Slice 标题</span>
          <input
            className="input"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：订单批量导出接口"
          />
        </label>

        <label className="field">
          <span>目标与验收边界</span>
          <textarea
            className="textarea"
            rows={2}
            required
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder="描述期望改变的用户或系统行为"
          />
        </label>

        <label className="field">
          <span>Risk Profile</span>
          <select
            className="select"
            value={riskProfile}
            onChange={(e) => setRiskProfile(e.target.value as RiskProfile)}
          >
            <option value="quick">Quick — 局部样式/文案/低风险小修</option>
            <option value="standard">Standard — 常规功能与 Bug 修复</option>
            <option value="strict">Strict — 共享契约/架构迁移/核心链路</option>
          </select>
        </label>

        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={useWorktree}
            onChange={(e) => setUseWorktree(e.target.checked)}
          />
          <span>在独立 Git Worktree 中隔离开发（不干扰主工作区）</span>
        </label>

        {useWorktree && (
          <label className="field">
            <span>可选：Worktree 分支名</span>
            <input
              className="input mono"
              value={worktreeBranch}
              onChange={(e) => setWorktreeBranch(e.target.value)}
              placeholder="留空默认生成 tiers/<slice-slug>"
            />
          </label>
        )}

        <label className="field">
          <span>可选：前置阻塞问题</span>
          <input
            className="input"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="留空则直接进入 executing"
          />
        </label>

        {error && (
          <div className="status-danger" style={{ fontSize: 12 }}>
            {error}
          </div>
        )}

        <div className="dialog-actions">
          <button
            type="button"
            className="btn"
            onClick={onClose}
            disabled={submitting}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting}
          >
            {submitting ? "创建中..." : "创建 Slice"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

export function TokenDialog({
  open,
  initialToken,
  onClose,
  onSave,
}: {
  open: boolean;
  initialToken: string;
  onClose: () => void;
  onSave: (token: string) => void;
}) {
  const titleId = useId();
  const [token, setToken] = useState(initialToken);

  useEffect(() => {
    if (open) setToken(initialToken);
  }, [open, initialToken]);

  return (
    <ModalShell open={open} onClose={onClose} titleId={titleId}>
      <form
        className="dialog-body"
        onSubmit={(e) => {
          e.preventDefault();
          onSave(token.trim());
          onClose();
        }}
      >
        <h1 id={titleId} className="dialog-title">
          连接本地 tiers-server
        </h1>
        <p className="muted" style={{ margin: 0, fontSize: 12 }}>
          使用 <span className="mono">tiers serve</span> 启动时会自动打开带{" "}
          <span className="mono">#token=...</span> 的 workbenchUrl；若手动访问，请粘贴本地 token。
        </p>
        <label className="field">
          <span>Bearer Token</span>
          <input
            className="input mono"
            required
            autoFocus
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="粘贴 v2-server.token 内容"
          />
        </label>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            保存并连接
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

export function LearningsDialog({
  open,
  learnings,
  onClose,
  onAdd,
}: {
  open: boolean;
  learnings: LearningRecord[];
  onClose: () => void;
  onAdd: (category: string, note: string) => Promise<void>;
}) {
  const titleId = useId();
  const [category, setCategory] = useState("risk-calibration");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  return (
    <ModalShell open={open} onClose={onClose} titleId={titleId}>
      <div className="dialog-body">
        <h1 id={titleId} className="dialog-title">
          规则沉淀记录 ({learnings.length})
        </h1>

        <form
          style={{ display: "flex", gap: 6 }}
          onSubmit={async (e) => {
            e.preventDefault();
            if (!note.trim()) return;
            setSubmitting(true);
            try {
              await onAdd(category.trim(), note.trim());
              setNote("");
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <input
            className="input input-inline"
            style={{ width: 168, flexShrink: 0 }}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            placeholder="category"
          />
          <input
            className="input"
            autoFocus
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="记录判级调整或评审偏好..."
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting}
          >
            记录
          </button>
        </form>

        <div className="list-stack scroller" style={{ maxHeight: 280 }}>
          {learnings.length === 0 ? (
            <div className="muted" style={{ fontSize: 12 }}>
              尚无规则记录。
            </div>
          ) : (
            [...learnings].reverse().map((item) => (
              <div key={item.id} className="row-item">
                <div className="row-top">
                  <strong style={{ fontSize: 12 }}>{item.category}</strong>
                  <span className="muted" style={{ fontSize: 11 }}>
                    {new Date(item.createdAt).toLocaleString()}
                  </span>
                </div>
                <div style={{ fontSize: 12 }}>{item.note}</div>
              </div>
            ))
          )}
        </div>

        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

function healthDotClass(provider: ProviderInfo): string {
  if (!provider.installed) return "dot-muted";
  switch (provider.health.status) {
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

export function ProviderDetailDialog({
  provider,
  onClose,
  onProbe,
  onReset,
  onResetAll,
  onInstall,
  onUpgrade,
  onCopyCommand,
}: {
  provider: ProviderInfo | null;
  onClose: () => void;
  onProbe: (agent: string) => Promise<ProviderProbeResult>;
  onReset: (agent: string) => Promise<void>;
  onResetAll: () => Promise<void>;
  onInstall: (agent: string) => Promise<ProviderActionResponse>;
  onUpgrade: (agent: string) => Promise<ProviderActionResponse>;
  onCopyCommand: (command: string) => void;
}) {
  const titleId = useId();
  const [probing, setProbing] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [probeResult, setProbeResult] = useState<ProviderProbeResult | null>(
    null,
  );
  const [actionResult, setActionResult] = useState<ProviderActionResponse | null>(
    null,
  );
  const [error, setError] = useState("");

  useEffect(() => {
    setProbeResult(null);
    setActionResult(null);
    setError("");
  }, [provider?.agent]);

  const activeCommand = provider
    ? provider.installed
      ? provider.upgradeCommand ?? provider.installCommand
      : provider.installCommand
    : null;

  return (
    <ModalShell open={Boolean(provider)} onClose={onClose} titleId={titleId}>
      {provider && (
        <div className="dialog-body">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <div>
              <h1
                id={titleId}
                className="dialog-title"
                style={{ display: "flex", alignItems: "center", gap: 8 }}
              >
                <span className={`dot ${healthDotClass(provider)}`} />
                <span>{provider.displayName ?? provider.agent}</span>
                <span className="muted" style={{ fontSize: 12, fontWeight: 400 }}>
                  ({provider.agent} · {provider.family})
                </span>
              </h1>
              {provider.description && (
                <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                  {provider.description}
                </div>
              )}
            </div>
            <span className="badge mono">{provider.health.status}</span>
          </div>

          {provider.deprecatedNote && (
            <div className="gate-banner" style={{ fontSize: 11.5 }}>
              {provider.deprecatedNote}
            </div>
          )}

          <div className="provider-badges">
            <span className={`badge${provider.installed ? " badge-ok" : ""}`}>
              {provider.installed ? "installed" : "not installed"}
            </span>
            <span className={`badge${provider.reviewCapable ? " badge-ok" : ""}`}>
              {provider.reviewCapable ? "reviewCapable" : "review unavailable"}
            </span>
            <span className="badge">
              {provider.supportsResume ? "resume" : "no-resume"}
            </span>
            <span className="badge">
              {provider.supportsStdinPrompt ? "stdin" : "arg/file"}
            </span>
            <span className="badge">
              {provider.autoEligible ? "auto-routable" : "manual-only"}
            </span>
            <span className="badge">{provider.source}</span>
          </div>

          <div className="provider-kv">
            <div>
              <div className="muted" style={{ fontSize: 11 }}>
                Binary
              </div>
              <div className="mono" style={{ wordBreak: "break-all" }}>
                {provider.binaryPath ?? provider.binary}
              </div>
            </div>
            <div>
              <div className="muted" style={{ fontSize: 11 }}>
                Routing / Timeout
              </div>
              <div className="mono">
                {provider.health.routingPriority} ·{" "}
                {Math.round(provider.health.recommendedTimeoutMs / 1000)}s
              </div>
            </div>
            <div>
              <div className="muted" style={{ fontSize: 11 }}>
                Failures / Successes
              </div>
              <div className="num">
                fail {provider.health.consecutiveFailures} / ok{" "}
                {provider.health.consecutiveSuccesses} (timeouts:{" "}
                {provider.health.timeoutCount})
              </div>
            </div>
            <div>
              <div className="muted" style={{ fontSize: 11 }}>
                Last Duration / Updated
              </div>
              <div className="num">
                {provider.health.lastDurationMs !== null
                  ? `${provider.health.lastDurationMs}ms`
                  : "—"}{" "}
                ·{" "}
                {provider.health.updatedAt
                  ? new Date(provider.health.updatedAt).toLocaleString()
                  : "never"}
              </div>
            </div>
            <div style={{ gridColumn: "1 / -1" }}>
              <div className="muted" style={{ fontSize: 11 }}>
                Recent Outcomes
              </div>
              <div className="mono">
                {provider.health.recentOutcomes.length > 0
                  ? provider.health.recentOutcomes.join(" → ")
                  : "none"}
              </div>
            </div>
          </div>

          {provider.health.lastError && (
            <div>
              <div className="muted" style={{ fontSize: 11 }}>
                Last Error ({provider.health.lastErrorCategory ?? "unknown"})
              </div>
              <pre className="log-pre scroller">{provider.health.lastError}</pre>
            </div>
          )}

          {probeResult && (
            <div>
              <div
                className={probeResult.success ? "status-ok" : "status-danger"}
                style={{ fontSize: 12, fontWeight: 600 }}
              >
                {probeResult.success
                  ? `探活成功 (${probeResult.durationMs}ms)`
                  : `探活失败 (${probeResult.errorCategory ?? "unknown"} · ${probeResult.durationMs}ms)`}
              </div>
              <pre className="log-pre scroller">
                {probeResult.success
                  ? probeResult.messagePreview || "(empty reply)"
                  : probeResult.errorDetail || "(no error detail)"}
              </pre>
            </div>
          )}

          {activeCommand && (
            <div className="row-item">
              <div className="row-top">
                <strong style={{ fontSize: 12 }}>
                  {provider.installed ? "官方升级命令" : "官方安装命令"}
                </strong>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={installing || probing || resetting}
                    onClick={() => onCopyCommand(activeCommand)}
                  >
                    {provider.installed ? "复制升级命令" : "复制安装命令"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={installing || probing || resetting}
                    onClick={async () => {
                      setError("");
                      setInstalling(true);
                      try {
                        const res = provider.installed
                          ? await onUpgrade(provider.agent)
                          : await onInstall(provider.agent);
                        setActionResult(res);
                      } catch (err) {
                        setError(err instanceof Error ? err.message : String(err));
                      } finally {
                        setInstalling(false);
                      }
                    }}
                  >
                    {installing
                      ? provider.installed
                        ? "升级中..."
                        : "安装中..."
                      : provider.installed
                        ? "一键升级"
                        : "一键拉取安装"}
                  </button>
                </div>
              </div>
              <pre className="log-pre scroller">{activeCommand}</pre>
              {actionResult && (
                <div>
                  <div
                    className={actionResult.success ? "status-ok" : "status-danger"}
                    style={{ fontSize: 11.5, fontWeight: 600, marginBottom: 4 }}
                  >
                    {actionResult.success
                      ? `${actionResult.action === "install" ? "安装" : "升级"}成功 (${actionResult.durationMs}ms)`
                      : `${actionResult.action === "install" ? "安装" : "升级"}失败 (exit ${actionResult.exitCode ?? "timeout"})`}
                  </div>
                  {actionResult.outputTail && (
                    <pre className="log-pre scroller">{actionResult.outputTail}</pre>
                  )}
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="status-danger" style={{ fontSize: 12 }}>
              {error}
            </div>
          )}

          <div className="dialog-actions" style={{ justifyContent: "space-between" }}>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                className="btn btn-sm"
                disabled={probing || resetting || installing}
                onClick={async () => {
                  setError("");
                  setResetting(true);
                  try {
                    await onReset(provider.agent);
                    setProbeResult(null);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setResetting(false);
                  }
                }}
              >
                重置状态
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={probing || resetting || installing}
                onClick={async () => {
                  setError("");
                  setResetting(true);
                  try {
                    await onResetAll();
                    setProbeResult(null);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setResetting(false);
                  }
                }}
              >
                重置全部
              </button>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!provider.installed || probing || resetting || installing}
                onClick={async () => {
                  setError("");
                  setProbing(true);
                  try {
                    const res = await onProbe(provider.agent);
                    setProbeResult(res);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setProbing(false);
                  }
                }}
              >
                {probing ? "探活中..." : "探活测试"}
              </button>
              <button
                type="button"
                className="btn"
                autoFocus
                onClick={onClose}
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </ModalShell>
  );
}

export function CommitPushDialog({
  open,
  defaultMessage,
  gitStatus,
  onClose,
  onCommit,
}: {
  open: boolean;
  defaultMessage: string;
  gitStatus: GitStatusResponse | null;
  onClose: () => void;
  onCommit: (input: { message: string; push: boolean }) => Promise<void>;
}) {
  const titleId = useId();
  const [message, setMessage] = useState(defaultMessage);
  const [push, setPush] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setMessage(defaultMessage);
      setError("");
    }
  }, [open, defaultMessage]);

  return (
    <ModalShell open={open} onClose={onClose} titleId={titleId}>
      <form
        className="dialog-body"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!message.trim()) return;
          setError("");
          setSubmitting(true);
          try {
            await onCommit({ message: message.trim(), push });
            onClose();
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          } finally {
            setSubmitting(false);
          }
        }}
      >
        <h1 id={titleId} className="dialog-title">
          提交 / 推送代码
        </h1>
        <div className="provider-kv">
          <div>
            <div className="muted" style={{ fontSize: 11 }}>
              Branch
            </div>
            <div className="mono">{gitStatus?.branch ?? "HEAD"}</div>
          </div>
          <div>
            <div className="muted" style={{ fontSize: 11 }}>
              Workspace Changes
            </div>
            <div className="num">
              {gitStatus
                ? gitStatus.clean
                  ? "Clean (0 pending)"
                  : `${gitStatus.changedCount} changed files`
                : "checking..."}
            </div>
          </div>
        </div>
        <label className="field">
          <span>Commit Message</span>
          <input
            className="input"
            required
            autoFocus
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="feat: describe this slice..."
          />
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={push}
            onChange={(e) => setPush(e.target.checked)}
          />
          <span>提交后同步推送到远端 (git push -u origin)</span>
        </label>
        {error && (
          <div className="status-danger" style={{ fontSize: 12 }}>
            {error}
          </div>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="btn"
            disabled={submitting}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting || !message.trim()}
          >
            {submitting ? "提交中..." : push ? "Commit & Push" : "Commit"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}
