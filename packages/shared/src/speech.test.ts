import { describe, expect, it } from "vite-plus/test";

import {
  charIndexForElapsedMs,
  clampSeekMs,
  elapsedMsForCharIndex,
  estimateSpeechDurationMs,
  formatPlaybackClock,
  markdownToSpeechText,
  selectSpeakableVoices,
  splitSpeechChunks,
  snapToWordStart,
  snapTtsRate,
  sortTtsVoices,
  TTS_SEEK_STEP_MS,
} from "./speech.ts";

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
