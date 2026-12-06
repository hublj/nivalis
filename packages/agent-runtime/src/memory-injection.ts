/**
 * Decide which memory lines still need to be injected into the current turn.
 *
 * Both memory blocks ride in front of the user message, so an injected line
 * stays in the transcript. Re-sending it on the very next turn only buys a
 * second copy of the same tokens, so a line already present in the recent turns
 * is skipped.
 *
 * The check is deliberately scoped to the last few turns, not the whole
 * session. A memory that rode a turn ten messages ago has long since scrolled
 * out of the model's attention; if the topic comes back it must come back too.
 * Scanning all history made the first injection permanent: once the line
 * existed anywhere, it never returned.
 */
export type MemoryLine = { id?: string; line: string };

/** How many of the most recent user turns suppress a repeat injection. */
export const MEMORY_DEDUPE_TURNS = 1;

export function selectUnseenMemoryLines(
  lines: readonly MemoryLine[],
  recentUserTexts: readonly string[],
): MemoryLine[] {
  const recent = recentUserTexts.filter((text) => text.length > 0);
  if (recent.length === 0) return [...lines];
  return lines.filter((entry) => !recent.some((text) => text.includes(entry.line)));
}

/**
 * Drop retrieved entries that the always-on block already carries.
 *
 * A mounted memory rides every turn, so retrieving it again would put the same
 * line in the request twice: once as standing context, once as a hit. An entry
 * without an id cannot be matched to a mounted one and is kept — dropping it
 * would risk losing a real hit on a host that does not supply ids.
 */
export function excludeMounted<T extends { id?: string }>(
  retrieved: readonly T[],
  mounted: readonly { id?: string }[],
): T[] {
  const mountedIds = new Set(mounted.flatMap((entry) => (entry.id ? [entry.id] : [])));
  return retrieved.filter((entry) => !entry.id || !mountedIds.has(entry.id));
}
