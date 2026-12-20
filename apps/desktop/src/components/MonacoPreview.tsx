import { Editor } from "@monaco-editor/react";
import { Check, Copy, FileCode2, FileWarning, Lock, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useApp } from "../stores/useApp";
import { baseName, formatBytes, languageFromPath } from "../services/format";
import { CHAOS_MONACO_THEME } from "../services/monaco";

export function MonacoPreview() {
  const preview = useApp((s) => s.preview);
  const openFile = useApp((s) => s.openFile);
  const [copied, setCopied] = useState(false);

  if (!preview) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-7 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-[14px]" style={{ background: "var(--accent-soft)", border: "1px dashed rgba(59,130,246,0.35)" }}>
          <FileCode2 size={22} className="text-[var(--accent-bright)]" />
        </div>
        <div className="text-[12.5px] font-medium text-[var(--text-main)]">选择文件进行只读预览</div>
        <div className="mt-1.5 max-w-[250px] text-[11.5px] leading-relaxed text-[var(--text-faint)]">
          在左侧文件树点击任意文本文件，即可在此使用 Monaco 只读查看。单文件最大 1 MB，二进制文件不支持预览。
        </div>
      </div>
    );
  }

  if (preview.binary) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-7 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-[14px]" style={{ background: "var(--warning-soft)" }}>
          <FileWarning size={22} className="text-[#fcd34d]" />
        </div>
        <div className="text-[12.5px] font-medium text-[var(--text-main)]">二进制文件不支持预览</div>
        <div className="mono mt-1.5 text-[11.5px] text-[var(--text-sub)]">
          {preview.name} · {formatBytes(preview.size)}
        </div>
      </div>
    );
  }

  const copy = () => {
    void navigator.clipboard?.writeText(preview.content).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-shrink-0 items-center gap-2 border-b border-[var(--border)] px-3 py-2">
        <FileCode2 size={15} className="flex-shrink-0 text-[var(--accent-bright)]" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[12.5px] font-semibold text-[var(--text-main)]" title={preview.path}>
            {baseName(preview.path)}
          </div>
          <div className="mono truncate text-[10.5px] text-[var(--text-faint)]" title={preview.path}>
            {preview.path}
          </div>
        </div>
        <span className="chip !h-[20px] !px-1.5 !text-[10px]">
          <Lock size={10} />
          只读
        </span>
        <button type="button" className="icon-btn !h-7 !w-7" title="重新读取文件" onClick={() => void openFile(preview.path)}>
          <RefreshCw size={14} />
        </button>
        <button type="button" className="icon-btn !h-7 !w-7" title="复制文件内容" onClick={copy}>
          {copied ? <Check size={14} className="text-[var(--success)]" /> : <Copy size={14} />}
        </button>
      </div>
      <div className="flex flex-shrink-0 items-center gap-2 px-3 py-1.5 text-[10.5px] text-[var(--text-faint)]">
        <span className="chip !h-[19px] !px-1.5 !text-[10px] !font-mono">{languageFromPath(preview.path)}</span>
        <span>{formatBytes(preview.size)}</span>
        <span>·</span>
        <span>{preview.content.split("\n").length} 行</span>
        {preview.truncated && <span className="text-[#fcd34d]">· 文件过大，仅显示前 1 MB</span>}
      </div>
      <div className="min-h-0 flex-1 overflow-hidden" style={{ background: "#0d131f" }}>
        <Editor
          height="100%"
          path={preview.path}
          language={languageFromPath(preview.path)}
          value={preview.content}
          theme={CHAOS_MONACO_THEME}
          options={{
            readOnly: true,
            domReadOnly: true,
            minimap: { enabled: false },
            fontSize: 12.5,
            lineHeight: 19,
            fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
            scrollBeyondLastLine: false,
            automaticLayout: true,
            padding: { top: 10, bottom: 10 },
            scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8, useShadows: false },
            lineNumbersMinChars: 3,
            glyphMargin: false,
            renderLineHighlight: "line",
            wordWrap: "on",
            smoothScrolling: true,
            cursorBlinking: "smooth",
            cursorStyle: "line-thin",
          }}
        />
      </div>
    </div>
  );
}
