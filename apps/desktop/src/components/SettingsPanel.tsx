import { useEffect, useState } from "react";
import {
  Activity,
  ChevronDown,
  Database,
  Download,
  Eye,
  EyeOff,
  ExternalLink,
  FolderOpen,
  KeyRound,
  ListChecks,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  TriangleAlert,
  Wrench,
} from "lucide-react";
import { useApp } from "../stores/useApp";
import { api, CLOUD_SERVER_URL } from "../services/api";
import type { AppSettings, KernelProtection, ProviderSummary } from "../services/types";
import { statusMeta } from "./ProviderSelector";
import { ModsPanel } from "./ModsPanel";
import { cloudStatusMeta, formatTime } from "../services/format";

function Switch({ checked, onChange, disabled, title }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string }) {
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
      className="relative h-[20px] w-[36px] flex-shrink-0 rounded-full transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-40"
      style={{
        background: checked ? "linear-gradient(135deg,#4f8dff,#3b82f6)" : "rgba(255,255,255,0.1)",
        boxShadow: checked ? "0 0 0 3px rgba(59,130,246,0.16)" : "inset 0 0 0 1px rgba(255,255,255,0.08)",
      }}
    >
      <span
        className="absolute top-[3px] h-[14px] w-[14px] rounded-full bg-white shadow-sm transition-all duration-200"
        style={{ left: checked ? 19 : 3 }}
      />
    </button>
  );
}

const PROVIDER_BADGE: Record<string, { letter: string; grad: string }> = {
  deepseek: { letter: "D", grad: "linear-gradient(145deg,#3b82f6,#1d4ed8)" },
  codex: { letter: "C", grad: "linear-gradient(145deg,#10b981,#047857)" },
  dsh: { letter: "S", grad: "linear-gradient(145deg,#8b5cf6,#5b21b6)" },
  workbuddy: { letter: "W", grad: "linear-gradient(145deg,#f59e0b,#b45309)" },
};

