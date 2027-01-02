import { Activity, AlertTriangle, Cloud, CloudOff, Cpu, GitBranch, Loader2, Puzzle, RefreshCw, ShieldAlert, Wifi, WifiOff, Zap } from "lucide-react";
import { useApp } from "../stores/useApp";
import { useMods } from "../stores/useMods";
import { ModSlot } from "./ModSlot";
import { cloudStatusMeta, formatNumber, formatTime } from "../services/format";
import { CLOUD_SERVER_URL } from "../services/api";

export function StatusBar() {
  const git = useApp((s) => s.git);
  const providers = useApp((s) => s.providers);
  const selectedProviderId = useApp((s) => s.selectedProviderId);
  const selectedModel = useApp((s) => s.selectedModel);
  const tokens = useApp((s) => s.tokens);
  const activeThreadId = useApp((s) => s.activeThreadId);
  const messagesMap = useApp((s) => s.messages);
  const runningThreads = useApp((s) => s.runningThreads);
  const waitingApprovals = useApp((s) => s.waitingApprovals);
  const tasks = useApp((s) => s.tasks);
  const appVersion = useApp((s) => s.appVersion);
  const previewMode = useApp((s) => s.previewMode);
  const ready = useApp((s) => s.ready);
  const settings = useApp((s) => s.settings);
  const account = useApp((s) => s.account);
  const syncState = useApp((s) => s.syncState);
  const syncBusy = useApp((s) => s.syncBusy);
  const syncNow = useApp((s) => s.syncNow);
  const setAccountModalOpen = useApp((s) => s.setAccountModalOpen);
  const updateInfo = useApp((s) => s.updateInfo);
  const updateChecking = useApp((s) => s.updateChecking);
  const updateInstalling = useApp((s) => s.updateInstalling);
  const updateStage = useApp((s) => s.updateStage);
  const updatePercent = useApp((s) => s.updatePercent);
  const updateError = useApp((s) => s.updateError);
  const checkUpdate = useApp((s) => s.checkUpdate);
  const setUpdateModalOpen = useApp((s) => s.setUpdateModalOpen);
  const openWorkbenchTab = useApp((s) => s.openWorkbenchTab);
  const openSettingsPage = useApp((s) => s.openSettingsPage);
  const mods = useMods((s) => s.mods);
  const loadedModIds = useMods((s) => s.loadedIds);
  const circuit = useMods((s) => s.circuit);

  const provider = providers.find((p) => p.id === selectedProviderId);
  const running = !!(activeThreadId && runningThreads[activeThreadId]);
  const waiting = !!(activeThreadId && waitingApprovals[activeThreadId]);
  const activeMsgs = activeThreadId ? messagesMap[activeThreadId] || [] : [];
  const turns = activeMsgs.filter((m) => m.role === "user").length;
  const activeTasks = tasks.filter((t) => t.status === "running" || t.status === "waiting_approval").length;

  // Context usage: last request prompt tokens when available, otherwise a rough char/4 estimate.
  const approxContext = Math.ceil(activeMsgs.reduce((n, m) => n + m.content.length + (m.reasoning?.length || 0), 0) / 4);
  const contextTokens = tokens.context > 0 ? tokens.context : approxContext;
  const contextWindow = 128_000;
  const contextPercent = Math.min(100, Math.round((contextTokens / contextWindow) * 100));

  let taskLabel = "空闲";
  let taskDot = "bg-white/25";
  if (running) {
    taskLabel = "运行中";
    taskDot = "dot-accent dot-pulse";
  } else if (waiting) {
    taskLabel = "等待审批";
    taskDot = "dot-warning dot-pulse";
  } else if (activeThreadId) {
    const t = tasks.find((x) => x.threadId === activeThreadId);
    if (t?.status === "completed") {
      taskLabel = "已完成";
      taskDot = "dot-success";
    } else if (t?.status === "failed") {
      taskLabel = "失败";
      taskDot = "dot-danger";
    } else if (t?.status === "cancelled") {
      taskLabel = "已取消";
      taskDot = "bg-white/25";
    }
  }

  const loggedIn = !!account?.loggedIn;
  const effectiveSyncStatus = syncBusy ? "syncing" : !loggedIn ? "logged_out" : (syncState?.status ?? "synced");
  const syncMeta = cloudStatusMeta(effectiveSyncStatus);
  const conflictCount = syncState?.conflicts?.length || 0;
  const pendingOutbox = syncState?.pendingOutbox || 0;
  const cloudBase = syncState?.baseUrl || account?.baseUrl || CLOUD_SERVER_URL;
  const syncText = (() => {
    if (syncBusy || !loggedIn) return syncMeta.label;
    if (effectiveSyncStatus === "conflict") return `冲突 ${conflictCount || "?"}`;
    if (effectiveSyncStatus === "offline") return pendingOutbox > 0 ? `离线 · 待传 ${pendingOutbox}` : "离线";
    if (effectiveSyncStatus === "synced") return `已同步${syncState?.revision ? ` r${syncState.revision}` : ""}${pendingOutbox > 0 ? ` · 待传 ${pendingOutbox}` : ""}`;
    return syncMeta.label;
  })();
  const syncTitle = !loggedIn
    ? "未登录：点击登录或注册账号，开启真实云同步"
    : [
        `云同步：${syncMeta.label}`,
        `服务器 ${cloudBase}`,
        `本机 ${syncState?.deviceName || account?.deviceName || "—"}`,
        `待同步 ${pendingOutbox} 项${conflictCount > 0 ? ` · 冲突 ${conflictCount} 项` : ""}`,
        syncState?.revision ? `云端修订 r${syncState.revision}` : "",
        syncState?.lastSyncAt ? `上次同步 ${formatTime(syncState.lastSyncAt)}` : "尚未完成首次同步",
        syncState?.lastResult || "",
        syncState?.lastError ? `错误：${syncState.lastError}` : "",
        effectiveSyncStatus === "conflict" ? "点击打开账号与同步面板处理冲突" : "点击立即同步（推送 + 拉取）",
      ]
        .filter(Boolean)
        .join(" · ");

  // In-app updater stage label (check -> download -> verify -> install -> relaunch).
  const updateStageLabel: Record<string, string> = {
    checking: "检查中…",
    downloading: `下载中 ${Math.round(updatePercent)}%`,
    verifying: "校验中…",
    downloaded: "待安装",
    installing: "安装中…",
    relaunching: "待重启…",
  };
  const updateBusy = updateChecking || updateInstalling;
  let updateText = "";
  if (updateInstalling) updateText = updateStageLabel[updateStage] || "更新中…";
  else if (updateChecking) updateText = "检查中…";
  else if (updateInfo?.hasUpdate) updateText = `发现新版本 v${updateInfo.latestVersion}`;
  else if (updateError) updateText = "更新失败";
  else if (updateInfo) updateText = "已是最新";
  else updateText = "检查更新";
  const updateTitle = updateInstalling
    ? `正在后台更新：${updateText}`
    : updateInfo?.hasUpdate
      ? `发现新版本 v${updateInfo.latestVersion}，点击查看更新详情`
      : updateError
        ? `上次检查更新失败：${updateError}`
        : updateInfo
          ? "当前已是最新版本，点击重新检查"
          : "点击检查更新（应用内下载、静默安装、自动重启）";

  const enabledMods = mods.filter((m) => m.enabled).length;
  const activeModLabel = loadedModIds.length > 0 ? `${loadedModIds.length} 个 Mod 活跃` : enabledMods > 0 ? `${enabledMods} 个 Mod 待加载` : "Mods";

  return (
    <footer
      className="relative z-10 flex h-[32px] flex-shrink-0 items-center gap-3 px-3 text-[11px] text-[var(--text-sub)]"
      style={{ borderTop: "1px solid var(--border)", background: "rgba(9,13,21,0.8)", backdropFilter: "blur(12px)" }}
    >
      {/* Git branch */}
      <div className="hidden min-w-0 items-center gap-1.5 xl:flex" title={git?.isRepo ? "当前 Git 分支" : "当前工作区不是 Git 仓库"}>
        <GitBranch size={13} className={git?.isRepo ? "text-[var(--accent-bright)]" : "text-[var(--text-faint)]"} />
        <span className="max-w-[110px] truncate text-[var(--text-main)]">{git?.isRepo ? git.branch : "未初始化 Git"}</span>
        {git?.isRepo && git.files.length > 0 && <span className="text-[10px] text-[#fcd34d]">{git.files.length} 处改动</span>}
        <span className="mx-0.5 h-3.5 w-px bg-[var(--border)]" />
      </div>

      {/* Model / provider */}
      <div className="flex min-w-0 items-center gap-1.5" title="当前 Provider / 模型（新请求生效）">
        <Cpu size={13} className="flex-shrink-0 text-[var(--accent-bright)]" />
        <span className="max-w-[84px] truncate">{provider?.name || "—"}</span>
        <span className="text-[var(--text-faint)]">/</span>
        <span className="max-w-[120px] truncate font-mono text-[10.5px] text-[var(--text-main)]">{selectedModel || "—"}</span>
      </div>

      <span className="h-3.5 w-px bg-[var(--border)]" />

      {/* Context usage */}
      <div className="flex items-center gap-1.5" title={`上下文占用约 ${formatNumber(contextTokens)} / ${formatNumber(contextWindow)} tokens（按最近一次请求用量或消息长度估算）`}>
        <span className="font-mono text-[10px] text-[var(--text-faint)]">上下文</span>
        <span className="relative h-[5px] w-[42px] overflow-hidden rounded-full bg-white/[0.08]">
          <span className={`absolute inset-y-0 left-0 rounded-full ${contextPercent > 80 ? "bg-[var(--warning)]" : "bg-[var(--accent)]"}`} style={{ width: `${Math.max(3, contextPercent)}%` }} />
        </span>
        <span className={`font-mono text-[10.5px] ${contextPercent > 80 ? "text-[#fcd34d]" : "text-[var(--text-main)]"}`}>{contextPercent}%</span>
      </div>

      <span className="hidden h-3.5 w-px bg-[var(--border)] md:block" />

      {/* Token usage */}
      <div className="hidden items-center gap-1.5 md:flex" title="累计 Token 用量（输入 / 输出）">
        <Zap size={13} className="text-[#fcd34d]" />
        <span className="font-mono text-[10.5px]">
          {formatNumber(tokens.prompt)} <span className="text-[var(--text-faint)]">in</span> / {formatNumber(tokens.completion)} <span className="text-[var(--text-faint)]">out</span>
        </span>
      </div>

      <span className="hidden h-3.5 w-px bg-[var(--border)] md:block" />

      {/* Turn / status */}
      <div className="flex flex-shrink-0 items-center gap-1.5" title={`当前对话模式：${settings.chatMode} · 轮次 ${turns} · Agent 状态`}>
        <span className={`dot ${taskDot}`} />
        <Activity size={12.5} className="hidden text-[var(--text-faint)] sm:inline" />
        <span>
          第 {turns} 轮 · {taskLabel}
        </span>
        {activeTasks > 0 && <span className="text-[10px] text-[#93c5fd]">· {activeTasks} 个任务</span>}
      </div>

      <div className="ml-auto flex flex-shrink-0 items-center gap-3">
        <ModSlot slot="statusbar" className="hidden max-w-[260px] truncate text-[10.5px] text-[var(--text-sub)] xl:inline" />
        {/* Sync */}
        <button
          type="button"
          className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[10.5px] transition-colors hover:bg-white/[0.06] hover:text-[var(--text-main)]"
          title={syncTitle}
          onClick={() => {
            if (!loggedIn || effectiveSyncStatus === "conflict") setAccountModalOpen(true);
            else void syncNow();
          }}
        >
          {!loggedIn ? (
            <CloudOff size={13} className="text-[var(--text-faint)]" />
          ) : effectiveSyncStatus === "syncing" ? (
            <RefreshCw size={13} className={`spin ${syncMeta.textClass}`} />
          ) : effectiveSyncStatus === "conflict" ? (
            <AlertTriangle size={13} className={syncMeta.textClass} />
          ) : effectiveSyncStatus === "offline" ? (
            <CloudOff size={13} className={syncMeta.textClass} />
          ) : (
            <Cloud size={13} className={syncMeta.textClass} />
          )}
          <span className={loggedIn ? syncMeta.textClass : ""}>{syncText}</span>
          {loggedIn && effectiveSyncStatus === "syncing" && <Loader2 size={11} className="spin" />}
        </button>

        {/* Mods & self-modify status */}
        <button
          type="button"
          className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors hover:bg-white/[0.06] hover:text-[var(--text-main)]"
          title={
            circuit.frozen
              ? `自修改已熔断（连续 ${circuit.consecutiveFailures} 次失败），点击前往 设置 → Mods 重置`
              : `运行时 Mods：${loadedModIds.join("、") || "无"}${circuit.consecutiveFailures > 0 ? ` · 自修改连续失败 ${circuit.consecutiveFailures}/${circuit.threshold}` : ""}`
          }
          onClick={() => openSettingsPage("mods")}
        >
          {circuit.frozen ? <ShieldAlert size={12.5} className="text-[#fca5a5]" /> : <Puzzle size={12.5} className={loadedModIds.length > 0 ? "text-[#86efac]" : "text-[var(--text-faint)]"} />}
          <span className={circuit.frozen ? "text-[10.5px] text-[#fca5a5]" : "text-[10.5px]"}>
            {circuit.frozen ? "自修改已熔断" : activeModLabel}
          </span>
        </button>

        {/* Update status */}
        <button
          type="button"
          className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors hover:bg-white/[0.06] hover:text-[var(--text-main)]"
          title={updateTitle}
          onClick={() => {
            setUpdateModalOpen(true);
            void checkUpdate({ silent: true });
          }}
        >
          {updateBusy ? (
            <Loader2 size={12.5} className="spin" />
          ) : updateInfo?.hasUpdate ? (
            <span className="h-[6px] w-[6px] rounded-full bg-[#22c55e] shadow-[0_0_6px_rgba(34,197,94,0.9)]" />
          ) : updateError ? (
            <ShieldAlert size={12.5} className="text-[#fca5a5]" />
          ) : null}
          <span className="font-mono text-[10.5px] text-[var(--text-faint)]">v{appVersion}</span>
          <span
            className={`text-[10.5px] ${
              updateInstalling
                ? "text-[#93c5fd]"
                : updateInfo?.hasUpdate
                  ? "text-[#86efac]"
                  : updateError
                    ? "text-[#fca5a5]"
                    : "text-[var(--text-faint)]"
            }`}
          >
            {updateText}
          </span>
        </button>

        {previewMode ? (
          <span className="hidden items-center gap-1.5 text-[#fcd34d] lg:flex" title="当前在普通浏览器中预览界面，未连接 Rust 桌面后端">
            <WifiOff size={13} />
            预览模式
          </span>
        ) : !ready ? (
          <span className="flex items-center gap-1.5">
            <Loader2 size={13} className="spin" />
            连接后端…
          </span>
        ) : (
          <span className="hidden items-center gap-1.5 text-[#86efac] lg:flex" title="已连接 Rust 桌面后端（SQLite / Vault / 工具沙箱）">
            <Wifi size={13} />
            后端已连接
          </span>
        )}
      </div>
    </footer>
  );
}
