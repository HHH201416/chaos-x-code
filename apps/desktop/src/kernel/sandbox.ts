// Mod sandbox: runs mod code inside a sandboxed <iframe sandbox="allow-scripts">
// (opaque origin, no DOM access to the app) and talks to it with postMessage.
// TypeScript sources are transpiled to CommonJS before being sent to the iframe.

export interface ModCode {
  id: string;
  code: string;
}

export interface ModLoadResult {
  loaded: string[];
  errors: { modId: string; message: string }[];
}

export interface ModRunResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  logs: { modId: string; message: string }[];
}

const RUNNER_JS = String.raw`
(function () {
  "use strict";
  var ALLOWED = ["prompt.before", "tool.before", "tool.after", "permission.request", "ui.render"];
  var mods = [];
  var token = "";
  var logs = [];
  function send(msg) {
    msg.__chaosMods = true;
    try { parent.postMessage(msg, "*"); } catch (e) {}
  }
  function match(m, e) {
    if (m === undefined || m === null) return true;
    if (typeof m === "string") {
      if (!e) return false;
      return e.name === m || e.slot === m || e.kind === m || e.event === m;
    }
    if (m instanceof RegExp) {
      var target = e && (e.name || e.slot || e.kind);
      return typeof target === "string" && m.test(target);
    }
    if (typeof m === "function") {
      try { return !!m(e); } catch (err) { return false; }
    }
    return true;
  }
  function loadMods(list) {
    mods = [];
    var errors = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var hooks = [];
      var modId = item.id;
      try {
        var on = function (event, a, b) {
          var matcher, hook;
          if (typeof a === "function") { matcher = undefined; hook = a; }
          else { matcher = a; hook = b; }
          if (ALLOWED.indexOf(event) === -1) throw new Error("未知事件：" + event);
          if (typeof hook !== "function") throw new Error("on() 缺少 hook 函数");
          hooks.push({ event: event, matcher: matcher, hook: hook });
        };
        var exportsObj = {};
        var moduleObj = { exports: exportsObj };
        var requireStub = function (name) { throw new Error("禁止 require：" + String(name)); };
        var factory = new Function("exports", "module", "require", item.js + "\n//# sourceURL=mod:" + modId + ".js");
        factory.call(moduleObj.exports, exportsObj, moduleObj, requireStub);
        var ex = moduleObj.exports || exportsObj;
        var reg = ex.register || exportsObj.register;
        if (typeof reg !== "function") throw new Error("未导出 register(on, options) 函数");
        reg(on, { modId: modId, version: "1.0.0", appVersion: "0.1.10" });
        mods.push({ id: modId, hooks: hooks });
      } catch (err) {
        errors.push({ modId: modId, message: String((err && err.message) || err) });
      }
    }
    return errors;
  }
  function compose(chain, core, initial) {
    function dispatch(index, ev) {
      if (index >= chain.length) return Promise.resolve(core(ev));
      var item = chain[index];
      if (!match(item.matcher, ev)) return dispatch(index + 1, ev);
      var called = false;
      var next = function (ne) {
        called = true;
        return dispatch(index + 1, ne === undefined ? ev : ne);
      };
      var ctx = {};
      var modId = item.modId;
      ctx.modId = modId;
      ctx.log = function (message) { logs.push({ modId: modId, message: String(message).slice(0, 400) }); };
      try {
        return Promise.resolve(item.hook(ctx, ev, next)).then(function (value) {
          return value;
        });
      } catch (err) {
        return Promise.reject(err);
      }
    }
    return dispatch(0, initial);
  }
  window.addEventListener("message", function (ev) {
    var data = ev.data || {};
    if (!data || data.__chaosModsReq !== true) return;
    if (data.type === "init") {
      token = String(data.token || "");
      logs = [];
      var errors = loadMods(data.mods || []);
      send({ type: "init-result", id: data.id, token: token, loaded: mods.map(function (m) { return m.id; }), errors: errors });
    } else if (data.type === "run") {
      if (!token || data.token !== token) return;
      logs = [];
      var chain = [];
      for (var i = 0; i < mods.length; i++) {
        for (var j = 0; j < mods[i].hooks.length; j++) {
          var h = mods[i].hooks[j];
          if (h.event === data.event) {
            chain.push({ modId: mods[i].id, matcher: h.matcher, hook: h.hook });
          }
        }
      }
      var isPermission = data.event === "permission.request";
      var core = function (e) {
        if (isPermission) {
          var out = { decision: "ask" };
          if (e && typeof e === "object") {
            for (var k in e) if (Object.prototype.hasOwnProperty.call(e, k) && !(k in out)) out[k] = e[k];
          }
          return out;
        }
        return e;
      };
      compose(chain, core, data.payload || {}).then(function (result) {
        var safe;
        try { safe = JSON.parse(JSON.stringify(result)); } catch (err) { safe = String(result); }
        send({ type: "run-result", id: data.id, token: token, ok: true, result: safe, logs: logs });
      }).catch(function (err) {
        send({ type: "run-result", id: data.id, token: token, ok: false, error: String((err && err.message) || err), logs: logs });
      });
    } else if (data.type === "ping") {
      if (token && data.token === token) send({ type: "pong", id: data.id, token: token });
    }
  });
})();
`;

