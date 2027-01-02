import { useEffect, useRef, useState } from "react";
import {
  Bell,
  Blocks,
  Bot,
  CheckCircle2,
  CircleDashed,
  Clock3,
  Compass,
  FolderOpen,
  FolderPlus,
  Library,
  PanelLeftClose,
  PanelLeftOpen,
  PencilLine,
  Plus,
  Settings,
  SquarePen,
  Trash2,
  XCircle,
} from "lucide-react";
import { useApp } from "../stores/useApp";
import { formatTime } from "../services/format";
import type { Thread } from "../services/types";
import { LogoMark } from "./Logo";

function ThreadDot({ thread, running, waiting }: { thread: Thread; running: boolean; waiting: boolean }) {
  if (running || thread.status === "running") return <span className="dot dot-accent dot-pulse" />;
  if (waiting || thread.status === "waiting_approval") return <span className="dot dot-warning dot-pulse" />;
  if (thread.status === "completed") return <CheckCircle2 size={13} className="flex-shrink-0 text-[var(--success)]" />;
  if (thread.status === "failed") return <XCircle size={13} className="flex-shrink-0 text-[var(--danger)]" />;
  return <CircleDashed size={13} className="flex-shrink-0 text-[var(--text-faint)]" />;
}

/**
 * v0.1.13：WorkBuddy 风格左侧栏。
 * 自上而下：品牌 / 发现应用 / 新建任务 / 功能入口 / 置顶 / 项目 / 今天会话 / 用户与设置通知。
 */
