/**
 * Read-aloud playback on device via expo-speech (OS voices).
 */
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/unstable/reactivity";
import { useSyncExternalStore } from "react";
import * as Speech from "expo-speech";
import { VoiceQuality } from "expo-speech";
import { DEFAULT_TTS_RATE, DEFAULT_TTS_VOICE_URI } from "@t3tools/contracts/settings";
import {
  createTtsPlaybackController,
  type SpeechEngineHandle,
  type SpeechVoiceLike,
  type TtsPlaybackState,
  type TtsSpeakInput,
} from "@t3tools/shared/ttsController";
import type { TtsVoiceOption } from "@t3tools/shared/speech";

import { mobilePreferencesAtom } from "../state/preferences";

export type { TtsPlaybackState, TtsSpeakInput };

const PREVIEW_TEXT = "This is the T3 Code read aloud voice.";

let cachedVoices: SpeechVoiceLike[] = [];
const voicesChangedListeners = new Set<() => void>();

function emitVoicesChanged() {
  for (const listener of voicesChangedListeners) {
    listener();
  }
}

async function refreshVoices(): Promise<void> {
  try {
    const voices = await Speech.getAvailableVoicesAsync();
    cachedVoices = voices.map((voice) => ({
      voiceURI: voice.identifier,
      name: voice.name,
      lang: voice.language,
      localService: true,
      default: voice.quality === VoiceQuality.Enhanced,
    }));
    emitVoicesChanged();
  } catch {
    cachedVoices = [];
  }
}

void refreshVoices();

function createExpoSpeechHandle(): SpeechEngineHandle {
  return {
    getVoices: () => cachedVoices,
    onVoicesChanged: (listener) => {
      voicesChangedListeners.add(listener);
      return () => {
        voicesChangedListeners.delete(listener);
      };
    },
    speak: (utterance) => {
      Speech.speak(utterance.text, {
        voice: utterance.voiceUri.length > 0 ? utterance.voiceUri : undefined,
        rate: utterance.rate,
        onBoundary: (event: { charIndex?: number }) => {
          if (typeof event.charIndex === "number") {
            utterance.onBoundary(event.charIndex);
          }
        },
        onDone: () => utterance.onEnd(),
        onError: (error) => {
          const message = error instanceof Error ? error.message : "Speech failed.";
          utterance.onError(message);
        },
      });
    },
    cancel: () => {
      void Speech.stop();
    },
  };
}

const controller = createTtsPlaybackController(createExpoSpeechHandle());

export function getTtsPlaybackState(): TtsPlaybackState {
  return controller.getState();
}

export function subscribeTtsPlayback(listener: () => void): () => void {
  return controller.subscribe(listener);
}

export function useTtsPlayback(): TtsPlaybackState {
  return useSyncExternalStore(subscribeTtsPlayback, getTtsPlaybackState, getTtsPlaybackState);
}

export function useTtsMessageActive(messageId: string): boolean {
  return useSyncExternalStore(
    subscribeTtsPlayback,
    () => {
      const state = getTtsPlaybackState();
      return state.messageId === messageId && state.status !== "idle";
    },
    () => false,
  );
}

export function listTtsVoices(): TtsVoiceOption[] {
  const locale = Intl.DateTimeFormat().resolvedOptions().locale || "en";
  return controller.listVoices(locale);
}

export function subscribeTtsVoices(listener: () => void): () => void {
  return controller.onVoicesChanged(listener);
}

export function speakTts(input: TtsSpeakInput): void {
  controller.speak(input);
}

export function pauseTts(): void {
  controller.pause();
}

export function resumeTts(): void {
  controller.resume();
}

export function stopTts(): void {
  controller.stop();
}

export function seekTtsTo(ms: number): void {
  controller.seekTo(ms);
}

export function seekTtsBy(deltaMs: number): void {
  const current = controller.getState();
  if (current.status === "idle") {
    return;
  }
  controller.seekTo(current.elapsedMs + deltaMs);
}

export function previewTts(input: { readonly voiceUri: string; readonly rate: number }): void {
  speakTts({
    messageId: null,
    markdown: PREVIEW_TEXT,
    voiceUri: input.voiceUri,
    rate: input.rate,
  });
}

export function useReadAloudPreferences(): { readonly voiceUri: string; readonly rate: number } {
  const preferences = useAtomValue(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences)) {
    return { voiceUri: DEFAULT_TTS_VOICE_URI, rate: DEFAULT_TTS_RATE };
  }
  return {
    voiceUri: preferences.value.ttsVoiceUri ?? DEFAULT_TTS_VOICE_URI,
    rate: preferences.value.ttsRate ?? DEFAULT_TTS_RATE,
  };
}

export function toggleMessageReadAloud(input: TtsSpeakInput): void {
  const current = controller.getState();
  if (
    input.messageId !== null &&
    current.messageId === input.messageId &&
    current.status !== "idle"
  ) {
    stopTts();
    return;
  }
  speakTts(input);
}
