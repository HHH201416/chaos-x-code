import { useEffect, useState } from "react";
import { Activity, CheckCircle2, Eye, EyeOff, KeyRound, Settings2, ShieldAlert, Trash2, X } from "lucide-react";
import { useApp } from "../stores/useApp";
import { statusMeta } from "./ProviderSelector";
import { LogoMark } from "./Logo";

export function SettingsModal() {
  const open = useApp((s) => s.settingsModalOpen);
  const setOpen = useApp((s) => s.setSettingsModal);
  const providers = useApp((s) => s.providers);
  const settings = useApp((s) => s.settings);
  const setVaultKey = useApp((s) => s.setVaultKey);
  const clearVaultKey = useApp((s) => s.clearVaultKey);
  const checkHealth = useApp((s) => s.checkHealth);
  const updateSettings = useApp((s) => s.updateSettings);
  const setActiveTab = useApp((s) => s.setActiveTab);
  const openSettingsPage = useApp((s) => s.openSettingsPage);

  const [pid, setPid] = useState("deepseek");
  const [secret, setSecret] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!open) {
      setSecret("");
      setShow(false);
    }
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    if (open) window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open) return null;

  const p = providers.find((x) => x.id === pid) || providers[0];
  if (!p) return null;
  const meta = statusMeta(p.status);

  const saveKey = async () => {
    if (!secret.trim()) return;
    setBusy(true);
    try {
      const ok = await setVaultKey(p.id, secret.trim());
      if (ok) {
        setSecret("");
        setShow(false);
      }
    } finally {
      setBusy(false);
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
    <div
      className="anim-fade fixed inset-0 z-[80] flex items-center justify-center p-6"
      style={{ background: "rgba(3,6,12,0.62)", backdropFilter: "blur(6px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="panel anim-pop w-full max-w-[540px] !rounded-[16px]" style={{ boxShadow: "var(--shadow-pop)", background: "linear-gradient(180deg, rgba(23,32,50,0.99), rgba(14,20,33,0.99))" }}>
        <div className="panel-header !h-[52px]">
          <div className="flex items-center gap-2.5">
            <LogoMark size={24} />
            <div>
              <div className="text-[13.5px] font-semibold text-white">Provider 与密钥</div>
              <div className="text-[11px] text-[var(--text-faint)]">密钥仅提交给 Rust 后端加密保存，界面不回显已存明文</div>
            </div>
          </div>
          <button type="button" className="icon-btn" title="关闭" onClick={() => setOpen(false)}>
            <X size={17} />
          </button>
        </div>

        <div className="flex gap-1 border-b border-[var(--border)] px-3 py-2">
          {[...providers]
            .sort((a, b) => a.priority - b.priority)
            .map((x) => {
              const m = statusMeta(x.status);
              return (
                <button
                  key={x.id}
                  type="button"
                  onClick={() => {
                    setPid(x.id);
                    setSecret("");
                  }}
                  className={`flex flex-1 items-center justify-center gap-1.5 rounded-[9px] px-2 py-1.5 text-[12px] font-medium transition-colors ${
                    x.id === pid ? "bg-[var(--accent-soft)] text-white shadow-[inset_0_0_0_1px_rgba(59,130,246,0.32)]" : "text-[var(--text-sub)] hover:bg-white/[0.05] hover:text-[var(--text-main)]"
                  }`}
                >
                  <span className={`dot !h-[6px] !w-[6px] ${m.dot || "bg-white/25"}`} />
                  {x.name}
                </button>
              );
            })}
        </div>

        <div className="scroll max-h-[62vh] overflow-y-auto px-4 py-3.5">
          <div className="mb-2 flex items-center gap-2">
            <span className="text-[13px] font-semibold text-[var(--text-main)]">{p.name}</span>
            <span className={`chip !h-[20px] !text-[10.5px] ${meta.chip || "!text-[var(--text-faint)]"}`}>{meta.text}</span>
            <button type="button" className="btn btn-ghost btn-xs ml-auto" disabled={checking} onClick={() => void runCheck()}>
              <Activity size={12.5} className={checking ? "spin" : ""} />
              健康检查
            </button>
          </div>
          <p className="mb-2.5 text-[12px] leading-relaxed text-[var(--text-sub)]">{p.description}</p>

          {p.status !== "ready" && p.reason && (
            <div className="mb-2.5 flex items-start gap-2 rounded-[10px] px-3 py-2 text-[12px] leading-snug" style={{ background: "var(--warning-soft)", border: "1px solid rgba(245,158,11,0.26)", color: "#fde68a" }}>
              <ShieldAlert size={14} className="mt-[2px] flex-shrink-0 text-[#fcd34d]" />
              <span>{p.reason}</span>
            </div>
          )}
          {p.riskNotice && (
            <div className="mb-2.5 flex items-start gap-2 rounded-[10px] px-3 py-2 text-[12px] leading-snug" style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.26)", color: "#fca5a5" }}>
              <ShieldAlert size={14} className="mt-[2px] flex-shrink-0" />
              <span>{p.riskNotice}</span>
            </div>
          )}
          {p.id === "workbuddy" && (
            <label className="mb-2.5 flex cursor-pointer items-start gap-2 rounded-[10px] border border-[var(--border)] bg-white/[0.025] px-3 py-2 text-[12px] leading-snug text-[var(--text-sub)]">
              <input type="checkbox" className="mt-[3px] accent-[var(--accent)]" checked={settings.workbuddyConsent} onChange={(e) => void updateSettings({ workbuddyConsent: e.target.checked })} />
              <span>我已知晓非官方接口桥接的账号风险，并授权启用 WorkBuddy 桥接</span>
            </label>
          )}

          {p.kind !== "http" && (
            <div className="mb-2.5 flex items-center rounded-[10px] border border-[var(--border)] bg-black/25 px-3 py-2 text-[11.5px] text-[var(--text-sub)]">
              <span className="mr-2 text-[var(--text-faint)]">当前桥接 / 接口地址</span>
              <span className="mono truncate text-[var(--text-main)]">{p.baseUrl || "未配置"}</span>
              <button
                type="button"
                className="btn btn-ghost btn-xs ml-auto flex-shrink-0 !text-[#93c5fd]"
                onClick={() => {
                  setOpen(false);
                  openSettingsPage("models");
                }}
              >
                修改
              </button>
            </div>
          )}

          <div className="rounded-[11px] border border-[var(--border)] bg-black/25 p-3">
            <div className="mb-2 flex items-center gap-2">
              <KeyRound size={14} className={p.hasKey ? "text-[#86efac]" : "text-[#fcd34d]"} />
              <span className="text-[12px] font-medium text-[var(--text-main)]">API Key</span>
              <span className={`ml-auto flex items-center gap-1 text-[11.5px] ${p.hasKey ? "text-[#86efac]" : "text-[var(--text-faint)]"}`}>
                {p.hasKey && <CheckCircle2 size={12.5} />}
                {p.hasKey
                  ? p.keySource === "vault"
                    ? "已配置（加密 vault）"
                    : p.keySource === "env"
                      ? "已配置（环境变量 / .env）"
                      : p.keySource === "builtin"
                        ? "已内置（免配置）"
                        : "已配置"
                  : "未配置"}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <input
                  type={show ? "text" : "password"}
                  className="input mono !py-2 !pr-9 !text-[12px]"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void saveKey();
                  }}
                  placeholder={
                    p.keySource === "builtin"
                      ? "已启用内置 API；输入自己的 Key 可覆盖"
                      : p.hasKey
                        ? "输入新密钥可覆盖（不回显旧值）"
                        : "粘贴 API Key…"
                  }
                  autoComplete="off"
                  spellCheck={false}
                />
                <button type="button" className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-[var(--text-faint)] hover:text-white" title={show ? "隐藏输入" : "显示输入"} onClick={() => setShow((v) => !v)}>
                  {show ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
              {p.keySource === "vault" && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm hover:!text-[#fca5a5]"
                  title="清除已保存的密钥（清除后回到内置默认 API，如有）"
                  onClick={() => void clearVaultKey(p.id)}
                >
                  <Trash2 size={13.5} />
                  清除
                </button>
              )}
            </div>
            <div className="mt-2 flex items-center gap-2">
              <button type="button" className="btn btn-primary btn-sm" disabled={!secret.trim() || busy} onClick={() => void saveKey()}>
                {busy ? <span className="h-3 w-3 rounded-full border-2 border-white/40 border-t-white spin" /> : <KeyRound size={13.5} />}
                加密保存密钥
              </button>
              <span className="text-[10.5px] leading-snug text-[var(--text-faint)]">
                {p.keySource === "builtin" ? "可选：不填则使用内置默认 API（开箱即用）" : "AES-256-GCM · .chaos/vault · 不写入日志与构建产物"}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border)] px-4 py-3">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setOpen(false);
              openSettingsPage("models");
            }}
          >
            <Settings2 size={14} />
            打开完整设置
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setOpen(false)}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
