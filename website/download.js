/**
 * Chaos X Code 官网脚本
 * ---------------------------------------------------------------------------
 * 发布配置全部集中在 CHAOS_RELEASE 中。打包完成后只需更新这一处：
 *   - 安装包 / 绿色版：上传到腾讯云 COS 或任意对象存储后，把直链填到
 *     setupUrl / zipUrl（或只填 cdnBase，脚本会自动拼接 v<version>/<文件名>）。
 *   - 留空时点击下载按钮会自动回退到 GitHub Releases 备用源。
 *   - SHA-256 与文件大小在下方填写后，页面会自动回填并支持点击复制。
 *
 * 终端用户更推荐用 npx 方式运行（会自动下载绿色版并校验 SHA-256）：
 *   npx chaos-x-code@latest           启动 GUI
 *   npx chaos-x-code@latest --check   仅检查环境并校验缓存
 *   npx chaos-x-code@latest --help    查看全部命令
 *   npx chaos-x-code@latest --version 查看版本
 * ---------------------------------------------------------------------------
 */
(function () {
  "use strict";

  /** @type {{
   *   version: string,
   *   setupName: string,
   *   zipName: string,
   *   setupSize: number|string,
   *   zipSize: number|string,
   *   setupSha256: string,
   *   zipSha256: string,
   *   setupUrl: string,
   *   zipUrl: string,
   *   cdnBase: string,
   *   githubOwner: string,
   *   githubRepo: string,
   *   npmPackage: string,
   *   npmUrl: string,
   *   minWindows: string
   * }} */
  const CHAOS_RELEASE = {
    version: "0.1.10",
    setupName: "ChaosXCode_Setup_v0.1.10.exe",
    zipName: "ChaosXCode-windows-x64.zip",
    // 文件大小（字节）。打包后回填；数字会自动格式化为 MB。
    setupSize: 6864511,
    zipSize: 7507036,
    // 文件 SHA-256（64 位十六进制）。打包后回填，供用户下载后核对。
    setupSha256: "e3b7ec63a72a5592e6fb1ab4401208a77b5d0eb51392fdbd4e0786771f9d1d00",
    zipSha256: "0ecaac863302bb8311da75be16666b5db659238c6e1e160fe148f43e5b7be14d",
    // 主下载地址（建议腾讯云 COS 公共读直链或 EdgeOne 静态资源域名）。
    setupUrl: "http://113.44.38.81:3100/releases/ChaosXCode_Setup_v0.1.10.exe",
    zipUrl: "http://113.44.38.81:3100/releases/ChaosXCode-windows-x64.zip",
    // 可选：CDN 根地址（不带结尾斜杠），留空则使用上面的显式 URL。
    // 例：https://chaos-x-code-1250000000.cos.ap-guangzhou.myqcloud.com/releases
    cdnBase: "",
    // GitHub 备用源：owner 留空时备用源按钮给出配置提示。
    githubOwner: "HHH201416",
    githubRepo: "chaos-x-code",
    npmPackage: "chaos-x-code",
    npmUrl: "https://www.npmjs.com/package/chaos-x-code",
    minWindows: "Windows 10 1809+ (x64) + WebView2 Runtime",
  };

  // 允许部署时通过 window.CHAOS_RELEASE_OVERRIDE 局部覆盖，无需改动本文件。
  if (window.CHAOS_RELEASE_OVERRIDE && typeof window.CHAOS_RELEASE_OVERRIDE === "object") {
    Object.assign(CHAOS_RELEASE, window.CHAOS_RELEASE_OVERRIDE);
  }

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  /* ----------------------------- 工具函数 ----------------------------- */

  function toast(message, kind) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = message;
    el.dataset.kind = kind || "info";
    el.classList.add("show");
    window.clearTimeout(toast._timer);
    toast._timer = window.setTimeout(() => el.classList.remove("show"), 2600);
  }

  function formatBytes(value) {
    if (value === null || value === undefined || value === "") return "";
    const n = typeof value === "number" ? value : Number(String(value).replace(/[^0-9.]/g, ""));
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / 1024 / 1024).toFixed(2) + " MB";
  }

  function trimSlash(s) {
    return String(s || "").replace(/\/+$/, "");
  }

  function releaseTag() {
    return "v" + String(CHAOS_RELEASE.version || "").replace(/^v/i, "");
  }

  /** 解析某个下载项的主地址（可能为空字符串）。 */
  function primaryUrl(kind) {
    if (kind === "setup") {
      if (CHAOS_RELEASE.setupUrl) return CHAOS_RELEASE.setupUrl;
      if (CHAOS_RELEASE.cdnBase) return trimSlash(CHAOS_RELEASE.cdnBase) + "/" + releaseTag() + "/" + CHAOS_RELEASE.setupName;
      return "";
    }
    if (kind === "zip") {
      if (CHAOS_RELEASE.zipUrl) return CHAOS_RELEASE.zipUrl;
      if (CHAOS_RELEASE.cdnBase) return trimSlash(CHAOS_RELEASE.cdnBase) + "/" + releaseTag() + "/" + CHAOS_RELEASE.zipName;
      return "";
    }
    return "";
  }

  /** GitHub Releases 备用源地址；未配置 owner 时返回空字符串。 */
  function githubUrl(kind) {
    if (!CHAOS_RELEASE.githubOwner) return "";
    const base = "https://github.com/" + CHAOS_RELEASE.githubOwner + "/" + CHAOS_RELEASE.githubRepo + "/releases";
    if (kind === "setup") return base + "/download/" + releaseTag() + "/" + CHAOS_RELEASE.setupName;
    if (kind === "zip") return base + "/download/" + releaseTag() + "/" + CHAOS_RELEASE.zipName;
    return base;
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (_) {
      ok = false;
    }
    document.body.removeChild(ta);
    if (!ok) throw new Error("copy failed");
  }

  /** 把文本渲染出来并回填所有 data-release 占位符。 */
  function renderReleaseInfo() {
    const R = CHAOS_RELEASE;
    const text = {
      version: "v" + R.version,
      setupName: R.setupName,
      zipName: R.zipName,
      setupSize: formatBytes(R.setupSize) || "大小待发布",
      zipSize: formatBytes(R.zipSize) || "大小待发布",
      setupSha256: R.setupSha256 || "发布后回填 SHA-256",
      zipSha256: R.zipSha256 || "发布后回填 SHA-256",
      npmPackage: R.npmPackage,
    };
    $$("[data-release]").forEach((el) => {
      const key = el.getAttribute("data-release");
      if (!(key in text)) return;
      el.textContent = text[key];
      if (key === "setupSha256" || key === "zipSha256") {
        const ready = Boolean(R[key]);
        el.dataset.ready = ready ? "1" : "0";
        el.title = ready ? "点击复制 SHA-256" : "发布后回填";
      }
    });

    // npm 链接跟随包名
    $$('[data-dl="npm"]').forEach((a) => {
      if (R.npmUrl) a.setAttribute("href", R.npmUrl);
    });

    // 下载按钮的 href 预填：有主地址用主地址，否则用 GitHub 备用源
    ["setup", "zip"].forEach((kind) => {
      const url = primaryUrl(kind) || githubUrl(kind);
      $$('[data-dl="' + kind + '"]').forEach((a) => {
        a.setAttribute("href", url || "#download");
        if (url) {
          a.setAttribute("target", "_blank");
          a.setAttribute("rel", "noopener");
        }
      });
    });

    // GitHub 备用源
    const gh = githubUrl("page");
    $$('[data-dl="github"]').forEach((a) => {
      a.setAttribute("href", gh || "#download");
      if (gh) {
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener");
      }
    });

    // CLI 区块里的命令文本跟随包名
    $$("[data-cmd]").forEach((pre) => {
      const cmd = pre.getAttribute("data-cmd");
      if (cmd === "npx") pre.textContent = "npx " + R.npmPackage + "@latest";
      if (cmd === "global") pre.textContent = "npm install -g " + R.npmPackage + "\n" + R.npmPackage;
      if (cmd === "env") pre.textContent = "npx " + R.npmPackage + "@latest --check";
    });
  }

  /* ----------------------------- 事件绑定 ----------------------------- */

  function bindDownloads() {
    document.addEventListener("click", (ev) => {
      const el = ev.target instanceof Element ? ev.target.closest("[data-dl]") : null;
      if (!el) return;
      const kind = el.getAttribute("data-dl");
      if (kind === "npm") return; // 普通外链，交给浏览器

      if (kind === "github") {
        if (!githubUrl("page")) {
          ev.preventDefault();
          toast("GitHub 备用源尚未配置：请在 download.js 的 CHAOS_RELEASE 中填写 githubOwner。", "warn");
        }
        return;
      }

      if (kind === "setup" || kind === "zip") {
        const label = kind === "setup" ? "安装包" : "绿色版";
        if (primaryUrl(kind)) {
          // 已有直链：在新标签打开，并顺带提示校验方式
          toast("开始下载 " + label + "，完成后可对照页面上的 SHA-256 校验。", "ok");
          return;
        }
        const gh = githubUrl(kind);
        if (gh) {
          ev.preventDefault();
          window.open(gh, "_blank", "noopener");
          toast("主下载地址未配置，已回退到 GitHub Releases 备用源。", "warn");
          return;
        }
        ev.preventDefault();
        toast("下载地址尚未配置：请在 download.js 的 CHAOS_RELEASE 中填写 setupUrl / zipUrl / cdnBase 或 githubOwner。", "warn");
      }
    });
  }

  function bindCopy() {
    // 复制 SHA-256 / 包名
    $$(".copyable").forEach((el) => {
      el.setAttribute("role", "button");
      el.setAttribute("tabindex", "0");
      const handler = () => {
        if (el.dataset.ready === "0") {
          toast("该项将在发布打包后回填。", "warn");
          return;
        }
        const label = el.getAttribute("data-copy-label") || "内容";
        copyText(el.textContent.trim())
          .then(() => toast("已复制" + label + "：" + el.textContent.trim().slice(0, 16) + "…", "ok"))
          .catch(() => toast("复制失败，请手动选择文本复制。", "warn"));
      };
      el.addEventListener("click", handler);
      el.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          handler();
        }
      });
    });

    // CLI 命令复制
    $$("[data-copy-cmd]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const block = btn.closest("[data-tabs]");
        const pre = block ? block.querySelector("[data-cmd]:not([hidden])") : null;
        if (!pre) return;
        copyText(pre.textContent.trim())
          .then(() => {
            const old = btn.textContent;
            btn.textContent = "已复制";
            window.setTimeout(() => (btn.textContent = old), 1400);
            toast("已复制命令，在终端中粘贴运行即可。", "ok");
          })
          .catch(() => toast("复制失败，请手动选择命令复制。", "warn"));
      });
    });

    // 如果复制按钮旁边的 pre 被重新渲染，保持选中态一致由 tab 逻辑负责
  }

  function bindTabs() {
    $$("[data-tabs]").forEach((block) => {
      const tabs = $$("[data-tab]", block);
      const panes = $$("[data-cmd]", block);
      tabs.forEach((tab) => {
        tab.addEventListener("click", () => {
          const name = tab.getAttribute("data-tab");
          tabs.forEach((t) => {
            const on = t === tab;
            t.classList.toggle("active", on);
            t.setAttribute("aria-selected", on ? "true" : "false");
          });
          panes.forEach((p) => {
            p.hidden = p.getAttribute("data-cmd") !== name;
          });
        });
      });
    });
  }

  /** 键盘快捷键：按 g 回到顶部下载区？不需要。仅保留复制与按钮交互。 */
  function init() {
    renderReleaseInfo();
    bindDownloads();
    bindCopy();
    bindTabs();

    // 若主下载地址与备用源均未配置，在下载区顶部提示维护者
    const missingPrimary = !primaryUrl("setup") && !primaryUrl("zip");
    const gh = githubUrl("page");
    if (missingPrimary) {
      const note = document.createElement("div");
      note.className = "pill";
      note.style.marginTop = "14px";
      note.style.display = "inline-flex";
      note.textContent = gh
        ? "主下载源正在切换，下载将自动回退到 GitHub Releases 备用源。"
        : "下载直链将在打包上传后生效（在 download.js 的 CHAOS_RELEASE 中配置 CDN 直链）。";
      const grid = $(".dl-grid");
      if (grid && grid.parentElement) grid.parentElement.insertBefore(note, grid);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  // 暴露给调试 / 控制台 / 后续页面脚本
  window.CHAOS_RELEASE = CHAOS_RELEASE;
})();
