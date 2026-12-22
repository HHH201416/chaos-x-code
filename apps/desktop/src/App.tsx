import { useEffect } from "react";
import { useApp } from "./stores/useApp";
import { TopBar } from "./components/TopBar";
import { LeftSidebar } from "./components/LeftSidebar";
import { ChatPanel } from "./components/ChatPanel";
import { WorkbenchPanel } from "./components/WorkbenchPanel";
import { StatusBar } from "./components/StatusBar";
import { SettingsModal } from "./components/SettingsModal";
import { UpdateModal } from "./components/UpdateModal";
import { UpdateOverlay } from "./components/UpdateOverlay";
import { ResourceCenter } from "./components/ResourceCenter";
import { AccountModal } from "./components/AccountModal";
import { Toasts } from "./components/Toasts";
import { LogoMark } from "./components/Logo";

function BootScreen() {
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
          <div className="mt-1 text-[12px] text-[var(--text-sub)]">正在加载工作台与本地数据…</div>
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

export default function App() {
  const ready = useApp((s) => s.ready);
  const init = useApp((s) => s.init);

  useEffect(() => {
    void init();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // In-app automation scheduler: every 30s checks enabled automations whose interval elapsed.
  useEffect(() => {
    const timer = window.setInterval(() => {
      void useApp.getState().runDueAutomations();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  if (!ready) return <BootScreen />;

  return (
    <div className="app-shell">
      <TopBar />
      <div className="app-body">
        <LeftSidebar />
        <ChatPanel />
        <WorkbenchPanel />
      </div>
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
