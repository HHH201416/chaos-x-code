import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Brain,
  Check,
  ChevronDown,
  Copy,
  FileDiff,
  FolderTree,
  GitCompareArrows,
  MessageSquarePlus,
  Search,
  SendHorizontal,
  Sparkles,
  Square,
  Trash2,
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

function MessageActions({ text, onRetry, showRetry }: { text: string; onRetry?: () => void; showRetry?: boolean }) {
  const [copied, setCopied] = useState(false);
  const toast = useApp((s) => s.toast);
  return (
    <div className="mt-1.5 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
      <button
        type="button"
        className="icon-btn !h-6 !w-6"
        title="复制内容"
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
        <button type="button" className="icon-btn !h-6 !w-6" title="重试生成" onClick={onRetry}>
          <Trash2 size={13} className="hidden" />
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
          </svg>
        </button>
      )}
    </div>
  );
}

function AssistantAvatar() {
  return (
    <div
      className="mt-0.5 flex h-[28px] w-[28px] flex-shrink-0 items-center justify-center rounded-[9px]"
      style={{ background: "linear-gradient(145deg, rgba(59,130,246,0.22), rgba(124,58,237,0.18))", border: "1px solid rgba(96,165,250,0.3)" }}
    >
      <LogoMark size={20} />
    </div>
  );
}

