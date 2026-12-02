import {
  SPEECH_MAX_OPTIONS_BYTES,
  type SpeechCustomWords,
  type SpeechBenchmarkTier,
  SpeechTranscriptionOptions,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import recommendationPolicy from "./speechRecommendationPolicy.json" with { type: "json" };

const decodeOptions = Schema.decodeUnknownSync(Schema.fromJsonString(SpeechTranscriptionOptions));
const encodeOptions = Schema.encodeSync(Schema.fromJsonString(SpeechTranscriptionOptions));

export type SpeechRecommendationRole = "recommended" | "faster" | "accurate";
type RecommendationModel = {
  readonly id: string;
  readonly languages: readonly string[];
  readonly benchmark?: {
    readonly accuracy: Readonly<Record<string, { readonly errorPercent: number }>>;
    readonly secondsPer30s: {
      readonly cpu?: number | null;
      readonly accelerated: number | null;
    };
  };
};

/** Reference accuracy/speed picks; no preference or incomplete measurements get no badge. */
export function recommendSpeechModels(
  models: readonly RecommendationModel[],
  languages: readonly string[],
  tier: SpeechBenchmarkTier | undefined,
) {
  const wanted = [...new Set(languages)];
  const roles = new Map<string, SpeechRecommendationRole>();
  if (wanted.length === 0 || tier === undefined) return roles;
  const policy = recommendationPolicy;
  const scored = models.flatMap((model) => {
    if (!wanted.every((language) => model.languages.includes(language))) return [];
    const errors = wanted.map((language) => model.benchmark?.accuracy[language]?.errorPercent);
    const wait = model.benchmark?.secondsPer30s[tier];
    if (
      wait == null ||
      !Number.isFinite(wait) ||
      wait < 0 ||
      errors.some((error) => error === undefined || !Number.isFinite(error) || error < 0)
    )
      return [];
    const measured = errors as number[];
    const error = Math.exp(
      measured.reduce((sum, value) => sum + Math.log(value), 0) / measured.length,
    );
    return [
      {
        id: model.id,
        error,
        worst: Math.max(...measured),
        wait,
        cost: error + policy.waitWeight * Math.max(0, wait - policy.freeWaitSeconds),
      },
    ];
  });
  if (scored.length === 0) return roles;
  const useful = scored.filter((model) => model.worst < policy.maxLanguageErrorPercent);
  const pool = useful.length ? useful : scored;
  const lowest = (items: typeof scored, score: (item: (typeof scored)[number]) => number) =>
    items.reduce<(typeof scored)[number] | undefined>(
      (best, item) => (best === undefined || score(item) < score(best) ? item : best),
      undefined,
    );
  const withinBudget = pool.filter((model) => model.wait <= policy.overallMaxWaitSeconds);
  const best = (
    useful.length
      ? lowest(withinBudget.length ? withinBudget : pool, (model) => model.cost)
      : lowest(pool, (model) => model.worst + model.error / 1000)
  )!;
  const quicker = pool.filter((model) => model.wait < best.wait);
  const fast = useful.length
    ? (lowest(
        quicker.filter((model) => model.wait <= policy.fastMaxWaitSeconds),
        (model) => model.error,
      ) ?? lowest(quicker, (model) => model.wait + model.error / 1000))
    : undefined;
  const accurate = useful.length
    ? lowest(
        pool.filter(
          (model) => model.error < best.error && model.wait <= policy.accurateMaxWaitSeconds,
        ),
        (model) => model.error,
      )
    : undefined;
  for (const [model, role] of [
    [best, "recommended"],
    [fast, "faster"],
    [accurate, "accurate"],
  ] as const) {
    if (model && !roles.has(model.id)) roles.set(model.id, role);
  }
  return roles;
}

// Only offer explicit hints understood by all cloud APIs; other languages can still be detected.
export const cloudSpeechLanguages = {
  supportsLanguageDetection: true,
  languages:
    "ar bg ca cs da de el en es fa fi fr hi hr hu id it ja ko mk ms nl pl pt ro ru sk sv th tr uk ur vi zh".split(
      " ",
    ),
};

/** Resolve the language the model can produce from the requested language. */
export function effectiveSpeechLanguage(
  model: { readonly languages: readonly string[]; readonly supportsLanguageDetection: boolean },
  intent: string,
): string {
  if (model.languages.length === 1) return model.languages[0]!;
  if (intent !== "auto" && model.languages.includes(intent)) return intent;
  if (model.supportsLanguageDetection) return "auto";
  return model.languages.find((language) => language === "en") ?? model.languages[0] ?? "auto";
}

/** The final byte count can arrive before the download finishes writing to disk. */
export function speechModelDownloadPercent(downloaded: number, size: number) {
  return Math.min(99, Math.floor((downloaded * 100) / size));
}

/**
 * The model first-run setup offers: the selected one, else the benchmark pick, else any that the
 * server would really transcribe the person's language with. Without a language hint,
 * offer only the selected model, without a recommendation.
 */
export function chooseSetupSpeechModel<
  Model extends RecommendationModel & {
    readonly supportsLanguageDetection: boolean;
  },
>(
  models: readonly Model[],
  input: {
    readonly selectedModelId: string;
    readonly intent: string;
    readonly preferred: readonly string[];
    readonly benchmarkTier: SpeechBenchmarkTier | undefined;
  },
) {
  if (input.intent === "auto" && input.preferred.length === 0) {
    const model = models.find(({ id }) => id === input.selectedModelId);
    return model && { model, language: null, recommended: false };
  }
  for (const language of input.intent === "auto" ? input.preferred : [input.intent]) {
    const capable = models.filter((model) => {
      const effective = effectiveSpeechLanguage(model, input.intent);
      return effective === language || (effective === "auto" && model.languages.includes(language));
    });
    const recommendedId = recommendSpeechModels(capable, [language], input.benchmarkTier)
      .keys()
      .next().value;
    const model =
      capable.find(({ id }) => id === input.selectedModelId) ??
      capable.find(({ id }) => id === recommendedId) ??
      capable[0];
    if (model) return { model, language, recommended: model.id === recommendedId };
  }
  return undefined;
}

const vocabularyKey = (value: string) => value.trim().normalize("NFC").toLocaleLowerCase();

/**
 * Project spellings win over personal ones. Hint terms, such as the project name or the
 * correction cue, only steer recognition, so they travel apart from the dictionary.
 */
export function resolveSpeechVocabulary(input: {
  readonly personal: SpeechCustomWords;
  readonly project: SpeechCustomWords;
  readonly hints?: ReadonlyArray<string>;
}): { readonly speechCustomWords: SpeechCustomWords; readonly speechHints: string[] } {
  const seen = new Set<string>();
  const speechCustomWords = [...input.project, ...input.personal]
    .flatMap(({ term, aliases }) => {
      if (seen.has(vocabularyKey(term))) return [];
      seen.add(vocabularyKey(term));
      const uniqueAliases = aliases.filter((alias) => {
        if (seen.has(vocabularyKey(alias))) return false;
        seen.add(vocabularyKey(alias));
        return true;
      });
      return [{ term, aliases: uniqueAliases }];
    })
    .slice(0, 100);
  const known = new Set(
    speechCustomWords.flatMap(({ term, aliases }) => [term, ...aliases].map(vocabularyKey)),
  );
  // A hint that is already a dictionary entry keeps that entry and its aliases in place.
  const speechHints = (input.hints ?? []).flatMap((hint) => {
    const term = hint.replace(/\s+/g, " ").trim();
    if (term.length === 0 || term.length > 50 || known.has(vocabularyKey(term))) return [];
    known.add(vocabularyKey(term));
    return [term];
  });
  return { speechCustomWords, speechHints };
}

/** Binary requests contain a four-byte JSON length, UTF-8 options, then unencoded PCM. */
export function encodeSpeechPcmRequest(
  pcm: Uint8Array,
  options: SpeechTranscriptionOptions,
): Uint8Array<ArrayBuffer> {
  const metadata = new TextEncoder().encode(encodeOptions(options));
  if (metadata.byteLength > SPEECH_MAX_OPTIONS_BYTES)
    throw new Error("Speech options are too large.");
  const body = new Uint8Array(4 + metadata.byteLength + pcm.byteLength);
  new DataView(body.buffer).setUint32(0, metadata.byteLength, true);
  body.set(metadata, 4);
  body.set(pcm, 4 + metadata.byteLength);
  return body;
}

export function decodeSpeechPcmRequest(body: Uint8Array) {
  if (body.byteLength < 4) throw new Error("Missing speech options.");
  const length = new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(0, true);
  if (length > SPEECH_MAX_OPTIONS_BYTES || 4 + length >= body.byteLength)
    throw new Error("Invalid speech options length.");
  const options = decodeOptions(
    new TextDecoder("utf-8", { fatal: true }).decode(body.subarray(4, 4 + length)),
  );
  return { pcm: body.subarray(4 + length), options };
}

/**
 * Client-side read-aloud helpers. TTS engines (Web Speech, expo-speech) live
 * in the apps; this module owns markdown-to-speech text and seek math so web
 * and mobile stay aligned.
 */

export const TTS_SEEK_STEP_MS = 15_000;
export const WORDS_PER_MINUTE_AT_RATE_1 = 165;
/**
 * Sentence-sized, so the first clip is ready quickly. Chunk size is not what
 * prevents playback stalling; the buffer-ahead policy in `ttsBuffer` is.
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
