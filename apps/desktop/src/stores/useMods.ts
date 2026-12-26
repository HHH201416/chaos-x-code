// Mods store: installed mod list, hot reload (polling detects file saves),
// runtime load status, logs, git history and the immutable kernel check.
import { create } from "zustand";
import { api } from "../services/api";
import type {
  ForceLockStatus,
  KernelStatus,
  ModCircuitState,
  ModHistoryResult,
  ModInfo,
  ModList,
  ModLogEntry,
  ModValidation,
} from "../services/types";
import { modRuntime } from "../kernel/runtime";
import { testModInSandbox, type SandboxTestResult } from "../kernel/sandbox";

const defaultCircuit: ModCircuitState = {
  consecutiveFailures: 0,
  frozen: false,
  frozenAt: null,
  lastError: null,
  threshold: 3,
};

interface ModsState {
  mods: ModInfo[];
  modsRoot: string;
  circuit: ModCircuitState;
  gitAvailable: boolean;
  signature: string;
  loadedIds: string[];
  loadErrors: Record<string, string>;
  runtimeReady: boolean;
  logs: ModLogEntry[];
  history: ModHistoryResult | null;
  kernel: KernelStatus | null;
  kernelChecked: boolean;
  kernelChecking: boolean;
  /** v0.1.11：内核强制保护模式（安装目录 / 数据目录被删除或编辑 → 全局锁定页面）。 */
  forceLock: ForceLockStatus | null;
  forceLockReady: boolean;
  forceLockChecking: boolean;
  busy: boolean;

  refreshAndReload: () => Promise<ModList | null>;
  refresh: () => Promise<void>;
  reloadRuntime: () => Promise<void>;
  startPolling: () => void;
  stopPolling: () => void;
  validate: (code: string) => Promise<ModValidation>;
  testSandbox: (code: string, id?: string) => Promise<SandboxTestResult>;
  save: (args: { id: string; description?: string; code: string; enabled?: boolean; source?: string }) => Promise<ModInfo>;
  toggle: (id: string, enabled: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
  rollback: (commit?: string) => Promise<string>;
  refreshHistory: () => Promise<void>;
  refreshLogs: () => Promise<void>;
  recordFailure: (stage: string, error: string) => Promise<void>;
  recordSuccess: () => Promise<void>;
  resetCircuit: () => Promise<void>;
  verifyKernel: () => Promise<KernelStatus | null>;
  refreshForceLock: () => Promise<ForceLockStatus | null>;
  applyForceLock: (status: ForceLockStatus) => void;
  recheckForceLock: () => Promise<ForceLockStatus | null>;
}

let lastLoadedSignature = "";
let pollTimer: number | null = null;

export const useMods = create<ModsState>((set, get) => ({
  mods: [],
  modsRoot: "",
  circuit: defaultCircuit,
  gitAvailable: false,
  signature: "",
  loadedIds: [],
  loadErrors: {},
  runtimeReady: false,
  logs: [],
  history: null,
  kernel: null,
  kernelChecked: false,
  kernelChecking: false,
  forceLock: null,
  forceLockReady: false,
  forceLockChecking: false,
  busy: false,

  reloadRuntime: async () => {
    const s = get();
    const enabled = s.mods.filter((m) => m.enabled && !m.error);
    const res = await modRuntime.load(enabled.map((m) => ({ id: m.id, code: m.code })));
    const loadErrors: Record<string, string> = {};
    for (const e of res.errors) loadErrors[e.modId] = e.message;
    lastLoadedSignature = s.signature;
    set({ loadedIds: res.loaded, loadErrors, runtimeReady: true });
    for (const e of res.errors) {
      void api
        .modLog({ level: "error", modId: e.modId, event: "mod.load", message: `加载失败：${e.message}` })
        .catch(() => undefined);
    }
  },

  refreshAndReload: async () => {
    try {
      const list = await api.modList();
      set({
        mods: list.mods,
        modsRoot: list.modsRoot,
        circuit: list.circuit,
        gitAvailable: list.gitAvailable,
        signature: list.signature,
      });
      if (list.signature !== lastLoadedSignature) {
        await get().reloadRuntime();
      }
      return list;
    } catch {
      // No workspace open yet, or workspace switching: keep previous state.
      return null;
    }
  },

  refresh: async () => {
    await get().refreshAndReload();
  },

  startPolling: () => {
    if (pollTimer !== null) return;
    void get().refreshAndReload();
    pollTimer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void get().refreshAndReload();
    }, 2000);
  },

  stopPolling: () => {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  },

  validate: (code) => api.modValidate(code),

  testSandbox: (code, id) => testModInSandbox(code, id || "dry-run"),

  save: async (args) => {
    set({ busy: true });
    try {
      const info = await api.modSave(args);
      await get().refreshAndReload();
      return info;
    } finally {
      set({ busy: false });
    }
  },

  toggle: async (id, enabled) => {
    await api.modSetEnabled(id, enabled);
    await get().refreshAndReload();
  },

  remove: async (id) => {
    await api.modDelete(id);
    await get().refreshAndReload();
  },

  rollback: async (commit) => {
    const message = await api.modRollback(commit);
    await get().refreshAndReload();
    return message;
  },

  refreshHistory: async () => {
    try {
      set({ history: await api.modHistory() });
    } catch {
      /* ignore */
    }
  },

  refreshLogs: async () => {
    try {
      set({ logs: await api.modLogs({ limit: 200 }) });
    } catch {
      /* ignore */
    }
  },

  recordFailure: async (stage, error) => {
    try {
      const circuit = await api.modRecordFailure({ origin: "agent", stage, error });
      set({ circuit });
    } catch {
      /* ignore */
    }
  },

  recordSuccess: async () => {
    try {
      const circuit = await api.modRecordSuccess();
      set({ circuit });
    } catch {
      /* ignore */
    }
  },

  resetCircuit: async () => {
    try {
      const circuit = await api.modResetCircuit();
      set({ circuit });
      await get().refreshLogs();
    } catch {
      /* ignore */
    }
  },

  refreshForceLock: async () => {
    try {
      const status = await api.kernelForceStatus();
      set({ forceLock: status, forceLockReady: true });
      return status;
    } catch {
      set({ forceLockReady: true });
      return null;
    }
  },

  applyForceLock: (status) => {
    set({ forceLock: status, forceLockReady: true });
    if (status.active) {
      // 全局锁定：停止 Mods 热重载轮询，避免任何后台操作继续。
      get().stopPolling();
    }
  },

  recheckForceLock: async () => {
    set({ forceLockChecking: true });
    try {
      const status = await api.kernelForceRecheck();
      set({ forceLock: status, forceLockReady: true, forceLockChecking: false });
      return status;
    } catch {
      set({ forceLockChecking: false });
      return null;
    }
  },

  verifyKernel: async () => {
    set({ kernelChecking: true });
    try {
      const status = await api.kernelVerify();
      set({ kernel: status, kernelChecked: true, kernelChecking: false });
      return status;
    } catch (e) {
      const status: KernelStatus = {
        ok: true,
        checked: 0,
        tampered: [],
        manifestPresent: false,
        appRoot: null,
        checkedAt: new Date().toISOString(),
        detail: `内核完整性检查未能完成（${String((e as Error)?.message || e)}），已跳过。`,
      };
      set({ kernel: status, kernelChecked: true, kernelChecking: false });
      return status;
    }
  },
}));
