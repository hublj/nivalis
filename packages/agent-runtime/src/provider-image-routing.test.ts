import { describe, expect, it, vi } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  TOOL_IMAGE_DIRECT_MAX_BYTES,
  routeToolImagesAsUserMessages,
} from "./provider-image-routing.js";

const OPTIONS = {
  api: "openai-completions" as const,
  provider: "sensenova" as const,
  model: "sensenova-6.9-flash",
  now: () => 1234,
};

function toolResult(content: unknown[]): AgentMessage {
  return {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "Read",
    content,
    isError: false,
    timestamp: 10,
  } as AgentMessage;
}

describe("routeToolImagesAsUserMessages", () => {
  it("moves a tool screenshot into a user message after an assistant separator", async () => {
    const messages: AgentMessage[] = [
      { role: "user", content: "look at the screen", timestamp: 1 },
      toolResult([
        { type: "text", text: "Image file shot.png" },
        { type: "image", data: "QUFB", mimeType: "image/png" },
      ]),
    ];

    const routed = await routeToolImagesAsUserMessages(messages, OPTIONS);

    expect(routed).toHaveLength(4);
    expect(routed[1]).toMatchObject({ role: "toolResult", content: [{ type: "text", text: "Image file shot.png" }] });
    expect((routed[1] as { content: unknown[] }).content.some((block) => (block as { type?: string }).type === "image")).toBe(false);
    expect(routed[2]).toMatchObject({ role: "assistant", content: [{ type: "text", text: "I have processed the tool results." }] });
    expect(routed[3]).toMatchObject({
      role: "user",
      content: [
        { type: "text", text: "Attached image(s) from tool result:" },
        { type: "image", data: "QUFB", mimeType: "image/png" },
      ],
    });
    // The original transcript message is not mutated.
    expect((messages[1] as { content: unknown[] }).content).toHaveLength(2);
  });

  it("keeps images up to the 1 MB direct budget unchanged", async () => {
    const data = Buffer.alloc(TOOL_IMAGE_DIRECT_MAX_BYTES, 1).toString("base64");
    const resize = vi.fn();

    const routed = await routeToolImagesAsUserMessages(
      [toolResult([{ type: "image", data, mimeType: "image/png" }])],
      { ...OPTIONS, resize },
    );

    expect(resize).not.toHaveBeenCalled();
    expect((routed[2] as { content: Array<{ type: string; data?: string }> }).content[1]).toMatchObject({
      type: "image",
      data,
    });
  });

  it("locally transcodes an oversized screenshot before the user message", async () => {
    const oversized = Buffer.alloc(TOOL_IMAGE_DIRECT_MAX_BYTES + 1, 2).toString("base64");
    const resize = vi.fn(async (_input: Uint8Array, _mimeType: string, _options: { maxWidth: number; maxHeight: number; maxBytes: number; jpegQuality: number }) => ({
      data: "UkVTWkVE",
      mimeType: "image/jpeg",
      originalWidth: 1360,
      originalHeight: 768,
      width: 680,
      height: 384,
      wasResized: true,
    }));

    const routed = await routeToolImagesAsUserMessages(
      [toolResult([{ type: "image", data: oversized, mimeType: "image/png" }])],
      { ...OPTIONS, resize },
    );

    expect(resize).toHaveBeenCalledTimes(1);
    expect(resize.mock.calls[0]?.[2]).toMatchObject({
      maxWidth: 2000,
      maxHeight: 2000,
      maxBytes: TOOL_IMAGE_DIRECT_MAX_BYTES,
    });
    expect((routed[2] as { content: Array<{ type: string; data?: string; mimeType?: string }> }).content[1]).toEqual({
      type: "image",
      data: "UkVTWkVE",
      mimeType: "image/jpeg",
    });
  });

  it("leaves text-only tool results and user messages untouched", async () => {
    const messages: AgentMessage[] = [
      { role: "user", content: "hello", timestamp: 1 },
      toolResult([{ type: "text", text: "plain result" }]),
    ];

    const routed = await routeToolImagesAsUserMessages(messages, OPTIONS);

    expect(routed).toHaveLength(2);
    expect(routed[1]).toBe(messages[1]);
  });
});