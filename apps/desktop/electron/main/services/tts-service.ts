import { randomUUID } from "node:crypto";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import {
  DEFAULT_TTS_SETTINGS,
  EDGE_VOICES,
  localeForVoice,
  normalizeTtsEndpoints,
  normalizeTtsSettings,
  ttsCredentialFields,
  ttsEndpointSecretRef,
  type AppSettings,
  type TtsEndpoint,
  type TtsKeyPresence,
  type TtsSettings,
  type TtsSpeechResult,
  type TtsVoiceOption,
} from "@xueer/shared";
import type { HostProcess } from "../host-process";

const ENDPOINT_TIMEOUT_MS = 60_000;
/** Volcengine's V1 cluster for the standard voice library. */
const VOLC_CLUSTER = "volcano_tts";
/** OpenAI's speed field is a multiplier; the slider is a percentage. */
const SPEED_MIN = 0.25;
const SPEED_MAX = 4;
/** Upper bound on one spoken reply; longer replies are cut rather than queued forever. */
const MAX_SPEECH_CHARS = 12_000;
/** One synthesis request stays small so a long reply cannot blow the service deadline. */
const CHUNK_CHARS = 500;

export type TtsService = {
  speak(rawText: string): Promise<TtsSpeechResult>;
  voices(): Promise<TtsVoiceOption[]>;
  keyPresence(): Promise<TtsKeyPresence>;
  setKey(input: { endpointId: string; values: Record<string, string> }): Promise<{ hasKey: boolean }>;
};

type HostCaller = Pick<HostProcess, "call">;