const RUNNER_HTML =
  "<!doctype html><html><head><meta charset=\"utf-8\"></head><body><script>" +
  RUNNER_JS +
  "</scr" +
  "ipt></body></html>";

function randomToken(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Lightweight fallback if the TypeScript compiler chunk cannot be loaded. */
function naiveTranspile(code: string): string {
  let js = code
    .replace(/^\s*import\s+[^;]+;?\s*$/gm, "")
    .replace(/^\s*export\s+default\s+/gm, "exports.default = ")
    .replace(/^\s*export\s+(async\s+)?function\s+register\b/m, "$1function register")
    .replace(/^\s*export\s+(const|let|var)\s+register\b/m, "$1 register");
  js += "\n;if (typeof register === 'function') { exports.register = register; }\n";
  return js;
}

let tsPromise: Promise<Record<string, unknown> | null> | null = null;
async function loadTypeScript(): Promise<Record<string, unknown> | null> {
  if (!tsPromise) {
    tsPromise = import("typescript")
      .then((m) => ((m as { default?: Record<string, unknown> }).default || (m as Record<string, unknown>)))
      .catch((e) => {
        console.warn("[mods] 无法加载 TypeScript 转译器，使用简易转换：", e);
        return null;
      });
  }
  return tsPromise;
}

/** Transpiles mod TypeScript source to CommonJS JavaScript for the sandbox. */
export async function transpileMod(code: string): Promise<string> {
  const ts = await loadTypeScript();
  if (ts && typeof ts.transpileModule === "function") {
    try {
      const ScriptTarget = (ts.ScriptTarget as Record<string, number>) || {};
      const ModuleKind = (ts.ModuleKind as Record<string, number>) || {};
      const out = (
        ts.transpileModule as (input: string, opts: Record<string, unknown>) => { outputText?: string }
      )(code, {
        compilerOptions: {
          target: typeof ScriptTarget.ES2020 === "number" ? ScriptTarget.ES2020 : 7,
          module: typeof ModuleKind.CommonJS === "number" ? ModuleKind.CommonJS : 1,
          removeComments: true,
          esModuleInterop: true,
        },
        reportDiagnostics: false,
      });
      if (out?.outputText) return out.outputText;
    } catch (e) {
      console.warn("[mods] TypeScript 转译失败，使用简易转换：", e);
    }
  }
  return naiveTranspile(code);
}

interface PendingCall {
  resolve: (msg: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: number;
}

/** A dedicated hidden iframe hosting a set of mods. */
export class ModSandbox {
  private iframe: HTMLIFrameElement | null = null;
  private ready: Promise<void> | null = null;
  private token = randomToken();
  private seq = 0;
  private pending = new Map<number, PendingCall>();
  private onMessage = (ev: MessageEvent) => {
    if (!this.iframe) return;
    const data = ev.data as Record<string, unknown> | null;
    if (!data || data.__chaosMods !== true) return;
    if (data.token !== this.token) return;
    const id = Number(data.id);
    const call = this.pending.get(id);
    if (!call) return;
    this.pending.delete(id);
    window.clearTimeout(call.timer);
    call.resolve(data);
  };

  private ensure(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      const iframe = document.createElement("iframe");
      iframe.setAttribute("sandbox", "allow-scripts");
      iframe.setAttribute("aria-hidden", "true");
      iframe.tabIndex = -1;
      iframe.title = "Chaos X Code Mod Sandbox";
      iframe.style.cssText =
        "position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none;left:-9999px;top:-9999px;";
      iframe.srcdoc = RUNNER_HTML;
      const timer = window.setTimeout(() => reject(new Error("Mod 沙箱启动超时")), 4000);
      iframe.addEventListener("load", () => {
        window.clearTimeout(timer);
        this.iframe = iframe;
        window.addEventListener("message", this.onMessage);
        resolve();
      });
      document.body.appendChild(iframe);
    });
    return this.ready;
  }

  private request(payload: Record<string, unknown>, timeoutMs = 3000): Promise<Record<string, unknown>> {
    const win = this.iframe?.contentWindow;
    if (!win) return Promise.reject(new Error("Mod 沙箱不可用"));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Mod 沙箱响应超时（可能存在死循环或阻塞）"));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      win.postMessage({ __chaosModsReq: true, ...payload, id, token: this.token }, "*");
    });
  }

  /** Loads and registers all mods in order; returns per-mod load errors. */
  async init(mods: ModCode[]): Promise<{ result: ModLoadResult; errors: { modId: string; message: string }[] }> {
    await this.ensure();
    const jsMods: { id: string; js: string }[] = [];
    const transpileErrors: { modId: string; message: string }[] = [];
    for (const m of mods) {
      try {
        jsMods.push({ id: m.id, js: await transpileMod(m.code) });
      } catch (e) {
        transpileErrors.push({ modId: m.id, message: `转译失败：${String(e)}` });
      }
    }
    const res = await this.request({ type: "init", id: 0, token: this.token, mods: jsMods }, 5000);
    const errors = [
      ...transpileErrors,
      ...((res.errors as { modId: string; message: string }[] | undefined) || []),
    ];
    return {
      result: { loaded: (res.loaded as string[]) || [], errors },
      errors,
    };
  }

  async run(event: string, payload: Record<string, unknown>, timeoutMs = 2500): Promise<ModRunResult> {
    if (!this.iframe) return { ok: true, result: payload, logs: [] };
    try {
      const res = await this.request({ type: "run", token: this.token, event, payload }, timeoutMs);
      if (res.ok) {
        return {
          ok: true,
          result: res.result,
          logs: (res.logs as { modId: string; message: string }[]) || [],
        };
      }
      return {
        ok: false,
        error: String(res.error || "Mod 执行失败"),
        logs: (res.logs as { modId: string; message: string }[]) || [],
      };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message || e), logs: [] };
    }
  }

  dispose(): void {
    window.removeEventListener("message", this.onMessage);
    for (const call of this.pending.values()) {
      window.clearTimeout(call.timer);
      call.reject(new Error("Mod 沙箱已关闭"));
    }
    this.pending.clear();
    if (this.iframe) {
      this.iframe.remove();
      this.iframe = null;
    }
    this.ready = null;
  }
}

