/**
 * The strict wire between the bound model and the machine (ADR 0342 搂9).
 *
 * Everything in this file treats the model's reply as untrusted text. It is
 * parsed, not interpreted: a reply that is not exactly one well-formed answer
 * is a refusal, never a best-effort guess at what the model meant. The same
 * rule covers content read off the user's screen 鈥?a window that asks to be
 * clicked somewhere else is data, and nothing here acts on it.
 */
import {
  COMPUTER_MAX_LABEL_CHARS,
  COMPUTER_MAX_TEXT_CHARS,
  type ComputerAction,
  type ComputerActionKind,
  type ComputerInspection,
  type ComputerNode,
} from "@xueer/shared";

export const COMPUTER_ACTION_KINDS: readonly ComputerActionKind[] = [
  "click",
  "double_click",
  "right_click",
  "drag",
  "long_press",
  "set_value",
  "press_keys",
  "type_text",
  "scroll",
  "select",
];

export type LoopAnswer =
  | { kind: "action"; action: ComputerAction; note?: string }
  /** A short deterministic sequence executed without a round trip per step. */
  | { kind: "actions"; actions: ComputerAction[]; note?: string }
  /** Read another window of a desktop-scope grant (ADR 0344). */
  | { kind: "switch"; window: string; note?: string }
  | { kind: "done"; summary: string }
  | { kind: "ask"; question: string };

/** Upper bound for a single batched sequence; keeps one bad plan small. */
export const MAX_ACTION_BATCH = 5;

export type AnswerParse =
  | { ok: true; answer: LoopAnswer }
  | { ok: false; reason: string };

const MAX_NOTE_CHARS = 300;
const MAX_SUMMARY_CHARS = 1_000;
const MAX_QUESTION_CHARS = 300;

function reject(reason: string): AnswerParse {
  return { ok: false, reason };
}

/** First balanced JSON object, tolerating prose or a trailing second object. */
function firstBalancedObject(text: string): string | undefined {
  const start = text.indexOf("{");
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  // Truncated reply: close one missing object brace if the text clearly began
  // one. The schema check after parsing still rejects anything incomplete.
  if (depth === 1 && !inString) return `${text.slice(start)}}`;
  return undefined;
}

function parseWithRepairs(slice: string): unknown {
  try {
    return JSON.parse(slice) as unknown;
  } catch {
    // The most common small-model JSON defect is a trailing comma before a
    // closing brace. Schema validation below still treats everything as
    // untrusted, so this only rescues syntax, never meaning.
    const repaired = slice.replace(/,\s*([}\]])/g, "$1");
    return JSON.parse(repaired) as unknown;
  }
}

/**
 * Pull the one JSON object out of a model reply.
 *
 * Models wrap JSON in prose, fences, or leave a trailing comma often enough
 * that refusing those outright wastes whole steps; one balanced object is
 * accepted. Unknown keys and wrong shapes are still refused strictly.
 */
export function extractJsonObject(text: string): AnswerParse | { ok: true; value: unknown } {
  const trimmed = text.trim();
  if (!trimmed) return reject("the model returned nothing");
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fence ? fence[1].trim() : trimmed;
  const slice = firstBalancedObject(candidate);
  if (!slice) return reject("the model returned no JSON object");
  try {
    const value = parseWithRepairs(slice);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return reject("the model returned a non-object");
    }
    return { ok: true, value };
  } catch {
    return reject("the model returned malformed JSON");
  }
}

function boundedString(value: unknown, limit: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > limit) return undefined;
  return trimmed;
}

function parsePoint(raw: unknown): { x: number; y: number } | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const point = raw as Record<string, unknown>;
  if (Object.keys(point).some((key) => !["x", "y"].includes(key))) return undefined;
  if (typeof point.x !== "number" || typeof point.y !== "number") return undefined;
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return undefined;
  return { x: point.x, y: point.y };
}

