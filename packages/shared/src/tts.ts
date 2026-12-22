/**
 * Read-aloud (TTS) settings and wire types.
 *
 * Two engines ship:
 *  - `edge` speaks through Microsoft's Edge Read Aloud service. It needs no
 *    key and no install, which is why it is the default.
 *  - `endpoint` points at one of the configured speech endpoints below.
 *
 * Four protocols exist because providers disagree on the wire shape:
 *  - `openai-speech` — any OpenAI-compatible `/audio/speech` (cloud or a local
 *    server such as a localhost voice stack).
 *  - `mimo-chat` — Xiaomi MiMo rides on `/chat/completions`; the text goes in a
 *    message and the audio comes back as base64 inside the reply.
 *  - `dashscope-tts` — Alibaba answers with a download URL that must be fetched
 *    a second time.
 *  - `volc-tts` — Volcengine wants appid + token and answers with base64.
 *
 * The audio never touches disk: the main process answers with one base64 payload
 * and the renderer plays it from a blob URL.
 */
export const TTS_ENGINES = ["edge", "endpoint"] as const;
export type TtsEngine = (typeof TTS_ENGINES)[number];

export const TTS_PROTOCOLS = ["openai-speech", "mimo-chat", "dashscope-tts", "volc-tts"] as const;
export type TtsProtocol = (typeof TTS_PROTOCOLS)[number];

/** Bounds shared by the validator, the parser, and the settings sliders. */
export const TTS_RATE_RANGE = { min: -50, max: 100 } as const;
export const TTS_PITCH_RANGE = { min: -50, max: 50 } as const;

/** One credential box; Volcengine needs two, everyone else needs one. */
export interface TtsCredentialField {
  key: string;
  label: string;
  placeholder: string;
}

/** Which boxes the settings page shows for a protocol. The same table drives the save handler. */
export function ttsCredentialFields(protocol: TtsProtocol): TtsCredentialField[] {
  if (protocol === "volc-tts") {
    return [
      { key: "appId", label: "APP ID", placeholder: "控制台里的 APP ID" },
      { key: "accessToken", label: "Access Token", placeholder: "和 APP ID 配对的那串" },
    ];
  }
  return [{ key: "apiKey", label: "API Key", placeholder: "粘贴密钥" }];
}

/** One speech endpoint; the presets and the user's own additions share a shape. */
export interface TtsEndpoint {
  /** Stable slug; it also keys the stored secret. */
  id: string;
  label: string;
  protocol: TtsProtocol;
  /** API root, e.g. https://api.xiaomimimo.com/v1. The protocol appends its path. */
  baseUrl: string;
  /** Voice id sent to that endpoint; providers disagree, so free text wins. */
  voice: string;
  /** Model id sent to that endpoint; blank omits the field. */
  model: string;
  /** Suggestions for the voice box; typing something else stays allowed. */
  voices: string[];
  /** Suggestions for the model box. */
  models: string[];
  /** Local servers usually take no key, and asking for one only adds friction. */
  needsKey: boolean;
  /** Shipped presets cannot be deleted, only edited. */
  builtin: boolean;
}

export interface TtsSettings {
  /** Read every finished assistant reply aloud without a click. */
  autoRead: boolean;
  engine: TtsEngine;
  /** Voice id for the built-in Edge engine. */
  edgeVoice: string;
  /** Speaking rate in percent, -50 to +100. */
  rate: number;
  /** Pitch offset in Hz, -50 to +50. */
  pitch: number;
  /** Endpoint used when `engine` is `endpoint`; blank keeps it off. */
  endpointId: string;
}

/** One selectable voice, already labelled for the settings dropdown. */
export interface TtsVoiceOption {
  id: string;
  label: string;
  locale: string;
}

/** Answer to one speak request; the renderer turns `audio` into a blob URL. */
export interface TtsSpeechResult {
  /** Base64 audio payload. Never persisted. */
  audio: string;
  mime: string;
  bytes: number;
  elapsedMs: number;
}

/** What the renderer may know about stored secrets: which boxes are filled. */
export type TtsKeyPresence = Record<string, string[]>;

