# Read aloud (TTS)

Read-aloud lets the desktop client speak finished assistant replies. The
feature is independent of the host speech bindings (`20-speech.md`): it has its
own settings, its own IPC channels, and never writes audio to disk.

## Engines

`AppSettings.tts.engine` selects one of:

- `edge` — the built-in Microsoft Edge Read Aloud voice. It needs no key and no
  installation. This is the default.
- `endpoint` — one of `AppSettings.ttsEndpoints`, keyed by
  `AppSettings.tts.endpointId`.

Speech endpoints support four wire protocols:

| Protocol | Wire shape |
|---|---|
| `openai-speech` | `POST {baseUrl}/audio/speech` (cloud or a localhost server) |
| `mimo-chat` | `POST {baseUrl}/chat/completions`, audio returned as base64 |
| `dashscope-tts` | `POST {baseUrl}/services/audio/tts/SpeechSynthesizer`, then fetch the returned URL |
| `volc-tts` | `POST {baseUrl}/api/v1/tts` with appid + access token |

Three built-in presets (Xiaomi MiMo, Alibaba DashScope CosyVoice, Volcengine)
are always present and cannot be deleted. User-added endpoints get a random
`speech-<slug>` id.

## Settings and secrets

`tts` and `ttsEndpoints` live in `AppSettings`; missing fields normalize to
the defaults in `packages/shared/src/tts.ts`. Endpoint credentials live only in
the host SecretStore under `secret:tts:<endpointId>` as a JSON object. The
renderer may ask which credential boxes are filled (`ttsKeyPresence`) and may
replace them (`ttsSetKey`); it never reads a stored key back.

## IPC

| Channel | Payload | Result |
|---|---|---|
| `xueer/tts/speak` | reply text (max 60,000 chars) | `{ audio, mime, bytes, elapsedMs }` |
| `xueer/tts/voices` | none | curated Edge voice list |
| `xueer/tts/keyPresence` | none | `{ [endpointId]: string[] }` |
| `xueer/tts/setKey` | `{ endpointId, values }` | `{ hasKey }` |

The main-process service (`electron/main/services/tts-service.ts`) strips
Markdown/code, splits long replies into short chunks, synthesizes each chunk,
and returns one base64 MP3 payload. The renderer plays it from a blob URL that
is revoked when the clip stops or is replaced.

## UI

- Every complete assistant turn has a speaker button beside Copy. Clicking it
  toggles speech for that turn; a new turn replaces the current clip.
- Settings → Voice → Read aloud configures automatic reading, engine, Edge
  voice, rate, pitch, speech endpoints, endpoint credentials, and a test voice
  button.
- Auto-read speaks the reply that leaves `status: "streaming"` on the visible
  live transcript; historical reading windows and subagent replies are not
  read.