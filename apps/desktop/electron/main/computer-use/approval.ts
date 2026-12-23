/**
 * One-task approval broker for the `confirm` permission mode.
 *
 * Main sends one approval request to the renderer, waits for the user's
 * Allow once / Deny answer, and expires with the tool call's abort signal.
 * The renderer never mints a grant: it only answers this question, and the
 * service still mints the host grant only after `true`.
 */
import { randomUUID } from "node:crypto";
import type { ComputerApprovalRequest } from "@xueer/shared";

type Pending = {
  resolve: (approved: boolean) => void;
};

const pending = new Map<string, Pending>();
let deliver: ((request: ComputerApprovalRequest) => void) | null = null;

export function configureComputerApproval(send: (request: ComputerApprovalRequest) => void): void {
  deliver = send;
}

export function respondComputerApproval(requestId: string, approved: boolean): { accepted: boolean } {
  const entry = pending.get(requestId);
  if (!entry) return { accepted: false };
  pending.delete(requestId);
  entry.resolve(approved);
  return { accepted: true };
}

export function requestComputerApproval(
  input: Omit<ComputerApprovalRequest, "requestId">,
  signal: AbortSignal,
): Promise<boolean> {
  if (!deliver) return Promise.resolve(false);
  if (signal.aborted) return Promise.resolve(false);
  const requestId = randomUUID();
  const request: ComputerApprovalRequest = { ...input, requestId };
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      if (pending.delete(requestId)) resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    pending.set(requestId, {
      resolve: (approved) => {
        signal.removeEventListener("abort", onAbort);
        resolve(approved);
      },
    });
    try {
      deliver?.(request);
    } catch {
      pending.delete(requestId);
      signal.removeEventListener("abort", onAbort);
      resolve(false);
    }
  });
}