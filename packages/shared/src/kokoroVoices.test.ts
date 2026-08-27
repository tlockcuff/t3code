import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_KOKORO_VOICE_ID,
  formatKokoroVoiceLabel,
  KOKORO_VOICES,
  resolveKokoroVoiceId,
} from "./kokoroVoices.ts";

describe("resolveKokoroVoiceId", () => {
  it("keeps a known Kokoro voice", () => {
    expect(resolveKokoroVoiceId("am_michael")).toBe("am_michael");
  });

  it("falls back to Heart for empty or unknown ids", () => {
    expect(resolveKokoroVoiceId("")).toBe(DEFAULT_KOKORO_VOICE_ID);
    expect(resolveKokoroVoiceId("com.apple.voice.compact.en-US.Samantha")).toBe(
      DEFAULT_KOKORO_VOICE_ID,
    );
  });

  it("labels voices with accent and gender", () => {
    const heart = KOKORO_VOICES.find((voice) => voice.uri === "af_heart");
    const emma = KOKORO_VOICES.find((voice) => voice.uri === "bf_emma");
    expect(heart ? formatKokoroVoiceLabel(heart) : null).toBe("Heart · American Female");
    expect(emma ? formatKokoroVoiceLabel(emma) : null).toBe("Emma · British Female");
  });
});
