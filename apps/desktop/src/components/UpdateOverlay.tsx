import { Download, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import { useApp } from "../stores/useApp";
import { formatBytes } from "../services/format";
import { LogoMark } from "./Logo";

/**
 * Full-window centered overlay shown while the updater downloads, verifies and
 * silently installs a new version. The native installer window is never shown;
 * after the app exits, a matching centered WPF overlay stays on screen until
 * the new build starts automatically.
 */
export function UpdateOverlay() {
  const installing = useApp((s) => s.updateInstalling);
  const stage = useApp((s) => s.updateStage);
  const installVersion = useApp((s) => s.updateInstallVersion);
  const latestVersion = useApp((s) => s.updateInfo?.latestVersion);
  const version = installVersion || latestVersion || "";
  const downloaded = useApp((s) => s.updateDownloaded);
  const total = useApp((s) => s.updateTotal);
  const percent = useApp((s) => s.updatePercent);
  const message = useApp((s) => s.updateMessage);

  if (!installing) return null;

  const pct = Math.max(0, Math.min(100, percent || (total > 0 ? (downloaded / total) * 100 : 0)));
  const isDownloading = stage === "downloading";
  const isVerifying = stage === "verifying";
  const isDownloaded = stage === "downloaded";
  const isInstalling = stage === "installing";
  const isRelaunching = stage === "relaunching";
  const stageLabel = isDownloading
    ? `正在后台下载安装包${total > 0 ? ` ${formatBytes(downloaded)} / ${formatBytes(total)}` : ""}`
    : isVerifying
      ? "正在校验签名与 SHA-256"
      : isDownloaded
        ? "校验通过，准备静默安装"
        : isInstalling
          ? "正在后台静默安装，完成后将自动重启应用"
          : isRelaunching
            ? "安装完成，正在重启进入新版本…"
            : stage === "checking"
              ? "正在获取最新版本信息"
              : "正在准备更新";

  return (
    <div
      className="anim-fade fixed inset-0 z-[130] flex items-center justify-center p-6"
      style={{ background: "rgba(3,6,12,0.88)", backdropFilter: "blur(10px)" }}
      role="dialog"
      aria-modal="true"
      aria-label="Chaos X Code 正在安装更新"
    >
      <div
        className="panel anim-pop w-full max-w-[560px] !rounded-[20px]"
        style={{
          boxShadow: "0 28px 90px rgba(0,0,0,0.65), 0 0 0 1px rgba(96,165,250,0.18)",
          background: "linear-gradient(180deg, rgba(20,29,46,0.99), rgba(11,15,23,0.99))",
        }}
      >
        <div className="flex flex-col items-center px-8 pb-7 pt-8 text-center">
          <div className="relative">
            <div
              className="flex h-[68px] w-[68px] items-center justify-center rounded-[20px]"
              style={{
                background: "linear-gradient(145deg, rgba(59,130,246,0.24), rgba(124,58,237,0.16))",
                border: "1px solid rgba(96,165,250,0.32)",
                boxShadow: "0 16px 44px rgba(59,130,246,0.22)",
              }}
            >
              <LogoMark size={44} />
            </div>
            <span className="absolute -bottom-1.5 -right-1.5 flex h-[26px] w-[26px] items-center justify-center rounded-full border border-[rgba(96,165,250,0.35)] bg-[#0b0f17] text-[var(--accent-bright)]">
              <RefreshCw size={13} className="spin" />
            </span>
          </div>

          <div className="mt-5 text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--accent-bright)]">
            Chaos X Code 自动更新
          </div>
          <h2 className="mt-2 text-[21px] font-semibold tracking-[-0.01em] text-white">
            Chaos X Code 正在安装更新，请稍后
          </h2>
          <div className="mt-2 text-[12.5px] text-[var(--text-sub)]">
            {version ? (
              <>
                新版本 <span className="mono font-semibold text-[#86efac]">v{version.replace(/^v/i, "")}</span>
                <span className="mx-1.5 text-[var(--text-faint)]">·</span>
              </>
            ) : (
              "新版本 · "
            )}
            全程静默安装，完成后将自动重启应用
          </div>

          <div className="mt-6 w-full rounded-[14px] border border-[var(--border)] bg-black/25 px-4 py-4">
            <div className="flex items-center justify-between text-[11.5px]">
              <span className="flex items-center gap-1.5 text-[var(--text-main)]">
                {isInstalling ? (
                  <Sparkles size={13} className="text-[var(--accent-bright)]" />
                ) : isVerifying ? (
                  <ShieldCheck size={13} className="text-[#86efac]" />
                ) : (
                  <Download size={13} className="text-[var(--accent-bright)]" />
                )}
                {stageLabel}
              </span>
              <span className="mono text-[11px] text-[var(--text-faint)]">
                {isInstalling || isRelaunching ? (isRelaunching ? "重启中" : "安装中") : `${Math.round(pct)}%`}
              </span>
            </div>
            <div className="mt-2.5 h-[6px] w-full overflow-hidden rounded-full bg-white/[0.06]">
              {isInstalling || isRelaunching ? (
                <div
                  className="h-full w-1/2 rounded-full"
                  style={{
                    background: "linear-gradient(90deg, #3b82f6, #86efac)",
                    animation: "updateBar 1.35s ease-in-out infinite",
                  }}
                />
              ) : (
                <div
                  className="h-full rounded-full transition-[width] duration-200 ease-out"
                  style={{
                    width: `${Math.max(isVerifying ? 100 : pct, stage === "checking" ? 6 : 2)}%`,
                    background: "linear-gradient(90deg, #3b82f6, #60a5fa, #86efac)",
                    boxShadow: "0 0 12px rgba(96,165,250,0.45)",
                  }}
                />
              )}
            </div>
            <div className="mt-2.5 text-left text-[10.5px] leading-relaxed text-[var(--text-faint)]">
              {isInstalling ? (
                "应用即将暂时退出，屏幕中央会继续显示安装提示；安装向导不会弹出，安装完成后 Chaos X Code 会自动重新打开。"
              ) : isRelaunching ? (
                "安装程序已接管更新，应用会自动重新启动并显示新版本号。"
              ) : (
                <>
                  {message && (
                    <span className="mb-1 block text-[var(--text-sub)]">{message}</span>
                  )}
                  <span className="block">
                    华为云镜像优先，失败或超时会自动切换 GitHub 主线路与备用镜像；每条线路均校验 minisign 官方签名与版本绑定，校验不通过的安装包会被立即丢弃，不会显示安装向导。
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="mt-4 text-[10.5px] text-[var(--text-faint)]">
            请勿关闭应用或电脑 · 通常 10–40 秒，网络异常时自动切换线路
          </div>
        </div>
      </div>

      <style>{`@keyframes updateBar { 0% { transform: translateX(-110%); } 50% { transform: translateX(70%); } 100% { transform: translateX(210%); } }`}</style>
    </div>
  );
}
