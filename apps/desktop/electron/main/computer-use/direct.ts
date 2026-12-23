import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { validateAnswerAction } from "@xueer/computer-use";
import type {
  ComputerAction,
  ComputerActResult,
  ComputerGrantView,
  ComputerInspection,
  ComputerNode,
  ComputerTarget,
  ComputerToolArgs,
  ComputerUseSettings,
} from "@xueer/shared";
import type { LocalToolResult } from "../agent-sidecar";
import type { HostProcess } from "../host-process";
import type { captureGrantedWindow } from "./capture";
import type { ComputerCursorOverlay } from "./cursor-overlay";
import { launchMatchTokens, targetMatchesLaunch } from "./app-identity";
import { launchComputerTarget } from "./launch";

type Host = Pick<HostProcess, "call">;

export type DirectComputerOptions = {
  capture: typeof captureGrantedWindow;
  launch?: (target: string) => Promise<void>;
  dataDir?: string;
  overlay: Pick<ComputerCursorOverlay, "apply">;
  onGrant?: (grant: ComputerGrantView | null) => void;
  requestApproval?: (
    request: {
      sessionId: string;
      instruction: string;
      targetLabel: string;
      actions: string[];
    },
    signal: AbortSignal,
  ) => Promise<boolean>;
  log?: (message: string, data?: Record<string, unknown>) => void;
};

/** Refusals arrive on the RPC error; keep the real code and message. */
function coded(error: unknown): Error & { code: string } {
  const errorCode =
    error && typeof error === "object" && "errorCode" in error
      ? (error as { errorCode?: unknown }).errorCode
      : undefined;
  const message = error instanceof Error ? error.message : String(error);
  return Object.assign(new Error(message), {
    code: typeof errorCode === "string" && errorCode.trim() ? errorCode : "COMPUTER_ACTION_REJECTED",
  });
}

