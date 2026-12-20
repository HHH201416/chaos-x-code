import { FileCode2, FileDiff, Settings2, SquareTerminal } from "lucide-react";
import { useApp } from "../stores/useApp";
import type { WorkbenchTab } from "../services/types";
import { DiffViewer } from "./DiffViewer";
import { TerminalPanel } from "./TerminalPanel";
import { MonacoPreview } from "./MonacoPreview";
import { SettingsPanel } from "./SettingsPanel";

const TABS: { id: WorkbenchTab; label: string; title: string; icon: typeof FileDiff }[] = [
  { id: "diff", label: "Diff", title: "Diff 审查", icon: FileDiff },
  { id: "terminal", label: "终端", title: "内置终端", icon: SquareTerminal },
  { id: "preview", label: "预览", title: "文件预览", icon: FileCode2 },
  { id: "settings", label: "设置", title: "设置", icon: Settings2 },
];

export function WorkbenchPanel() {
  const activeTab = useApp((s) => s.activeTab);
  const setActiveTab = useApp((s) => s.setActiveTab);
  const pendingFileApprovals = useApp((s) => s.approvals.filter((a) => a.status === "pending" && a.kind !== "run_command").length);
  const checkpointsCount = useApp((s) => s.checkpoints.length);
  const runningCommands = useApp((s) => s.terminals.reduce((n, t) => n + t.runs.filter((r) => r.status === "running").length, 0));
  const pendingTerminal = useApp((s) => s.terminalApprovals.filter((a) => a.status === "pending").length);

  return (
    <aside className="panel w-[360px] flex-shrink-0">
      <div className="tab-bar">
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          const badge =
            t.id === "diff" ? pendingFileApprovals || (checkpointsCount > 0 ? checkpointsCount : 0) : t.id === "terminal" ? runningCommands + pendingTerminal : 0;
          return (
            <button key={t.id} type="button" title={t.title} onClick={() => setActiveTab(t.id)} className={`tab-btn flex-1 justify-center ${active ? "active" : ""}`}>
              <Icon size={14.5} />
              <span>{t.label}</span>
              {badge > 0 && <span className={`tab-badge ${t.id === "terminal" ? "!bg-[var(--warning)] !text-[#1a1203]" : ""}`}>{badge}</span>}
            </button>
          );
        })}
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {activeTab === "diff" && <DiffViewer />}
        {activeTab === "terminal" && <TerminalPanel />}
        {activeTab === "preview" && <MonacoPreview />}
        {activeTab === "settings" && <SettingsPanel />}
      </div>
    </aside>
  );
}
