import { useMemo } from "react";
import { DiffEditor } from "@monaco-editor/react";
import {
  ArrowLeft,
  Check,
  FileCode2,
  FileDiff,
  GitCompareArrows,
  History,
  Loader2,
  RotateCcw,
  ShieldAlert,
  X,
} from "lucide-react";
import { useApp } from "../stores/useApp";
import { formatTime, languageFromPath, parseUnifiedLines } from "../services/format";
import { CHAOS_MONACO_THEME } from "../services/monaco";

export function DiffViewer() {
  const activeDiff = useApp((s) => s.activeDiff);
  const approvals = useApp((s) => s.approvals);
  const checkpoints = useApp((s) => s.checkpoints);
  const gitDiffText = useApp((s) => s.gitDiffText);
  const gitDiffLoading = useApp((s) => s.gitDiffLoading);
  const showApprovalDiff = useApp((s) => s.showApprovalDiff);
  const showCheckpoint = useApp((s) => s.showCheckpoint);
  const showGitDiff = useApp((s) => s.showGitDiff);
  const clearDiffView = useApp((s) => s.clearDiffView);
  const decideApproval = useApp((s) => s.decideApproval);
  const rollbackCheckpoint = useApp((s) => s.rollbackCheckpoint);

  const pendingApprovals = useMemo(() => approvals.filter((a) => a.status === "pending" && a.kind !== "run_command"), [approvals]);

  // ----- Detail view: file diff / checkpoint -----
  if (activeDiff) {
    const approval = activeDiff.approvalId ? approvals.find((a) => a.id === activeDiff.approvalId) : undefined;
    const checkpoint = activeDiff.checkpointId ? checkpoints.find((c) => c.id === activeDiff.checkpointId) : undefined;
    const isPending = approval?.status === "pending";
    const canRollback = !!checkpoint && !checkpoint.restored && !isPending;

    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex-shrink-0 border-b border-[var(--border)] px-3 py-2.5">
          <div className="flex items-center gap-2">
            <button type="button" className="icon-btn !h-7 !w-7" title="返回 Diff 列表" onClick={clearDiffView}>
              <ArrowLeft size={15} />
            </button>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="truncate text-[12.5px] font-semibold text-[var(--text-main)]">{activeDiff.title}</span>
                {isPending ? (
                  <span className="chip chip-warning !h-[19px] !px-1.5 !text-[10px]">
                    <ShieldAlert size={11} />
                    待审批
                  </span>
                ) : checkpoint?.restored ? (
                  <span className="chip !h-[19px] !px-1.5 !text-[10px]">已回滚</span>
                ) : (
                  <span className="chip chip-success !h-[19px] !px-1.5 !text-[10px]">已应用</span>
                )}
              </span>
              <span className="mt-0.5 flex items-center gap-2">
                <span className="mono truncate text-[11px] text-[var(--text-sub)]" title={activeDiff.path}>
                  {activeDiff.path}
                </span>
                <span className="mono flex-shrink-0 text-[11px] font-semibold text-[#86efac]">+{activeDiff.additions}</span>
                <span className="mono flex-shrink-0 text-[11px] font-semibold text-[#fca5a5]">-{activeDiff.deletions}</span>
              </span>
            </span>
          </div>

          {(isPending || canRollback) && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {isPending && approval && (
                <>
                  <button type="button" className="btn btn-success btn-sm flex-1" onClick={() => void decideApproval(approval.id, "approved")}>
                    <Check size={14} />
                    {approval.kind === "run_command" ? "批准并执行" : "批准并应用"}
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => void decideApproval(approval.id, "rejected")}>
                    <X size={14} />
                    拒绝
                  </button>
                </>
              )}
              {canRollback && checkpoint && (
                <button type="button" className="btn btn-sm flex-1 !border-[rgba(245,158,11,0.32)] !text-[#fcd34d] hover:!bg-[rgba(245,158,11,0.1)]" onClick={() => void rollbackCheckpoint(checkpoint.id)}>
                  <RotateCcw size={14} />
                  回滚到修改前
                </button>
              )}
            </div>
          )}
          {isPending && (
            <div className="mt-2 text-[11px] leading-snug text-[var(--text-faint)]">
              审批前不会写入磁盘。批准后修改才会应用并生成检查点，可随时回滚。
            </div>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-hidden" style={{ background: "#0d131f" }}>
          <DiffEditor
            height="100%"
            language={languageFromPath(activeDiff.path)}
            original={activeDiff.original}
            modified={activeDiff.modified}
            theme={CHAOS_MONACO_THEME}
            options={{
              readOnly: true,
              originalEditable: false,
              renderSideBySide: false,
              enableSplitViewResizing: false,
              minimap: { enabled: false },
              fontSize: 12,
              lineHeight: 18,
              fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
              scrollBeyondLastLine: false,
              automaticLayout: true,
              wordWrap: "on",
              diffWordWrap: "on",
              renderOverviewRuler: false,
              overviewRulerLanes: 0,
              scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8, useShadows: false },
              padding: { top: 8, bottom: 8 },
              lineNumbersMinChars: 3,
              glyphMargin: false,
              folding: false,
              stickyScroll: { enabled: false },
              hideUnchangedRegions: { enabled: false },
              renderLineHighlight: "none",
            }}
          />
        </div>
      </div>
    );
  }

  // ----- Git diff text view -----
  if (gitDiffText !== null || gitDiffLoading) {
    const lines = gitDiffText ? parseUnifiedLines(gitDiffText) : [];
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-shrink-0 items-center gap-2 border-b border-[var(--border)] px-3 py-2.5">
          <GitCompareArrows size={15} className="text-[#f0abfc]" />
          <span className="flex-1 text-[12.5px] font-semibold text-[var(--text-main)]">Git Diff · 工作区 vs HEAD</span>
          <button type="button" className="icon-btn !h-7 !w-7" title="刷新" onClick={() => void showGitDiff()}>
            <RotateCcw size={14} className={gitDiffLoading ? "spin" : ""} />
          </button>
          <button type="button" className="icon-btn !h-7 !w-7" title="关闭" onClick={clearDiffView}>
            <X size={15} />
          </button>
        </div>
        <div className="scroll min-h-0 flex-1 overflow-auto bg-[#0d131f] py-2">
          {gitDiffLoading && lines.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-10 text-[12px] text-[var(--text-sub)]">
              <Loader2 size={14} className="spin" />
              正在读取 git diff…
            </div>
          ) : (
            <pre className="diff-text">
              {lines.map((l, i) => (
                <span
                  key={i}
                  className={`diff-line ${
                    l.kind === "add" ? "diff-add" : l.kind === "del" ? "diff-del" : l.kind === "hunk" ? "diff-hunk" : l.kind === "meta" ? "diff-meta" : ""
                  }`}
                >
                  {l.text || " "}
                </span>
              ))}
            </pre>
          )}
        </div>
      </div>
    );
  }

  // ----- Overview list -----
  const hasAny = pendingApprovals.length > 0 || checkpoints.length > 0;
  return (
    <div className="scroll min-h-0 flex-1 overflow-y-auto px-3 py-3">
      <div className="mb-3 flex items-center gap-2">
        <button type="button" className="btn btn-sm flex-1" onClick={() => void showGitDiff()}>
          <GitCompareArrows size={14} className="text-[#f0abfc]" />
          查看工作区 Git Diff
        </button>
      </div>

      {pendingApprovals.length > 0 && (
        <div className="mb-4">
          <div className="mb-1.5 flex items-center gap-1.5">
            <ShieldAlert size={13} className="text-[#fcd34d]" />
            <span className="section-label">待审批 · {pendingApprovals.length}</span>
          </div>
          <div className="space-y-1.5">
            {pendingApprovals.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => showApprovalDiff(a.id)}
                className="card card-hover anim-up flex w-full items-center gap-2.5 px-2.5 py-2 text-left"
                style={{ borderColor: "rgba(245,158,11,0.28)", background: "rgba(245,158,11,0.06)" }}
              >
                <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-[8px] bg-[rgba(245,158,11,0.14)]">
                  <FileDiff size={14} className="text-[#fcd34d]" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-medium text-[var(--text-main)]">
                    {a.kind === "run_command" ? a.command : a.path}
                  </span>
                  <span className="mt-0.5 flex items-center gap-2 text-[10.5px] text-[var(--text-faint)]">
                    <span>{a.title}</span>
                    {a.kind !== "run_command" && (
                      <>
                        <span className="mono text-[#86efac]">+{a.additions}</span>
                        <span className="mono text-[#fca5a5]">-{a.deletions}</span>
                      </>
                    )}
                  </span>
                </span>
                <span className="chip chip-warning !h-[19px] !px-1.5 !text-[10px]">待审批</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {checkpoints.length > 0 && (
        <div className="mb-2">
          <div className="mb-1.5 flex items-center gap-1.5">
            <History size={13} className="text-[var(--accent-bright)]" />
            <span className="section-label">修改历史 · {checkpoints.length}</span>
          </div>
          <div className="space-y-1.5">
            {checkpoints.map((cp) => (
              <div
                key={cp.id}
                role="button"
                tabIndex={0}
                onClick={() => showCheckpoint(cp.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") showCheckpoint(cp.id);
                }}
                className="card card-hover anim-up flex cursor-pointer items-center gap-2.5 px-2.5 py-2"
              >
                <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-[8px] bg-[var(--accent-soft)]">
                  {cp.restored ? <RotateCcw size={14} className="text-[var(--text-sub)]" /> : <FileCode2 size={14} className="text-[var(--accent-bright)]" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-[12px] font-medium ${cp.restored ? "text-[var(--text-sub)] line-through decoration-white/20" : "text-[var(--text-main)]"}`}>
                    {cp.filePath}
                  </span>
                  <span className="mt-0.5 flex items-center gap-2 text-[10.5px] text-[var(--text-faint)]">
                    <span>{formatTime(cp.createdAt)}</span>
                    <span className="mono text-[#86efac]">+{cp.additions}</span>
                    <span className="mono text-[#fca5a5]">-{cp.deletions}</span>
                    <span>{cp.restored ? "已回滚" : "可回滚"}</span>
                  </span>
                </span>
                {!cp.restored && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs !text-[#fcd34d]"
                    title="回滚该文件的修改"
                    onClick={(e) => {
                      e.stopPropagation();
                      void rollbackCheckpoint(cp.id);
                    }}
                  >
                    <RotateCcw size={12} />
                    回滚
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {!hasAny && (
        <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-[14px]" style={{ background: "var(--accent-soft)", border: "1px dashed rgba(59,130,246,0.35)" }}>
            <FileDiff size={22} className="text-[var(--accent-bright)]" />
          </div>
          <div className="text-[12.5px] font-medium text-[var(--text-main)]">尚无待审查的修改</div>
          <div className="mt-1 max-w-[240px] text-[11.5px] leading-relaxed text-[var(--text-faint)]">
            Agent 写入或修改文件前会在这里展示 Diff。批准后修改才会落盘，并保留检查点供回滚。
          </div>
        </div>
      )}
    </div>
  );
}
