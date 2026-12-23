import { useMemo, useState } from "react";
import {
  Check,
  CheckCircle2,
  FileCode2,
  FilePenLine,
  PencilLine,
  Puzzle,
  ShieldAlert,
  SquareTerminal,
  Trash2,
  X,
} from "lucide-react";
import type { Approval } from "../services/types";
import { useApp } from "../stores/useApp";
import { formatTime } from "../services/format";

const KIND_META: Record<Approval["kind"], { label: string; icon: typeof FilePenLine }> = {
  write_file: { label: "写入文件", icon: FilePenLine },
  apply_patch: { label: "修改文件", icon: FileCode2 },
  multi_edit: { label: "批量修改", icon: FileCode2 },
  delete_file: { label: "删除文件", icon: Trash2 },
  write_mod: { label: "安装 Mod", icon: Puzzle },
  run_command: { label: "运行命令", icon: SquareTerminal },
};

type DiffLine = { kind: "add" | "del" | "ctx"; text: string };

/** Compact inline preview (context + changed block) so approvals show the Diff before deciding. */
function buildDiffPreview(before: string, after: string, maxLines = 80): DiffLine[] {
  const a = before ? before.split(/\r?\n/) : [];
  const b = after ? after.split(/\r?\n/) : [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffLine[] = [];
  const ctxStart = Math.max(0, start - 2);
  for (let i = ctxStart; i < start; i++) out.push({ kind: "ctx", text: a[i] });
  for (let i = start; i < endA; i++) out.push({ kind: "del", text: a[i] });
  for (let i = start; i < endB; i++) out.push({ kind: "add", text: b[i] });
  for (let i = endA; i < Math.min(a.length, endA + 2); i++) out.push({ kind: "ctx", text: a[i] });
  if (out.length > maxLines) {
    const trimmed = out.slice(0, maxLines);
    trimmed.push({ kind: "ctx", text: `…（其余 ${out.length - maxLines} 行请在 Diff 面板查看）` });
    return trimmed;
  }
  return out;
}

export function ApprovalCard({ approval, compact = false }: { approval: Approval; compact?: boolean }) {
  const decideApproval = useApp((s) => s.decideApproval);
  const showApprovalDiff = useApp((s) => s.showApprovalDiff);
  const [busy, setBusy] = useState<"approved" | "rejected" | "modified" | null>(null);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState(() => {
    if (approval.kind === "run_command") return approval.command || "";
    return approval.afterContent || "";
  });

  const diffLines = useMemo(() => {
    if (approval.kind === "run_command") return [];
    return buildDiffPreview(approval.beforeContent || "", approval.afterContent || "", 70);
  }, [approval.kind, approval.beforeContent, approval.afterContent]);

  const kind = KIND_META[approval.kind] || KIND_META.write_file;
  const KindIcon = kind.icon;
  const pending = approval.status === "pending";
  const editable = approval.kind === "run_command" || approval.kind === "write_file";

  const act = async (decision: Approval["status"], modifiedArgs?: Record<string, unknown>) => {
    setBusy(decision === "approved" ? "approved" : decision === "rejected" ? "rejected" : "modified");
    try {
      await decideApproval(approval.id, decision, modifiedArgs);
      setEditing(false);
      if (decision === "approved" || decision === "modified") {
        showApprovalDiff(approval.id);
      }
    } finally {
      setBusy(null);
    }
  };

  const approveEdited = () => {
    if (!editing) return;
    if (approval.kind === "run_command") {
      const cmd = editValue.trim();
      if (!cmd) return;
      void act("modified", { command: cmd });
    } else {
      void act("modified", { path: approval.path || "", content: editValue });
    }
  };

  return (
    <div className={`approval-card anim-up ${compact ? "my-1.5" : ""}`} data-status={approval.status}>
      <div className="flex items-start gap-2.5 px-3 pb-2 pt-2.5">
        <span
          className="mt-0.5 flex h-[26px] w-[26px] flex-shrink-0 items-center justify-center rounded-[8px]"
          style={{ background: pending ? "rgba(245,158,11,0.14)" : approval.status === "rejected" ? "rgba(255,255,255,0.05)" : "rgba(34,197,94,0.12)" }}
        >
          {pending ? (
            <ShieldAlert size={15} className="text-[#fcd34d]" />
          ) : approval.status === "rejected" ? (
            <X size={15} className="text-[var(--text-sub)]" />
          ) : (
            <CheckCircle2 size={15} className="text-[#86efac]" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="approval-title">{approval.title}</span>
            <span className="chip !h-[19px] !px-1.5 !text-[10px]">
              <KindIcon size={11} />
              {kind.label}
            </span>
            {pending ? (
              <span className="chip !h-[19px] !border-[rgba(245,158,11,0.35)] !bg-[rgba(245,158,11,0.12)] !px-1.5 !text-[10px] !text-[#fcd34d]">待审批</span>
            ) : approval.status === "rejected" ? (
              <span className="chip !h-[19px] !px-1.5 !text-[10px]">已拒绝</span>
            ) : approval.status === "used" ? (
              <span className="chip chip-success !h-[19px] !px-1.5 !text-[10px]">已执行</span>
            ) : (
              <span className="chip chip-success !h-[19px] !px-1.5 !text-[10px]">{approval.status === "modified" ? "修改后已批准" : "已批准"}</span>
            )}
            <span className="ml-auto flex-shrink-0 text-[11px] text-[var(--text-sys)]">{formatTime(approval.createdAt)}</span>
          </div>
          {approval.detail && approval.detail !== approval.path && approval.detail !== approval.command && (
            <div className="approval-detail mt-1 leading-relaxed">{approval.detail}</div>
          )}
        </div>
      </div>

      <div className="px-3 pb-3">
        {approval.kind === "run_command" ? (
          editing ? (
            <textarea
              className="textarea mono !text-[12px]"
              rows={3}
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              spellCheck={false}
              placeholder="修改要执行的命令…"
            />
          ) : (
            <div className="rounded-[9px] border border-[var(--border)] bg-black/35 px-2.5 py-2">
              <div className="mb-1 flex items-center gap-2 text-[11px] text-[var(--text-sys)]">
                <SquareTerminal size={12} />
                待执行命令（全文）
              </div>
              <code className="tool-mono !text-[12.5px] !text-[#e2e8f0] selectable whitespace-pre-wrap break-all">{approval.command}</code>
            </div>
          )
        ) : (
          <div className="overflow-hidden rounded-[9px] border border-[var(--border)] bg-black/25">
            <div className="flex items-center gap-2 px-2.5 py-1.5">
              <FileCode2 size={14} className="flex-shrink-0 text-[var(--accent-bright)]" />
              <span className="mono min-w-0 flex-1 truncate text-[11.5px] text-[var(--text-main)]">{approval.path}</span>
              <span className="mono flex-shrink-0 text-[11px] font-semibold text-[#86efac]">+{approval.additions}</span>
              <span className="mono flex-shrink-0 text-[11px] font-semibold text-[#fca5a5]">-{approval.deletions}</span>
            </div>
            {editing ? (
              <textarea
                className="textarea mono scroll !rounded-none !border-x-0 !border-b-0 !border-t !border-[var(--border)] !bg-black/40 !text-[11.5px]"
                rows={12}
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                spellCheck={false}
              />
            ) : (
              <pre className="approval-inline-diff !m-0 !rounded-none !border-0 !border-t" aria-label="变更预览">
                {diffLines.map((l, i) => (
                  <div key={i} className={l.kind === "add" ? "diff-add" : l.kind === "del" ? "diff-del" : "text-[#7c8594]"}>
                    {l.kind === "add" ? "+ " : l.kind === "del" ? "- " : "  "}
                    {l.text}
                  </div>
                ))}
              </pre>
            )}
          </div>
        )}

        {pending ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-success btn-sm" disabled={busy !== null} onClick={() => (editing ? approveEdited() : void act("approved"))}>
              {busy === "approved" || busy === "modified" ? (
                <span className="spin h-3 w-3 rounded-full border-2 border-white/40 border-t-white" />
              ) : (
                <Check size={14} />
              )}
              {editing ? "按修改内容批准" : approval.kind === "run_command" ? "批准并执行" : "批准并应用"}
            </button>
            {editable && !editing && (
              <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => setEditing(true)}>
                <PencilLine size={13.5} />
                修改后批准
              </button>
            )}
            {editing && (
              <button type="button" className="btn btn-sm" onClick={() => setEditing(false)}>
                取消修改
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-sm hover:!text-[#fca5a5]" disabled={busy !== null} onClick={() => void act("rejected")}>
              <X size={14} />
              拒绝
            </button>
            {approval.kind !== "run_command" && !editing && (
              <button type="button" className="btn btn-ghost btn-sm ml-auto !text-[#93c5fd]" onClick={() => showApprovalDiff(approval.id)}>
                在 Diff 面板查看完整内容
              </button>
            )}
            {!editable && pending && (
              <span className="text-[10.5px] text-[var(--text-faint)]">如需修改补丁内容，请拒绝后让 Agent 调整</span>
            )}
          </div>
        ) : (
          approval.kind !== "run_command" &&
          !compact && (
            <div className="mt-2 flex items-center justify-end">
              <button type="button" className="btn btn-ghost btn-xs !text-[#93c5fd]" onClick={() => showApprovalDiff(approval.id)}>
                <FileCode2 size={12} />
                查看 Diff
              </button>
            </div>
          )
        )}
      </div>
    </div>
  );
}
