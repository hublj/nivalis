import { describe, expect, it } from "vitest";
import { MEMORY_DEDUPE_TURNS, selectUnseenMemoryLines } from "./memory-injection.js";

const deployed = { id: "m1", line: "- 发布窗口: 每周五不要部署。" };
const preference = { id: "m2", line: "- 回复偏好: 用中文回答。" };

describe("selectUnseenMemoryLines", () => {
  it("keeps every line when there is no recent turn", () => {
    expect(selectUnseenMemoryLines([deployed, preference], [])).toEqual([
      deployed,
      preference,
    ]);
  });

  it("skips a line that already rode the previous turn", () => {
    const previous = `# Mounted memories\n\n${deployed.line}`;
    expect(selectUnseenMemoryLines([deployed, preference], [previous])).toEqual([
      preference,
    ]);
  });

  it("injects an updated memory even when the old version rode the previous turn", () => {
    expect(selectUnseenMemoryLines([preference], ["- 回复偏好: 用英文回答。"])).toEqual([
      preference,
    ]);
  });

  it("skips everything when both blocks rode the previous turn", () => {
    const previous = `${deployed.line}\n${preference.line}`;
    expect(selectUnseenMemoryLines([deployed, preference], [previous])).toEqual([]);
  });

  it("lets a memory come back once it drops out of the window", () => {
    // The whole point of the window: turn 1 injects, turn 2 suppresses the
    // repeat, turn 3 brings it back. Scanning all history kept it suppressed
    // forever, which is what made the feature look dead.
    let recent: string[] = [];
    const injected: string[][] = [];
    for (let turn = 1; turn <= 3; turn += 1) {
      const picked = selectUnseenMemoryLines([deployed], recent);
      injected.push(picked.map((entry) => entry.id ?? entry.line));
      recent = [picked.map((entry) => entry.line).join("\n")].slice(-MEMORY_DEDUPE_TURNS);
    }
    expect(injected).toEqual([["m1"], [], ["m1"]]);
  });
});
