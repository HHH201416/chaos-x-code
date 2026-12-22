import { useMemo, useState } from "react";
import { CalendarDays, Check, Flag, Plus, Save, Trash2, X } from "lucide-react";
import { useApp } from "../stores/useApp";
import type { Todo, TodoPriority } from "../services/types";

const PRIORITY_META: Record<TodoPriority, { label: string; cls: string }> = {
  high: { label: "高", cls: "!border-[rgba(239,68,68,0.35)] !bg-[rgba(239,68,68,0.1)] !text-[#fca5a5]" },
  medium: { label: "中", cls: "!border-[rgba(245,158,11,0.32)] !bg-[rgba(245,158,11,0.1)] !text-[#fcd34d]" },
  low: { label: "低", cls: "!text-[var(--text-sub)]" },
};

type Filter = "open" | "all" | "done" | "high";

function dueLabel(dueAt: string | null): { text: string; overdue: boolean } | null {
  if (!dueAt) return null;
  const d = new Date(dueAt + (dueAt.length <= 10 ? "T23:59:59" : ""));
  if (Number.isNaN(d.getTime())) return { text: dueAt, overdue: false };
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const text = sameDay ? "今天" : `${d.getMonth() + 1}/${d.getDate()}`;
  return { text, overdue: d.getTime() < today.getTime() && !sameDay };
}

