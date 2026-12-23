import { COMPUTER_MAX_STEPS_LIMIT } from "@xueer/shared";
import { Type } from "typebox";

/**
 * The agent-facing `Computer` schema (ADR 0342 §2).
 *
 * It takes an instruction and nothing else: no window, no element, no
 * coordinate. The target comes from the grant the user minted, and addressing
 * is the inner loop's job, so there is no argument here through which the
 * conversation model could choose what gets operated.
 */
export const computerUseParameters = {
  instruction: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 4000,
      description:
        "Helper mode: one concrete task in plain language. Direct mode: optional label for this task.",
    }),
  ),
  maxSteps: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: COMPUTER_MAX_STEPS_LIMIT,
      description: "Upper bound on actions for this call. The grant's own budget still applies.",
    }),
  ),
  observeOnly: Type.Optional(
    Type.Boolean({
      description: "Look at the screen and describe it without acting.",
    }),
  ),
  launch: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 2000,
      description:
        "Open a URL, a file path, or any installed application by its display name before acting. The Computer tool resolves the app generically and binds the task to that window, including one that is already open.",
    }),
  ),
  op: Type.Optional(
    Type.Union(
      [
        "observe", "click", "double_click", "right_click", "drag", "long_press",
        "set_value", "press_keys", "type_text", "scroll", "select", "end",
      ].map((value) => Type.Literal(value)),
      {
        description:
          "Direct-drive verb (used when no helper model is configured): observe, click, double_click, right_click, drag, long_press, set_value, press_keys, type_text, scroll, select, or end.",
      },
    ),
  ),
  uid: Type.Optional(
    Type.String({ minLength: 1, maxLength: 256, description: "Element uid from the latest observe result." }),
  ),
  point: Type.Optional(
    Type.Object({ x: Type.Number(), y: Type.Number() }, { description: "Window/screenshot point for click, drag start, or scroll." }),
  ),
  to: Type.Optional(Type.Object({ x: Type.Number(), y: Type.Number() }, { description: "Drag destination point." })),
  text: Type.Optional(
    Type.String({ maxLength: 2000, description: "Text to type or set on the element." }),
  ),
  keys: Type.Optional(
    Type.Array(Type.String({ minLength: 1, maxLength: 64 }), {
      minItems: 1,
      maxItems: 16,
      description: "Key chords for press_keys, for example [\"ctrl+a\",\"enter\"].",
    }),
  ),
  scroll: Type.Optional(
    Type.Object({ dx: Type.Number(), dy: Type.Number() }, { description: "Wheel delta; positive dy scrolls down." }),
  ),
  option: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: "Option label for select." })),
};

export const computerDirectDescription = [
  "Control the user's actual computer yourself with real mouse and keyboard input; no helper model is configured, so you decide every action directly.",
  "Call `op:\"observe\"` first (optionally with `launch` to open a URL/path or any installed application by display name). The observation returns window size, accessible elements with uid/center/box, and attaches the screenshot directly; do not call Read on the screenshot path.",
  "Every action result also attaches the updated observation screenshot and element list. Use it to decide the next action immediately—do not call `op:\"observe\"` again unless the page is still loading, you are waiting for a screen change, or an action returned no observation.",
  "Prefer keyboard shortcuts and direct navigation over clicking through UI: `launch` for URLs, `op:\"press_keys\"` with ctrl+l, ctrl+a, enter, ctrl+f, tab, escape, alt+f4, etc.; `op:\"type_text\"` for text; `op:\"scroll\"` with a large dy (for example 600) for a page. Use `op:\"click\"`/`double_click`/`right_click`/`drag` with `uid` or `point` when a click is really needed. For select controls use `op:\"select\"` with uid and option.",
  "Act like a fast human operator: navigate straight to the target, use one shortcut instead of several clicks, and avoid redundant observations. One action per Computer call; the next screen comes back with the result.",
  "When the task is done or abandoned, call `op:\"end\"` to close this task's grant. Bash and all other tools remain fully available.",
].join(" ");

export const computerUseDescription = [
  "Control the user's actual computer: see the screen through window screenshots and act with the real mouse and keyboard (click, double-click, right-click, drag, scroll, type text including Chinese, press keys, open search and send).",
  "Give one concrete task in `instruction`; the inner loop reads the current window and may switch to any other open window it sees in the window list.",
  "Use this for real applications and for opening a site in the user's real browser when the user asks to use or test computer control. Do not replace it with Xueer's built-in browser tool or a browser Skill.",
  "Computer is additive: Bash, file tools, and all other tools remain fully available. Use Bash normally for code, file, and shell work — enabling Computer never disables or replaces Bash.",
  "To open an application or a website, you may pass its URL, path, or app name in the optional `launch` argument on the same Computer call. The tool opens it, waits for the window, and switches to it automatically; Bash is still available whenever you need it.",
  "Use `observeOnly` to read the screen without changing it. Errors return their real COMPUTER_* code and message; report them instead of retrying the identical call.",
  "Do not use this as a substitute for normal file or shell work when no GUI action is needed.",
].join(" ");
