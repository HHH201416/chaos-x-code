import { useState } from "react";
import {
  Ban,
  CheckCircle2,
  ChevronDown,
  Clock3,
  FileCode2,
  FilePenLine,
  FileSearch,
  FileText,
  FolderTree,
  GitCompareArrows,
  GitPullRequestArrow,
  Loader2,
  RotateCcw,
  Search,
  ShieldAlert,
  SquareTerminal,
  Wrench,
  XCircle,
} from "lucide-react";
import type { ToolCallStatus } from "../services/types";
import { TOOL_LABELS } from "../services/tools";
import { useApp } from "../stores/useApp";

const TOOL_ICONS: Record<string, { icon: typeof FileText; tone: string; bg: string }> = {
  read_file: { icon: FileText, tone: "#7dd3fc", bg: "rgba(56,189,248,0.12)" },
  list_files: { icon: FolderTree, tone: "#93c5fd", bg: "rgba(59,130,246,0.12)" },
  search_code: { icon: Search, tone: "#c4b5fd", bg: "rgba(139,92,246,0.14)" },
  write_file: { icon: FilePenLine, tone: "#86efac", bg: "rgba(34,197,94,0.12)" },
  apply_patch: { icon: FilePenLine, tone: "#86efac", bg: "rgba(34,197,94,0.12)" },
  run_command: { icon: SquareTerminal, tone: "#fcd34d", bg: "rgba(245,158,11,0.12)" },
  git_status: { icon: GitPullRequestArrow, tone: "#f0abfc", bg: "rgba(217,70,239,0.12)" },
  git_diff: { icon: GitCompareArrows, tone: "#f0abfc", bg: "rgba(217,70,239,0.12)" },
  rollback: { icon: RotateCcw, tone: "#fdba74", bg: "rgba(249,115,22,0.12)" },
  read: { icon: FileSearch, tone: "#7dd3fc", bg: "rgba(56,189,248,0.12)" },
};

const STATUS_META: Record<ToolCallStatus, { label: string; cls: string; icon: typeof Clock3; spin?: boolean }> = {
  pending: { label: "等待中", cls: "text-[var(--text-sub)]", icon: Clock3 },
  awaiting_approval: { label: "待审批", cls: "text-[#fcd34d]", icon: ShieldAlert },
  running: { label: "执行中", cls: "text-[#93c5fd]", icon: Loader2, spin: true },
  ok: { label: "完成", cls: "text-[#86efac]", icon: CheckCircle2 },
  error: { label: "失败", cls: "text-[#fca5a5]", icon: XCircle },
  rejected: { label: "已拒绝", cls: "text-[var(--text-faint)]", icon: Ban },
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
  const [open, setOpen] = useState(props.status === "error");
  const showApprovalDiff = useApp((s) => s.showApprovalDiff);
  const meta = TOOL_ICONS[props.name] || { icon: Wrench, tone: "var(--text-sub)", bg: "rgba(255,255,255,0.06)" };
  const Icon = meta.icon;
  const st = STATUS_META[props.status] || STATUS_META.pending;
  const StIcon = st.icon;
  const label = TOOL_LABELS[props.name]?.label || props.name;
  const target =
    (props.args.path as string) ||
    (props.args.command as string) ||
    (props.args.query as string) ||
    (props.args.checkpoint_id as string) ||
    "";

  const resultText = props.result ? (props.result.length > 6000 ? props.result.slice(0, 6000) + "\n…（已截断）" : props.result) : "";

  return (
    <div
      className="anim-up my-1.5 overflow-hidden rounded-[11px] border"
      style={{ borderColor: "var(--border)", background: "rgba(255,255,255,0.022)" }}
    >
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-2.5 px-2.5 py-2 text-left transition-colors hover:bg-white/[0.035]">
        <span className="flex h-[26px] w-[26px] flex-shrink-0 items-center justify-center rounded-[8px]" style={{ background: meta.bg }}>
          <Icon size={14} style={{ color: meta.tone }} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="text-[12.5px] font-medium text-[var(--text-main)]">{label}</span>
            <span className="text-[10.5px] font-mono text-[var(--text-faint)]">{props.name}</span>
          </span>
          {target && <span className="mt-0.5 block truncate font-mono text-[11px] text-[var(--text-sub)]">{target}</span>}
        </span>
        {props.approvalId && (props.name === "write_file" || props.name === "apply_patch") && (
          <span
            role="button"
            tabIndex={0}
            className="chip !h-[22px] !cursor-pointer !px-2 !text-[10.5px] !text-[#93c5fd] transition-colors hover:!bg-[var(--accent-soft)]"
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
        <span className={`flex flex-shrink-0 items-center gap-1 text-[11px] font-medium ${st.cls}`}>
          <StIcon size={13} className={st.spin ? "spin" : ""} />
          {st.label}
        </span>
        <ChevronDown size={14} className={`flex-shrink-0 text-[var(--text-faint)] transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="anim-fade border-t border-[var(--border)] px-2.5 py-2">
          <div className="mb-1 text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">参数</div>
          <pre className="scroll mono selectable m-0 max-h-[150px] overflow-auto whitespace-pre-wrap break-all rounded-[8px] bg-black/30 p-2 text-[11px] leading-relaxed text-[#cbd5e1]">
            {JSON.stringify(props.args, null, 2)}
          </pre>
          {(resultText || props.error) && (
            <>
              <div className="mb-1 mt-2 flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">
                {props.error ? <span className="text-[#fca5a5]">错误</span> : <span>结果</span>}
              </div>
              <pre
                className="scroll mono selectable m-0 max-h-[210px] overflow-auto whitespace-pre-wrap break-words rounded-[8px] p-2 text-[11px] leading-relaxed"
                style={{
                  background: props.error ? "rgba(239,68,68,0.08)" : "rgba(0,0,0,0.3)",
                  color: props.error ? "#fca5a5" : "#cbd5e1",
                }}
              >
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