function ProviderCard({ p }: { p: ProviderSummary }) {
  const saveProviderPatch = useApp((s) => s.saveProviderPatch);
  const setVaultKey = useApp((s) => s.setVaultKey);
  const clearVaultKey = useApp((s) => s.clearVaultKey);
  const checkHealth = useApp((s) => s.checkHealth);
  const settings = useApp((s) => s.settings);
  const updateSettings = useApp((s) => s.updateSettings);
  const [open, setOpen] = useState(p.id === "deepseek");
  const [baseUrl, setBaseUrl] = useState(p.baseUrl);
  const [defaultModel, setDefaultModel] = useState(p.defaultModel);
  const [customModels, setCustomModels] = useState(p.customModels.join(", "));
  const [priority, setPriority] = useState(String(p.priority));
  const [keyInput, setKeyInput] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    setBaseUrl(p.baseUrl);
    setDefaultModel(p.defaultModel);
    setCustomModels(p.customModels.join(", "));
    setPriority(String(p.priority));
  }, [p.baseUrl, p.defaultModel, p.priority, p.customModels]);

  const meta = statusMeta(p.status);
  const isBuiltin = p.keySource === "builtin";
  const badge =
    p.id === "deepseek" && isBuiltin
      ? { letter: "AI", grad: "linear-gradient(145deg,#6366f1,#4338ca)" }
      : PROVIDER_BADGE[p.id] || { letter: p.name[0], grad: "linear-gradient(145deg,#3b82f6,#1e40af)" };
  const keyLabel = p.hasKey
    ? p.keySource === "vault"
      ? "已配置（加密 vault）"
      : p.keySource === "env"
        ? "已配置（环境变量 / .env）"
        : isBuiltin
          ? "已内置（免配置）"
          : "已配置"
    : "未配置";

  const save = async () => {
    setSaving(true);
    try {
      await saveProviderPatch({
        id: p.id,
        priority: Number(priority) || p.priority,
        baseUrl: baseUrl.trim(),
        defaultModel: defaultModel.trim(),
        customModels: customModels
          .split(/[,\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
      });
      if (keyInput.trim()) {
        await setVaultKey(p.id, keyInput.trim());
        setKeyInput("");
        setShowKey(false);
      }
    } finally {
      setSaving(false);
    }
  };

  const runCheck = async () => {
    setChecking(true);
    try {
      await checkHealth(p.id);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="card overflow-hidden" style={{ borderColor: p.status === "ready" ? "rgba(59,130,246,0.22)" : "var(--border)" }}>
      <div className="flex items-center gap-2.5 px-2.5 py-2.5">
        <span className="flex h-[30px] w-[30px] flex-shrink-0 items-center justify-center rounded-[9px] text-[13px] font-bold text-white" style={{ background: badge.grad, boxShadow: "inset 0 1px 0 rgba(255,255,255,0.25)" }}>
          {badge.letter}
        </span>
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen((v) => !v)}>
          <span className="flex items-center gap-1.5">
            <span className="text-[12.5px] font-semibold text-[var(--text-main)]">{p.name}</span>
            <span className={`chip !h-[18px] !px-1.5 !text-[10px] ${meta.chip || "!text-[var(--text-faint)]"}`}>
              <span className={`dot !h-[5px] !w-[5px] ${meta.dot || "bg-white/25"}`} />
              {meta.text}
            </span>
          </span>
          <span className="mono mt-0.5 block truncate text-[10.5px] text-[var(--text-faint)]">{p.defaultModel || p.kind}</span>
        </button>
        <Switch checked={p.enabled} onChange={(v) => void saveProviderPatch({ id: p.id, enabled: v })} title={p.enabled ? "点击禁用该 Provider" : "点击启用该 Provider"} />
        <button type="button" className="icon-btn !h-7 !w-7" title={open ? "收起配置" : "展开配置"} onClick={() => setOpen((v) => !v)}>
          <ChevronDown size={15} className={`transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
        </button>
      </div>

      {open && (
        <div className="anim-fade border-t border-[var(--border)] px-2.5 pb-2.5 pt-2">
          <p className="mb-2 text-[11.5px] leading-relaxed text-[var(--text-sub)]">{p.description}</p>
          {p.status !== "ready" && p.reason && (
            <div className="mb-2 flex items-start gap-1.5 rounded-[9px] px-2.5 py-2 text-[11.5px] leading-snug" style={{ background: "var(--warning-soft)", border: "1px solid rgba(245,158,11,0.24)", color: "#fde68a" }}>
              <TriangleAlert size={13} className="mt-[1px] flex-shrink-0 text-[#fcd34d]" />
              <span>{p.reason}</span>
            </div>
          )}
          {p.riskNotice && (
            <div className="mb-2 flex items-start gap-1.5 rounded-[9px] px-2.5 py-2 text-[11.5px] leading-snug" style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.25)", color: "#fca5a5" }}>
              <TriangleAlert size={13} className="mt-[1px] flex-shrink-0" />
              <span>{p.riskNotice}</span>
            </div>
          )}
          {p.id === "workbuddy" && (
            <label className="mb-2 flex cursor-pointer items-start gap-2 rounded-[9px] border border-[var(--border)] bg-white/[0.025] px-2.5 py-2 text-[11.5px] leading-snug text-[var(--text-sub)]">
              <input
                type="checkbox"
                className="mt-[3px] accent-[var(--accent)]"
                checked={settings.workbuddyConsent}
                onChange={(e) => void updateSettings({ workbuddyConsent: e.target.checked })}
              />
              <span>我已知晓风险并授权桥接 WorkBuddy（可随时关闭，关闭后立即禁用）</span>
            </label>
          )}

          <div className="grid grid-cols-2 gap-2">
            <label className="col-span-2 block">
              <span className="mb-1 block text-[11px] text-[var(--text-sub)]">{p.id === "dsh" || p.id === "workbuddy" ? "本地桥接 Base URL" : "Base URL"}</span>
              <input className="input mono !text-[11.5px]" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={p.id === "deepseek" ? "https://api.deepseek.com/v1" : "https://… 或 http://127.0.0.1:…/v1"} spellCheck={false} />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-[var(--text-sub)]">默认模型</span>
              <input className="input mono !text-[11.5px]" value={defaultModel} onChange={(e) => setDefaultModel(e.target.value)} placeholder="例如 deepseek-chat" spellCheck={false} />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-[var(--text-sub)]">优先级（越小越优先）</span>
              <input className="input mono !text-[11.5px]" value={priority} onChange={(e) => setPriority(e.target.value.replace(/[^0-9]/g, ""))} placeholder="1" inputMode="numeric" />
            </label>
            <label className="col-span-2 block">
              <span className="mb-1 block text-[11px] text-[var(--text-sub)]">自定义模型（逗号分隔，追加到模型列表）</span>
              <input className="input mono !text-[11.5px]" value={customModels} onChange={(e) => setCustomModels(e.target.value)} placeholder="例如 deepseek-coder, my-model" spellCheck={false} />
            </label>
          </div>

          <div className="mt-2.5 rounded-[10px] border border-[var(--border)] bg-black/20 p-2">
            <div className="mb-1.5 flex items-center gap-1.5">
              <KeyRound size={13} className={p.hasKey ? "text-[#86efac]" : "text-[#fcd34d]"} />
              <span className="text-[11.5px] font-medium text-[var(--text-main)]">API Key</span>
              <span className={`ml-auto text-[11px] ${p.hasKey ? "text-[#86efac]" : "text-[var(--text-faint)]"}`}>{keyLabel}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="relative min-w-0 flex-1">
                <input
                  type={showKey ? "text" : "password"}
                  className="input mono !py-1.5 !pr-8 !text-[11.5px]"
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder={
                    isBuiltin
                      ? "已启用内置 API；输入自己的 Key 可覆盖"
                      : p.hasKey
                        ? "输入新密钥可覆盖（不回显旧值）"
                        : "粘贴 API Key（仅提交给后端）"
                  }
                  autoComplete="off"
                  spellCheck={false}
                />
                <button type="button" className="absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-1 text-[var(--text-faint)] hover:text-[var(--text-main)]" title={showKey ? "隐藏输入" : "显示输入"} onClick={() => setShowKey((v) => !v)}>
                  {showKey ? <EyeOff size={13} /> : <Eye size={13} />}
                </button>
              </div>
              {p.keySource === "vault" && (
                <button type="button" className="btn btn-ghost btn-xs !h-[30px] hover:!text-[#fca5a5]" title="清除已保存的密钥（清除后回到内置默认 API，如有）" onClick={() => void clearVaultKey(p.id)}>
                  <Trash2 size={12.5} />
                  清除
                </button>
              )}
            </div>
            <div className="mt-1.5 text-[10.5px] leading-snug text-[var(--text-faint)]">
              {isBuiltin
                ? "当前使用应用内置默认 API，开箱即用；填写自己的 Key 后由后端 AES-256-GCM 加密写入 .chaos/vault 并覆盖内置通道，界面与日志永不回显明文。"
                : "密钥通过 Rust 后端 AES-256-GCM 加密后写入 .chaos/vault，界面与日志永不回显明文；未填写时使用内置默认 API（如有）。"}
            </div>
          </div>

          <div className="mt-2.5 flex items-center gap-2">
            <button type="button" className="btn btn-primary btn-sm flex-1" disabled={saving} onClick={() => void save()}>
              {saving ? <span className="h-3 w-3 rounded-full border-2 border-white/40 border-t-white spin" /> : <Save size={13.5} />}
              保存配置{keyInput.trim() ? "与密钥" : ""}
            </button>
            <button type="button" className="btn btn-sm" disabled={checking} onClick={() => void runCheck()} title="执行健康检查">
              <Activity size={13.5} className={checking ? "spin" : ""} />
              健康检查
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function SettingsPanel() {
  const providers = useApp((s) => s.providers);
  const settings = useApp((s) => s.settings);
  // v0.1.12：Build / Goal + 完全权限时工作区沙箱解除（Ask / Plan 始终保留）。
  const sandboxLifted = !!settings.fullAccess && (settings.chatMode === "build" || settings.chatMode === "goal");
  const updateSettings = useApp((s) => s.updateSettings);
  const exportLogs = useApp((s) => s.exportLogs);
  const clearCache = useApp((s) => s.clearCache);
  const audits = useApp((s) => s.audits);
  const refreshAudits = useApp((s) => s.refreshAudits);
  const chaosPaths = useApp((s) => s.chaosPaths);
  const toast = useApp((s) => s.toast);
  const appVersion = useApp((s) => s.appVersion);
  const updateInfo = useApp((s) => s.updateInfo);
  const updateChecking = useApp((s) => s.updateChecking);
  const updateInstalling = useApp((s) => s.updateInstalling);
  const updateStage = useApp((s) => s.updateStage);
  const updatePercent = useApp((s) => s.updatePercent);
  const updateError = useApp((s) => s.updateError);
  const checkUpdate = useApp((s) => s.checkUpdate);
  const setUpdateModalOpen = useApp((s) => s.setUpdateModalOpen);
  const openUpdateUrl = useApp((s) => s.openUpdateUrl);
  const startUpdateInstall = useApp((s) => s.startUpdateInstall);
  const account = useApp((s) => s.account);
  const syncState = useApp((s) => s.syncState);
  const setAccountModalOpen = useApp((s) => s.setAccountModalOpen);
  const syncNow = useApp((s) => s.syncNow);
  const syncBusy = useApp((s) => s.syncBusy);
  const [whitelist, setWhitelist] = useState(settings.commandWhitelist.join("\n"));
  const [showAudits, setShowAudits] = useState(false);
  const [protection, setProtection] = useState<KernelProtection | null>(null);
  const [protBusy, setProtBusy] = useState(false);

  useEffect(() => {
    setWhitelist(settings.commandWhitelist.join("\n"));
  }, [settings.commandWhitelist]);

  // v0.1.10：内核级隐私保护 / 内核防篡改保护（.chaos 根目录锁定）状态
  useEffect(() => {
    let alive = true;
    void api
      .kernelProtectionStatus()
      .then((p) => {
        if (alive) setProtection(p);
      })
      .catch(() => {
        /* ignore */
      });
    return () => {
      alive = false;
    };
  }, [settings.kernelAntiTamper, settings.kernelPrivacy]);

  const toggleProtection = async (patch: Partial<AppSettings>) => {
    setProtBusy(true);
    try {
      await updateSettings(patch);
      let latest: KernelProtection | null = null;
      try {
        latest = await api.kernelProtectionStatus();
        setProtection(latest);
      } catch {
        /* ignore */
      }
      if (patch.kernelAntiTamper === true && latest?.locked) {
        toast("success", "内核防篡改保护已开启", "已锁定 .chaos 根目录（断开权限继承、目录只读、移除其他主体权限），并每 3 秒持续校验。");
      } else if (patch.kernelAntiTamper === false && latest && !latest.antiTamper) {
        toast("success", "内核防篡改保护已关闭", "已恢复 .chaos 根目录的权限继承与可写状态。");
      }
    } finally {
      setProtBusy(false);
    }
  };

  const saveWhitelist = async () => {
    const list = whitelist
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    await updateSettings({ commandWhitelist: list });
    toast("success", "命令白名单已保存", `共 ${list.length} 条前缀规则`);
  };

  const openChaos = async (which: string) => {
    try {
      await api.chaosOpenDir(which);
    } catch (e) {
      toast("error", "无法打开目录", String(e));
    }
  };

  return (
    <div className="scroll min-h-0 flex-1 overflow-y-auto px-3 py-3">
      {/* Providers */}
      <div className="mb-2 flex items-center gap-2">
        <Sparkles size={13.5} className="text-[var(--accent-bright)]" />
        <span className="section-label">Provider 配置</span>
        <span className="ml-auto text-[10.5px] text-[var(--text-faint)]">密钥仅写入后端 vault</span>
      </div>
      <div className="space-y-2">
        {[...providers]
          .sort((a, b) => a.priority - b.priority)
          .map((p) => (
            <ProviderCard key={p.id} p={p} />
          ))}
      </div>

      {/* Mode & security */}
      <div className="mb-2 mt-4 flex items-center gap-2">
        <ShieldCheck size={13.5} className="text-[#86efac]" />
        <span className="section-label">模式与安全</span>
      </div>
      <div className="card p-2.5">
        <div className="mb-1.5 flex items-center gap-2 text-[11.5px] font-medium text-[var(--text-main)]">
          对话模式
          <span className="ml-auto text-[10.5px] font-normal text-[var(--text-faint)]">Ask / Build / Plan / Goal</span>
        </div>
        <div className="seg w-full">
          {(
            [
              { v: "ask", label: "Ask", hint: "只读问答，不改文件" },
              { v: "build", label: "Build", hint: "可调用工具，写入与命令需审批" },
              { v: "plan", label: "Plan", hint: "先给计划，不直接改文件" },
              { v: "goal", label: "Goal", hint: "自主多步执行，关键操作仍需审批" },
            ] as const
          ).map((o) => (
            <button key={o.v} type="button" title={o.hint} className={`seg-item flex-1 justify-center ${settings.chatMode === o.v ? "active" : ""}`} onClick={() => void updateSettings({ chatMode: o.v })}>
              {o.label}
            </button>
          ))}
        </div>
        <div className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-faint)]">
          {settings.chatMode === "ask"
            ? "Ask：只开放只读工具，禁止写入文件与执行命令，适合问答与代码解读。"
            : settings.chatMode === "plan"
              ? "Plan：只开放只读工具，Agent 先调研并输出分步实施计划，不直接改文件。"
              : settings.chatMode === "goal"
                ? "Goal：围绕目标自主多步执行，不限制工具调用轮次；写入文件与命令默认需审批（开启完全权限后直接执行并解除工作区沙箱）。"
                : "Build：可调用全部工具；写入文件、修改文件与运行命令默认需审批，开启完全权限后直接执行并解除工作区沙箱。"}
        </div>

        <div className="mt-1.5 rounded-[8px] border border-[var(--border)] bg-black/20 px-2.5 py-1.5 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
          当前生效审批策略：<span className="mono text-[var(--text-sub)]">{settings.approvalMode}</span>
          （Ask / Plan 强制只读并保留沙箱；Build / Goal {settings.fullAccess ? "完全权限：无需任何审批，直接执行，且工作区沙箱已解除" : "强制审批，不允许自动放行写入与命令，工作区沙箱保持启用"}）。
        </div>

        <div className="my-2.5 h-px bg-[var(--border)]" />

        {/* Full access */}
        <label className="flex cursor-pointer items-start gap-2">
          <input
            type="checkbox"
            className="mt-[3px] accent-[var(--accent)]"
            checked={!!settings.fullAccess}
            disabled={settings.chatMode === "ask" || settings.chatMode === "plan"}
            onChange={(e) => void updateSettings({ fullAccess: e.target.checked })}
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-main)]">
              <ShieldAlert size={13} className={settings.fullAccess ? "text-[#fca5a5]" : "text-[var(--text-faint)]"} />
              完全权限（Full Access）
              {settings.fullAccess && <span className="chip chip-danger !h-[17px] !px-1.5 !text-[9.5px]">已开启</span>}
            </span>
            <span className="mt-0.5 block text-[10.5px] leading-relaxed text-[var(--text-faint)]">
              开启后 Build / Goal 下的写入文件、修改、批量修改、删除文件、运行命令与写入 Mod 全部直接执行，不再弹出任何审批卡片；
              <span className="text-[#fca5a5]">同时解除工作区路径沙箱</span>：文件工具可读写工作区之外的任意路径，run_command 的 cwd 可指向任意已存在目录。
              <span className="mt-0.5 block">
                内核只读保护（<span className="mono">.chaos</span>、<span className="mono">kernel.lock.json</span> 与不可变内核文件）、Mod iframe 沙箱、内核级隐私保护与内核防篡改保护仍然强制生效。Ask / Plan 始终只读且保留沙箱，无法开启。
              </span>
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={!!settings.fullAccess}
            disabled={settings.chatMode === "ask" || settings.chatMode === "plan"}
            title={settings.chatMode === "ask" || settings.chatMode === "plan" ? "Ask / Plan 为只读模式，切到 Build 或 Goal 后可开启" : "切换完全权限"}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void updateSettings({ fullAccess: !settings.fullAccess });
            }}
            className="relative mt-0.5 h-[20px] w-[36px] flex-shrink-0 rounded-full transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-40"
            style={{
              background: settings.fullAccess ? "linear-gradient(135deg,#ef4444,#dc2626)" : "rgba(255,255,255,0.1)",
              boxShadow: settings.fullAccess ? "0 0 0 3px rgba(239,68,68,0.16)" : "inset 0 0 0 1px rgba(255,255,255,0.08)",
            }}
          >
            <span className="absolute top-[3px] h-[14px] w-[14px] rounded-full bg-white shadow-sm transition-all duration-200" style={{ left: settings.fullAccess ? 19 : 3 }} />
          </button>
        </label>

        <div className="my-2 h-px bg-[var(--border)]" />

        {/* Self-modify auto apply */}
        <label className="flex cursor-pointer items-start gap-2">
          <input
            type="checkbox"
            className="mt-[3px] accent-[var(--accent)]"
            checked={!!settings.selfModifyAutoApply}
            onChange={(e) => void updateSettings({ selfModifyAutoApply: e.target.checked })}
          />
          <span className="min-w-0 flex-1">
            <span className="block text-[11.5px] font-medium text-[var(--text-main)]">自修改自动应用（Mods）</span>
            <span className="mt-0.5 block text-[10.5px] leading-relaxed text-[var(--text-faint)]">
              关闭时 Agent 通过 write_mod 写出的 Mod 在通过静态校验与沙箱试运行后仍需你确认才安装；开启后校验通过即自动安装并热加载。
              完全权限下写 Mod 同样直接生效。不可变内核与安全扫描不可关闭。
            </span>
          </span>
        </label>

        <div className="my-2.5 h-px bg-[var(--border)]" />

        {/* v0.1.10: 内核级隐私保护 + 内核防篡改保护（锁定 .chaos 根目录） */}
        <div className="space-y-2.5">
          <div className="flex items-start gap-2">
            <ShieldCheck size={14} className={settings.kernelPrivacy ? "mt-0.5 flex-shrink-0 text-[#86efac]" : "mt-0.5 flex-shrink-0 text-[var(--text-faint)]"} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-main)]">
                内核级隐私保护
                {settings.kernelPrivacy && <span className="chip chip-success !h-[17px] !px-1.5 !text-[9.5px]">已开启</span>}
              </span>
              <span className="mt-0.5 block text-[10.5px] leading-relaxed text-[var(--text-faint)]">
                开启后内核在消息离开本机前统一脱敏：发往模型服务商的对话与工具内容、日志与审计输出中的 API Key / 私钥 / Bearer 令牌 / 密码字段 / 邮箱 / 手机号 / 身份证号 / 银行卡号 / 本地用户名路径（<span className="mono">C://Users//&lt;name&gt;</span>）会被替换为掩码。
                本地数据库原文、vault 与云端同步数据不经过该出口，不受影响。
              </span>
            </span>
            <Switch checked={!!settings.kernelPrivacy} disabled={protBusy} onChange={(v) => void toggleProtection({ kernelPrivacy: v })} title="切换内核级隐私保护" />
          </div>

          <div className="flex items-start gap-2">
            <ShieldCheck size={14} className={protection?.locked ? "mt-0.5 flex-shrink-0 text-[#86efac]" : "mt-0.5 flex-shrink-0 text-[var(--text-faint)]"} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-main)]">
                内核防篡改保护
                {protection?.locked && <span className="chip chip-success !h-[17px] !px-1.5 !text-[9.5px]">已锁定 .chaos</span>}
              </span>
              <span className="mt-0.5 block text-[10.5px] leading-relaxed text-[var(--text-faint)]">
                开启后立即锁定 <span className="mono">%USERPROFILE%\.chaos</span> 根目录：断开权限继承并仅保留当前用户 / SYSTEM / Administrators 完全控制，移除 Everyone / Users 等其他主体权限，目录设为只读并写入受保护的锁定标记（绑定 <span className="mono">kernel.lock.json</span> 摘要）。
                启动时与运行期间每 3 秒持续校验，锁定被解除、标记被改或权限继承被恢复都会触发内核完整性拦截或自动重新上锁。
              </span>
              <span className="mono mt-1 block break-all text-[10px] text-[var(--text-faint)]">
                {protection ? protection.detail : "正在读取锁定状态…"}
                {protection && <span>（{protection.root}）</span>}
              </span>
            </span>
            <Switch checked={!!settings.kernelAntiTamper} disabled={protBusy} onChange={(v) => void toggleProtection({ kernelAntiTamper: v })} title="切换内核防篡改保护（锁定 .chaos 根目录）" />
          </div>
        </div>

        <div className="my-2.5 h-px bg-[var(--border)]" />

        <div className="flex items-start gap-2">
          <ShieldCheck size={15} className={`mt-0.5 flex-shrink-0 ${sandboxLifted ? "text-[#fca5a5]" : "text-[#86efac]"}`} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-[11.5px] font-medium text-[var(--text-main)]">工作区沙箱限制</span>
              {sandboxLifted ? (
                <span className="chip chip-danger !h-[18px] !px-1.5 !text-[10px]">已解除（完全权限）</span>
              ) : (
                <span className="chip chip-success !h-[18px] !px-1.5 !text-[10px]">强制启用</span>
              )}
            </div>
            <div className="mt-1 text-[11px] leading-relaxed text-[var(--text-faint)]">
              {sandboxLifted
                ? "完全权限已开启：工作区路径沙箱已解除，文件工具与命令可访问工作区之外任意路径（含 ../ 越界与工作区外绝对路径）；内核文件与 .chaos 写保护、Mod 沙箱、隐私与防篡改保护不受影响。关闭完全权限或切换到 Ask / Plan 后自动恢复沙箱。"
                : "所有文件读写与命令工作目录均限定在当前工作区内；后端校验路径规范化结果，拒绝 ../ 越界、符号链接逃逸与工作区外绝对路径。开启完全权限（Build / Goal）可解除此限制。"}
            </div>
          </div>
        </div>

        <div className="my-2.5 h-px bg-[var(--border)]" />

        <div className="mb-1.5 flex items-center gap-1.5">
          <ListChecks size={13.5} className="text-[var(--accent-bright)]" />
          <span className="text-[11.5px] font-medium text-[var(--text-main)]">命令白名单</span>
          <span className="ml-auto text-[10.5px] text-[var(--text-faint)]">每行一条前缀</span>
        </div>
        <textarea className="textarea mono !text-[11.5px]" rows={5} value={whitelist} onChange={(e) => setWhitelist(e.target.value)} spellCheck={false} placeholder={"git status\ngit diff\nnpm run"} />
        <div className="mt-1.5 flex items-center gap-2">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveWhitelist()}>
            <Save size={13.5} />
            保存白名单
          </button>
          <span className="text-[10.5px] leading-snug text-[var(--text-faint)]">匹配前缀的命令在审批模式下自动批准执行（仍记录审计日志）</span>
        </div>
      </div>

      {/* Account & sync */}
      <div className="mb-2 mt-4 flex items-center gap-2">
        <ShieldCheck size={13.5} className="text-[var(--accent-bright)]" />
        <span className="section-label">账号与云同步</span>
      </div>
      {(() => {
        const loggedIn = !!account?.loggedIn;
        const effectiveStatus = syncBusy ? "syncing" : !loggedIn ? "logged_out" : (syncState?.status ?? "synced");
        const meta = cloudStatusMeta(effectiveStatus);
        const conflictCount = syncState?.conflicts?.length || 0;
        const pendingOutbox = syncState?.pendingOutbox || 0;
        const cloudBase = syncState?.baseUrl || account?.baseUrl || CLOUD_SERVER_URL;
        const countEntries = Object.entries(syncState?.syncedCounts || {});
        return (
          <div className="card p-2.5">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] font-medium text-[var(--text-main)]">
                  {loggedIn ? `已登录：${account?.displayName || account?.email}` : "尚未登录（点击右侧登录或注册）"}
                </span>
                <span className="mono mt-0.5 block truncate text-[10.5px] text-[var(--text-faint)]" title="真实云同步服务器地址">
                  {cloudBase}
                </span>
              </span>
              <button type="button" className="btn btn-sm flex-shrink-0" onClick={() => setAccountModalOpen(true)}>
                <ExternalLink size={12.5} />
                {loggedIn ? "账号管理" : "登录 / 注册"}
              </button>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className={`${meta.chipClass} !h-[20px] !px-2 !text-[10px]`}>
                <span className={`dot !h-[5px] !w-[5px] ${meta.dotClass}`} />
                {meta.label}
              </span>
              {loggedIn && (
                <span className="text-[10.5px] text-[var(--text-faint)]">
                  {syncState?.revision ? `云端修订 r${syncState.revision}` : `设备 ${syncState?.deviceName || account?.deviceName || "—"}`}
                </span>
              )}
              <button
                type="button"
                className="btn btn-primary btn-sm ml-auto !h-[26px]"
                disabled={!loggedIn || syncBusy}
                onClick={() => void syncNow()}
                title={loggedIn ? "立即推送本地改动并拉取云端变更（真实请求服务器）" : "请先登录"}
              >
                <RefreshCw size={12} className={syncBusy ? "spin" : ""} />
                立即同步
              </button>
            </div>

            {loggedIn && (
              <>
                <div className="mt-2 grid grid-cols-3 gap-1.5 text-[10.5px]">
                  <div className="rounded-[8px] border border-[var(--border)] bg-black/20 px-2 py-1.5">
                    <div className="text-[var(--text-faint)]">待同步</div>
                    <div className={`mono mt-0.5 ${pendingOutbox > 0 ? "text-[#fcd34d]" : "text-[var(--text-main)]"}`}>{pendingOutbox} 项</div>
                  </div>
                  <div className="rounded-[8px] border border-[var(--border)] bg-black/20 px-2 py-1.5">
                    <div className="text-[var(--text-faint)]">冲突</div>
                    <div className={`mono mt-0.5 ${conflictCount > 0 ? "text-[#fca5a5]" : "text-[var(--text-main)]"}`}>{conflictCount} 项</div>
                  </div>
                  <div className="rounded-[8px] border border-[var(--border)] bg-black/20 px-2 py-1.5">
                    <div className="text-[var(--text-faint)]">上次同步</div>
                    <div className="mono mt-0.5 truncate text-[var(--text-main)]">{syncState?.lastSyncAt ? formatTime(syncState.lastSyncAt) : "尚未同步"}</div>
                  </div>
                </div>
                {countEntries.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {countEntries.map(([k, v]) => (
                      <span key={k} className="rounded-full border border-[var(--border)] bg-white/[0.03] px-1.5 py-[1px] text-[9.5px] text-[var(--text-sub)]">
                        {k} <span className="mono text-[var(--text-main)]">{v}</span>
                      </span>
                    ))}
                  </div>
                )}
                {syncState?.lastError && (
                  <div className="mt-1.5 flex items-start gap-1.5 rounded-[8px] px-2 py-1.5 text-[10.5px] leading-snug" style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.24)", color: "#fca5a5" }}>
                    <TriangleAlert size={12} className="mt-[1px] flex-shrink-0" />
                    <span className="break-all">{effectiveStatus === "offline" ? `当前离线：${syncState.lastError}（本地改动已进入离线队列，联网后自动补同步）` : syncState.lastError}</span>
                  </div>
                )}
                {conflictCount > 0 && (
                  <div className="mt-1.5 flex items-start gap-1.5 rounded-[8px] px-2 py-1.5 text-[10.5px] leading-snug" style={{ background: "rgba(245,158,11,0.08)", border: "1px solid rgba(245,158,11,0.24)", color: "#fde68a" }}>
                    <TriangleAlert size={12} className="mt-[1px] flex-shrink-0" />
                    <span>
                      存在 {conflictCount} 个同步冲突，点击“账号管理”选择保留本地 / 保留云端 / 合并。
                    </span>
                  </div>
                )}
                {syncState?.lastResult && !syncState?.lastError && (
                  <div className="mt-1.5 text-[10.5px] leading-snug text-[var(--text-faint)]">{syncState.lastResult}</div>
                )}
              </>
            )}

            <div className="mt-2 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
              同步范围（12 类全量应用数据）：projects / threads / messages / tool_calls / todos / plans / tasks / knowledge_notes / automations / settings（全部设置）/ provider_metadata（元数据）/ checkpoints（元数据）。
              数据变更后 5 秒防抖自动推送；已登录时每 10 秒后台自动拉取其他设备的修改并刷新界面；删除 .chaos 或换新设备后登录同一账号，无需点击，自动全量恢复并打开最近的工作区与会话。
              账号与云端数据持久保存（退出登录、删 .chaos、重装均不丢失），只有“删除云端账号”才会清除。
              API Key、vault、.env、签名私钥、代码工作区文件永不上云。
            </div>
          </div>
        );
      })()}

      {/* Maintenance */}
      <div className="mb-2 mt-4 flex items-center gap-2">
        <Wrench size={13.5} className="text-[#fcd34d]" />
        <span className="section-label">数据与维护</span>
      </div>
      <div className="card p-2.5">
        <div className="mb-2 rounded-[9px] border border-[var(--border)] bg-black/25 px-2.5 py-2">
          <div className="mb-1 flex items-center gap-1.5 text-[11px] text-[var(--text-sub)]">
            <Database size={12.5} />
            .chaos 配置目录
          </div>
          <div className="mono selectable break-all text-[11px] leading-relaxed text-[var(--text-main)]">{chaosPaths?.root || "加载中…"}</div>
          {chaosPaths && (
            <div className="mt-1 text-[10.5px] text-[var(--text-faint)]">
              config.json · providers.json · projects.json · cloud/（加密会话与同步状态）· mods/ · vault/ · logs/ · sessions/ · cache/ · exports/
            </div>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className="btn btn-sm" onClick={() => void openChaos("root")}>
            <FolderOpen size={13.5} />
            打开 .chaos 目录
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void openChaos("vault")}>
            <KeyRound size={13.5} />
            打开 vault 目录
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void exportLogs()}>
            <Download size={13.5} />
            导出脱敏日志
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void clearCache()}>
            <Trash2 size={13.5} />
            清理缓存
          </button>
        </div>

        <div className="my-2.5 h-px bg-[var(--border)]" />
        <button
          type="button"
          className="flex w-full items-center gap-1.5 text-left text-[11.5px] font-medium text-[var(--text-main)]"
          onClick={() => {
            const next = !showAudits;
            setShowAudits(next);
            if (next) void refreshAudits();
          }}
        >
          <ShieldCheck size={13.5} className="text-[var(--accent-bright)]" />
          审计日志
          <span className="chip !h-[18px] !px-1.5 !text-[10px]">{audits.length}</span>
          <span className="ml-auto flex items-center gap-1 text-[10.5px] font-normal text-[var(--text-faint)]">
            {showAudits ? "收起" : "展开"}
            <RefreshCw size={11.5} className={showAudits ? "spin-slow" : ""} />
          </span>
        </button>
        {showAudits && (
          <div className="scroll anim-fade mt-2 max-h-[190px] space-y-1 overflow-y-auto">
            {audits.length === 0 && <div className="py-2 text-center text-[11px] text-[var(--text-faint)]">暂无审计记录</div>}
            {audits.slice(0, 30).map((a) => (
              <div key={a.id} className="rounded-[8px] border border-[var(--border)] bg-black/20 px-2 py-1.5 text-[10.5px]">
                <div className="flex items-center gap-1.5">
                  <span className="mono text-[#93c5fd]">{a.action}</span>
                  <span className={`chip !h-[16px] !px-1 !text-[9.5px] ${a.result === "ok" || a.result === "approved" ? "chip-success" : a.result === "rejected" || a.result === "error" ? "chip-danger" : ""}`}>{a.result}</span>
                  <span className="ml-auto text-[var(--text-faint)]">{formatTime(a.ts)}</span>
                </div>
                <div className="mono mt-0.5 truncate text-[var(--text-sub)]" title={a.target || ""}>
                  {a.actor} → {a.target || "—"}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Mods */}
      <div className="mb-2 mt-4 flex items-center gap-2">
        <Wrench size={13.5} className="text-[var(--accent-bright)]" />
        <span className="section-label">Mods</span>
        <span className="ml-auto text-[10.5px] text-[var(--text-faint)]">运行时自修改 · 强制安全边界</span>
      </div>
      <ModsPanel />

      {/* About & updates */}
      <div className="mb-2 mt-4 flex items-center gap-2">
        <RefreshCw size={13.5} className="text-[var(--accent-bright)]" />
        <span className="section-label">关于与更新</span>
      </div>
      <div className="card p-2.5">
        <div className="flex items-center gap-2">
          <span className="text-[12.5px] font-semibold text-[var(--text-main)]">
            Chaos X Code <span className="mono text-[11.5px] font-normal text-[var(--text-sub)]">v{appVersion}</span>
          </span>
          {updateInstalling ? (
            <span className="chip chip-accent !h-[18px] !px-1.5 !text-[10px]">
              {updateStage === "downloading"
                ? `下载中 ${Math.round(updatePercent)}%`
                : updateStage === "verifying"
                  ? "校验中…"
                  : updateStage === "downloaded"
                    ? "待安装"
                    : updateStage === "installing"
                      ? "安装中…"
                      : updateStage === "relaunching"
                        ? "待重启…"
                        : "更新中…"}
            </span>
          ) : updateInfo?.hasUpdate ? (
            <span className="chip chip-success !h-[18px] !px-1.5 !text-[10px]">发现新版本 v{updateInfo.latestVersion}</span>
          ) : updateInfo ? (
            <span className="chip !h-[18px] !px-1.5 !text-[10px] !text-[#86efac]">已是最新</span>
          ) : null}
          <button
            type="button"
            className="btn btn-sm ml-auto"
            disabled={updateChecking || updateInstalling}
            onClick={() => {
              setUpdateModalOpen(true);
              void checkUpdate({ silent: true });
            }}
            title="从 GitHub Releases 检查新版本（应用内下载、静默安装、自动重启）"
          >
            <RefreshCw size={13} className={updateChecking || updateInstalling ? "spin" : ""} />
            {updateInstalling
              ? updateStage === "downloading"
                ? `下载中 ${Math.round(updatePercent)}%`
                : "更新中…"
              : updateChecking
                ? "检查中…"
                : "检查更新"}
          </button>
        </div>
        <div className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-faint)]">
          {updateInstalling
            ? "应用内后台下载并校验签名与 SHA-256，随后静默安装并自动重启进入新版本；安装向导不会弹出。"
            : updateInfo?.hasUpdate
              ? "发现新版本：点击下方按钮在应用内后台下载、校验与静默安装，完成后自动重启。"
              : updateInfo
                ? "当前已是最新版本。点击“检查更新”可重新请求 latest.json。"
                : "通过最新版 latest.json 检查更新（仓库 HHH201416/chaos-x-code）；安装包在应用内后台下载、校验与静默安装，完成后自动重启。"}
        </div>
        {updateError && (
          <div className="mt-1.5 flex items-start gap-1.5 rounded-[8px] px-2 py-1.5 text-[10.5px] leading-snug" style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.28)", color: "#fca5a5" }}>
            <TriangleAlert size={12} className="mt-[1px] flex-shrink-0" />
            <span>更新失败：{updateError}</span>
          </div>
        )}
        {updateInfo?.hasUpdate && !updateInstalling && (
          <button
            type="button"
            className="btn btn-primary btn-sm mt-2 w-full"
            onClick={() => {
              setUpdateModalOpen(true);
              void startUpdateInstall();
            }}
            title="自动下载安装包并后台静默安装，完成后自动重启应用"
          >
            <Download size={13} />
            安装更新到 v{updateInfo.latestVersion}（应用内下载 · 静默安装 · 自动重启）
          </button>
        )}
        <div className="mt-2 grid grid-cols-2 gap-2">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void openUpdateUrl("https://github.com/HHH201416/chaos-x-code/releases")}
          >
            <ExternalLink size={13} />
            GitHub Releases
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void openUpdateUrl("https://github.com/HHH201416/chaos-x-code")}
          >
            <ExternalLink size={13} />
            项目仓库
          </button>
        </div>
      </div>

      {chaosPaths && (
        <div className="mt-3 text-center text-[10.5px] text-[var(--text-faint)]">
          会话数据库 chaos.db · v{appVersion} · 遥测默认关闭
        </div>
      )}
    </div>
  );
}
