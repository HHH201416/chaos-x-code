import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Download,
  Eye,
  FolderOpen,
  KeyRound,
  Play,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Square,
  Zap,
} from "lucide-react";
import { useApp } from "../stores/useApp";
import { ProviderSelector } from "./ProviderSelector";

const MODES = [
  { value: "approval" as const, label: "Agent", icon: ShieldCheck, hint: "Agent 模式：只读工具自动执行，写入文件与运行命令需人工审批" },
  { value: "read-only" as const, label: "只读", icon: Eye, hint: "只读模式：仅允许读取、搜索与查看 Git，不产生任何写入" },
  { value: "auto" as const, label: "自动", icon: Zap, hint: "自动模式：工具调用自动批准并执行，全程记录审计日志，可回滚" },
];

export function TopBar() {
  const workspace = useApp((s) => s.workspace);
  const projects = useApp((s) => s.projects);
  const appVersion = useApp((s) => s.appVersion);
  const settings = useApp((s) => s.settings);
  const updateSettings = useApp((s) => s.updateSettings);
  const selectWorkspace = useApp((s) => s.selectWorkspace);
  const openWorkspacePath = useApp((s) => s.openWorkspacePath);
  const activeThreadId = useApp((s) => s.activeThreadId);
  const runningThreads = useApp((s) => s.runningThreads);
  const waitingApprovals = useApp((s) => s.waitingApprovals);
  const draft = useApp((s) => s.draft);
  const sendMessage = useApp((s) => s.sendMessage);
  const setDraft = useApp((s) => s.setDraft);
  const stopRun = useApp((s) => s.stopRun);
  const setActiveTab = useApp((s) => s.setActiveTab);
  const activeTab = useApp((s) => s.activeTab);
  const setSettingsModal = useApp((s) => s.setSettingsModal);
  const providers = useApp((s) => s.providers);
  const updateInfo = useApp((s) => s.updateInfo);
  const updateChecking = useApp((s) => s.updateChecking);
  const checkUpdate = useApp((s) => s.checkUpdate);
  const setUpdateModalOpen = useApp((s) => s.setUpdateModalOpen);

  const [wsOpen, setWsOpen] = useState(false);
  const wsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!wsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (wsRef.current && !wsRef.current.contains(e.target as Node)) setWsOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [wsOpen]);

  const running = !!(activeThreadId && runningThreads[activeThreadId]);
  const waiting = !!(activeThreadId && waitingApprovals[activeThreadId]);
  const anyReady = providers.some((p) => p.status === "ready");

  return (
    <header className="relative z-20 flex h-[52px] flex-shrink-0 items-center gap-3 px-3.5">
      {/* Left: brand */}
      <div className="flex items-center gap-2.5 w-[236px] flex-shrink-0">
        <div className="flex h-[30px] w-[30px] items-center justify-center">
          <LogoMini />
        </div>
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="text-[14.5px] font-semibold tracking-[-0.01em] text-white whitespace-nowrap">
            Chaos <span className="text-[var(--accent-bright)]">X</span> Code
          </span>
          <span className="chip !h-[18px] !px-1.5 !text-[10px] !text-[var(--text-sub)]">v{appVersion}</span>
        </div>
      </div>

      {/* Center: workspace + mode + provider */}
      <div className="flex flex-1 items-center justify-center gap-2 min-w-0">
        <div className="relative" ref={wsRef}>
          <button
            type="button"
            onClick={() => setWsOpen((v) => !v)}
            className="btn h-[32px] max-w-[220px] !rounded-[10px] !bg-white/[0.035]"
            title={workspace ? `当前工作区：${workspace.path}` : "选择工作区文件夹"}
          >
            <FolderOpen size={15} className="text-[var(--accent-bright)] flex-shrink-0" />
            <span className="truncate max-w-[130px] text-[12.5px]">{workspace ? workspace.name : "选择工作区"}</span>
            <ChevronDown size={14} className={`text-[var(--text-faint)] transition-transform duration-150 ${wsOpen ? "rotate-180" : ""}`} />
          </button>
          {wsOpen && (
            <div
              className="anim-drop absolute left-0 top-[38px] z-50 w-[290px] rounded-[12px] p-1.5"
              style={{ background: "rgba(19,26,41,0.98)", border: "1px solid var(--border-strong)", boxShadow: "var(--shadow-pop)" }}
            >
              <div className="px-2 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-faint)]">最近工作区</div>
              {projects.length === 0 && <div className="px-2 py-2 text-[12px] text-[var(--text-faint)]">还没有打开过工作区</div>}
              {projects.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setWsOpen(false);
                    void openWorkspacePath(p.path);
                  }}
                  className="flex w-full items-center gap-2 rounded-[9px] px-2 py-2 text-left transition-colors hover:bg-white/[0.06]"
                >
                  <FolderOpen size={15} className="flex-shrink-0 text-[var(--accent-bright)]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-medium">{p.name}</span>
                    <span className="block truncate text-[11px] text-[var(--text-faint)]">{p.path}</span>
                  </span>
                  {workspace?.id === p.id && <Check size={14} className="text-[var(--success)]" />}
                </button>
              ))}
              <div className="my-1 h-px bg-[var(--border)]" />
              <button
                type="button"
                onClick={() => {
                  setWsOpen(false);
                  void selectWorkspace();
                }}
                className="btn btn-ghost btn-sm w-full !justify-start"
              >
                <FolderOpen size={14} />
                选择其他文件夹…
              </button>
            </div>
          )}
        </div>

        <div className="seg flex-shrink-0" role="tablist" aria-label="操作模式">
          {MODES.map((m) => {
            const Icon = m.icon;
            const active = settings.approvalMode === m.value;
            return (
              <button
                key={m.value}
                type="button"
                title={m.hint}
                onClick={() => void updateSettings({ approvalMode: m.value })}
                className={`seg-item ${active ? "active" : ""}`}
              >
                <Icon size={13.5} />
                {m.label}
              </button>
            );
          })}
        </div>

        <ProviderSelector />
      </div>

      {/* Right: run / settings / keys */}
      <div className="flex items-center gap-1.5 flex-shrink-0">
        {running ? (
          <button type="button" className="btn btn-danger btn-sm h-[32px] px-3" onClick={() => void stopRun()} title="停止当前任务（会取消正在进行的生成与待审批操作）">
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
          className={`icon-btn relative ${updateInfo?.hasUpdate ? "!text-[#86efac]" : ""}`}
          title={updateInfo?.hasUpdate ? `发现新版本 v${updateInfo.latestVersion}，点击查看发布说明` : "检查更新（GitHub Releases）"}
          aria-label="检查更新"
          onClick={() => {
            setUpdateModalOpen(true);
            void checkUpdate({ silent: true });
          }}
        >
          {updateChecking ? <RefreshCw size={16} className="spin" /> : <Download size={16} />}
          {updateInfo?.hasUpdate && !updateChecking && (
            <span className="absolute right-[5px] top-[5px] h-[6px] w-[6px] rounded-full bg-[#22c55e] shadow-[0_0_6px_rgba(34,197,94,0.9)]" />
          )}
        </button>
        <button
          type="button"
          className={`icon-btn ${activeTab === "settings" ? "is-active" : ""}`}
          title="设置"
          onClick={() => setActiveTab("settings")}
        >
          <Settings2 size={17} />
        </button>
        <button
          type="button"
          onClick={() => setSettingsModal(true)}
          title={anyReady ? "Provider 与 API 状态：已就绪（内置或已配置）" : "Provider 与 API 状态：待配置，点击配置"}
          className="ml-0.5 flex h-[32px] items-center gap-2 rounded-[10px] border px-2.5 transition-colors hover:border-[var(--border-strong)] hover:bg-white/[0.05]"
          style={{
            borderColor: anyReady ? "rgba(34,197,94,0.28)" : "rgba(245,158,11,0.32)",
            background: anyReady ? "rgba(34,197,94,0.08)" : "rgba(245,158,11,0.08)",
          }}
        >
          <KeyRound size={14} className={anyReady ? "text-[#86efac]" : "text-[#fcd34d]"} />
          <span className={`h-[6px] w-[6px] rounded-full ${anyReady ? "bg-[var(--success)]" : "bg-[var(--warning)]"}`} />
          <span className="text-[12px] font-medium text-[var(--text-main)] whitespace-nowrap">{anyReady ? "API 已就绪" : "API 待配置"}</span>
          {waiting && <span className="h-[6px] w-[6px] rounded-full bg-[var(--warning)] dot-pulse" />}
        </button>
      </div>
    </header>
  );
}

import { LogoMark } from "./Logo";
function LogoMini() {
  return <LogoMark size={28} />;
}
