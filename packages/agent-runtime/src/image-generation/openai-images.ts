import type { AssistantImages, ImagesOptions, ProviderImages } from "@earendil-works/pi-ai";
import {
  boundedBytes, downloadGeneratedImage, generatedImageType, imageError, MAX_IMAGE_BYTES,
  type ImageDownloadOptions,
} from "./download.js";

/** Private wire API, not a provider identity or a second model catalog. */
export const OPENAI_IMAGES_API = "xueer-openai-images";

/** ImagesOptions.metadata key carrying the validated free-form provider params. */
export const IMAGE_PROVIDER_PARAMS_METADATA_KEY = "xueer.imageProviderParams";

function providerParams(options: ImagesOptions | undefined): Record<string, unknown> {
  const raw = options?.metadata?.[IMAGE_PROVIDER_PARAMS_METADATA_KEY];
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function formFieldValue(value: unknown): string {
  return typeof value === "string"
    ? value
    : value !== null && typeof value === "object"
      ? JSON.stringify(value)
      : String(value);
}

/** Defaults → caller params → runtime-owned fields, so params may override defaults but never identity/input. */
function jsonBody(
  defaults: Record<string, unknown>,
  params: Record<string, unknown>,
  owned: Record<string, unknown>,
): string {
  return JSON.stringify({ ...defaults, ...params, ...owned });
}

export function imageGenerationUrl(baseUrl: string, edit = false): string {
  const url = new URL(baseUrl);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw imageError("IMAGE_INVALID_ENDPOINT");
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = `${path || "/v1"}/images/${edit ? "edits" : "generations"}`;
  return url.href;
}

/**
 * The Codex image routes sit under the vendor's Codex prefix, beside its chat
 * routes: a provider stored as `https://chatgpt.com/backend-api` serves images
 * at `.../backend-api/codex/images/...`. Already-prefixed base URLs are kept.
 */
export function codexImagesBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return /\/codex$/i.test(trimmed) ? trimmed : `${trimmed}/codex`;
}

/**
 * How the images endpoint encodes its request.
 *
 * `multipart` is the OpenAI Images API: a form for edits, JSON for generation.
 * `codex-json` is the Codex backend: JSON for both, input images as data URLs.
 * `json-refs` is the OpenAI Images JSON variant: generation is unchanged, edits
 * send `images: [{image_url}]` data URLs instead of multipart files.
 * `siliconflow` keeps one generation-only JSON route and sends the size as
 * `image_size`; edits carry `images: [{url}]` in the same body.
 */
export type ImageRequestTransport = "multipart" | "codex-json" | "json-refs" | "siliconflow";

export function safeImageError(error: unknown): string {
  return error && typeof error === "object" && "errorCode" in error &&
    typeof error.errorCode === "string" && /^IMAGE_[A-Z0-9_]+$/.test(error.errorCode)
    ? error.errorCode : "IMAGE_REQUEST_FAILED";
}

