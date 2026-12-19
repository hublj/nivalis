import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { createImageGenerationTool } = await import(
  "../electron/main/services/image-generation-service.ts"
);
const {
  fetchImageProviderModels,
  imageProviderModelsUrl,
  parseImageProviderModelsPayload,
} = await import("../electron/main/services/image-provider-models.ts");
const { registerImageProviderIpc } = await import(
  "../electron/main/ipc/image-provider-ipc.ts"
);
const { IPC } = await import("@xueer/shared");

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9mQAAAAASUVORK5CYII=",
  "base64",
);

test("a standalone image provider runs generation and JSON-reference edits with its own key", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-image-provider-test-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const requests = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk.toString("utf8");
    requests.push({
      url: request.url,
      body,
      authorization: request.headers.authorization,
      contentType: request.headers["content-type"],
      userAgent: request.headers["user-agent"],
    });
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const settings = {
    defaultModelId: "chat",
    defaultProviderId: "chat-provider",
    imageGeneration: { providerId: "img-sensenova", modelId: "sensenova-u1.5-lite" },
    imageProviders: [
      {
        id: "img-sensenova",
        name: "商汤日日新 SenseNova",
        presetKey: "sensenova",
        protocol: "openai-images-json",
        baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
        models: ["sensenova-u1.5-lite"],
      },
    ],
  };
  const secretRefs = [];
  const host = {
    call: async (method, params) => {
      if (method === "settings.get") return structuredClone(settings);
      if (method === "secrets.getForRuntime") {
        secretRefs.push(params.secretRef);
        return { value: "fixture-key" };
      }
      // The binding is owned entirely by the standalone provider row; chat
      // provider lookups would mean the legacy path was taken by mistake.
      if (method === "providers.get" || method === "providers.getSecret") {
        throw new Error(`unexpected chat provider call: ${method}`);
      }
      if (method === "session.getScratchPath") return { path: join(dataDir, "scratch", "session") };
      if (method === "session.get") return { session: {} };
      throw new Error(method);
    },
  };
  const options = { dataDir, getHost: () => host };
  const call = (args) =>
    createImageGenerationTool(options)({
      sessionId: "session",
      toolCallId: "call",
      args,
      signal: new AbortController().signal,
    });
  const generated = await call({ items: [{ prompt: "cover" }] });
  assert.equal(generated.ok, true, JSON.stringify(generated));
  assert.deepEqual(secretRefs, ["image-provider:img-sensenova"]);
  assert.deepEqual(await readFile(generated.content.results[0].path), png);
  assert.equal(requests[0].url, "/v1/images/generations");
  assert.equal(requests[0].authorization, "Bearer fixture-key");
  assert.equal(requests[0].userAgent, "Xueer/1.0");
  assert.deepEqual(JSON.parse(requests[0].body), {
    model: "sensenova-u1.5-lite",
    prompt: "cover",
    n: 1,
  });

  const edited = await call({
    items: [{ prompt: "make it green", images: [generated.content.results[0].path] }],
  });
  assert.equal(edited.ok, true, JSON.stringify(edited));
  assert.equal(requests[1].url, "/v1/images/edits");
  assert.equal(requests[1].authorization, "Bearer fixture-key");
  const editBody = JSON.parse(requests[1].body);
  assert.equal(editBody.model, "sensenova-u1.5-lite");
  assert.ok(editBody.images[0].image_url.startsWith("data:image/png;base64,"));

  const tuned = await call({
    items: [{
      prompt: "cover",
      params: { watermark: false, size: "1328x1328", model: "override", prompt: "ignored" },
    }],
  });
  assert.equal(tuned.ok, true, JSON.stringify(tuned));
  assert.deepEqual(JSON.parse(requests[2].body), {
    model: "sensenova-u1.5-lite",
    prompt: "cover",
    n: 1,
    watermark: false,
    size: "1328x1328",
  });
});

test("a standalone image provider failure carries the provider's raw error text back to the agent", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-image-provider-error-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain */ }
    response.writeHead(400, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: { code: "InvalidParameter", message: "watermark must be boolean" } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const settings = {
    defaultModelId: "chat",
    defaultProviderId: "chat-provider",
    imageGeneration: { providerId: "img-sensenova", modelId: "sensenova-u1.5-lite" },
    imageProviders: [{
      id: "img-sensenova",
      name: "商汤日日新 SenseNova",
      protocol: "openai-images-json",
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      models: ["sensenova-u1.5-lite"],
    }],
  };
  const host = {
    call: async (method) => {
      if (method === "settings.get") return structuredClone(settings);
      if (method === "secrets.getForRuntime") return { value: "fixture-key" };
      if (method === "session.getScratchPath") return { path: join(dataDir, "scratch", "session") };
      if (method === "session.get") return { session: {} };
      throw new Error(method);
    },
  };
  const result = await createImageGenerationTool({ dataDir, getHost: () => host })({
    sessionId: "session",
    toolCallId: "call",
    args: { items: [{ prompt: "cover", params: { watermark: "yes" } }] },
    signal: new AbortController().signal,
  });
  assert.equal(result.ok, false);
  assert.equal(result.isError, true);
  const failed = result.content.results[0];
  assert.equal(failed.status, "failed");
  assert.equal(failed.errorCode, "IMAGE_HTTP_400");
  assert.match(failed.errorMessage, /InvalidParameter/);
  assert.match(failed.errorMessage, /watermark must be boolean/);
});

