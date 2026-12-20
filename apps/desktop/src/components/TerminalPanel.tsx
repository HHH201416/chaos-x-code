import { useEffect, useMemo, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { Eraser, Plus, ShieldAlert, Square, TerminalSquare, X } from "lucide-react";
import { useApp } from "../stores/useApp";
import type { TerminalApproval, TerminalRun } from "../services/types";

const ANSI = {
  reset: "\x1b[0m",
  dim: "\x1b[38;5;244m",
  accent: "\x1b[38;5;75m",
  green: "\x1b[38;5;114m",
  red: "\x1b[38;5;203m",
  yellow: "\x1b[38;5;221m",
  bold: "\x1b[1m",
};

function runToText(run: TerminalRun): string {
  let out = "";
  out += `${ANSI.accent}${ANSI.bold}❯${ANSI.reset} ${ANSI.bold}${run.command}${ANSI.reset}\r\n`;
  if (run.status === "pending") out += `${ANSI.yellow}[等待审批]${ANSI.reset} 命令尚未执行\r\n`;
  if (run.status === "rejected") out += `${ANSI.dim}[已拒绝] 未执行该命令${ANSI.reset}\r\n`;
  if (run.output) {
    out += run.output.replace(/\r?\n/g, "\r\n");
    if (!/\r?\n$/.test(run.output)) out += "\r\n";
  }
  if (run.status === "done") out += `${ANSI.green}[exit ${run.exitCode ?? 0}]${ANSI.reset}\r\n`;
  if (run.status === "error" && run.exitCode !== null) out += `${ANSI.red}[exit ${run.exitCode}]${ANSI.reset}\r\n`;
  if (run.status === "error" && run.exitCode === null) out += `${ANSI.red}[执行失败]${ANSI.reset}\r\n`;
  out += "\r\n";
  return out;
}

function TerminalApprovalCard({ item }: { item: TerminalApproval }) {
  const decide = useApp((s) => s.decideTerminalApproval);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(item.command);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setValue(item.command);
  }, [item.command]);

  if (item.status !== "pending") return null;

  const run = async (d: "approved" | "rejected" | "modified") => {
    setBusy(true);
    try {
      if (d === "modified") await decide(item.approvalId, "modified", value.trim() || item.command);
      else await decide(item.approvalId, d);
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="anim-up mb-2 flex-shrink-0 rounded-[12px] border p-2.5" style={{ borderColor: "rgba(245,158,11,0.36)", background: "linear-gradient(180deg, rgba(245,158,11,0.09), rgba(255,255,255,0.02))" }}>
      <div className="mb-1.5 flex items-center gap-2">
        <ShieldAlert size={14} className="text-[#fcd34d]" />
        <span className="text-[12px] font-semibold text-[var(--text-main)]">命令待审批</span>
        <span className="chip chip-warning !h-[18px] !px-1.5 !text-[10px]">执行前需确认</span>
      </div>
      {editing ? (
        <textarea className="textarea mono !text-[11.5px]" rows={2} value={value} onChange={(e) => setValue(e.target.value)} spellCheck={false} />
      ) : (
        <div className="flex items-start gap-2 rounded-[9px] border border-[var(--border)] bg-black/35 px-2.5 py-1.5">
          <span className="mono flex-shrink-0 text-[12px] text-[#fcd34d]">$</span>
          <code className="mono selectable flex-1 whitespace-pre-wrap break-all text-[11.5px] leading-relaxed text-[#e2e8f0]">{item.command}</code>
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <button type="button" className="btn btn-success btn-sm" disabled={busy} onClick={() => void run(editing ? "modified" : "approved")}>
          批准并执行
        </button>
        {!editing ? (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setEditing(true)}>
            修改命令
          </button>
        ) : (
          <button type="button" className="btn btn-sm" onClick={() => setEditing(false)}>
            取消修改
          </button>
        )}
        <button type="button" className="btn btn-ghost btn-sm hover:!text-[#fca5a5]" disabled={busy} onClick={() => void run("rejected")}>
          拒绝
        </button>
        <span className="ml-auto text-[10.5px] text-[var(--text-faint)]">在 cmd.exe 中执行，工作区根目录</span>
      </div>
    </div>
  );
}

export function TerminalPanel() {
  const terminals = useApp((s) => s.terminals);
  const activeTerminalId = useApp((s) => s.activeTerminalId);
  const terminalApprovals = useApp((s) => s.terminalApprovals);
  const workspace = useApp((s) => s.workspace);
  const newTerminal = useApp((s) => s.newTerminal);
  const closeTerminal = useApp((s) => s.closeTerminal);
  const setActiveTerminal = useApp((s) => s.setActiveTerminal);
  const terminalSubmit = useApp((s) => s.terminalSubmit);
  const cancelTerminalRun = useApp((s) => s.cancelTerminalRun);
  const toast = useApp((s) => s.toast);

  const [input, setInput] = useState("");
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const lastTextRef = useRef<string>("");

  const tab = terminals.find((t) => t.id === activeTerminalId) || terminals[0] || null;
  const pendingForTab = useMemo(
    () => terminalApprovals.filter((a) => a.status === "pending" && (!tab || a.tabId === tab.id)),
    [terminalApprovals, tab],
  );
  const runningRun = tab?.runs.find((r) => r.status === "running") || null;

  // Ensure at least one terminal tab exists
  useEffect(() => {
    if (!tab && terminals.length === 0) newTerminal();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, terminals.length]);

  // Create xterm once
  useEffect(() => {
    if (!hostRef.current) return;
    const term = new Terminal({
      convertEol: true,
      disableStdin: true,
      cursorBlink: false,
      cursorStyle: "bar",
      fontSize: 12,
      lineHeight: 1.45,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      scrollback: 3000,
      allowProposedApi: true,
      theme: {
        background: "#0a0f18",
        foreground: "#dbe4f0",
        cursor: "#60a5fa",
        selectionBackground: "#3b82f655",
        black: "#0a0f18",
        red: "#fca5a5",
        green: "#86efac",
        yellow: "#fcd34d",
        blue: "#93c5fd",
        magenta: "#f0abfc",
        cyan: "#67e8f9",
        white: "#e5e7eb",
        brightBlack: "#64748b",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostRef.current);
    termRef.current = term;
    fitRef.current = fit;
    const fitNow = () => {
      try {
        fit.fit();
      } catch {
        /* container hidden */
      }
    };
    fitNow();
    const ro = new ResizeObserver(() => fitNow());
    ro.observe(hostRef.current);
    return () => {
      ro.disconnect();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      lastTextRef.current = "";
    };
  }, []);

  // Sync runs -> xterm
  useEffect(() => {
    const term = termRef.current;
    if (!term || !tab) return;
    const full = tab.runs.map(runToText).join("");
    const last = lastTextRef.current;
    if (full === last) return;
    if (last && full.startsWith(last)) {
      term.write(full.slice(last.length));
    } else {
      term.reset();
      if (full) term.write(full);
    }
    lastTextRef.current = full;
    term.scrollToBottom();
  }, [tab?.runs, tab?.id, tab]);

  // Refit when switching tabs
  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        fitRef.current?.fit();
      } catch {
        /* ignore */
      }
    }, 30);
    return () => window.clearTimeout(id);
  }, [activeTerminalId]);

  const submit = () => {
    const cmd = input.trim();
    if (!cmd || !tab) return;
    setInput("");
    void terminalSubmit(tab.id, cmd);
  };

  const clearScreen = () => {
    const term = termRef.current;
    if (!term || !tab) return;
    term.clear();
    lastTextRef.current = tab.runs.map(runToText).join("");
    toast("info", "已清空终端显示", "历史命令记录仍保留在当前标签页中");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col px-3 pb-3 pt-2">
      {/* Terminal tabs */}
      <div className="mb-2 flex flex-shrink-0 items-center gap-1">
        <div className="scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {terminals.map((t) => {
            const active = tab?.id === t.id;
            return (
              <span
                key={t.id}
                role="button"
                tabIndex={0}
                onClick={() => setActiveTerminal(t.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") setActiveTerminal(t.id);
                }}
                className={`flex h-[27px] cursor-pointer items-center gap-1.5 rounded-[8px] border px-2 text-[11.5px] transition-colors ${
                  active ? "border-[rgba(59,130,246,0.32)] bg-[var(--accent-soft)] text-[#bfdbfe]" : "border-transparent text-[var(--text-sub)] hover:bg-white/[0.05]"
                }`}
              >
                <TerminalSquare size={12.5} />
                <span className="whitespace-nowrap">{t.title}</span>
                {t.runs.some((r) => r.status === "running") && <span className="dot dot-accent dot-pulse !h-[5px] !w-[5px]" />}
                <button
                  type="button"
                  className="ml-0.5 rounded p-0.5 text-[var(--text-faint)] transition-colors hover:bg-white/10 hover:text-white"
                  title="关闭标签页"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTerminal(t.id);
                  }}
                >
                  <X size={11} />
                </button>
              </span>
            );
          })}
          <button type="button" className="icon-btn !h-[27px] !w-[27px] flex-shrink-0" title="新建终端标签页" onClick={() => newTerminal()}>
            <Plus size={14} />
          </button>
        </div>
        <button type="button" className="icon-btn !h-[27px] !w-[27px] flex-shrink-0" title="清屏" onClick={clearScreen}>
          <Eraser size={14} />
        </button>
      </div>

      {/* Xterm viewport */}
      <div className="relative min-h-[120px] flex-1 overflow-hidden rounded-[11px] border border-[var(--border)]" style={{ background: "#0a0f18" }}>
        <div ref={hostRef} className="absolute inset-0 px-1.5 py-1.5" />
        {tab && tab.runs.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-6 text-center">
            <TerminalSquare size={22} className="text-[var(--text-faint)]" />
            <div className="text-[12px] text-[var(--text-sub)]">内置终端 · 命令模式</div>
            <div className="text-[11px] leading-relaxed text-[var(--text-faint)]">
              输入命令后将生成审批卡片，批准后通过 cmd.exe 执行并实时回显输出。
            </div>
          </div>
        )}
      </div>

      {/* Pending approvals for this tab */}
      <div className="scroll mt-2 max-h-[210px] flex-shrink-0 overflow-y-auto">
        {pendingForTab.map((item) => (
          <TerminalApprovalCard key={item.approvalId} item={item} />
        ))}
      </div>

      {/* Command input */}
      <form
        className="mt-2 flex flex-shrink-0 items-center gap-1.5 rounded-[11px] px-2 py-1.5 transition-shadow focus-within:shadow-[0_0_0_3px_rgba(59,130,246,0.14)]"
        style={{ background: "rgba(8,12,20,0.78)", border: "1px solid var(--border-strong)" }}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <span className="mono pl-1 text-[13px] font-semibold text-[var(--accent-bright)]">❯</span>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={workspace ? "输入命令，Enter 提交审批…" : "请先选择工作区"}
          disabled={!workspace}
          spellCheck={false}
          className="mono min-w-0 flex-1 border-none bg-transparent px-1 text-[12px] text-[var(--text-main)] outline-none placeholder:text-[var(--text-faint)] selectable"
        />
        {runningRun && (
          <button type="button" className="btn btn-ghost btn-xs !text-[#fca5a5]" title="取消正在运行的命令" onClick={() => void cancelTerminalRun(runningRun.id)}>
            <Square size={10} fill="currentColor" />
            取消
          </button>
        )}
        <button type="submit" className="btn btn-primary btn-xs !h-[26px] !px-2.5" disabled={!workspace || !input.trim()}>
          提交
        </button>
      </form>
      <div className="mt-1.5 flex flex-shrink-0 items-center gap-1.5 px-1 text-[10.5px] text-[var(--text-faint)]">
        <ShieldAlert size={11.5} className="text-[var(--warning)]" />
        未经审批的命令不会执行；白名单命令（如 git status）将自动批准并记入审计日志。
      </div>
    </div>
  );
}
