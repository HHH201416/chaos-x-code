import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Cloud,
  CloudOff,
  Download,
  GitMerge,
  KeyRound,
  Loader2,
  LogOut,
  Monitor,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import { useApp } from "../stores/useApp";
import { api, CLOUD_SERVER_URL } from "../services/api";
import { cloudStatusMeta, formatTime } from "../services/format";
import type { CloudConflict, CloudDevice, CloudHealth, CloudResolveChoice } from "../services/types";

const COLLECTION_LABELS: Record<string, string> = {
  projects: "工作区",
  threads: "会话",
  messages: "消息",
  tool_calls: "工具调用",
  todos: "待办",
  plans: "计划",
  tasks: "任务",
  knowledge_notes: "知识库",
  automations: "自动化",
  settings: "设置",
  provider_metadata: "服务商元数据",
  checkpoints: "检查点",
};

const COUNT_ITEMS: [string, string][] = [
  ["projects", "工作区"],
  ["threads", "会话"],
  ["messages", "消息"],
  ["tool_calls", "工具调用"],
  ["todos", "待办"],
  ["plans", "计划"],
  ["tasks", "任务"],
  ["knowledge_notes", "知识库"],
  ["automations", "自动化任务"],
  ["settings", "设置"],
  ["provider_metadata", "服务商"],
  ["checkpoints", "检查点"],
];

function summarizeSide(side: CloudConflict["server"]): string {
  if (side?.deleted) return "（已删除该对象）";
  const p = side?.payload;
  if (!p || typeof p !== "object") return "（无内容）";
  const rec = p as Record<string, unknown>;
  for (const key of ["title", "name", "content", "summary", "key", "filePath", "id"]) {
    const v = rec[key];
    if (typeof v === "string" && v.trim()) {
      const t = v.trim();
      return t.length > 60 ? `${t.slice(0, 60)}…` : t;
    }
  }
  try {
    const text = JSON.stringify(p);
    return text.length > 60 ? `${text.slice(0, 60)}…` : text;
  } catch {
    return "（无法展示）";
  }
}

