import { FileCode2, FolderTree, RefreshCw } from "lucide-react";
import { useApp } from "../stores/useApp";
import { FileTree } from "./FileTree";
import { MonacoPreview } from "./MonacoPreview";

/** Files tab: workspace file tree on top, Monaco read-only preview below when a file is selected. */
export function FilesPanel() {
  const workspace = useApp((s) => s.workspace);
  const preview = useApp((s) => s.preview);
  const refreshTree = useApp((s) => s.refreshTree);
  const treeLoading = useApp((s) => s.treeLoading);
  const busy = Object.values(treeLoading).some(Boolean);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-shrink-0 items-center gap-2 border-b border-[var(--border)] px-3 py-2">
        <FolderTree size={14} className="flex-shrink-0 text-[var(--accent-bright)]" />
        <span className="text-[12px] font-semibold text-[var(--text-main)]">文件树</span>
        {workspace && <span className="truncate text-[10.5px] text-[var(--text-faint)]">{workspace.name}</span>}
        <span className="sys-note ml-auto hidden truncate sm:inline">忽略 node_modules / .git / target / dist / build</span>
        <button type="button" className="icon-btn !h-7 !w-7 flex-shrink-0" title="刷新文件树" disabled={!workspace} onClick={() => void refreshTree()}>
          <RefreshCw size={13.5} className={busy ? "spin" : ""} />
        </button>
      </div>

      <div className={`flex min-h-0 flex-col ${preview ? "flex-[0.85] border-b border-[var(--border)]" : "flex-1"}`}>
        <FileTree />
      </div>

      {preview ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <MonacoPreview />
        </div>
      ) : (
        <div className="flex flex-shrink-0 items-center gap-2 border-t border-[var(--border)] px-3 py-2 text-[11px] text-[var(--text-faint)]">
          <FileCode2 size={13} />
          点击文件树中的文件，在此使用 Monaco 只读预览
        </div>
      )}
    </div>
  );
}
