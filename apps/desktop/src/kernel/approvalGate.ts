// Approval gate that lets Mods (`permission.request` hooks) approve or deny a
// pending approval request before the user is asked. The built-in guard rails
// (protected paths, command protected-path checks, full-access policy) are
// enforced by the Rust backend before this gate runs and cannot be overridden.
import { modRuntime } from "./runtime";

export interface PermissionGateInput {
  kind: string;
  title: string;
  detail: string;
  path?: string | null;
  command?: string | null;
}

export interface PermissionGateResult {
  decision: "ask" | "approve" | "deny";
  reason?: string;
}

export async function gatePermission(input: PermissionGateInput): Promise<PermissionGateResult> {
  if (!modRuntime.isActive()) return { decision: "ask" };
  const res = await modRuntime.runEvent<Record<string, unknown>>("permission.request", {
    kind: input.kind,
    title: input.title,
    detail: input.detail,
    path: input.path ?? undefined,
    command: input.command ?? undefined,
  });
  const decision = res && typeof res.decision === "string" ? res.decision : "ask";
  if (decision === "approve" || decision === "deny") {
    return {
      decision,
      reason: typeof res?.reason === "string" ? res.reason : undefined,
    };
  }
  return { decision: "ask" };
}