export function AccountModal() {
  const open = useApp((s) => s.accountModalOpen);
  const setOpen = useApp((s) => s.setAccountModalOpen);
  const account = useApp((s) => s.account);
  const syncState = useApp((s) => s.syncState);
  const syncBusy = useApp((s) => s.syncBusy);
  const registerAccount = useApp((s) => s.registerAccount);
  const loginAccount = useApp((s) => s.loginAccount);
  const logoutAccount = useApp((s) => s.logoutAccount);
  const syncNow = useApp((s) => s.syncNow);
  const resolveConflicts = useApp((s) => s.resolveConflicts);
  const deleteCloudAccount = useApp((s) => s.deleteCloudAccount);
  const exportCloudData = useApp((s) => s.exportCloudData);
  const refreshAccount = useApp((s) => s.refreshAccount);

  const hasAccount = !!(account && account.email);
  const loggedIn = !!account?.loggedIn;
  const [authMode, setAuthMode] = useState<"login" | "register">("register");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [health, setHealth] = useState<CloudHealth | null>(null);
  const [devices, setDevices] = useState<CloudDevice[]>([]);
  const [devicesBusy, setDevicesBusy] = useState(false);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [conflictBusy, setConflictBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [exporting, setExporting] = useState(false);

  const loadDevices = async () => {
    setDevicesBusy(true);
    setDevicesError(null);
    try {
      const list = await api.cloudDevices();
      setDevices(list);
    } catch (e) {
      setDevicesError(typeof e === "string" ? e : e instanceof Error ? e.message : "加载设备列表失败");
      setDevices([]);
    } finally {
      setDevicesBusy(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void refreshAccount();
    setPassword("");
    setConfirmDelete(false);
    setDeletePassword("");
    setAuthMode(hasAccount ? "login" : "register");
    setEmail(account?.email || "");
    setDisplayName(account?.displayName || "");
    void api
      .cloudHealth()
      .then(setHealth)
      .catch(() => setHealth(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (loggedIn) {
      void loadDevices();
    } else {
      setDevices([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, loggedIn]);

  useEffect(() => {
    if (account?.email) setEmail(account.email);
    if (account?.displayName) setDisplayName(account.displayName);
  }, [account]);

  if (!open) return null;

  const submitAuth = async () => {
    if (!email.trim() || !password || busy) return;
    setBusy(true);
    try {
      const ok =
        authMode === "register"
          ? await registerAccount({ email: email.trim(), password, displayName: displayName.trim() || undefined })
          : await loginAccount({ email: email.trim(), password });
      if (ok) {
        setPassword("");
        await refreshAccount();
        // 登录 / 注册后数据已自动拉取并恢复到界面，直接关闭面板展示结果。
        setOpen(false);
      }
    } finally {
      setBusy(false);
    }
  };

  const resolveOne = async (conflict: CloudConflict, choice: CloudResolveChoice) => {
    const key = `${conflict.collection}:${conflict.objectId}`;
    if (conflictBusy) return;
    setConflictBusy(key);
    try {
      await resolveConflicts([{ collection: conflict.collection, objectId: conflict.objectId, choice }]);
      await refreshAccount();
    } finally {
      setConflictBusy(null);
    }
  };

  const removeDevice = async (id: string) => {
    setDevicesError(null);
    try {
      await api.cloudDeviceRemove(id);
      await loadDevices();
    } catch (e) {
      setDevicesError(typeof e === "string" ? e : e instanceof Error ? e.message : "移除设备失败");
    }
  };

  const doLogout = async () => {
    await logoutAccount();
    await refreshAccount();
    setConfirmDelete(false);
    setDeletePassword("");
  };

  const doDeleteAccount = async () => {
    if (!deletePassword || deleting) return;
    setDeleting(true);
    try {
      const ok = await deleteCloudAccount(deletePassword);
      if (ok) {
        setConfirmDelete(false);
        setDeletePassword("");
        await refreshAccount();
      }
    } finally {
      setDeleting(false);
    }
  };

  const doExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      await exportCloudData();
    } finally {
      setExporting(false);
    }
  };

  const letter = (account?.displayName || account?.email || "U").slice(0, 1).toUpperCase();
  const counts = syncState?.syncedCounts || {};
  const baseUrl = syncState?.baseUrl || health?.baseUrl || CLOUD_SERVER_URL;
  const effectiveStatus = loggedIn ? (syncBusy ? "syncing" : syncState?.status) : "logged_out";
  const meta = cloudStatusMeta(effectiveStatus);
  const conflicts = loggedIn ? syncState?.conflicts || [] : [];
  const pending = syncState?.pendingOutbox ?? 0;

  return (
    <div className="fixed inset-0 z-[75] flex items-center justify-center bg-black/55 p-5 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div
        className="anim-pop flex max-h-[88vh] w-full max-w-[520px] flex-col overflow-hidden rounded-[16px]"
        style={{ background: "rgba(15,22,36,0.99)", border: "1px solid var(--border-strong)", boxShadow: "var(--shadow-pop)" }}
        role="dialog"
        aria-label="账号与云同步"
      >
        <div className="flex flex-shrink-0 items-center gap-2 border-b border-[var(--border)] px-4 py-3">
          <UserRound size={16} className="text-[var(--accent-bright)]" />
          <span className="text-[14px] font-semibold text-[var(--text-body)]">账号与云同步</span>
          <span className="hidden items-center gap-1 rounded-full border border-[var(--border)] bg-white/[0.03] px-2 py-0.5 text-[10px] text-[var(--text-faint)] sm:flex">
            <Server size={10.5} />
            <span className="mono">{baseUrl}</span>
          </span>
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
                  <div className="mt-0.5 truncate text-[10.5px] text-[var(--text-faint)]">
                    当前设备：{syncState?.deviceName || account?.deviceName || "本机"} · {account?.deviceId?.slice(0, 8) || syncState?.deviceId?.slice(0, 8) || "—"}
                  </div>
                </div>
                <button type="button" className="btn btn-sm" onClick={() => void doLogout()} title="退出登录：清除本地令牌，不删除本地数据">
                  <LogOut size={13.5} />
                  退出
                </button>
              </div>

              {/* Sync status */}
              <div className="card p-3">
                <div className="flex items-center gap-2">
                  {effectiveStatus === "offline" ? (
                    <CloudOff size={15} className={meta.textClass} />
                  ) : effectiveStatus === "conflict" ? (
                    <AlertTriangle size={15} className={meta.textClass} />
                  ) : (
                    <Cloud size={15} className={meta.textClass} />
                  )}
                  <span className="text-[12.5px] font-semibold text-[var(--text-main)]">同步状态</span>
                  <span className={`${meta.chipClass} !h-[19px] !px-2 !text-[10px]`}>
                    {(effectiveStatus === "syncing" || (syncBusy && effectiveStatus !== "offline" && effectiveStatus !== "conflict")) && <RefreshCw size={10} className="spin" />}
                    {syncBusy && meta.label === "已同步" ? "同步中" : meta.label}
                  </span>
                  <span className="ml-auto font-mono text-[10.5px] text-[var(--text-faint)]">rev {syncState?.revision ?? 0}</span>
                </div>
                <div className="mt-2 grid grid-cols-4 gap-1.5 text-center">
                  {COUNT_ITEMS.map(([key, label]) => (
                    <div key={key} className="rounded-[8px] border border-[var(--border)] bg-black/20 py-1.5">
                      <div className="font-mono text-[13px] font-semibold text-[var(--text-main)]">{counts[key] ?? 0}</div>
                      <div className="text-[10px] text-[var(--text-faint)]">{label}</div>
                    </div>
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--text-sub)]">
                  {syncState?.lastSyncAt && (
                    <span className="flex items-center gap-1.5">
                      <Check size={12} className="text-[#86efac]" />
                      上次同步：{formatTime(syncState.lastSyncAt)}
                    </span>
                  )}
                  {pending > 0 && (
                    <span className="flex items-center gap-1.5 text-[#fcd34d]">
                      <CloudOff size={12} />
                      待同步 {pending} 项{pending > 0 && syncState?.status !== "offline" ? "（5 秒后自动推送）" : "（离线队列）"}
                    </span>
                  )}
                  {pending === 0 && syncState?.lastSyncAt && <span className="text-[10.5px] text-[var(--text-faint)]">本地变更已全部上传</span>}
                </div>
                {syncState?.status === "offline" && (
                  <div className="mt-2 rounded-[8px] border border-[rgba(252,211,77,0.28)] bg-[rgba(120,53,15,0.18)] px-2.5 py-1.5 text-[10.5px] leading-relaxed text-[#fde68a]">
                    当前处于离线状态：修改已写入本地离线队列，恢复联网后会自动按顺序补同步（指数退避重试，最长 60 秒一次）。
                  </div>
                )}
                {syncState?.lastError && syncState.status !== "offline" && (
                  <div className="mt-2 break-words rounded-[8px] border border-[rgba(252,165,165,0.25)] bg-[rgba(127,29,29,0.16)] px-2.5 py-1.5 text-[10.5px] leading-relaxed text-[#fecaca]">
                    {syncState.lastError}
                  </div>
                )}
                {syncState?.lastResult && (
                  <div className="mt-2 break-words text-[10.5px] leading-relaxed text-[var(--text-faint)]">{syncState.lastResult}</div>
                )}
                <button type="button" className="btn btn-primary btn-sm mt-2.5 w-full" disabled={syncBusy} onClick={() => void syncNow()}>
                  <RefreshCw size={13.5} className={syncBusy ? "spin" : ""} />
                  {syncBusy ? "正在同步（推送 + 拉取）…" : "立即同步"}
                </button>
              </div>

              {/* Conflicts */}
              {conflicts.length > 0 && (
                <div className="card p-3" style={{ borderColor: "rgba(252,165,165,0.3)", background: "rgba(127,29,29,0.10)" }}>
                  <div className="flex items-center gap-2">
                    <AlertTriangle size={15} className="text-[#fca5a5]" />
                    <span className="text-[12.5px] font-semibold text-[var(--text-main)]">同步冲突</span>
                    <span className="chip chip-danger !h-[19px] !px-2 !text-[10px]">{conflicts.length} 个待处理</span>
                  </div>
                  <div className="mt-1 text-[10.5px] leading-relaxed text-[var(--text-sub)]">
                    以下对象在两台设备上都被修改过。请逐项选择保留本地版本、保留云端版本，或「合并」（以本地为准，云端补全本地缺失的字段）。
                  </div>
                  <div className="mt-2.5 space-y-2.5">
                    {conflicts.map((c) => {
                      const key = `${c.collection}:${c.objectId}`;
                      const busyThis = conflictBusy === key || (conflictBusy === null && syncBusy);
                      return (
                        <div key={key} className="rounded-[10px] border border-[rgba(252,165,165,0.25)] bg-black/25 p-2.5">
                          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[#fecaca]">
                            <span>{COLLECTION_LABELS[c.collection] || c.collection}</span>
                            <span className="mono ml-auto text-[10px] font-normal text-[var(--text-faint)]" title={c.objectId}>
                              {c.objectId.length > 14 ? `${c.objectId.slice(0, 8)}…${c.objectId.slice(-4)}` : c.objectId}
                            </span>
                          </div>
                          <div className="mt-2 grid grid-cols-2 gap-1.5 text-[10.5px]">
                            <div className="rounded-[7px] border border-[var(--border)] bg-white/[0.02] px-2 py-1.5">
                              <div className="mb-0.5 flex items-center justify-between text-[10px] text-[var(--text-faint)]">
                                <span>本地版本{c.local.deleted ? "（删除）" : ""}</span>
                                <span>{c.local.updatedAt ? formatTime(c.local.updatedAt) : ""}</span>
                              </div>
                              <div className="max-h-[48px] break-words leading-relaxed text-[var(--text-main)]">{summarizeSide(c.local)}</div>
                            </div>
                            <div className="rounded-[7px] border border-[var(--border)] bg-white/[0.02] px-2 py-1.5">
                              <div className="mb-0.5 flex items-center justify-between text-[10px] text-[var(--text-faint)]">
                                <span>云端版本{c.server.deleted ? "（删除）" : ""}</span>
                                <span>{c.server.updatedAt ? formatTime(c.server.updatedAt) : ""}</span>
                              </div>
                              <div className="max-h-[48px] break-words leading-relaxed text-[var(--text-main)]">{summarizeSide(c.server)}</div>
                            </div>
                          </div>
                          <div className="mt-2 grid grid-cols-3 gap-1.5">
                            <button
                              type="button"
                              className="btn btn-sm !h-[27px] !px-1.5 !text-[10.5px]"
                              disabled={conflictBusy !== null}
                              title="保留本机版本并覆盖云端"
                              onClick={() => void resolveOne(c, "local")}
                            >
                              {conflictBusy === key ? <Loader2 size={11.5} className="spin" /> : <Check size={11.5} />}
                              保留本地
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm !h-[27px] !px-1.5 !text-[10.5px]"
                              disabled={conflictBusy !== null}
                              title="放弃本机修改，采用云端版本"
                              onClick={() => void resolveOne(c, "remote")}
                            >
                              <Cloud size={11.5} />
                              保留云端
                            </button>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm !h-[27px] !px-1.5 !text-[10.5px]"
                              disabled={conflictBusy !== null}
                              title="合并：以本地为准，云端补全本地缺失 / 为空的字段"
                              onClick={() => void resolveOne(c, "merge")}
                            >
                              <GitMerge size={11.5} />
                              合并
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Devices */}
              <div className="card p-3">
                <div className="flex items-center gap-2">
                  <Monitor size={14} className="text-[var(--accent-bright)]" />
                  <span className="text-[12.5px] font-semibold text-[var(--text-main)]">已登录设备</span>
                  <span className="text-[10.5px] text-[var(--text-faint)]">共 {devices.length} 台</span>
                  <button type="button" className="icon-btn ml-auto !h-7 !w-7" title="刷新设备列表" onClick={() => void loadDevices()} disabled={devicesBusy}>
                    <RefreshCw size={12.5} className={devicesBusy ? "spin" : ""} />
                  </button>
                </div>
                <div className="mt-2 space-y-1.5">
                  {devicesError && <div className="break-words text-[10.5px] text-[#fca5a5]">{devicesError}</div>}
                  {!devicesError && devices.length === 0 && (
                    <div className="text-[10.5px] text-[var(--text-faint)]">{devicesBusy ? "正在加载设备列表…" : "暂无设备记录"}</div>
                  )}
                  {devices.map((d) => (
                    <div key={d.id} className="flex items-center gap-2 rounded-[9px] border border-[var(--border)] bg-black/20 px-2.5 py-2">
                      <Monitor size={14} className={d.current ? "text-[#86efac]" : "text-[var(--text-sub)]"} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-main)]">
                          <span className="truncate">{d.deviceName || "未命名设备"}</span>
                          {d.current && <span className="chip chip-accent !h-[16px] !px-1.5 !text-[9.5px]">本机</span>}
                        </div>
                        <div className="truncate text-[10px] text-[var(--text-faint)]">
                          {d.platform || "未知平台"} · 最近活跃 {d.lastSeenAt ? formatTime(d.lastSeenAt) : "—"}
                        </div>
                      </div>
                      {!d.current && (
                        <button type="button" className="btn btn-sm !h-[24px] !px-2 !text-[10.5px]" title="从云端移除该设备记录（不影响其本地数据）" onClick={() => void removeDevice(d.id)}>
                          移除
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Data controls */}
              <div className="card p-3">
                <div className="flex items-center gap-2">
                  <Download size={14} className="text-[var(--accent-bright)]" />
                  <span className="text-[12.5px] font-semibold text-[var(--text-main)]">个人数据与账号</span>
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <button type="button" className="btn btn-sm" disabled={exporting} onClick={() => void doExport()} title="从云端导出当前账号的全部同步对象到 %USERPROFILE%\.chaos\exports\">
                    {exporting ? <Loader2 size={12.5} className="spin" /> : <Download size={12.5} />}
                    导出我的云端数据
                  </button>
                  <span className="text-[10.5px] leading-snug text-[var(--text-faint)]">导出文件保存到 <span className="mono">.chaos\exports\</span></span>
                </div>
                <div className="mt-2.5 border-t border-[var(--border)] pt-2.5">
                  {!confirmDelete ? (
                    <button type="button" className="btn btn-sm !text-[#fca5a5]" onClick={() => setConfirmDelete(true)} title="删除云端账号与云端同步数据（本地数据保留）">
                      <Trash2 size={12.5} />
                      删除云端账号
                    </button>
                  ) : (
                    <div className="rounded-[9px] border border-[rgba(252,165,165,0.28)] bg-[rgba(127,29,29,0.14)] p-2.5">
                      <div className="text-[11px] font-semibold text-[#fecaca]">确认删除云端账号？</div>
                      <div className="mt-1 text-[10.5px] leading-relaxed text-[var(--text-sub)]">
                        云端所有同步数据（工作区、会话、消息、工具调用、待办、计划、任务、知识库、自动化任务、设置等）将被永久清除，账号无法再次登录；这是唯一会删除云端数据的操作，退出登录不会删除。本机数据保留，但会清除本地同步账本。请输入当前密码确认：
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <input
                          className="input !h-[30px] flex-1 !text-[12px]"
                          type="password"
                          value={deletePassword}
                          onChange={(e) => setDeletePassword(e.target.value)}
                          placeholder="当前账号密码"
                          autoComplete="current-password"
                        />
                        <button type="button" className="btn btn-sm !h-[30px] !text-[#fecaca]" disabled={!deletePassword || deleting} onClick={() => void doDeleteAccount()}>
                          {deleting ? <Loader2 size={12} className="spin" /> : <Trash2 size={12} />}
                          确认删除
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm !h-[30px]"
                          disabled={deleting}
                          onClick={() => {
                            setConfirmDelete(false);
                            setDeletePassword("");
                          }}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center gap-2 rounded-[10px] border border-[var(--border)] bg-white/[0.025] px-2.5 py-2 text-[11.5px] text-[var(--text-sub)]">
                <Server size={13} className="flex-shrink-0 text-[var(--accent-bright)]" />
                <span className="min-w-0 flex-1 truncate">
                  云同步服务器：<span className="mono text-[var(--text-main)]">{baseUrl}</span>
                </span>
                <span
                  className={`chip !h-[18px] !px-1.5 !text-[10px] ${health?.ok ? "chip-success" : health ? "chip-warning" : ""}`}
                  title={health?.message || "正在检测云同步服务器"}
                >
                  {health ? (health.ok ? `在线 ${health.latencyMs}ms` : "不可达") : "检测中…"}
                </span>
              </div>

              <div className="flex rounded-[10px] border border-[var(--border)] bg-black/25 p-1">
                {(["login", "register"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setAuthMode(m)}
                    className={`flex-1 rounded-[8px] py-1.5 text-[12px] font-medium transition-colors ${
                      authMode === m ? "bg-[var(--accent-soft)] text-white" : "text-[var(--text-sub)] hover:text-[var(--text-main)]"
                    }`}
                  >
                    {m === "login" ? "登录" : "注册账号"}
                  </button>
                ))}
              </div>

              {hasAccount && authMode === "login" && (
                <div className="flex items-center gap-1.5 rounded-[9px] border border-[var(--border)] bg-white/[0.025] px-2.5 py-2 text-[11.5px] text-[var(--text-sub)]">
                  <ShieldCheck size={13} className="flex-shrink-0 text-[#86efac]" />
                  本机上次登录 {account?.email}，输入密码登录即可继续同步。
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
                  placeholder={authMode === "register" ? "6-128 位" : "输入密码"}
                  autoComplete={authMode === "register" ? "new-password" : "current-password"}
                />
              </label>
              <button type="button" className="btn btn-primary w-full" disabled={busy || !email.trim() || !password} onClick={() => void submitAuth()}>
                {busy ? <Loader2 size={14} className="spin" /> : <UserRound size={14} />}
                {authMode === "register" ? "注册并登录" : "登录"}
              </button>
              <div className="sys-note leading-relaxed">
                登录后<strong className="text-[var(--text-main)]">无需任何点击</strong>，自动把云端保存的全部对话与应用数据（工作区、会话、消息、工具调用、待办、计划、任务、知识库、自动化任务、全部设置）拉回本机并打开最近的工作区与会话 ——
                即使刚删除 <span className="mono">.chaos</span> 或换了新电脑，登录同一账号即可完整恢复。退出登录不会删除云端账号与数据。登录令牌仅在
                <span className="mono"> %USERPROFILE%\.chaos\cloud\ </span>中以 AES-256-GCM 加密保存，不写入日志与 Git。
              </div>
            </div>
          )}

          {/* Scope explanation */}
          <div className="mt-3 rounded-[10px] border border-[var(--border)] bg-white/[0.02] p-3">
            <div className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-main)]">
              <KeyRound size={13} className="text-[var(--accent-bright)]" />
              同步范围与隐私
            </div>
            <div className="grid grid-cols-2 gap-1 text-[11px] leading-relaxed text-[var(--text-sub)]">
              <div className="flex items-start gap-1.5">
                <Check size={12} className="mt-[3px] flex-shrink-0 text-[#86efac]" />
                同步：工作区 / 会话 / 消息 / 工具调用
              </div>
              <div className="flex items-start gap-1.5">
                <Check size={12} className="mt-[3px] flex-shrink-0 text-[#86efac]" />
                同步：待办 / 计划 / 任务 / 知识库 / 自动化任务
              </div>
              <div className="flex items-start gap-1.5">
                <Check size={12} className="mt-[3px] flex-shrink-0 text-[#86efac]" />
                同步：全部设置 / 服务商元数据 / 检查点元数据
              </div>
              <div className="flex items-start gap-1.5">
                <Check size={12} className="mt-[3px] flex-shrink-0 text-[#86efac]" />
                删除 .chaos 或换设备：登录即自动全量恢复
              </div>
              <div className="flex items-start gap-1.5">
                <CloudOff size={12} className="mt-[3px] flex-shrink-0 text-[#fca5a5]" />
                不同步：API Key / vault / .env / 私钥
              </div>
              <div className="flex items-start gap-1.5">
                <CloudOff size={12} className="mt-[3px] flex-shrink-0 text-[#fca5a5]" />
                不同步：代码工作区文件
              </div>
            </div>
            <div className="mt-2 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
              账号与数据保存在云端（华为云 SQLite），只有「删除云端账号」才会清除；退出登录、卸载重装或删除 .chaos 都不会丢失云端数据与账号。
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
