import type { TtsSpeechResult } from "@xueer/shared";

let audio: HTMLAudioElement | null = null;
let objectUrl: string | null = null;

function releaseObjectUrl(): void {
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }
}

/** Decodes base64 synchronously into a Blob without decoding the whole string as UTF-8. */
function audioFromBase64(audioBase64: string, mime: string): Blob {
  const binary = atob(audioBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: mime || "audio/mpeg" });
}

/** Stops whatever is playing and frees the blob URL. Safe to call at any time. */
export function stopSpeech(): void {
  if (audio) {
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
    audio.src = "";
    audio = null;
  }
  releaseObjectUrl();
}

/**
 * Plays one synthesized reply. Resolves on end; rejects on load/play error.
 * Speech never touches disk: it lives in one blob URL that is revoked when the
 * clip is replaced or stopped.
 */
export function playSpeech(result: TtsSpeechResult, onEnd?: () => void): Promise<void> {
  stopSpeech();
  return new Promise<void>((resolve, reject) => {
    objectUrl = URL.createObjectURL(audioFromBase64(result.audio, result.mime));
    const player = new Audio(objectUrl);
    audio = player;
    const finish = (error?: Error) => {
      if (audio === player) stopSpeech();
      if (onEnd) onEnd();
      if (error) reject(error);
      else resolve();
    };
    player.onended = () => finish();
    player.onerror = () => finish(new Error("audio playback failed"));
    player.play().catch((cause: unknown) => finish(cause instanceof Error ? cause : new Error("audio playback failed")));
  });
}