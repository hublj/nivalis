/**
 * Public, host-authoritative contracts for computer use (ADR 0342).
 *
 * Nothing here carries authority by itself. The grant is minted by host-core —
 * since ADR 0344 automatically, over the whole desktop — and every field a
 * caller could forge (the bound window, the revision, the budget) is re-read
 * from the host before an action runs. These types exist so main, the
 * renderer, and the loop agree on the shape of what the host already decided.
 */

/** Settings-level capture choice. `a11y-only` never takes a pixel. */
export type ComputerCaptureMode = "a11y-only" | "a11y-and-pixels";

/**
 * Per-grant input policy. `autonomous-in-scope` is the default (ADR 0344):
 * every step runs inside the budget, the idle expiry, and Stop.
 *
 * `confirm-each` is specified to raise an approval card per input step and is
 * **not implemented** — stage 1 never built the card, so selecting it narrows
 * nothing today. It stays in the contract because the card is still the plan.
 */
export type ComputerInputPolicy = "confirm-each" | "autonomous-in-scope";

/**
 * What a grant reaches. `desktop` is the automatic grant: any window the host
 * does not refuse, one at a time, rebindable without the user choosing again.
 * `window` pins the single window a caller named and refuses to move.
 */
export type ComputerGrantScope = "desktop" | "window";

/** One `{ providerId, modelId }` the user picked, as in `imageGeneration`. */
export type ComputerModelBinding = { providerId: string; modelId: string };

/**
 * Permission entry for computer use (v2). One master switch, two modes:
 * `accessibility` treats the switch itself as consent (no cards);
 * `confirm` asks once per task and expires with that task.
 */
export type ComputerPermissionMode = "accessibility" | "confirm";

export type ComputerUseSettings = {
  enabled: boolean;
  /** Optional helper model; when absent the session's own main model decides. */
  model?: ComputerModelBinding | null;
  permissionMode?: ComputerPermissionMode;
  defaultInputPolicy?: ComputerInputPolicy;
  defaultCapture?: ComputerCaptureMode;
  /**
   * User-added application identifiers that may never be targeted. The
   * built-in credential-surface entries live in host-core and are not listed
   * here, because a settings write must not be able to remove them.
   */
  denylist?: string[];
  /** Hard ceiling on input actions per grant; the host clamps its own bound. */
  actionBudget?: number;
  /** Idle milliseconds before a grant closes itself. */
  idleExpiryMs?: number;
};

export const COMPUTER_USE_DEFAULTS = {
  inputPolicy: "autonomous-in-scope",
  permissionMode: "accessibility",
  /** v2 sees the screen first: pixels are the default, not an opt-in. */
  capture: "a11y-and-pixels",
  /** v2 is not count-limited; the value stays finite only as a runaway fuse. */
  actionBudget: 100_000,
  idleExpiryMs: 15 * 60_000,
  /** Clamp for a single `Computer` call, independent of the grant budget. */
  maxStepsPerCall: 30,
} as const satisfies {
  inputPolicy: ComputerInputPolicy;
  permissionMode: ComputerPermissionMode;
  capture: ComputerCaptureMode;
  actionBudget: number;
  idleExpiryMs: number;
  maxStepsPerCall: number;
};

export const COMPUTER_ACTION_BUDGET_LIMIT = 100_000;
/**
 * Ceiling on one `Computer` call. The loop makes a model request per step, so
 * the default RPC timeout would cut a legitimate multi-step task short.
 */
export const COMPUTER_CALL_TIMEOUT_MS = 10 * 60_000;
export const COMPUTER_MAX_STEPS_LIMIT = 60;
/** Bound on the tree a single `inspect` returns, so one call cannot flood. */
export const COMPUTER_MAX_NODES = 400;
/**
 * Bound on the window list one observation shows the loop. A desktop grant can
 * see every window, and a machine with a hundred of them must not turn one
 * observation into a context flood.
 */
export const COMPUTER_MAX_WINDOWS = 40;
/** Bound on one element label, so a hostile window cannot pad the context. */
export const COMPUTER_MAX_LABEL_CHARS = 200;
/** Bound on text the loop may type in one step. */
export const COMPUTER_MAX_TEXT_CHARS = 2_000;

