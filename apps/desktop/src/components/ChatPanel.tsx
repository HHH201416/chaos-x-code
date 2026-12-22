import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Check,
  ChevronRight,
  Copy,
  FileDiff,
  FolderTree,
  GitCompareArrows,
  MessageSquarePlus,
  Search,
  SendHorizontal,
  Square,
  TriangleAlert,
} from "lucide-react";
import { useApp } from "../stores/useApp";
import type { Message } from "../services/types";
import { ToolCallCard } from "./ToolCallCard";
import { ApprovalCard } from "./ApprovalCard";
import { LogoMark } from "./Logo";
import { formatTime } from "../services/format";

const SUGGESTIONS = [
  {
    icon: FolderTree,
    title: "梳理项目结构",
    desc: "列目录、找入口、总结技术栈",
    prompt: "请先列出当前工作区的目录结构，然后总结项目入口、技术栈和关键模块。",
  },
  {
    icon: GitCompareArrows,
    title: "总结 Git 改动",
    desc: "检查未提交改动并评估风险",
    prompt: "请检查当前工作区的 git status 与 git diff，总结改了哪些文件、各自的风险点是什么。",
  },
  {
    icon: Search,
    title: "搜索 TODO 并修复",
    desc: "定位待办并给出修改方案",
    prompt: "搜索代码中的 TODO 和 FIXME，挑出最重要的一处说明原因并直接修改代码。",
  },
  {
    icon: FileDiff,
    title: "补充 README",
    desc: "生成安装、运行、目录说明",
    prompt: "阅读项目后，为 README.md 补充安装、运行方式和目录结构说明，保持现有文档风格。",
  },
];

const MODE_META: Record<string, { label: string; hint: string }> = {
  ask: { label: "Ask", hint: "只读问答 · 不修改文件" },
  build: { label: "Build", hint: "可调用工具 · 写入与命令需审批" },
  plan: { label: "Plan", hint: "先给计划 · 不直接改文件" },
  goal: { label: "Goal", hint: "自主多步执行 · 关键操作需审批" },
};

function MessageActions({ text, onRetry, showRetry }: { text: string; onRetry?: () => void; showRetry?: boolean }) {
  const [copied, setCopied] = useState(false);
  const toast = useApp((s) => s.toast);
  return (
    <div className="mt-1 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
      <button
        type="button"
        className="icon-btn !h-6 !w-6"
        title="复制正文"
        onClick={() => {
          void navigator.clipboard?.writeText(text).catch(() => {});
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
          toast("success", "已复制到剪贴板");
        }}
      >
        {copied ? <Check size={13} className="text-[var(--success)]" /> : <Copy size={13} />}
      </button>
      {showRetry && onRetry && (
        <button type="button" className="icon-btn !h-6 !w-6" title="重新生成" onClick={onRetry}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
          </svg>
        </button>
      )}
    </div>
  );
}

/** One-line gray thinking summary (`> 思考中…` / `> 已思考 3.2s`), collapsed by default. */
function ThinkingBlock({ reasoning, streaming, reasoningMs }: { reasoning: string; streaming: boolean; reasoningMs: number }) {
  const [open, setOpen] = useState(false);
  const label = streaming ? "思考中…" : `已思考 ${(Math.max(0.1, reasoningMs / 1000)).toFixed(1)}s`;
  return (
    <div>
      <button type="button" className="think-line" data-open={open ? "1" : "0"} onClick={() => setOpen((v) => !v)} aria-expanded={open} title="点击展开 / 收起思考过程">
        <ChevronRight size={12} className="think-chevron" />
        <span>
          {"> "}
          {label}
        </span>
        {streaming && <span className="stream-caret-think" />}
        {!open && reasoning && <span className="text-[11px] text-[var(--text-faint)]">· 点击展开</span>}
      </button>
      {open && reasoning && (
        <div className="think-body anim-fade selectable">
          {reasoning}
          {streaming && <span className="stream-caret-think" />}
        </div>
      )}
    </div>
  );
}

