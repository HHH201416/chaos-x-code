import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, FolderOpen, FolderPlus } from "lucide-react";
import { useApp } from "../stores/useApp";

/** Workspace switcher shared by the top bar and the left sidebar. */
export function WorkspaceSwitcher({ variant }: { variant: "topbar" | "sidebar" }) {
  const workspace = useApp((s) => s.workspace);
  const projects = useApp((s) => s.projects);
  const openWorkspacePath = useApp((s) => s.openWorkspacePath);
  const selectWorkspace = useApp((s) => s.selectWorkspace);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const pick = (path: string) => {
    setOpen(false);
    void openWorkspacePath(path);
  };

  return (
    <div className={variant === "topbar" ? "relative min-w-0" : "relative px-2 pt-2"} ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={workspace ? `当前工作区：${workspace.path}` : "选择工作区文件夹"}
        className={
          variant === "topbar"
            ? "btn h-[32px] max-w-[230px] !rounded-[10px] !bg-white/[0.035]"
            : "flex w-full items-center gap-2 rounded-[10px] border border-[var(--border)] bg-white/[0.03] px-2.5 py-2 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-white/[0.05]"
        }
      >
        <FolderOpen size={15} className="flex-shrink-0 text-[var(--accent-bright)]" />
        <span className="min-w-0 flex-1">
          <span className={`block truncate ${variant === "topbar" ? "text-[12.5px]" : "text-[12.5px] font-medium text-[var(--text-main)]"}`}>
            {workspace ? workspace.name : variant === "topbar" ? "选择工作区" : "未打开工作区"}
          </span>
          {variant === "sidebar" && workspace && <span className="mono mt-0.5 block truncate text-[10px] text-[var(--text-faint)]">{workspace.path}</span>}
        </span>
        <ChevronDown size={14} className={`flex-shrink-0 text-[var(--text-faint)] transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div
          className={`anim-drop z-50 rounded-[12px] p-1.5 ${
            variant === "topbar" ? "absolute left-0 top-[38px] w-[300px]" : "mt-1.5 w-full"
          }`}
          style={{ background: "rgba(17,24,39,0.985)", border: "1px solid var(--border-strong)", boxShadow: "var(--shadow-pop)", backdropFilter: "blur(18px)" }}
        >
          <div className="px-2 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-faint)]">最近工作区</div>
          {projects.length === 0 && <div className="px-2 py-2 text-[12px] text-[var(--text-faint)]">还没有打开过工作区</div>}
          {projects.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => pick(p.path)}
              className="flex w-full items-center gap-2 rounded-[9px] px-2 py-2 text-left transition-colors hover:bg-white/[0.06]"
            >
              <FolderOpen size={15} className="flex-shrink-0 text-[var(--accent-bright)]" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-medium text-[var(--text-main)]">{p.name}</span>
                <span className="mono block truncate text-[10.5px] text-[var(--text-faint)]">{p.path}</span>
              </span>
              {workspace?.id === p.id && <Check size={14} className="flex-shrink-0 text-[var(--success)]" />}
            </button>
          ))}
          <div className="my-1 h-px bg-[var(--border)]" />
          <button
            type="button"
            className="btn btn-ghost btn-sm w-full !justify-start"
            onClick={() => {
              setOpen(false);
              void selectWorkspace();
            }}
          >
            <FolderPlus size={14} />
            选择其他文件夹…
          </button>
        </div>
      )}
    </div>
  );
}