/** The curated built-in Edge voice list. Unknown ids still pass through. */
export const EDGE_VOICES: TtsVoiceOption[] = [
  { id: "zh-CN-XiaoxiaoNeural", label: "晓晓 · 温柔女声", locale: "zh-CN" },
  { id: "zh-CN-XiaoyiNeural", label: "晓伊 · 活泼女声", locale: "zh-CN" },
  { id: "zh-CN-YunxiNeural", label: "云希 · 年轻男声", locale: "zh-CN" },
  { id: "zh-CN-YunjianNeural", label: "云健 · 浑厚男声", locale: "zh-CN" },
  { id: "zh-CN-YunyangNeural", label: "云扬 · 播音男声", locale: "zh-CN" },
  { id: "zh-CN-YunxiaNeural", label: "云夏 · 少年音", locale: "zh-CN" },
  { id: "zh-CN-liaoning-XiaobeiNeural", label: "晓北 · 东北女声", locale: "zh-CN" },
  { id: "zh-CN-shaanxi-XiaoniNeural", label: "晓妮 · 陕西女声", locale: "zh-CN" },
  { id: "zh-HK-HiuMaanNeural", label: "曉曼 · 粤语女声", locale: "zh-HK" },
  { id: "zh-HK-WanLungNeural", label: "雲龍 · 粤语男声", locale: "zh-HK" },
  { id: "zh-TW-HsiaoChenNeural", label: "曉臻 · 台湾女声", locale: "zh-TW" },
  { id: "zh-TW-YunJheNeural", label: "雲哲 · 台湾男声", locale: "zh-TW" },
  { id: "en-US-AriaNeural", label: "Aria · 美式女声", locale: "en-US" },
  { id: "en-US-GuyNeural", label: "Guy · 美式男声", locale: "en-US" },
  { id: "en-US-JennyNeural", label: "Jenny · 美式女声", locale: "en-US" },
  { id: "en-GB-SoniaNeural", label: "Sonia · 英式女声", locale: "en-GB" },
  { id: "ja-JP-NanamiNeural", label: "七海 · 日语女声", locale: "ja-JP" },
  { id: "ja-JP-KeitaNeural", label: "圭太 · 日语男声", locale: "ja-JP" },
];

/** Voice id → locale, used to tag the SSML root language. */
export function localeForVoice(voice: string): string {
  return EDGE_VOICES.find((entry) => entry.id === voice)?.locale ?? "zh-CN";
}

export const DEFAULT_TTS_SETTINGS: TtsSettings = {
  autoRead: false,
  engine: "edge",
  edgeVoice: "zh-CN-XiaoxiaoNeural",
  rate: 0,
  pitch: 0,
  endpointId: "",
};

/**
 * The three providers worth shipping as presets, each with the protocol its
 * official docs describe. Voices and models are suggestions only.
 */
export const BUILTIN_TTS_ENDPOINTS: TtsEndpoint[] = [
  {
    id: "mimo",
    label: "小米 MiMo",
    protocol: "mimo-chat",
    baseUrl: "https://api.xiaomimimo.com/v1",
    voice: "冰糖",
    model: "mimo-v2.5-tts",
    voices: ["mimo_default", "冰糖", "茉莉", "苏打", "白桦", "Mia", "Chloe", "Milo", "Dean"],
    models: ["mimo-v2.5-tts", "mimo-v2.5-tts-voicedesign", "mimo-v2.5-tts-voiceclone"],
    needsKey: true,
    builtin: true,
  },
  {
    id: "dashscope",
    label: "阿里百炼 CosyVoice",
    protocol: "dashscope-tts",
    baseUrl: "https://dashscope.aliyuncs.com/api/v1",
    voice: "longanyang",
    model: "cosyvoice-v3-flash",
    voices: [
      "longanyang", "longxiaochun", "longxiaoxia", "longxiaocheng", "longxiaobai",
      "longlaotie", "longshu", "longshuo", "longjing", "longmiao",
      "longyue", "longyuan", "longfei", "longtong", "longxiang",
    ],
    models: ["cosyvoice-v3-flash", "cosyvoice-v3-plus", "cosyvoice-v2"],
    needsKey: true,
    builtin: true,
  },
  {
    id: "volc",
    label: "火山引擎（豆包语音）",
    protocol: "volc-tts",
    baseUrl: "https://openspeech.bytedance.com",
    voice: "BV001_streaming",
    model: "",
    voices: [
      "BV001_streaming", "BV002_streaming", "BV700_streaming",
      "zh_female_wanwanxiaohe_moon_bigtts", "zh_male_M392_conversation_wvae_bigtts",
    ],
    models: [],
    needsKey: true,
    builtin: true,
  },
];