test("image provider model discovery builds the URL, parses responses and reports HTTP failures", async (t) => {
  assert.equal(
    imageProviderModelsUrl("https://token.sensenova.cn/v1/"),
    "https://token.sensenova.cn/v1/models",
  );
  assert.equal(imageProviderModelsUrl("ftp://token.sensenova.cn/v1"), null);
  assert.equal(imageProviderModelsUrl("https://user:pass@token.sensenova.cn/v1"), null);
  assert.deepEqual(parseImageProviderModelsPayload({ data: [{ id: "b" }, { id: "a" }, { id: "a" }] }), ["a", "b"]);
  assert.deepEqual(parseImageProviderModelsPayload({ models: [{ id: "m1" }, "m2"] }), ["m1", "m2"]);
  assert.deepEqual(parseImageProviderModelsPayload({ data: "none" }), []);

  const server = createServer((request, response) => {
    if (request.headers.authorization !== "Bearer good-key") {
      response.statusCode = 401;
      response.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: [{ id: "sensenova-u1.5-lite" }, { id: "sensenova-u1-fast" }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;

  assert.deepEqual(
    await fetchImageProviderModels({ baseUrl, apiKey: "good-key" }),
    { models: ["sensenova-u1-fast", "sensenova-u1.5-lite"] },
  );
  assert.deepEqual(
    await fetchImageProviderModels({ baseUrl, apiKey: "bad-key" }),
    { models: [], error: "http_401" },
  );
  assert.deepEqual(await fetchImageProviderModels({ baseUrl: "not a url" }), {
    models: [],
    error: "invalid_base_url",
  });
});

test("image provider IPC stores keys in the host SecretStore and fetches models with the saved key", async (t) => {
  const server = createServer((request, response) => {
    if (request.headers.authorization !== "Bearer saved-key") {
      response.statusCode = 401;
      response.end("{}");
      return;
    }
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: [{ id: "sensenova-u1.5-lite" }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const handlers = new Map();
  const registrar = {
    handle: (channel, handler) => handlers.set(channel, handler),
  };
  const secrets = new Map();
  const calls = [];
  const settings = {
    imageProviders: [
      {
        id: "img-sensenova",
        name: "SenseNova",
        protocol: "openai-images-json",
        baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
        models: ["sensenova-u1.5-lite"],
      },
    ],
  };
  const host = {
    call: async (method, params) => {
      calls.push({ method, params });
      if (method === "settings.get") return structuredClone(settings);
      if (method === "secrets.set") {
        secrets.set(params.secretRef, params.value);
        return { ok: true };
      }
      if (method === "secrets.delete") {
        secrets.delete(params.secretRef);
        return { ok: true };
      }
      if (method === "secrets.has") return { has: secrets.has(params.secretRef) };
      if (method === "secrets.getForRuntime") return { value: secrets.get(params.secretRef) };
      throw new Error(method);
    },
  };
  registerImageProviderIpc({ registrar, getHost: () => host });
  const invoke = (channel, input) => handlers.get(channel)(input);

  const saved = await invoke(IPC.invoke.imageProvidersSetSecret, {
    id: "img-sensenova",
    secretValue: "saved-key",
  });
  assert.deepEqual(saved, { hasSecret: true });
  assert.ok(secrets.has("image-provider:img-sensenova"));

  const fetched = await invoke(IPC.invoke.imageProvidersFetchModels, {
    providerId: "img-sensenova",
  });
  assert.deepEqual(fetched, { models: ["sensenova-u1.5-lite"] });

  const status = await invoke(IPC.invoke.imageProvidersSecretStatus, {
    ids: ["img-sensenova", "missing"],
  });
  assert.deepEqual(status, { hasSecrets: { "img-sensenova": true, missing: false } });

  const cleared = await invoke(IPC.invoke.imageProvidersSetSecret, {
    id: "img-sensenova",
    secretValue: "  ",
  });
  assert.deepEqual(cleared, { hasSecret: false });
  assert.equal(secrets.has("image-provider:img-sensenova"), false);
});