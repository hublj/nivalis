import { describe, expect, it } from "vitest";

import { applyRecallBudget, countRecallEntries, RECALL_BUDGET_CHARS } from "./memory-recall-budget.js";

const line = (index: number, chars: number) => ({
  id: `m${index}`,
  line: `- 记忆 ${index}: ${"字".repeat(chars)}`,
});

describe("applyRecallBudget", () => {
  it("returns nothing for an empty candidate list", () => {
    expect(applyRecallBudget([])).toEqual({ selected: [], omitted: 0 });
  });

  it("keeps everything that fits", () => {
    const result = applyRecallBudget([line(1, 100), line(2, 100)]);
    expect(result.selected).toHaveLength(2);
    expect(result.omitted).toBe(0);
  });

  it("fits eight long memories into the default budget", () => {
    const candidates = Array.from({ length: 8 }, (_, index) => line(index, 700));
    const result = applyRecallBudget(candidates);
    const total = result.selected.reduce((sum, entry) => sum + entry.line.length, 0);
    expect(total).toBeLessThanOrEqual(RECALL_BUDGET_CHARS);
    expect(result.omitted).toBeGreaterThan(0);
    expect(result.selected.length + result.omitted).toBe(8);
  });

  it("clips a candidate that overflows the remaining room instead of dropping it", () => {
    const result = applyRecallBudget([line(1, 100), line(2, 5000)], 600);
    expect(result.selected).toHaveLength(2);
    expect(result.selected[1]?.line.endsWith("…")).toBe(true);
    expect(result.selected[1]?.id).toBe("m2");
  });

  it("drops the tail once the budget is spent", () => {
    // 309 used of 320 leaves 11 characters: too little for even a clipped line.
    const result = applyRecallBudget([line(1, 300), line(2, 300), line(3, 300)], 320);
    expect(result.selected.map((entry) => entry.id)).toEqual(["m1"]);
    expect(result.omitted).toBe(2);
  });
});

describe("countRecallEntries", () => {
  it("counts what actually reached the block", () => {
    const text = [
      '<memory-recall hits="2" omitted="0">',
      "",
      "context",
      "",
      "- 记忆 1: 内容",
      "- 记忆 2: 内容",
      "</memory-recall>",
    ].join("\n");
    expect(countRecallEntries(text)).toBe(2);
  });

  it("returns zero when no block was injected", () => {
    expect(countRecallEntries("")).toBe(0);
    expect(countRecallEntries("普通文本")).toBe(0);
  });
});
