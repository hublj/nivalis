import { IPC } from "@xueer/shared";
import type { TtsService } from "../services/tts-service";
import type { IpcRegistrar } from "./types";

/**
 * Read-aloud IPC. Text goes in, base64 MP3 comes out; speech endpoint keys
 * never cross this boundary.
 */
export function registerTtsIpc({
  registrar,
  tts,
}: {
  registrar: IpcRegistrar;
  tts: TtsService;
}): void {
  const { handle } = registrar;
  handle(IPC.invoke.ttsSpeak, (raw: unknown) => {
    if (typeof raw !== "string" || raw.length < 1 || raw.length > 60_000) {
      throw Object.assign(new Error("speech text is invalid"), { errorCode: "INVALID_PARAMS" });
    }
    return tts.speak(raw);
  });
  handle(IPC.invoke.ttsVoices, () => tts.voices());
  handle(IPC.invoke.ttsKeyPresence, () => tts.keyPresence());
  handle(IPC.invoke.ttsSetKey, (raw: unknown) => {
    const input = raw && typeof raw === "object" && !Array.isArray(raw)
      ? raw as { endpointId?: unknown; values?: unknown }
      : {};
    const endpointId = typeof input.endpointId === "string" ? input.endpointId.trim() : "";
    if (!endpointId || endpointId.length > 40) {
      throw Object.assign(new Error("speech endpoint id is invalid"), { errorCode: "INVALID_PARAMS" });
    }
    if (!input.values || typeof input.values !== "object" || Array.isArray(input.values)) {
      throw Object.assign(new Error("speech credentials are invalid"), { errorCode: "INVALID_PARAMS" });
    }
    const values: Record<string, string> = {};
    for (const [key, value] of Object.entries(input.values as Record<string, unknown>)) {
      if (typeof value !== "string" || value.length > 2_048) {
        throw Object.assign(new Error("speech credential is invalid"), { errorCode: "INVALID_PARAMS" });
      }
      values[key] = value;
    }
    return tts.setKey({ endpointId, values });
  });
}