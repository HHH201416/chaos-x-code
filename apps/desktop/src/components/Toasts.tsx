import { CheckCircle2, Info, TriangleAlert, X, XCircle } from "lucide-react";
import { useApp } from "../stores/useApp";

const ICONS = {
  info: { icon: Info, color: "#93c5fd", bg: "rgba(59,130,246,0.16)" },
  success: { icon: CheckCircle2, color: "#86efac", bg: "rgba(34,197,94,0.16)" },
  warning: { icon: TriangleAlert, color: "#fcd34d", bg: "rgba(245,158,11,0.16)" },
  error: { icon: XCircle, color: "#fca5a5", bg: "rgba(239,68,68,0.16)" },
} as const;

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismissToast);
  if (toasts.length === 0) return null;
  return (
    <div className="toast-wrap">
      {toasts.map((t) => {
        const meta = ICONS[t.kind];
        const Icon = meta.icon;
        return (
          <div key={t.id} className="toast" role="status">
            <span className="mt-0.5 flex h-[24px] w-[24px] flex-shrink-0 items-center justify-center rounded-[8px]" style={{ background: meta.bg }}>
              <Icon size={14} style={{ color: meta.color }} />
            </span>
            <div className="toast-body">
              <div className="toast-title">{t.title}</div>
              {t.message && <div className="toast-msg">{t.message}</div>}
            </div>
            <button type="button" className="icon-btn !h-6 !w-6 flex-shrink-0" title="关闭提示" onClick={() => dismiss(t.id)}>
              <X size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
