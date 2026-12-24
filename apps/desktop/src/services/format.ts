export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** 云同步五种状态（未登录 / 同步中 / 已同步 / 离线 / 冲突）的统一展示元数据。 */
export type CloudTone = "muted" | "accent" | "success" | "warning" | "danger";

export interface CloudStatusMeta {
  label: string;
  tone: CloudTone;
  textClass: string;
  chipClass: string;
  dotClass: string;
}

export function cloudStatusMeta(status: string | null | undefined): CloudStatusMeta {
  switch (status) {
    case "syncing":
      return { label: "同步中", tone: "accent", textClass: "text-[#93c5fd]", chipClass: "chip chip-accent", dotClass: "bg-[#60a5fa]" };
    case "synced":
      return { label: "已同步", tone: "success", textClass: "text-[#86efac]", chipClass: "chip chip-success", dotClass: "bg-[var(--success)]" };
    case "offline":
      return { label: "离线", tone: "warning", textClass: "text-[#fcd34d]", chipClass: "chip chip-warning", dotClass: "bg-[var(--warning)]" };
    case "conflict":
      return { label: "冲突", tone: "danger", textClass: "text-[#fca5a5]", chipClass: "chip chip-danger", dotClass: "bg-[var(--danger)]" };
    case "logged_out":
    default:
      return { label: "未登录", tone: "muted", textClass: "text-[var(--text-faint)]", chipClass: "chip", dotClass: "bg-white/25" };
  }
}

export function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const diff = Date.now() - d.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return sameYear ? `${mm}-${dd} ${hh}:${mi}` : `${d.getFullYear()}-${mm}-${dd}`;
}

export function baseName(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || clean;
}

export function extOf(path: string): string {
  const name = baseName(path).toLowerCase();
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1) : "";
}

export function languageFromPath(path: string): string {
  switch (extOf(path)) {
    case "ts":
    case "mts":
    case "cts":
      return "typescript";
    case "tsx":
      return "typescript";
    case "js":
    case "mjs":
    case "cjs":
      return "javascript";
    case "jsx":
      return "javascript";
    case "json":
    case "jsonc":
      return "json";
    case "css":
    case "scss":
    case "less":
      return "css";
    case "html":
    case "htm":
      return "html";
    case "md":
    case "markdown":
      return "markdown";
    case "rs":
      return "rust";
    case "toml":
      return "ini";
    case "yml":
    case "yaml":
      return "yaml";
    case "py":
      return "python";
    case "sh":
    case "bash":
      return "shell";
    case "ps1":
      return "powershell";
    case "sql":
      return "sql";
    case "xml":
    case "svg":
      return "xml";
    case "c":
    case "h":
      return "c";
    case "cpp":
    case "cc":
    case "hpp":
      return "cpp";
    case "go":
      return "go";
    case "java":
      return "java";
    case "vue":
      return "html";
    default:
      return "plaintext";
  }
}

export function parseUnifiedLines(text: string): { kind: "add" | "del" | "hunk" | "meta" | "ctx"; text: string }[] {
  return text.split("\n").map((line) => {
    if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ")) return { kind: "meta" as const, text: line };
    if (line.startsWith("@@")) return { kind: "hunk" as const, text: line };
    if (line.startsWith("+")) return { kind: "add" as const, text: line };
    if (line.startsWith("-")) return { kind: "del" as const, text: line };
    return { kind: "ctx" as const, text: line };
  });
}