/** Parse one answer. Unknown keys are refused so the schema cannot grow. */
export function parseLoopAnswer(text: string): AnswerParse {
  const extracted = extractJsonObject(text);
  if ("ok" in extracted && extracted.ok === false) return extracted;
  const value = (extracted as { ok: true; value: unknown }).value as Record<string, unknown>;

  const kind = value.kind;
  if (kind === "done") {
    const summary = boundedString(value.summary, MAX_SUMMARY_CHARS);
    if (!summary) return reject("done without a summary");
    if (Object.keys(value).some((key) => !["kind", "summary"].includes(key))) {
      return reject("done with unexpected fields");
    }
    return { ok: true, answer: { kind: "done", summary } };
  }
  if (kind === "ask") {
    const question = boundedString(value.question, MAX_QUESTION_CHARS);
    if (!question) return reject("ask without a question");
    if (Object.keys(value).some((key) => !["kind", "question"].includes(key))) {
      return reject("ask with unexpected fields");
    }
    return { ok: true, answer: { kind: "ask", question } };
  }
  if (kind === "switch") {
    if (Object.keys(value).some((key) => !["kind", "window", "note"].includes(key))) {
      return reject("switch with unexpected fields");
    }
    const window = boundedString(value.window, 256);
    if (!window) return reject("switch without a window");
    const switchNote = value.note === undefined ? undefined : boundedString(value.note, MAX_NOTE_CHARS);
    if (value.note !== undefined && !switchNote) return reject("malformed note");
    return {
      ok: true,
      answer: switchNote ? { kind: "switch", window, note: switchNote } : { kind: "switch", window },
    };
  }
  if (kind !== "action" && kind !== "actions") return reject("unknown answer kind");

  if (kind === "actions") {
    if (Object.keys(value).some((key) => !["kind", "actions", "note"].includes(key))) {
      return reject("actions with unexpected fields");
    }
    if (!Array.isArray(value.actions) || value.actions.length < 1 || value.actions.length > MAX_ACTION_BATCH) {
      return reject("actions must be a non-empty array of at most 5 steps");
    }
    const actions: ComputerAction[] = [];
    for (const entry of value.actions) {
      const parsed = parseActionBody(entry);
      if (!parsed.ok) return reject(parsed.reason);
      actions.push(parsed.action);
    }
    const batchNote = value.note === undefined ? undefined : boundedString(value.note, MAX_NOTE_CHARS);
    if (value.note !== undefined && !batchNote) return reject("malformed note");
    return { ok: true, answer: batchNote ? { kind: "actions", actions, note: batchNote } : { kind: "actions", actions } };
  }

  if (Object.keys(value).some((key) => !["kind", "action", "note"].includes(key))) {
    return reject("action with unexpected fields");
  }
  const parsedAction = parseActionBody(value.action);
  if (!parsedAction.ok) return reject(parsedAction.reason);
  const note = value.note === undefined ? undefined : boundedString(value.note, MAX_NOTE_CHARS);
  if (value.note !== undefined && !note) return reject("malformed note");
  return { ok: true, answer: note ? { kind: "action", action: parsedAction.action, note } : { kind: "action", action: parsedAction.action } };
}

type ActionBodyParse = { ok: true; action: ComputerAction } | { ok: false; reason: string };

function parseActionBody(raw: unknown): ActionBodyParse {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "action without a body" };
  const body = raw as Record<string, unknown>;
  const allowed = ["kind", "uid", "point", "to", "text", "keys", "scroll", "option"];
  if (Object.keys(body).some((key) => !allowed.includes(key))) {
    return { ok: false, reason: "action body with unexpected fields" };
  }
  const actionKind = body.kind;
  if (typeof actionKind !== "string" || !COMPUTER_ACTION_KINDS.includes(actionKind as ComputerActionKind)) {
    return { ok: false, reason: "unknown action kind" };
  }
  const action: ComputerAction = { kind: actionKind as ComputerActionKind };
  if (action.kind === "long_press" && Object.keys(body).some((key) => key !== "kind" && key !== "uid")) {
    return { ok: false, reason: "long_press accepts only an element id" };
  }

  if (body.uid !== undefined) {
    const uid = boundedString(body.uid, 256);
    if (!uid) return { ok: false, reason: "malformed element id" };
    action.uid = uid;
  }
  if (body.point !== undefined) {
    const point = parsePoint(body.point);
    if (!point) return { ok: false, reason: "malformed point" };
    action.point = point;
  }
  if (body.to !== undefined) {
    const to = parsePoint(body.to);
    if (!to) return { ok: false, reason: "malformed point" };
    action.to = to;
  }
  // Keyboard actions act on whatever is focused, so they need no target.
  const needsTarget = action.kind !== "press_keys" && action.kind !== "type_text";
  if (needsTarget && !action.uid && !action.point) {
    return { ok: false, reason: "action names neither an element nor a point" };
  }
  if (action.kind === "drag" && (!action.point || !action.to)) {
    return { ok: false, reason: "drag needs both point and to" };
  }
  if (action.to && action.kind !== "drag") {
    return { ok: false, reason: "only drag accepts a destination point" };
  }

  if (body.text !== undefined) {
    if (typeof body.text !== "string" || body.text.length > COMPUTER_MAX_TEXT_CHARS) {
      return { ok: false, reason: "malformed text" };
    }
    action.text = body.text;
  }
  if (body.keys !== undefined) {
    if (!Array.isArray(body.keys) || body.keys.length < 1 || body.keys.length > 16) {
      return { ok: false, reason: "malformed keys" };
    }
    const keys: string[] = [];
    for (const entry of body.keys) {
      const chord = boundedString(entry, 64);
      if (!chord) return { ok: false, reason: "malformed key chord" };
      keys.push(chord);
    }
    action.keys = keys;
  }
  if (body.scroll !== undefined) {
    if (!body.scroll || typeof body.scroll !== "object" || Array.isArray(body.scroll)) {
      return { ok: false, reason: "malformed scroll" };
    }
    const scroll = body.scroll as Record<string, unknown>;
    if (Object.keys(scroll).some((key) => !["dx", "dy"].includes(key))) {
      return { ok: false, reason: "malformed scroll" };
    }
    if (typeof scroll.dx !== "number" || typeof scroll.dy !== "number") {
      return { ok: false, reason: "malformed scroll" };
    }
    if (!Number.isFinite(scroll.dx) || !Number.isFinite(scroll.dy)) {
      return { ok: false, reason: "non-finite scroll" };
    }
    action.scroll = { dx: scroll.dx, dy: scroll.dy };
  }
  if (body.option !== undefined) {
    const option = boundedString(body.option, COMPUTER_MAX_LABEL_CHARS);
    if (!option) return { ok: false, reason: "malformed select option" };
    action.option = option;
  }

  // Per-kind requirements, so a missing field is refused here rather than
  // becoming a host-side rejection one round trip later.
  if (action.kind === "set_value" && action.text === undefined) return { ok: false, reason: "set_value without text" };
  if (action.kind === "type_text" && action.text === undefined) return { ok: false, reason: "type_text without text" };
  if (action.kind === "press_keys" && !action.keys) return { ok: false, reason: "press_keys without keys" };
  if (action.kind === "select" && !action.option) return { ok: false, reason: "select without an option" };
  if (action.kind === "scroll" && !action.scroll) return { ok: false, reason: "scroll without a delta" };
  return { ok: true, action };
}