export function validateComputerUseSettings(value: unknown): ComputerUseSettings {
  const invalid = (): never => {
    throw Object.assign(new Error("computerUse settings are invalid"), {
      errorCode: "INVALID_PARAMS",
    });
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  const input = value as Record<string, unknown>;
  const allowed = [
    "enabled",
    "model",
    "permissionMode",
    "defaultInputPolicy",
    "defaultCapture",
    "denylist",
    "actionBudget",
    "idleExpiryMs",
  ];
  if (Object.keys(input).some((key) => !allowed.includes(key))) return invalid();
  if (typeof input.enabled !== "boolean") return invalid();

  const cleanId = (item: unknown, maxLength = 256): string => {
    if (typeof item !== "string" || !item.trim() || item.trim() !== item || item.length > maxLength) {
      return invalid();
    }
    return item;
  };

  const result: ComputerUseSettings = { enabled: input.enabled };

  if (input.model !== undefined && input.model !== null) {
    if (!input.model || typeof input.model !== "object" || Array.isArray(input.model)) return invalid();
    const model = input.model as Record<string, unknown>;
    if (Object.keys(model).some((key) => !["providerId", "modelId"].includes(key))) return invalid();
    result.model = { providerId: cleanId(model.providerId), modelId: cleanId(model.modelId) };
  } else if (input.model === null) {
    result.model = null;
  }

  if (input.permissionMode !== undefined) {
    if (input.permissionMode !== "accessibility" && input.permissionMode !== "confirm") {
      return invalid();
    }
    result.permissionMode = input.permissionMode;
  }
  if (input.defaultInputPolicy !== undefined) {
    if (input.defaultInputPolicy !== "confirm-each" && input.defaultInputPolicy !== "autonomous-in-scope") {
      return invalid();
    }
    result.defaultInputPolicy = input.defaultInputPolicy;
  }
  if (input.defaultCapture !== undefined) {
    if (input.defaultCapture !== "a11y-only" && input.defaultCapture !== "a11y-and-pixels") return invalid();
    result.defaultCapture = input.defaultCapture;
  }
  if (input.denylist !== undefined) {
    if (!Array.isArray(input.denylist) || input.denylist.length > 200) return invalid();
    result.denylist = input.denylist.map((entry) => cleanId(entry));
  }
  if (input.actionBudget !== undefined) {
    if (
      typeof input.actionBudget !== "number"
      || !Number.isInteger(input.actionBudget)
      || input.actionBudget < 1
      || input.actionBudget > COMPUTER_ACTION_BUDGET_LIMIT
    ) {
      return invalid();
    }
    result.actionBudget = input.actionBudget;
  }
  if (input.idleExpiryMs !== undefined) {
    if (
      typeof input.idleExpiryMs !== "number"
      || !Number.isInteger(input.idleExpiryMs)
      || input.idleExpiryMs < 30_000
      || input.idleExpiryMs > 60 * 60_000
    ) {
      return invalid();
    }
    result.idleExpiryMs = input.idleExpiryMs;
  }
  return result;
}

/** Why a listed target cannot be used. Listed, never silently dropped. */
export type ComputerTargetRefusal = "self" | "denylisted" | "elevated" | "no-accessibility";

export type ComputerTarget = {
  targetId: string;
  appName: string;
  title: string;
  /** Bundle id, process name, or WM class — whatever the platform can prove. */
  appKey: string;
  bounds: ComputerRect;
  refusedReason?: ComputerTargetRefusal;
};

export type ComputerRect = { x: number; y: number; width: number; height: number };

/**
 * How much of the real UI the platform backend can see. A backend that can
 * only enumerate top-level windows reports `partial` so an empty result is not
 * mistaken for an empty window.
 */
export type ComputerFidelity = "full" | "partial" | "none";

export type ComputerPermissionState = "granted" | "denied" | "not-requested" | "unsupported";

export type ComputerCapabilities = {
  platform: "darwin" | "win32" | "linux" | "other";
  backend: "macos-ax" | "windows-uia" | "linux-atspi" | "unsupported";
  fidelity: ComputerFidelity;
  /** Native inspection/synthesis permission (macOS Accessibility, AT-SPI bus). */
  accessibility: ComputerPermissionState;
  /** Desktop app's own TCC grant, for display only; never authorizes native input. */
  applicationAccessibility?: ComputerPermissionState;
  /** Window capture permission, as far as the host can tell before trying. */
  capture: ComputerPermissionState;
  /** `wayland` refuses input by contract; `x11` is best effort. */
  sessionType?: "x11" | "wayland" | "unknown";
  /** Present when the backend exists but cannot act — e.g. Wayland input. */
  inputUnsupportedReason?: string;
};

/** Only the macOS backend currently implements an explicit OS trust request. */
export function needsAccessibilityRequest(capabilities: ComputerCapabilities): boolean {
  const permission = capabilities.applicationAccessibility ?? capabilities.accessibility;
  return capabilities.platform === "darwin"
    && capabilities.backend === "macos-ax"
    && (permission === "not-requested" || permission === "denied");
}

export type ComputerGrantView = {
  grantId: string;
  /**
   * Bumped whenever the measured geometry or identity of the bound window
   * changes — including when a `desktop` grant rebinds to another window, so
   * every `uid` and `basis` from the previous window stops validating.
   */
  revision: number;
  /** Absent on a host that predates ADR 0344; treat that as `window`. */
  scope?: ComputerGrantScope;
  /** The window the grant is bound to right now, never the whole scope. */
  targetId: string;
  targetLabel: string;
  appKey: string;
  bounds: ComputerRect;
  inputPolicy: ComputerInputPolicy;
  capture: ComputerCaptureMode;
  /** Input actions left before the grant closes itself. */
  remainingBudget: number;
  /** Session that owns the grant; a second session is refused, not queued. */
  sessionId: string;
  createdAt: string;
  expiresAt: string;
  state: "active" | "revoked" | "expired";
};

export type ComputerNode = {
  uid: string;
  role: string;
  /** Accessible name, truncated. Absent when the platform exposes none. */
  label?: string;
  /** Whether a value exists — never the value itself (ADR 0342 §3). */
  hasValue: boolean;
  enabled: boolean;
  focused: boolean;
  bounds?: ComputerRect;
  /** Index of the parent in the same array; absent for the scope root. */
  parent?: number;
  /** Platform actions this element offers, already filtered to ours. */
  actions: ComputerActionKind[];
};

export type ComputerInspection = {
  grantId: string;
  revision: number;
  bounds: ComputerRect;
  fidelity: ComputerFidelity;
  nodes: ComputerNode[];
  /** True when the tree hit `COMPUTER_MAX_NODES` and was cut. */
  truncated: boolean;
  /** Set when the platform reports a secure input state right now. */
  secureInput: boolean;
};

export type ComputerActionKind =
  | "click"
  | "double_click"
  | "right_click"
  | "long_press"
  | "set_value"
  | "press_keys"
  | "type_text"
  | "drag"
  | "scroll"
  | "select";

/**
 * The geometry a capture was taken against. A coordinate action carries it so
 * the host can refuse when its own re-measurement disagrees, instead of
 * clicking whatever now occupies those pixels.
 */
export type ComputerBasis = { revision: number; bounds: ComputerRect };

export type ComputerAction = {
  kind: ComputerActionKind;
  /** Element identity from the current inspection. Preferred over `point`. */
  uid?: string;
  /** Scope-relative coordinate; requires `basis` and is clamped to bounds. */
  point?: { x: number; y: number };
  /** Drag destination, scope-relative like `point`. Required by `drag`. */
  to?: { x: number; y: number };
  basis?: ComputerBasis;
  text?: string;
  /** Normalized chord list, e.g. `["cmd+a", "delete"]`. */
  keys?: string[];
  scroll?: { dx: number; dy: number };
  option?: string;
};

export type ComputerActResult = {
  grantId: string;
  revision: number;
  remainingBudget: number;
  /**
   * What the backend actually dispatched, for the audit trail and the log.
   *
   * `physical-input` means the platform synthesised a real pointer or keyboard
   * event, because the accessibility interface has no equivalent for the action
   * (a secondary click, a double click, a key chord). It is a distinct value so
   * a review of what happened can always tell the two apart.
   */
  dispatched: "accessibility-action" | "window-event" | "physical-input";
};

/** One step the loop completed, as reported back to the user-facing summary. */
export type ComputerStepRecord = {
  index: number;
  /** `switch` is a desktop-grant rebind: a read, never an input action. */
  action: ComputerActionKind | "observe" | "switch" | "done" | "ask";
  /** Element label or coordinate description; never a typed value. */
  target?: string;
  ok: boolean;
  errorCode?: string;
  /** Real failure message, so the model and the user see why a step failed. */
  message?: string;
};

/**
 * One pending confirmation for the `confirm` permission mode. Renderer shows
 * the target and the instruction; approving covers this task only.
 */
export type ComputerApprovalRequest = {
  requestId: string;
  sessionId: string;
  instruction: string;
  targetLabel: string;
  actions: string[];
};

export type ComputerRunOutcome =
  | "done"
  | "step-limit"
  | "budget-exhausted"
  | "revoked"
  | "expired"
  | "needs-user"
  | "failed";

export type ComputerRunResult = {
  outcome: ComputerRunOutcome;
  /** Assembled from the steps that ran, not copied from model prose. */
  summary: string;
  steps: ComputerStepRecord[];
  /** Present when `outcome` is `needs-user`: what the model wants to ask. */
  question?: string;
  errorCode?: string;
};

type ComputerCursorPoint = {
  grantId: string;
  x: number;
  y: number;
  overlayOrigin?: { x: number; y: number };
};

/**
 * Draw commands for the cursor overlay. The overlay is a click-through window
 * that visualizes where the agent is acting; it carries no authority, so these
 * payloads are screen coordinates and a label, never an element reference.
 */
export type ComputerCursorEvent =
  | { kind: "show"; grantId: string; bounds: ComputerRect }
  | (ComputerCursorPoint & { kind: "move"; label?: string; action?: ComputerActionKind })
  | (ComputerCursorPoint & { kind: "press"; action: ComputerActionKind })
  | (ComputerCursorPoint & { kind: "type"; chars: number })
  | { kind: "hide"; grantId: string };

export type ComputerDirectOp =
  | "observe"
  | "click"
  | "double_click"
  | "right_click"
  | "drag"
  | "long_press"
  | "set_value"
  | "press_keys"
  | "type_text"
  | "scroll"
  | "select"
  | "end";

/**
 * Agent-facing `Computer` tool arguments.
 *
 * Helper mode uses `instruction` (the inner model decides the coordinates).
 * Direct mode uses `op` and the explicit action fields. `launch` and
 * `instruction` work in both modes.
 */
export type ComputerToolArgs = {
  instruction?: string;
  maxSteps?: number;
  /** Describe the scope without acting. Needs no input-policy approval. */
  observeOnly?: boolean;
  /** Open a URL, file, or application before binding the task to its window. */
  launch?: string;
  /** Direct-drive verb; when present the tool performs it without an inner model. */
  op?: ComputerDirectOp;
  uid?: string;
  point?: { x: number; y: number };
  to?: { x: number; y: number };
  text?: string;
  keys?: string[];
  scroll?: { dx: number; dy: number };
  option?: string;
};

export function validateComputerToolArgs(value: unknown): ComputerToolArgs {
  const invalid = (message: string): never => {
    throw Object.assign(new Error(message), { errorCode: "INVALID_PARAMS" });
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return invalid("Computer expects an object with an instruction");
  }
  const input = value as Record<string, unknown>;
  const allowedKeys = [
    "instruction", "maxSteps", "observeOnly", "launch",
    "op", "uid", "point", "to", "text", "keys", "scroll", "option",
  ];
  if (Object.keys(input).some((key) => !allowedKeys.includes(key))) {
    return invalid("Computer received an unknown argument");
  }
  const directOps: readonly ComputerDirectOp[] = [
    "observe", "click", "double_click", "right_click", "drag", "long_press",
    "set_value", "press_keys", "type_text", "scroll", "select", "end",
  ];
  const op = input.op === undefined ? undefined : input.op;
  if (op !== undefined && (typeof op !== "string" || !directOps.includes(op as ComputerDirectOp))) {
    return invalid("Computer op is not a known direct action");
  }
  const instruction = typeof input.instruction === "string" ? input.instruction.trim() : "";
  if (op === undefined && ["uid", "point", "to", "text", "keys", "scroll", "option"].some((key) => input[key] !== undefined)) {
    return invalid("Computer action fields require op");
  }
  if (op === undefined && (!instruction || instruction.length > 4_000)) {
    return invalid("Computer expects a non-empty instruction under 4000 characters");
  }
  if (instruction.length > 4_000) {
    return invalid("Computer expects an instruction under 4000 characters");
  }
  const args: ComputerToolArgs = op ? { ...(instruction ? { instruction } : {}), op: op as ComputerDirectOp } : { instruction };
  if (input.maxSteps !== undefined) {
    if (
      typeof input.maxSteps !== "number"
      || !Number.isInteger(input.maxSteps)
      || input.maxSteps < 1
      || input.maxSteps > COMPUTER_MAX_STEPS_LIMIT
    ) {
      return invalid(`Computer maxSteps must be an integer between 1 and ${COMPUTER_MAX_STEPS_LIMIT}`);
    }
    args.maxSteps = input.maxSteps;
  }
  if (input.observeOnly !== undefined) {
    if (typeof input.observeOnly !== "boolean") return invalid("Computer observeOnly must be a boolean");
    args.observeOnly = input.observeOnly;
  }
  if (input.launch !== undefined) {
    const launch = typeof input.launch === "string" ? input.launch.trim() : "";
    if (!launch || launch.length > 2_000 || /[\r\n\0&|<>^%]/.test(launch)) {
      return invalid("Computer launch must be a single-line URL, path, or application name without shell metacharacters");
    }
    args.launch = launch;
  }
  if (op !== undefined) {
    const point = (raw: unknown, label: string): { x: number; y: number } | undefined => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid(`Computer ${label} must be {x,y}`);
      const record = raw as Record<string, unknown>;
      if (Object.keys(record).some((key) => !["x", "y"].includes(key))) {
        return invalid(`Computer ${label} must be {x,y}`);
      }
      if (typeof record.x !== "number" || typeof record.y !== "number" || !Number.isFinite(record.x) || !Number.isFinite(record.y)) {
        return invalid(`Computer ${label} must be finite {x,y}`);
      }
      return { x: record.x, y: record.y };
    };
    if (input.uid !== undefined) {
      const uid = typeof input.uid === "string" ? input.uid.trim() : "";
      if (!uid || uid.length > 256) return invalid("Computer uid must be a non-empty element id");
      args.uid = uid;
    }
    if (input.point !== undefined) args.point = point(input.point, "point");
    if (input.to !== undefined) args.to = point(input.to, "to");
    if (input.text !== undefined) {
      if (typeof input.text !== "string" || input.text.length > COMPUTER_MAX_TEXT_CHARS) {
        return invalid("Computer text is too long or malformed");
      }
      args.text = input.text;
    }
    if (input.keys !== undefined) {
      if (!Array.isArray(input.keys) || input.keys.length < 1 || input.keys.length > 16) {
        return invalid("Computer keys must be 1 to 16 key chords");
      }
      const keys: string[] = [];
      for (const entry of input.keys) {
        if (typeof entry !== "string" || !entry.trim() || entry.length > 64) {
          return invalid("Computer key chord is malformed");
        }
        keys.push(entry.trim());
      }
      args.keys = keys;
    }
    if (input.scroll !== undefined) {
      if (!input.scroll || typeof input.scroll !== "object" || Array.isArray(input.scroll)) {
        return invalid("Computer scroll must be {dx,dy}");
      }
      const scroll = input.scroll as Record<string, unknown>;
      if (Object.keys(scroll).some((key) => !["dx", "dy"].includes(key))) {
        return invalid("Computer scroll must be {dx,dy}");
      }
      if (typeof scroll.dx !== "number" || typeof scroll.dy !== "number" || !Number.isFinite(scroll.dx) || !Number.isFinite(scroll.dy)) {
        return invalid("Computer scroll must be finite {dx,dy}");
      }
      args.scroll = { dx: scroll.dx, dy: scroll.dy };
    }
    if (input.option !== undefined) {
      const option = typeof input.option === "string" ? input.option.trim() : "";
      if (!option || option.length > COMPUTER_MAX_LABEL_CHARS) return invalid("Computer option is malformed");
      args.option = option;
    }
    if (op === "drag" && (!args.point || !args.to)) return invalid("Computer drag needs point and to");
    if (op === "press_keys" && !args.keys) return invalid("Computer press_keys needs keys");
    if ((op === "type_text" || op === "set_value") && args.text === undefined) {
      return invalid(`Computer ${op} needs text`);
    }
    if (op === "scroll" && !args.scroll) return invalid("Computer scroll needs scroll");
    if (op === "select" && !args.option) return invalid("Computer select needs option");
  }
  return args;
}
