import { useEffect, type ReactNode } from "react";
import { ShieldAlert } from "lucide-react";
import { useApp } from "./stores/useApp";
import { useMods } from "./stores/useMods";
import { api } from "./services/api";
import type { KernelTamper } from "./services/types";
import { TopBar } from "./components/TopBar";
import { LeftSidebar } from "./components/LeftSidebar";
import { ChatPanel } from "./components/ChatPanel";
import { WorkbenchPanel } from "./components/WorkbenchPanel";
import { WorkBuddyHome } from "./components/WorkBuddyHome";
import { SettingsPanel } from "./components/SettingsPanel";
import { StatusBar } from "./components/StatusBar";
import { SettingsModal } from "./components/SettingsModal";
import { UpdateModal } from "./components/UpdateModal";
import { UpdateOverlay } from "./components/UpdateOverlay";
import { ResourceCenter } from "./components/ResourceCenter";
import { AccountModal } from "./components/AccountModal";
import { Toasts } from "./components/Toasts";
import { LogoMark } from "./components/Logo";
import { applyPrefs, loadPrefs } from "./services/prefs";

function BootScreen({ label = "正在加载工作台与本地数据…" }: { label?: string }) {
  return (
    <div className="app-shell">
      <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-4">
        <div className="anim-pop flex h-[68px] w-[68px] items-center justify-center rounded-[20px]" style={{ background: "linear-gradient(145deg, rgba(59,130,246,0.2), rgba(124,58,237,0.14))", border: "1px solid rgba(96,165,250,0.3)", boxShadow: "0 16px 44px rgba(59,130,246,0.25)" }}>
          <LogoMark size={44} />
        </div>
        <div className="text-center">
          <div className="text-[17px] font-semibold tracking-[-0.01em] text-white">
            Chaos <span className="text-[var(--accent-bright)]">X</span> Code
          </div>
          <div className="mt-1 text-[12px] text-[var(--text-sub)]">{label}</div>
        </div>
        <div className="flex gap-1.5">
          {[0, 1, 2].map((i) => (
            <span key={i} className="dot dot-accent dot-pulse h-[6px] w-[6px]" style={{ animationDelay: `${i * 0.18}s` }} />
          ))}
        </div>
      </div>
    </div>
  );
}

interface TamperLockProps {
  eyebrow: string;
  title: string;
  description: ReactNode;
  violations: KernelTamper[];
  detail: string;
  checkedAt?: string | null;
  busy?: boolean;
  onRecheck: () => void;
}

/**
 * Full-screen tamper lock page shared by the kernel integrity failure gate and
 * v0.1.11 kernel force-protection mode: replaces the whole interface so no
 * operation can be performed while locked.
 */
