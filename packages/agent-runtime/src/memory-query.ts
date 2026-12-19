/**
 * The retrieval query for one turn.
 *
 * A user turn is often a fragment — "继续", "那这个呢", "帮我看下" — whose own
 * words carry no signal at all. The topic lives in the previous turns, so the
 * query is the current text plus the last `window` user messages. Only the
 * keyword search consumes it: nothing here reaches the system prompt, so the
 * cached prefix is untouched.
 */

export type RetrievalMessage = { role?: string; content?: unknown };

/** Injected memory blocks ride the user messages and must not become query text. */
const RECALL_BLOCK = /<memory-recall[\s\S]*?<\/memory-recall>/g;

/** Kept below the host's own 2000-char query cap, with room for the window. */
export const RETRIEVAL_QUERY_MAX_CHARS = 4000;

export const RETRIEVAL_WINDOW_TURNS = 2;

export function stripRecallBlocks(text: string): string {
  return text.replace(RECALL_BLOCK, " ").replace(/\s+/g, " ").trim();
}

function messageText(message: RetrievalMessage): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  let text = "";
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const record = block as { text?: unknown; thinking?: unknown };
    if (typeof record.text === "string") text += record.text;
    else if (typeof record.thinking === "string") text += record.thinking;
  }
  return text;
}

/**
 * Current turn plus the last `window` user messages, oldest first.
 *
 * The tail is kept when the result is over the cap: the most recent context is
 * what the turn is actually about.
 */
export function buildRetrievalQuery(
  messages: readonly RetrievalMessage[],
  current: string,
  window: number = RETRIEVAL_WINDOW_TURNS,
): string {
  const recent: string[] = [];
  for (let index = messages.length - 1; index >= 0 && recent.length < window; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    const text = stripRecallBlocks(messageText(message));
    if (text) recent.push(text);
  }
  recent.reverse();
  const joined = [...recent, stripRecallBlocks(current)]
    .filter((part) => part.length > 0)
    .join(" ")
    .trim();
  if (joined.length <= RETRIEVAL_QUERY_MAX_CHARS) return joined;
  return joined.slice(joined.length - RETRIEVAL_QUERY_MAX_CHARS);
}