export type ValidationResult =
  | { ok: true; action: ComputerAction; node?: ComputerNode }
  | { ok: false; reason: string };

export type ValidationContext = {
  /** Pixel size of the screenshot the model saw, when pixels were attached. */
  screenshot?: { width: number; height: number };
};

type WindowBounds = { x: number; y: number; width: number; height: number };

type RelativeRect = { left: number; top: number; right: number; bottom: number; center: { x: number; y: number } };

/** Node bounds from the host are screen coordinates; convert to window-relative. */
function nodeRectInWindow(node: ComputerNode, bounds: WindowBounds): RelativeRect | undefined {
  if (!node.bounds || node.bounds.width < 1 || node.bounds.height < 1) return undefined;
  const left = Math.max(0, node.bounds.x - bounds.x);
  const top = Math.max(0, node.bounds.y - bounds.y);
  const right = Math.min(bounds.width, node.bounds.x + node.bounds.width - bounds.x);
  const bottom = Math.min(bounds.height, node.bounds.y + node.bounds.height - bounds.y);
  if (right - left < 1 || bottom - top < 1) return undefined;
  return { left, top, right, bottom, center: { x: (left + right) / 2, y: (top + bottom) / 2 } };
}

/**
 * Put a model point into the window coordinate space.
 *
 * Vision models read the (possibly downscaled) screenshot and naturally return
 * screenshot pixels, while text-only models use the element list's window
 * coordinates. Normalize both, and also accept screen coordinates that match
 * the host's own UIA rectangles.
 */
function normalizePoint(
  raw: { x: number; y: number },
  bounds: WindowBounds,
  screenshot?: { width: number; height: number },
): { x: number; y: number } | undefined {
  const width = bounds.width;
  const height = bounds.height;
  const inWindow = (p: { x: number; y: number }) =>
    p.x >= 0 && p.y >= 0 && p.x <= width && p.y <= height;
  if (
    screenshot &&
    screenshot.width > 0 &&
    screenshot.height > 0 &&
    (screenshot.width !== width || screenshot.height !== height) &&
    raw.x >= 0 &&
    raw.y >= 0 &&
    raw.x <= screenshot.width &&
    raw.y <= screenshot.height
  ) {
    const scaled = {
      x: raw.x * (width / screenshot.width),
      y: raw.y * (height / screenshot.height),
    };
    if (inWindow(scaled)) return scaled;
  }
  if (inWindow(raw)) return raw;
  const screen = { x: raw.x - bounds.x, y: raw.y - bounds.y };
  if (inWindow(screen)) return screen;
  return undefined;
}

