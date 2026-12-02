import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  SPEECH_MAX_OPTIONS_BYTES,
  SpeechTranscriptionOptions,
} from "@t3tools/contracts";
import { Schema } from "effect";

import {
  charIndexForElapsedMs,
  chooseSetupSpeechModel,
  clampSeekMs,
  recommendSpeechModels,
  decodeSpeechPcmRequest,
  elapsedMsForCharIndex,
  encodeSpeechPcmRequest,
  estimateSpeechDurationMs,
  formatPlaybackClock,
  markdownToSpeechText,
  resolveSpeechVocabulary,
  selectSpeakableVoices,
  snapToWordStart,
  snapTtsRate,
  sortTtsVoices,
  splitSpeechChunks,
  TTS_SEEK_STEP_MS,
  speechModelDownloadPercent,
} from "./speech.ts";

const isSpeechTranscriptionOptions = Schema.is(SpeechTranscriptionOptions);

describe("speechModelDownloadPercent", () => {
  it.each([
    { downloaded: 995, percent: 99 },
    { downloaded: 1_000, percent: 99 },
  ])("reads $downloaded of 1000 bytes as $percent", ({ downloaded, percent }) => {
    expect(speechModelDownloadPercent(downloaded, 1_000)).toBe(percent);
  });
});

describe("speech PCM request framing", () => {
  it("round-trips options and unaligned PCM without changing audio bytes", () => {
    const pcm = new Uint8Array(new Float32Array([0.25, -0.5]).buffer);
    const options = { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "fr" };
    const body = encodeSpeechPcmRequest(pcm, options);
    const pool = new Uint8Array(body.length + 3);
    pool.set(body, 3);
    expect(decodeSpeechPcmRequest(pool.subarray(3))).toEqual({ pcm, options });
  });

  it("accepts recordings from clients that predate silence filtering", () => {
    const metadata = new TextEncoder().encode(
      JSON.stringify({
        speechLanguage: "fr",
        speechTranslateToEnglish: false,
        speechCustomWords: [],
        speechRemoveFillerWords: false,
      }),
    );
    const body = new Uint8Array(4 + metadata.length + 4);
    new DataView(body.buffer).setUint32(0, metadata.length, true);
    body.set(metadata, 4);
    expect(decodeSpeechPcmRequest(body).options).toEqual({
      ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      speechLanguage: "fr",
      speechRemoveFillerWords: false,
      speechSilenceFiltering: true,
    });
  });

  it("round-trips a full JSON-escaped dictionary within the schema limits", () => {
    const spelling = (n: number) => "\u0000".repeat(47) + String(n).padStart(3, "0");
    const personal = Array.from({ length: 100 }, (_, i) => ({
      term: spelling(9 * i),
      aliases: Array.from({ length: 8 }, (_, a) => spelling(9 * i + a + 1)),
    }));
    const options: SpeechTranscriptionOptions = {
      ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      speechLanguage: spelling(0).slice(0, 16),
      ...resolveSpeechVocabulary({ personal, project: [] }),
      speechHints: Array.from({ length: 8 }, (_, i) => spelling(900 + i)),
      speechCorrectionWord: spelling(908),
    };
    expect(isSpeechTranscriptionOptions(options)).toBe(true);
    const pcm = Uint8Array.of(0, 0);
    const body = encodeSpeechPcmRequest(pcm, options);
    expect(decodeSpeechPcmRequest(body)).toEqual({ pcm, options });
    const startFrame = JSON.stringify({ type: "start", options });
    expect(new TextEncoder().encode(startFrame).byteLength).toBeLessThanOrEqual(
      SPEECH_MAX_OPTIONS_BYTES,
    );
  });

  it("rejects truncated frames, oversized option lengths and missing audio", () => {
    expect(() => decodeSpeechPcmRequest(new Uint8Array(3))).toThrow();
    const oversized = new Uint8Array(5);
    new DataView(oversized.buffer).setUint32(0, SPEECH_MAX_OPTIONS_BYTES + 1, true);
    expect(() => decodeSpeechPcmRequest(oversized)).toThrow();
    expect(() =>
      decodeSpeechPcmRequest(
        encodeSpeechPcmRequest(new Uint8Array(), DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS),
      ),
    ).toThrow();
  });
});

describe("resolveSpeechVocabulary", () => {
  it("prefers project spellings and keeps hints out of the dictionary", () => {
    const personal = Array.from({ length: 100 }, (_, index) => ({
      term: `word${index}`,
      aliases: index === 0 ? ["Effect"] : [],
    }));
    const resolved = resolveSpeechVocabulary({
      personal,
      project: [{ term: "effect", aliases: ["a fact"] }],
      hints: ["  T3   Code ", "word1", "", "x".repeat(51), "t3 code"],
    });
    expect(resolved.speechHints).toEqual(["T3 Code"]);
    expect(resolved.speechCustomWords).toHaveLength(100);
    expect(resolved.speechCustomWords.slice(0, 2)).toEqual([
      { term: "effect", aliases: ["a fact"] },
      { term: "word0", aliases: [] },
    ]);
    expect(resolved.speechCustomWords.at(-1)?.term).toBe("word98");
  });
});

