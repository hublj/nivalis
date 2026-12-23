import { completeOneShot, type RuntimeProviderConfig } from "@xueer/agent-runtime";
import { runComputerLoop, type DecisionRequest, type Observation } from "@xueer/computer-use";
import {
  validateComputerToolArgs,
  type AppSettings,
  type ComputerActResult,
  type ComputerCursorEvent,
  type ComputerGrantView,
  type ComputerInspection,
  type ComputerRunResult,
  type ComputerStepRecord,
  type ComputerTarget,
} from "@xueer/shared";
import type { Context } from "@earendil-works/pi-ai";
import type { LocalToolHandler, LocalToolResult } from "../agent-sidecar";
import type { HostProcess } from "../host-process";
import { captureGrantedWindow } from "./capture";
import type { ComputerCursorOverlay } from "./cursor-overlay";
import { createDirectComputer } from "./direct";
import { launchComputerTarget } from "./launch";

/**
 * The `Computer` tool handler (ADR 0342 §1, §2).
 *
 * The loop lives here because it needs two things host-core deliberately does
 * not have: a model provider and Chromium. Everything that can *refuse* stays
 * in host-core, and this handler cannot talk itself past any of it — it asks
 * for a grant it cannot shape, holds none of its own, and re-reads the live
 * grant from the host on every observation.
 *
 * Since ADR 0344 the grant is desktop-wide and minted here, automatically, on
 * the first call of a session: enabling the feature in Settings is the user's
 * consent, and Stop plus the host's cooldown is how they take it back.
 *
 * The tool is registered as a local tool whose permission evaluation runs in
 * host-core first (`tools.execute`, the `GenerateImages` shape), so reaching
 * this code already means the host authorised the call.
 */

export type ComputerUseLaunchResolver = (
  binding: { providerId: string; modelId: string },
  sessionId: string,
) => Promise<RuntimeProviderConfig | null>;

function failure(errorCode: string, message: string): LocalToolResult {
  return {
    ok: false,
    isError: true,
    errorCode,
    content: { kind: "computer-use-error", errorCode, message },
  };
}

type ComputerApprovalPrompt = {
  sessionId: string;
  instruction: string;
  targetLabel: string;
  actions: string[];
};

/** Host refusals arrive as `errorCode`; the loop reads `code`. */
function coded(error: unknown): Error & { code: string } {
  const errorCode =
    error && typeof error === "object" && "errorCode" in error
      ? (error as { errorCode?: unknown }).errorCode
      : undefined;
  const message = error instanceof Error ? error.message : String(error);
  return Object.assign(new Error(message), {
    // Keep the host's real code (INTERNAL included): rewriting every unknown
    // failure to COMPUTER_ACTION_REJECTED is what hid the cause in v1.
    code: typeof errorCode === "string" && errorCode.trim()
      ? errorCode
      : "COMPUTER_ACTION_REJECTED",
  });
}

/** What the model is sent. Images ride along only under a pixel grant. */
function decisionContext(request: DecisionRequest): Context {
  const text = [
    `Task: ${request.instruction}`,
    "",
    request.observation,
    "",
    "Steps so far:",
    request.history,
    "",
    "Answer with one JSON object.",
  ].join("\n");
  return {
    systemPrompt: request.system,
    messages: [
      {
        role: "user",
        content: request.capture
          ? [
              { type: "text", text },
              { type: "image", data: request.capture.base64, mimeType: request.capture.mimeType },
            ]
          : text,
        timestamp: Date.now(),
      },
    ],
  } as Context;
}

/**
 * End a `confirm`-mode task grant: one approval = one Computer call. The
 * host revoke is authoritative; if it fails we still clear the indicator so
 * no stale live grant is shown.
 */
