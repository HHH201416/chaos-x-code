import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Cpu, Settings2, TriangleAlert } from "lucide-react";
import { useApp } from "../stores/useApp";
import type { ProviderStatus, ProviderSummary } from "../services/types";

export function statusMeta(status: ProviderStatus): { dot: string; text: string; chip: string } {
  switch (status) {
    case "ready":
      return { dot: "dot-accent", text: "可用", chip: "chip-accent" };
    case "needs_key":
      return { dot: "dot-warning", text: "待配置密钥", chip: "chip-warning" };
    case "error":
      return { dot: "dot-danger", text: "异常", chip: "chip-danger" };
    case "disabled":
      return { dot: "", text: "已禁用", chip: "" };
    default:
      return { dot: "", text: "不可用", chip: "" };
  }
}

export function ProviderSelector() {
  const providers = useApp((s) => s.providers);
  const selectedProviderId = useApp((s) => s.selectedProviderId);
  const selectedModel = useApp((s) => s.selectedModel);
  const selectModel = useApp((s) => s.selectModel);
  const setActiveTab = useApp((s) => s.setActiveTab);
  const openSettingsPage = useApp((s) => s.openSettingsPage);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const sorted: ProviderSummary[] = [...providers].sort((a, b) => a.priority - b.priority);
  const current = providers.find((p) => p.id === selectedProviderId);
  const curStatus = current ? statusMeta(current.status) : null;

  return (
    <div className="relative flex-shrink-0" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="btn h-[32px] max-w-[250px] !rounded-[10px] !bg-white/[0.035]"
        title="选择 Provider 与模型"
      >
        <Cpu size={14.5} className="text-[var(--accent-bright)] flex-shrink-0" />
        <span className="truncate text-[12.5px] font-medium">{current ? current.name : "选择 Provider"}</span>
        <span className="text-[var(--text-faint)]">/</span>
        <span className="truncate font-mono text-[11.5px] text-[var(--text-sub)] max-w-[110px]">{selectedModel || "—"}</span>
        {curStatus && <span className={`dot ${curStatus.dot || "bg-white/20"}`} />}
        <ChevronDown size={14} className={`text-[var(--text-faint)] transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div
          className="anim-drop absolute right-0 top-[38px] z-50 w-[352px] rounded-[13px] p-1.5"
          style={{ background: "rgba(17,24,39,0.985)", border: "1px solid var(--border-strong)", boxShadow: "var(--shadow-pop)", backdropFilter: "blur(18px)" }}
        >
          <div className="flex items-center justify-between px-2 pb-1.5 pt-1.5">
            <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-faint)]">Provider / 模型</span>
            <button
              type="button"
              className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-sub)] transition-colors hover:bg-white/[0.06] hover:text-white"
              onClick={() => {
                setOpen(false);
                openSettingsPage("models");
              }}
            >
              <Settings2 size={12} />
              管理
            </button>
          </div>

          <div className="scroll max-h-[380px] overflow-y-auto pr-0.5">
            {sorted.map((p) => {
              const meta = statusMeta(p.status);
              const ready = p.status === "ready";
              return (
                <div key={p.id} className="mb-1 rounded-[10px] p-1 last:mb-0">
                  <div className="flex items-center gap-2 px-2 py-1.5">
                    <span className={`dot ${meta.dot || "bg-white/20"}`} />
                    <span className="text-[12.5px] font-semibold text-[var(--text-main)]">{p.name}</span>
                    <span className={`chip !h-[18px] !px-1.5 !text-[10px] ${meta.chip || "!text-[var(--text-faint)]"}`}>{meta.text}</span>
                    <span className="ml-auto text-[10.5px] text-[var(--text-faint)]">P{p.priority}</span>
                  </div>
                  {!ready && (
                    <div className="mx-2 mb-1 flex items-start gap-1.5 rounded-[8px] bg-white/[0.03] px-2 py-1.5 text-[11.5px] leading-snug text-[var(--text-sub)]">
                      <TriangleAlert size={12.5} className="mt-[2px] flex-shrink-0 text-[var(--warning)]" />
                      <span>{p.reason || "当前不可用"}</span>
                    </div>
                  )}
                  {p.models.map((m) => {
                    const active = selectedProviderId === p.id && selectedModel === m.id;
                    return (
                      <button
                        key={`${p.id}:${m.id}`}
                        type="button"
                        disabled={!ready}
                        onClick={() => {
                          void selectModel(p.id, m.id);
                          setOpen(false);
                        }}
                        className={`group flex w-full items-center gap-2 rounded-[9px] px-2 py-[7px] text-left transition-colors ${
                          ready ? "hover:bg-white/[0.06]" : "cursor-not-allowed opacity-45"
                        } ${active ? "bg-[var(--accent-soft)]" : ""}`}
                      >
                        <span className="min-w-0 flex-1 pl-4">
                          <span className={`block truncate font-mono text-[12px] ${active ? "text-[#bfdbfe]" : "text-[var(--text-main)]"}`}>{m.label}</span>
                          {m.description && <span className="block truncate text-[11px] text-[var(--text-faint)]">{m.description}</span>}
                        </span>
                        {active && <Check size={14} className="flex-shrink-0 text-[var(--accent-bright)]" />}
                      </button>
                    );
                  })}
                  {ready && p.models.length === 0 && <div className="px-6 py-1 text-[11.5px] text-[var(--text-faint)]">暂无可用模型</div>}
                </div>
              );
            })}
          </div>
          <div className="mt-1 border-t border-[var(--border)] px-2 pb-1 pt-2 text-[11px] leading-snug text-[var(--text-faint)]">
            所有请求均由 Rust 后端代理，前端不接触 API Key；不可用项已禁用并标注原因。
          </div>
        </div>
      )}
    </div>
  );
}