describe("chooseSetupSpeechModel", () => {
  const model = (
    id: string,
    languages: string[],
    supportsLanguageDetection: boolean,
    recommended: boolean,
  ) => ({
    id,
    languages,
    supportsLanguageDetection,
    recommended,
    benchmark: {
      accuracy: Object.fromEntries(
        languages.map((language) => [language, { errorPercent: recommended ? 4 : 10 }]),
      ),
      secondsPer30s: { accelerated: 2, cpu: 3 },
    },
  });
  const catalog = [
    model("unrecommended", ["en", "de", "es"], true, false),
    model("english", ["en"], false, true),
    model("fixed", ["en", "de"], false, true),
    model("detecting", ["en", "de", "fr"], true, true),
  ];

  it.each([
    [
      "keeps the selected English model for an English speaker",
      "english",
      "auto",
      ["en"],
      { id: "english", language: "en" },
    ],
    [
      "skips models that would transcribe English instead of German",
      "english",
      "auto",
      ["de", "en"],
      { id: "detecting", language: "de" },
    ],
    [
      "accepts a model without detection for a chosen language",
      "english",
      "de",
      ["en"],
      { id: "fixed", language: "de" },
    ],
    [
      "keeps a selected model that transcribes the language",
      "unrecommended",
      "auto",
      ["de"],
      { id: "unrecommended", language: "de" },
    ],
    [
      "moves on to the next preferred language a model transcribes",
      "english",
      "auto",
      ["ja", "fr"],
      { id: "detecting", language: "fr" },
    ],
    [
      "falls back to a model that is not recommended",
      "english",
      "auto",
      ["es"],
      { id: "unrecommended", language: "es" },
    ],
    ["offers nothing when no model transcribes the language", "english", "auto", ["ja"], undefined],
    [
      "offers the selected model without a language recommendation when Auto has no preferences",
      "fixed",
      "auto",
      [],
      { id: "fixed", language: null },
    ],
    [
      "does not guess another model when Auto has no preferences or selection",
      "gone",
      "auto",
      [],
      undefined,
    ],
  ] as const)("%s", (_, selectedModelId, intent, preferred, expected) => {
    const choice = chooseSetupSpeechModel(catalog, {
      selectedModelId,
      intent,
      preferred,
      benchmarkTier: "accelerated",
    });
    expect(choice && { id: choice.model.id, language: choice.language }).toEqual(expected);
  });

  it("keeps suitable selections and preference order, and falls back safely without measurements", () => {
    const best = {
      ...catalog[0]!,
      benchmark: {
        accuracy: { de: { errorPercent: 1 } },
        secondsPer30s: { accelerated: 1, cpu: 2 },
      },
    };
    expect(
      chooseSetupSpeechModel([...catalog, { ...best, id: "best" }], {
        benchmarkTier: "accelerated",
        selectedModelId: "gone",
        intent: "auto",
        preferred: ["de", "en"],
      }),
    ).toMatchObject({ model: { id: "best" }, language: "de", recommended: true });
    expect(
      chooseSetupSpeechModel([...catalog, { ...best, id: "best" }], {
        benchmarkTier: "accelerated",
        selectedModelId: "detecting",
        intent: "auto",
        preferred: ["de", "en"],
      }),
    ).toMatchObject({ model: { id: "detecting" }, language: "de", recommended: false });
    const unmeasured = catalog.map(({ benchmark: _benchmark, ...model }) => model);
    expect(
      chooseSetupSpeechModel(unmeasured, {
        benchmarkTier: "accelerated",
        selectedModelId: "gone",
        intent: "auto",
        preferred: ["de", "en"],
      }),
    ).toMatchObject({ model: { id: "unrecommended" }, language: "de", recommended: false });
    expect(
      chooseSetupSpeechModel([], {
        benchmarkTier: "accelerated",
        selectedModelId: "gone",
        intent: "auto",
        preferred: [],
      }),
    ).toBeUndefined();
  });
});

