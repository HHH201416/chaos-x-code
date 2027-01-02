import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  FolderOpen,
  FolderPlus,
  Mic,
  Plus,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { useApp } from "../stores/useApp";

interface CategoryDef {
  id: string;
  label: string;
  suggestions: { text: string; prompt: string }[];
}

/**
 * v0.1.13：WorkBuddy 风格首页分类入口。
 * 点击分类只切换下方推荐任务，不会自动发送；点击推荐任务才会创建会话并执行。
 */
const CATEGORIES: CategoryDef[] = [
  {
    id: "doc",
    label: "创作文档",
    suggestions: [
      { text: "帮我起草一份项目说明文档", prompt: "请阅读当前工作区，然后起草一份结构清晰的项目说明文档，包含项目简介、核心功能、目录结构与运行方式。" },
      { text: "把 README 改写成中文版", prompt: "请阅读 README.md，把它改写为简体中文版本，保留原有安装、运行、目录结构与更新日志信息。" },
      { text: "整理一份接口使用说明", prompt: "请梳理当前项目对外提供的接口或命令，并输出一份中文使用说明文档。" },
      { text: "生成一份发布说明", prompt: "请根据当前代码与最近改动，生成一份中文版本发布说明，包含主要变更、修复与升级提示。" },
    ],
  },
  {
    id: "data",
    label: "分析数据",
    suggestions: [
      { text: "分析当前项目的代码规模", prompt: "请统计当前工作区的文件数量、主要语言与代码规模，并给出中文分析报告。" },
      { text: "找出项目里最复杂的三处代码", prompt: "请分析当前工作区的代码复杂度，找出最值得重构的三处，并说明原因与建议。" },
      { text: "汇总最近的 Git 提交", prompt: "请读取最近的 git 提交记录，用中文总结近期改动重点与潜在风险。" },
      { text: "检查依赖与版本情况", prompt: "请检查当前项目的依赖清单与版本配置，指出过时、冲突或存在风险的依赖。" },
    ],
  },
  {
    id: "code",
    label: "代码开发",
    suggestions: [
      { text: "梳理项目结构并说明入口", prompt: "请先列出当前工作区的目录结构，然后总结项目入口、技术栈和关键模块。" },
      { text: "检查未提交的 Git 改动", prompt: "请检查当前工作区的 git status 与 git diff，总结改了哪些文件、各自的风险点是什么。" },
      { text: "搜索 TODO 并修复最重要的一处", prompt: "搜索代码中的 TODO 和 FIXME，挑出最重要的一处说明原因并直接修改代码。" },
      { text: "为关键模块补充单元测试", prompt: "请为当前项目最关键的模块补充单元测试，并运行测试验证结果。" },
    ],
  },
  {
    id: "design",
    label: "设计创意",
    suggestions: [
      { text: "优化这个页面的信息层级", prompt: "请分析当前项目的前端页面结构，提出并实施信息层级与视觉层次优化方案。" },
      { text: "设计一套更清晰的配色方案", prompt: "请为当前项目设计一套更清晰、统一的深色配色方案，并说明各颜色的用途。" },
      { text: "优化空状态与引导文案", prompt: "请检查当前项目的空状态页面，给出并实施更友好的中文引导文案与布局优化。" },
      { text: "为应用设计一个启动页", prompt: "请为当前项目设计并实现一个简洁的启动页，保持与现有界面风格一致。" },
    ],
  },
  {
    id: "media",
    label: "生图生视频",
    suggestions: [
      { text: "生成产品宣传图提示词", prompt: "请根据当前项目定位，生成一组用于产品宣传图的中文提示词与画面描述。" },
      { text: "为新功能设计视频脚本", prompt: "请为新功能设计一段 30 秒的演示视频分镜脚本，包含画面、字幕与旁白。" },
      { text: "为应用设计图标方案", prompt: "请为当前应用设计一套图标方案说明，并生成可用的 SVG 图标文件。" },
      { text: "设计封面图构图方案", prompt: "请为项目发布文章设计三种封面图构图方案，并说明各自的视觉重点。" },
    ],
  },
  {
    id: "finance",
    label: "金融服务",
    suggestions: [
      { text: "整理一份项目成本清单", prompt: "请帮我整理一份项目开发与运维成本清单模板，并说明各项费用的估算方式。" },
      { text: "分析一份收支数据", prompt: "请分析当前工作区中的财务或收支数据，输出中文结论与图表建议。" },
      { text: "评估功能开发投入产出", prompt: "请评估当前项目下一个新功能的开发投入、维护成本与预期收益，给出中文建议。" },
      { text: "写一份预算规划说明", prompt: "请起草一份季度预算规划说明，包含收入、支出、风险与调整建议。" },
    ],
  },
  {
    id: "ppt",
    label: "制作PPT",
    suggestions: [
      { text: "生成项目汇报 PPT 大纲", prompt: "请根据当前项目内容，生成一份中文项目汇报 PPT 大纲，包含每页标题与要点。" },
      { text: "把 README 转成演示文稿", prompt: "请把当前项目的 README 内容整理成 10 页演示文稿结构，并逐页给出中文讲稿。" },
      { text: "制作新版本发布演示", prompt: "请围绕最新版本更新内容，设计一份版本发布演示 PPT 结构与讲解要点。" },
      { text: "整理产品介绍 PPT 文案", prompt: "请为当前产品整理一份产品介绍 PPT 文案，突出核心功能、使用场景与优势。" },
    ],
  },
  {
    id: "research",
    label: "深度研究",
    suggestions: [
      { text: "调研同类产品的差异", prompt: "请调研当前项目所在方向的同类产品，用中文对比核心功能、差异与可借鉴之处。" },
      { text: "研究一个技术选型方案", prompt: "请对当前项目的关键技术选型进行调研，比较可选方案并给出中文建议。" },
      { text: "梳理行业最佳实践", prompt: "请总结当前项目领域的行业最佳实践，并结合本项目给出可落地的改进建议。" },
      { text: "深度分析一个架构问题", prompt: "请深入分析当前项目的架构设计，指出潜在瓶颈、风险与改进方向，用中文输出报告。" },
    ],
  },
];