function TamperLockScreen({ eyebrow, title, description, violations, detail, checkedAt, busy, onRecheck }: TamperLockProps) {
  return (
    <div className="app-shell">
      <div className="relative z-10 flex flex-1 items-center justify-center p-6">
        <div
          className="panel anim-pop w-full max-w-[620px] !rounded-[18px] p-6"
          style={{ border: "1px solid rgba(239,68,68,0.4)", background: "linear-gradient(180deg, rgba(38,18,22,0.98), rgba(15,11,15,0.98))", boxShadow: "0 28px 90px rgba(0,0,0,0.6)" }}
        >
          <div className="flex items-start gap-3">
            <span className="flex h-[42px] w-[42px] flex-shrink-0 items-center justify-center rounded-[12px]" style={{ background: "rgba(239,68,68,0.16)", border: "1px solid rgba(239,68,68,0.35)" }}>
              <ShieldAlert size={22} className="text-[#fca5a5]" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#fca5a5]">{eyebrow}</div>
              <h1 className="mt-1 text-[18px] font-semibold text-white">{title}</h1>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--text-sub)]">{description}</p>
            </div>
          </div>

          <div className="scroll mt-4 max-h-[240px] space-y-1.5 overflow-y-auto">
            {violations.length === 0 ? (
              <div className="rounded-[9px] border border-[var(--border)] bg-black/25 px-3 py-2 text-[11.5px] text-[var(--text-sub)]">{detail || "校验失败"}</div>
            ) : (
              violations.map((t) => (
                <div key={`${t.path}-${t.reason}`} className="rounded-[9px] border border-[rgba(239,68,68,0.28)] bg-[rgba(239,68,68,0.06)] px-3 py-2 text-[11px]">
                  <div className="mono break-all font-semibold text-[#fecaca]">{t.path}</div>
                  <div className="mt-0.5 text-[var(--text-sub)]">{t.reason}</div>
                  <div className="mono mt-0.5 break-all text-[10px] text-[var(--text-faint)]">
                    expected {String(t.expected || "").slice(0, 16)}… · actual {String(t.actual || "").slice(0, 16)}…
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="mt-4 flex items-center gap-2">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={onRecheck}>
              {busy ? "校验中…" : "重新校验"}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => window.close()}>
              退出应用
            </button>
            <span className="ml-auto text-[10.5px] text-[var(--text-faint)]">校验时间 {checkedAt ? new Date(checkedAt).toLocaleString() : "—"}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Startup gate: refuses to launch when immutable kernel files fail the SHA-256 lock check. */
function KernelBlockedScreen() {
  const kernel = useMods((s) => s.kernel);
  const verifyKernel = useMods((s) => s.verifyKernel);
  const kernelChecking = useMods((s) => s.kernelChecking);
  if (!kernel) return null;
  return (
    <TamperLockScreen
      eyebrow="Immutable Kernel Lock"
      title="内核完整性校验失败，已拒绝启动"
      description={
        <>
          安全文件（主进程入口、preload、<span className="mono">src/kernel/</span>、安全扫描器、审批门与沙箱模块）受只读哈希锁定。
          检测到以下文件与 <span className="mono">kernel.lock.json</span> 记录不一致，应用已停止加载以避免被篡改的内核运行。
          请恢复这些文件到官方版本后重新校验。
        </>
      }
      violations={kernel.tampered}
      detail={kernel.detail}
      checkedAt={kernel.checkedAt}
      busy={kernelChecking}
      onRecheck={() => void verifyKernel()}
    />
  );
}

/**
 * v0.1.11 global lock page: the watcher detected the install directory or the
 * data directory (%USERPROFILE%\.chaos) being deleted or edited. The whole
 * interface is replaced, all operations are frozen.
 */
function ForceLockedScreen() {
  const forceLock = useMods((s) => s.forceLock);
  const recheckForceLock = useMods((s) => s.recheckForceLock);
  const verifyKernel = useMods((s) => s.verifyKernel);
  const busy = useMods((s) => s.forceLockChecking);
  if (!forceLock?.active) return null;
  return (
    <TamperLockScreen
      eyebrow="Kernel Force Protection"
      title="检测到内核被篡改，已进入内核强制保护模式"
      description={
        <>
          持续监控检测到 <b className="text-[var(--text-main)]">安装目录</b> 或{" "}
          <b className="text-[var(--text-main)]">数据目录（<span className="mono">%USERPROFILE%\.chaos</span>）</b>{" "}
          中的文件被删除或编辑。为避免被篡改的程序与数据继续运行，应用已冻结全部操作并进入全局锁定页面。
          请恢复被修改 / 删除的文件（或重新安装官方版本）后点击「重新校验」，或退出应用。
        </>
      }
      violations={forceLock.violations}
      detail={forceLock.detail}
      checkedAt={forceLock.triggeredAt}
      busy={busy}
      onRecheck={() => {
        void (async () => {
          const st = await recheckForceLock();
          if (st && !st.active) await verifyKernel();
        })();
      }}
    />
  );
}

export default function App() {
  const ready = useApp((s) => s.ready);
  const init = useApp((s) => s.init);
  const activeThreadId = useApp((s) => s.activeThreadId);
  const settingsPageOpen = useApp((s) => s.settingsPageOpen);
  const kernel = useMods((s) => s.kernel);
  const kernelChecked = useMods((s) => s.kernelChecked);
  const forceLock = useMods((s) => s.forceLock);

  useEffect(() => {
    void init();
    // v0.1.13：恢复本机界面偏好（字号、链接打开方式、代理模式等）。
    applyPrefs(loadPrefs());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Startup immutable-kernel verification + Mod hot reload polling.
  useEffect(() => {
    void useMods.getState().verifyKernel();
    void useMods.getState().refreshForceLock();
    useMods.getState().startPolling();
    // v0.1.10: re-verify when the anti-tamper watchdog detects/re-locks the .chaos root.
    const offProtection = api.onKernelProtection(() => {
      void useMods.getState().verifyKernel();
    });
    // v0.1.11: enter the global lock page the moment tampering is detected.
    const offForceLock = api.onKernelForceLock((payload) => {
      useMods.getState().applyForceLock(payload);
    });
    return () => {
      offProtection();
      offForceLock();
      useMods.getState().stopPolling();
    };
  }, []);

  // In-app automation scheduler: every 30s checks enabled automations whose interval elapsed.
  useEffect(() => {
    const timer = window.setInterval(() => {
      // v0.1.11: 内核强制保护模式激活时冻结一切操作，不执行任何自动化任务。
      if (useMods.getState().forceLock?.active) return;
      void useApp.getState().runDueAutomations();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Global lock first: replaces the entire interface so nothing can be operated.
  if (forceLock?.active) return <ForceLockedScreen />;
  if (kernelChecked && kernel && !kernel.ok) return <KernelBlockedScreen />;
  if (!ready || !kernelChecked) return <BootScreen label={!ready ? "正在加载工作台与本地数据…" : "正在校验不可变内核完整性…"} />;

  return (
    <div className="app-shell">
      <TopBar />
      {settingsPageOpen ? (
        <div className="app-body app-body-settings">
          <SettingsPanel />
        </div>
      ) : (
        <div className="app-body">
          <LeftSidebar />
          {activeThreadId ? (
            <>
              <ChatPanel />
              <WorkbenchPanel />
            </>
          ) : (
            <WorkBuddyHome />
          )}
        </div>
      )}
      <StatusBar />
      <SettingsModal />
      <UpdateModal />
      <UpdateOverlay />
      <ResourceCenter />
      <AccountModal />
      <Toasts />
    </div>
  );
}
