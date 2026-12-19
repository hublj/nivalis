# ADR 0352: The Request Prefix Is a Cost Invariant — Current Architecture

- Status: Accepted (1.10.0)
- Date: 2026-12-06
- Related: ADR 0337, ADR 0351, ADR 0353,
  `packages/agent-runtime/src/fixed-tool-declarations.ts`,
  `packages/agent-runtime/src/system-transcript.ts`,
  `packages/agent-runtime/src/runtime.ts`

## Context

Prompt-cache pricing makes the request prefix a direct cost variable, not a style
preference. The provider charges the full price for every byte before the first
byte that matches a cached prefix, so one change near the head of a request
re-prices the entire history that follows it.

This product is run daily on a DeepSeek endpoint and the owner pays these tokens
directly. The observed peak cache hit rate under the current design is **99.87%**
(owner-reported across daily use; not independently reproduced in this record).

### Where this came from

The prefix did not arrive fully formed. It grew out of a rejection: the kernel's
own preamble had to be displaced by the owner's constitution, not supplemented.
The mechanism that does that is the one-way latch recorded in §8. Everything in
this record is downstream of that decision, so a reader must understand it before
reading on.

This record has two purposes:

1. describe the architecture **as it is now**, in enough detail that a reader can
   tell whether a proposed change touches it;
2. fix the **direction** of future work: only toward a higher hit rate.

Nothing here proposes new behavior. It ratifies code that is already in place.

## Decision

### 1. Direction constraint

The prefix architecture is optimal as it stands. Future work on this path is
only permitted if it **raises** the hit rate. A change that cannot be shown to be
neutral or better on hit rate is rejected. Neutral-in-theory is not enough: the
measurement belongs in the delivery note.

There is no "reorganize it while we are at it". This is cost, not cosmetics.

### 2. Request shape

```
Stable head            (declared once, never rewritten)
  runtime              — constitution, from SYSTEM.md / loadSoul()
  operations           — English operational rules, own section
  tool_activation      — activation snapshot (see §4)
  [context, anchor]    — see the head/tail split in §3

History                (what has already been sent)

Dynamic tail           (appended only; never inserted before history)
  skills / skill:<id>  — the volatile catalog
  the user message
  retrieved memories
  on-demand skill bodies
```

The one rule: **what is expected to stay put goes at the head and is not
rewritten; what changes is appended after the history.**

### 3. Section list, order, and head/tail ownership

Declared in `composeSystemPrompt`, ordered by `desktopSectionNames`:

| Order | Section | Contents | Head or tail |
| --- | --- | --- | --- |
| 1 | `runtime` | `baseSystemPrompt` — constitution loaded from `~/.xueer/agent/SYSTEM.md`, falls back to the built-in floor | head |
| 2 | `operations` | English operational rules, split out so they do not dilute the constitution | head |
| 3 | `tool_activation` | activation snapshot, `{version, snapshot, active}` | head |
| 4 | `skills` | plugin skill catalog: name + one line each | **tail only** |
| 5 | `skill:<id>` | on-demand skill bodies | **tail only** |
| 6 | `context` | mode prompt + custom `append` + optional-tool prompt + **project** memory + git context + scratch dir | head |
| 7 | `anchor` | Chinese closing anchor, deliberately last so it wins over the English sections above it | head |

The split is computed, not hard-coded:

```
headSections = composedSections.filter(([name]) => !isTailOnlySection(name))
isTailOnlySection = name === "skills" || name.startsWith(SKILL_SECTION_PREFIX)
```

So exactly two kinds of section ride the tail: the catalog, and loaded skill
bodies. Everything else is head.

`context` deliberately excludes the resumable-delegation list: it changes on
every delegation settlement, and a system-prompt change rewrites the request
prefix that provider caches key on (ADR 0337). `TaskList` carries that data
instead, so the parent pays for it only when it reads it.

### 4. Tool declarations and the cache key

Two things are easy to get wrong here, so both are recorded.

**The activation snapshot stays in the head.** It looks like a good candidate for
the tail because it changes, but it is the durable baseline a restarted session
replays its declarations from. Moving it to the tail would break replay.
Activation changes arrive as a *new* system message appended after the existing
ones — `syncToolActivation` never edits an earlier one.

**The cache key is recomputed from a fixed input list.** Its inputs are exactly:

```
account id, model id, api, endpoint (trailing slash stripped),
the name-sorted tool declarations, the sorted deferred set
```

Adding an item to that list changes the key for every session using the model,
which is one cold round. Removing or reordering one has the same effect.

**The fixed-declaration path is a narrow gate.** It applies only when all of
these hold at once; missing one falls back to dynamic declarations:

| Gate | Required value |
| --- | --- |
| model id | `deepseek-flash` |
| api | `openai-completions` |
| endpoint | `https://api.deepseek.com` |
| capability | `compat.supportsMidConvoSystemMessages === true` |

Extending the path to another model is a separate decision with its own gate and
its own measurement. It is deliberately not done "while we are at it".

**Two budgets demote the fixed catalog without touching the prefix:**

- tool count above 128 → `fallback: "tool-count"` (Chat Completions rejects a
  turn carrying more functions);