function fmtModelLabel(label: string): string {
  // 把 deepseek-v3.1-flash 等模型 ID 显示为更接近 WorkBuddy 的可读名称
  return label
    .replace(/[-_]+/g, " ")
    .replace(/\bdeepseek\b/gi, "DeepSeek")
    .replace(/\bqwen\b/gi, "Qwen")
    .replace(/\bgpt\b/gi, "GPT")
    .replace(/\bclaude\b/gi, "Claude")
    .replace(/\bflash\b/gi, "Flash")
    .replace(/\s+/g, " ")
    .trim();
}

export function WorkBuddyHome() {
  const draft = useApp((s) => s.draft);
  const setDraft = useApp((s) => s.setDraft);
  const sendMessage = useApp((s) => s.sendMessage);
  const runningThreads = useApp((s) => s.runningThreads);
  const activeThreadId = useApp((s) => s.activeThreadId);
  const settings = useApp((s) => s.settings);
  const updateSettings = useApp((s) => s.updateSettings);
  const workspace = useApp((s) => s.workspace);
  const projects = useApp((s) => s.projects);
  const openWorkspacePath = useApp((s) => s.openWorkspacePath);
  const selectWorkspace = useApp((s) => s.selectWorkspace);
  const openWorkbenchTab = useApp((s) => s.openWorkbenchTab);
  const openResource = useApp((s) => s.openResource);
  const providers = useApp((s) => s.providers);
  const selectedProviderId = useApp((s) => s.selectedProviderId);
  const selectedModel = useApp((s) => s.selectedModel);
  const selectModel = useApp((s) => s.selectModel);
  const toast = useApp((s) => s.toast);

  const [category, setCategory] = useState<string>("code");
  const [wsOpen, setWsOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const wsRef = useRef<HTMLDivElement>(null);
  const modelRef = useRef<HTMLDivElement>(null);
  const plusRef = useRef<HTMLDivElement>(null);

  const running = !!(activeThreadId && runningThreads[activeThreadId]);
  const activeCat = CATEGORIES.find((c) => c.id === category) || CATEGORIES[2];
  const sortedProviders = useMemo(() => [...providers].sort((a, b) => a.priority - b.priority), [providers]);
  const currentProvider = providers.find((p) => p.id === selectedProviderId);
  const currentModel = currentProvider?.models.find((m) => m.id === selectedModel);
  const modelLabel = fmtModelLabel(currentModel?.label || selectedModel || "选择模型");
  const fullAccess = !!settings.fullAccess && (settings.chatMode === "build" || settings.chatMode === "goal");
  const readOnly = settings.chatMode === "ask" || settings.chatMode === "plan";
  const permissionLabel = readOnly ? "只读访问" : fullAccess ? "允许完全访问" : "写入需审批";

  useEffect(() => {
    if (!wsOpen && !modelOpen && !plusOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (wsRef.current && !wsRef.current.contains(t)) setWsOpen(false);
      if (modelRef.current && !modelRef.current.contains(t)) setModelOpen(false);
      if (plusRef.current && !plusRef.current.contains(t)) setPlusOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [wsOpen, modelOpen, plusOpen]);

  const autoGrow = () => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, Math.max(56, el.scrollHeight))}px`;
  };

  useEffect(() => {
    autoGrow();
  }, [draft]);

  const submit = (textOverride?: string) => {
    const text = (textOverride ?? draft).trim();
    if (!text || running) return;
    if (textOverride === undefined) setDraft("");
    else setDraft("");
    void sendMessage(text);
  };

  const toggleFullAccess = () => {
    if (readOnly) {
      toast("warning", "当前为只读模式", "问答 / 规划模式始终只读，请先切换到构建或目标模式再开启完全访问。");
      return;
    }
    void updateSettings({ fullAccess: !settings.fullAccess });
  };

  return (
    <div className="wb-home">
      <div className="wb-home-inner">
        <h1 className="wb-hero-title">
          Chaos X Code<span className="wb-hero-comma">，</span>我帮你
        </h1>

        {/* 分类入口（与 WorkBuddy 一致的胶囊按钮） */}
        <div className="wb-cat-row" role="tablist" aria-label="任务分类">
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={category === c.id}
              className={`wb-cat-pill ${category === c.id ? "is-active" : ""}`}
              onClick={() => {
                setCategory(c.id);
                taRef.current?.focus();
              }}
            >
              {c.label}
            </button>
          ))}
        </div>

        {/* 输入卡片 */}
        <div className="wb-composer-card">
          <textarea
            ref={taRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            rows={2}
            placeholder="今天帮你做点什么？@ 添加上下文，/ 调用技能与指令"
            className="wb-composer-textarea scroll"
            spellCheck={false}
          />

          <div className="wb-composer-toolbar">
            <div className="wb-toolbar-left">
              <div className="relative" ref={plusRef}>
                <button
                  type="button"
                  className="wb-icon-btn"
                  title="添加上下文 / 打开功能"
                  onClick={() => setPlusOpen((v) => !v)}
                >
                  <Plus size={17} />
                </button>
                {plusOpen && (
                  <div className="wb-menu wb-menu-up">
                    <button
                      type="button"
                      className="wb-menu-item"
                      onClick={() => {
                        setPlusOpen(false);
                        void selectWorkspace();
                      }}
                    >
                      <FolderPlus size={14} />
                      选择工作区文件夹
                    </button>
                    <button
                      type="button"
                      className="wb-menu-item"
                      onClick={() => {
                        setPlusOpen(false);
                        if (!workspace) {
                          toast("warning", "尚未打开工作区", "请先选择一个工作区文件夹。");
                          return;
                        }
                        openWorkbenchTab("files");
                      }}
                    >
                      <FolderOpen size={14} />
                      打开文件树
                    </button>
                    <button
                      type="button"
                      className="wb-menu-item"
                      onClick={() => {
                        setPlusOpen(false);
                        openResource("knowledge");
                      }}
                    >
                      打开知识库
                    </button>
                    <button
                      type="button"
                      className="wb-menu-item"
                      onClick={() => {
                        setPlusOpen(false);
                        openResource("automations");
                      }}
                    >
                      打开自动化任务
                    </button>
                  </div>
                )}
              </div>

              {/* 工作区胶囊 */}
              <div className="relative" ref={wsRef}>
                <button
                  type="button"
                  className="wb-pill-btn"
                  title={workspace ? `当前工作区：${workspace.path}` : "选择工作区"}
                  onClick={() => setWsOpen((v) => !v)}
                >
                  <FolderOpen size={13} />
                  <span className="max-w-[130px] truncate">{workspace ? workspace.name : "选择工作区"}</span>
                  <ChevronDown size={12} />
                </button>
                {wsOpen && (
                  <div className="wb-menu wb-menu-up wb-menu-wide">
                    <div className="wb-menu-label">最近工作区</div>
                    {projects.length === 0 && <div className="wb-menu-empty">还没有打开过工作区</div>}
                    {projects.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className="wb-menu-item"
                        onClick={() => {
                          setWsOpen(false);
                          void openWorkspacePath(p.path);
                        }}
                      >
                        <FolderOpen size={14} />
                        <span className="min-w-0 flex-1 truncate">{p.name}</span>
                        {workspace?.id === p.id && <Check size={13} className="ml-auto text-[var(--wb-teal)]" />}
                      </button>
                    ))}
                    <div className="wb-menu-sep" />
                    <button
                      type="button"
                      className="wb-menu-item"
                      onClick={() => {
                        setWsOpen(false);
                        void selectWorkspace();
                      }}
                    >
                      <FolderPlus size={14} />
                      选择其他文件夹…
                    </button>
                  </div>
                )}
              </div>

              {/* 权限胶囊 */}
              <button
                type="button"
                className={`wb-pill-btn ${fullAccess ? "is-danger" : ""}`}
                title={readOnly ? "问答 / 规划模式始终只读" : "点击切换完全权限（免审批并解除工作区沙箱）"}
                onClick={toggleFullAccess}
              >
                {fullAccess ? <ShieldAlert size={13} className="text-[#f87171]" /> : <ShieldCheck size={13} className="text-[var(--wb-teal)]" />}
                <span>{permissionLabel}</span>
                <ChevronDown size={12} />
              </button>
            </div>

            <div className="wb-toolbar-right">
              <div className="relative" ref={modelRef}>
                <button type="button" className="wb-model-btn" title="选择模型" onClick={() => setModelOpen((v) => !v)}>
                  <span className="max-w-[170px] truncate">{modelLabel}</span>
                  <ChevronDown size={13} />
                </button>
                {modelOpen && (
                  <div className="wb-menu wb-menu-up wb-menu-model">
                    {sortedProviders.map((p) => (
                      <div key={p.id} className="mb-0.5 last:mb-0">
                        <div className="wb-menu-label flex items-center gap-1.5">
                          <span>{p.name}</span>
                          <span className="text-[10px] font-normal text-[var(--text-faint)]">
                            {p.status === "ready" ? "可用" : p.reason || "不可用"}
                          </span>
                        </div>
                        {p.models.map((m) => {
                          const active = p.id === selectedProviderId && m.id === selectedModel;
                          return (
                            <button
                              key={`${p.id}:${m.id}`}
                              type="button"
                              disabled={p.status !== "ready"}
                              className={`wb-menu-item ${active ? "is-active" : ""} disabled:cursor-not-allowed disabled:opacity-40`}
                              onClick={() => {
                                void selectModel(p.id, m.id);
                                setModelOpen(false);
                              }}
                            >
                              <span className="min-w-0 flex-1 truncate">{fmtModelLabel(m.label || m.id)}</span>
                              {active && <Check size={13} className="text-[var(--wb-teal)]" />}
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="wb-icon-btn"
                title="语音输入"
                onClick={() => toast("info", "语音输入暂未开放", "请直接使用键盘输入，后续版本将支持语音转文字。")}
              >
                <Mic size={16} />
              </button>
              <button
                type="button"
                className="wb-send-btn"
                disabled={!draft.trim() || running}
                title={running ? "当前有任务正在运行" : "发送（Enter）"}
                onClick={() => submit()}
              >
                <ArrowUp size={17} strokeWidth={2.4} />
              </button>
            </div>
          </div>
        </div>

        {/* 推荐任务 */}
        <div className="wb-suggest-list">
          {activeCat.suggestions.map((s) => (
            <button
              key={s.text}
              type="button"
              disabled={running}
              className="wb-suggest-row"
              title="点击直接让 Agent 开始执行"
              onClick={() => submit(s.prompt)}
            >
              <span>{s.text}</span>
              <ArrowUpRight size={14} className="wb-suggest-arrow" />
            </button>
          ))}
        </div>
      </div>

      <div className="wb-home-footer">内容由 AI 生成，请核实重要信息</div>
    </div>
  );
}
