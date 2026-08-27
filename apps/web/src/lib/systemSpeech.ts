/**
 * Read-aloud via the browser's own voices, used when WebGPU is unavailable.
 *
 * `speechSynthesis` has no seek and no reliable duration, so position is
 * estimated from word boundaries. It starts instantly and never starves, which
 * is what makes it the right fallback for machines that cannot run Kokoro.
 */
import { selectSpeakableVoices, sortTtsVoices, type TtsVoiceOption } from "@t3tools/shared/speech";

export function systemSpeechAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.speechSynthesis !== "undefined";
}

export function listSystemVoices(locale: string): TtsVoiceOption[] {
  if (!systemSpeechAvailable()) {
    return [];
  }
  return sortTtsVoices(
    selectSpeakableVoices(
      window.speechSynthesis.getVoices().map((voice) => ({
        uri: voice.voiceURI,
        name: voice.name,
        lang: voice.lang,
        localService: voice.localService,
        default: voice.default,
      })),
    ),
    locale,
  );
}

/** Voices populate asynchronously in most browsers. */
export function subscribeSystemVoices(listener: () => void): () => void {
  if (!systemSpeechAvailable()) {
    return () => undefined;
  }
  window.speechSynthesis.addEventListener("voiceschanged", listener);
  return () => window.speechSynthesis.removeEventListener("voiceschanged", listener);
}

export interface SystemSpeechHandlers {
  readonly onBoundary: (charIndex: number) => void;
  readonly onEnd: () => void;
  readonly onError: (message: string) => void;
}

export function speakWithSystemVoice(
  input: {
    readonly text: string;
    readonly voiceUri: string;
    readonly rate: number;
  },
  handlers: SystemSpeechHandlers,
): void {
  if (!systemSpeechAvailable()) {
    handlers.onError("Read aloud is not available in this browser.");
    return;
  }
  const utterance = new SpeechSynthesisUtterance(input.text);
  const voice = window.speechSynthesis
    .getVoices()
    .find((candidate) => candidate.voiceURI === input.voiceUri);
  if (voice) {
    utterance.voice = voice;
  }
  utterance.rate = input.rate;
  utterance.addEventListener("boundary", (event) => {
    handlers.onBoundary(event.charIndex);
  });
  utterance.addEventListener("end", () => handlers.onEnd());
  utterance.addEventListener("error", (event) => {
    // Cancelling fires `error` with "interrupted"; that is our own stop path,
    // not a failure worth surfacing.
    if (event.error === "interrupted" || event.error === "canceled") {
      return;
    }
    handlers.onError("The browser could not read this message aloud.");
  });
  window.speechSynthesis.speak(utterance);
}

export function cancelSystemSpeech(): void {
  if (systemSpeechAvailable()) {
    window.speechSynthesis.cancel();
  }
}
