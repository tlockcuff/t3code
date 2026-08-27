/**
 * Engine-agnostic read-aloud controller. Apps supply a speech handle
 * (Web Speech, expo-speech); seek restarts at a word boundary because
 * those engines have no native seek.
 */
import {
  charIndexForElapsedMs,
  elapsedMsForCharIndex,
  estimateSpeechDurationMs,
  markdownToSpeechText,
  selectSpeakableVoices,
  sortTtsVoices,
  type TtsVoiceOption,
} from "./speech.ts";

/** `buffering` = generating enough audio ahead before (re)starting playback. */
export type TtsStatus = "idle" | "loading" | "buffering" | "playing" | "paused";

export interface TtsPlaybackState {
  readonly status: TtsStatus;
  readonly messageId: string | null;
  readonly spokenText: string;
  readonly elapsedMs: number;
  readonly durationMs: number;
  readonly error: string | null;
  /** Model download progress, so "loading" can show a real bar. */
  readonly loadedBytes: number;
  readonly totalBytes: number;
  /** Audio generated ahead of the playhead, shown while buffering. */
  readonly bufferedAheadMs: number;
}

export interface TtsSpeakInput {
  readonly messageId: string | null;
  readonly markdown: string;
  readonly voiceUri: string;
  readonly rate: number;
}

export interface SpeechVoiceLike {
  readonly voiceURI: string;
  readonly name: string;
  readonly lang: string;
  readonly localService: boolean;
  readonly default: boolean;
}

export interface SpeechEngineHandle {
  readonly getVoices: () => ReadonlyArray<SpeechVoiceLike>;
  readonly onVoicesChanged: (listener: () => void) => () => void;
  readonly speak: (utterance: {
    readonly text: string;
    readonly voiceUri: string;
    readonly rate: number;
    readonly onBoundary: (charIndex: number) => void;
    readonly onEnd: () => void;
    readonly onError: (message: string) => void;
  }) => void;
  readonly cancel: () => void;
}

export const IDLE_TTS_PLAYBACK_STATE: TtsPlaybackState = {
  status: "idle",
  messageId: null,
  spokenText: "",
  elapsedMs: 0,
  durationMs: 0,
  error: null,
  loadedBytes: 0,
  totalBytes: 0,
  bufferedAheadMs: 0,
};

interface PlaybackSession {
  readonly messageId: string | null;
  readonly spokenText: string;
  readonly voiceUri: string;
  readonly rate: number;
  readonly durationMs: number;
  charOffset: number;
  utteranceStartElapsedMs: number;
  utteranceStartedAt: number;
}

export function createTtsPlaybackController(
  handle: SpeechEngineHandle,
  now: () => number = Date.now,
) {
  let state: TtsPlaybackState = IDLE_TTS_PLAYBACK_STATE;
  let session: PlaybackSession | null = null;
  let generation = 0;
  const listeners = new Set<() => void>();

  const emit = (next: TtsPlaybackState) => {
    state = next;
    for (const listener of listeners) {
      listener();
    }
  };

  const currentElapsedMs = (): number => {
    if (!session) {
      return 0;
    }
    if (state.status === "paused") {
      return state.elapsedMs;
    }
    return Math.min(
      session.durationMs,
      session.utteranceStartElapsedMs + Math.max(0, now() - session.utteranceStartedAt),
    );
  };

  const finish = (error: string | null = null) => {
    generation += 1;
    session = null;
    handle.cancel();
    emit({ ...IDLE_TTS_PLAYBACK_STATE, error });
  };

  const speakFrom = (charOffset: number) => {
    if (!session) {
      return;
    }
    const remaining = session.spokenText.slice(charOffset);
    if (remaining.trim().length === 0) {
      finish();
      return;
    }
    const current = (generation += 1);
    session.charOffset = charOffset;
    session.utteranceStartElapsedMs = elapsedMsForCharIndex(
      session.spokenText,
      charOffset,
      session.rate,
    );
    session.utteranceStartedAt = now();
    emit({
      status: "playing",
      messageId: session.messageId,
      spokenText: session.spokenText,
      elapsedMs: session.utteranceStartElapsedMs,
      durationMs: session.durationMs,
      error: null,
      loadedBytes: 0,
      totalBytes: 0,
      bufferedAheadMs: 0,
    });
    handle.speak({
      text: remaining,
      voiceUri: session.voiceUri,
      rate: session.rate,
      onBoundary: (charIndex) => {
        if (current !== generation || !session) {
          return;
        }
        const absolute = session.charOffset + Math.max(0, charIndex);
        session.utteranceStartElapsedMs = elapsedMsForCharIndex(
          session.spokenText,
          absolute,
          session.rate,
        );
        session.utteranceStartedAt = now();
        emit({
          ...state,
          status: "playing",
          elapsedMs: session.utteranceStartElapsedMs,
        });
      },
      onEnd: () => {
        if (current !== generation) {
          return;
        }
        finish();
      },
      onError: (message) => {
        if (current !== generation) {
          return;
        }
        finish(message);
      },
    });
  };

  const speak = (input: TtsSpeakInput) => {
    // Drop in-flight callbacks before replacing the session. cancel() can
    // synchronously fire `onend` in some engines.
    generation += 1;
    handle.cancel();
    const spokenText = markdownToSpeechText(input.markdown);
    if (spokenText.length === 0) {
      finish("Nothing to read.");
      return;
    }
    session = {
      messageId: input.messageId,
      spokenText,
      voiceUri: input.voiceUri,
      rate: input.rate,
      durationMs: estimateSpeechDurationMs(spokenText, input.rate),
      charOffset: 0,
      utteranceStartElapsedMs: 0,
      utteranceStartedAt: now(),
    };
    speakFrom(0);
  };

  const pause = () => {
    if (state.status !== "playing" || !session) {
      return;
    }
    const elapsedMs = currentElapsedMs();
    // Engines don't share a reliable pause, so stop the utterance and resume
    // later by speaking the remaining text from this offset.
    generation += 1;
    handle.cancel();
    emit({ ...state, status: "paused", elapsedMs });
  };

  const resume = () => {
    if (state.status !== "paused" || !session) {
      return;
    }
    const charOffset = charIndexForElapsedMs(session.spokenText, state.elapsedMs, session.rate);
    speakFrom(charOffset);
  };

  const seekTo = (ms: number) => {
    if (!session || state.status === "idle") {
      return;
    }
    generation += 1;
    handle.cancel();
    const elapsedMs = Math.min(session.durationMs, Math.max(0, ms));
    const charOffset = charIndexForElapsedMs(session.spokenText, elapsedMs, session.rate);
    speakFrom(charOffset);
  };

  return {
    getState: () => {
      if (state.status !== "playing" || !session) {
        return state;
      }
      const elapsedMs = currentElapsedMs();
      return elapsedMs === state.elapsedMs ? state : { ...state, elapsedMs };
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    speak,
    pause,
    resume,
    stop: () => finish(),
    seekTo,
    listVoices: (locale: string): TtsVoiceOption[] =>
      sortTtsVoices(
        selectSpeakableVoices(
          handle.getVoices().map((voice) => ({
            uri: voice.voiceURI,
            name: voice.name,
            lang: voice.lang,
            localService: voice.localService,
            default: voice.default,
          })),
        ),
        locale,
      ),
    onVoicesChanged: handle.onVoicesChanged,
  };
}

export type TtsPlaybackController = ReturnType<typeof createTtsPlaybackController>;
