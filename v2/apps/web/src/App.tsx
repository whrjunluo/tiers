import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentTurnRecord,
  AgentTurnRole,
  CheckpointRecord,
  DiffResponse,
  FindingDisposition,
  GitStatusResponse,
  LearningRecord,
  ProjectRecord,
  ProviderInfo,
  RiskProfile,
  SliceDetail,
  SliceRecord,
  VerificationKind,
  VerificationPreset,
} from "@tiers/contracts";
import {
  TiersApiClient,
  TiersWsConnection,
  type WsConnectionState,
} from "./api/client.js";
import { CenterPane, type CenterTab } from "./components/CenterPane.js";
import {
  CommitPushDialog,
  LearningsDialog,
  NewSliceDialog,
  ProviderDetailDialog,
  SafeRollbackDialog,
  TokenDialog,
} from "./components/Dialogs.js";
import { RightPane } from "./components/RightPane.js";
import { Sidebar, type ThemePreference } from "./components/Sidebar.js";
import { ToastStack, type ToastItem } from "./components/Toast.js";

const TOKEN_STORAGE_KEY = "tiers.v2.token";
const THEME_STORAGE_KEY = "tiers.v2.theme";

function bootstrapToken(): string {
  const hash = window.location.hash;
  if (hash.startsWith("#token=")) {
    const token = decodeURIComponent(hash.slice("#token=".length)).trim();
    if (token) {
      sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}`,
      );
      return token;
    }
  }
  return sessionStorage.getItem(TOKEN_STORAGE_KEY) ?? "";
}

export function App() {
  const [token, setToken] = useState<string>(() => bootstrapToken());
  const [tokenDialogOpen, setTokenDialogOpen] = useState<boolean>(
    () => !bootstrapToken(),
  );
  const [theme, setTheme] = useState<ThemePreference>(() => {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return saved === "dark" || saved === "light" ? saved : "system";
  });

  const [wsStatus, setWsStatus] = useState<WsConnectionState>("disconnected");
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [slices, setSlices] = useState<SliceRecord[]>([]);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [learnings, setLearnings] = useState<LearningRecord[]>([]);

  const [selectedSliceId, setSelectedSliceId] = useState<string | null>(null);
  const [centerTab, setCenterTab] = useState<CenterTab>("diff");
  const [detail, setDetail] = useState<SliceDetail | null>(null);
  const [turns, setTurns] = useState<AgentTurnRecord[]>([]);
  const [presets, setPresets] = useState<VerificationPreset[]>([]);
  const [gitStatus, setGitStatus] = useState<GitStatusResponse | null>(null);
  const [fromRef, setFromRef] = useState<string>("HEAD");
  const [toRef, setToRef] = useState<string>("WORKING_TREE");
  const [diff, setDiff] = useState<DiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState<boolean>(false);
  const [liveVerifyLog, setLiveVerifyLog] = useState<string>("");
  const [liveThreadStreams, setLiveThreadStreams] = useState<
    Record<string, string>
  >({});
  const [draftThreadPrompt, setDraftThreadPrompt] = useState<string>("");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [newSliceDialog, setNewSliceDialog] = useState<{
    open: boolean;
    defaultRepoRoot?: string;
  }>({ open: false });
  const [rollbackTarget, setRollbackTarget] =
    useState<CheckpointRecord | null>(null);
  const [commitDialogOpen, setCommitDialogOpen] = useState<boolean>(false);
  const [selectedProviderAgent, setSelectedProviderAgent] = useState<
    string | null
  >(null);
  const [learningsOpen, setLearningsOpen] = useState<boolean>(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const client = useMemo(
    () =>
      new TiersApiClient(token, () => {
        setTokenDialogOpen(true);
      }),
    [token],
  );

  const selectedSliceRef = useRef<string | null>(selectedSliceId);
  selectedSliceRef.current = selectedSliceId;
  const fromRefLatest = useRef<string>(fromRef);
  fromRefLatest.current = fromRef;
  const toRefLatest = useRef<string>(toRef);
  toRefLatest.current = toRef;
  const refreshingRef = useRef<boolean>(false);
  const refreshQueuedRef = useRef<boolean>(false);

  const pushToast = useCallback(
    (
      message: string,
      action?: { label: string; onAction: () => Promise<void> | void },
    ) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [
        ...prev.slice(-3),
        {
          id,
          message,
          actionLabel: action?.label,
          onAction: action?.onAction,
        },
      ]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 7000);
    },
    [],
  );

  useEffect(() => {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    if (theme === "system") {
      delete document.documentElement.dataset.theme;
    } else {
      document.documentElement.dataset.theme = theme;
    }
  }, [theme]);

  const loadSliceDetailAndDiff = useCallback(
    async (sliceId: string, customFrom?: string, customTo?: string) => {
      const [nextDetail, nextTurns, nextPresets, nextGit] = await Promise.all([
        client.getSliceDetail(sliceId),
        client.listTurns(sliceId).catch(() => [] as AgentTurnRecord[]),
        client.getVerificationPresets(sliceId).catch(() => [] as VerificationPreset[]),
        client.getGitStatus(sliceId).catch(() => null),
      ]);
      setDetail(nextDetail);
      setTurns(nextTurns);
      setPresets(nextPresets);
      setGitStatus(nextGit);

      const resolvedFrom = customFrom ?? fromRefLatest.current;
      const resolvedTo = customTo ?? toRefLatest.current;
      setDiffLoading(true);
      try {
        const nextDiff = await client.getDiff(sliceId, resolvedFrom, resolvedTo);
        setDiff(nextDiff);
      } catch {
        setDiff(null);
      } finally {
        setDiffLoading(false);
      }
    },
    [client],
  );

  const refreshGlobal = useCallback(async () => {
    if (!token) return;
    if (refreshingRef.current) {
      refreshQueuedRef.current = true;
      return;
    }
    refreshingRef.current = true;
    try {
      const [projList, sliceList, provList, learnList] = await Promise.all([
        client.listProjects(),
        client.listSlices(),
        client.listProviders(),
        client.listLearnings(),
      ]);
      setProjects(projList);
      setSlices(sliceList);
      setProviders(provList);
      setLearnings(learnList);

      const currentId = selectedSliceRef.current;
      const nextId =
        currentId && sliceList.some((s) => s.id === currentId)
          ? currentId
          : sliceList[0]?.id ?? null;

      if (nextId !== currentId) {
        setSelectedSliceId(nextId);
        setFromRef("HEAD");
        setToRef("WORKING_TREE");
      }
      if (nextId) {
        await loadSliceDetailAndDiff(nextId);
      } else {
        setDetail(null);
        setTurns([]);
        setPresets([]);
        setGitStatus(null);
        setDiff(null);
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "加载状态失败");
    } finally {
      refreshingRef.current = false;
      if (refreshQueuedRef.current) {
        refreshQueuedRef.current = false;
        void refreshGlobal();
      }
    }
  }, [client, loadSliceDetailAndDiff, pushToast, token]);

  useEffect(() => {
    if (!token) return;
    void refreshGlobal();
  }, [token, refreshGlobal]);

  useEffect(() => {
    if (!token) {
      setWsStatus("disconnected");
      return;
    }

    const ws = new TiersWsConnection(token, {
      onStatusChange: setWsStatus,
      onEvent: (ev) => {
        if (ev.type === "verification.recorded") {
          setLiveVerifyLog("");
        }
        void refreshGlobal();
      },
      onReplayComplete: () => {
        void refreshGlobal();
      },
      onProgress: (msg) => {
        if (msg.sliceId !== selectedSliceRef.current) return;
        if (
          msg.channel === "verify" &&
          typeof msg.payload.chunk === "string"
        ) {
          setLiveVerifyLog((prev) => (prev + msg.payload.chunk).slice(-8000));
        } else if (msg.channel === "thread") {
          const turnId =
            typeof msg.payload.turnId === "string" ? msg.payload.turnId : "";
          if (!turnId) return;
          if (typeof msg.payload.chunk === "string") {
            setLiveThreadStreams((prev) => ({
              ...prev,
              [turnId]: ((prev[turnId] ?? "") + msg.payload.chunk).slice(-8000),
            }));
          }
          if (msg.payload.done === true || msg.payload.status === "running") {
            if (msg.payload.done === true) {
              setLiveThreadStreams((prev) => {
                const next = { ...prev };
                delete next[turnId];
                return next;
              });
            }
            void client
              .listTurns(msg.sliceId)
              .then(setTurns)
              .catch(() => {});
          }
        }
      },
      onAuthFailure: () => setTokenDialogOpen(true),
    });

    void client
      .health()
      .then((h) => {
        ws.setLastSequence(h.lastSequence);
        ws.connect();
      })
      .catch(() => {
        ws.connect();
      });

    return () => {
      ws.close();
    };
  }, [token, client, refreshGlobal]);

  const handleSelectSlice = async (sliceId: string) => {
    setSelectedSliceId(sliceId);
    setFromRef("HEAD");
    setToRef("WORKING_TREE");
    setLiveVerifyLog("");
    await loadSliceDetailAndDiff(sliceId, "HEAD", "WORKING_TREE");
  };

  const handleChangeDiffRange = (nextFrom: string, nextTo: string) => {
    setFromRef(nextFrom);
    setToRef(nextTo);
    if (selectedSliceId) {
      void loadSliceDetailAndDiff(selectedSliceId, nextFrom, nextTo);
    }
  };

  const withAction = async (label: string, fn: () => Promise<void>) => {
    setBusyAction(label);
    try {
      await fn();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const selectedProvider = useMemo(
    () => providers.find((p) => p.agent === selectedProviderAgent) ?? null,
    [providers, selectedProviderAgent],
  );

  return (
    <div className="workbench">
      <Sidebar
        wsStatus={wsStatus}
        theme={theme}
        onThemeChange={setTheme}
        projects={projects}
        slices={slices}
        selectedSliceId={selectedSliceId}
        onSelectSlice={(id) => void handleSelectSlice(id)}
        onOpenNewSlice={(repo) =>
          setNewSliceDialog({ open: true, defaultRepoRoot: repo })
        }
        providers={providers}
        onSelectProvider={(p) => setSelectedProviderAgent(p.agent)}
        onRescanProviders={async () => {
          const next = await client.rescanProviders();
          setProviders(next);
          const count = next.filter((p) => p.installed).length;
          pushToast(`已重新扫描，发现 ${count} 个已安装 CLI`);
        }}
        learnings={learnings}
        onOpenLearnings={() => setLearningsOpen(true)}
        onOpenTokenDialog={() => setTokenDialogOpen(true)}
      />

      <CenterPane
        detail={detail}
        diff={diff}
        diffLoading={diffLoading}
        fromRef={fromRef}
        toRef={toRef}
        activeTab={centerTab}
        onChangeTab={setCenterTab}
        onChangeDiffRange={handleChangeDiffRange}
        onCreateCheckpoint={async (label) => {
          if (!selectedSliceId) return;
          await withAction("checkpoint", async () => {
            await client.createCheckpoint(selectedSliceId, { label });
            await refreshGlobal();
            pushToast(`已创建快照：${label}`);
          });
        }}
        onChangeRiskProfile={async (nextRisk: RiskProfile) => {
          if (!detail) return;
          const prevRisk = detail.statusView.slice.riskProfile;
          if (prevRisk === nextRisk) return;
          const s = detail.statusView.slice;
          await withAction("risk", async () => {
            await client.upsertSlice({
              repoRoot: s.repoRoot,
              sliceId: s.id,
              title: s.title,
              goal: s.goal,
              riskProfile: nextRisk,
              scopePaths: s.scopePaths,
              nonGoals: s.nonGoals,
              requireBusinessCheck: s.requireBusinessCheck,
              requireFidelityCheck: s.requireFidelityCheck,
            });
            await refreshGlobal();
            pushToast(`Risk Profile 已调整为 ${nextRisk}`, {
              label: "沉淀为规则",
              onAction: async () => {
                await client.recordLearning({
                  projectId: s.projectId,
                  category: "risk-calibration",
                  note: `${s.title}: adjusted ${prevRisk} -> ${nextRisk}`,
                  sourceSliceId: s.id,
                });
                await refreshGlobal();
              },
            });
          });
        }}
        onRequestRollback={(cp) => setRollbackTarget(cp)}
        onResolveDecision={async (decisionId, selectedOption, resolutionNote) => {
          await withAction("decision", async () => {
            await client.resolveDecision(decisionId, {
              selectedOption,
              resolutionNote: resolutionNote || null,
            });
            await refreshGlobal();
          });
        }}
        onUserVerify={async () => {
          if (!selectedSliceId) return;
          await withAction("user-verify", async () => {
            await client.userVerify(selectedSliceId, "Verified in Workbench UI");
            await refreshGlobal();
            pushToast("已记录 User Verified");
          });
        }}
        onCompleteSlice={async () => {
          if (!selectedSliceId) return;
          await withAction("complete", async () => {
            await client.completeSlice(selectedSliceId);
            await refreshGlobal();
            pushToast("Slice 已封存完成");
          });
        }}
        turns={turns}
        providers={providers}
        liveThreadStreams={liveThreadStreams}
        draftThreadPrompt={draftThreadPrompt}
        onDraftThreadPromptChange={setDraftThreadPrompt}
        onRunTurns={async (input: {
          agents: string[];
          role: AgentTurnRole;
          prompt: string;
          includeContext: boolean;
          resumeSession: boolean;
          autoCheckpoint: boolean;
        }) => {
          if (!selectedSliceId) return;
          await withAction("thread", async () => {
            const res = await client.runTurns(selectedSliceId, input);
            await refreshGlobal();
            const okCount = res.filter((r) => r.status === "completed").length;
            pushToast(`协作执行结束：${okCount}/${res.length} 成功`);
          });
        }}
        onCancelTurn={async (turnId) => {
          await client.cancelTurn(turnId);
          pushToast("已请求中止当前 Agent 任务");
        }}
        gitStatus={gitStatus}
        onOpenCommitDialog={() => setCommitDialogOpen(true)}
        busyAction={busyAction}
      />

      <RightPane
        detail={detail}
        providers={providers}
        presets={presets}
        liveVerifyLog={liveVerifyLog}
        onRunVerification={async (kind: VerificationKind, command: string) => {
          if (!selectedSliceId) return;
          setLiveVerifyLog("");
          await withAction("verify", async () => {
            const v = await client.runVerification(selectedSliceId, {
              kind,
              command,
            });
            await refreshGlobal();
            pushToast(
              v.passed
                ? `验证通过：${v.kind} (${v.durationMs}ms)`
                : `验证失败：exit ${v.exitCode ?? "timeout"}`,
            );
          });
        }}
        onRequestReview={async (input) => {
          if (!selectedSliceId) return;
          await withAction("review", async () => {
            const session = await client.requestReview(selectedSliceId, input);
            await refreshGlobal();
            pushToast(`交叉评审结束：${session.outcome}`);
          });
        }}
        onCancelReview={async (reviewSessionId) => {
          await client.cancelReview(reviewSessionId);
          pushToast("已请求中止交叉评审");
        }}
        onAdjudicateFinding={async (
          findingId: string,
          disposition: Exclude<FindingDisposition, "open">,
        ) => {
          const s = detail?.statusView.slice;
          await withAction("adjudicate", async () => {
            await client.adjudicateFinding(findingId, { disposition });
            await refreshGlobal();
            if (disposition === "dismissed" && s) {
              pushToast("已忽略 Finding", {
                label: "沉淀忽略规则",
                onAction: async () => {
                  await client.recordLearning({
                    projectId: s.projectId,
                    category: "review-preference",
                    note: `Dismissed review finding ${findingId} on ${s.title}`,
                    sourceSliceId: s.id,
                  });
                  await refreshGlobal();
                },
              });
            }
          });
        }}
        onAssignFindingFix={async (agent, findingId, prompt) => {
          if (!selectedSliceId) return;
          setCenterTab("thread");
          await withAction("thread", async () => {
            const res = await client.runTurns(selectedSliceId, {
              agents: [agent],
              role: "fix",
              prompt,
              findingId,
              includeContext: true,
              resumeSession: true,
              autoCheckpoint: true,
            });
            await refreshGlobal();
            const done = res[0];
            pushToast(
              done?.status === "completed"
                ? `${agent} 已完成自动修复`
                : `${agent} 修复失败：${done?.errorCategory ?? "unknown"}`,
            );
          });
        }}
        onCopyFixPrompt={(text) => {
          void navigator.clipboard?.writeText(text);
          pushToast("已采纳并复制修复指令到剪贴板");
        }}
        busyAction={busyAction}
      />

      <SafeRollbackDialog
        checkpoint={rollbackTarget}
        onClose={() => setRollbackTarget(null)}
        onConfirm={async (cp) => {
          if (!selectedSliceId) return;
          await withAction("rollback", async () => {
            await client.rollback(selectedSliceId, cp.id);
            await refreshGlobal();
            pushToast(`已安全回滚至 cp#${cp.sequence}（已保留 pre_rollback 快照）`);
          });
        }}
      />

      <NewSliceDialog
        open={newSliceDialog.open}
        projects={projects}
        defaultRepoRoot={newSliceDialog.defaultRepoRoot}
        onClose={() => setNewSliceDialog({ open: false })}
        onSubmit={async (input) => {
          const slice = await client.upsertSlice(input);
          setSelectedSliceId(slice.id);
          await refreshGlobal();
          pushToast(`已创建 Slice：${slice.title}`);
        }}
      />

      <TokenDialog
        open={tokenDialogOpen}
        initialToken={token}
        onClose={() => setTokenDialogOpen(false)}
        onSave={(nextToken) => {
          sessionStorage.setItem(TOKEN_STORAGE_KEY, nextToken);
          setToken(nextToken);
        }}
      />

      <ProviderDetailDialog
        provider={selectedProvider}
        onClose={() => setSelectedProviderAgent(null)}
        onProbe={async (agent) => {
          const res = await client.probeProvider(agent);
          setProviders(res.providers);
          pushToast(
            res.probe.success
              ? `${agent} 探活成功 (${res.probe.durationMs}ms)`
              : `${agent} 探活失败：${res.probe.errorCategory ?? "unknown"}`,
          );
          return res.probe;
        }}
        onReset={async (agent) => {
          const next = await client.resetProviderHealth(agent);
          setProviders(next);
          pushToast(`已重置 ${agent} 健康状态`);
        }}
        onResetAll={async () => {
          const next = await client.resetProviderHealth();
          setProviders(next);
          pushToast("已重置全部 Provider 健康状态");
        }}
        onInstall={async (agent) => {
          const res = await client.installProvider(agent);
          setProviders(res.providers);
          pushToast(
            res.success
              ? `${agent} 安装完成`
              : `${agent} 安装失败 (exit ${res.exitCode ?? "timeout"})`,
          );
          return res;
        }}
        onUpgrade={async (agent) => {
          const res = await client.upgradeProvider(agent);
          setProviders(res.providers);
          pushToast(
            res.success
              ? `${agent} 升级完成`
              : `${agent} 升级失败 (exit ${res.exitCode ?? "timeout"})`,
          );
          return res;
        }}
        onCopyCommand={(cmd) => {
          void navigator.clipboard?.writeText(cmd);
          pushToast("已复制命令到剪贴板");
        }}
      />

      <CommitPushDialog
        open={commitDialogOpen}
        defaultMessage={
          detail ? `feat: ${detail.statusView.slice.title}` : "chore: commit slice"
        }
        gitStatus={gitStatus}
        onClose={() => setCommitDialogOpen(false)}
        onCommit={async (input) => {
          if (!selectedSliceId) return;
          const res = await client.commitSlice(selectedSliceId, input);
          await refreshGlobal();
          pushToast(res.summary);
        }}
      />

      <LearningsDialog
        open={learningsOpen}
        learnings={learnings}
        onClose={() => setLearningsOpen(false)}
        onAdd={async (category, note) => {
          await client.recordLearning({
            projectId: detail?.statusView.slice.projectId ?? null,
            category,
            note,
            sourceSliceId: detail?.statusView.slice.id ?? null,
          });
          await refreshGlobal();
        }}
      />

      <ToastStack
        toasts={toasts}
        onDismiss={(id) =>
          setToasts((prev) => prev.filter((t) => t.id !== id))
        }
      />
    </div>
  );
}
