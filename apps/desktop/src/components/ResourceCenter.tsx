import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  Clock3,
  LayoutDashboard,
  Library,
  ListChecks,
  Play,
  Plus,
  Puzzle,
  Save,
  ToggleLeft,
  ToggleRight,
  Trash2,
  Wand2,
  Workflow,
  X,
  XCircle,
} from "lucide-react";
import { useApp } from "../stores/useApp";
import { AGENT_TOOLS, MUTATING_TOOLS, TOOL_LABELS } from "../services/tools";
import { formatTime } from "../services/format";
import type { Task } from "../services/types";

const RESOURCE_TABS = [
  { id: "board", label: "任务看板", icon: LayoutDashboard },
  { id: "knowledge", label: "知识库", icon: Library },
  { id: "plugins", label: "插件 / 技能", icon: Puzzle },
  { id: "automations", label: "自动化任务", icon: Workflow },
] as const;

const BOARD_COLUMNS: { status: Task["status"][]; label: string; icon: typeof Clock3; tone: string }[] = [
  { status: ["running"], label: "进行中", icon: Clock3, tone: "text-[var(--accent-bright)]" },
  { status: ["waiting_approval"], label: "等待审批", icon: ListChecks, tone: "text-[#fcd34d]" },
  { status: ["completed"], label: "已完成", icon: CheckCircle2, tone: "text-[#86efac]" },
  { status: ["failed", "cancelled"], label: "失败 / 取消", icon: XCircle, tone: "text-[#fca5a5]" },
];

const INTERVAL_OPTIONS = [
  { value: 0, label: "仅手动运行" },
  { value: 30, label: "每 30 分钟" },
  { value: 60, label: "每小时" },
  { value: 1440, label: "每天" },
  { value: 10080, label: "每周" },
];

function intervalLabel(min: number) {
  return INTERVAL_OPTIONS.find((o) => o.value === min)?.label || `每 ${min} 分钟`;
}

