import { useEffect } from "react";
import { CheckCircle2, Download, ExternalLink, RefreshCw, Sparkles, TriangleAlert, X } from "lucide-react";
import { useApp } from "../stores/useApp";
import { formatBytes, formatTime } from "../services/format";
import { LogoMark } from "./Logo";

const RELEASES_PAGE = "https://github.com/HHH201416/chaos-x-code/releases";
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
  const releaseUrl = info?.releaseUrl || RELEASES_PAGE;
  const repoUrl = info?.repoUrl || REPO_PAGE;
  const assets = (info?.assets || []).filter((a) => /\.(exe|zip|txt)$/i.test(a.name));

  return (
    <div
      className="anim-fade fixed inset-0 z-[85] flex items-center justify-center p-6"
      style={{ background: "rgba(3,6,12,0.62)", backdropFilter: "blur(6px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        className="panel anim-pop w-full max-w-[520px] !rounded-[16px]"
        style={{ boxShadow: "var(--shadow-pop)", background: "linear-gradient(180deg, rgba(23,32,50,0.99), rgba(14,20,33,0.99))" }}
      >
        <div className="panel-header !h-[52px]">
          <div className="flex items-center gap-2.5">
            <LogoMark size={24} />
            <div>
              <div className="text-[13.5px] font-semibold text-white">检查更新</div>
              <div className="text-[11px] text-[var(--text-faint)]">更新源：GitHub Releases · HHH201416/chaos-x-code</div>
            </div>
          </div>
          <button type="button" className="icon-btn" title="关闭" onClick={() => setOpen(false)}>
            <X size={17} />
          </button>
        </div>

        <div className="scroll max-h-[62vh] overflow-y-auto px-4 py-3.5">
          {!info && checking && (
            <div className="flex flex-col items-center gap-2.5 py-8">
              <RefreshCw size={22} className="spin text-[var(--accent-bright)]" />
              <div className="text-[12.5px] font-medium text-[var(--text-main)]">正在从 GitHub 获取最新版本…</div>
              <div className="text-[11px] text-[var(--text-faint)]">GET /repos/HHH201416/chaos-x-code/releases/latest</div>
            </div>
          )}

          {!info && !checking && error && (
            <div className="rounded-[11px] px-3 py-3" style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.25)" }}>
              <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[#fca5a5]">
                <TriangleAlert size={15} />
                检查更新失败
              </div>
              <div className="mt-1.5 text-[11.5px] leading-relaxed text-[var(--text-sub)]">{error}</div>
              <div className="mt-2 text-[11px] leading-relaxed text-[var(--text-faint)]">
                你可以重试，或直接前往 GitHub Releases 页面手动下载最新安装包。
              </div>
            </div>
          )}

          {info && (
            <>
              <div
                className="flex items-center gap-3 rounded-[12px] px-3 py-3"
                style={{
                  background: info.hasUpdate ? "linear-gradient(135deg, rgba(59,130,246,0.16), rgba(34,197,94,0.10))" : "rgba(34,197,94,0.07)",
                  border: info.hasUpdate ? "1px solid rgba(96,165,250,0.30)" : "1px solid rgba(34,197,94,0.22)",
                }}
              >
                <span
                  className="flex h-[38px] w-[38px] flex-shrink-0 items-center justify-center rounded-[11px]"
                  style={{
                    background: info.hasUpdate ? "linear-gradient(145deg,#3b82f6,#1d4ed8)" : "linear-gradient(145deg,#22c55e,#15803d)",
                    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.22)",
                  }}
                >
                  {info.hasUpdate ? <Sparkles size={19} className="text-white" /> : <CheckCircle2 size={19} className="text-white" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px] font-semibold text-white">
                    {info.hasUpdate ? `发现新版本 v${info.latestVersion}` : "已是最新版本"}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-[var(--text-sub)]">
                    当前版本 <span className="mono text-[var(--text-main)]">v{current}</span>
                    {info.hasUpdate ? (
                      <>
                        {" "}→ 最新版本 <span className="mono text-[#86efac]">v{info.latestVersion}</span>
                      </>
                    ) : (
                      <> · 与 GitHub 最新发布一致</>
                    )}
                  </div>
                </div>
              </div>

              {error && (
                <div className="mt-2 flex items-start gap-1.5 rounded-[9px] px-2.5 py-2 text-[11px] leading-snug" style={{ background: "var(--warning-soft)", border: "1px solid rgba(245,158,11,0.24)", color: "#fde68a" }}>
                  <TriangleAlert size={13} className="mt-[1px] flex-shrink-0 text-[#fcd34d]" />
                  <span>刷新检查失败（显示的是上次结果）：{error}</span>
                </div>
              )}

              <div className="mt-3 rounded-[11px] border border-[var(--border)] bg-black/25 p-3">
                <div className="flex items-center gap-2">
                  <span className="text-[12px] font-medium text-[var(--text-main)]">
                    {info.releaseName || `Chaos X Code ${info.releaseTag}`}
                  </span>
                  <span className="chip !h-[18px] !px-1.5 !text-[10px] mono">{info.releaseTag}</span>
                  <span className="ml-auto text-[10.5px] text-[var(--text-faint)]">
                    {info.publishedAt ? formatTime(info.publishedAt) : ""}
                  </span>
                </div>
                {info.hasUpdate && (
                  <div className="mt-2 max-h-[190px] overflow-y-auto whitespace-pre-wrap text-[11.5px] leading-relaxed text-[var(--text-sub)]">
                    {info.releaseNotes.trim() || "该版本没有填写发布说明，点击下方按钮前往 GitHub 查看。"}
                  </div>
                )}
                {!info.hasUpdate && (
                  <div className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-faint)]">
                    有新版本发布时，这里会显示发布说明与下载入口；也可点击顶部栏的更新按钮随时检查。
                  </div>
                )}
                {info.hasUpdate && assets.length > 0 && (
                  <div className="mt-2.5 space-y-1">
                    {assets.map((a) => (
                      <div key={a.name} className="flex items-center gap-2 rounded-[8px] border border-[var(--border)] bg-white/[0.02] px-2 py-1.5 text-[11px]">
                        <Download size={12.5} className="flex-shrink-0 text-[var(--accent-bright)]" />
                        <span className="mono min-w-0 flex-1 truncate text-[var(--text-main)]">{a.name}</span>
                        <span className="flex-shrink-0 text-[var(--text-faint)]">{a.size ? formatBytes(a.size) : ""}</span>
                        <button type="button" className="btn btn-ghost btn-xs flex-shrink-0" onClick={() => void openUpdateUrl(a.downloadUrl)}>
                          下载
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {info.hasUpdate && (
                  <div className="mt-2.5 rounded-[9px] border border-[rgba(96,165,250,0.22)] bg-[rgba(59,130,246,0.08)] px-2.5 py-2 text-[10.5px] leading-relaxed text-[var(--text-sub)]">
                    点击「立即更新」会自动下载安装包、校验 SHA-256 并在后台静默安装：全程不显示安装向导，安装时屏幕中央显示更新进度，完成后自动重启应用。
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] px-4 py-3">
          <div className="min-w-0 text-[10.5px] text-[var(--text-faint)]">
            当前 v{current} · {info?.checkedAt ? `检查于 ${formatTime(info.checkedAt)}` : "GitHub Releases"}
          </div>
          <div className="flex flex-shrink-0 items-center gap-1.5">
            <button type="button" className="btn btn-ghost btn-sm" disabled={checking} onClick={() => void checkUpdate()}>
              <RefreshCw size={13} className={checking ? "spin" : ""} />
              {checking ? "检查中…" : "重新检查"}
            </button>
            {info?.hasUpdate ? (
              <>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm !px-2.5"
                  onClick={() => void openUpdateUrl(releaseUrl)}
                  title="在默认浏览器中打开 GitHub Release 页面"
                >
                  <ExternalLink size={13} />
                  GitHub
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void startUpdateInstall()}
                  title="自动下载安装包并在后台静默安装，完成后自动重启应用"
                >
                  <Download size={13} />
                  立即更新 v{info.latestVersion}
                </button>
              </>
            ) : (
              <button type="button" className="btn btn-sm" onClick={() => void openUpdateUrl(info ? releaseUrl : repoUrl)}>
                <ExternalLink size={13} />
                GitHub Releases
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