async function endConfirmTaskGrant(
  host: Pick<HostProcess, "call">,
  grantId: string,
  options: { onGrant?: (grant: ComputerGrantView | null) => void },
): Promise<void> {
  try {
    await host.call("computer.grantRevoke", { grantId, reason: "task-complete" });
  } catch {
    // Best effort; the indicator is cleared either way below.
  }
  options.onGrant?.(null);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wait for the launched application's top-level window to appear and return
 * its target id. A browser reusing an existing window may create no new
 * target; in that case the host binds the foreground window instead.
 */
async function waitForNewTarget(
  host: Pick<HostProcess, "call">,
  before: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<string | undefined> {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline && !signal.aborted) {
    await sleep(300);
    try {
      const { targets } = await host.call<{ targets: ComputerTarget[] }>("computer.listTargets", {});
      const found = targets.find(
        (target) =>
          !before.has(target.targetId)
          && !target.refusedReason
          && !/xueer|electron/i.test(target.appKey)
          && !/^(program manager|运行)$/i.test(target.title.trim()),
      );
      if (found) return found.targetId;
    } catch {
      // Keep polling until the deadline; the grant create below reports the
      // real host refusal if the desktop is unavailable.
    }
  }
  return undefined;
}

export function createComputerUseTool(options: {
  getHost: () => Pick<HostProcess, "call"> | null;
  /** Builds a provider config for the user's computer-use binding. */
  resolveProvider: ComputerUseLaunchResolver;
  overlay: Pick<ComputerCursorOverlay, "apply">;
  onStep?: (step: ComputerStepRecord & { sessionId: string }) => void;
  onGrant?: (grant: ComputerGrantView | null) => void;
  /** Injected in tests so the loop runs without a provider. */
  complete?: typeof completeOneShot;
  capture?: typeof captureGrantedWindow;
  requestApproval?: (request: ComputerApprovalPrompt, signal: AbortSignal) => Promise<boolean>;
  launch?: (target: string) => Promise<void>;
  log?: (message: string, data?: Record<string, unknown>) => void;
  /** Where direct-drive screenshots are saved for the conversation model to Read. */
  dataDir?: string;
}): LocalToolHandler {
  const direct = createDirectComputer({
    capture: options.capture ?? captureGrantedWindow,
    ...(options.launch ? { launch: options.launch } : {}),
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
    overlay: options.overlay,
    ...(options.onGrant ? { onGrant: options.onGrant } : {}),
    ...(options.requestApproval ? { requestApproval: options.requestApproval } : {}),
    ...(options.log ? { log: options.log } : {}),
  });
  return async ({ sessionId, args, signal }) => {
    let input: ReturnType<typeof validateComputerToolArgs>;
    try {
      input = validateComputerToolArgs(args);
    } catch (error) {
      return failure("INVALID_ARGUMENT", error instanceof Error ? error.message : "Invalid arguments.");
    }

    const host = options.getHost();
    if (!host) return failure("HOST_UNAVAILABLE", "Host unavailable.");

    const settings = await host.call<AppSettings>("settings.get");
    const computerUse = settings.computerUse;
    if (computerUse?.enabled !== true) {
      return failure(
        "COMPUTER_DISABLED",
        "Computer use is off. The user enables it in Settings > Computer use; it cannot be enabled from here.",
      );
    }
    // No helper model selected: the conversation's main model drives directly.
    // Each call performs exactly one observe/action; no second model exists.
    if (!computerUse.model?.providerId || !computerUse.model?.modelId) {
      return direct({ host, sessionId, args: input, signal, computerUse });
    }
    const instruction = input.instruction;
    if (!instruction) {
      return failure("INVALID_ARGUMENT", "Computer instruction is required when a helper model is configured.");
    }
    const binding = computerUse.model;
    if (!binding?.providerId || !binding?.modelId) {
      return failure(
        "COMPUTER_NOT_CONFIGURED",
        "No model is available for computer use: the session has no model bound and Settings > Computer use has no helper model.",
      );
    }

    const described = await host.call<{ grant: ComputerGrantView | null }>("computer.grantDescribe", {});
    const existing =
      described.grant && described.grant.state === "active" ? described.grant : null;
    if (existing && existing.sessionId !== sessionId) {
      return failure(
        "COMPUTER_GRANT_IN_USE",
        "Another session holds the active computer-use grant.",
      );
    }
    let grant = existing;
    const confirmEachTask = computerUse.permissionMode === "confirm";
    if (grant && confirmEachTask && !input.observeOnly) {
      // A leftover grant must not bypass this task's approval.
      await endConfirmTaskGrant(host, grant.grantId, options);
      grant = null;
    }
    if (!grant && confirmEachTask && !input.observeOnly) {
      const approved = options.requestApproval
        ? await options.requestApproval(
            {
              sessionId,
              instruction,
              targetLabel: existing?.targetLabel ?? "the foreground window",
              actions: [
                ...(input.launch ? ["launch"] : []),
                "click",
                "double_click",
                "right_click",
                "drag",
                "scroll",
                "type_text",
                "press_keys",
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
    if (input.launch) {
      // A new task that opens something must not stay bound to the window of
      // the previous task. Release the old task grant first, then launch and
      // bind to the window the launch created.
      if (grant) {
        await endConfirmTaskGrant(host, grant.grantId, options);
        grant = null;
      }
      const before = await host
        .call<{ targets: ComputerTarget[] }>("computer.listTargets", {})
        .then((result) => new Set(result.targets.map((target) => target.targetId)))
        .catch(() => new Set<string>());
      try {
        await (options.launch ?? launchComputerTarget)(input.launch);
      } catch (error) {
        return failure(
          "COMPUTER_LAUNCH_FAILED",
          `Could not open "${input.launch}": ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      launchedTargetId = await waitForNewTarget(host, before, signal);
    }
    if (!grant) {
      // The host decides what this covers and which windows it refuses; the
      // only things carried from here are the user's own settings.
      try {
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
      } catch (error) {
        const refusal = coded(error);
        return failure(
          refusal.code,
          refusal.code === "COMPUTER_STOPPED_BY_USER"
            ? "The user stopped computer use. Do not retry; tell them what you were about to do and let them decide."
            : `Computer use could not start: ${refusal.message}`,
        );
      }
    }

    let provider = await options.resolveProvider(
      { providerId: binding.providerId, modelId: binding.modelId },
      sessionId,
    );
    if (!provider && computerUse.model) {
      // Helper slot failed to resolve: fall back to the session's main model
      // instead of making the feature unusable because of an optional slot.
      try {
        const sessionResult = await host.call<{
          session?: { providerId?: string; modelId?: string };
        }>("session.get", { id: sessionId, messageLimit: 1 });
        const sessionModel = sessionResult.session;
        if (sessionModel?.providerId && sessionModel?.modelId) {
          provider = await options.resolveProvider(
            { providerId: sessionModel.providerId, modelId: sessionModel.modelId },
            sessionId,
          );
        }
      } catch {
        provider = null;
      }
    }
    if (!provider) {
      return failure(
        "COMPUTER_NOT_CONFIGURED",
        "The computer-use model could not be resolved: neither the helper model nor the session model is reachable. Check Settings > Computer use or the model connection.",
      );
    }

    const complete = options.complete ?? completeOneShot;
    const capture = options.capture ?? captureGrantedWindow;

    const active = grant;
    let observedGrant = active;
    const observe = async (targetId?: string): Promise<Observation> => {
      signal.throwIfAborted();
      try {
        // `inspect` is what binds a window, so it runs first and the grant is
        // read back afterwards: the view must describe the window whose
        // elements this observation carries, not the one before the switch.
        const inspection = await host.call<ComputerInspection>("computer.inspect", {
          grantId: active.grantId,
          sessionId,
          ...(targetId ? { targetId } : {}),
        });
        const current = await host.call<{ grant: ComputerGrantView | null }>(
          "computer.grantDescribe",
          {},
        );
        const live = current.grant;
        if (!live || live.state !== "active" || live.grantId !== active.grantId) {
          throw Object.assign(new Error("the grant is no longer active"), {
            code: "COMPUTER_GRANT_EXPIRED",
          });
        }
        signal.throwIfAborted();
        observedGrant = live;
        options.onGrant?.(live);
        // A window grant sees only itself; a desktop grant is shown the rest of
        // the screen, refusals included, so a switch is an informed choice.
        const windows =
          live.scope === "window"
            ? undefined
            : await host
                .call<{ targets: ComputerTarget[] }>("computer.listTargets", {})
                .then((result) => result.targets)
                // A window list that cannot be read is a smaller observation,
                // never a failed step: the current window is still inspectable.
                .catch(() => undefined);
        const pixels =
          live.capture === "a11y-and-pixels"
            ? await capture({ targetId: live.targetId, bounds: live.bounds, log: options.log })
            : undefined;
        return {
          grant: live,
          inspection,
          ...(windows ? { windows } : {}),
          ...(pixels ? { capture: pixels } : {}),
        };
      } catch (error) {
        throw coded(error);
      }
    };

    const act = async (action: Parameters<typeof host.call>[1], expectedRevision: number) => {
      signal.throwIfAborted();
      try {
        const result = await host.call<ComputerActResult>("computer.act", {
          grantId: active.grantId,
          sessionId,
          expectedRevision,
          action,
        });
        if (!signal.aborted && result.grantId === observedGrant.grantId && result.remainingBudget > 0) {
          options.onGrant?.({ ...observedGrant, remainingBudget: result.remainingBudget });
        }
        return result;
      } catch (error) {
        throw coded(error);
      }
    };

    const decide = async (request: DecisionRequest): Promise<string> => {
      let lastError: unknown;
      // A reasoning model can occasionally spend its whole output budget
      // before emitting the JSON answer. One retry turns a zero-action wasted
      // call into a normal step; real provider failures still surface at once.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        signal.throwIfAborted();
        try {
          const result = await complete(provider, decisionContext(request), "off", {
            sessionId,
            signal,
            maxOutputTokens: 4_096,
          });
          const text = (result.text ?? "").trim();
          if (text) return text;
          lastError = Object.assign(new Error("The model returned no text."), {
            errorCode: "EMPTY_COMPLETION",
          });
        } catch (error) {
          const code =
            (error as { errorCode?: string; code?: string } | null)?.errorCode ??
            (error as { code?: string } | null)?.code;
          const message = error instanceof Error ? error.message : String(error);
          const empty = code === "EMPTY_COMPLETION" || /no text|empty/i.test(message);
          if (signal.aborted || !empty) throw error;
          lastError = error;
        }
      }
      throw lastError ?? Object.assign(new Error("The model returned no text."), {
        errorCode: "EMPTY_COMPLETION",
      });
    };

    const aborted = () => signal.aborted;
    let result: ComputerRunResult;
    try {
      result = await runComputerLoop(
        {
          instruction,
          ...(input.maxSteps === undefined ? {} : { maxSteps: input.maxSteps }),
          ...(input.observeOnly === undefined ? {} : { observeOnly: input.observeOnly }),
        },
        {
          observe,
          act: (action, expectedRevision) =>
            act(action as Parameters<typeof host.call>[1], expectedRevision),
          decide,
          onStep: (step) => options.onStep?.({ ...step, sessionId }),
          onCursor: (event: ComputerCursorEvent) => options.overlay.apply(event),
        },
      );
    } catch (error) {
      // The loop reports its own refusals; reaching here means the provider or
      // an abort failed, which must not look like a completed task.
      const stopped = aborted();
      options.overlay.apply({ kind: "hide", grantId: active.grantId });
      await endConfirmTaskGrant(host, active.grantId, options);
      const failureCode = stopped ? "TURN_ABORTED" : "COMPUTER_MODEL_ERROR";
      return failure(
        failureCode,
        stopped
          ? "The computer-use run was stopped."
          : `The computer-use model failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
      );
    }

    // One Computer call = one task grant. Releasing it here keeps the next
    // task from staying pinned to the previous window (and in `confirm` mode
    // also makes the next call ask the user again).
    await endConfirmTaskGrant(host, active.grantId, options);

    const lines = [
      result.summary,
      result.question ? `Question for the user: ${result.question}` : undefined,
      result.outcome === "needs-user"
        ? "Relay this question to the user; do not answer it on their behalf."
        : undefined,
      result.outcome === "step-limit"
        ? "Call Computer again only if the user still wants the task finished."
        : undefined,
      result.outcome === "budget-exhausted"
        ? "Do not retry automatically. Tell the user what was completed and wait for their instruction."
        : undefined,
    ].filter((line): line is string => Boolean(line));

    if (result.outcome === "failed" || result.outcome === "revoked" || result.outcome === "expired") {
      return failure(result.errorCode ?? "COMPUTER_ACTION_REJECTED", lines.join(" "));
    }
    return {
      ok: true,
      content: {
        kind: "computer-use-result",
        outcome: result.outcome,
        summary: lines.join(" "),
        steps: result.steps,
        ...(result.question ? { question: result.question } : {}),
      },
    };
  };
}