export function LeftSidebar() {
  const collapsed = useApp((s) => s.sidebarCollapsed);
  const toggleSidebar = useApp((s) => s.toggleSidebar);
  const workspace = useApp((s) => s.workspace);
  const projects = useApp((s) => s.projects);
  const openWorkspacePath = useApp((s) => s.openWorkspacePath);
  const selectWorkspace = useApp((s) => s.selectWorkspace);
  const threads = useApp((s) => s.threads);
  const activeThreadId = useApp((s) => s.activeThreadId);
  const selectThread = useApp((s) => s.selectThread);
  const deleteThread = useApp((s) => s.deleteThread);
  const renameThread = useApp((s) => s.renameThread);
  const runningThreads = useApp((s) => s.runningThreads);
  const waitingApprovals = useApp((s) => s.waitingApprovals);
  const openResource = useApp((s) => s.openResource);
  const resourcesOpen = useApp((s) => s.resourceOpen);
  const resourceTab = useApp((s) => s.resourceTab);
  const notes = useApp((s) => s.notes);
  const automations = useApp((s) => s.automations);
  const openSettingsPage = useApp((s) => s.openSettingsPage);
  const settingsPageOpen = useApp((s) => s.settingsPageOpen);
  const setSettingsPageOpen = useApp((s) => s.setSettingsPageOpen);
  const openUpdateUrl = useApp((s) => s.openUpdateUrl);
  const account = useApp((s) => s.account);
  const setAccountModalOpen = useApp((s) => s.setAccountModalOpen);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const renameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renamingId) {
      renameRef.current?.focus();
      renameRef.current?.select();
    }
  }, [renamingId]);

  const primaryNav = [
    {
      id: "assistant",
      label: "助理",
      beta: true,
      icon: Bot,
      active: resourcesOpen && resourceTab === "board",
      onClick: () => openResource("board"),
    },
    {
      id: "connectors",
      label: "专家技能 · 连接器",
      icon: Blocks,
      active: resourcesOpen && resourceTab === "plugins",
      onClick: () => openResource("plugins"),
    },
    {
      id: "automations",
      label: "定时任务",
      icon: Clock3,
      active: resourcesOpen && resourceTab === "automations",
      badge: automations.length || undefined,
      onClick: () => openResource("automations"),
    },
    {
      id: "knowledge",
      label: "资料库",
      icon: Library,
      active: resourcesOpen && resourceTab === "knowledge",
      badge: notes.length || undefined,
      onClick: () => openResource("knowledge"),
    },
    {
      id: "discover",
      label: "发现",
      icon: Compass,
      active: false,
      onClick: () => void openUpdateUrl("https://github.com/HHH201416/chaos-x-code/releases"),
    },
  ];

  const startRename = (t: Thread) => {
    setRenamingId(t.id);
    setRenameValue(t.title || "");
  };
  const commitRename = (id: string) => {
    const next = renameValue.trim();
    setRenamingId(null);
    if (next) void renameThread(id, next);
  };
  const startNewTask = () => {
    // v0.1.13：新建任务回到 WorkBuddy 风格首页（不预先创建空会话，发送第一条消息时再建会话）。
    useApp.setState({ activeThreadId: null, settingsPageOpen: false, draft: "" });
  };
  const displayName = account?.loggedIn ? account.displayName || account.email || "已登录" : "未登录";
  const avatarLetter = (account?.loggedIn ? (account.displayName || account.email || "U").trim().slice(0, 1) : "我").toUpperCase();

  if (collapsed) {
    return (
      <aside className="wb-sidebar is-collapsed">
        <button type="button" className="wb-rail-btn" title="展开侧边栏" onClick={toggleSidebar}>
          <PanelLeftOpen size={17} />
        </button>
        <div className="wb-side-logo" title="Chaos X Code">
          <LogoMark size={22} />
        </div>
        <button type="button" className="wb-rail-btn is-primary" title="新建任务" onClick={startNewTask}>
          <Plus size={18} />
        </button>
        <div className="wb-side-sep" />
        {primaryNav.map((item) => {
          const Icon = item.icon;
          return (
            <button key={item.id} type="button" className={`wb-rail-btn relative ${item.active ? "active" : ""}`} title={item.label} onClick={item.onClick}>
              <Icon size={17} />
              {item.badge ? <span className="wb-rail-dot" /> : null}
            </button>
          );
        })}
        <div className="wb-side-spacer" />
        <button type="button" className="wb-rail-btn" title="设置" onClick={() => openSettingsPage("general")}>
          <Settings size={17} />
        </button>
        <button type="button" className="wb-rail-btn" title="通知" onClick={() => openSettingsPage("general")}>
          <Bell size={17} />
        </button>
      </aside>
    );
  }

  return (
    <aside className="wb-sidebar">
      {/* 品牌 + 收起 */}
      <div className="wb-side-head">
        <div className="wb-brand">
          <LogoMark size={24} />
          <span className="wb-brand-name">Chaos X Code</span>
        </div>
        <button type="button" className="wb-side-collapse" title="收起侧边栏" onClick={toggleSidebar}>
          <PanelLeftClose size={16} />
        </button>
      </div>

      {/* 发现应用 */}
      <button
        type="button"
        className="wb-discover-btn"
        onClick={() => void openUpdateUrl("https://github.com/HHH201416/chaos-x-code/releases")}
        title="发现新版本与更多应用"
      >
        <Compass size={15} />
        <span>发现应用</span>
      </button>

      {/* 新建任务 */}
      <button type="button" className="wb-newtask-btn" onClick={startNewTask} title="新建任务 (Ctrl+N)">
        <SquarePen size={15} />
        <span>新建任务</span>
      </button>

      {/* 功能入口 */}
      <nav className="wb-side-nav">
        {primaryNav.map((item) => {
          const Icon = item.icon;
          return (
            <button key={item.id} type="button" className={`wb-nav-item ${item.active ? "is-active" : ""}`} onClick={item.onClick} title={item.label}>
              <Icon size={15.5} className="flex-shrink-0" />
              <span className="truncate">{item.label}</span>
              {item.beta && <span className="wb-nav-beta">Beta</span>}
              {item.badge ? <span className="wb-nav-count">{item.badge}</span> : null}
            </button>
          );
        })}
      </nav>

      {/* 置顶 / 项目 / 今天 */}
      <div className="wb-side-scroll scroll">
        <div className="wb-side-section">
          <div className="wb-side-label">
            <span>置顶</span>
            <button
              type="button"
              className="wb-side-add"
              title="添加工作区"
              onClick={() => void selectWorkspace()}
            >
              <FolderPlus size={13} />
            </button>
          </div>
          <button
            type="button"
            className={`wb-side-row ${workspace ? "is-active" : "is-muted"}`}
            title={workspace ? `当前工作区：${workspace.path}` : "选择工作区"}
            onClick={() => (workspace ? undefined : void selectWorkspace())}
          >
            <FolderOpen size={14} className="flex-shrink-0" />
            <span className="truncate">{workspace ? workspace.name : "选择工作区"}</span>
          </button>
          <div className="wb-side-hint">设置新开栏 · 添加工作区</div>
        </div>

        {projects.length > 0 && (
          <div className="wb-side-section">
            <div className="wb-side-label">
              <span>项目</span>
            </div>
            {projects.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`wb-side-row ${workspace?.id === p.id ? "is-active" : ""}`}
                title={p.path}
                onClick={() => {
                  setSettingsPageOpen(false);
                  void openWorkspacePath(p.path);
                }}
              >
                <FolderOpen size={14} className="flex-shrink-0" />
                <span className="truncate">{p.name}</span>
              </button>
            ))}
          </div>
        )}

        <div className="wb-side-section">
          <div className="wb-side-label">
            <span>今天</span>
            <span className="wb-side-count">{threads.length}</span>
          </div>
          {threads.length === 0 && <div className="wb-side-empty">还没有任务，点击上方「新建任务」开始。</div>}
          {threads.map((t) => {
            const active = activeThreadId === t.id && !settingsPageOpen;
            const running = !!runningThreads[t.id];
            const waiting = !!waitingApprovals[t.id];
            const isRenaming = renamingId === t.id;
            return (
              <div
                key={t.id}
                role="button"
                tabIndex={0}
                onClick={() => {
                  if (isRenaming) return;
                  setSettingsPageOpen(false);
                  void selectThread(t.id);
                }}
                onDoubleClick={() => startRename(t)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isRenaming) {
                    setSettingsPageOpen(false);
                    void selectThread(t.id);
                  }
                }}
                className={`wb-thread-row group ${active ? "is-active" : ""}`}
              >
                <ThreadDot thread={t} running={running} waiting={waiting} />
                <div className="min-w-0 flex-1">
                  {isRenaming ? (
                    <input
                      ref={renameRef}
                      className="wb-inline-input"
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={() => commitRename(t.id)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") commitRename(t.id);
                        if (e.key === "Escape") setRenamingId(null);
                      }}
                    />
                  ) : (
                    <div className="truncate text-[12.5px] leading-[1.35]">{t.title || "新任务"}</div>
                  )}
                  <div className="wb-thread-meta">
                    <span>{waiting ? "等待审批" : running ? "运行中" : formatTime(t.updatedAt)}</span>
                  </div>
                </div>
                <div className="wb-thread-actions">
                  <button
                    type="button"
                    title="重命名任务"
                    onClick={(e) => {
                      e.stopPropagation();
                      startRename(t);
                    }}
                  >
                    <PencilLine size={12.5} />
                  </button>
                  <button
                    type="button"
                    title="删除任务"
                    onClick={(e) => {
                      e.stopPropagation();
                      void deleteThread(t.id);
                    }}
                  >
                    <Trash2 size={12.5} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 底部用户区 */}
      <div className="wb-side-foot">
        <button
          type="button"
          className="wb-user-btn"
          title={account?.loggedIn ? `账号：${account.displayName || account.email}` : "点击登录 / 注册"}
          onClick={() => setAccountModalOpen(true)}
        >
          <span className="wb-avatar">{avatarLetter}</span>
          <span className="min-w-0 flex-1 truncate text-left">{displayName}</span>
        </button>
        <button type="button" className="wb-foot-icon" title="设置" onClick={() => openSettingsPage("general")}>
          <Settings size={16} />
        </button>
        <button type="button" className="wb-foot-icon relative" title="通知" onClick={() => openSettingsPage("general")}>
          <Bell size={16} />
          <span className="wb-status-dot" />
        </button>
      </div>
    </aside>
  );
}
