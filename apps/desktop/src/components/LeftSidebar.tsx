import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  CircleDashed,
  Clock3,
  FileText,
  FolderTree,
  LayoutDashboard,
  Library,
  ListTodo,
  MessageSquarePlus,
  PanelLeftClose,
  PanelLeftOpen,
  PencilLine,
  Puzzle,
  Settings2,
  Trash2,
  Workflow,
  XCircle,
} from "lucide-react";
import { useApp } from "../stores/useApp";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { formatTime } from "../services/format";
import type { Thread } from "../services/types";

function ThreadDot({ thread, running, waiting }: { thread: Thread; running: boolean; waiting: boolean }) {
  if (running || thread.status === "running") return <span className="dot dot-accent dot-pulse" />;
  if (waiting || thread.status === "waiting_approval") return <span className="dot dot-warning dot-pulse" />;
  if (thread.status === "completed") return <CheckCircle2 size={13} className="flex-shrink-0 text-[var(--success)]" />;
  if (thread.status === "failed") return <XCircle size={13} className="flex-shrink-0 text-[var(--danger)]" />;
  return <CircleDashed size={13} className="flex-shrink-0 text-[var(--text-faint)]" />;
}

const THREAD_FILTERS: { id: "all" | "active"; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "active", label: "活跃" },
];

