import { describe, expect, it, vi } from "vitest";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { generateImageBatch } from "./index.js";
import { imageGenerationParameters } from "./tool.js";
import { imageGenerationUrl } from "./openai-images.js";
import { generateTestImage } from "./test-fixture.js";
import { imageGenerationDescription } from "./tool.js";
import {
  publicImageAddress,
  generatedImageType,
  boundedBytes,
  downloadGeneratedImage,
} from "./download.js";
import { imageGenerationItems, imageGenerationPrompts, parseImageGenerationBinding } from "@xueer/shared";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9mQAAAAASUVORK5CYII=";
const endpoint = { baseUrl: "https://example.com", modelId: "image-model", apiKey: "test-only" };
const response = () => Response.json({ data: [{ b64_json: png }] });
const save = async (_image: unknown, index: number) => `/scratch/image-${index}.png`;

describe("image generation", () => {
  it("tells the model that generated images already display, so it does not embed them again", () => {
    // The renderer previews successful results; a Markdown copy shows each image twice.
    expect(imageGenerationDescription).toContain(
      "successful images already display in the conversation, so do not embed them as Markdown images",
    );
    expect(imageGenerationDescription).not.toMatch(/display successful images with Markdown image links/i);
  });
  it("normalizes root/versioned base URLs without doubling the version", () => {
    expect(imageGenerationUrl(endpoint.baseUrl)).toBe("https://example.com/v1/images/generations");
    expect(imageGenerationUrl("https://example.com/gateway/v1/")).toBe(
      "https://example.com/gateway/v1/images/generations",
    );
    expect(() => imageGenerationUrl("https://user:pass@example.com")).toThrow();
  });
  it("validates binding and both batch forms without truncation", () => {
    expect(parseImageGenerationBinding(null)).toBeNull();
    expect(
      imageGenerationPrompts({
        items: [
          { prompt: "a", images: [] },
          { prompt: "b", images: null },
        ],
      }),
    ).toEqual(["a", "b"]);
    expect(() => parseImageGenerationBinding({ modelId: "m" })).toThrow();
    expect(imageGenerationPrompts({ items: [{ prompt: "a", count: 2 }, { prompt: "b" }] })).toEqual(
      ["a", "a", "b"],
    );
    for (const count of [0, 1.5, 11, "2"])
      expect(() => imageGenerationPrompts({ items: [{ prompt: "a", count }] })).toThrow();
    expect(() =>
      imageGenerationPrompts({
        items: [
          { prompt: "a", count: 6 },
          { prompt: "b", count: 5 },
        ],
      }),
    ).toThrow();
  });
  it("validates free-form params and merges top-level with per-item keys", () => {
    expect(
      imageGenerationItems({
        params: { watermark: false, size: "1024x1024" },
        items: [
          { prompt: "a", params: { size: "2K", seed: 7 } },
          { prompt: "b" },
        ],
      }).map((item) => item.params),
    ).toEqual([
      { watermark: false, size: "2K", seed: 7 },
      { watermark: false, size: "1024x1024" },
    ]);
    expect(imageGenerationItems({ items: [{ prompt: "a" }] })[0]).not.toHaveProperty("params");
    for (const params of [[], "watermark=false", 3, true]) {
      expect(() => imageGenerationItems({ items: [{ prompt: "a", params }] })).toThrow(
        expect.objectContaining({ errorCode: "INVALID_ARGUMENT" }),
      );
    }
    expect(() =>
      imageGenerationItems({ params: { huge: "x".repeat(20_000) }, items: [{ prompt: "a" }] }),
    ).toThrow(/params/);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => imageGenerationItems({ items: [{ prompt: "a", params: cyclic }] })).toThrow(
      /params/,
    );
  });
  it("accepts arbitrary provider params in the GenerateImages tool schema", () => {
    const tool = {
      name: "GenerateImages",
      description: "Generate",
      parameters: Type.Object(imageGenerationParameters),
    };
    const call = { type: "toolCall" as const, id: "call_params", name: "GenerateImages" };
    const args = {
      params: { watermark: false },
      items: [{ prompt: "a", params: { size: "1024x1024", seed: 42, nested: { ok: true } } }],
    };
    expect(validateToolArguments(tool, { ...call, arguments: args })).toEqual(args);
    expect(() =>
      validateToolArguments(tool, { ...call, arguments: { items: [{ prompt: "a", params: ["x"] }] } }),
    ).toThrow();
  });
  it("forwards free-form params into JSON bodies without letting them replace runtime fields", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(response());
    await generateImageBatch({
      endpoint,
      input: {
        params: { watermark: false, size: "1024x1024", n: 2 },
        items: [{ prompt: "draw", params: { n: 3, seed: 7, model: "override", prompt: "ignored" } }],
      },
      signal: new AbortController().signal,
      save,
      fetchImpl,
    });
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(body).toEqual({
      model: "image-model",
      prompt: "draw",
      n: 3,
      watermark: false,
      size: "1024x1024",
      seed: 7,
    });
  });
  it("forwards free-form params through every JSON transport and protects reference images", async () => {
    const signal = new AbortController().signal;
    const bytes = Buffer.from(png, "base64");
    const loadImages = async () => [{ bytes, mimeType: "image/png", extension: "png" }];
    const endpointFor = (modelId: string, extra: Record<string, unknown>) => ({ ...endpoint, modelId, ...extra });

    const jsonRefs = vi.fn<typeof fetch>().mockResolvedValue(response());
    await generateImageBatch({
      endpoint: endpointFor("sensenova-u1.5-lite", { protocol: "openai-images-json" }),
      input: { items: [{ prompt: "edit", images: ["in.png"], params: { watermark: false, model: "x", images: [] } }] },
      signal, save, fetchImpl: jsonRefs, loadImages,
    });
    expect(JSON.parse(String(jsonRefs.mock.calls[0][1]?.body))).toEqual({
      model: "sensenova-u1.5-lite",
      prompt: "edit",
      n: 1,
      watermark: false,
      images: [{ image_url: `data:image/png;base64,${png}` }],
    });

    const siliconflow = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ images: [{ b64_json: png }] }));
    await generateImageBatch({
      endpoint: endpointFor("Kwai-Kolors/Kolors", { protocol: "siliconflow-images" }),
      input: { items: [{ prompt: "edit", images: ["in.png"], params: { image_size: "512x512", watermark: false } }] },
      signal, save, fetchImpl: siliconflow, loadImages,
    });
    expect(JSON.parse(String(siliconflow.mock.calls[0][1]?.body))).toEqual({
      model: "Kwai-Kolors/Kolors",
      prompt: "edit",
      image_size: "512x512",
      watermark: false,
      images: [{ url: `data:image/png;base64,${png}` }],
    });

    const codex = vi.fn<typeof fetch>().mockResolvedValue(response());
    await generateImageBatch({
      endpoint: endpointFor("gpt-image-2.5", {
        vendorKey: "openai-codex", authKind: "oauth", resolveAuth: async () => ({ apiKey: "oauth" }),
      }),
      input: { items: [{ prompt: "draw", params: { size: "1536x1024", quality: "high", model: "x" } }] },
      signal, save, fetchImpl: codex,
    });
    expect(JSON.parse(String(codex.mock.calls[0][1]?.body))).toEqual({
      model: "gpt-image-2.5",
      prompt: "draw",
      size: "1536x1024",
      quality: "high",
    });
  });
  it("encodes free-form params as multipart fields and keeps runtime-owned form fields", async () => {
    const bytes = Buffer.from(png, "base64");
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(response());
    await generateImageBatch({
      endpoint,
      input: {
        items: [{
          prompt: "edit",
          images: ["in.png"],
          params: {
            watermark: false, n: 2, quality: "high", background: { type: "transparent" },
            model: "ignored", prompt: "ignored", image: "ignored", "image[]": "ignored",
          },
        }],
      },
      signal: new AbortController().signal,
      save,
      fetchImpl,
      loadImages: async () => [{ bytes, mimeType: "image/png", extension: "png" }],
    });
    const body = fetchImpl.mock.calls[0][1]?.body;
    expect(body).toBeInstanceOf(FormData);
    const form = body as FormData;
    expect(form.get("model")).toBe("image-model");
    expect(form.get("prompt")).toBe("edit");
    expect(form.get("n")).toBe("2");
    expect(form.get("watermark")).toBe("false");
    expect(form.get("quality")).toBe("high");
    expect(form.get("background")).toBe('{"type":"transparent"}');
    expect(form.get("image")).toBeInstanceOf(Blob);
    expect(form.getAll("image[]")).toHaveLength(0);
  });
  it("uses the configured model, key and headers without chat protocol fields", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(response());
    const image = await generateTestImage(
      { ...endpoint, headers: { "X-Test": "custom" } },
      "draw",
      new AbortController().signal,
      fetchImpl,
    );
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://example.com/v1/images/generations");
    expect(JSON.parse(String(init?.body))).toEqual({ model: "image-model", prompt: "draw", n: 1 });
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer test-only");
    expect(new Headers(init?.headers).get("X-Test")).toBe("custom");
    expect(new Headers(init?.headers).get("User-Agent")).toBe("Xueer/1.0");
    expect(init?.redirect).toBe("error");
    expect(image.mimeType).toBe("image/png");
  });
  it("keeps an explicit ASCII User-Agent instead of the default product token", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(response());
    await generateTestImage(
      { ...endpoint, headers: { "User-Agent": "Custom/2.0" } },
      "draw",
      new AbortController().signal,
      fetchImpl,
    );
    expect(new Headers(fetchImpl.mock.calls[0][1]?.headers).get("User-Agent")).toBe("Custom/2.0");
  });
  it("limits concurrency to two and preserves input order through partial failure", async () => {
    const releases: Array<() => void> = [];
    let inFlight = 0;
    let peak = 0;
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      const call = calls++;
      peak = Math.max(peak, ++inFlight);
      await new Promise<void>((resolve) => releases.push(resolve));
      inFlight--;
      return call === 1 ? new Response("failure", { status: 500 }) : response();
    };
    const batch = generateImageBatch({
      input: { items: [{ prompt: "a", count: 3 }] },
      endpoint,
      signal: new AbortController().signal,
      save,
      fetchImpl,
    });
    await vi.waitFor(() => expect(releases.length).toBe(2));
    releases[1]();
    await vi.waitFor(() => expect(releases.length).toBe(3));
    releases[2]();
    releases[0]();
    expect((await batch).map((result) => result.status)).toEqual([
      "succeeded",
      "failed",
      "succeeded",
    ]);
    expect(peak).toBe(2);
    expect(calls).toBe(3);
  });
  it("cancels in-flight requests and never starts queued images", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(
      async (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        }),
    );
    const batch = generateImageBatch({
      input: { items: [{ prompt: "a", count: 5 }] },
      endpoint,
      signal: controller.signal,
      save,
      fetchImpl,
    });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    controller.abort();
    expect((await batch).every((item) => item.status === "cancelled")).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("stops queued work on authentication failure and returns bounded provider error text", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("secret provider payload", { status: 401 }));
    const result = await generateImageBatch({
      input: { items: [{ prompt: "a", count: 5 }] },
      endpoint,
      signal: new AbortController().signal,
      save,
      fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result[0].errorMessage).toBe("secret provider payload");
    expect(result[4].status).toBe("cancelled");
  });
  it("sanitizes, redacts and truncates provider error bodies returned to the agent", async () => {
    const longBody = `bad size Bearer supersecrettoken sk-1234567890abcdef ${"x".repeat(4000)}`;
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(longBody, { status: 400 }));
    const [failed] = await generateImageBatch({
      input: { items: [{ prompt: "a", params: { size: "bad" } }] },
      endpoint,
      signal: new AbortController().signal,
      save,
      fetchImpl,
    });
    expect(failed.errorCode).toBe("IMAGE_HTTP_400");
    expect(failed.errorMessage).toContain("bad size");
    expect(failed.errorMessage).not.toContain("supersecrettoken");
    expect(failed.errorMessage).not.toContain("sk-1234567890abcdef");
    expect(failed.errorMessage!.length).toBeLessThanOrEqual(2001);
    expect(failed.errorMessage!.endsWith("…")).toBe(true);
  });
  it("times out each image without retry", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn<typeof fetch>().mockImplementation(
        async (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("timeout")), {
              once: true,
            });
          }),
      );
      const batch = generateImageBatch({
        input: { items: [{ prompt: "a" }] },
        endpoint,
        signal: new AbortController().signal,
        save,
        fetchImpl,
      });
      await vi.advanceTimersByTimeAsync(180_000);
      expect((await batch)[0].errorCode).toBe("IMAGE_TIMEOUT");
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it("allows private and loopback image addresses but refuses metadata and unnamed classes", async () => {
    for (const address of [
      "127.0.0.1",
      "10.0.0.1",
      "172.16.0.1",
      "192.168.1.5",
      "100.64.0.1",
      "169.254.1.1",
      "::1",
      "::ffff:127.0.0.1",
      "fc00::1",
      "fe80::1",
    ])
      expect(publicImageAddress(address)).toBe(true);
    for (const address of [
      "169.254.169.254",
      "100.100.100.200",
      "fd00:ec2::254",
      "0.0.0.0",
      "::",
      "224.0.0.1",
      "ff02::1",
      "240.0.0.1",
      "192.0.2.1",
      "2002:7f00:1::",
      "2001:db8::1",
      "",
      "not-an-ip",
    ])
      expect(publicImageAddress(address)).toBe(false);
    expect(publicImageAddress("8.8.8.8")).toBe(true);
    expect(() => generatedImageType(Buffer.from("<svg>"))).toThrow("IMAGE_INVALID_CONTENT");
    await expect(boundedBytes(new Response("oversized"), 2)).rejects.toThrow("IMAGE_TOO_LARGE");
  });
  it("accepts plaintext http on any port, keeps metadata and credentials refused", async () => {
    const signal = new AbortController().signal;
    await expect(downloadGeneratedImage("ftp://127.0.0.1:21/image.png", signal)).rejects.toThrow(
      "IMAGE_INVALID_URL",
    );
    await expect(
      downloadGeneratedImage("http://user:pass@127.0.0.1:1/image.png", signal),
    ).rejects.toThrow("IMAGE_INVALID_URL");
    await expect(
      downloadGeneratedImage("http://169.254.169.254/latest/meta-data/", signal),
    ).rejects.toThrow("IMAGE_UNSAFE_URL");

    // A private http URL on a non-443 port clears URL and address validation;
    // the port below is closed, so the failure is the connection itself.
    const error = await downloadGeneratedImage("http://127.0.0.1:1/image.png", signal).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as { errorCode?: string }).errorCode).toBeUndefined();
  });
  it("sends json-refs edits as JSON data URLs on the edits route", async () => {
    const signal = new AbortController().signal;
    const generationFetch = vi.fn<typeof fetch>().mockResolvedValue(response());
    const generated = await generateTestImage(
      {
        baseUrl: "https://token.sensenova.cn/v1",
        modelId: "sensenova-u1.5-lite",
        apiKey: "test-only",
        protocol: "openai-images-json",
      },
      "draw",
      signal,
      generationFetch,
    );
    expect(generated.mimeType).toBe("image/png");
    const [genUrl, genInit] = generationFetch.mock.calls[0];
    expect(genUrl).toBe("https://token.sensenova.cn/v1/images/generations");
    expect(JSON.parse(String(genInit?.body))).toEqual({
      model: "sensenova-u1.5-lite",
      prompt: "draw",
      n: 1,
    });

    const bytes = Buffer.from(png, "base64");
    const editFetch = vi.fn<typeof fetch>().mockResolvedValue(response());
    await generateTestImage(
      {
        baseUrl: "https://token.sensenova.cn/v1",
        modelId: "sensenova-u1.5-lite",
        apiKey: "test-only",
        protocol: "openai-images-json",
      },
      "edit",
      signal,
      editFetch,
      [{ bytes, mimeType: "image/png", extension: "png" }],
    );
    const [editUrl, editInit] = editFetch.mock.calls[0];
    expect(editUrl).toBe("https://token.sensenova.cn/v1/images/edits");
    expect(new Headers(editInit?.headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(String(editInit?.body))).toEqual({
      model: "sensenova-u1.5-lite",
      prompt: "edit",
      n: 1,
      images: [{ image_url: `data:image/png;base64,${png}` }],
    });
  });
  it("keeps siliconflow edits on the generation route and accepts its images response", async () => {
    const signal = new AbortController().signal;
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ images: [{ b64_json: png }] }));
    const bytes = Buffer.from(png, "base64");
    const image = await generateTestImage(
      {
        baseUrl: "https://api.siliconflow.cn/v1",
        modelId: "Kwai-Kolors/Kolors",
        apiKey: "test-only",
        protocol: "siliconflow-images",
      },
      "draw",
      signal,
      fetchImpl,
      [{ bytes, mimeType: "image/png", extension: "png" }],
    );
    expect(image.mimeType).toBe("image/png");
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.siliconflow.cn/v1/images/generations");
    expect(JSON.parse(String(init?.body))).toEqual({
      model: "Kwai-Kolors/Kolors",
      prompt: "draw",
      image_size: "1024x1024",
      images: [{ url: `data:image/png;base64,${png}` }],
    });
  });
});
