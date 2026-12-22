import { FileDiff, FolderTree, ListTodo, PanelRightClose, PanelRightOpen, Settings2, SquareTerminal } from "lucide-react";
import { useApp } from "../stores/useApp";
import type { WorkbenchTab } from "../services/types";
import { DiffViewer } from "./DiffViewer";
import { TerminalPanel } from "./TerminalPanel";
import { FilesPanel } from "./FilesPanel";
import { TodosPanel } from "./TodosPanel";
import { SettingsPanel } from "./SettingsPanel";

const TABS: { id: WorkbenchTab; label: string; short: string; title: string; icon: typeof FileDiff }[] = [
  { id: "files", label: "文件树", short: "文件", title: "文件树与只读预览", icon: FolderTree },
  { id: "diff", label: "Diff", short: "Diff", title: "Diff 审查", icon: FileDiff },
  { id: "terminal", label: "终端", short: "终端", title: "内置终端", icon: SquareTerminal },
  { id: "todos", label: "待办", short: "待办", title: "我的待办", icon: ListTodo },
  { id: "settings", label: "设置", short: "设置", title: "设置", icon: Settings2 },
];

export function WorkbenchPanel() {
  const activeTabRaw = useApp((s) => s.activeTab);
  const setActiveTab = useApp((s) => s.setActiveTab);
  const collapsed = useApp((s) => s.workbenchCollapsed);
  const toggleWorkbench = useApp((s) => s.toggleWorkbench);
  const pendingFileApprovals = useApp((s) => s.approvals.filter((a) => a.status === "pending" && a.kind !== "run_command").length);
  const checkpointsCount = useApp((s) => s.checkpoints.length);
  const runningCommands = useApp((s) => s.terminals.reduce((n, t) => n + t.runs.filter((r) => r.status === "running").length, 0));
  const pendingTerminal = useApp((s) => s.terminalApprovals.filter((a) => a.status === "pending").length);
  const openTodos = useApp((s) => s.todos.filter((t) => !t.completed).length);

  const activeTab: WorkbenchTab = activeTabRaw === "preview" ? "files" : activeTabRaw;
  const badgeFor = (id: WorkbenchTab) => {
    if (id === "diff") return pendingFileApprovals || checkpointsCount;
    if (id === "terminal") return runningCommands + pendingTerminal;
    if (id === "todos") return openTodos;
    return 0;
  };

  if (collapsed) {
    return (
      <aside className="panel wb-collapsed items-center gap-1.5 py-2">
        <button type="button" className="wb-rail-btn" title="展开右侧工作台" onClick={toggleWorkbench}>
          <PanelRightOpen size={16} />
        </button>
        <div className="my-1 h-px w-6 bg-[var(--border)]" />
        {TABS.map((t) => {
          const Icon = t.icon;
          const badge = badgeFor(t.id);
          return (
            <button key={t.id} type="button" className={`wb-rail-btn relative ${activeTab === t.id ? "active" : ""}`} title={t.title} onClick={() => setActiveTab(t.id)}>
              <Icon size={16} />
              {badge > 0 && <span className="absolute right-[3px] top-[3px] h-[6px] w-[6px] rounded-full bg-[var(--accent)]" />}
            </button>
          );
        })}
      </aside>
    );
  }

  return (
    <aside className="panel w-[382px] flex-shrink-0">
      <div className="flex flex-shrink-0 items-center gap-1 border-b border-[var(--border)] px-1.5 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-0.5">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            const badge = badgeFor(t.id);
            return (
              <button
                key={t.id}
                type="button"
                title={t.title}
                onClick={() => setActiveTab(t.id)}
                className={`relative flex h-[30px] items-center gap-1 rounded-[9px] px-2 text-[11.5px] font-medium transition-colors ${
                  active ? "bg-[var(--accent-soft)] text-white shadow-[inset_0_0_0_1px_rgba(59,130,246,0.3)]" : "text-[var(--text-sub)] hover:bg-white/[0.05] hover:text-[var(--text-main)]"
                }`}
              >
                <Icon size={13.5} />
                <span className="hidden sm:inline">{t.short}</span>
                {badge > 0 && (
                  <span className={`ml-0.5 inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-1 text-[9.5px] font-bold ${t.id === "terminal" ? "bg-[var(--warning)] text-[#1a1203]" : "bg-[var(--accent)] text-white"}`}>
                    {badge > 99 ? "99+" : badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <button type="button" className="icon-btn !h-7 !w-7 flex-shrink-0" title="收起右侧工作台" onClick={toggleWorkbench}>
          <PanelRightClose size={15.5} />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {activeTab === "files" && <FilesPanel />}
        {activeTab === "diff" && <DiffViewer />}
        {activeTab === "terminal" && <TerminalPanel />}
        {activeTab === "todos" && <TodosPanel />}
        {activeTab === "settings" && <SettingsPanel />}
      </div>
    </aside>
  );
}
