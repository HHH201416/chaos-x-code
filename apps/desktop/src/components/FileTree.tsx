import { useEffect } from "react";
import {
  Braces,
  ChevronRight,
  File,
  FileCode2,
  FileCog,
  FileImage,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Loader2,
} from "lucide-react";
import { useApp } from "../stores/useApp";
import { extOf } from "../services/format";
import type { DirEntry } from "../services/types";

function FileIcon({ name }: { name: string }) {
  const ext = extOf(name);
  const cls = "flex-shrink-0";
  switch (ext) {
    case "ts":
    case "tsx":
    case "js":
    case "jsx":
      return <FileCode2 size={15} className={`${cls} text-[#7dd3fc]`} />;
    case "json":
      return <FileJson size={15} className={`${cls} text-[#fcd34d]`} />;
    case "md":
    case "txt":
      return <FileText size={15} className={`${cls} text-[#93c5fd]`} />;
    case "css":
    case "scss":
    case "less":
      return <Braces size={15} className={`${cls} text-[#f0abfc]`} />;
    case "svg":
    case "png":
    case "jpg":
    case "jpeg":
    case "gif":
    case "webp":
    case "ico":
      return <FileImage size={15} className={`${cls} text-[#86efac]`} />;
    case "toml":
    case "yml":
    case "yaml":
    case "ini":
    case "env":
      return <FileCog size={15} className={`${cls} text-[#fdba74]`} />;
    default:
      return <File size={15} className={`${cls} text-[var(--text-sub)]`} />;
  }
}

function TreeNodes({ dir, depth }: { dir: string; depth: number }) {
  const tree = useApp((s) => s.tree);
  const expanded = useApp((s) => s.expanded);
  const treeLoading = useApp((s) => s.treeLoading);
  const toggleDir = useApp((s) => s.toggleDir);
  const openFile = useApp((s) => s.openFile);
  const preview = useApp((s) => s.preview);

  const entries: DirEntry[] = tree[dir] || [];
  if (treeLoading[dir] && entries.length === 0) {
    return (
      <div className="space-y-1.5 px-3 py-2" style={{ paddingLeft: 12 + depth * 12 }}>
        {[0, 1, 2].map((i) => (
          <div key={i} className="shimmer h-[14px] rounded-md" style={{ width: `${60 - i * 12}%` }} />
        ))}
      </div>
    );
  }
  if (entries.length === 0) {
    return <div className="px-3 py-1.5 text-[11.5px] text-[var(--text-faint)]" style={{ paddingLeft: 14 + depth * 12 }}>空目录</div>;
  }

  return (
    <div>
      {entries.map((entry) => {
        const isOpen = !!expanded[entry.path];
        const active = !entry.isDir && preview?.path === entry.path;
        return (
          <div key={entry.path}>
            <button
              type="button"
              onClick={() => (entry.isDir ? void toggleDir(entry.path) : void openFile(entry.path))}
              title={entry.path}
              className={`group flex h-[27px] w-full items-center gap-1.5 rounded-[8px] pr-2 text-left transition-colors ${
                active ? "bg-[var(--accent-soft)] text-white" : "text-[var(--text-sub)] hover:bg-white/[0.05] hover:text-[var(--text-main)]"
              }`}
              style={{ paddingLeft: 6 + depth * 12 }}
            >
              {entry.isDir ? (
                <>
                  <ChevronRight
                    size={13}
                    className={`flex-shrink-0 text-[var(--text-faint)] transition-transform duration-150 ${isOpen ? "rotate-90" : ""}`}
                  />
                  {isOpen ? (
                    <FolderOpen size={15} className="flex-shrink-0 text-[#7dd3fc]" />
                  ) : (
                    <Folder size={15} className="flex-shrink-0 text-[#60a5fa]" />
                  )}
                </>
              ) : (
                <>
                  <span className="w-[13px] flex-shrink-0" />
                  <FileIcon name={entry.name} />
                </>
              )}
              <span className={`truncate text-[12.5px] ${active ? "font-medium" : ""}`}>{entry.name}</span>
              {entry.isDir && treeLoading[entry.path] && <Loader2 size={12} className="spin ml-auto text-[var(--text-faint)]" />}
            </button>
            {entry.isDir && isOpen && (
              <div className="relative">
                <span className="pointer-events-none absolute bottom-1 top-0 w-px bg-white/[0.06]" style={{ left: 12 + depth * 12 }} />
                <TreeNodes dir={entry.path} depth={depth + 1} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function FileTree() {
  const workspace = useApp((s) => s.workspace);
  const tree = useApp((s) => s.tree);
  const loadDir = useApp((s) => s.loadDir);
  const selectWorkspace = useApp((s) => s.selectWorkspace);

  useEffect(() => {
    if (workspace && !tree[""]) void loadDir("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace?.id]);

  if (!workspace) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-5 py-6 text-center">
        <div
          className="flex h-12 w-12 items-center justify-center rounded-[14px]"
          style={{ background: "var(--accent-soft)", border: "1px dashed rgba(59,130,246,0.4)" }}
        >
          <FolderPlus size={22} className="text-[var(--accent-bright)]" />
        </div>
        <div>
          <div className="text-[12.5px] font-medium text-[var(--text-main)]">尚未打开工作区</div>
          <div className="mt-1 text-[11.5px] leading-relaxed text-[var(--text-faint)]">选择一个本地文件夹后，这里会显示真实文件树</div>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void selectWorkspace()}>
          <FolderOpen size={14} />
          打开文件夹
        </button>
      </div>
    );
  }

  return (
    <div className="scroll flex-1 overflow-y-auto px-1.5 pb-3">
      <TreeNodes dir="" depth={0} />
    </div>
  );
}