/** SecretStore reference for one speech endpoint's credential JSON. */
export function ttsEndpointSecretRef(id: string): string {
  return `secret:tts:${id}`;
}

const TTS_ENDPOINT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function boundedInt(input: unknown, min: number, max: number, fallback: number): number {
  return typeof input === "number" && Number.isInteger(input) && input >= min && input <= max
    ? input
    : fallback;
}

function suggestionList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const list: string[] = [];
  for (const entry of value.slice(0, max)) {
    if (typeof entry !== "string") continue;
    const text = entry.trim().slice(0, 120);
    if (text && !list.includes(text)) list.push(text);
  }
  return list;
}

/** Normalize stored endpoint metadata; presets always come back. */
export function normalizeTtsEndpoints(value: unknown, fallback: TtsEndpoint[] = BUILTIN_TTS_ENDPOINTS): TtsEndpoint[] {
  const endpoints: TtsEndpoint[] = [];
  if (Array.isArray(value)) {
    const seen = new Set<string>();
    for (const entry of value.slice(0, 16)) {
      if (!isRecord(entry)) continue;
      const id = typeof entry.id === "string" ? entry.id : "";
      if (!TTS_ENDPOINT_ID.test(id) || seen.has(id)) continue;
      const baseUrl = typeof entry.baseUrl === "string" ? entry.baseUrl.trim() : "";
      if (baseUrl.length > 2_048) continue;
      if (baseUrl) {
        try {
          const url = new URL(baseUrl);
          if (url.protocol !== "http:" && url.protocol !== "https:") continue;
        } catch {
          continue;
        }
      }
      seen.add(id);
      endpoints.push({
        id,
        label: typeof entry.label === "string" && entry.label.trim() ? entry.label.trim().slice(0, 60) : id,
        protocol: (TTS_PROTOCOLS as readonly string[]).includes(String(entry.protocol))
          ? (entry.protocol as TtsProtocol)
          : "openai-speech",
        baseUrl,
        voice: typeof entry.voice === "string" ? entry.voice.trim().slice(0, 120) : "",
        model: typeof entry.model === "string" ? entry.model.trim().slice(0, 120) : "",
        voices: suggestionList(entry.voices, 40),
        models: suggestionList(entry.models, 20),
        needsKey: entry.needsKey !== false,
        builtin: entry.builtin === true,
      });
    }
  }
  for (const preset of fallback) {
    const existing = endpoints.find((entry) => entry.id === preset.id);
    if (existing) {
      existing.builtin = true;
      continue;
    }
    endpoints.push({ ...preset, voices: [...preset.voices], models: [...preset.models] });
  }
  return endpoints;
}

/** Normalize stored read-aloud settings against the defaults and endpoints. */
export function normalizeTtsSettings(
  value: unknown,
  fallback: TtsSettings = DEFAULT_TTS_SETTINGS,
  endpoints: TtsEndpoint[] = BUILTIN_TTS_ENDPOINTS,
): TtsSettings {
  if (!isRecord(value)) return { ...fallback };
  const rawEngine = value.engine === "openai-speech" ? "endpoint" : value.engine;
  const engine: TtsEngine = rawEngine === "endpoint" || rawEngine === "edge" ? rawEngine : fallback.engine;
  const endpointId =
    typeof value.endpointId === "string" && endpoints.some((entry) => entry.id === value.endpointId)
      ? value.endpointId
      : "";
  return {
    autoRead: typeof value.autoRead === "boolean" ? value.autoRead : fallback.autoRead,
    engine: engine === "endpoint" && !endpointId ? "edge" : engine,
    edgeVoice:
      typeof value.edgeVoice === "string" && value.edgeVoice && value.edgeVoice.length <= 120
        ? value.edgeVoice
        : fallback.edgeVoice,
    rate: boundedInt(value.rate, TTS_RATE_RANGE.min, TTS_RATE_RANGE.max, fallback.rate),
    pitch: boundedInt(value.pitch, TTS_PITCH_RANGE.min, TTS_PITCH_RANGE.max, fallback.pitch),
    endpointId,
  };
}