function AssistantMessage({ m, isLast, running }: { m: Message; isLast: boolean; running: boolean }) {
  const toolRecords = useApp((s) => s.toolRecords);
  const approvals = useApp((s) => s.approvals);
  const retryGeneration = useApp((s) => s.retryGeneration);
  const selectedModel = useApp((s) => s.selectedModel);

  const streamingThis = !!m.pending && running;
  const tcs = m.toolCalls || [];
  const hasBody = !!m.content.trim();
  const hasProcess = !!m.reasoning || tcs.length > 0 || (streamingThis && !hasBody);
  const reasoningMs = m.reasoningMs && m.reasoningMs > 0 ? m.reasoningMs : m.reasoning ? Math.max(800, Math.round(m.reasoning.length * 18)) : 0;
  // Intermediate steps of one Agent turn (thinking + tool calls without a final
  // answer) render as a compact process rail instead of repeating the avatar
  // and identity header on every step.
  const processOnly = hasProcess && !hasBody && !m.error && !(streamingThis && !m.reasoning && !tcs.length);

  const rail = hasProcess ? (
    <div className="process-rail">
      {(m.reasoning || (streamingThis && !hasBody)) && (
        <ThinkingBlock reasoning={m.reasoning || ""} streaming={streamingThis && !hasBody} reasoningMs={reasoningMs} />
      )}
      {tcs.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {tcs.map((tc) => {
            const rec = toolRecords[tc.id];
            let args: Record<string, unknown> = {};
            try {
              args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
            } catch {
              args = { raw: tc.function.arguments };
            }
            if (rec?.arguments && Object.keys(rec.arguments).length > 0) args = { ...args, ...rec.arguments };
            const status = rec?.status || (m.pending ? "pending" : "ok");
            const approval = approvals.find((a) => a.toolCallId === tc.id && a.status === "pending");
            return (
              <div key={tc.id} className="flex flex-col gap-1.5">
                <ToolCallCard
                  id={tc.id}
                  name={tc.function.name}
                  args={args}
                  status={status}
                  result={rec?.result}
                  error={rec?.error}
                  approvalId={rec?.approvalId}
                  checkpointId={rec?.checkpointId}
                />
                {approval && <ApprovalCard approval={approval} compact />}
              </div>
            );
          })}
        </div>
      )}
    </div>
  ) : null;

  if (processOnly) {
    return <div className="msg-row msg-row-process anim-up">{rail}</div>;
  }

  return (
    <div className="msg-row group anim-up">
      <div
        className="mt-0.5 flex h-[26px] w-[26px] flex-shrink-0 items-center justify-center rounded-[8px]"
        style={{ background: "rgba(59,130,246,0.12)", border: "1px solid rgba(96,165,250,0.22)" }}
      >
        <LogoMark size={17} />
      </div>
      <div className="msg-body">
        <div className="msg-meta mb-1 flex items-center gap-2">
          <span className="text-[12px] font-semibold text-[var(--text-sub)]">Chaos X Code</span>
          <span className="truncate font-mono text-[10.5px] text-[var(--text-faint)] max-w-[150px]">{selectedModel}</span>
          <span className="ml-auto flex-shrink-0 text-[10.5px] text-[var(--text-faint)]">{formatTime(m.createdAt)}</span>
        </div>

        {rail}

        {hasBody ? (
          <div className={`msg-body md selectable ${streamingThis ? "typing-cursor" : ""} ${m.error ? "rounded-[10px] border border-[rgba(239,68,68,0.28)] bg-[rgba(239,68,68,0.06)] px-3 py-2" : ""}`}>
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                a: ({ node, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" />,
              }}
            >
              {m.content}
            </ReactMarkdown>
          </div>
        ) : streamingThis && !tcs.length && !m.reasoning ? (
          <div className="sys-note flex items-center gap-2 py-1">
            <span className="flex gap-1">
              <span className="dot dot-accent dot-pulse h-[5px] w-[5px]" />
              <span className="dot dot-accent dot-pulse h-[5px] w-[5px]" style={{ animationDelay: "0.2s" }} />
              <span className="dot dot-accent dot-pulse h-[5px] w-[5px]" style={{ animationDelay: "0.4s" }} />
            </span>
            正在思考…
          </div>
        ) : null}

        {!m.pending && m.content && (
          <div className="flex items-center">
            <MessageActions text={m.content} showRetry={isLast} onRetry={() => void retryGeneration(m.id)} />
          </div>
        )}
      </div>
    </div>
  );
}

function UserMessage({ m }: { m: Message }) {
  return (
    <div className="group anim-up flex flex-col items-end px-4 py-2.5">
      <div className="msg-user-bubble selectable">{m.content}</div>
      <div className="msg-meta mt-1 pr-1">{formatTime(m.createdAt)}</div>
    </div>
  );
}

