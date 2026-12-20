import { Activity, Cpu, GitBranch, Loader2, Wifi, WifiOff, Zap } from "lucide-react";
import { useApp } from "../stores/useApp";
import { formatNumber } from "../services/format";

export function StatusBar() {
  const git = useApp((s) => s.git);
  const providers = useApp((s) => s.providers);
  const selectedProviderId = useApp((s) => s.selectedProviderId);
  const selectedModel = useApp((s) => s.selectedModel);
  const tokens = useApp((s) => s.tokens);
  const activeThreadId = useApp((s) => s.activeThreadId);
  const runningThreads = useApp((s) => s.runningThreads);
  const waitingApprovals = useApp((s) => s.waitingApprovals);
  const tasks = useApp((s) => s.tasks);
  const appVersion = useApp((s) => s.appVersion);
  const previewMode = useApp((s) => s.previewMode);
  const ready = useApp((s) => s.ready);

  const provider = providers.find((p) => p.id === selectedProviderId);
  const running = !!(activeThreadId && runningThreads[activeThreadId]);
  const waiting = !!(activeThreadId && waitingApprovals[activeThreadId]);
  const activeTasks = tasks.filter((t) => t.status === "running" || t.status === "waiting_approval").length;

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

  return (
    <footer
      className="relative z-10 flex h-[32px] flex-shrink-0 items-center gap-3 px-3 text-[11.5px] text-[var(--text-sub)]"
      style={{ borderTop: "1px solid var(--border)", background: "rgba(9,13,21,0.78)", backdropFilter: "blur(12px)" }}
    >
      <div className="flex items-center gap-1.5 min-w-0" title={git?.isRepo ? "当前 Git 分支" : "当前工作区不是 Git 仓库"}>
        <GitBranch size={13} className={git?.isRepo ? "text-[var(--accent-bright)]" : "text-[var(--text-faint)]"} />
        <span className="truncate max-w-[120px] text-[var(--text-main)]">{git?.isRepo ? git.branch : "未初始化 Git"}</span>
        {git?.isRepo && git.files.length > 0 && (
          <span className="chip !h-[17px] !px-1.5 !text-[10px] !text-[#fcd34d]" style={{ background: "var(--warning-soft)", borderColor: "rgba(245,158,11,0.28)" }}>
            {git.files.length} 处改动
          </span>
        )}
      </div>

      <span className="h-3.5 w-px bg-[var(--border)]" />

      <div className="flex items-center gap-1.5 min-w-0" title="当前 Provider / 模型">
        <Cpu size={13} className="text-[var(--accent-bright)]" />
        <span className="truncate max-w-[90px]">{provider?.name || "—"}</span>
        <span className="text-[var(--text-faint)]">/</span>
        <span className="truncate max-w-[130px] font-mono text-[11px] text-[var(--text-main)]">{selectedModel || "—"}</span>
      </div>

      <span className="h-3.5 w-px bg-[var(--border)]" />

      <div className="flex items-center gap-1.5" title="累计 Token 用量（输入 / 输出）">
        <Zap size={13} className="text-[#fcd34d]" />
        <span className="font-mono text-[11px]">
          {formatNumber(tokens.prompt)} <span className="text-[var(--text-faint)]">in</span> / {formatNumber(tokens.completion)}{" "}
          <span className="text-[var(--text-faint)]">out</span>
        </span>
      </div>

      <span className="h-3.5 w-px bg-[var(--border)]" />

      <div className="flex items-center gap-2" title="Agent 任务状态">
        <span className={`dot ${taskDot}`} />
        <span className="flex items-center gap-1">
          <Activity size={12.5} className="text-[var(--text-faint)]" />
          {taskLabel}
        </span>
        {activeTasks > 0 && <span className="chip !h-[17px] !px-1.5 !text-[10px] !text-[#93c5fd]">{activeTasks} 个任务</span>}
      </div>

      <div className="ml-auto flex items-center gap-3">
        {previewMode ? (
          <span className="flex items-center gap-1.5 text-[#fcd34d]" title="当前在普通浏览器中预览界面，未连接 Rust 桌面后端">
            <WifiOff size={13} />
            浏览器预览模式
          </span>
        ) : !ready ? (
          <span className="flex items-center gap-1.5">
            <Loader2 size={13} className="spin" />
            连接后端…
          </span>
        ) : (
          <span className="flex items-center gap-1.5 text-[#86efac]" title="已连接 Rust 桌面后端（SQLite / Vault / PTY 代理）">
            <Wifi size={13} />
            后端已连接
          </span>
        )}
        <span className="font-mono text-[10.5px] text-[var(--text-faint)]">Chaos X Code v{appVersion}</span>
      </div>
    </footer>
  );
}
