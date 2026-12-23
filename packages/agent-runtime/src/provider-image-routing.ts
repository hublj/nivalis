import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
  Api,
  AssistantMessage,
  ImageContent,
  Usage,
  UserMessage,
} from "@earendil-works/pi-ai";
import { resizeImage, type ResizedImage } from "@earendil-works/pi-coding-agent";

/**
 * Tool screenshots must reach a Chat Completions backend through the same
 * user-message image channel as a user-uploaded attachment. Chat Completions
 * tool outputs are text-only; sending an image block inside a tool result makes
 * providers reject the turn with "image tool outputs require a Responses
 * backend".
 *
 * Images up to this byte budget are forwarded unchanged. Larger screenshots
 * take a local transcode pass before they enter the user message.
 */
export const TOOL_IMAGE_DIRECT_MAX_BYTES = 1024 * 1024;

const TOOL_IMAGE_MAX_EDGE = 2000;
const TOOL_IMAGE_JPEG_QUALITY = 80;

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export type ToolImageResizer = (
  input: Uint8Array,
  mimeType: string,
  options: { maxWidth: number; maxHeight: number; maxBytes: number; jpegQuality: number },
) => Promise<ResizedImage | null>;

export interface RouteToolImagesOptions {
  api: Api;
  provider: AssistantMessage["provider"];
  model: string;
  maxImageBytes?: number;
  resize?: ToolImageResizer;
  now?: () => number;
}

interface ContentBlock {
  type?: unknown;
  text?: unknown;
  data?: unknown;
  mimeType?: unknown;
  [key: string]: unknown;
}

type ToolResultLike = AgentMessage & {
  role: "toolResult";
  content: ContentBlock[];
};

function isToolResultWithBlocks(message: AgentMessage): message is ToolResultLike {
  const candidate = message as unknown as ContentBlock & {
    role?: unknown;
    content?: unknown;
  };
  return candidate.role === "toolResult" && Array.isArray(candidate.content);
}

function decodedByteLength(base64: string): number {
  return Buffer.byteLength(base64, "base64");
}

async function transcodeIfOversized(
  image: ImageContent,
  options: RouteToolImagesOptions,
): Promise<ImageContent> {
  const maxImageBytes = options.maxImageBytes ?? TOOL_IMAGE_DIRECT_MAX_BYTES;
  if (decodedByteLength(image.data) <= maxImageBytes) return image;

  const resize = options.resize ?? resizeImage;
  try {
    const resized = await resize(
      Buffer.from(image.data, "base64"),
      image.mimeType,
      {
        maxWidth: TOOL_IMAGE_MAX_EDGE,
        maxHeight: TOOL_IMAGE_MAX_EDGE,
        maxBytes: maxImageBytes,
        jpegQuality: TOOL_IMAGE_JPEG_QUALITY,
      },
    );
    if (!resized) return image;
    return { type: "image", data: resized.data, mimeType: resized.mimeType };
  } catch {
    // A local transcode failure must not drop the screenshot silently.
    return image;
  }
}

/**
 * Moves image blocks out of Chat Completions tool results and reattaches them
 * as a user message, separated from the tool result by an assistant turn.
 *
 * The separator matters: some OpenAI-compatible gateways classify a user image
 * directly adjacent to a tool result as an image tool output and reject it.
 * The user-message image channel (the same one user uploads use) is accepted
 * by those gateways.
 */
export async function routeToolImagesAsUserMessages(
  messages: AgentMessage[],
  options: RouteToolImagesOptions,
): Promise<AgentMessage[]> {
  const now = options.now ?? Date.now;
  const routed: AgentMessage[] = [];
  let index = 0;

  while (index < messages.length) {
    if (!isToolResultWithBlocks(messages[index])) {
      routed.push(messages[index]);
      index += 1;
      continue;
    }

    const run: ToolResultLike[] = [];
    while (index < messages.length && isToolResultWithBlocks(messages[index])) {
      run.push(messages[index] as ToolResultLike);
      index += 1;
    }

    const containsImage = run.some((message) =>
      message.content.some((block) => block.type === "image"),
    );
    if (!containsImage) {
      routed.push(...run);
      continue;
    }

    const images: ImageContent[] = [];
    const strippedRun: AgentMessage[] = [];

    for (const message of run) {
      const keptBlocks: ContentBlock[] = [];
      for (const block of message.content) {
        if (block.type === "image") {
          if (typeof block.data === "string" && typeof block.mimeType === "string") {
            images.push(await transcodeIfOversized(
              { type: "image", data: block.data, mimeType: block.mimeType },
              options,
            ));
          }
          continue;
        }
        keptBlocks.push(block);
      }
      const content = keptBlocks.length > 0
        ? keptBlocks
        : [{ type: "text", text: "(see attached image)" }];
      strippedRun.push({ ...message, content } as AgentMessage);
    }

    routed.push(...strippedRun);
    if (images.length === 0) continue;

    const assistant: AssistantMessage = {
      role: "assistant",
      content: [{ type: "text", text: "I have processed the tool results." }],
      api: options.api,
      provider: options.provider,
      model: options.model,
      usage: ZERO_USAGE,
      stopReason: "stop",
      timestamp: now(),
    };
    const user: UserMessage = {
      role: "user",
      content: [
        { type: "text", text: "Attached image(s) from tool result:" },
        ...images,
      ],
      timestamp: now(),
    };
    routed.push(assistant, user);
  }

  return routed;
}