export function ChatPanel() {
  const workspace = useApp((s) => s.workspace);
  const selectWorkspace = useApp((s) => s.selectWorkspace);
  const threads = useApp((s) => s.threads);
  const activeThreadId = useApp((s) => s.activeThreadId);
  const messagesMap = useApp((s) => s.messages);
  const runningThreads = useApp((s) => s.runningThreads);
  const waitingApprovals = useApp((s) => s.waitingApprovals);
  const draft = useApp((s) => s.draft);
  const setDraft = useApp((s) => s.setDraft);
  const sendMessage = useApp((s) => s.sendMessage);
  const stopRun = useApp((s) => s.stopRun);
  const newThread = useApp((s) => s.newThread);
  const settings = useApp((s) => s.settings);
  const selectedModel = useApp((s) => s.selectedModel);
  const pendingApprovalCount = useApp((s) => s.approvals.filter((a) => a.status === "pending" && (a.threadId === s.activeThreadId || a.threadId === "terminal")).length);
  const openWorkbenchTab = useApp((s) => s.openWorkbenchTab);

  const scrollRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const stickRef = useRef(true);

  const thread = threads.find((t) => t.id === activeThreadId);
  const msgs = activeThreadId ? messagesMap[activeThreadId] || [] : [];
  const visible = useMemo(() => msgs.filter((m) => m.role === "user" || m.role === "assistant"), [msgs]);
  const running = !!(activeThreadId && runningThreads[activeThreadId]);
  const waiting = !!(activeThreadId && waitingApprovals[activeThreadId]);
  const modeMeta = MODE_META[settings.chatMode] || MODE_META.build;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (stickRef.current) el.scrollTop = el.scrollHeight;
  }, [visible.length, msgs, activeThreadId]);

  useEffect(() => {
    stickRef.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeThreadId]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const autoGrow = () => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 168) + "px";
  };
  useEffect(() => {
    autoGrow();
  }, [draft]);

  const submit = () => {
    const text = draft.trim();
    if (!text || running) return;
    stickRef.current = true;
    setDraft("");
    void sendMessage(text);
  };

  const placeholder = running
    ? "当前会话正在运行，可切换到其他会话继续提问，或点击停止…"
    : settings.chatMode === "ask"
      ? "Ask：提出只读问题，Agent 只分析不改文件…"
      : settings.chatMode === "plan"
        ? "Plan：描述目标，Agent 先给出分步实施计划…"
        : settings.chatMode === "goal"
          ? "Goal：描述目标，Agent 将自主多步执行并在关键操作前请求审批…"
          : "描述你要完成的任务，例如：给登录接口加上失败重试并补充单元测试";

  return (
    <section className="panel min-w-0 flex-1">
      {/* Header */}
      <div className="panel-header">
        <div className="flex min-w-0 items-center gap-2">
          <span className="max-w-[300px] truncate text-[13.5px] font-semibold text-[var(--text-body)]">{thread ? thread.title || "新会话" : "新会话"}</span>
          <span className="chip !h-[20px] !px-2 !text-[10.5px]" title={modeMeta.hint}>
            {modeMeta.label}
          </span>
          <span className="hidden truncate font-mono text-[10.5px] text-[var(--text-faint)] max-w-[140px] xl:inline">{selectedModel}</span>
          {running ? (
            <span className="chip chip-accent !h-[20px] !px-2 !text-[10.5px]">
              <span className="dot dot-accent dot-pulse" />
              运行中
            </span>
          ) : waiting ? (
            <span className="chip !h-[20px] !border-[rgba(245,158,11,0.35)] !bg-[rgba(245,158,11,0.12)] !px-2 !text-[10.5px] !text-[#fcd34d]">
              <span className="dot dot-warning dot-pulse" />
              等待审批
            </span>
          ) : thread?.status === "completed" ? (
            <span className="chip chip-success !h-[20px] !px-2 !text-[10.5px]">已完成</span>
          ) : thread?.status === "failed" ? (
            <span className="chip chip-danger !h-[20px] !px-2 !text-[10.5px]">失败</span>
          ) : null}
        </div>
        <button type="button" className="btn btn-ghost btn-sm" title="新建会话" onClick={() => void newThread()}>
          <MessageSquarePlus size={14.5} />
          新会话
        </button>
      </div>

      {/* Messages */}
      <div ref={scrollRef} onScroll={onScroll} className="scroll relative flex-1 overflow-y-auto">
        {visible.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-8 py-8">
            <div className="anim-pop w-full max-w-[580px]">
              <div className="flex flex-col items-center text-center">
                <div
                  className="mb-4 flex h-[58px] w-[58px] items-center justify-center rounded-[18px]"
                  style={{
                    background: "linear-gradient(145deg, rgba(59,130,246,0.2), rgba(124,58,237,0.14))",
                    border: "1px solid rgba(96,165,250,0.3)",
                    boxShadow: "0 12px 34px rgba(59,130,246,0.22)",
                  }}
                >
                  <LogoMark size={38} />
                </div>
                <h2 className="text-[20px] font-semibold tracking-[-0.01em] text-[var(--text-body)]">开始与 Chaos X Code 协作</h2>
                <p className="mt-1.5 max-w-[440px] text-[12.5px] leading-relaxed text-[var(--text-sub)]">
                  {workspace ? (
                    <>
                      当前工作区 <span className="font-medium text-[var(--text-main)]">{workspace.name}</span>。用自然语言描述任务，Agent 会调用本地工具读取代码、生成 Diff，并在你审批后应用修改。
                    </>
                  ) : (
                    <>先选择工作区，再让 Agent 读取真实文件、搜索代码并在审批后应用修改。</>
                  )}
                </p>
                {!workspace && (
                  <button type="button" className="btn btn-primary btn-sm mt-3" onClick={() => void selectWorkspace()}>
                    <FolderTree size={14} />
                    选择工作区文件夹
                  </button>
                )}
              </div>

              <div className="mt-6 grid grid-cols-2 gap-2">
                {SUGGESTIONS.map((s) => {
                  const Icon = s.icon;
                  return (
                    <button
                      key={s.title}
                      type="button"
                      disabled={running}
                      onClick={() => {
                        stickRef.current = true;
                        void sendMessage(s.prompt);
                      }}
                      className="card card-hover group flex items-start gap-2.5 p-3 text-left disabled:opacity-45"
                    >
                      <span className="mt-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-[8px] bg-[var(--accent-soft)] text-[var(--accent-bright)] transition-transform duration-150 group-hover:scale-105">
                        <Icon size={15} />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[12.5px] font-medium text-[var(--text-main)]">{s.title}</span>
                        <span className="mt-0.5 block text-[11px] leading-snug text-[var(--text-faint)]">{s.desc}</span>
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="mt-5 flex items-center justify-center gap-2 text-[11px] text-[var(--text-faint)]">
                <span className="chip !h-[20px] !text-[10.5px]">
                  <span className="dot dot-accent" />
                  后端代理请求
                </span>
                <span className="chip !h-[20px] !text-[10.5px]">写入与命令需审批</span>
                <span className="chip !h-[20px] !text-[10.5px]">改动可回滚</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="pb-4 pt-3">
            {visible.map((m, i) =>
              m.role === "user" ? (
                <UserMessage key={m.id} m={m} />
              ) : (
                <AssistantMessage key={m.id} m={m} isLast={i === visible.length - 1} running={!!running} />
              ),
            )}
            {visible.length > 0 && visible[visible.length - 1].role === "user" && running && !threads.find((t) => t.id === activeThreadId)?.status && (
              <div className="sys-note px-4">正在准备请求…</div>
            )}
          </div>
        )}
      </div>

      {/* Waiting approval banner */}
      {waiting && (
        <div className="anim-fade mx-3 mb-1.5 flex items-center gap-2 rounded-[10px] px-3 py-2 text-[12px]" style={{ background: "var(--warning-soft)", border: "1px solid rgba(245,158,11,0.28)" }}>
          <TriangleAlert size={14} className="flex-shrink-0 text-[#fcd34d]" />
          <span className="text-[#fde68a]">Agent 正在等待人工审批，请在下方卡片或 Diff / 终端面板中处理。</span>
          {pendingApprovalCount > 0 && (
            <button type="button" className="btn btn-sm ml-auto !h-[26px] !border-[rgba(245,158,11,0.35)] !bg-[rgba(245,158,11,0.12)] !text-[#fcd34d]" onClick={() => openWorkbenchTab("diff")}>
              查看 {pendingApprovalCount} 项审批
            </button>
          )}
        </div>
      )}

      {/* Composer */}
      <div className="flex-shrink-0 px-3.5 pb-3.5">
        <div
          className="rounded-[14px] p-2 transition-shadow duration-200 focus-within:shadow-[0_0_0_3px_rgba(59,130,246,0.14)]"
          style={{ background: "rgba(8,12,20,0.72)", border: "1px solid var(--border-strong)" }}
        >
          <textarea
            ref={taRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            rows={1}
            placeholder={placeholder}
            className="scroll selectable block max-h-[168px] w-full resize-none border-none bg-transparent px-1.5 pb-1 pt-1.5 text-[14px] leading-relaxed text-[var(--text-body)] outline-none placeholder:text-[var(--text-faint)]"
          />
          <div className="flex items-center gap-2 px-0.5 pt-1">
            <span className="chip !h-[22px] !text-[10.5px]" title={modeMeta.hint}>
              <span className="dot dot-accent !h-[5px] !w-[5px]" />
              {modeMeta.label} · {modeMeta.hint}
            </span>
            <span className="hidden text-[11px] text-[var(--text-faint)] lg:inline">
              <span className="kbd">Enter</span> 发送 · <span className="kbd">Shift+Enter</span> 换行
            </span>
            <div className="ml-auto flex items-center gap-1.5">
              {running ? (
                <button type="button" className="btn btn-danger btn-sm" onClick={() => void stopRun()}>
                  <Square size={12} fill="currentColor" />
                  停止
                </button>
              ) : (
                <button type="button" className="btn btn-primary btn-sm px-3.5" disabled={!draft.trim()} onClick={submit}>
                  <SendHorizontal size={14} />
                  发送
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
