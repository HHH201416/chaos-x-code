import { useEffect, useState } from "react";
import {
  CheckCircle2,
  CircleDashed,
  Clock3,
  FolderGit2,
  FolderOpen,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  Trash2,
  TriangleAlert,
  XCircle,
} from "lucide-react";
import { useApp } from "../stores/useApp";
import { FileTree } from "./FileTree";
import { formatTime } from "../services/format";
import type { Thread } from "../services/types";

function ThreadDot({ thread, running, waiting }: { thread: Thread; running: boolean; waiting: boolean }) {
  if (running) return <span className="dot dot-accent dot-pulse" />;
  if (waiting) return <span className="dot dot-warning dot-pulse" />;
  if (thread.status === "completed") return <CheckCircle2 size={13} className="text-[var(--success)] flex-shrink-0" />;
  if (thread.status === "failed") return <XCircle size={13} className="text-[var(--danger)] flex-shrink-0" />;
  if (thread.status === "waiting_approval") return <Clock3 size={13} className="text-[var(--warning)] flex-shrink-0" />;
  if (thread.status === "running") return <span className="dot dot-accent dot-pulse" />;
  return <CircleDashed size={13} className="text-[var(--text-faint)] flex-shrink-0" />;
}

export function LeftSidebar() {
  const workspace = useApp((s) => s.workspace);
  const projects = useApp((s) => s.projects);
  const openWorkspacePath = useApp((s) => s.openWorkspacePath);
  const selectWorkspace = useApp((s) => s.selectWorkspace);
  const threads = useApp((s) => s.threads);
  const activeThreadId = useApp((s) => s.activeThreadId);
  const selectThread = useApp((s) => s.selectThread);
  const deleteThread = useApp((s) => s.deleteThread);
  const newThread = useApp((s) => s.newThread);
  const runningThreads = useApp((s) => s.runningThreads);
  const waitingApprovals = useApp((s) => s.waitingApprovals);
  const refreshTree = useApp((s) => s.refreshTree);
  const treeLoading = useApp((s) => s.treeLoading);
  const [threadFilter, setThreadFilter] = useState<"all" | "active">("all");

  useEffect(() => {
    if (!workspace) setThreadFilter("all");
  }, [workspace]);

  const busy = Object.values(treeLoading).some(Boolean);
  const shownThreads = threads.filter((t) => (threadFilter === "active" ? runningThreads[t.id] || waitingApprovals[t.id] || t.status === "running" : true));

  return (
    <aside className="panel w-[260px] flex-shrink-0">
      {/* Workspaces */}
      <div className="panel-header">
        <div className="flex items-center gap-2">
          <FolderGit2 size={15} className="text-[var(--accent-bright)]" />
          <span className="text-[12.5px] font-semibold text-[var(--text-main)]">工作区</span>
        </div>
        <button type="button" className="icon-btn !h-7 !w-7" title="选择新的工作区文件夹" onClick={() => void selectWorkspace()}>
          <Plus size={16} />
        </button>
      </div>
      <div className="scroll max-h-[148px] flex-shrink-0 overflow-y-auto p-1.5">
        {projects.length === 0 ? (
          <div className="px-2.5 py-2 text-[12px] leading-relaxed text-[var(--text-faint)]">还没有工作区，点击右上角 + 选择文件夹。</div>
        ) : (
          projects.map((p) => {
            const active = workspace?.id === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => void openWorkspacePath(p.path)}
                title={p.path}
                className={`relative mb-1 flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors last:mb-0 ${
                  active ? "bg-[var(--accent-soft)]" : "hover:bg-white/[0.045]"
                }`}
              >
                {active && <span className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-[var(--accent)]" />}
                <span
                  className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-[8px]"
                  style={{ background: active ? "rgba(59,130,246,0.22)" : "rgba(255,255,255,0.05)" }}
                >
                  <FolderOpen size={15} className={active ? "text-[#93c5fd]" : "text-[var(--text-sub)]"} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-[12.5px] font-medium ${active ? "text-white" : "text-[var(--text-main)]"}`}>{p.name}</span>
                  <span className="block truncate text-[10.5px] text-[var(--text-faint)]">{p.path}</span>
                </span>
              </button>
            );
          })
        )}
      </div>

      {/* Threads */}
      <div className="panel-header !border-t">
        <div className="flex items-center gap-2">
          <span className="text-[12.5px] font-semibold text-[var(--text-main)]">线程</span>
          <span className="chip !h-[18px] !px-1.5 !text-[10px]">{threads.length}</span>
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            className={`chip !h-[22px] !cursor-pointer !px-2 !text-[10.5px] transition-colors ${threadFilter === "active" ? "!bg-[var(--accent-soft)] !text-[#93c5fd] !border-[rgba(59,130,246,0.32)]" : "hover:!text-[var(--text-main)]"}`}
            onClick={() => setThreadFilter((v) => (v === "all" ? "active" : "all"))}
            title="仅显示运行中 / 等待审批的线程"
          >
            {threadFilter === "all" ? "全部" : "活跃"}
          </button>
          <button type="button" className="icon-btn !h-7 !w-7" title="新建线程" onClick={() => void newThread()}>
            <MessageSquarePlus size={15.5} />
          </button>
        </div>
      </div>
      <div className="scroll max-h-[190px] min-h-[64px] flex-shrink-0 overflow-y-auto p-1.5">
        {shownThreads.length === 0 ? (
          <div className="px-2.5 py-3 text-center text-[12px] leading-relaxed text-[var(--text-faint)]">
            {threadFilter === "active" ? "当前没有运行中的线程" : "还没有会话。在下方输入任务即可自动创建线程。"}
          </div>
        ) : (
          shownThreads.map((t) => {
            const active = activeThreadId === t.id;
            const running = !!runningThreads[t.id];
            const waiting = !!waitingApprovals[t.id];
            return (
              <div
                key={t.id}
                role="button"
                tabIndex={0}
                onClick={() => void selectThread(t.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void selectThread(t.id);
                }}
                className={`group relative mb-0.5 flex cursor-pointer items-center gap-2 rounded-[10px] px-2.5 py-[7px] text-left transition-colors last:mb-0 ${
                  active ? "bg-white/[0.075] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]" : "hover:bg-white/[0.045]"
                }`}
              >
                <ThreadDot thread={t} running={running} waiting={waiting} />
                <div className="min-w-0 flex-1">
                  <div className={`truncate text-[12.5px] ${active ? "font-medium text-white" : "text-[var(--text-main)]"}`}>{t.title || "新线程"}</div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-[var(--text-faint)]">
                    <span>{waiting ? "等待审批" : running ? "运行中" : formatTime(t.updatedAt)}</span>
                    {t.model && <span className="truncate font-mono">· {t.model}</span>}
                  </div>
                </div>
                <button
                  type="button"
                  title="删除线程"
                  className="icon-btn !h-6 !w-6 opacity-0 transition-opacity hover:!text-[#fca5a5] group-hover:opacity-100"
                  onClick={(e) => {
                    e.stopPropagation();
                    void deleteThread(t.id);
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* Files */}
      <div className="panel-header !border-t">
        <div className="flex items-center gap-2">
          <span className="text-[12.5px] font-semibold text-[var(--text-main)]">文件</span>
          {workspace && <span className="truncate text-[10.5px] text-[var(--text-faint)] max-w-[120px]">{workspace.name}</span>}
        </div>
        <button type="button" className="icon-btn !h-7 !w-7" title="刷新文件树" disabled={!workspace} onClick={() => void refreshTree()}>
          <RefreshCw size={14} className={busy ? "spin" : ""} />
        </button>
      </div>
      <FileTree />

      {!workspace && (
        <div className="mx-2.5 mb-2.5 flex items-start gap-2 rounded-[10px] px-2.5 py-2 text-[11px] leading-snug" style={{ background: "var(--warning-soft)", border: "1px solid rgba(245,158,11,0.22)" }}>
          <TriangleAlert size={13} className="mt-[1px] flex-shrink-0 text-[#fcd34d]" />
          <span className="text-[#fde68a]/90">未选择工作区时无法读取文件或执行 Agent 工具。</span>
        </div>
      )}
    </aside>
  );
}
