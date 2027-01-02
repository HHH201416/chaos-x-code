// v0.1.13：WorkBuddy 风格设置页的本地界面偏好（仅影响本机界面，不写入云端账号数据）。

export interface UiPrefs {
  /** 对话字号档位：1..7，默认 4（第 5、6 档仅作用于对话区域）。 */
  fontSize: number;
  linkOpenMode: "smart" | "builtin" | "system";
  defaultOpenMode: "unset" | "set";
  lockScreenMode: "keepAwake" | "keepRunning" | "exit";
  preventSleep: boolean;
  autoStart: boolean;
  proxyMode: "direct" | "system" | "custom";
  autoInstallSkills: boolean;
  autoScroll: boolean;
  showReasoning: boolean;
}

export const DEFAULT_PREFS: UiPrefs = {
  fontSize: 4,
  linkOpenMode: "smart",
  defaultOpenMode: "unset",
  lockScreenMode: "keepAwake",
  preventSleep: true,
  autoStart: true,
  proxyMode: "direct",
  autoInstallSkills: true,
  autoScroll: true,
  showReasoning: true,
};

const STORAGE_KEY = "chaos.ui.prefs.v1";

export function loadPrefs(): UiPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<UiPrefs>;
    const clamped = Math.min(7, Math.max(1, Number(parsed.fontSize) || DEFAULT_PREFS.fontSize));
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      fontSize: clamped,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePrefs(p: UiPrefs): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
  } catch {
    /* ignore quota / privacy mode errors */
  }
  applyPrefs(p);
}

/** 把字号档位映射到 CSS 变量，供对话区与设置页预览实时使用。 */
export function applyPrefs(p: UiPrefs): void {
  const root = document.documentElement;
  // 默认档位 4 对应 14px，1 档 11px，7 档 20px；第 5/6 档只用于对话区域。
  const size = 11 + (Math.min(7, Math.max(1, p.fontSize)) - 1) * 1.5;
  root.style.setProperty("--wb-chat-font", `${size}px`);
  root.style.setProperty("--wb-font-step", String(p.fontSize - 4));
  root.dataset.wbLinkOpen = p.linkOpenMode;
  root.dataset.wbProxy = p.proxyMode;
}
