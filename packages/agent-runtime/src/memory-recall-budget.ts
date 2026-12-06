/**
 * Fit the turn's retrieved memories into the injection budget.
 *
 * The block is prepended to the user message, so every character here is a
 * character the turn pays for while it still rides the transcript. The budget
 * is spent in rank order: the best hit keeps its full text, later ones are
 * shortened, and the overflow is reported instead of silently dropped.
 */

export type RecallLine = { id?: string; line: string };

/** Roughly 1200 Chinese characters: six to eight ordinary memories. */
export const RECALL_BUDGET_CHARS = 2400;

/** A clipped line shorter than this is not worth its own line break. */
const MIN_CLIPPED_CHARS = 40;

export function applyRecallBudget(
  lines: readonly RecallLine[],
  budgetChars: number = RECALL_BUDGET_CHARS,
): { selected: RecallLine[]; omitted: number } {
  if (lines.length === 0) return { selected: [], omitted: 0 };
  const selected: RecallLine[] = [];
  let used = 0;
  let omitted = 0;
  for (const entry of lines) {
    const remaining = budgetChars - used;
    if (remaining <= 0) {
      omitted += 1;
      continue;
    }
    if (entry.line.length <= remaining) {
      selected.push(entry);
      used += entry.line.length + 1;
      continue;
    }
    if (remaining < MIN_CLIPPED_CHARS) {
      omitted += 1;
      continue;
    }
    selected.push({
      ...(entry.id ? { id: entry.id } : {}),
      line: `${entry.line.slice(0, remaining - 1)}…`,
    });
    used = budgetChars;
  }
  return { selected, omitted };
}

const RECALL_BLOCK = /<memory-recall[^>]*>([\s\S]*?)<\/memory-recall>/;

/**
 * Count the entries that actually reached the assembled block.
 *
 * This reads the text that is about to be sent rather than trusting the count
 * that produced it: a budget, a dedupe filter, or a later truncation can each
 * silently drop an entry, and the only honest source is what the model receives.
 */
export function countRecallEntries(text: string): number {
  const block = RECALL_BLOCK.exec(text);
  if (!block) return 0;
  return block[1]
    .split("\n")
    .filter((line) => line.startsWith("- ")).length;
}