- estimated prompt tokens above the compaction threshold minus the retained tail
  → `fallback: "context-budget"`, so a fixed catalog cannot make every fresh or
  compacted request overflow again.

### 5. Memories

Two tiers, and both stay out of the stable head:

- **Mounted memories** inject through the durable memory prompt, ahead of the
  user message.
- **Retrieved memories** are found per turn by keyword and injected ahead of the
  user message (ADR 0351).
- **Project memory** lives in the `context` section.

A memory is never placed in `runtime`, `operations` or the tool declarations.
Reason: the system prompt sits at the head of every request, so moving a memory
in or out of it invalidates the provider's prompt cache from token zero.

### 6. Content that must never enter the prefix

- timestamps, dates, per-turn counters;
- per-turn delegation and task lists;
- any block of content that is only needed for the current turn.
### 7. Scope, and what does not move the prefix

The optimization is bound to one endpoint and one model. Every other route is
outside its reach: the pi kernel builds declarations dynamically there, and this
prefix is not what the provider keys its cache on.

On the verified Flash route the rule is stated in the source itself
(`fixed-tool-declarations.ts:145`):

```
The verified Flash route has chronological system updates, but no tool deltas.
```

The key is computed over exactly six inputs
(`fixed-tool-declarations.ts:151-152`):

```
account: accountId, model: model.id, api: model.api,
endpoint: model.baseUrl.replace(/\/+$/, ""),
tools: ordered.map(toToolDeclaration), deferred: [...deferred].sort()
```

Adding or removing a **skill** touches none of the six. A skill is tail-only
(§3) and is not a tool declaration.

Adding an **MCP tool** touches none of the six either. MCP selection never
reaches the declaration path: `mcp-tool-selection.ts` exports only
`parseMcpServerIds`, `parseMcpToolNames` and `resolveMcpToolSelection`, and
`runtime.ts` imports the module without calling any of them from that path. Such
a tool enters the request through deferred activation, and its activation
arrives as a system message appended to a new round — never as a change to
`tools`.

Only a change to the fixed declaration set itself moves the key: adding or
removing a Git tool changes `tools`, which changes the key once, and the next
round starts cold before the prefix re-forms.

That is the complete list. Nothing else in the feature surface moves the prefix.
### 8. The one-way latch: SYSTEM.md replaces the kernel preamble

The prefix invariant is not only about ordering. It exists because the owner's
constitution had to win outright against the kernel's own preamble.

The kernel builds a default prompt from parts (`defaultSystemPromptParts`,
`runtime.ts:2294`). The split applied to it is deliberate and irreversible:

```
baseSystemPrompt = customSystemPrompt?.replace ?? systemPrompt ?? loadSoul(...)
operationsPrompt = defaultSystemPromptParts.slice(1).join("\n\n")
```
— `runtime.ts:2337-2343`

So:

- the kernel's preamble (`defaultSystemPromptParts[0]`) is **discarded**;
  `loadSoul()` — i.e. `~/.pi/agent/SYSTEM.md` — takes its place as the `runtime`
  section, first in the head;
- the kernel's remaining parts are **demoted**, joined into the `operations`
  section that follows `runtime`.

One direction only. Once SYSTEM.md holds the head position, the kernel preamble
cannot come back behind it. The owner borrowed the name from hardware latching:
power-on latch, one way.

This is also what "adding a single punctuation mark invalidates the built-in
prompt" means in code: any edit to SYSTEM.md changes `runtime`, which makes
`syncSystemSections` emit a new system message, which rewrites the prefix and
rebuilds the provider cache from token zero. Under the latch that rebuild is the
point, not a defect — the built-in content stays displaced.

The decision is recorded in the source comment at `runtime.ts:2335`:

> SYSTEM.md replaces the preamble in full, it is no longer truncated to "only the
> first section"; the English operational rules move to their own `operations`
> section, desktop features still work, and the constitution is no longer
> diluted (2026-11-24 root-cause fix).


## Consequences

- Any change to the prefix composition is gated on a re-measured hit rate, and
  the measurement goes in the delivery note.
- The narrow DeepSeek gate is intentional. Do not widen it to other models to
  make the code look more uniform: that is the known gap, and closing it is
  separate work with its own measurement.
- `fixed-tool-declarations.ts` has not changed across any released version since
  v1.4.0. Adding tools to it is legitimate work; it does change the key once, so
  it costs one cold round on upgrade.
- ADR 0337 (stable prefix across delegation settlements) and ADR 0351 (memory
  retrieval stays out of the cached head) both rest on this record. A change
  here invalidates both.
- Cost is the acceptance criterion. When in doubt, the question is which option
  costs less per turn on a long conversation.

## Alternatives

- **Move the optimization to a shared path for all models:** rejected. Only one
  model and one endpoint are validated, and the route depends on
  `supportsMidConvoSystemMessages`. Other models still run the unmodified pi
  kernel path on purpose.
- **Fix the whole declaration block for every model:** rejected. The 128-function
  cap and the token budget are per-model; a single global fix cannot satisfy both.
- **Move the skill catalog into the head for brevity:** rejected. A catalog entry
  is added or edited at conversation speed. A section that moves inside the
  leading message invalidates every token after it.
- **Treat the hit rate as an implementation detail and revisit later:** rejected.
  The tokens are billed on this account. There is no "later" that is free.
