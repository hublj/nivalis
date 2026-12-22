import { api } from "./api";
import { playSpeech, stopSpeech } from "./tts-player";

export type SpeakingSnapshot = {
  messageId: string | null;
  /** `speaking` while audio plays; `loading` while the main process synthesizes. */
  phase: "idle" | "loading" | "speaking";
};

let snapshot: SpeakingSnapshot = { messageId: null, phase: "idle" };
const listeners = new Set<() => void>();

function setSnapshot(next: SpeakingSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

export function speakingSnapshot(): SpeakingSnapshot {
  return snapshot;
}

export function subscribeSpeaking(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isSpeakingMessage(messageId: string): boolean {
  return snapshot.messageId === messageId && snapshot.phase !== "idle";
}

/** Stops the clip that is playing or being fetched. */
export function stopSpeaking(): void {
  stopSpeech();
  if (snapshot.phase !== "idle") setSnapshot({ messageId: null, phase: "idle" });
}

/**
 * Speaks one reply. Calling it for the reply that is already speaking stops it
 * (a toggle). A new reply replaces whatever was playing before.
 */
export async function speakMessage(messageId: string, content: string): Promise<void> {
  if (snapshot.messageId === messageId && snapshot.phase !== "idle") {
    stopSpeaking();
    return;
  }
  stopSpeaking();
  setSnapshot({ messageId, phase: "loading" });
  try {
    const result = await api.ttsSpeak(content);
    // Another click or a newer reply won while this one was synthesizing.
    if (snapshot.messageId !== messageId || snapshot.phase !== "loading") return;
    setSnapshot({ messageId, phase: "speaking" });
    await playSpeech(result, () => {
      if (snapshot.messageId === messageId) setSnapshot({ messageId: null, phase: "idle" });
    });
  } catch (cause) {
    if (snapshot.messageId === messageId) setSnapshot({ messageId: null, phase: "idle" });
    throw cause instanceof Error ? cause : new Error(String(cause));
  }
}