/** Turn one assistant reply from Markdown into something worth hearing. */
export function speechText(markdown: string): string {
  let text = markdown;
  text = text.replace(/```[\s\S]*?```/g, " ");
  text = text.replace(/~~~[\s\S]*?~~~/g, " ");
  text = text.replace(/`([^`]*)`/g, "$1");
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/https?:\/\/\S+/g, " ");
  text = text.replace(/^#{1,6}\s+/gm, "");
  text = text.replace(/^>\s?/gm, "");
  text = text.replace(/^\s*[-*+]\s+/gm, "");
  text = text.replace(/^\s*\d+[.)]\s+/gm, "");
  text = text.replace(/^\|?[\s:|-]+\|[\s:|-]*$/gm, "");
  text = text.replace(/\|/g, "，");
  text = text.replace(/[*_]{1,3}([^*_\n]+)[*_]{1,3}/g, "$1");
  text = text.replace(/^\s*([-*_])\1{2,}\s*$/gm, "");
  text = text.replace(/<[^>]{1,200}>/g, " ");
  text = text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "");
  text = text
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
  return text.slice(0, MAX_SPEECH_CHARS);
}

/** Splits cleaned text at sentence boundaries so each request stays short. */
export function splitForSpeech(text: string, limit = CHUNK_CHARS): string[] {
  if (!text) return [];
  const sentences = text.split(/(?<=[。！？!?；;…\n])/u).filter((part) => part.trim());
  const chunks: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if (current && current.length + sentence.length > limit) {
      chunks.push(current);
      current = sentence;
    } else {
      current += sentence;
    }
    while (current.length > limit) {
      chunks.push(current.slice(0, limit));
      current = current.slice(limit);
    }
  }
  if (current.trim()) chunks.push(current);
  return chunks;
}

function assertUsableTtsKey(key: string, endpointLabel: string): void {
  for (let index = 0; index < key.length; index += 1) {
    const code = key.charCodeAt(index);
    if (code < 0x20 || code > 0x7e) {
      const hex = code.toString(16).toUpperCase().padStart(4, "0");
      throw new TypeError(
        `The key for ${endpointLabel} contains a non-ASCII character at position ${index + 1} (U+${hex}); paste only the key itself in Settings → Voice`,
      );
    }
  }
}

export function createTtsService(options: {
  getHost: () => HostCaller | null;
  fetchImpl?: typeof fetch;
}): TtsService {
  const { getHost } = options;
  const fetchImpl = options.fetchImpl ?? fetch;

  const hostOrThrow = (): HostCaller => {
    const host = getHost();
    if (!host) throw new Error("host unavailable");
    return host;
  };

  const loadSettings = async (): Promise<AppSettings> => {
    const settings = await hostOrThrow().call<AppSettings>("settings.get");
    return settings;
  };

  const readStoredSecretJson = async (endpointId: string): Promise<Record<string, string>> => {
    try {
      const { value } = await hostOrThrow().call<{ value?: string }>("secrets.getForRuntime", {
        secretRef: ttsEndpointSecretRef(endpointId),
      });
      if (!value) return {};
      const parsed: unknown = JSON.parse(value);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const record = parsed as Record<string, unknown>;
      const values: Record<string, string> = {};
      for (const [key, entry] of Object.entries(record)) {
        if (typeof entry === "string" && entry) values[key] = entry;
      }
      return values;
    } catch {
      return {};
    }
  };

  const readSecrets = async (endpoint: TtsEndpoint): Promise<Record<string, string>> => {
    if (!endpoint.needsKey) return {};
    const fields = ttsCredentialFields(endpoint.protocol);
    const stored = await readStoredSecretJson(endpoint.id);
    const secrets: Record<string, string> = {};
    for (const field of fields) {
      const value = stored[field.key];
      if (typeof value !== "string" || !value.trim()) {
        throw new Error(`语音服务「${endpoint.label}」还缺少${field.label}，在下面那一栏填上再试`);
      }
      secrets[field.key] = value.trim();
    }
    return secrets;
  };

  const speak = async (rawText: string): Promise<TtsSpeechResult> => {
    const started = Date.now();
    const text = speechText(rawText);
    if (!text) throw new Error("这条回复里没有可朗读的文字");
    const settings = await loadSettings();
    const endpoints = normalizeTtsEndpoints(settings.ttsEndpoints);
    const tts = normalizeTtsSettings(settings.tts, DEFAULT_TTS_SETTINGS, endpoints);
    const audio =
      tts.engine === "edge"
        ? await speakEdge(text, tts)
        : await speakEndpoint(text, tts, endpoints);
    if (!audio.length) throw new Error("语音服务没有返回音频");
    return {
      audio: audio.toString("base64"),
      mime: "audio/mpeg",
      bytes: audio.length,
      elapsedMs: Date.now() - started,
    };
  };

  const speakEdge = async (text: string, tts: TtsSettings): Promise<Buffer> => {
    const chunks = splitForSpeech(text);
    const engine = new MsEdgeTTS();
    try {
      await engine.setMetadata(tts.edgeVoice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3, {
        voiceLocale: localeForVoice(tts.edgeVoice),
      });
      const buffers: Buffer[] = [];
      for (const chunk of chunks) buffers.push(await synthesize(engine, chunk, tts));
      return Buffer.concat(buffers);
    } finally {
      engine.close();
    }
  };

  const speakEndpoint = async (text: string, tts: TtsSettings, endpoints: TtsEndpoint[]): Promise<Buffer> => {
    const endpoint = endpoints.find((entry) => entry.id === tts.endpointId);
    if (!endpoint) throw new Error("还没有选择语音服务，请先到设置 → 语音里选一个");
    if (!endpoint.baseUrl) throw new Error(`语音服务「${endpoint.label}」还没有填写地址`);
    if (!endpoint.voice) throw new Error(`语音服务「${endpoint.label}」还没有填写音色`);
    const secrets = await readSecrets(endpoint);
    const buffers: Buffer[] = [];
    for (const chunk of splitForSpeech(text)) {
      buffers.push(await synthesizeEndpoint(endpoint, chunk, tts, secrets));
    }
    return Buffer.concat(buffers);
  };

  const post = (url: string, headers: Record<string, string>, body: unknown): Promise<Response> =>
    fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ENDPOINT_TIMEOUT_MS),
    });

  const expectOk = async (response: Response, endpoint: TtsEndpoint): Promise<void> => {
    if (response.ok) return;
    const detail = await response.text().catch(() => "");
    throw new Error(`${endpoint.label} 返回 ${response.status}：${detail.slice(0, 200) || "没有更多说明"}`);
  };

  const synthesizeEndpoint = (
    endpoint: TtsEndpoint,
    text: string,
    tts: TtsSettings,
    secrets: Record<string, string>,
  ): Promise<Buffer> => {
    switch (endpoint.protocol) {
      case "mimo-chat":
        return speakMimo(endpoint, text, secrets);
      case "dashscope-tts":
        return speakDashScope(endpoint, text, secrets);
      case "volc-tts":
        return speakVolc(endpoint, text, tts, secrets);
      default:
        return speakOpenAi(endpoint, text, tts, secrets);
    }
  };

  const speakOpenAi = async (
    endpoint: TtsEndpoint,
    text: string,
    tts: TtsSettings,
    secrets: Record<string, string>,
  ): Promise<Buffer> => {
    const response = await post(
      `${trimSlash(endpoint.baseUrl)}/audio/speech`,
      {
        "Content-Type": "application/json",
        ...(secrets.apiKey ? { Authorization: `Bearer ${secrets.apiKey}` } : {}),
      },
      {
        ...(endpoint.model ? { model: endpoint.model } : {}),
        input: text,
        voice: endpoint.voice,
        response_format: "mp3",
        speed: Math.min(SPEED_MAX, Math.max(SPEED_MIN, 1 + tts.rate / 100)),
      },
    );
    await expectOk(response, endpoint);
    return Buffer.from(await response.arrayBuffer());
  };

  const speakMimo = async (
    endpoint: TtsEndpoint,
    text: string,
    secrets: Record<string, string>,
  ): Promise<Buffer> => {
    const response = await post(
      `${trimSlash(endpoint.baseUrl)}/chat/completions`,
      { "Content-Type": "application/json", "api-key": secrets.apiKey },
      {
        model: endpoint.model || "mimo-v2.5-tts",
        messages: [
          { role: "user", content: "" },
          { role: "assistant", content: text },
        ],
        audio: { format: "mp3", voice: endpoint.voice },
      },
    );
    await expectOk(response, endpoint);
    const payload = (await response.json()) as { choices?: Array<{ message?: { audio?: { data?: unknown } } }> };
    const data = payload.choices?.[0]?.message?.audio?.data;
    if (typeof data !== "string" || !data) {
      throw new Error(`小米 MiMo 没有返回音频，检查模型「${endpoint.model}」和音色「${endpoint.voice}」是否配对`);
    }
    return Buffer.from(data, "base64");
  };

  const speakDashScope = async (
    endpoint: TtsEndpoint,
    text: string,
    secrets: Record<string, string>,
  ): Promise<Buffer> => {
    const response = await post(
      `${trimSlash(endpoint.baseUrl)}/services/audio/tts/SpeechSynthesizer`,
      { "Content-Type": "application/json", Authorization: `Bearer ${secrets.apiKey}` },
      {
        model: endpoint.model || "cosyvoice-v3-flash",
        input: { text, voice: endpoint.voice, format: "mp3", sample_rate: 24000 },
      },
    );
    await expectOk(response, endpoint);
    const payload = (await response.json()) as { output?: { audio?: { data?: unknown; url?: unknown } } };
    const audio = payload.output?.audio;
    if (typeof audio?.data === "string" && audio.data) return Buffer.from(audio.data, "base64");
    if (typeof audio?.url === "string" && audio.url) {
      const download = await fetchImpl(audio.url, { signal: AbortSignal.timeout(ENDPOINT_TIMEOUT_MS) });
      if (!download.ok) throw new Error(`阿里百炼返回了音频地址，但下载失败（${download.status}）`);
      return Buffer.from(await download.arrayBuffer());
    }
    throw new Error(`阿里百炼没有返回音频，检查模型「${endpoint.model}」和音色「${endpoint.voice}」是否配对`);
  };

  const speakVolc = async (
    endpoint: TtsEndpoint,
    text: string,
    tts: TtsSettings,
    secrets: Record<string, string>,
  ): Promise<Buffer> => {
    const token = secrets.accessToken;
    const response = await post(
      `${trimSlash(endpoint.baseUrl)}/api/v1/tts`,
      // The separator is a semicolon, not a space: that is what their docs show.
      { "Content-Type": "application/json", Authorization: `Bearer;${token}` },
      {
        app: { appid: secrets.appId, token, cluster: VOLC_CLUSTER },
        user: { uid: "xueer" },
        audio: {
          voice_type: endpoint.voice,
          encoding: "mp3",
          speed_ratio: Math.min(3, Math.max(0.2, 1 + tts.rate / 100)),
        },
        request: { reqid: randomUUID(), text, operation: "query" },
      },
    );
    await expectOk(response, endpoint);
    const payload = (await response.json()) as { code?: unknown; message?: unknown; data?: unknown };
    if (payload.code !== 3000) {
      throw new Error(`火山引擎返回 ${String(payload.code ?? "未知错误")}：${String(payload.message ?? "没有更多说明")}`);
    }
    if (typeof payload.data !== "string" || !payload.data) {
      throw new Error("火山引擎没有返回音频，多半是这个音色没有授权");
    }
    return Buffer.from(payload.data, "base64");
  };

  const keyPresence = async (): Promise<TtsKeyPresence> => {
    const settings = await loadSettings();
    const endpoints = normalizeTtsEndpoints(settings.ttsEndpoints);
    const presence: TtsKeyPresence = {};
    for (const endpoint of endpoints) {
      const stored = await readStoredSecretJson(endpoint.id);
      presence[endpoint.id] = ttsCredentialFields(endpoint.protocol)
        .map((field) => field.key)
        .filter((key) => Boolean(stored[key]?.trim()));
    }
    return presence;
  };

  const setKey = async (input: {
    endpointId: string;
    values: Record<string, string>;
  }): Promise<{ hasKey: boolean }> => {
    const host = hostOrThrow();
    const settings = await loadSettings();
    const endpoints = normalizeTtsEndpoints(settings.ttsEndpoints);
    const endpoint = endpoints.find((entry) => entry.id === input.endpointId);
    if (!endpoint) throw new TypeError(`Unknown speech endpoint ${input.endpointId}`);
    const fields = ttsCredentialFields(endpoint.protocol);
    const allowed = new Set(fields.map((field) => field.key));
    const incoming: Record<string, unknown> = input.values && typeof input.values === "object" && !Array.isArray(input.values)
      ? input.values
      : {};
    if (Object.keys(incoming).some((key) => !allowed.has(key))) {
      throw new TypeError("Unknown speech credential field");
    }
    const existing = await readStoredSecretJson(endpoint.id);
    const values: Record<string, string> = {};
    for (const field of fields) {
      const raw = incoming[field.key];
      const typed = typeof raw === "string" ? raw.trim() : "";
      const kept = typed || existing[field.key] || "";
      if (kept) {
        if (kept.length > 2_048) throw new TypeError(`${field.label} is too long`);
        assertUsableTtsKey(kept, `${endpoint.label} ${field.label}`);
        values[field.key] = kept;
      }
    }
    const complete = fields.every((field) => values[field.key]);
    const secretRef = ttsEndpointSecretRef(endpoint.id);
    if (complete) await host.call("secrets.set", { secretRef, value: JSON.stringify(values) });
    else await host.call("secrets.delete", { secretRef });
    return { hasKey: complete };
  };

  const voices = async (): Promise<TtsVoiceOption[]> => [...EDGE_VOICES];

  return { speak, voices, keyPresence, setKey };
}

function trimSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

/** One Edge request; resolves on stream end and never twice. */
function synthesize(engine: MsEdgeTTS, text: string, tts: TtsSettings): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(Buffer.concat(parts));
    };
    let stream: NodeJS.ReadableStream;
    try {
      stream = engine.toStream(text, {
        rate: `${tts.rate >= 0 ? "+" : ""}${tts.rate}%`,
        pitch: `${tts.pitch >= 0 ? "+" : ""}${tts.pitch}Hz`,
      }).audioStream;
    } catch (cause) {
      finish(cause instanceof Error ? cause : new Error(String(cause)));
      return;
    }
    stream.on("data", (chunk: Buffer) => {
      parts.push(Buffer.from(chunk));
    });
    stream.on("end", () => finish());
    stream.on("close", () => finish());
    stream.on("error", (cause: Error) => finish(cause));
  });
}