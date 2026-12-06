# ADR 0351: BM25 Memory Retrieval Enhancement Without Cache-Prefix Movement

- Status: Accepted
- Date: 2026-12-06
- Related: ADR 0234, ADR 0256, ADR 0171, `crates/host-core/src/memory.rs`, `packages/agent-runtime/src/runtime.ts`

## Context

The agent's durable memory has two tiers. Always-on entries are mounted memories
injected through the durable memory prompt; retrieval entries are found per turn by
keyword through the BM25-backed memory tools.

The always-on tier is healthy. The retrieval tier does not hit entries added in the
most recent round, so recently saved memories are not surfaced to the agent on later
turns.

The turn-level retrieval is placed in front of the user message and never into the
system prompt, which keeps the provider prompt prefix stable and the prompt cache hit
rate protected.

The current session runs on a free model, and the requested change must land in one
small step without destabilizing the cache-protected prefix.

## Decision

1. **Keep the cached prefix untouchable.** Memory blocks stay out of the system
   prompt head and live in the user content layer at the latest position of the
   turn. Any future move of that boundary is a new decision and must re-validate
   cache behavior.
2. **Enhance retrieval only.** Strengthen the existing keyword retrieval path instead
   of adding a parallel retrieval implementation, moving storage, or changing the
   two-tier product shape.
3. **Retrieval enhancement plan:**
   1. Treat tokenization (stop words, character bigrams, semantic bridges) and
      scoring (BM25 IDF, term-frequency saturation, length normalization, relative
      score floor) as the existing baseline.
   2. Add a regression test that reproduces a recently added entry being missed and
      drives the enhancement to green.
   3. Keep the `MemorySearch` / `MemorySave` / `MemoryDelete` contracts unchanged.
4. **Preserve low coupling.** The change stays inside the existing memory module and
   the runtime injection helper; no new cross-module boundary.

## Consequences

- Retrieval hit rate for recently added entries improves without touching the cached
  prefix, preserving the cache hit rate.
- The diff stays inside the retrieval path and its tests.

## Alternatives

- Move memory into the system prompt: rejected, it invalidates the cached prefix from
  token zero.
- Replace BM25 with embedding retrieval: rejected, it adds a model dependency and cost.
- Add a second memory store: rejected, it breaks the low-coupling boundary.

## Outcome (1.10.0)

Numbered 0351: 0300 was already taken by the host-owned configuration sync ADR.

Implemented as decided. Recorded here because two parts of the plan did not survive
contact with the data.

What shipped:

- Chinese tokenization switched to overlapping bigrams with a single-character
  fallback; a stopword run drops its own fragments.
- Per-turn retrieval query built from recent user turns with recall blocks stripped.
- Dedupe window reduced from "whole session" to the last turn.
- Recall budget (2400 chars) and a `<memory-recall hits omitted>` receipt, read back
  from the assembled text so the reported count is what the model receives.
- Context panel shows the hits and their titles every turn.

What the measurements changed:

- A precision gate that required a matched term to appear in the title or keywords was
  measured against 555 real user turns and reverted. Titles hold only 4.4% of the
  searchable text (52 chars of title vs 991 of body across the live store), so a
  title-shaped gate caps recall at that share. A body match is a real match.
- Small stores (fewer than `SEARCH_GATE_MIN_DOCUMENTS` entries) cannot use document
  frequency at all: with three entries the highest achievable IDF is 0.98, below any
  workable threshold. That branch therefore accepts any matched term and relies on
  the relative score floor. Measured precision there is about 87%, not the 99% target;
  the gap closes once the store is large enough for IDF to discriminate.
- Title weight stays at 3x. Lowering it to 1.5x changed recall by under 4% and moved
  one correct top1 hit down the list, so the original weight stands.

The cached prefix was never touched: all injection happens in the user content layer.
