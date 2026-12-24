import { useState } from "react";
import {
  Ban,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  Clock3,
  FileCode2,
  FilePenLine,
  FileText,
  FolderPlus,
  FolderSearch,
  FolderTree,
  GitCommit,
  GitCompareArrows,
  GitPullRequestArrow,
  Globe,
  History,
  Image as ImageIcon,
  ListChecks,
  Loader2,
  Puzzle,
  RotateCcw,
  Search,
  ShieldAlert,
  SquareTerminal,
  Trash2,
  Wrench,
  XCircle,
} from "lucide-react";
import type { ToolCallStatus } from "../services/types";
import { TOOL_LABELS } from "../services/tools";
import { useApp } from "../stores/useApp";

const TOOL_ICONS: Record<string, typeof FileText> = {
  read_file: FileText,
  read: FileText,
  list_files: FolderTree,
  list_dir: FolderTree,
  search_code: Search,
  grep: Search,
  glob: FolderSearch,
  view_image: ImageIcon,
  fetch_url: Globe,
  web_fetch: Globe,
  write_file: FilePenLine,
  apply_patch: FilePenLine,
  edit_file: FilePenLine,
  multi_edit: FilePenLine,
  delete_file: Trash2,
  run_command: SquareTerminal,
  shell: SquareTerminal,
  git_status: GitPullRequestArrow,
  git_diff: GitCompareArrows,
  git_log: History,
  git_show: GitCommit,
  update_plan: ListChecks,
  todo_write: ListChecks,
  rollback: RotateCcw,
  write_mod: Puzzle,
  create_mod_dir: FolderPlus,
};

const STATUS_META: Record<ToolCallStatus, { label: string; icon: typeof Clock3; spin?: boolean }> = {
  pending: { label: "等待中", icon: CircleDashed },
  awaiting_approval: { label: "等待审批", icon: ShieldAlert },
  running: { label: "运行中", icon: Loader2, spin: true },
  ok: { label: "成功", icon: CheckCircle2 },
  error: { label: "失败", icon: XCircle },
  rejected: { label: "已拒绝", icon: Ban },
};

export function ToolCallCard(props: {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: ToolCallStatus;
  result?: string | null;
  error?: string | null;
  approvalId?: string | null;
  checkpointId?: string | null;
}) {
  // Collapsed by default: only the gray summary row is visible until clicked.
  const [open, setOpen] = useState(false);
  const showApprovalDiff = useApp((s) => s.showApprovalDiff);
  const Icon = TOOL_ICONS[props.name] || Wrench;
  const st = STATUS_META[props.status] || STATUS_META.pending;
  const StIcon = st.icon;
  const label = TOOL_LABELS[props.name]?.label || props.name;
  const isWriteMod = props.name === "write_mod";
  const isCreateModDir = props.name === "create_mod_dir";
  const planCount = (() => {
    let p: unknown = props.args.plan ?? props.args.todos ?? props.args.steps;
    for (let d = 0; d < 4; d++) {
      if (typeof p === "string") {
        try {
          p = JSON.parse(p);
        } catch {
          return 0;
        }
      } else if (p && typeof p === "object" && !Array.isArray(p)) {
        const o = p as Record<string, unknown>;
        p = o.plan ?? o.steps ?? o.todos ?? o.items;
      } else break;
    }
    return Array.isArray(p) ? p.length : 0;
  })();
  const target = isWriteMod
    ? `${String(props.args.id || "mod")}${props.args.description ? ` · ${String(props.args.description)}` : ""}（${String(props.args.code || "").length} 字节）`
    : isCreateModDir
      ? `%USERPROFILE%\\.chaos\\mods\\${String(props.args.id || props.args.modId || "mod")}`
      : (props.args.path as string) ||
      (props.args.file_path as string) ||
      (props.args.command as string) ||
      (props.args.pattern as string) ||
      (props.args.query as string) ||
      (props.args.url as string) ||
      (props.args.rev as string) ||
      (props.args.checkpoint_id as string) ||
      (Array.isArray(props.args.edits) ? `${props.args.edits.length} 处修改` : "") ||
      (planCount > 0 ? `${planCount} 个步骤` : "") ||
      "";
  const summary = target || (props.error ? String(props.error).slice(0, 80) : "点击展开参数与结果");

  const resultText = props.result ? (props.result.length > 6000 ? props.result.slice(0, 6000) + "\n…（已截断）" : props.result) : "";

  return (
    <div className="tool-card anim-up">
      <button type="button" onClick={() => setOpen((v) => !v)} className="tool-card-head" aria-expanded={open}>
        <ChevronRight size={13} className={`flex-shrink-0 text-[var(--text-faint)] transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
        <Icon size={13.5} className="flex-shrink-0 text-[#7d8796]" />
        <span className="tool-card-name flex-shrink-0">{label}</span>
        <span className="tool-card-summary min-w-0 flex-1 truncate font-mono" title={summary}>
          {summary}
        </span>
        {props.approvalId && (props.name === "write_file" || props.name === "apply_patch" || props.name === "edit_file" || props.name === "multi_edit" || props.name === "delete_file" || props.name === "write_mod") && (
          <span
            role="button"
            tabIndex={0}
            className="flex-shrink-0 cursor-pointer text-[11px] text-[var(--link)] hover:underline"
            onClick={(e) => {
              e.stopPropagation();
              showApprovalDiff(props.approvalId!);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.stopPropagation();
                showApprovalDiff(props.approvalId!);
              }
            }}
          >
            查看 Diff
          </span>
        )}
        <span className="tool-status" data-st={props.status}>
          <StIcon size={12} className={st.spin ? "spin" : ""} />
          {st.label}
        </span>
      </button>

      {open && (
        <div className="tool-card-body anim-fade">
          <div className="mb-1 text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[var(--text-sub)]">参数</div>
          <pre className="tool-mono tool-pre">{JSON.stringify(props.args, null, 2)}</pre>
          {(resultText || props.error) && (
            <>
              <div className="mb-1 mt-2 text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[var(--text-sub)]">{props.error ? "错误" : "结果"}</div>
              <pre className="tool-mono tool-pre" style={props.error ? { background: "rgba(239,68,68,0.08)", color: "#b08a8a" } : undefined}>
                {props.error || resultText}
              </pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export { FileCode2 };