describe("recommendSpeechModels", () => {
  const model = (
    id: string,
    errors: Record<string, number>,
    wait: number | null,
    cpu: number | null,
  ) => ({
    id,
    languages: Object.keys(errors),
    benchmark: {
      accuracy: Object.fromEntries(
        Object.entries(errors).map(([language, errorPercent]) => [language, { errorPercent }]),
      ),
      secondsPer30s: { accelerated: wait, cpu },
    },
  });
  const models = [
    model("balanced", { en: 4, de: 16 }, 2, 7),
    model("fast", { en: 7, de: 7 }, 1, 3),
    model("accurate", { en: 2, de: 2 }, 8, 20),
    model("incomplete", { en: 1 }, 1, 1),
  ];

  it("balances all requested languages and assigns each model its first role", () => {
    expect([...recommendSpeechModels(models.slice(0, 3), ["en"], "accelerated")]).toEqual([
      ["balanced", "recommended"],
      ["fast", "faster"],
      ["accurate", "accurate"],
    ]);
    expect([...recommendSpeechModels(models, ["en", "de", "de"], "accelerated")]).toEqual([
      ["fast", "recommended"],
      ["accurate", "accurate"],
    ]);
    expect([...recommendSpeechModels(models.slice(0, 3), ["en"], "cpu")]).toEqual([
      ["fast", "recommended"],
      ["balanced", "accurate"],
    ]);
    expect([...recommendSpeechModels(models, ["en", "de"], "cpu")]).toEqual([
      ["fast", "recommended"],
    ]);
  });

  it("offers alternatives only when they improve on the balanced pick on the same tier", () => {
    expect([
      ...recommendSpeechModels(
        [model("cpu-fast-gpu-slow", { en: 3 }, 4, 1), model("balanced", { en: 3.2 }, 1, 8)],
        ["en"],
        "accelerated",
      ),
    ]).toEqual([
      ["balanced", "recommended"],
      ["cpu-fast-gpu-slow", "accurate"],
    ]);
    expect([
      ...recommendSpeechModels(
        [model("equal-accuracy", { en: 4 }, 8, 20), model("balanced", { en: 4 }, 2, 20)],
        ["en"],
        "accelerated",
      ),
    ]).toEqual([["balanced", "recommended"]]);
    expect([
      ...recommendSpeechModels(
        [model("balanced", { en: 4 }, 12, 20), model("outside-budget", { en: 2 }, 30, 40)],
        ["en"],
        "accelerated",
      ),
    ]).toEqual([["balanced", "recommended"]]);
  });

  it("does not invent measurements, preferences, or a model covering missing languages", () => {
    expect(recommendSpeechModels(models, [], "accelerated").size).toBe(0);
    expect(recommendSpeechModels(models, ["ja"], "accelerated").size).toBe(0);
    expect(
      recommendSpeechModels(
        [
          model("missing-speed", { en: 1, de: 1 }, null, 1),
          { ...model("missing-accuracy", { en: 1 }, 1, 1), languages: ["en", "de"] },
        ],
        ["en", "de"],
        "accelerated",
      ).size,
    ).toBe(0);
    expect([
      ...recommendSpeechModels([model("no-cpu", { en: 1 }, 1, null)], ["en"], "accelerated"),
    ]).toEqual([["no-cpu", "recommended"]]);
    expect(recommendSpeechModels([model("no-cpu", { en: 1 }, 1, null)], ["en"], "cpu").size).toBe(
      0,
    );
    expect([
      ...recommendSpeechModels([model("cpu-only", { en: 1 }, null, 2)], ["en"], "cpu"),
    ]).toEqual([["cpu-only", "recommended"]]);
  });

  it("prefers useful accuracy before speed and relaxes the wait budget before quality", () => {
    expect([
      ...recommendSpeechModels(
        [model("poor", { en: 25 }, 1, 1), model("slow", { en: 4 }, 12, 20)],
        ["en"],
        "accelerated",
      ),
    ]).toEqual([["slow", "recommended"]]);
    expect([
      ...recommendSpeechModels(
        [model("worse", { en: 30, de: 40 }, 1, 1), model("least-poor", { en: 29, de: 30 }, 20, 40)],
        ["en", "de"],
        "accelerated",
      ),
    ]).toEqual([["least-poor", "recommended"]]);
    expect([
      ...recommendSpeechModels(
        [model("zero", { en: 0, de: 0 }, 1, 1)],
        ["en", "de"],
        "accelerated",
      ),
    ]).toEqual([["zero", "recommended"]]);
  });
});

describe("markdownToSpeechText", () => {
  it("strips markdown so the engine reads prose, not syntax", () => {
    expect(
      markdownToSpeechText(
        [
          "# Hello",
          "",
          "This is **bold** and a [link](https://t3.codes).",
          "",
          "```ts",
          "const skip = true",
          "```",
          "",
          "Use `code` too.",
        ].join("\n"),
      ),
    ).toBe("Hello\n\nThis is bold and a link.\n\nUse code too.");
  });

  it("drops image markup but keeps alt text", () => {
    expect(markdownToSpeechText("See ![diagram](./plot.png) here.")).toBe("See diagram here.");
  });
});

