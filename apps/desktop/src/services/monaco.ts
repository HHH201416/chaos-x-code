// Monaco is bundled locally (no CDN) so the desktop app works offline.
import * as monaco from "monaco-editor";
import { loader } from "@monaco-editor/react";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import jsonWorker from "monaco-editor/esm/vs/language/json/json.worker?worker";
import cssWorker from "monaco-editor/esm/vs/language/css/css.worker?worker";
import htmlWorker from "monaco-editor/esm/vs/language/html/html.worker?worker";
import tsWorker from "monaco-editor/esm/vs/language/typescript/ts.worker?worker";

declare global {
  interface Window {
    MonacoEnvironment?: monaco.Environment;
  }
}

window.MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    if (label === "json") return new jsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new cssWorker();
    if (label === "html" || label === "handlebars" || label === "razor") return new htmlWorker();
    if (label === "typescript" || label === "javascript") return new tsWorker();
    return new editorWorker();
  },
};

loader.config({ monaco });

export const CHAOS_MONACO_THEME = "chaos-dark";

monaco.editor.defineTheme(CHAOS_MONACO_THEME, {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "comment", foreground: "64748b", fontStyle: "italic" },
    { token: "keyword", foreground: "93c5fd" },
    { token: "string", foreground: "86efac" },
    { token: "number", foreground: "fcd34d" },
    { token: "type", foreground: "c4b5fd" },
    { token: "function", foreground: "7dd3fc" },
    { token: "tag", foreground: "fca5a5" },
  ],
  colors: {
    "editor.background": "#0d131f",
    "editor.foreground": "#e5e7eb",
    "editorLineNumber.foreground": "#475569",
    "editorLineNumber.activeForeground": "#94a3b8",
    "editor.lineHighlightBackground": "#ffffff08",
    "editor.selectionBackground": "#3b82f659",
    "editorGutter.background": "#0d131f",
    "editorIndentGuide.background1": "#ffffff10",
    "editorWidget.background": "#151c2c",
    "editorWidget.border": "#ffffff14",
    "input.background": "#0b0f17",
    "dropdown.background": "#151c2c",
    "scrollbarSlider.background": "#ffffff14",
    "scrollbarSlider.hoverBackground": "#ffffff26",
    "editorOverviewRuler.border": "#00000000",
    "diffEditor.insertedTextBackground": "#22c55e26",
    "diffEditor.removedTextBackground": "#ef444426",
    "diffEditor.insertedLineBackground": "#22c55e14",
    "diffEditor.removedLineBackground": "#ef444414",
    "diffEditor.border": "#ffffff12",
  },
});

export { monaco };
