import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  FileCode2,
  History,
  Play,
  Plus,
  Puzzle,
  RefreshCw,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  Undo2,
  Upload,
  XCircle,
} from "lucide-react";
import { useApp } from "../stores/useApp";
import { useMods } from "../stores/useMods";
import type { ModValidation, ModValidationIssue } from "../services/types";

const TEMPLATE = `// 运行时 Mod：导出一个 register(on, options) 函数
// 可用事件：prompt.before / tool.before / tool.after / permission.request / ui.render
export function register(on, options) {
  // 示例：在每条提示词前追加一行系统约定
  on("prompt.before", async ($, e, next) => {
    $.log("prompt hook triggered");
    return next({ ...e, text: e.text + "\\n（来自我的第一个 Mod）" });
  });
}
`;

function Toggle({ checked, onChange, disabled, title }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      title={title}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
      className="relative h-[18px] w-[32px] flex-shrink-0 rounded-full transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-40"
      style={{
        background: checked ? "linear-gradient(135deg,#4f8dff,#3b82f6)" : "rgba(255,255,255,0.1)",
        boxShadow: checked ? "0 0 0 3px rgba(59,130,246,0.16)" : "inset 0 0 0 1px rgba(255,255,255,0.08)",
      }}
    >
      <span
        className="absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow-sm transition-all duration-200"
        style={{ left: checked ? 16 : 2 }}
      />
    </button>
  );
}

function IssueRow({ i }: { i: ModValidationIssue }) {
  return (
    <div className="flex items-start gap-1.5 text-[10.5px] leading-snug">
      {i.severity === "error" ? (
        <XCircle size={12} className="mt-[1px] flex-shrink-0 text-[#fca5a5]" />
      ) : (
        <TriangleAlert size={12} className="mt-[1px] flex-shrink-0 text-[#fcd34d]" />
      )}
      <span className={i.severity === "error" ? "text-[#fca5a5]" : "text-[#fde68a]"}>
        <span className="mono text-[10px] opacity-70">{i.rule}</span>
        {i.line ? <span className="mono"> (L{i.line})</span> : null} · {i.message}
      </span>
    </div>
  );
}

