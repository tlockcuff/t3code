import { describe, expect, it } from "vite-plus/test";

import { bufferStatus, realTimeFactor } from "./ttsBuffer.ts";

describe("bufferStatus", () => {
  it("holds playback until enough audio is queued ahead", () => {
    const status = bufferStatus({
      generatedMs: 1_500,
      elapsedMs: 0,
      generationComplete: false,
      startLeadMs: 4_000,
    });
    expect(status.canStart).toBe(false);
    expect(status.bufferedAheadMs).toBe(1_500);
  });

  it("starts once the lead is met", () => {
    expect(
      bufferStatus({
        generatedMs: 4_200,
        elapsedMs: 0,
        generationComplete: false,
        startLeadMs: 4_000,
      }).canStart,
    ).toBe(true);
  });

  it("starts a short reply that finished generating below the lead", () => {
    expect(
      bufferStatus({
        generatedMs: 900,
        elapsedMs: 0,
        generationComplete: true,
        startLeadMs: 4_000,
      }).canStart,
    ).toBe(true);
  });

  it("reports starving when the playhead catches up to generation", () => {
    const status = bufferStatus({
      generatedMs: 10_000,
      elapsedMs: 9_500,
      generationComplete: false,
      lowWaterMs: 2_000,
    });
    expect(status.starving).toBe(true);
    expect(status.bufferedAheadMs).toBe(500);
  });

  it("is never starving once generation is complete", () => {
    expect(
      bufferStatus({
        generatedMs: 10_000,
        elapsedMs: 9_990,
        generationComplete: true,
        lowWaterMs: 2_000,
      }).starving,
    ).toBe(false);
  });

  it("clamps a playhead past the generated end to zero", () => {
    expect(
      bufferStatus({ generatedMs: 1_000, elapsedMs: 5_000, generationComplete: false })
        .bufferedAheadMs,
    ).toBe(0);
  });
});

describe("realTimeFactor", () => {
  it("reports faster than real time when generation outruns playback", () => {
    expect(realTimeFactor(30_000, 10_000)).toBe(3);
  });

  it("reports slower than real time when generation lags", () => {
    expect(realTimeFactor(5_000, 10_000)).toBe(0.5);
  });

  it("returns zero before any wall-clock time has passed", () => {
    expect(realTimeFactor(1_000, 0)).toBe(0);
  });
});