function AssistantMessage({ m, isLast, running }: { m: Message; isLast: boolean; running: boolean }) {
  const toolRecords = useApp((s) => s.toolRecords);
  const approvals = useApp((s) => s.approvals);
  const retryGeneration = useApp((s) => s.retryGeneration);
  const selectedModel = useApp((s) => s.selectedModel);
  const [showReasoning, setShowReasoning] = useState(false);

  const streamingThis = !!m.pending && running;
  const tcs = m.toolCalls || [];

  return (
    <div className="group anim-up flex gap-2.5 px-4 py-2.5">
      <AssistantAvatar />
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex items-center gap-2">
          <span className="text-[12.5px] font-semibold text-[var(--text-main)]">Chaos X Code</span>
          <span className="chip !h-[18px] !px-1.5 !text-[10px]">
            <Sparkles size={10} />
            AI 生成内容
          </span>
          <span className="truncate font-mono text-[10.5px] text-[var(--text-faint)] max-w-[130px]">{selectedModel}</span>
          <span className="ml-auto flex-shrink-0 text-[10.5px] text-[var(--text-faint)]">{formatTime(m.createdAt)}</span>
        </div>

        {m.reasoning && (
          <div className="mb-2">
            <button
              type="button"
              onClick={() => setShowReasoning((v) => !v)}
              className="flex items-center gap-1.5 rounded-[8px] px-2 py-1 text-[11.5px] text-[var(--text-sub)] transition-colors hover:bg-white/[0.05] hover:text-[var(--text-main)]"
            >
              <Brain size={13} className="text-[#c4b5fd]" />
              思考过程
              <span className="text-[var(--text-faint)]">({m.reasoning.length} 字)</span>
              <ChevronDown size={13} className={`transition-transform duration-150 ${showReasoning ? "rotate-180" : ""}`} />
            </button>
            {showReasoning && (
              <div className="anim-fade mt-1 max-h-[220px] overflow-y-auto whitespace-pre-wrap rounded-[10px] border border-[var(--border)] bg-black/25 px-3 py-2 text-[12px] leading-relaxed text-[var(--text-sub)] selectable">
                {m.reasoning}
              </div>
            )}
          </div>
        )}

        {m.content ? (
          <div className={`md ${streamingThis ? "typing-cursor" : ""} ${m.error ? "rounded-[10px] border border-[rgba(239,68,68,0.28)] bg-[rgba(239,68,68,0.06)] px-3 py-2" : ""}`}>
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                a: ({ node, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" />,
              }}
            >
              {m.content}
            </ReactMarkdown>
          </div>
        ) : streamingThis && !tcs.length ? (
          <div className="flex items-center gap-2 py-1 text-[12.5px] text-[var(--text-sub)]">
            <span className="flex gap-1">
              <span className="h-[5px] w-[5px] rounded-full bg-[var(--accent-bright)] dot-pulse" />
              <span className="h-[5px] w-[5px] rounded-full bg-[var(--accent-bright)] dot-pulse" style={{ animationDelay: "0.2s" }} />
              <span className="h-[5px] w-[5px] rounded-full bg-[var(--accent-bright)] dot-pulse" style={{ animationDelay: "0.4s" }} />
            </span>
            正在思考…
          </div>
        ) : null}

        {tcs.length > 0 && (
          <div className="mt-1">
            {tcs.map((tc) => {
              const rec = toolRecords[tc.id];
              let args: Record<string, unknown> = {};
              try {
                args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
              } catch {
                args = { raw: tc.function.arguments };
              }
              if (rec?.arguments && Object.keys(rec.arguments).length > 0) args = { ...args, ...rec.arguments };
              const status = rec?.status || "pending";
              const approval = approvals.find((a) => a.toolCallId === tc.id && a.status === "pending");
              return (
                <div key={tc.id}>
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

        {!m.pending && (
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
    <div className="group anim-up flex flex-col items-end px-4 py-2">
      <div
        className="selectable max-w-[86%] whitespace-pre-wrap break-words rounded-[12px] rounded-br-[4px] px-3.5 py-2.5 text-[13px] leading-relaxed text-[#eaf2ff]"
        style={{ background: "linear-gradient(135deg, rgba(59,130,246,0.22), rgba(59,130,246,0.12))", border: "1px solid rgba(96,165,250,0.3)" }}
      >
        {m.content}
      </div>
      <div className="mt-1 flex items-center gap-1 opacity-60">
        <span className="text-[10.5px] text-[var(--text-faint)]">{formatTime(m.createdAt)}</span>
      </div>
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
  const setActiveTab = useApp((s) => s.setActiveTab);
  const pendingApprovalCount = useApp((s) => s.approvals.filter((a) => a.status === "pending" && (a.threadId === s.activeThreadId || a.threadId === "terminal")).length);

  const scrollRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const stickRef = useRef(true);

  const thread = threads.find((t) => t.id === activeThreadId);
  const msgs = activeThreadId ? messagesMap[activeThreadId] || [] : [];
  const visible = useMemo(() => msgs.filter((m) => m.role === "user" || m.role === "assistant"), [msgs]);
  const running = !!(activeThreadId && runningThreads[activeThreadId]);
  const waiting = !!(activeThreadId && waitingApprovals[activeThreadId]);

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

  const modeChip =
    settings.approvalMode === "approval"
      ? { icon: "Agent 模式 · 写入需审批", cls: "chip-accent" }
      : settings.approvalMode === "read-only"
        ? { icon: "只读模式 · 禁止写入", cls: "chip-warning" }
        : { icon: "自动模式 · 自动执行", cls: "chip-success" };

  return (
    <section className="panel flex-1 min-w-0">
      {/* Header */}
      <div className="panel-header">
        <div className="flex items-center gap-2 min-w-0">
          <span className="truncate text-[13px] font-semibold text-[var(--text-main)] max-w-[240px]">{thread ? thread.title || "新线程" : "新对话"}</span>
          {running ? (
            <span className="chip chip-accent !h-[20px] !px-2 !text-[10.5px]">
              <span className="dot dot-accent dot-pulse" />
              运行中
            </span>
          ) : waiting ? (
            <span className="chip chip-warning !h-[20px] !px-2 !text-[10.5px]">
              <span className="dot dot-warning dot-pulse" />
              等待审批
            </span>
          ) : thread?.status === "completed" ? (
            <span className="chip chip-success !h-[20px] !px-2 !text-[10.5px]">已完成</span>
          ) : thread?.status === "failed" ? (
            <span className="chip chip-danger !h-[20px] !px-2 !text-[10.5px]">失败</span>
          ) : null}
        </div>
        <button type="button" className="btn btn-ghost btn-sm" title="新建线程" onClick={() => void newThread()}>
          <MessageSquarePlus size={14.5} />
          新线程
        </button>
      </div>

      {/* Messages */}
      <div ref={scrollRef} onScroll={onScroll} className="scroll relative flex-1 overflow-y-auto">
        {visible.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-8 py-8">
            <div className="anim-pop w-full max-w-[560px]">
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
                <h2 className="text-[19px] font-semibold tracking-[-0.01em] text-white">开始与 Chaos X Code 协作</h2>
                <p className="mt-1.5 max-w-[420px] text-[12.5px] leading-relaxed text-[var(--text-sub)]">
                  {workspace ? (
                    <>
                      当前工作区 <span className="font-medium text-[var(--text-main)]">{workspace.name}</span>。用自然语言描述任务，Agent
                      会调用本地工具读取代码、生成 Diff，并在你审批后应用修改。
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
          <div className="pb-3 pt-2">
            {visible.map((m, i) =>
              m.role === "user" ? (
                <UserMessage key={m.id} m={m} />
              ) : (
                <AssistantMessage key={m.id} m={m} isLast={i === visible.length - 1} running={!!running} />
              ),
            )}
            {visible.length > 0 && visible[visible.length - 1].role === "user" && running && !threads.find((t) => t.id === activeThreadId)?.status && (
              <div className="px-4 text-[12px] text-[var(--text-faint)]">正在准备请求…</div>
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
            <button type="button" className="btn btn-sm ml-auto !h-[26px] !border-[rgba(245,158,11,0.35)] !bg-[rgba(245,158,11,0.12)] !text-[#fcd34d]" onClick={() => setActiveTab("diff")}>
              查看 {pendingApprovalCount} 项审批
            </button>
          )}
        </div>
      )}

      {/* Composer */}
      <div className="flex-shrink-0 px-3 pb-3">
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
            placeholder={running ? "当前线程正在运行，可切换到其他线程继续提问，或点击停止…" : "描述你要完成的任务，例如：给登录接口加上失败重试并补充单元测试"}
            className="scroll block max-h-[168px] w-full resize-none border-none bg-transparent px-1.5 pb-1 pt-1.5 text-[13px] leading-relaxed text-[var(--text-main)] outline-none placeholder:text-[var(--text-faint)] selectable"
          />
          <div className="flex items-center gap-2 px-0.5 pt-1">
            <span className={`chip !h-[22px] !text-[10.5px] ${modeChip.cls}`} title="可在顶部栏切换操作模式">
              <span className="dot dot-accent !h-[5px] !w-[5px]" />
              {modeChip.icon}
            </span>
            <span className="hidden text-[11px] text-[var(--text-faint)] sm:inline">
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
