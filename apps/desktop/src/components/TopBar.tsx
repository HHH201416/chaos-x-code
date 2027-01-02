import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Cloud,
  CloudOff,
  Download,
  ListTree,
  MessageCircleQuestion,
  Play,
  RefreshCw,
  Settings2,
  Square,
  Target,
  UserRound,
  Wrench,
} from "lucide-react";
import { useApp } from "../stores/useApp";
import type { ChatMode } from "../services/types";
import { CLOUD_SERVER_URL } from "../services/api";
import { cloudStatusMeta } from "../services/format";
import { ProviderSelector } from "./ProviderSelector";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { LogoMark } from "./Logo";

const MODES: { id: ChatMode; label: string; icon: typeof Wrench; hint: string }[] = [
  { id: "ask", label: "问答", icon: MessageCircleQuestion, hint: "问答：只读问答，不修改文件" },
  { id: "build", label: "构建", icon: Wrench, hint: "构建：可调用工具，写入与命令需审批" },
  { id: "plan", label: "规划", icon: ListTree, hint: "规划：先输出实施计划，不直接改文件" },
  { id: "goal", label: "目标", icon: Target, hint: "目标：自主多步执行，关键操作仍需审批" },
];

export function TopBar() {
  const appVersion = useApp((s) => s.appVersion);
  const settings = useApp((s) => s.settings);
  const setChatMode = useApp((s) => s.setChatMode);
  const threads = useApp((s) => s.threads);
  const activeThreadId = useApp((s) => s.activeThreadId);
  const runningThreads = useApp((s) => s.runningThreads);
  const waitingApprovals = useApp((s) => s.waitingApprovals);
  const draft = useApp((s) => s.draft);
  const sendMessage = useApp((s) => s.sendMessage);
  const setDraft = useApp((s) => s.setDraft);
  const stopRun = useApp((s) => s.stopRun);
  const openWorkbenchTab = useApp((s) => s.openWorkbenchTab);
  const openSettingsPage = useApp((s) => s.openSettingsPage);
  const toggleWorkbench = useApp((s) => s.toggleWorkbench);
  const workbenchCollapsed = useApp((s) => s.workbenchCollapsed);
  const updateInfo = useApp((s) => s.updateInfo);
  const updateChecking = useApp((s) => s.updateChecking);
  const updateInstalling = useApp((s) => s.updateInstalling);
  const updateStage = useApp((s) => s.updateStage);
  const updatePercent = useApp((s) => s.updatePercent);
  const checkUpdate = useApp((s) => s.checkUpdate);
  const setUpdateModalOpen = useApp((s) => s.setUpdateModalOpen);
  const account = useApp((s) => s.account);
  const syncState = useApp((s) => s.syncState);
  const syncBusy = useApp((s) => s.syncBusy);
  const syncNow = useApp((s) => s.syncNow);
  const setAccountModalOpen = useApp((s) => s.setAccountModalOpen);

  const [modeOpen, setModeOpen] = useState(false);
  const modeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!modeOpen) return;
    const onDown = (e: MouseEvent) => {
      if (modeRef.current && !modeRef.current.contains(e.target as Node)) setModeOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [modeOpen]);

  const thread = threads.find((t) => t.id === activeThreadId);
  const running = !!(activeThreadId && runningThreads[activeThreadId]);
  const waiting = !!(activeThreadId && waitingApprovals[activeThreadId]);
  const mode = MODES.find((m) => m.id === settings.chatMode) || MODES[1];
  const ModeIcon = mode.icon;
  const loggedIn = !!account?.loggedIn;
  const effectiveSyncStatus = syncBusy ? "syncing" : !loggedIn ? "logged_out" : (syncState?.status ?? "synced");
  const syncMeta = cloudStatusMeta(effectiveSyncStatus);
  const conflictCount = syncState?.conflicts?.length || 0;
  const pendingOutbox = syncState?.pendingOutbox || 0;
  const cloudBase = syncState?.baseUrl || account?.baseUrl || CLOUD_SERVER_URL;
  const syncLabel = syncMeta.label;
  const syncTitle = !loggedIn
    ? "尚未登录，点击登录 / 注册并开启云同步"
    : syncBusy
      ? `正在同步到 ${cloudBase}…`
      : syncMeta.tone === "danger"
        ? `存在 ${conflictCount} 个同步冲突待处理（点击打开账号与同步面板）`
        : syncMeta.tone === "warning"
          ? `当前离线，无法连接 ${cloudBase}${pendingOutbox > 0 ? `；本地有 ${pendingOutbox} 项待同步，恢复联网后自动补同步` : "，恢复联网后自动重试"}（点击重试）`
          : `已登录 ${account?.email || ""} · 服务器 ${cloudBase}${pendingOutbox > 0 ? ` · 待同步 ${pendingOutbox} 项` : ""}（点击立即同步）`;
  const updateBusy = updateChecking || updateInstalling;
  const updateStageText: Record<string, string> = {
    checking: "检查中…",
    downloading: `下载中 ${Math.round(updatePercent)}%`,
    verifying: "校验中…",
    downloaded: "待安装",
    installing: "安装中…",
    relaunching: "待重启…",
  };
  const updateTitle = updateInstalling
    ? `正在应用内更新：${updateStageText[updateStage] || "更新中…"}（点击查看进度）`
    : updateChecking
      ? "正在检查更新…"
      : updateInfo?.hasUpdate
        ? `发现新版本 v${updateInfo.latestVersion}，点击查看更新详情`
        : updateInfo
          ? "当前已是最新版本，点击重新检查"
          : "检查更新（应用内下载、静默安装、自动重启）";
  const fullAccessActive = !!settings.fullAccess && (settings.chatMode === "build" || settings.chatMode === "goal");

  return (
    <header className="app-topbar">
      {/* Left: brand + current workspace */}
      <div className="flex min-w-0 flex-shrink-0 items-center gap-2.5">
        <div className="flex h-[30px] w-[30px] flex-shrink-0 items-center justify-center">
          <LogoMark size={28} />
        </div>
        <div className="hidden items-baseline gap-1.5 md:flex">
          <span className="whitespace-nowrap text-[14px] font-semibold tracking-[-0.01em] text-white">
            Chaos <span className="text-[var(--accent-bright)]">X</span> Code
          </span>
          <span className="chip !h-[17px] !px-1.5 !text-[9.5px] !text-[var(--text-sub)]">v{appVersion}</span>
        </div>
        <span className="mx-0.5 hidden h-4 w-px bg-[var(--border)] lg:block" />
        <WorkspaceSwitcher variant="topbar" />
      </div>

      {/* Center: conversation title + mode + provider/model */}
      <div className="flex min-w-0 flex-1 items-center justify-center gap-2">
        {thread && (
          <span className="hidden max-w-[150px] truncate text-[12.5px] font-medium text-[var(--text-sub)] lg:inline" title={thread.title}>
            {thread.title}
          </span>
        )}

        <div className="relative flex-shrink-0" ref={modeRef}>
          <button
            type="button"
            onClick={() => setModeOpen((v) => !v)}
            title={`${mode.hint}（点击切换模式）`}
            className="flex h-[32px] items-center gap-1.5 rounded-[10px] border border-[var(--border)] bg-white/[0.035] px-2.5 text-[12.5px] font-medium text-[var(--text-main)] transition-colors hover:border-[var(--border-strong)] hover:bg-white/[0.06] active:scale-[0.96]"
          >
            <ModeIcon size={14} className="text-[var(--accent-bright)]" />
            <span>{mode.label}</span>
            {fullAccessActive && (
              <span className="hidden items-center gap-1 rounded-full bg-[rgba(239,68,68,0.16)] px-1.5 py-[1px] text-[10px] font-semibold text-[#fca5a5] sm:inline-flex" title="完全权限已开启：写入与命令无需审批，且工作区沙箱已解除（.chaos 与内核文件仍受保护）">
                完全权限 · 无沙箱
              </span>
            )}
            <span className={`h-[6px] w-[6px] rounded-full ${waiting ? "bg-[var(--warning)] dot-pulse" : running ? "bg-[var(--accent)] dot-pulse" : "bg-[var(--success)]"}`} />
          </button>
          {modeOpen && (
            <div
              className="anim-drop absolute left-1/2 top-[38px] z-50 w-[250px] -translate-x-1/2 rounded-[12px] p-1.5"
              style={{ background: "rgba(17,24,39,0.985)", border: "1px solid var(--border-strong)", boxShadow: "var(--shadow-pop)", backdropFilter: "blur(18px)" }}
            >
              <div className="px-2 pb-1 pt-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-faint)]">对话模式</div>
              {MODES.map((m) => {
                const Icon = m.icon;
                const active = settings.chatMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setModeOpen(false);
                      void setChatMode(m.id);
                    }}
                    className={`flex w-full items-start gap-2 rounded-[9px] px-2 py-2 text-left transition-colors hover:bg-white/[0.06] ${active ? "bg-[var(--accent-soft)]" : ""}`}
                  >
                    <Icon size={15} className={`mt-0.5 flex-shrink-0 ${active ? "text-[var(--accent-bright)]" : "text-[var(--text-sub)]"}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[12.5px] font-medium text-[var(--text-main)]">{m.label}</span>
                      <span className="mt-0.5 block text-[11px] leading-snug text-[var(--text-faint)]">{m.hint}</span>
                    </span>
                    {active && <Check size={14} className="mt-0.5 flex-shrink-0 text-[var(--accent-bright)]" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <ProviderSelector />
      </div>

      {/* Right: run/stop, update, settings, account, sync */}
      <div className="flex flex-shrink-0 items-center gap-1.5">
        {running ? (
          <button type="button" className="btn btn-danger btn-sm h-[32px] px-3" onClick={() => void stopRun()} title="停止当前任务（会取消生成与待审批操作）">
            <Square size={12} fill="currentColor" />
            停止
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary btn-sm h-[32px] px-3"
            disabled={!draft.trim()}
            title={draft.trim() ? "发送输入框中的指令并运行 Agent" : "先在下方输入框写下任务，再点击运行"}
            onClick={() => {
              const text = draft;
              setDraft("");
              void sendMessage(text);
            }}
          >
            <Play size={12.5} fill="currentColor" />
            运行
          </button>
        )}

        <button
          type="button"
          className={`icon-btn relative ${updateInfo?.hasUpdate ? "!text-[#86efac]" : updateInstalling ? "!text-[#93c5fd]" : ""}`}
          title={updateTitle}
          aria-label="检查更新"
          onClick={() => {
            setUpdateModalOpen(true);
            void checkUpdate({ silent: true });
          }}
        >
          {updateBusy ? <RefreshCw size={16} className="spin" /> : <Download size={16} />}
          {updateInfo?.hasUpdate && !updateBusy && (
            <span className="absolute right-[5px] top-[5px] h-[6px] w-[6px] rounded-full bg-[#22c55e] shadow-[0_0_6px_rgba(34,197,94,0.9)]" />
          )}
        </button>

        <button
          type="button"
          className={`icon-btn ${!workbenchCollapsed ? "is-active" : ""}`}
          title={workbenchCollapsed ? "展开右侧工作台" : "收起右侧工作台"}
          onClick={toggleWorkbench}
        >
          <ListTree size={16} />
        </button>
        <button type="button" className="icon-btn" title="设置" onClick={() => openSettingsPage("general")}>
          <Settings2 size={17} />
        </button>

        <button
          type="button"
          onClick={() => {
            if (!loggedIn) {
              setAccountModalOpen(true);
              return;
            }
            if (syncMeta.tone === "danger") {
              setAccountModalOpen(true);
              return;
            }
            void syncNow();
          }}
          title={syncTitle}
          className="flex h-[32px] items-center gap-1.5 rounded-[10px] border border-[var(--border)] bg-white/[0.03] px-2 text-[11.5px] text-[var(--text-sub)] transition-colors hover:border-[var(--border-strong)] hover:bg-white/[0.06] hover:text-[var(--text-main)] active:scale-[0.96]"
        >
          {!loggedIn ? (
            <CloudOff size={14} className="text-[var(--text-faint)]" />
          ) : effectiveSyncStatus === "syncing" ? (
            <RefreshCw size={14} className={`spin ${syncMeta.textClass}`} />
          ) : effectiveSyncStatus === "conflict" ? (
            <AlertTriangle size={14} className={syncMeta.textClass} />
          ) : effectiveSyncStatus === "offline" ? (
            <CloudOff size={14} className={syncMeta.textClass} />
          ) : (
            <Cloud size={14} className={syncMeta.textClass} />
          )}
          <span className={`hidden lg:inline ${loggedIn ? syncMeta.textClass : ""}`}>{syncLabel}</span>
          {loggedIn && conflictCount > 0 && effectiveSyncStatus === "conflict" && (
            <span className="hidden text-[10px] font-medium text-[#fca5a5] xl:inline">{conflictCount}</span>
          )}
          {loggedIn && effectiveSyncStatus === "offline" && pendingOutbox > 0 && (
            <span className="hidden text-[10px] text-[#fcd34d] xl:inline">待传 {pendingOutbox}</span>
          )}
          <span className={`h-[6px] w-[6px] rounded-full ${syncMeta.dotClass}`} />
        </button>

        <button
          type="button"
          onClick={() => setAccountModalOpen(true)}
          title={loggedIn ? `账号：${account?.displayName || account?.email}` : "登录 / 注册"}
          className="flex h-[32px] max-w-[132px] items-center gap-1.5 rounded-[10px] border px-2 text-[12px] font-medium transition-colors hover:border-[var(--border-strong)] hover:bg-white/[0.06] active:scale-[0.96]"
          style={{
            borderColor: loggedIn ? "rgba(34,197,94,0.28)" : "var(--border)",
            background: loggedIn ? "rgba(34,197,94,0.08)" : "rgba(255,255,255,0.03)",
          }}
        >
          <span className={`flex h-[20px] w-[20px] flex-shrink-0 items-center justify-center rounded-full ${loggedIn ? "bg-[rgba(34,197,94,0.22)] text-[#86efac]" : "bg-white/[0.07] text-[var(--text-sub)]"}`}>
            <UserRound size={12.5} />
          </span>
          <span className="truncate">{loggedIn ? account?.displayName || account?.email : "登录"}</span>
        </button>
      </div>
    </header>
  );
}