function TodoRow({ todo }: { todo: Todo }) {
  const updateTodo = useApp((s) => s.updateTodo);
  const deleteTodo = useApp((s) => s.deleteTodo);
  const threads = useApp((s) => s.threads);
  const selectThread = useApp((s) => s.selectThread);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(todo.title);
  const [notes, setNotes] = useState(todo.notes);
  const [priority, setPriority] = useState<TodoPriority>(todo.priority);
  const [dueAt, setDueAt] = useState(todo.dueAt ? todo.dueAt.slice(0, 10) : "");
  const due = dueLabel(todo.dueAt);
  const linked = todo.threadId ? threads.find((t) => t.id === todo.threadId) : null;

  const startEdit = () => {
    setTitle(todo.title);
    setNotes(todo.notes);
    setPriority(todo.priority);
    setDueAt(todo.dueAt ? todo.dueAt.slice(0, 10) : "");
    setEditing(true);
  };
  const save = () => {
    if (!title.trim()) return;
    void updateTodo(todo.id, { title: title.trim(), notes, priority, dueAt: dueAt || null });
    setEditing(false);
  };

  return (
    <div className={`card p-2.5 transition-opacity ${todo.completed ? "opacity-60" : ""}`}>
      {editing ? (
        <div className="space-y-1.5">
          <input className="input !py-1.5 !text-[12px]" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="待办标题" autoFocus />
          <textarea className="textarea !text-[11.5px]" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="备注（可选）" />
          <div className="flex items-center gap-1.5">
            <select className="input !h-[28px] !w-[74px] !py-0 !text-[11px]" value={priority} onChange={(e) => setPriority(e.target.value as TodoPriority)}>
              <option value="high">高优先级</option>
              <option value="medium">中优先级</option>
              <option value="low">低优先级</option>
            </select>
            <input type="date" className="input !h-[28px] flex-1 !py-0 !text-[11px]" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
            <button type="button" className="icon-btn !h-7 !w-7" title="保存" onClick={save}>
              <Save size={14} className="text-[#86efac]" />
            </button>
            <button type="button" className="icon-btn !h-7 !w-7" title="取消" onClick={() => setEditing(false)}>
              <X size={14} />
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-2">
          <button
            type="button"
            title={todo.completed ? "标记为未完成" : "标记为已完成"}
            onClick={() => void updateTodo(todo.id, { completed: !todo.completed })}
            className={`mt-[2px] flex h-[17px] w-[17px] flex-shrink-0 items-center justify-center rounded-[6px] border transition-colors ${
              todo.completed ? "border-[var(--success)] bg-[rgba(34,197,94,0.2)] text-[#86efac]" : "border-[var(--border-strong)] text-transparent hover:border-[var(--accent-bright)]"
            }`}
          >
            <Check size={12} />
          </button>
          <button type="button" className="min-w-0 flex-1 text-left" onClick={startEdit} title="点击编辑">
            <div className={`text-[12.5px] leading-snug ${todo.completed ? "text-[var(--text-sub)] line-through" : "font-medium text-[var(--text-main)]"}`}>{todo.title}</div>
            {todo.notes && <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-[var(--text-faint)]">{todo.notes}</div>}
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <span className={`chip !h-[18px] !px-1.5 !text-[10px] ${PRIORITY_META[todo.priority]?.cls || ""}`}>
                <Flag size={10} />
                {PRIORITY_META[todo.priority]?.label || "中"}
              </span>
              {due && (
                <span className={`inline-flex items-center gap-1 text-[10.5px] ${due.overdue ? "text-[#fca5a5]" : "text-[var(--text-faint)]"}`}>
                  <CalendarDays size={11} />
                  {due.text}
                  {due.overdue ? " · 已逾期" : ""}
                </span>
              )}
              {linked && (
                <button
                  type="button"
                  className="truncate text-[10.5px] text-[var(--link)] hover:underline"
                  title={`关联会话：${linked.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditing(false);
                    void selectThread(linked.id);
                  }}
                >
                  #{linked.title}
                </button>
              )}
            </div>
          </button>
          <button type="button" className="icon-btn !h-7 !w-7 flex-shrink-0 hover:!text-[#fca5a5]" title="删除待办" onClick={() => void deleteTodo(todo.id)}>
            <Trash2 size={13} />
          </button>
        </div>
      )}
    </div>
  );
}

export function TodosPanel() {
  const todos = useApp((s) => s.todos);
  const createTodo = useApp((s) => s.createTodo);
  const workspace = useApp((s) => s.workspace);
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<TodoPriority>("medium");
  const [dueAt, setDueAt] = useState("");
  const [filter, setFilter] = useState<Filter>("open");

  const counts = useMemo(() => {
    const open = todos.filter((t) => !t.completed).length;
    const high = todos.filter((t) => !t.completed && t.priority === "high").length;
    return { open, high, done: todos.length - open, all: todos.length };
  }, [todos]);

  const shown = useMemo(() => {
    const sorted = [...todos].sort((a, b) => Number(a.completed) - Number(b.completed));
    if (filter === "open") return sorted.filter((t) => !t.completed);
    if (filter === "done") return sorted.filter((t) => t.completed);
    if (filter === "high") return sorted.filter((t) => !t.completed && t.priority === "high");
    return sorted;
  }, [todos, filter]);

  const add = () => {
    const v = title.trim();
    if (!v) return;
    void createTodo({ title: v, priority, dueAt: dueAt || null });
    setTitle("");
    setDueAt("");
    setPriority("medium");
  };

  const filters: { id: Filter; label: string; count: number }[] = [
    { id: "open", label: "未完成", count: counts.open },
    { id: "high", label: "高优先级", count: counts.high },
    { id: "done", label: "已完成", count: counts.done },
    { id: "all", label: "全部", count: counts.all },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-shrink-0 border-b border-[var(--border)] px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <input
            className="input !h-[32px] flex-1 !text-[12px]"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") add();
            }}
            placeholder="添加待办，回车保存…"
          />
          <button type="button" className="btn btn-primary btn-sm !h-[32px]" disabled={!title.trim()} onClick={add}>
            <Plus size={14} />
            添加
          </button>
        </div>
        <div className="mt-1.5 flex items-center gap-1.5">
          <select className="input !h-[26px] !w-[76px] !py-0 !text-[11px]" value={priority} onChange={(e) => setPriority(e.target.value as TodoPriority)} title="优先级">
            <option value="high">高优先级</option>
            <option value="medium">中优先级</option>
            <option value="low">低优先级</option>
          </select>
          <input type="date" className="input !h-[26px] flex-1 !py-0 !text-[11px]" value={dueAt} onChange={(e) => setDueAt(e.target.value)} title="截止时间" />
          {workspace && <span className="truncate text-[10.5px] text-[var(--text-faint)] max-w-[90px]" title="新待办自动关联当前工作区与会话">@{workspace.name}</span>}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`rounded-md px-2 py-0.5 text-[11px] transition-colors ${filter === f.id ? "bg-[var(--accent-soft)] text-[#bfdbfe]" : "text-[var(--text-faint)] hover:bg-white/[0.05] hover:text-[var(--text-main)]"}`}
            >
              {f.label} <span className="font-mono text-[10px] opacity-70">{f.count}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="scroll min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2.5">
        {shown.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <div className="text-[12.5px] text-[var(--text-sub)]">{todos.length === 0 ? "还没有待办" : "该筛选下没有待办"}</div>
            <div className="mt-1 text-[11px] text-[var(--text-faint)]">在上方输入标题并回车；待办会关联当前会话与工作区，并随云同步。</div>
          </div>
        ) : (
          shown.map((t) => <TodoRow key={t.id} todo={t} />)
        )}
      </div>
      <div className="sys-note flex-shrink-0 border-t border-[var(--border)] px-3 py-1.5">
        共 {counts.all} 条 · 未完成 {counts.open} · 已完成 {counts.done} · 数据持久化到 SQLite 并纳入云同步
      </div>
    </div>
  );
}
