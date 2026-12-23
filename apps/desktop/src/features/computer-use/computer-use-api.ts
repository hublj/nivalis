import {
  IPC,
  type ComputerApprovalRequest,
  type ComputerCapabilities,
  type ComputerCursorEvent,
  type ComputerGrantView,
  type ComputerStepRecord,
} from "@xueer/shared";

/**
 * The renderer's computer-use surface (ADR 0342, ADR 0344).
 *
 * Read and stop — nothing here mints a grant, enumerates windows, or
 * dispatches input, because the renderer is the one process that must never
 * hold that authority. A refusal keeps its `COMPUTER_*` code so the UI can
 * name it instead of guessing.
 */

export type ComputerUseError = Error & { code: string };

function computerError(code: string, message: string): ComputerUseError {
  return Object.assign(new Error(message), { code });
}

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const bridge = window.piDesktop;
  if (!bridge) throw computerError("HOST_UNAVAILABLE", "Desktop bridge unavailable");
  const result = await bridge.invoke<T>(channel, ...args);
  if (!result.ok) throw computerError(result.error.code, result.error.message);
  return result.data;
}

export const computerUseApi = {
  capabilities: () => invoke<ComputerCapabilities>(IPC.invoke.computerCapabilities),
  requestPermission: () => invoke<ComputerCapabilities>(IPC.invoke.computerRequestPermission),
  grant: () => invoke<{ grant: ComputerGrantView | null }>(IPC.invoke.computerGrantDescribe),
  revokeGrant: (reason: string) =>
    invoke<{ revoked: boolean }>(IPC.invoke.computerGrantRevoke, { reason }),
  approvalRespond: (requestId: string, approved: boolean) =>
    invoke<{ accepted: boolean }>(IPC.invoke.computerApprovalRespond, { requestId, approved }),
  onApprovalRequest: (handler: (request: ComputerApprovalRequest) => void): (() => void) => {
    const bridge = window.piDesktop;
    if (!bridge) return () => undefined;
    return bridge.on(IPC.event.computerApprovalRequest, (payload: unknown) => {
      const request = payload as ComputerApprovalRequest | undefined;
      if (request && typeof request.requestId === "string") handler(request);
    });
  },
  onStep: (handler: (step: ComputerStepRecord, sessionId: string) => void): (() => void) => {
    const bridge = window.piDesktop;
    if (!bridge) return () => undefined;
    return bridge.on(IPC.event.computerStep, (payload: unknown) => {
      const body = payload as { sessionId?: unknown; step?: ComputerStepRecord } | undefined;
      if (body?.step && typeof body.sessionId === "string") handler(body.step, body.sessionId);
    });
  },
  onGrantChanged: (handler: (grant: ComputerGrantView | null) => void): (() => void) => {
    const bridge = window.piDesktop;
    if (!bridge) return () => undefined;
    return bridge.on(IPC.event.computerGrantChanged, (payload: unknown) => {
      const grant = (payload as { grant?: ComputerGrantView | null } | undefined)?.grant ?? null;
      handler(grant);
    });
  },
  onCursor: (handler: (event: ComputerCursorEvent) => void): (() => void) => {
    const bridge = window.piDesktop;
    if (!bridge) return () => undefined;
    return bridge.on(IPC.event.computerCursor, (payload: unknown) => {
      handler(payload as ComputerCursorEvent);
    });
  },
};