function failure(errorCode: string, message: string): LocalToolResult {
  return { ok: false, isError: true, errorCode, content: { kind: "computer-direct-error", errorCode, message } };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForNewTarget(
  host: Host,
  before: ReadonlySet<string>,
  signal: AbortSignal,
  launchSpec?: string,
): Promise<string | undefined> {
  const tokens = launchMatchTokens(launchSpec);
  const deadline = Date.now() + 8_000;
  const isEligible = (target: ComputerTarget) =>
    !target.refusedReason
    && !/xueer|electron/i.test(target.appKey)
    && !/^(program manager|运行)$/i.test(target.title.trim());
  while (Date.now() < deadline && !signal.aborted) {
    await sleep(300);
    try {
      const { targets } = await host.call<{ targets: ComputerTarget[] }>("computer.listTargets", {});
      const found = targets.find(
        (target) => isEligible(target)
          && (!before.has(target.targetId) || targetMatchesLaunch(target, tokens)),
      );
      if (found) return found.targetId;
    } catch {
      // Keep polling until the deadline; grantCreate reports real refusals.
    }
  }
  return undefined;
}

async function revokeGrant(host: Host, grantId: string, onGrant?: (grant: ComputerGrantView | null) => void) {
  try {
    await host.call("computer.grantRevoke", { grantId, reason: "task-complete" });
  } catch {
    // Best effort; clear the indicator either way.
  }
  onGrant?.(null);
}

function actionFromArgs(input: ComputerToolArgs): ComputerAction | undefined {
  const op = input.op;
  if (!op || op === "observe" || op === "end") return undefined;
  const action: ComputerAction = { kind: op };
  if (input.uid) action.uid = input.uid;
  if (input.point) action.point = input.point;
  if (input.to) action.to = input.to;
  if (input.text !== undefined) action.text = input.text;
  if (input.keys) action.keys = input.keys;
  if (input.scroll) action.scroll = input.scroll;
  if (input.option) action.option = input.option;
  return action;
}

function nodeLine(node: ComputerNode, index: number, grant: ComputerGrantView): string | undefined {
  if (!node.enabled) return undefined;
  if (node.actions.length === 0 && !node.hasValue && !node.focused) return undefined;
  const parts = [`${index + 1}. uid=${node.uid}`, node.role];
  if (node.label) parts.push(JSON.stringify(node.label.slice(0, 120)));
  if (node.bounds && node.bounds.width > 0 && node.bounds.height > 0) {
    const x = Math.round(node.bounds.x - grant.bounds.x);
    const y = Math.round(node.bounds.y - grant.bounds.y);
    const w = Math.round(node.bounds.width);
    const h = Math.round(node.bounds.height);
    parts.push(`center=${Math.round(x + w / 2)},${Math.round(y + h / 2)}`, `box=${x},${y},${w},${h}`);
  }
  if (node.hasValue) parts.push("hasValue");
  if (node.focused) parts.push("focused");
  if (node.actions.length > 0) parts.push(`actions=${node.actions.join("|")}`);
  return parts.join(" ");
}

function formatObservation(
  grant: ComputerGrantView,
  inspection: ComputerInspection,
  screenshot: { path?: string; width: number; height: number } | undefined,
  targets?: readonly ComputerTarget[],
): string {
  const lines = [
    `Window: ${grant.targetLabel} (${grant.targetId})`,
    `Window size: ${Math.round(grant.bounds.width)}x${Math.round(grant.bounds.height)}; origin screen: ${grant.bounds.x},${grant.bounds.y}`,
    `Grant: ${grant.grantId}; revision=${inspection.revision}; remainingBudget=${grant.remainingBudget}`,
  ];
  if (screenshot) {
    const pathText = screenshot.path ? `${screenshot.path}` : "not saved to a file";
    lines.push(
      `Screenshot: ${pathText} (${screenshot.width}x${screenshot.height} px). The screenshot is attached to this result; do not call Read on it.`,
    );
    if (
      screenshot.width > 0 &&
      screenshot.height > 0 &&
      (screenshot.width !== Math.round(grant.bounds.width) || screenshot.height !== Math.round(grant.bounds.height))
    ) {
      lines.push(
        `Screenshot differs from window size: give point in screenshot ${screenshot.width}x${screenshot.height} pixels; the tool converts it. Prefer uid for elements.`,
      );
    }
  } else {
    lines.push("Screenshot: unavailable (grant is accessibility-only or capture failed). Use uid/center.");
  }
  const linesOfNodes: string[] = [];
  let shown = 0;
  for (const node of inspection.nodes) {
    const line = nodeLine(node, shown, grant);
    if (line) {
      linesOfNodes.push(line);
      shown += 1;
      if (shown >= 160) break;
    }
  }
  lines.push(`Elements (${shown}/${inspection.nodes.length}):`, ...linesOfNodes);
  if (targets && targets.length > 0) {
    lines.push(
      `Windows: ${targets
        .slice(0, 20)
        .map((target) => `${target.targetId} ${JSON.stringify(target.title)}${target.refusedReason ? " (refused)" : ""}`)
        .join("; ")}`,
    );
  }
  return lines.join("\n");
}

/**
 * Direct-drive controller for the `Computer` tool.
 *
 * One `Computer` call with `op` performs exactly one atomic action (or an
 * observation) with no inner model at all: the conversation model itself uses
 * the observation and decides the next action. The task grant persists across
 * calls until `op:"end"` revokes it, so the model can chain actions without
 * re-approving or re-binding every step.
 */
export function createDirectComputer(options: DirectComputerOptions) {
  let lastScreenshot: { sessionId: string; width: number; height: number } | undefined;
  let shotCounter = 0;

  const captureObservation = async (
    grant: ComputerGrantView,
    inspection: ComputerInspection,
    sessionId: string,
    includeWindows: boolean,
    host: Host,
  ): Promise<{
    text: string;
    image?: { type: "image"; data: string; mimeType: string };
    screenshotPath?: string;
  }> => {
    const windows = includeWindows && grant.scope !== "window"
      ? await host
          .call<{ targets: ComputerTarget[] }>("computer.listTargets", {})
          .then((result) => result.targets)
          .catch(() => undefined)
      : undefined;
    const pixels = grant.capture === "a11y-and-pixels"
      ? await options.capture({ targetId: grant.targetId, bounds: grant.bounds, log: options.log })
      : undefined;
    let screenshot: { path?: string; width: number; height: number } | undefined;
    let image: { type: "image"; data: string; mimeType: string } | undefined;
    if (pixels) {
      screenshot = { width: pixels.width, height: pixels.height };
      image = { type: "image", data: pixels.base64, mimeType: "image/png" };
      if (options.dataDir) {
        try {
          const safeSession = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_");
          const dir = join(options.dataDir, "scratch", safeSession, "computer");
          await mkdir(dir, { recursive: true });
          shotCounter += 1;
          const file = join(dir, `shot-${Date.now()}-${shotCounter}.png`);
          await writeFile(file, Buffer.from(pixels.base64, "base64"));
          screenshot.path = file;
        } catch (error) {
          options.log?.("computer direct screenshot save failed", { error: String(error) });
        }
      }
      lastScreenshot = { sessionId, width: pixels.width, height: pixels.height };
    }
    options.overlay.apply({ kind: "show", grantId: grant.grantId, bounds: grant.bounds });
    return {
      text: formatObservation(grant, inspection, screenshot, windows),
      ...(image ? { image } : {}),
      ...(screenshot?.path ? { screenshotPath: screenshot.path } : {}),
    };
  };

  return async (input: {
    host: Host;
    sessionId: string;
    args: ComputerToolArgs;
    signal: AbortSignal;
    computerUse: ComputerUseSettings;
  }): Promise<LocalToolResult> => {
    const { host, sessionId, args, signal, computerUse } = input;
    const launch = options.launch ?? launchComputerTarget;
    try {
      if (args.op === "end") {
        const described = await host.call<{ grant: ComputerGrantView | null }>("computer.grantDescribe", {});
        const active = described.grant;
        if (active && active.state === "active" && active.sessionId === sessionId) {
          await revokeGrant(host, active.grantId, options.onGrant);
          return { ok: true, content: { kind: "computer-direct-end", ok: true, message: "Computer task grant closed." } };
        }
        return { ok: true, content: { kind: "computer-direct-end", ok: true, message: "No open computer task grant." } };
      }

      let described = await host.call<{ grant: ComputerGrantView | null }>("computer.grantDescribe", {});
      let grant = described.grant && described.grant.state === "active" ? described.grant : null;
      if (grant && grant.sessionId !== sessionId) {
        return failure("COMPUTER_GRANT_IN_USE", "Another session holds the active computer-use grant.");
      }

      // A launch starts a new task window: close any old grant first.
      if (grant && args.launch) {
        await revokeGrant(host, grant.grantId, options.onGrant);
        grant = null;
      }

      if (!grant) {
        if (computerUse.permissionMode === "confirm") {
          const approved = options.requestApproval
            ? await options.requestApproval(
                {
                  sessionId,
                  instruction: args.instruction ?? "Operate the computer",
                  targetLabel: "the foreground window",
                  actions: [
                    ...(args.launch ? ["launch"] : []),
                    "click", "double_click", "right_click", "drag", "scroll", "type_text", "press_keys",
                  ],
                },
                signal,
              )
            : false;
          if (!approved) {
            return failure(
              "COMPUTER_APPROVAL_DENIED",
              signal.aborted
                ? "The computer task was stopped before it started."
                : "The user did not approve this computer task. Do not retry; ask the user if they still want it.",
            );
          }
        }
        let launchedTargetId: string | undefined;
        if (args.launch) {
          const before = await host
            .call<{ targets: ComputerTarget[] }>("computer.listTargets", {})
            .then((result) => new Set(result.targets.map((target) => target.targetId)))
            .catch(() => new Set<string>());
          try {
            await launch(args.launch);
          } catch (error) {
            return failure(
              "COMPUTER_LAUNCH_FAILED",
              `Could not open "${args.launch}": ${error instanceof Error ? error.message : String(error)}`,
            );
          }
          launchedTargetId = await waitForNewTarget(host, before, signal, args.launch);
        }
        grant = await host.call<ComputerGrantView>("computer.grantCreate", {
          sessionId,
          origin: "agent",
          ...(launchedTargetId ? { targetId: launchedTargetId } : {}),
          ...(computerUse.defaultInputPolicy ? { inputPolicy: computerUse.defaultInputPolicy } : {}),
          ...(computerUse.defaultCapture ? { capture: computerUse.defaultCapture } : {}),
          ...(computerUse.actionBudget ? { actionBudget: computerUse.actionBudget } : {}),
          ...(computerUse.idleExpiryMs ? { idleExpiryMs: computerUse.idleExpiryMs } : {}),
        });
        options.onGrant?.(grant);
      }

      const inspection = await host.call<ComputerInspection>("computer.inspect", {
        grantId: grant.grantId,
        sessionId,
      });
      const refreshed = await host.call<{ grant: ComputerGrantView | null }>("computer.grantDescribe", {});
      const live = refreshed.grant;
      if (!live || live.state !== "active" || live.grantId !== grant.grantId) {
        throw Object.assign(new Error("the grant is no longer active"), { errorCode: "COMPUTER_GRANT_EXPIRED" });
      }
      grant = live;
      options.onGrant?.(live);

      if (args.op === "observe" || args.op === undefined) {
        const observation = await captureObservation(grant, inspection, sessionId, true, host);
        return {
          ok: true,
          content: {
            kind: "computer-direct-observation",
            ok: true,
            text: observation.text,
            content: [
              { type: "text", text: observation.text },
              ...(observation.image ? [observation.image] : []),
            ],
            grantId: grant.grantId,
            revision: inspection.revision,
            remainingBudget: grant.remainingBudget,
            ...(observation.screenshotPath ? { screenshotPath: observation.screenshotPath } : {}),
          },
        };
      }

      const action = actionFromArgs(args);
      if (!action) return failure("COMPUTER_ACTION_REJECTED", `Unknown computer operation: ${String(args.op)}`);
      const validated = validateAnswerAction(action, inspection, {
        screenshot:
          lastScreenshot && lastScreenshot.sessionId === sessionId
            ? { width: lastScreenshot.width, height: lastScreenshot.height }
            : undefined,
      });
      if (!validated.ok) return failure("COMPUTER_ACTION_REJECTED", validated.reason);

      const origin = grant.bounds;
      const bounds = validated.node?.bounds;
      const point = bounds
        ? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
        : validated.action.point
          ? { x: origin.x + validated.action.point.x, y: origin.y + validated.action.point.y }
          : undefined;
      if (point) {
        options.overlay.apply({
          kind: validated.action.kind === "type_text" || validated.action.kind === "set_value" ? "type" : "press",
          grantId: grant.grantId,
          x: point.x,
          y: point.y,
          ...(validated.action.kind === "type_text" || validated.action.kind === "set_value"
            ? { chars: validated.action.text?.length ?? 0 }
            : { action: validated.action.kind }),
        } as never);
      }

      const dispatched = await host.call<ComputerActResult>("computer.act", {
        grantId: grant.grantId,
        sessionId,
        expectedRevision: inspection.revision,
        action: validated.action,
      });
      if (dispatched.remainingBudget > 0) {
        options.onGrant?.({ ...grant, remainingBudget: dispatched.remainingBudget });
      }

      // Return the updated screen with the action result so the next decision
      // does not need a separate observe roundtrip.
      let observationText: string | undefined;
      let observationImage: { type: "image"; data: string; mimeType: string } | undefined;
      let observationRevision: number | undefined;
      let observationScreenshotPath: string | undefined;
      if (dispatched.remainingBudget > 0) {
        try {
          await sleep(120);
          const nextInspection = await host.call<ComputerInspection>("computer.inspect", {
            grantId: grant.grantId,
            sessionId,
          });
          const nextDescribed = await host.call<{ grant: ComputerGrantView | null }>("computer.grantDescribe", {});
          const nextGrant = nextDescribed.grant;
          if (nextGrant && nextGrant.state === "active" && nextGrant.grantId === grant.grantId) {
            grant = nextGrant;
            options.onGrant?.(nextGrant);
            const observation = await captureObservation(grant, nextInspection, sessionId, false, host);
            observationText = observation.text;
            observationImage = observation.image;
            observationRevision = nextInspection.revision;
            observationScreenshotPath = observation.screenshotPath;
          }
        } catch (error) {
          options.log?.("computer direct post-action observation failed", { error: String(error) });
        }
      }

      return {
        ok: true,
        content: {
          kind: "computer-direct-action",
          ok: true,
          action: validated.action.kind,
          target: validated.node?.label ?? validated.action.uid ?? (point ? `${Math.round(point.x)},${Math.round(point.y)}` : undefined),
          remainingBudget: dispatched.remainingBudget,
          ...(observationText
            ? {
                text: observationText,
                content: [
                  { type: "text", text: observationText },
                  ...(observationImage ? [observationImage] : []),
                ],
                revision: observationRevision,
                ...(observationScreenshotPath ? { screenshotPath: observationScreenshotPath } : {}),
              }
            : {}),
          hint:
            dispatched.remainingBudget === 0
              ? "Action budget exhausted. Call op=end and tell the user."
              : observationText
                ? "Updated screen is attached; decide the next action directly without a separate observe call. Call op=end when the task is done."
                : "Call op=observe when you need to see the updated screen; call op=end when the task is done.",
        },
      };
    } catch (error) {
      const refusal = coded(error);
      return failure(refusal.code, refusal.message);
    }
  };
}