/* ------------------------------- Board ------------------------------- */
function BoardView() {
  const tasks = useApp((s) => s.tasks);
  const threads = useApp((s) => s.threads);
  const selectThread = useApp((s) => s.selectThread);
  const closeResource = useApp((s) => s.closeResource);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="sys-note flex-shrink-0 px-4 pb-2 pt-3">Agent 运行任务看板：每次会话运行都会生成任务记录，按状态自动归列。</div>
      <div className="scroll grid min-h-0 flex-1 grid-cols-4 gap-2.5 overflow-y-auto px-4 pb-4">
        {BOARD_COLUMNS.map((col) => {
          const items = tasks.filter((t) => (col.status as string[]).includes(t.status));
          const Icon = col.icon;
          return (
            <div key={col.label} className="flex min-h-[220px] flex-col rounded-[12px] border border-[var(--border)] bg-white/[0.02] p-2">
              <div className="mb-2 flex items-center gap-1.5 px-1">
                <Icon size={13.5} className={col.tone} />
                <span className="text-[12px] font-semibold text-[var(--text-main)]">{col.label}</span>
                <span className="ml-auto font-mono text-[10.5px] text-[var(--text-faint)]">{items.length}</span>
              </div>
              <div className="flex flex-col gap-1.5">
                {items.length === 0 && <div className="px-1 py-4 text-center text-[11px] text-[var(--text-faint)]">暂无任务</div>}
                {items.map((t) => {
                  const th = t.threadId ? threads.find((x) => x.id === t.threadId) : null;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        if (th) {
                          void selectThread(th.id);
                          closeResource();
                        }
                      }}
                      className="card p-2 text-left transition-colors hover:border-[var(--border-strong)] disabled:cursor-default"
                      disabled={!th}
                      title={th ? `打开会话：${th.title}` : "该任务没有关联会话"}
                    >
                      <div className="line-clamp-2 text-[12px] leading-snug text-[var(--text-main)]">{t.title}</div>
                      <div className="mt-1 flex items-center gap-1.5 text-[10px] text-[var(--text-faint)]">
                        <span>{formatTime(t.updatedAt)}</span>
                        {th && <span className="truncate">· #{th.title}</span>}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <div className="sys-note flex-shrink-0 border-t border-[var(--border)] px-4 py-2">共 {tasks.length} 条任务记录 · 点击卡片可跳转到对应会话</div>
    </div>
  );
}

/* ----------------------------- Knowledge ----------------------------- */
function KnowledgeView() {
  const notes = useApp((s) => s.notes);
  const saveKnowledge = useApp((s) => s.saveKnowledge);
  const deleteKnowledge = useApp((s) => s.deleteKnowledge);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState("");
  const [content, setContent] = useState("");

  const selected = notes.find((n) => n.id === selectedId) || null;

  const loadNote = (id: string) => {
    const n = notes.find((x) => x.id === id);
    if (!n) return;
    setSelectedId(id);
    setTitle(n.title);
    setTags(n.tags.join(", "));
    setContent(n.content);
  };
  // Auto-open the most recent note so the editor is never blank when notes exist.
  useEffect(() => {
    if (selectedId || notes.length === 0) return;
    const n = notes[0];
    setSelectedId(n.id);
    setTitle(n.title);
    setTags(n.tags.join(", "));
    setContent(n.content);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, selectedId]);

  const newNote = () => {
    setSelectedId(null);
    setTitle("");
    setTags("");
    setContent("");
  };
  const save = async () => {
    const saved = await saveKnowledge({
      id: selectedId,
      title,
      content,
      tags: tags
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean),
    });
    if (saved) setSelectedId(saved.id);
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[230px_1fr]">
      <div className="flex min-h-0 flex-col border-r border-[var(--border)]">
        <div className="flex-shrink-0 px-2.5 py-2">
          <button type="button" className="btn btn-primary btn-sm w-full" onClick={newNote}>
            <Plus size={14} />
            新建知识条目
          </button>
        </div>
        <div className="scroll min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3">
          {notes.length === 0 && <div className="px-2 py-5 text-center text-[11.5px] leading-relaxed text-[var(--text-faint)]">还没有知识条目。记录项目约定、常用提示词或排障经验，随时供 Agent 与团队参考。</div>}
          {notes.map((n) => (
            <button
              key={n.id}
              type="button"
              onClick={() => loadNote(n.id)}
              className={`w-full rounded-[9px] px-2.5 py-2 text-left transition-colors ${selectedId === n.id ? "bg-[var(--accent-soft)] shadow-[inset_0_0_0_1px_rgba(59,130,246,0.25)]" : "hover:bg-white/[0.05]"}`}
            >
              <div className="truncate text-[12px] font-medium text-[var(--text-main)]">{n.title}</div>
              <div className="mt-0.5 line-clamp-2 text-[10.5px] leading-snug text-[var(--text-faint)]">{n.content || "（空）"}</div>
              <div className="mt-1 flex items-center gap-1 text-[10px] text-[var(--text-faint)]">
                <span>{formatTime(n.updatedAt)}</span>
                {n.tags.slice(0, 2).map((t) => (
                  <span key={t} className="rounded bg-white/[0.05] px-1 text-[9.5px]">
                    #{t}
                  </span>
                ))}
              </div>
            </button>
          ))}
        </div>
      </div>
      <div className="flex min-h-0 flex-col p-3">
        <div className="flex flex-shrink-0 items-center gap-2">
          <input className="input !h-[32px] flex-1 !text-[12.5px]" placeholder="条目标题" value={title} onChange={(e) => setTitle(e.target.value)} />
          {selected && (
            <button
              type="button"
              className="icon-btn hover:!text-[#fca5a5]"
              title="删除条目"
              onClick={() => {
                void deleteKnowledge(selected.id);
                newNote();
              }}
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
        <input className="input mt-1.5 !h-[30px] flex-shrink-0 !text-[11.5px]" placeholder="标签（逗号分隔），例如：规范, 提示词, 排障" value={tags} onChange={(e) => setTags(e.target.value)} />
        <textarea
          className="textarea mono scroll mt-1.5 min-h-0 flex-1 !text-[12px] leading-relaxed"
          placeholder="记录知识内容，支持 Markdown…"
          value={content}
          onChange={(e) => setContent(e.target.value)}
        />
        <div className="mt-2 flex flex-shrink-0 items-center gap-2">
          <button type="button" className="btn btn-primary btn-sm" disabled={!title.trim()} onClick={() => void save()}>
            <Save size={13.5} />
            {selected ? "更新条目" : "保存条目"}
          </button>
          <span className="sys-note">{selected ? `更新于 ${formatTime(selected.updatedAt)}` : "新条目将持久化到 SQLite"}</span>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------ Plugins ------------------------------ */
function PluginsView() {
  const providers = useApp((s) => s.providers);
  const skills = [
    { name: "代码阅读与检索", desc: "基于工作区文件树、只读预览与全文搜索理解项目结构。" },
    { name: "补丁生成与 Diff 审批", desc: "apply_patch / write_file 生成变更，Monaco Diff 审批后落盘并保留检查点。" },
    { name: "命令执行与终端", desc: "run_command 经命令白名单 / 审批后在终端执行，可取消并查看日志。" },
    { name: "Git 审查与回滚", desc: "git status / git diff 审查改动，检查点一键回滚。" },
    { name: "待办与任务看板", desc: "待办管理、Agent 运行任务看板，关联会话与工作区。" },
    { name: "知识库与自动化", desc: "沉淀项目知识，按间隔自动发起会话执行固定指令。" },
    { name: "账号与云同步", desc: "同步 projects / threads / messages / todos / settings，排除密钥与代码。" },
  ];
  return (
    <div className="scroll min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
      <div>
        <div className="section-label mb-2">内置工具（Agent 可调用）</div>
        <div className="grid grid-cols-2 gap-2">
          {AGENT_TOOLS.map((t) => {
            const name = t.function.name;
            const mutating = MUTATING_TOOLS.has(name);
            return (
              <div key={name} className="card p-2.5">
                <div className="flex items-center gap-2">
                  <span className="mono text-[12px] font-medium text-[var(--text-main)]">{name}</span>
                  <span className={`chip !h-[18px] !px-1.5 !text-[10px] ${mutating ? "!border-[rgba(245,158,11,0.32)] !bg-[rgba(245,158,11,0.1)] !text-[#fcd34d]" : "!text-[var(--text-sub)]"}`}>
                    {mutating ? "需审批" : "只读"}
                  </span>
                </div>
                <div className="mt-1 text-[11.5px] leading-snug text-[var(--text-sub)]">{TOOL_LABELS[name]?.label || name} · {t.function.description}</div>
              </div>
            );
          })}
        </div>
      </div>
      <div>
        <div className="section-label mb-2">技能与能力</div>
        <div className="grid grid-cols-2 gap-2">
          {skills.map((s) => (
            <div key={s.name} className="card flex items-start gap-2 p-2.5">
              <Wand2 size={14} className="mt-0.5 flex-shrink-0 text-[var(--accent-bright)]" />
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-[var(--text-main)]">{s.name}</div>
                <div className="mt-0.5 text-[11px] leading-snug text-[var(--text-sub)]">{s.desc}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
      <div>
        <div className="section-label mb-2">Provider 通道</div>
        <div className="grid grid-cols-2 gap-2">
          {providers.map((p) => (
            <div key={p.id} className="card p-2.5">
              <div className="flex items-center gap-2">
                <span className={`dot ${p.status === "ready" ? "dot-success" : "bg-white/20"}`} />
                <span className="text-[12px] font-medium text-[var(--text-main)]">{p.name}</span>
                <span className="ml-auto text-[10.5px] text-[var(--text-faint)]">{p.status === "ready" ? "可用" : "不可用"}</span>
              </div>
              <div className="mt-1 text-[11px] leading-snug text-[var(--text-sub)]">{p.reason || p.description}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ----------------------------- Automations ----------------------------- */
function AutomationsView() {
  const automations = useApp((s) => s.automations);
  const saveAutomation = useApp((s) => s.saveAutomation);
  const deleteAutomation = useApp((s) => s.deleteAutomation);
  const runAutomation = useApp((s) => s.runAutomation);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [interval, setIntervalMin] = useState(0);
  const [enabled, setEnabled] = useState(true);

  const reset = () => {
    setEditingId(null);
    setName("");
    setPrompt("");
    setIntervalMin(0);
    setEnabled(true);
  };
  const edit = (id: string) => {
    const a = automations.find((x) => x.id === id);
    if (!a) return;
    setEditingId(id);
    setName(a.name);
    setPrompt(a.prompt);
    setIntervalMin(a.intervalMinutes);
    setEnabled(a.enabled);
  };
  const save = async () => {
    const saved = await saveAutomation({ id: editingId, name, prompt, intervalMinutes: interval, enabled });
    if (saved) reset();
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[290px_1fr] gap-0">
      <div className="flex min-h-0 flex-col border-r border-[var(--border)] p-3">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="section-label">{editingId ? "编辑自动化任务" : "新建自动化任务"}</span>
          {editingId && (
            <button type="button" className="text-[11px] text-[var(--link)] hover:underline" onClick={reset}>
              取消编辑
            </button>
          )}
        </div>
        <input className="input !h-[30px] !text-[12px]" placeholder="任务名称，例如：每日依赖巡检" value={name} onChange={(e) => setName(e.target.value)} />
        <textarea className="textarea mt-1.5 !text-[11.5px]" rows={5} placeholder="发送给 Agent 的指令，例如：检查 package.json 依赖是否有已知安全风险并给出升级建议" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        <select className="input mt-1.5 !h-[30px] !text-[11.5px]" value={interval} onChange={(e) => setIntervalMin(Number(e.target.value))}>
          {INTERVAL_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <label className="mt-2 flex cursor-pointer items-center gap-2 text-[11.5px] text-[var(--text-sub)]">
          <input type="checkbox" className="accent-[var(--accent)]" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          启用（应用运行期间按间隔自动执行）
        </label>
        <button type="button" className="btn btn-primary btn-sm mt-2.5" disabled={!name.trim() || !prompt.trim()} onClick={() => void save()}>
          <Save size={13.5} />
          {editingId ? "保存修改" : "创建自动化任务"}
        </button>
        <div className="sys-note mt-2 leading-relaxed">定时任务会在应用打开时按间隔新建会话并发送指令；关键写入与命令仍需审批。手动任务仅点击「立即运行」时执行。</div>
      </div>
      <div className="scroll min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
        {automations.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <Workflow size={26} className="mb-2 text-[var(--text-faint)]" />
            <div className="text-[12.5px] text-[var(--text-sub)]">还没有自动化任务</div>
            <div className="mt-1 max-w-[260px] text-[11px] leading-relaxed text-[var(--text-faint)]">在左侧填写名称与指令，创建后可手动运行或按间隔自动执行。</div>
          </div>
        )}
        {automations.map((a) => (
          <div key={a.id} className="card p-3">
            <div className="flex items-center gap-2">
              <span className="text-[12.5px] font-semibold text-[var(--text-main)]">{a.name}</span>
              <span className="chip !h-[18px] !px-1.5 !text-[10px]">{intervalLabel(a.intervalMinutes)}</span>
              <span className={`chip !h-[18px] !px-1.5 !text-[10px] ${a.enabled ? "chip-success" : ""}`}>{a.enabled ? "已启用" : "已暂停"}</span>
              <div className="ml-auto flex items-center gap-1">
                <button type="button" className="icon-btn !h-7 !w-7" title={a.enabled ? "暂停" : "启用"} onClick={() => void saveAutomation({ id: a.id, name: a.name, prompt: a.prompt, intervalMinutes: a.intervalMinutes, enabled: !a.enabled })}>
                  {a.enabled ? <ToggleRight size={17} className="text-[#86efac]" /> : <ToggleLeft size={17} />}
                </button>
                <button type="button" className="icon-btn !h-7 !w-7 hover:!text-[#fca5a5]" title="删除" onClick={() => void deleteAutomation(a.id)}>
                  <Trash2 size={13.5} />
                </button>
              </div>
            </div>
            <div className="mt-1.5 line-clamp-2 text-[11.5px] leading-relaxed text-[var(--text-sub)]">{a.prompt}</div>
            <div className="mt-2 flex items-center gap-1.5">
              <button type="button" className="btn btn-primary btn-sm !h-[26px]" onClick={() => void runAutomation(a.id)} title="立即新建会话并运行">
                <Play size={12} fill="currentColor" />
                立即运行
              </button>
              <button type="button" className="btn btn-sm !h-[26px]" onClick={() => edit(a.id)}>
                <BookOpen size={12.5} />
                编辑
              </button>
              <span className="sys-note ml-auto">{a.lastRunAt ? `上次运行 ${formatTime(a.lastRunAt)}` : "尚未运行"}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ResourceCenter() {
  const open = useApp((s) => s.resourceOpen);
  const tab = useApp((s) => s.resourceTab);
  const openResource = useApp((s) => s.openResource);
  const close = useApp((s) => s.closeResource);

  const title = useMemo(() => RESOURCE_TABS.find((t) => t.id === tab)?.label || "资源中心", [tab]);
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-5 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="anim-pop flex h-[80vh] max-h-[760px] w-full max-w-[920px] flex-col overflow-hidden rounded-[16px]"
        style={{ background: "rgba(15,22,36,0.985)", border: "1px solid var(--border-strong)", boxShadow: "var(--shadow-pop)" }}
        role="dialog"
        aria-label={title}
      >
        <div className="flex flex-shrink-0 items-center gap-2 border-b border-[var(--border)] px-4 py-3">
          <span className="text-[14px] font-semibold text-[var(--text-body)]">资源中心</span>
          <span className="text-[var(--text-faint)]">/</span>
          <div className="flex items-center gap-1">
            {RESOURCE_TABS.map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => openResource(t.id)}
                  className={`flex h-[30px] items-center gap-1.5 rounded-[9px] px-2.5 text-[12px] font-medium transition-colors ${
                    tab === t.id ? "bg-[var(--accent-soft)] text-white shadow-[inset_0_0_0_1px_rgba(59,130,246,0.3)]" : "text-[var(--text-sub)] hover:bg-white/[0.05] hover:text-[var(--text-main)]"
                  }`}
                >
                  <Icon size={14} />
                  {t.label}
                </button>
              );
            })}
          </div>
          <button type="button" className="icon-btn ml-auto !h-8 !w-8" title="关闭" onClick={close}>
            <X size={17} />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">
          {tab === "board" && <BoardView />}
          {tab === "knowledge" && <KnowledgeView />}
          {tab === "plugins" && <PluginsView />}
          {tab === "automations" && <AutomationsView />}
        </div>
      </div>
    </div>
  );
}