export interface SandboxTestResult {
  ok: boolean;
  error?: string;
  logs: { modId: string; message: string }[];
}

/** Dry-runs a single mod in a throw-away sandbox (register + sample events). */
export async function testModInSandbox(code: string, id = "dry-run"): Promise<SandboxTestResult> {
  const sandbox = new ModSandbox();
  try {
    const { result, errors } = await sandbox.init([{ id, code }]);
    if (errors.length > 0) {
      return { ok: false, error: errors[0].message, logs: [] };
    }
    if (!result.loaded.includes(id)) {
      return { ok: false, error: "register(on, options) 未成功执行", logs: [] };
    }
    const logs: { modId: string; message: string }[] = [];
    const samples: [string, Record<string, unknown>][] = [
      ["prompt.before", { text: "Chaos X Code 沙箱试运行" }],
      ["tool.before", { name: "read_file", args: { path: "README.md" } }],
      ["tool.after", { name: "read_file", args: { path: "README.md" }, ok: true, output: "ok" }],
      ["permission.request", { kind: "write_file", title: "写入文件", detail: "README.md" }],
      ["ui.render", { slot: "statusbar", text: "" }],
    ];
    for (const [ev, payload] of samples) {
      const r = await sandbox.run(ev, payload, 1500);
      logs.push(...r.logs);
      if (!r.ok) {
        return { ok: false, error: `${ev} 钩子执行失败：${r.error || "未知错误"}`, logs };
      }
      if (ev === "tool.before" && r.result && typeof r.result === "object") {
        const blocked = (r.result as { blocked?: boolean }).blocked;
        if (blocked) {
          return {
            ok: false,
            error: "tool.before 钩子在试运行时阻断了普通只读工具（read_file），请检查匹配条件",
            logs,
          };
        }
      }
    }
    return { ok: true, logs };
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message || e), logs: [] };
  } finally {
    sandbox.dispose();
  }
}
