import { useEffect, useState } from "react";
import {
  Check,
  Cloud,
  CloudOff,
  FolderOpen,
  KeyRound,
  LogOut,
  RefreshCw,
  Save,
  ShieldCheck,
  UserRound,
  X,
} from "lucide-react";
import { useApp } from "../stores/useApp";
import { formatTime } from "../services/format";

export function AccountModal() {
  const open = useApp((s) => s.accountModalOpen);
  const setOpen = useApp((s) => s.setAccountModalOpen);
  const account = useApp((s) => s.account);
  const syncState = useApp((s) => s.syncState);
  const syncBusy = useApp((s) => s.syncBusy);
  const registerAccount = useApp((s) => s.registerAccount);
  const loginAccount = useApp((s) => s.loginAccount);
  const logoutAccount = useApp((s) => s.logoutAccount);
  const updateSyncConfig = useApp((s) => s.updateSyncConfig);
  const syncNow = useApp((s) => s.syncNow);
  const refreshAccount = useApp((s) => s.refreshAccount);

  const hasAccount = !!(account && account.email);
  const loggedIn = !!account?.loggedIn;
  const [authMode, setAuthMode] = useState<"login" | "register">("register");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [syncDir, setSyncDir] = useState("");
  const [syncEndpoint, setSyncEndpoint] = useState("");

  useEffect(() => {
    if (!open) return;
    void refreshAccount();
    setPassword("");
    setAuthMode(hasAccount ? "login" : "register");
    setEmail(account?.email || "");
    setDisplayName(account?.displayName || "");
    setSyncDir(account?.syncDir || "");
    setSyncEndpoint(account?.syncEndpoint || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (account) {
      setSyncDir(account.syncDir || "");
      setSyncEndpoint(account.syncEndpoint || "");
      if (account.email) setEmail(account.email);
    }
  }, [account]);

  if (!open) return null;

  const submitAuth = async () => {
    if (!email.trim() || !password) return;
    setBusy(true);
    try {
      if (authMode === "register") {
        await registerAccount({ email: email.trim(), password, displayName: displayName.trim() || undefined });
      } else {
        await loginAccount({ email: email.trim(), password });
      }
      setPassword("");
    } finally {
      setBusy(false);
    }
  };

  const letter = (account?.displayName || account?.email || "U").slice(0, 1).toUpperCase();
  const counts = syncState?.syncedCounts || {};

  return (
    <div className="fixed inset-0 z-[75] flex items-center justify-center bg-black/55 p-5 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div
        className="anim-pop flex max-h-[86vh] w-full max-w-[500px] flex-col overflow-hidden rounded-[16px]"
        style={{ background: "rgba(15,22,36,0.99)", border: "1px solid var(--border-strong)", boxShadow: "var(--shadow-pop)" }}
        role="dialog"
        aria-label="账号与云同步"
      >
        <div className="flex flex-shrink-0 items-center gap-2 border-b border-[var(--border)] px-4 py-3">
          <UserRound size={16} className="text-[var(--accent-bright)]" />
          <span className="text-[14px] font-semibold text-[var(--text-body)]">账号与云同步</span>
          <button type="button" className="icon-btn ml-auto !h-8 !w-8" title="关闭" onClick={() => setOpen(false)}>
            <X size={17} />
          </button>
        </div>

        <div className="scroll min-h-0 flex-1 overflow-y-auto p-4">
          {loggedIn ? (
            <div className="space-y-3">
              {/* Profile */}
              <div className="card flex items-center gap-3 p-3">
                <span className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-[17px] font-bold text-white" style={{ background: "linear-gradient(145deg,#3b82f6,#1d4ed8)" }}>
                  {letter}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[14px] font-semibold text-[var(--text-main)]">{account?.displayName || account?.email}</span>
                    <span className="chip chip-success !h-[18px] !px-1.5 !text-[10px]">已登录</span>
                  </div>
                  <div className="truncate text-[11.5px] text-[var(--text-sub)]">{account?.email}</div>
                </div>
                <button type="button" className="btn btn-sm" onClick={() => void logoutAccount()} title="退出登录（本地数据与同步快照保留）">
                  <LogOut size={13.5} />
                  退出
                </button>
              </div>

              {/* Sync status */}
              <div className="card p-3">
                <div className="flex items-center gap-2">
                  <Cloud size={15} className={syncState?.status === "synced" ? "text-[#86efac]" : "text-[#fcd34d]"} />
                  <span className="text-[12.5px] font-semibold text-[var(--text-main)]">同步状态</span>
                  <span className={`chip !h-[19px] !px-2 !text-[10px] ${syncState?.status === "synced" ? "chip-success" : "chip-warning"}`}>
                    {syncState?.status === "synced" ? "已同步" : "待同步"}
                  </span>
                  <span className="ml-auto font-mono text-[10.5px] text-[var(--text-faint)]">rev {syncState?.revision ?? 0}</span>
                </div>
                <div className="mt-2 grid grid-cols-5 gap-1.5 text-center">
                  {([
                    ["projects", "项目"],
                    ["threads", "会话"],
                    ["messages", "消息"],
                    ["todos", "待办"],
                    ["settings", "设置"],
                  ] as const).map(([key, label]) => (
                    <div key={key} className="rounded-[8px] border border-[var(--border)] bg-black/20 py-1.5">
                      <div className="font-mono text-[13px] font-semibold text-[var(--text-main)]">{counts[key] ?? 0}</div>
                      <div className="text-[10px] text-[var(--text-faint)]">{label}</div>
                    </div>
                  ))}
                </div>
                {syncState?.lastSyncAt && (
                  <div className="mt-2 flex items-center gap-1.5 text-[11px] text-[var(--text-sub)]">
                    <Check size={12} className="text-[#86efac]" />
                    上次同步：{formatTime(syncState.lastSyncAt)}
                  </div>
                )}
                {syncState?.snapshotPath && (
                  <div className="mono mt-1.5 break-all rounded-[8px] border border-[var(--border)] bg-black/25 px-2 py-1.5 text-[10.5px] text-[var(--text-sub)]" title="同步快照路径（可指向网盘同步文件夹）">
                    {syncState.snapshotPath}
                  </div>
                )}
                <button type="button" className="btn btn-primary btn-sm mt-2.5 w-full" disabled={syncBusy} onClick={() => void syncNow()}>
                  <RefreshCw size={13.5} className={syncBusy ? "spin" : ""} />
                  {syncBusy ? "正在同步…" : "立即同步"}
                </button>
              </div>

              {/* Sync config */}
              <div className="card p-3">
                <div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-main)]">
                  <FolderOpen size={14} className="text-[var(--accent-bright)]" />
                  同步目录
                </div>
                <input className="input mono !text-[11px]" value={syncDir} onChange={(e) => setSyncDir(e.target.value)} placeholder="同步快照输出目录（默认 .chaos/sync）" spellCheck={false} />
                <div className="sys-note mt-1.5 leading-relaxed">默认写入 <span className="mono">%USERPROFILE%\.chaos\sync\snapshot.json</span>；可改成 OneDrive / 坚果云等网盘同步文件夹，实现跨设备快照同步。</div>
                <div className="mt-2 mb-1 flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-main)]">
                  <Cloud size={14} className="text-[var(--accent-bright)]" />
                  云端端点（可选，预留）
                </div>
                <input className="input mono !text-[11px]" value={syncEndpoint} onChange={(e) => setSyncEndpoint(e.target.value)} placeholder="https://…（留空则仅写本地同步目录）" spellCheck={false} />
                <button type="button" className="btn btn-sm mt-2" onClick={() => void updateSyncConfig({ syncDir, syncEndpoint })}>
                  <Save size={13} />
                  保存同步配置
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex rounded-[10px] border border-[var(--border)] bg-black/25 p-1">
                {(["login", "register"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={m === "login" && !hasAccount}
                    onClick={() => setAuthMode(m)}
                    className={`flex-1 rounded-[8px] py-1.5 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      authMode === m ? "bg-[var(--accent-soft)] text-white" : "text-[var(--text-sub)] hover:text-[var(--text-main)]"
                    }`}
                  >
                    {m === "login" ? "登录" : "注册账号"}
                  </button>
                ))}
              </div>

              {!hasAccount && (
                <div className="sys-note leading-relaxed">首次使用请注册本地账号（存储于 <span className="mono">.chaos/account.json</span>，密码仅以加盐哈希保存）。账号用于开启云同步。</div>
              )}
              {hasAccount && authMode === "login" && (
                <div className="flex items-center gap-1.5 rounded-[9px] border border-[var(--border)] bg-white/[0.025] px-2.5 py-2 text-[11.5px] text-[var(--text-sub)]">
                  <ShieldCheck size={13} className="flex-shrink-0 text-[#86efac]" />
                  本机已注册账号 {account?.email}，输入密码登录即可。
                </div>
              )}

              {authMode === "register" && (
                <label className="block">
                  <span className="mb-1 block text-[11.5px] text-[var(--text-sub)]">显示名称（可选）</span>
                  <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="例如：花花" autoComplete="nickname" />
                </label>
              )}
              <label className="block">
                <span className="mb-1 block text-[11.5px] text-[var(--text-sub)]">邮箱</span>
                <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" spellCheck={false} />
              </label>
              <label className="block">
                <span className="mb-1 block text-[11.5px] text-[var(--text-sub)]">密码</span>
                <input
                  className="input"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void submitAuth();
                  }}
                  placeholder={authMode === "register" ? "至少 6 位" : "输入密码"}
                  autoComplete={authMode === "register" ? "new-password" : "current-password"}
                />
              </label>
              <button type="button" className="btn btn-primary w-full" disabled={busy || !email.trim() || !password} onClick={() => void submitAuth()}>
                {busy ? <span className="spin h-3.5 w-3.5 rounded-full border-2 border-white/40 border-t-white" /> : <UserRound size={14} />}
                {authMode === "register" ? "注册并登录" : "登录"}
              </button>
            </div>
          )}

          {/* Scope explanation */}
          <div className="mt-3 rounded-[10px] border border-[var(--border)] bg-white/[0.02] p-3">
            <div className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-main)]">
              <KeyRound size={13} className="text-[var(--accent-bright)]" />
              同步范围与隐私
            </div>
            <div className="grid grid-cols-2 gap-1 text-[11px] leading-relaxed text-[var(--text-sub)]">
              <div className="flex items-center gap-1.5">
                <Check size={12} className="text-[#86efac]" />
                同步：projects / threads
              </div>
              <div className="flex items-center gap-1.5">
                <Check size={12} className="text-[#86efac]" />
                同步：messages / todos / settings
              </div>
              <div className="flex items-center gap-1.5">
                <CloudOff size={12} className="text-[#fca5a5]" />
                不同步：API Key / vault
              </div>
              <div className="flex items-center gap-1.5">
                <CloudOff size={12} className="text-[#fca5a5]" />
                不同步：.env / 代码工作区
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