export function ModsPanel() {
  const toast = useApp((s) => s.toast);
  const mods = useMods((s) => s.mods);
  const modsRoot = useMods((s) => s.modsRoot);
  const circuit = useMods((s) => s.circuit);
  const gitAvailable = useMods((s) => s.gitAvailable);
  const loadedIds = useMods((s) => s.loadedIds);
  const loadErrors = useMods((s) => s.loadErrors);
  const logs = useMods((s) => s.logs);
  const history = useMods((s) => s.history);
  const kernel = useMods((s) => s.kernel);
  const busy = useMods((s) => s.busy);
  const refresh = useMods((s) => s.refresh);
  const refreshHistory = useMods((s) => s.refreshHistory);
  const refreshLogs = useMods((s) => s.refreshLogs);
  const validate = useMods((s) => s.validate);
  const testSandbox = useMods((s) => s.testSandbox);
  const save = useMods((s) => s.save);
  const toggle = useMods((s) => s.toggle);
  const remove = useMods((s) => s.remove);
  const rollback = useMods((s) => s.rollback);
  const resetCircuit = useMods((s) => s.resetCircuit);
  const verifyKernel = useMods((s) => s.verifyKernel);

  const [tab, setTab] = useState<"list" | "new" | "logs" | "history">("list");
  const [id, setId] = useState("my-mod");
  const [desc, setDesc] = useState("");
  const [code, setCode] = useState(TEMPLATE);
  const [validation, setValidation] = useState<ModValidation | null>(null);
  const [sandboxText, setSandboxText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void refresh();
    void refreshLogs();
    void refreshHistory();
  }, [refresh, refreshLogs, refreshHistory]);

  const runCheck = async (): Promise<ModValidation | null> => {
    setError(null);
    setSandboxText(null);
    try {
      const v = await validate(code);
      setValidation(v);
      if (!v.ok) setError("静态校验未通过：" + v.issues.filter((i) => i.severity === "error").map((i) => i.message).join("；"));
      return v;
    } catch (e) {
      setError(String((e as Error)?.message || e));
      return null;
    }
  };

  const runSandbox = async () => {
    const v = await runCheck();
    if (!v || !v.ok) return;
    setWorking("sandbox");
    try {
      const res = await testSandbox(code, id || "dry-run");
      const autoLogs = res.logs.length > 0 ? `，输出 ${res.logs.length} 条日志` : "";
      setSandboxText(res.ok ? `沙箱试运行通过（5 个示例事件均正常执行${autoLogs}）` : `沙箱试运行失败：${res.error || "未知错误"}`);
    } catch (e) {
      setSandboxText(`沙箱试运行失败：${String((e as Error)?.message || e)}`);
    } finally {
      setWorking(null);
    }
  };

  const doSave = async () => {
    const v = await runCheck();
    if (!v || !v.ok) return;
    const cleanId = id.trim();
    if (!cleanId) {
      setError("请填写 Mod id（小写字母、数字、连字符）");
      return;
    }
    setWorking("save");
    try {
      await testSandbox(code, cleanId);
      await save({ id: cleanId, description: desc.trim(), code, enabled: true, source: "user" });
      toast("success", "Mod 已保存并热加载", `${cleanId} 已启用`);
      setValidation(null);
      setSandboxText(null);
      setTab("list");
      void refreshHistory();
      void refreshLogs();
    } catch (e) {
      setError(String((e as Error)?.message || e));
    } finally {
      setWorking(null);
    }
  };

  const doImportFile = async (file: File) => {
    try {
      const text = await file.text();
      if (/\.json$/i.test(file.name)) {
        const parsed = JSON.parse(text) as { id?: string; name?: string; description?: string; code?: string; register?: string };
        if (parsed.id) setId(parsed.id);
        if (parsed.description || parsed.name) setDesc(parsed.description || parsed.name || "");
        if (parsed.code || parsed.register) setCode(parsed.code || parsed.register || "");
      } else {
        setCode(text);
        const guess = file.name.replace(/\.(register\.)?(ts|js|tsx|jsx|txt)$/i, "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
        if (guess) setId(guess);
      }
      setValidation(null);
      setSandboxText(null);
      setError(null);
      setTab("new");
      toast("info", "已导入 Mod 源码", "可先校验 / 沙箱试运行，再保存启用");
    } catch (e) {
      setError(`导入失败：${String((e as Error)?.message || e)}`);
    }
  };

  const doRollback = async (commit?: string) => {
    setWorking("rollback");
    try {
      const message = await rollback(commit);
      toast("success", message, "已重新加载 Mod 运行时");
      void refreshHistory();
      void refreshLogs();
      setError(null);
    } catch (e) {
      const msg = String((e as Error)?.message || e);
      setError(msg);
      toast("error", "回滚失败", msg);
    } finally {
      setWorking(null);
    }
  };

  const doToggle = async (mid: string, enabled: boolean) => {
    try {
      await toggle(mid, enabled);
      toast("success", enabled ? "已启用 Mod" : "已禁用 Mod", mid);
    } catch (e) {
      toast("error", "切换失败", String((e as Error)?.message || e));
    }
  };

  const doRemove = async (mid: string) => {
    if (!window.confirm(`确定删除 Mod「${mid}」吗？可通过下方 Git 快照回滚恢复。`)) return;
    try {
      await remove(mid);
      toast("success", "已删除 Mod", mid);
      void refreshHistory();
    } catch (e) {
      toast("error", "删除失败", String((e as Error)?.message || e));
    }
  };

  const doResetCircuit = async () => {
    await resetCircuit();
    toast("success", "自修改熔断已重置", "失败计数已清零，可继续自修改");
  };

  return (
    <div className="card p-2.5">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-1.5">
        <Puzzle size={14} className="text-[var(--accent-bright)]" />
        <span className="text-[11.5px] font-medium text-[var(--text-main)]">Mods（运行时自修改）</span>
        <span className="chip !h-[18px] !px-1.5 !text-[10px]">{mods.length} 个已安装</span>
        {loadedIds.length > 0 && <span className="chip chip-success !h-[18px] !px-1.5 !text-[10px]">{loadedIds.length} 个活跃</span>}
        {circuit.frozen && <span className="chip chip-danger !h-[18px] !px-1.5 !text-[10px]">自修改已熔断</span>}
        <button
          type="button"
          className="btn btn-ghost btn-xs ml-auto"
          title="从磁盘重新扫描 Mod 并热加载"
          onClick={() => {
            void refresh();
            void refreshHistory();
            void refreshLogs();
          }}
        >
          <RefreshCw size={12} />
          刷新
        </button>
      </div>

      {/* Kernel lock + circuit */}
      <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
        <div
          className="rounded-[9px] border px-2.5 py-1.5 text-[10.5px] leading-snug"
          style={{
            borderColor: kernel && !kernel.ok ? "rgba(239,68,68,0.35)" : "var(--border)",
            background: kernel && !kernel.ok ? "rgba(239,68,68,0.08)" : "rgba(0,0,0,0.18)",
          }}
        >
          <div className="flex items-center gap-1.5">
            {kernel && !kernel.ok ? (
              <ShieldAlert size={12.5} className="text-[#fca5a5]" />
            ) : (
              <ShieldCheck size={12.5} className="text-[#86efac]" />
            )}
            <span className="font-medium text-[var(--text-main)]">不可变内核锁</span>
            <button type="button" className="ml-auto text-[10px] text-[var(--text-faint)] hover:text-[var(--text-main)]" onClick={() => void verifyKernel()}>
              重新校验
            </button>
          </div>
          <div className="mt-0.5 text-[var(--text-faint)]">
            {kernel
              ? kernel.ok
                ? kernel.manifestPresent
                  ? `已校验 ${kernel.checked} 个内核文件，全部一致${kernel.checkedAt ? ` · ${new Date(kernel.checkedAt).toLocaleTimeString()}` : ""}`
                  : kernel.detail || "未找到 kernel.lock.json（仅开发模式）"
                : `发现 ${kernel.tampered.length} 个内核文件被篡改：${kernel.tampered.map((t) => t.path).join("、")}`
              : "尚未校验"}
          </div>
        </div>
        <div
          className="rounded-[9px] border px-2.5 py-1.5 text-[10.5px] leading-snug"
          style={{
            borderColor: circuit.frozen ? "rgba(239,68,68,0.35)" : "var(--border)",
            background: circuit.frozen ? "rgba(239,68,68,0.08)" : "rgba(0,0,0,0.18)",
          }}
        >
          <div className="flex items-center gap-1.5">
            {circuit.frozen ? <ShieldAlert size={12.5} className="text-[#fca5a5]" /> : <CheckCircle2 size={12.5} className="text-[#86efac]" />}
            <span className="font-medium text-[var(--text-main)]">自修改熔断</span>
            <span className={`ml-auto mono text-[10px] ${circuit.frozen ? "text-[#fca5a5]" : "text-[var(--text-faint)]"}`}>
              {circuit.consecutiveFailures}/{circuit.threshold}
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[var(--text-faint)]">
            <span className="min-w-0 flex-1 truncate" title={circuit.lastError || ""}>
              {circuit.frozen
                ? `连续失败已冻结自修改${circuit.lastError ? `：${circuit.lastError}` : ""}`
                : circuit.lastError
                  ? `最近失败：${circuit.lastError}`
                  : "正常：连续 3 次自修改失败将自动冻结"}
            </span>
            {circuit.frozen && (
              <button type="button" className="btn btn-xs flex-shrink-0 !text-[#fca5a5]" onClick={() => void doResetCircuit()}>
                重置熔断
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="mt-2.5 flex items-center gap-1">
        {(
          [
            { id: "list", label: "已安装", icon: Puzzle },
            { id: "new", label: "新建 / 导入", icon: Plus },
            { id: "logs", label: "日志", icon: ScrollText },
            { id: "history", label: "快照与回滚", icon: History },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id);
                if (t.id === "logs") void refreshLogs();
                if (t.id === "history") void refreshHistory();
              }}
              className={`flex items-center gap-1 rounded-[8px] px-2 py-1 text-[11px] transition-colors ${
                tab === t.id ? "bg-[var(--accent-soft)] text-[var(--text-main)]" : "text-[var(--text-sub)] hover:bg-white/[0.05]"
              }`}
            >
              <Icon size={12} />
              {t.label}
            </button>
          );
        })}
        <input
          ref={fileRef}
          type="file"
          accept=".ts,.js,.tsx,.jsx,.json,.txt"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void doImportFile(f);
            e.target.value = "";
          }}
        />
        <button type="button" className="btn btn-ghost btn-xs ml-auto" onClick={() => fileRef.current?.click()}>
          <Upload size={12} />
          导入文件
        </button>
      </div>

      {error && (
        <div className="mt-2 flex items-start gap-1.5 rounded-[8px] px-2.5 py-1.5 text-[10.5px] leading-snug" style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.28)", color: "#fca5a5" }}>
          <ShieldAlert size={12} className="mt-[1px] flex-shrink-0" />
          <span className="selectable min-w-0 break-words">{error}</span>
        </div>
      )}

      {/* LIST */}
      {tab === "list" && (
        <div className="mt-2 space-y-1.5">
          {modsRoot && <div className="mono truncate text-[10px] text-[var(--text-faint)]" title={modsRoot}>目录：{modsRoot}</div>}
          {mods.length === 0 && (
            <div className="rounded-[9px] border border-dashed border-[var(--border)] px-3 py-4 text-center text-[11px] leading-relaxed text-[var(--text-faint)]">
              尚未安装任何 Mod。可在对话中让 Agent “写一个 mod 实现…”（调用 write_mod 自动校验、沙箱试运行并请求确认），
              或点击上方「新建 / 导入」手写一个。
            </div>
          )}
          {mods.map((m) => {
            const active = loadedIds.includes(m.id);
            const le = loadErrors[m.id];
            return (
              <div key={m.id} className="rounded-[9px] border border-[var(--border)] bg-black/20 px-2.5 py-2">
                <div className="flex items-center gap-2">
                  <Puzzle size={13} className={active ? "text-[#86efac]" : "text-[var(--text-faint)]"} />
                  <span className="min-w-0 truncate text-[11.5px] font-medium text-[var(--text-main)]">{m.name || m.id}</span>
                  <span className="mono flex-shrink-0 text-[10px] text-[var(--text-faint)]">{m.id}@{m.version || "1.0.0"}</span>
                  {active && <span className="chip chip-success !h-[17px] !px-1.5 !text-[9.5px]">活跃</span>}
                  {m.source === "agent" && <span className="chip !h-[17px] !px-1.5 !text-[9.5px]">Agent 自修改</span>}
                  <span className="ml-auto flex flex-shrink-0 items-center gap-1.5">
                    <Toggle checked={m.enabled} onChange={(v) => void doToggle(m.id, v)} title={m.enabled ? "点击禁用（热卸载）" : "点击启用（热加载）"} />
                    <button type="button" className="icon-btn !h-6 !w-6 hover:!text-[#fca5a5]" title="删除 Mod" onClick={() => void doRemove(m.id)}>
                      <Trash2 size={12.5} />
                    </button>
                  </span>
                </div>
                {m.description && <div className="mt-1 text-[10.5px] leading-snug text-[var(--text-sub)]">{m.description}</div>}
                {(m.error || le) && (
                  <div className="mt-1 flex items-start gap-1.5 text-[10.5px] leading-snug text-[#fca5a5]">
                    <XCircle size={12} className="mt-[1px] flex-shrink-0" />
                    <span className="min-w-0 break-words">{m.error || le}</span>
                  </div>
                )}
                <div className="mono mt-1 flex items-center gap-2 text-[10px] text-[var(--text-faint)]">
                  <span title={m.hash}>hash {String(m.hash || "").slice(0, 12)}</span>
                  <span>· {m.source || "user"}</span>
                  <span>· {m.updatedAt ? new Date(m.updatedAt).toLocaleString() : ""}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* NEW / IMPORT */}
      {tab === "new" && (
        <div className="mt-2 space-y-2">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-[10.5px] text-[var(--text-sub)]">Mod id（小写字母 / 数字 / 连字符）</span>
              <input className="input mono !py-1.5 !text-[11.5px]" value={id} onChange={(e) => setId(e.target.value.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+/, ""))} placeholder="my-mod" spellCheck={false} />
            </label>
            <label className="block">
              <span className="mb-1 block text-[10.5px] text-[var(--text-sub)]">描述（可选）</span>
              <input className="input !py-1.5 !text-[11.5px]" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="这个 Mod 做什么" />
            </label>
          </div>
          <label className="block">
            <span className="mb-1 block text-[10.5px] text-[var(--text-sub)]">register.ts（TypeScript / JavaScript，保存前自动做 AST 安全扫描与沙箱试运行）</span>
            <textarea className="textarea mono !text-[11px]" rows={11} value={code} onChange={(e) => setCode(e.target.value)} spellCheck={false} />
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" className="btn btn-sm" disabled={working !== null} onClick={() => void runCheck()}>
              <ShieldCheck size={13} />
              静态校验
            </button>
            <button type="button" className="btn btn-sm" disabled={working !== null} onClick={() => void runSandbox()}>
              <Play size={13} />
              沙箱试运行
            </button>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || working !== null} onClick={() => void doSave()}>
              {working === "save" ? <span className="spin h-3 w-3 rounded-full border-2 border-white/40 border-t-white" /> : <FileCode2 size={13} />}
              校验并保存启用
            </button>
          </div>
          {validation && (
            <div className="rounded-[9px] border border-[var(--border)] bg-black/20 px-2.5 py-2">
              <div className="mb-1 flex items-center gap-1.5 text-[10.5px]">
                {validation.ok ? <CheckCircle2 size={12.5} className="text-[#86efac]" /> : <XCircle size={12.5} className="text-[#fca5a5]" />}
                <span className="text-[var(--text-main)]">{validation.ok ? "静态校验通过" : "静态校验未通过"}</span>
                <span className="ml-auto text-[var(--text-faint)]">事件：{validation.events.join("、") || "无"}</span>
              </div>
              <div className="space-y-1">
                {validation.issues.length === 0 && <div className="text-[10.5px] text-[var(--text-faint)]">未发现风险项。</div>}
                {validation.issues.map((i, idx) => (
                  <IssueRow key={idx} i={i} />
                ))}
              </div>
            </div>
          )}
          {sandboxText && (
            <div
              className="rounded-[9px] border px-2.5 py-2 text-[10.5px] leading-snug"
              style={
                sandboxText.includes("通过")
                  ? { borderColor: "rgba(34,197,94,0.3)", background: "rgba(34,197,94,0.07)", color: "#86efac" }
                  : { borderColor: "rgba(239,68,68,0.3)", background: "rgba(239,68,68,0.07)", color: "#fca5a5" }
              }
            >
              {sandboxText}
            </div>
          )}
          <div className="text-[10px] leading-relaxed text-[var(--text-faint)]">
            安全边界：Mod 运行在隔离 iframe 沙箱（无 DOM / 网络 / Node 权限）；禁止 eval、动态 import、网络访问、读写系统路径与调用宿主命令；
            内核代码（src-tauri、src/kernel、审批门、沙箱）只读并由哈希锁定，Agent 与 Mod 均无法修改。
          </div>
        </div>
      )}

      {/* LOGS */}
      {tab === "logs" && (
        <div className="scroll mt-2 max-h-[220px] space-y-1 overflow-y-auto">
          {logs.length === 0 && <div className="py-3 text-center text-[11px] text-[var(--text-faint)]">暂无 Mod 日志</div>}
          {[...logs].reverse().map((l, idx) => (
            <div key={idx} className="rounded-[7px] border border-[var(--border)] bg-black/20 px-2 py-1 text-[10.5px]">
              <div className="flex items-center gap-1.5">
                <span
                  className="mono text-[10px]"
                  style={{ color: l.level === "error" ? "#fca5a5" : l.level === "warn" ? "#fcd34d" : "#93c5fd" }}
                >
                  {l.level}
                </span>
                {l.modId && <span className="mono text-[var(--text-main)]">{l.modId}</span>}
                <span className="mono text-[var(--text-faint)]">{l.event}</span>
                <span className="ml-auto text-[var(--text-faint)]">{l.at ? new Date(l.at).toLocaleTimeString() : ""}</span>
              </div>
              <div className="mt-0.5 break-words text-[var(--text-sub)]">{l.message}</div>
            </div>
          ))}
        </div>
      )}

      {/* HISTORY */}
      {tab === "history" && (
        <div className="mt-2">
          <div className="mb-1.5 flex items-center gap-2">
            <span className="min-w-0 flex-1 text-[10.5px] leading-snug text-[var(--text-faint)]">
              {gitAvailable
                ? "Mod 存放在用户级目录 %USERPROFILE%\\.chaos\\mods；每次保存 / 删除自动生成独立的 Git 快照，可撤销任意一次自修改。"
                : "未检测到可用的 Git，无法生成快照与回滚。"}
            </span>
            <button type="button" className="btn btn-sm flex-shrink-0" disabled={!gitAvailable || working !== null} onClick={() => void doRollback()}>
              {working === "rollback" ? <span className="spin h-3 w-3 rounded-full border-2 border-white/40 border-t-white" /> : <Undo2 size={13} />}
              撤销最近一次
            </button>
          </div>
          <div className="scroll max-h-[190px] space-y-1 overflow-y-auto">
            {(!history || history.entries.length === 0) && (
              <div className="py-3 text-center text-[11px] text-[var(--text-faint)]">{gitAvailable ? "暂无自修改快照" : "Git 不可用"}</div>
            )}
            {history?.entries.map((h) => (
              <div key={h.hash} className="flex items-center gap-2 rounded-[8px] border border-[var(--border)] bg-black/20 px-2 py-1.5 text-[10.5px]">
                <span className="mono flex-shrink-0 text-[var(--text-faint)]">{h.short}</span>
                <span className="min-w-0 flex-1 truncate text-[var(--text-main)]" title={h.subject}>{h.subject}</span>
                <span className="flex-shrink-0 text-[var(--text-faint)]">{h.at ? new Date(h.at).toLocaleString() : ""}</span>
                <button type="button" className="btn btn-ghost btn-xs flex-shrink-0" disabled={!gitAvailable || working !== null} title="生成反向提交，撤销这次快照的修改" onClick={() => void doRollback(h.hash)}>
                  撤销
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
