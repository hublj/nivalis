# Computer Control v2 — screenshot-first hands, optional helper model

> Status: implementation plan and contract for the v2 computer-control loop.
> Supersedes the interaction and permission-entry sections of
> [Computer Use v1](computer-use.md); the host-side grant broker, absolute
> refusals (Xueer windows, secure input, denylist, elevation), audit trail, and
> `computer.*` RPC surface remain in force.

## Why this exists

v1 was accessibility-tree first and drove the screen through UIA patterns. In
practice that was slow, brittle on custom-drawn UI (browsers, Electron apps,
canvas), and it could only click things the tree exposed. The action budget
(40 actions), the mandatory separate model binding, and a single generic
`COMPUTER_ACTION_REJECTED` error made it feel unresponsive and opaque.

The goal is the same loop a person uses in front of the machine:

**see the screen → move the mouse / type → look again → decide.**

It exists first of all so the agent can debug and verify its own work
(open the app under test, click, type, send, read the result) with no human
hand on the mouse.

## The loop

1. **Eyes**: screenshot of the bound window (`desktopCapturer`, window source
   matched by HWND on Windows and `pid:window` on macOS). The image is scaled so
   its longest edge is ≤ 1280 px; observation text states the window's real
   `W x H`, and coordinates are always in that window-relative space (origin
   top-left).
2. **Hands**: real `SendInput` on Windows (existing primitive in
   `crates/host-core/src/computer/windows/input.rs`) — pointer move/click,
   double click, right click, drag, wheel, Unicode text, key chords.
3. **Look again**: after every dispatched action the loop takes a fresh
   screenshot before the next decision. One action per decision.
4. **Decide**: one model call per step, JSON answer, same schema as v1 plus
   point-first actions. Screenshot is attached to the request.

### Actions

| Action | Fields | Notes |
|---|---|---|
| `click` | `point` or `uid` | point-first; `uid` still works through UIA |
| `double_click`, `right_click` | `point` or `uid` | real input |
| `drag` | `point` + `to` | press at `point`, move, release at `to` |
| `scroll` | `scroll:{dx,dy}` (+ `point`/`uid`) | wheel at the point |
| `type_text` | `text` | Unicode `SendInput` into the focused field; no target needed. Click the field first. |
| `press_keys` | `keys` | chords such as `ctrl+a`, `enter`, `tab`, `esc`; no target needed |
| `set_value`, `select`, `long_press` | `uid` (+ `text`/`option`) | UIA-only affordances, kept for compatibility |

`point` and `to` are scope-relative (window) coordinates. The host attaches the
inspection revision + measured bounds as `basis`, re-measures the window before
dispatch, and refuses stale coordinates.

The accessibility tree is still returned in observations as a hint (labels,
roles, clickable bounds), but it is no longer the required addressing path. A
window with no useful tree is still fully controllable by pixels.

### What the user sees

- An indicator naming the bound window and the number of actions only as
  information — no 40-action wall. The grant's practical ceiling is the host
  maximum, and idle expiry still closes abandoned grants.
- A cursor overlay drawn from `onCursor` events.
- Every refusal keeps its real code and message (for example
  `COMPUTER_STALE_REVISION` / `action rejected: ...` / `computer use failed:
  ...`); the loop never rewrites a model or backend failure into a generic
  refusal.

## Model binding

- **Main model is enough.** If no helper model is configured, the loop asks the
  session's own model (`session.providerId` + `session.modelId`) to decide each
  step. No `COMPUTER_NOT_CONFIGURED` wall.
- **Helper model is optional.** `computerUse.model` is an optional slot. When
  set, it is used for the per-step decisions; if it cannot be resolved, the
  loop falls back to the session model instead of failing.
- The main model's latency is the only slow part; code between decisions
  (screenshot, input, host calls) stays a few milliseconds. Waiting text is
  surfaced in the step/progress events so a slow model never looks frozen.

## Permission entry

One master switch, two modes:

| `computerUse.permissionMode` | Behaviour |
|---|---|
| `accessibility` (default, preserves v1) | Turning the master switch on is consent. The agent mints its task grant itself, works, and Stop ends it immediately. No approval card. |
| `confirm` | Every new task must be approved once. Main sends `computer.approvalRequired` with the instruction and current window label; the renderer shows a card with **Allow once / Deny**. One approval covers this task only. The grant is revoked when the turn ends (abort/stop/idle expiry) or when the user presses Stop; the next task asks again. Never per-action and never per-count. |

Approval is only an entrance gate: after it, the host grant broker, refusals,
audit and re-validation work exactly the same in both modes.

## Preserved invariants

- Xueer's own windows are never targetable.
- Secure input / password fields are never typed into.
- Denylist and elevation refusals stay unconditional.
- Every action is audited (`computer.act`, `computer.act.refused`) with the
  real refusal code and message.
- Renderer still holds no authority: it reads capability/grant state, stops
  grants, and answers an approval question; it never enumerates windows or
  dispatches input.

## Deliberately out of scope for this cut

- Local 4B/9B vision grounding model (the user's GPU cannot run one).
- A separate grounding-model slot beyond the single optional helper binding.
  A grounding fallback can be added later as a pluggable slot behind the same
  `decide` dependency without changing the host contract.
- Voice entry point.
## Direct-drive mode (no helper model)

Selecting the empty helper-model entry ("No helper model / main agent operates
directly") makes the conversation model itself drive the `Computer` tool; no
inner model call is made. The tool accepts atomic `op` calls:

- `observe` — inspect the current window and return window size, elements with
  uid/center/box, and attach the screenshot directly (no separate `Read` call).
- `click`, `double_click`, `right_click`, `drag`, `scroll`, `long_press`,
  `type_text`, `press_keys`, `set_value`, `select` — one atomic action per call,
  validated and coordinate-calibrated against the latest inspection. Each
  action result attaches the updated observation (screenshot and elements) so
  the next decision needs no separate observe roundtrip.
- `end` — revoke the task grant. The grant persists across direct calls so one
  task approval covers the whole chain.

Direct-mode guidance prefers keyboard shortcuts and direct navigation (`launch`,
`ctrl+l`, `ctrl+f`, `tab`, `escape`, large `scroll` deltas) over click-by-click
exploration, matching how a fast human operator works. `launch` resolves any
installed app generically: first by matching Start Menu shortcuts, then by
`Get-StartApps` for packaged apps (Settings, Calculator, Store apps), with
uninstaller/help shortcuts excluded. Already-running windows are matched using
the same identity tokens so the existing window is bound instead of waiting
for a new process, and percent-encoded URLs are preserved. Large scroll deltas
are split into multiple wheel events, and `F1`–`F12` are accepted as key names.

With a helper model selected, the existing inner perceive-decide-act loop runs
unchanged and the conversation model only passes a natural-language
`instruction`. Both modes keep Bash and all other tools available.

## Screenshot image routing

Chat Completions backends accept images in user messages, not in tool outputs
(sending an image tool result fails with `image tool outputs require a
Responses backend`). Before each Chat Completions request, the runtime strips
image blocks out of tool results (including `Read` and direct-mode `Computer`
observations), keeps the text result intact, and reattaches those images as a
user message preceded by an assistant separator. This uses the same image
channel as user-uploaded attachments.

Tool screenshots up to 1 MB are forwarded unchanged. Larger screenshots take a
local transcode pass (fit within 2000px and 1 MB) before entering the user
message. Helper-mode screenshots already use the user-message image channel.
