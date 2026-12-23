import { useEffect } from "react";
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  X,
} from "lucide-react";
import { useApp } from "../stores/useApp";
import { formatBytes, formatTime } from "../services/format";
import { LogoMark } from "./Logo";

const REPO_PAGE = "https://github.com/HHH201416/chaos-x-code";

export function UpdateModal() {
  const open = useApp((s) => s.updateModalOpen);
  const setOpen = useApp((s) => s.setUpdateModalOpen);
  const info = useApp((s) => s.updateInfo);
  const checking = useApp((s) => s.updateChecking);
  const error = useApp((s) => s.updateError);
  const appVersion = useApp((s) => s.appVersion);
  const checkUpdate = useApp((s) => s.checkUpdate);
  const openUpdateUrl = useApp((s) => s.openUpdateUrl);
  const startUpdateInstall = useApp((s) => s.startUpdateInstall);
  const installing = useApp((s) => s.updateInstalling);
  const stage = useApp((s) => s.updateStage);
  const percent = useApp((s) => s.updatePercent);
  const downloaded = useApp((s) => s.updateDownloaded);
  const total = useApp((s) => s.updateTotal);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open) return null;

  const current = info?.currentVersion || appVersion;
  const releaseUrl = info?.releaseUrl || REPO_PAGE;
  const hasUpdate = !!info?.hasUpdate;

  return (
    <div
      className="anim-fade fixed inset-0 z-[85] flex items-center justify-center p-6"
      style={{ background: "rgba(3,6,12,0.62)", backdropFilter: "blur(6px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        className="panel anim-pop w-full max-w-[540px] !rounded-[16px]"
        style={{ boxShadow: "var(--shadow-pop)", background: "linear-gradient(180deg, rgba(23,32,50,0.99), rgba(14,20,33,0.99))" }}
      >
        <div className="panel-header !h-[52px]">
          <div className="flex items-center gap-2.5">
            <LogoMark size={24} />
            <div>
              <div className="text-[13.5px] font-semibold text-white">检查更新</div>
              <div className="text-[11px] text-[var(--text-faint)]">
                应用内更新 · latest.json（GitHub Releases 官方签名清单）
              </div>
            </div>
          </div>
          <button type="button" className="icon-btn" title="关闭" onClick={() => setOpen(false)}>
            <X size={17} />
          </button>
        </div>

        <div className="scroll max-h-[64vh] overflow-y-auto px-4 py-3.5">
          {installing && (
            <div className="mb-3 rounded-[12px] px-3 py-3" style={{ background: "rgba(59,130,246,0.10)", border: "1px solid rgba(96,165,250,0.30)" }}>
              <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[#93c5fd]">
                <Loader2 size={15} className="spin" />
                {stage === "downloading"
                  ? `正在下载更新 v${info?.latestVersion || ""}…`
                  : stage === "verifying"
                    ? "下载完成，正在校验签名与 SHA-256…"
                    : stage === "downloaded"
                      ? "校验通过，即将开始静默安装…"
                      : stage === "installing"
                        ? "正在后台静默安装更新…"
                        : stage === "relaunching"
                          ? "安装完成，正在重启应用…"
                          : "正在准备更新…"}
              </div>
              <div className="mt-2 h-[6px] w-full overflow-hidden rounded-full bg-white/[0.08]">
                <div
                  className="h-full rounded-full transition-[width] duration-200"
                  style={{ width: `${Math.max(2, Math.min(100, percent))}%`, background: "linear-gradient(90deg,#3b82f6,#60a5fa,#86efac)" }}
                />
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-[var(--text-faint)]">
                <span>
                  {total > 0 ? `${formatBytes(downloaded)} / ${formatBytes(total)}` : "正在获取安装包大小…"}
                </span>
                <span className="mono">{Math.round(percent)}%</span>
              </div>
              <div className="mt-1 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
                安装过程不会弹出 NSIS 向导或命令行窗口；安装完成后自动重启进入新版本。
              </div>
            </div>
          )}

          {!info && checking && (
            <div className="flex flex-col items-center gap-2.5 py-8">
              <RefreshCw size={22} className="spin text-[var(--accent-bright)]" />
              <div className="text-[12.5px] font-medium text-[var(--text-main)]">正在检查最新版本…</div>
              <div className="text-[11px] text-[var(--text-faint)]">
                读取 releases/latest/download/latest.json
              </div>
            </div>
          )}

          {!info && !checking && error && (
            <div className="rounded-[11px] px-3 py-3" style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.25)" }}>
              <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[#fca5a5]">
                <TriangleAlert size={15} />
                检查更新失败
              </div>
              <div className="mt-1.5 text-[11.5px] leading-relaxed text-[var(--text-sub)]">{error}</div>
              <div className="mt-2.5">
                <button type="button" className="btn btn-sm" disabled={checking} onClick={() => void checkUpdate()}>
                  <RotateCcw size={13} />
                  重试检查
                </button>
              </div>
            </div>
          )}

          {info && (
            <>
              <div
                className="flex items-center gap-3 rounded-[12px] px-3 py-3"
                style={{
                  background: hasUpdate
                    ? "linear-gradient(135deg, rgba(59,130,246,0.16), rgba(34,197,94,0.10))"
                    : "rgba(34,197,94,0.07)",
                  border: hasUpdate ? "1px solid rgba(96,165,250,0.30)" : "1px solid rgba(34,197,94,0.22)",
                }}
              >
                <span
                  className="flex h-[38px] w-[38px] flex-shrink-0 items-center justify-center rounded-[11px]"
                  style={{
                    background: hasUpdate
                      ? "linear-gradient(145deg,#3b82f6,#1d4ed8)"
                      : "linear-gradient(145deg,#22c55e,#15803d)",
                    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.22)",
                  }}
                >
                  {hasUpdate ? (
                    <Sparkles size={19} className="text-white" />
                  ) : (
                    <CheckCircle2 size={19} className="text-white" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px] font-semibold text-white">
                    {hasUpdate ? `发现新版本 v${info.latestVersion}` : "当前已是最新版本"}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-[var(--text-sub)]">
                    当前版本 <span className="mono text-[var(--text-main)]">v{current}</span>
                    {hasUpdate ? (
                      <>
                        {" "}→ 最新版本 <span className="mono text-[#86efac]">v{info.latestVersion}</span>
                      </>
                    ) : (
                      <> · 与官方最新发布一致</>
                    )}
                  </div>
                </div>
              </div>

              {error && (
                <div
                  className="mt-2 flex items-start gap-1.5 rounded-[9px] px-2.5 py-2 text-[11px] leading-snug"
                  style={{ background: "rgba(239,68,68,0.10)", border: "1px solid rgba(239,68,68,0.28)", color: "#fca5a5" }}
                >
                  <TriangleAlert size={13} className="mt-[1px] flex-shrink-0 text-[#f87171]" />
                  <span className="min-w-0 flex-1 break-words">
                    {stage === "error" ? "更新失败：" : "检查更新失败（显示上次结果）："}
                    {error}
                  </span>
                </div>
              )}

              <div className="mt-3 rounded-[11px] border border-[var(--border)] bg-black/25 p-3">
                <div className="flex items-center gap-2">
                  <span className="text-[12px] font-medium text-[var(--text-main)]">
                    {info.releaseName || `Chaos X Code ${info.releaseTag}`}
                  </span>
                  <span className="chip !h-[18px] !px-1.5 !text-[10px] mono">v{info.latestVersion}</span>
                  <span className="ml-auto text-[10.5px] text-[var(--text-faint)]">
                    {info.publishedAt ? formatTime(info.publishedAt) : ""}
                  </span>
                </div>
                <div className="mt-2 max-h-[210px] overflow-y-auto whitespace-pre-wrap text-[11.5px] leading-relaxed text-[var(--text-sub)]">
                  {info.releaseNotes.trim() ||
                    (hasUpdate ? "该版本没有填写发布说明。" : "当前版本已是最新，无需更新。")}
                </div>
                {hasUpdate && (
                  <div className="mt-2.5 flex items-center gap-2 rounded-[9px] border border-[rgba(96,165,250,0.22)] bg-[rgba(59,130,246,0.08)] px-2.5 py-2 text-[10.5px] leading-relaxed text-[var(--text-sub)]">
                    <ShieldCheck size={14} className="flex-shrink-0 text-[#86efac]" />
                    <span>
                      安装包：<span className="mono">ChaosXCode_Setup_v{info.latestVersion}.exe</span>
                      。点击「安装更新」后在应用内后台下载（不跳转 GitHub）并校验官方签名与 SHA-256，随后静默安装并自动重启。
                    </span>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] px-4 py-3">
          <div className="min-w-0 text-[10.5px] text-[var(--text-faint)]">
            当前 v{current}
            {info?.checkedAt ? ` · 检查于 ${formatTime(info.checkedAt)}` : ""}
          </div>
          <div className="flex flex-shrink-0 items-center gap-1.5">
            <button type="button" className="btn btn-ghost btn-sm" disabled={checking || installing} onClick={() => void checkUpdate()}>
              <RefreshCw size={13} className={checking ? "spin" : ""} />
              {checking ? "检查中…" : "重新检查"}
            </button>
            {hasUpdate ? (
              <>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm !px-2.5"
                  onClick={() => void openUpdateUrl(releaseUrl)}
                  title="在默认浏览器中查看 GitHub Release 页面（仅辅助入口，更新无需离开应用）"
                >
                  <ExternalLink size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={installing}
                  onClick={() => void startUpdateInstall()}
                  title="应用内后台下载、校验签名并静默安装，完成后自动重启"
                >
                  {installing ? <Loader2 size={13} className="spin" /> : <Download size={13} />}
                  {installing ? "正在更新…" : error ? `重试安装更新 v${info.latestVersion}` : `安装更新 v${info.latestVersion}`}
                </button>
              </>
            ) : (
              <span className="flex items-center gap-1.5 text-[11px] text-[#86efac]">
                <CheckCircle2 size={13} />
                当前已是最新版本
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