export function LeftSidebar() {
  const collapsed = useApp((s) => s.sidebarCollapsed);
  const toggleSidebar = useApp((s) => s.toggleSidebar);
  const workspace = useApp((s) => s.workspace);
  const threads = useApp((s) => s.threads);
  const activeThreadId = useApp((s) => s.activeThreadId);
  const selectThread = useApp((s) => s.selectThread);
  const deleteThread = useApp((s) => s.deleteThread);
  const renameThread = useApp((s) => s.renameThread);
  const newThread = useApp((s) => s.newThread);
  const runningThreads = useApp((s) => s.runningThreads);
  const waitingApprovals = useApp((s) => s.waitingApprovals);
  const activeTab = useApp((s) => s.activeTab);
  const openWorkbenchTab = useApp((s) => s.openWorkbenchTab);
  const openResource = useApp((s) => s.openResource);
  const todos = useApp((s) => s.todos);
  const notes = useApp((s) => s.notes);
  const automations = useApp((s) => s.automations);
  const resourcesOpen = useApp((s) => s.resourceOpen);
  const resourceTab = useApp((s) => s.resourceTab);
  const [threadFilter, setThreadFilter] = useState<"all" | "active">("all");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const renameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!workspace) setThreadFilter("all");
  }, [workspace]);

  useEffect(() => {
    if (renamingId) {
      renameRef.current?.focus();
      renameRef.current?.select();
    }
  }, [renamingId]);

  const shownThreads = threads.filter((t) => (threadFilter === "active" ? runningThreads[t.id] || waitingApprovals[t.id] || t.status === "running" || t.status === "waiting_approval" : true));
  const pendingTodos = todos.filter((t) => !t.completed).length;

  const startRename = (t: Thread) => {
    setRenamingId(t.id);
    setRenameValue(t.title || "");
  };
  const commitRename = (id: string) => {
    const next = renameValue.trim();
    setRenamingId(null);
    if (next) void renameThread(id, next);
  };

  const navItems = [
    { id: "files", label: "文件树", icon: FolderTree, active: activeTab === "files", onClick: () => openWorkbenchTab("files") },
    { id: "todos", label: "我的待办", icon: ListTodo, active: activeTab === "todos", badge: pendingTodos || undefined, onClick: () => openWorkbenchTab("todos") },
    { id: "board", label: "任务看板", icon: LayoutDashboard, active: resourcesOpen && resourceTab === "board", onClick: () => openResource("board") },
    { id: "knowledge", label: "知识库", icon: Library, active: resourcesOpen && resourceTab === "knowledge", badge: notes.length || undefined, onClick: () => openResource("knowledge") },
    { id: "plugins", label: "插件 / 技能", icon: Puzzle, active: resourcesOpen && resourceTab === "plugins", onClick: () => openResource("plugins") },
    { id: "automations", label: "自动化任务", icon: Workflow, active: resourcesOpen && resourceTab === "automations", badge: automations.length || undefined, onClick: () => openResource("automations") },
    { id: "settings", label: "设置", icon: Settings2, active: activeTab === "settings", onClick: () => openWorkbenchTab("settings") },
  ];

  if (collapsed) {
    return (
      <aside className="panel w-[52px] flex-shrink-0 items-center gap-1.5 py-2">
        <button type="button" className="rail-btn" title="展开侧边栏" onClick={toggleSidebar}>
          <PanelLeftOpen size={17} />
        </button>
        <button type="button" className="rail-btn !bg-[var(--accent-soft)] !text-[var(--accent-bright)]" title="新建会话" onClick={() => void newThread()}>
          <MessageSquarePlus size={17} />
        </button>
        <div className="my-1 h-px w-6 bg-[var(--border)]" />
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <button key={item.id} type="button" className={`rail-btn relative ${item.active ? "active" : ""}`} title={item.label} onClick={item.onClick}>
              <Icon size={17} />
              {item.badge ? <span className="absolute right-[5px] top-[5px] h-[6px] w-[6px] rounded-full bg-[var(--accent)]" /> : null}
            </button>
          );
        })}
        <div className="mt-auto" title={workspace ? `当前工作区：${workspace.path}` : "未打开工作区"}>
          <span className={`flex h-8 w-8 items-center justify-center rounded-[10px] ${workspace ? "bg-[var(--accent-soft)] text-[var(--accent-bright)]" : "bg-white/[0.04] text-[var(--text-faint)]"}`}>
            <FolderTree size={16} />
          </span>
        </div>
      </aside>
    );
  }

  return (
    <aside className="panel w-[252px] flex-shrink-0">
      {/* Header */}
      <div className="panel-header !h-[42px]">
        <div className="flex items-center gap-2">
          <FolderTree size={15} className="text-[var(--accent-bright)]" />
          <span className="text-[12.5px] font-semibold text-[var(--text-main)]">工作台</span>
        </div>
        <button type="button" className="icon-btn !h-7 !w-7" title="收起侧边栏" onClick={toggleSidebar}>
          <PanelLeftClose size={16} />
        </button>
      </div>

      <WorkspaceSwitcher variant="sidebar" />

      <div className="px-2 pt-2">
        <button type="button" className="btn btn-primary btn-sm w-full !h-[34px]" onClick={() => void newThread()} title="新建会话 (Ctrl+N)">
          <MessageSquarePlus size={15} />
          新建会话
        </button>
      </div>

      {/* Threads */}
      <div className="mt-2 flex items-center justify-between px-3">
        <span className="section-label">会话</span>
        <div className="flex items-center gap-1">
          {THREAD_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setThreadFilter(f.id)}
              className={`rounded-md px-1.5 py-0.5 text-[10.5px] transition-colors ${threadFilter === f.id ? "bg-[var(--accent-soft)] text-[#bfdbfe]" : "text-[var(--text-faint)] hover:text-[var(--text-main)]"}`}
            >
              {f.label}
            </button>
          ))}
          <span className="ml-1 font-mono text-[10px] text-[var(--text-faint)]">{threads.length}</span>
        </div>
      </div>
      <div className="scroll min-h-[96px] flex-1 overflow-y-auto px-1.5 pb-2 pt-1">
        {shownThreads.length === 0 ? (
          <div className="px-2.5 py-3 text-center text-[11.5px] leading-relaxed text-[var(--text-faint)]">
            {threadFilter === "active" ? "当前没有运行中的会话" : "还没有会话，点击上方「新建会话」或在输入框描述任务。"}
          </div>
        ) : (
          shownThreads.map((t) => {
            const active = activeThreadId === t.id;
            const running = !!runningThreads[t.id];
            const waiting = !!waitingApprovals[t.id];
            const isRenaming = renamingId === t.id;
            return (
              <div
                key={t.id}
                role="button"
                tabIndex={0}
                onClick={() => !isRenaming && void selectThread(t.id)}
                onDoubleClick={() => startRename(t)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isRenaming) void selectThread(t.id);
                }}
                className={`group relative mb-0.5 flex cursor-pointer items-center gap-2 rounded-[10px] px-2 py-[7px] text-left transition-colors last:mb-0 ${
                  active ? "bg-white/[0.075] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]" : "hover:bg-white/[0.045]"
                }`}
              >
                <ThreadDot thread={t} running={running} waiting={waiting} />
                <div className="min-w-0 flex-1">
                  {isRenaming ? (
                    <input
                      ref={renameRef}
                      className="input !h-[24px] !px-1.5 !py-0 !text-[12px]"
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={() => commitRename(t.id)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") commitRename(t.id);
                        if (e.key === "Escape") setRenamingId(null);
                      }}
                    />
                  ) : (
                    <div className={`truncate text-[12.5px] ${active ? "font-medium text-white" : "text-[var(--text-main)]"}`}>{t.title || "新会话"}</div>
                  )}
                  <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-[var(--text-faint)]">
                    <span>{waiting ? "等待审批" : running ? "运行中" : formatTime(t.updatedAt)}</span>
                    {t.model && <span className="truncate font-mono">· {t.model}</span>}
                  </div>
                </div>
                <div className="flex flex-shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                  <button
                    type="button"
                    title="重命名会话"
                    className="icon-btn !h-6 !w-6"
                    onClick={(e) => {
                      e.stopPropagation();
                      startRename(t);
                    }}
                  >
                    <PencilLine size={12.5} />
                  </button>
                  <button
                    type="button"
                    title="删除会话"
                    className="icon-btn !h-6 !w-6 hover:!text-[#fca5a5]"
                    onClick={(e) => {
                      e.stopPropagation();
                      void deleteThread(t.id);
                    }}
                  >
                    <Trash2 size={12.5} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Feature entries */}
      <div className="border-t border-[var(--border)] px-1.5 py-2">
        <div className="flex items-center justify-between px-2 pb-1">
          <span className="section-label">功能入口</span>
          <FileText size={12} className="text-[var(--text-faint)]" />
        </div>
        <nav className="flex flex-col gap-0.5">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button key={item.id} type="button" className={`side-nav-item ${item.active ? "active" : ""}`} onClick={item.onClick} title={item.label}>
                <Icon size={15} className="flex-shrink-0" />
                <span className="truncate">{item.label}</span>
                {item.badge ? <span className="side-nav-badge">{item.badge}</span> : null}
              </button>
            );
          })}
        </nav>
      </div>

      {!workspace && (
        <div className="mx-2.5 mb-2.5 flex items-start gap-2 rounded-[10px] px-2.5 py-2 text-[11px] leading-snug" style={{ background: "var(--warning-soft)", border: "1px solid rgba(245,158,11,0.22)" }}>
          <Clock3 size={13} className="mt-[1px] flex-shrink-0 text-[#fcd34d]" />
          <span className="text-[#fde68a]/90">未选择工作区时无法读取文件或执行 Agent 工具。</span>
        </div>
      )}
    </aside>
  );
}
