// Runtime event bus bridge for Mods. Hooks live inside the sandboxed iframe;
// the app dispatches events through `modRuntime.runEvent(event, payload)`.
// Multiple mods run in load order (first loaded sees the event first and gets
// the final result last), hooks may observe / rewrite / answer directly / wrap.
import { api } from "../services/api";
import { ModSandbox, type ModCode } from "./sandbox";

export type ModEventName =
  | "prompt.before"
  | "tool.before"
  | "tool.after"
  | "permission.request"
  | "ui.render";

export const MOD_EVENTS: ModEventName[] = [
  "prompt.before",
  "tool.before",
  "tool.after",
  "permission.request",
  "ui.render",
];

class ModRuntime {
  private sandbox: ModSandbox | null = null;
  private loaded: string[] = [];
  private loading: Promise<{ loaded: string[]; errors: { modId: string; message: string }[] }> | null = null;

  /** Reloads all enabled mods into a fresh sandbox. Returns load result. */
  async load(mods: ModCode[]): Promise<{ loaded: string[]; errors: { modId: string; message: string }[] }> {
    this.dispose();
    if (!mods.length) return { loaded: [], errors: [] };
    const sandbox = new ModSandbox();
    this.loading = (async () => {
      try {
        const { result } = await sandbox.init(mods);
        this.sandbox = sandbox;
        this.loaded = [...result.loaded];
        return result;
      } catch (e) {
        sandbox.dispose();
        const message = String((e as Error)?.message || e);
        return { loaded: [], errors: mods.map((m) => ({ modId: m.id, message })) };
      } finally {
        this.loading = null;
      }
    })();
    return this.loading;
  }

  /** Runs an event through all registered hooks (sandboxed). */
  async runEvent<T = Record<string, unknown>>(
    event: ModEventName,
    payload: Record<string, unknown>,
  ): Promise<T> {
    const fallback = (): T =>
      (event === "permission.request" ? { decision: "ask", ...payload } : payload) as T;
    if (this.loading) await this.loading.catch(() => undefined);
    if (!this.sandbox || this.loaded.length === 0) return fallback();
    const res = await this.sandbox.run(event, payload);
    if (res.logs && res.logs.length > 0) {
      for (const line of res.logs.slice(0, 5)) {
        void api
          .modLog({ level: "info", modId: line.modId, event: `hook:${event}`, message: line.message })
          .catch(() => undefined);
      }
    }
    if (!res.ok) {
      const message = res.error || "Mod 钩子执行失败";
      console.warn(`[mods] ${event} 执行失败：${message}`);
      void api
        .modLog({ level: "error", event: `hook:${event}`, message })
        .catch(() => undefined);
      return fallback();
    }
    if (res.result === undefined || res.result === null) return fallback();
    return res.result as T;
  }

  isActive(): boolean {
    return this.loaded.length > 0;
  }

  activeMods(): string[] {
    return [...this.loaded];
  }

  dispose(): void {
    this.sandbox?.dispose();
    this.sandbox = null;
    this.loaded = [];
  }
}

export const modRuntime = new ModRuntime();