/** Only the generations/edits protocol missing from Pi; auth and dispatch belong to Models. */
export function openAIImagesAdapter(
  downloadOptions: ImageDownloadOptions = {},
  transport: ImageRequestTransport = "multipart",
): ProviderImages {
  return {
    async generateImages(model, context, options) {
      const result: AssistantImages = {
        api: model.api, provider: model.provider, model: model.id,
        output: [], stopReason: "stop", timestamp: Date.now(),
      };
      try {
        const signal = options?.signal ?? new AbortController().signal;
        signal.throwIfAborted();
        const headers = new Headers(model.headers);
        if (options?.apiKey) headers.set("Authorization", `Bearer ${options.apiKey}`);
        for (const [name, value] of Object.entries(options?.headers ?? {})) {
          if (value === null) headers.delete(name);
          else headers.set(name, value);
        }
        const prompt = context.input.filter(item => item.type === "text").map(item => item.text).join("\n");
        const images = context.input.filter(item => item.type === "image");
        const params = providerParams(options);
        const responseFormat = /^dall-e-[23]$/i.test(model.id) ? "b64_json" : undefined;
        let body: BodyInit;
        let edit = images.length > 0;
        if (transport === "codex-json") {
          // The shape the Codex client sends: one JSON body for generation and
          // editing alike, input images inline as data URLs, size at the
          // backend's own auto default.
          headers.set("Content-Type", "application/json");
          body = jsonBody({ size: "auto" }, params, {
            model: model.id,
            prompt,
            ...(images.length
              ? { images: images.map((image) => ({ image_url: inputImageDataUrl(image.data) })) }
              : {}),
          });
        } else if (transport === "json-refs") {
          // OpenAI Images over JSON on both routes: edits take the reference
          // images inline as data URLs rather than multipart uploads.
          headers.set("Content-Type", "application/json");
          body = jsonBody({ n: 1 }, params, {
            model: model.id,
            prompt,
            ...(images.length
              ? { images: images.map((image) => ({ image_url: inputImageDataUrl(image.data) })) }
              : {}),
          });
        } else if (transport === "siliconflow") {
          // One generation route serves edits too; the reference images ride
          // in the same body and the size field is named image_size.
          headers.set("Content-Type", "application/json");
          edit = false;
          body = jsonBody({ image_size: "1024x1024" }, params, {
            model: model.id,
            prompt,
            ...(images.length
              ? { images: images.map((image) => ({ url: inputImageDataUrl(image.data) })) }
              : {}),
          });
        } else if (images.length) {
          const form = new FormData();
          const fields: Record<string, unknown> = {
            n: 1,
            ...(responseFormat ? { response_format: responseFormat } : {}),
            ...params,
            model: model.id,
            prompt,
          };
          // Reference uploads are owned by the runtime, not by numeric/text params.
          delete fields.image;
          delete fields["image[]"];
          for (const [key, value] of Object.entries(fields)) {
            if (value === undefined) continue;
            form.append(key, formFieldValue(value));
          }
          images.forEach((image, index) => {
            const bytes = decodeImageBase64(image.data);
            const type = generatedImageType(bytes);
            form.append(images.length === 1 ? "image" : "image[]",
              new Blob([new Uint8Array(bytes)], { type: type.mimeType }), `input-${index}.${type.extension}`);
          });
          headers.delete("Content-Type");
          body = form;
        } else {
          headers.set("Content-Type", "application/json");
          body = jsonBody(
            { n: 1, ...(responseFormat ? { response_format: responseFormat } : {}) },
            params,
            { model: model.id, prompt },
          );
        }
        const response = await (options?.fetch ?? fetch)(imageGenerationUrl(model.baseUrl, edit), {
          method: "POST", headers, redirect: "error", signal, body,
        });
        await options?.onResponse?.({ status: response.status, headers: Object.fromEntries(response.headers) }, model);
        if (!response.ok) {
          await response.body?.cancel();
          throw imageError(response.status === 401 || response.status === 403 ? "IMAGE_AUTH_FAILED" : `IMAGE_HTTP_${response.status}`);
        }
        // A response may contain several images. Bound the entire JSON as well as every image.
        const raw = await boundedBytes(response, Math.ceil(MAX_IMAGE_BYTES * 4 / 3) * 10 + 65536);
        let payload: unknown;
        try { payload = JSON.parse(Buffer.from(raw).toString("utf8")); }
        catch { throw imageError("IMAGE_INVALID_RESPONSE"); }
        const reported = (payload as { usage?: Record<string, unknown> })?.usage;
        if (reported) {
          const count = (key: string): number => typeof reported[key] === "number" && Number.isFinite(reported[key]) ? Math.max(0, Math.round(reported[key])) : 0;
          const input = count("input_tokens") || count("prompt_tokens");
          const output = count("output_tokens") || count("completion_tokens");
          if (input || output || count("total_tokens")) result.usage = {
            input, output, cacheRead: 0, cacheWrite: 0, totalTokens: count("total_tokens") || input + output,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          };
        }
        const payloadRecord = payload as { data?: unknown; images?: unknown } | null;
        // OpenAI-compatible services answer under `data`; SiliconFlow answers
        // the same objects under `images`.
        const data = payloadRecord?.data ?? payloadRecord?.images;
        if (!Array.isArray(data) || !data.length || data.length > 10) throw imageError("IMAGE_INVALID_RESPONSE");
        for (const item of data) {
          if (!item || typeof item !== "object") throw imageError("IMAGE_INVALID_RESPONSE");
          if (typeof item.revised_prompt === "string") result.output.push({ type: "text", text: item.revised_prompt });
          let bytes: Uint8Array;
          if (typeof item.b64_json === "string") bytes = decodeImageBase64(item.b64_json);
          else if (typeof item.url === "string") bytes = await downloadGeneratedImage(item.url, signal, {
            ...downloadOptions, fetchImpl: downloadOptions.fetchImpl ?? options?.fetch,
          });
          else throw imageError("IMAGE_INVALID_RESPONSE");
          const type = generatedImageType(bytes);
          result.output.push({ type: "image", data: Buffer.from(bytes).toString("base64"), mimeType: type.mimeType });
        }
      } catch (error) {
        result.stopReason = options?.signal?.aborted ? "aborted" : "error";
        result.errorMessage = safeImageError(error);
      }
      return result;
    },
  };
}

export function decodeImageBase64(data: string): Uint8Array {
  if (data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) throw imageError("IMAGE_TOO_LARGE");
  // Whole quanta of the standard alphabet with at most two trailing `=`. The
  // length check stands in for a repeated 4-char group, which V8 matches
  // recursively and overflows the stack on multi-megabyte images (#2128).
  if (!data.length || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data))
    throw imageError("IMAGE_INVALID_RESPONSE");
  return Buffer.from(data, "base64");
}

/** Inline data URL for one input image, the form the Codex edit route takes. */
function inputImageDataUrl(data: string): string {
  const bytes = decodeImageBase64(data);
  const type = generatedImageType(bytes);
  return `data:${type.mimeType};base64,${Buffer.from(bytes).toString("base64")}`;
}