describe("splitSpeechChunks", () => {
  it("keeps a short reply as one chunk", () => {
    expect(splitSpeechChunks("Hello world.")).toEqual(["Hello world."]);
  });

  it("splits on sentences so the first clip can play early", () => {
    const chunks = splitSpeechChunks(
      "First sentence is short. Second sentence is also short. Third one lands in the next clip because the budget is tiny.",
      50,
    );
    expect(chunks[0]).toBe("First sentence is short.");
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join(" ")).toContain("Third one lands");
  });

  it("breaks an oversized sentence on word boundaries", () => {
    const chunks = splitSpeechChunks("alpha beta gamma delta epsilon zeta", 12);
    expect(chunks.every((chunk) => chunk.length <= 12 || !chunk.includes(" "))).toBe(true);
    expect(chunks.join(" ")).toBe("alpha beta gamma delta epsilon zeta");
  });

  it("covers a long reply without dropping words", () => {
    const text = Array.from({ length: 40 }, (_, index) => `Sentence number ${index} is here.`).join(
      " ",
    );
    const chunks = splitSpeechChunks(text, 80);
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.join(" ")).toBe(text);
  });
});

describe("speech timing", () => {
  it("estimates a longer duration for more words and a slower rate", () => {
    const short = estimateSpeechDurationMs("one two three", 1);
    const long = estimateSpeechDurationMs("one two three four five six", 1);
    const slow = estimateSpeechDurationMs("one two three four five six", 0.5);
    expect(long).toBeGreaterThan(short);
    expect(slow).toBeGreaterThan(long);
  });

  it("snaps seek targets onto word starts", () => {
    const text = "alpha beta gamma";
    expect(snapToWordStart(text, 0)).toBe(0);
    expect(snapToWordStart(text, 7)).toBe(6);
    expect(snapToWordStart(text, text.length)).toBe(text.length);
  });

  it("round-trips elapsed time through a character offset", () => {
    const text = Array.from({ length: 80 }, (_, index) => `word${index}`).join(" ");
    const durationMs = estimateSpeechDurationMs(text, 1);
    const elapsedMs = Math.round(durationMs / 2);
    const charIndex = charIndexForElapsedMs(text, elapsedMs, 1);
    const restored = elapsedMsForCharIndex(text, charIndex, 1);
    expect(Math.abs(restored - elapsedMs)).toBeLessThan(2_000);
  });

  it("clamps skip-ahead inside the utterance", () => {
    expect(clampSeekMs(1_000, 10_000, TTS_SEEK_STEP_MS)).toBe(10_000);
    expect(clampSeekMs(2_000, 10_000, -TTS_SEEK_STEP_MS)).toBe(0);
    expect(clampSeekMs(5_000, 10_000, TTS_SEEK_STEP_MS)).toBe(10_000);
    expect(clampSeekMs(5_000, 40_000, TTS_SEEK_STEP_MS)).toBe(20_000);
  });

  it("formats a compact playback clock", () => {
    expect(formatPlaybackClock(0)).toBe("0:00");
    expect(formatPlaybackClock(1_500)).toBe("0:01");
    expect(formatPlaybackClock(75_000)).toBe("1:15");
  });

  it("snaps rates onto one decimal so slider values survive the schema", () => {
    expect(snapTtsRate(1.20000000004)).toBe(1.2);
    expect(snapTtsRate(0.55)).toBe(0.6);
  });
});

describe("voice selection", () => {
  it("prefers local voices when any exist", () => {
    const voices = selectSpeakableVoices([
      {
        uri: "remote",
        name: "Cloud",
        lang: "en-US",
        localService: false,
        default: true,
      },
      {
        uri: "local",
        name: "Samantha",
        lang: "en-US",
        localService: true,
        default: false,
      },
    ]);
    expect(voices.map((voice) => voice.uri)).toEqual(["local"]);
  });

  it("falls back to every voice when the engine reports none as local", () => {
    const voices = [
      {
        uri: "remote",
        name: "Cloud",
        lang: "en-US",
        localService: false,
        default: true,
      },
    ];
    expect(selectSpeakableVoices(voices)).toEqual(voices);
  });

  it("sorts matching locale voices first", () => {
    const sorted = sortTtsVoices(
      [
        {
          uri: "fr",
          name: "Thomas",
          lang: "fr-FR",
          localService: true,
          default: false,
        },
        {
          uri: "en",
          name: "Daniel",
          lang: "en-GB",
          localService: true,
          default: false,
        },
      ],
      "en-US",
    );
    expect(sorted[0]?.uri).toBe("en");
  });
});
