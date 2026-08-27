/**
 * Client-side read-aloud helpers. TTS engines (Web Speech, expo-speech) live
 * in the apps; this module owns markdown-to-speech text and seek math so web
 * and mobile stay aligned.
 */

export const TTS_SEEK_STEP_MS = 15_000;
export const WORDS_PER_MINUTE_AT_RATE_1 = 165;
/**
 * Sentence-sized, so the first clip is ready quickly. Chunk size is not what
 * prevents playback stalling — the buffer-ahead policy in `ttsBuffer` is.
 * Kokoro's tokenizer truncates past 509 tokens, so chunks must stay bounded.
 */
export const DEFAULT_SPEECH_CHUNK_CHARS = 240;

export function snapTtsRate(value: number): number {
  return Math.round(value * 10) / 10;
}

export function markdownToSpeechText(markdown: string): string {
  let text = markdown.replace(/\r\n/g, "\n");
  text = text.replace(/```[\s\S]*?```/g, " ");
  text = text.replace(/~~~[\s\S]*?~~~/g, " ");
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  text = text.replace(/<https?:\/\/[^>\s]+>/gi, " ");
  text = text.replace(/`([^`]+)`/g, "$1");
  text = text.replace(/^#{1,6}\s+/gm, "");
  text = text.replace(/^>\s?/gm, "");
  text = text.replace(/^\s*[-*+]\s+/gm, "");
  text = text.replace(/^\s*\d+\.\s+/gm, "");
  text = text.replace(/(\*\*|__)(.*?)\1/g, "$2");
  text = text.replace(/(\*|_)(.*?)\1/g, "$2");
  text = text.replace(/~~(.*?)~~/g, "$1");
  text = text.replace(/<!--[\s\S]*?-->/g, " ");
  text = text.replace(/<[^>]+>/g, " ");
  text = text.replace(/^\s*[-*_]{3,}\s*$/gm, " ");
  text = text.replace(/[ \t]+\n/g, "\n");
  text = text.replace(/\n{3,}/g, "\n\n");
  text = text.replace(/[ \t]{2,}/g, " ");
  return text.trim();
}

export function estimateSpeechDurationMs(text: string, rate: number): number {
  const words = countSpeechWords(text);
  if (words === 0) {
    return 0;
  }
  const safeRate = rate > 0 ? rate : 1;
  return Math.max(1_000, Math.round(((words / WORDS_PER_MINUTE_AT_RATE_1) * 60_000) / safeRate));
}

export function splitSpeechChunks(text: string, maxChars = DEFAULT_SPEECH_CHUNK_CHARS): string[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return [];
  }
  if (trimmed.length <= maxChars) {
    return [trimmed];
  }

  const sentences = trimmed.split(/(?<=[.!?])(?:\s+|\n+)|\n{2,}/);
  const chunks: string[] = [];
  let current = "";

  const flush = () => {
    const value = current.trim();
    if (value.length > 0) {
      chunks.push(value);
    }
    current = "";
  };

  for (const raw of sentences) {
    const sentence = raw.trim();
    if (sentence.length === 0) {
      continue;
    }
    if (sentence.length > maxChars) {
      flush();
      chunks.push(...splitSpeechChunkByWords(sentence, maxChars));
      continue;
    }
    if (current.length === 0) {
      current = sentence;
      continue;
    }
    if (current.length + 1 + sentence.length <= maxChars) {
      current = `${current} ${sentence}`;
      continue;
    }
    flush();
    current = sentence;
  }
  flush();
  return chunks;
}

function splitSpeechChunkByWords(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  const chunks: string[] = [];
  let current = "";
  for (const word of words) {
    if (current.length === 0) {
      current = word;
      continue;
    }
    if (current.length + 1 + word.length <= maxChars) {
      current = `${current} ${word}`;
      continue;
    }
    chunks.push(current);
    current = word;
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

export function countSpeechWords(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return 0;
  }
  return trimmed.split(/\s+/).length;
}

export function snapToWordStart(text: string, charIndex: number): number {
  if (text.length === 0) {
    return 0;
  }
  const clamped = Math.min(text.length, Math.max(0, Math.floor(charIndex)));
  if (clamped === 0 || clamped >= text.length) {
    return clamped;
  }
  if (/\s/.test(text[clamped] ?? "")) {
    return clamped;
  }
  const previousWhitespace = text.lastIndexOf(" ", clamped);
  const previousNewline = text.lastIndexOf("\n", clamped);
  const previous = Math.max(previousWhitespace, previousNewline);
  return previous === -1 ? 0 : previous + 1;
}

export function charIndexForElapsedMs(text: string, elapsedMs: number, rate: number): number {
  const durationMs = estimateSpeechDurationMs(text, rate);
  if (text.length === 0 || durationMs <= 0) {
    return 0;
  }
  const fraction = Math.min(1, Math.max(0, elapsedMs / durationMs));
  return snapToWordStart(text, Math.round(fraction * text.length));
}

export function elapsedMsForCharIndex(text: string, charIndex: number, rate: number): number {
  const durationMs = estimateSpeechDurationMs(text, rate);
  if (text.length === 0 || durationMs <= 0) {
    return 0;
  }
  const fraction = Math.min(1, Math.max(0, charIndex / text.length));
  return Math.round(fraction * durationMs);
}

export function clampSeekMs(elapsedMs: number, durationMs: number, deltaMs: number): number {
  return Math.min(durationMs, Math.max(0, elapsedMs + deltaMs));
}

export function formatPlaybackClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export interface TtsVoiceOption {
  readonly uri: string;
  readonly name: string;
  readonly lang: string;
  readonly localService: boolean;
  readonly default: boolean;
}

export function selectSpeakableVoices(voices: ReadonlyArray<TtsVoiceOption>): TtsVoiceOption[] {
  const local = voices.filter((voice) => voice.localService);
  return local.length > 0 ? local : [...voices];
}

export function sortTtsVoices(
  voices: ReadonlyArray<TtsVoiceOption>,
  locale: string,
): TtsVoiceOption[] {
  const localePrefix = locale.toLowerCase().split("-")[0] ?? "";
  return [...voices].sort((left, right) => {
    const leftLocale = scoreLocaleMatch(left.lang, locale, localePrefix);
    const rightLocale = scoreLocaleMatch(right.lang, locale, localePrefix);
    if (leftLocale !== rightLocale) {
      return rightLocale - leftLocale;
    }
    if (left.default !== right.default) {
      return left.default ? -1 : 1;
    }
    return left.name.localeCompare(right.name);
  });
}

function scoreLocaleMatch(lang: string, locale: string, localePrefix: string): number {
  const normalized = lang.toLowerCase();
  if (normalized === locale.toLowerCase()) {
    return 2;
  }
  if (localePrefix.length > 0 && normalized.startsWith(localePrefix)) {
    return 1;
  }
  return 0;
}
