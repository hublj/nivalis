import assert from "node:assert/strict";
import { createServer } from "node:http";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const {
  createTtsService,
  speechText,
  splitForSpeech,
} = await import("../electron/main/services/tts-service.ts");
const {
  DEFAULT_TTS_SETTINGS,
  normalizeTtsEndpoints,
  normalizeTtsSettings,
  ttsEndpointSecretRef,
} = await import("@xueer/shared");

test("speechText strips Markdown and code before speaking", () => {
  const text = speechText([
    "## 标题",
    "```bash",
    "echo should-not-be-read",
    "```",
    "**你好**，看 [链接](https://example.com/a) 和 `行内代码` 😀",
  ].join("\n"));
  assert.match(text, /标题/);
  assert.match(text, /你好/);
  assert.match(text, /行内代码/);
  assert.doesNotMatch(text, /echo/);
  assert.doesNotMatch(text, /https?:\/\//);
  assert.doesNotMatch(text, /\*\*/);
  assert.doesNotMatch(text, /😀/u);
});

test("splitForSpeech keeps chunks under the limit and preserves the words", () => {
  const input = "第一句话。第二句话比较长一些！第三句话？第四句话；第五句话。";
  const chunks = splitForSpeech(input, 12);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(chunk.length <= 12, chunk);
  assert.equal(chunks.join(""), input);
});

test("tts settings normalize endpoints, bounds, and legacy engine names", () => {
  const endpoints = normalizeTtsEndpoints([
    { id: "local", label: "本地语音", protocol: "openai-speech", baseUrl: "http://127.0.0.1:8880/v1", voice: "zh-CN-XiaoxiaoNeural", needsKey: false },
    { id: "bad url", protocol: "openai-speech", baseUrl: "ftp://nope" },
  ]);
  assert.deepEqual(endpoints.map((entry) => entry.id), ["local", "mimo", "dashscope", "volc"]);
  assert.equal(endpoints[0].needsKey, false);
  const normalized = normalizeTtsSettings(
    { engine: "openai-speech", endpointId: "local", rate: 500, pitch: -51, autoRead: "yes" },
    DEFAULT_TTS_SETTINGS,
    endpoints,
  );
  assert.equal(normalized.engine, "endpoint");
  assert.equal(normalized.endpointId, "local");
  assert.equal(normalized.rate, DEFAULT_TTS_SETTINGS.rate);
  assert.equal(normalized.pitch, DEFAULT_TTS_SETTINGS.pitch);
  assert.equal(normalized.autoRead, false);
});

test("an OpenAI-compatible endpoint is spoken with its stored key and payload", async (t) => {
  const requests = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk.toString("utf8");
    requests.push({ url: request.url, headers: request.headers, body: JSON.parse(body) });
    response.setHeader("Content-Type", "audio/mpeg");
    response.end(Buffer.from("ID3fixture-mp3"));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const endpoint = {
    id: "local",
    label: "本地语音",
    protocol: "openai-speech",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    voice: "alloy",
    model: "tts-1",
    voices: [],
    models: [],
    needsKey: true,
    builtin: false,
  };
  const settings = {
    ttsEndpoints: [endpoint],
    tts: { ...DEFAULT_TTS_SETTINGS, engine: "endpoint", endpointId: "local", rate: 20 },
  };
  const stored = new Map([[ttsEndpointSecretRef("local"), JSON.stringify({ apiKey: "fixture-key" })]]);
  const host = {
    call: async (method, params) => {
      if (method === "settings.get") return structuredClone(settings);
      if (method === "secrets.getForRuntime") return { value: stored.get(params.secretRef) };
      if (method === "secrets.set") {
        stored.set(params.secretRef, params.value);
        return { ok: true };
      }
      if (method === "secrets.delete") {
        stored.delete(params.secretRef);
        return { ok: true };
      }
      throw new Error(`unexpected host call ${method}`);
    },
  };
  const tts = createTtsService({ getHost: () => host });
  assert.deepEqual(await tts.keyPresence(), { mimo: [], dashscope: [], volc: [], local: ["apiKey"] });
  const result = await tts.speak("**你好**\n\n```js\nignored()\n```");
  assert.equal(result.mime, "audio/mpeg");
  assert.equal(Buffer.from(result.audio, "base64").toString(), "ID3fixture-mp3");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/v1/audio/speech");
  assert.equal(requests[0].headers.authorization, "Bearer fixture-key");
  assert.equal(requests[0].body.model, "tts-1");
  assert.equal(requests[0].body.voice, "alloy");
  assert.match(requests[0].body.input, /你好/);
  assert.equal(requests[0].body.speed, 1.2);

  const saved = await tts.setKey({ endpointId: "local", values: { apiKey: "second-key" } });
  assert.equal(saved.hasKey, true);
  assert.equal(JSON.parse(stored.get(ttsEndpointSecretRef("local"))).apiKey, "second-key");
  await assert.rejects(
    () => tts.setKey({ endpointId: "local", values: { apiKey: "密钥" } }),
    /non-ASCII/,
  );
  await assert.rejects(
    () => tts.setKey({ endpointId: "local", values: { unknown: "x" } }),
    /Unknown speech credential field/,
  );
});