/**
 * Snap an approximate click to the smallest real element under the point, or
 * to a nearby element center within a small radius. Custom-drawn video
 * controls without a node keep the normalized point unchanged.
 */
function snapPoint(
  point: { x: number; y: number },
  actionKind: ComputerAction["kind"],
  nodes: readonly ComputerNode[],
  bounds: WindowBounds,
): { x: number; y: number } {
  if (actionKind !== "click" && actionKind !== "double_click" && actionKind !== "right_click") {
    return point;
  }
  const candidates: RelativeRect[] = [];
  for (const node of nodes) {
    if (!node.enabled || !node.actions.includes(actionKind)) continue;
    const rect = nodeRectInWindow(node, bounds);
    if (rect) candidates.push(rect);
  }
  const t = 1;
  const containing = candidates
    .filter(
      (rect) =>
        point.x >= rect.left - t &&
        point.x <= rect.right + t &&
        point.y >= rect.top - t &&
        point.y <= rect.bottom + t,
    )
    .sort(
      (a, b) =>
        (a.right - a.left) * (a.bottom - a.top) - (b.right - b.left) * (b.bottom - b.top),
    );
  if (containing.length > 0) return containing[0].center;
  if (actionKind !== "click") return point;
  const nearest = candidates
    .map((rect) => ({
      rect,
      distance: Math.hypot(rect.center.x - point.x, rect.center.y - point.y),
    }))
    .filter((entry) => entry.distance <= 16)
    .sort((a, b) => a.distance - b.distance)[0];
  return nearest ? nearest.rect.center : point;
}

/**
 * Bind an answer to the observation it was produced from.
 *
 * The model may only name elements it was just shown, and may only ask for an
 * action that element actually offers. Coordinates are normalized into the
 * window space, snapped to measured element centers, and attached to the
 * inspection's own bounds, so the model cannot claim geometry the host never
 * measured.
 */
export function validateAnswerAction(
  action: ComputerAction,
  inspection: ComputerInspection,
  context: ValidationContext = {},
): ValidationResult {
  if (inspection.secureInput) return { ok: false, reason: "secure input is active" };
  if (action.kind === "long_press" && (!action.uid || action.point)) {
    return { ok: false, reason: "long_press requires an element, not a point" };
  }
  const next: ComputerAction = { ...action };
  let node: ComputerNode | undefined;
  let pointFromUid = false;
  if (action.uid) {
    node = inspection.nodes.find((candidate) => candidate.uid === action.uid);
    if (!node) return { ok: false, reason: "the element is not in the current observation" };
    if (!node.enabled) return { ok: false, reason: "the element is disabled" };
    const offered = node.actions.includes(action.kind);
    const pointKind =
      action.kind === "click" ||
      action.kind === "double_click" ||
      action.kind === "right_click" ||
      action.kind === "scroll";
    // Prefer the element's measured center with real pointer input when the
    // element offers the action. Browser UIA nodes often expose a rectangle
    // but fail GetClickablePoint later, which is what caused random misses.
    if (pointKind && offered && inspection.bounds) {
      const rect = nodeRectInWindow(node, inspection.bounds);
      if (rect) {
        next.point = rect.center;
        pointFromUid = true;
      }
    }
    if (action.kind === "long_press" && (!node.bounds || node.bounds.width <= 0 || node.bounds.height <= 0)) {
      return { ok: false, reason: "long_press requires a measured element" };
    }
    if (action.kind === "set_value") {
      if (!node.hasValue) return { ok: false, reason: "the element holds no value" };
    } else if (
      action.kind !== "press_keys" &&
      !next.point &&
      !offered
    ) {
      return { ok: false, reason: "the element does not offer that action" };
    }
  }
  if (next.point) {
    if (!inspection.bounds) return { ok: false, reason: "the scope has no measured bounds" };
    const bounds = inspection.bounds;
    const normalized = pointFromUid
      ? next.point
      : normalizePoint(next.point, bounds, context.screenshot);
    if (!normalized) return { ok: false, reason: "the point is outside the scope" };
    next.point = pointFromUid
      ? normalized
      : snapPoint(normalized, action.kind, inspection.nodes, bounds);
    if (next.to) {
      const destination = normalizePoint(next.to, bounds, context.screenshot);
      if (!destination) return { ok: false, reason: "the drag destination is outside the scope" };
      next.to = destination;
    }
    // The basis is the host's own measurement, never the model's claim.
    next.basis = { revision: inspection.revision, bounds: inspection.bounds };
  } else if (next.to) {
    return { ok: false, reason: "a destination point needs a source point" };
  }
  return { ok: true, action: next, node };
}
