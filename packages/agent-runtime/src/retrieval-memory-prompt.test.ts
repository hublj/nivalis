import { describe, expect, it } from "vitest";
import { retrievalMemoryPrompt } from "./retrieval-memory-prompt.js";

describe("retrievalMemoryPrompt", () => {
  it("omits an empty retrieval result", () => {
    expect(retrievalMemoryPrompt(undefined)).toBeUndefined();
    expect(retrievalMemoryPrompt("  \n")).toBeUndefined();
  });

  it("keeps retrieval distinct from standing instructions", () => {
    const prompt = retrievalMemoryPrompt("- Deploys freeze on Fridays.");
    expect(prompt).toContain("# Retrieved memories");
    expect(prompt).toContain("matched this request");
    expect(prompt).toContain("user-provided context");
    expect(prompt).toContain("Deploys freeze on Fridays.");
  });

  it("carries a structured receipt when one is supplied", () => {
    const prompt = retrievalMemoryPrompt("- Deploys freeze on Fridays.", {
      hits: 2,
      omitted: 1,
    });
    expect(prompt?.startsWith('<memory-recall hits="2" omitted="1">')).toBe(true);
    expect(prompt?.endsWith("</memory-recall>")).toBe(true);
    expect(prompt).toContain("Deploys freeze on Fridays.");
  });

  it("keeps the plain heading when no receipt is supplied", () => {
    const prompt = retrievalMemoryPrompt("- Deploys freeze on Fridays.");
    expect(prompt?.startsWith("# Retrieved memories")).toBe(true);
    expect(prompt).not.toContain("</memory-recall>");
  });
});
