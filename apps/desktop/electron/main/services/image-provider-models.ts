/**
 * Model discovery for standalone image providers: one authenticated GET
 * `{baseUrl}/models` against the provider's own endpoint. Every shipped preset
 * (and most OpenAI-compatible relays) answer with `{data: [{id}]}`; a couple
 * of vendors answer `{models: [...]}`. Anything else is reported as empty.
 */
export const MAX_IMAGE_PROVIDER_MODEL_LIST = 1000;
export const IMAGE_PROVIDER_MODELS_TIMEOUT_MS = 15_000;
const MODELS_RESPONSE_LIMIT_CHARS = 2 * 1024 * 1024;

export type ImageProviderModelsResult = { models: string[]; error?: string };

/** Build the models URL from a provider base URL; null when the base URL is unusable. */
export function imageProviderModelsUrl(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/models`;
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

/** Read model ids from an OpenAI-style `{data:[{id}]}` or `{models:[...]}` payload. */
export function parseImageProviderModelsPayload(payload: unknown): string[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const record = payload as { data?: unknown; models?: unknown };
  const entries = Array.isArray(record.data)
    ? record.data
    : Array.isArray(record.models)
      ? record.models
      : [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const raw = typeof entry === "string"
      ? entry
      : entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string"
        ? (entry as { id: string }).id
        : "";
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= MAX_IMAGE_PROVIDER_MODEL_LIST) break;
  }
  return ids.sort((left, right) => left.localeCompare(right));
}

export async function fetchImageProviderModels(input: {
  baseUrl: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}): Promise<ImageProviderModelsResult> {
  const url = imageProviderModelsUrl(input.baseUrl);
  if (!url) return { models: [], error: "invalid_base_url" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IMAGE_PROVIDER_MODELS_TIMEOUT_MS);
  try {
    const apiKey = input.apiKey?.trim();
    const response = await (input.fetchImpl ?? fetch)(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok) return { models: [], error: `http_${response.status}` };
    const text = await response.text();
    if (text.length > MODELS_RESPONSE_LIMIT_CHARS) return { models: [], error: "response_too_large" };
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return { models: [], error: "invalid_response" };
    }
    const models = parseImageProviderModelsPayload(payload);
    return models.length ? { models } : { models: [], error: "empty" };
  } catch (error) {
    const aborted = error instanceof Error && error.name === "AbortError";
    return { models: [], error: aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
}