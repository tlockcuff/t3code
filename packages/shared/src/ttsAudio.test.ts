import { describe, expect, it } from "vite-plus/test";

import {
  clipDurationMs,
  decideAfterClipEnded,
  extractPcmSamples,
  locatePlaybackClip,
  planPlaybackFrom,
  scheduleClips,
} from "./ttsAudio.ts";

describe("locatePlaybackClip", () => {
  const clips = [{ durationMs: 1_000 }, { durationMs: 2_000 }, { durationMs: 500 }];

  it("sums clip durations", () => {
    expect(clipDurationMs(clips)).toBe(3_500);
  });

  it("maps a global timestamp onto a clip offset", () => {
    expect(locatePlaybackClip(clips, 0)).toEqual({ index: 0, offsetMs: 0 });
    expect(locatePlaybackClip(clips, 1_200)).toEqual({ index: 1, offsetMs: 200 });
    expect(locatePlaybackClip(clips, 3_400)).toEqual({ index: 2, offsetMs: 400 });
  });

  it("returns null when there is nothing to play", () => {
    expect(locatePlaybackClip([], 100)).toBeNull();
  });
});

describe("decideAfterClipEnded", () => {
  it("advances when the next clip is already queued", () => {
    expect(decideAfterClipEnded(0, 2, false)).toBe("play-next");
  });

  it("waits when this was the last clip so far", () => {
    expect(decideAfterClipEnded(0, 1, false)).toBe("wait");
  });

  it("finishes when generation is done and nothing remains", () => {
    expect(decideAfterClipEnded(1, 2, true)).toBe("finish");
  });
});

describe("extractPcmSamples", () => {
  it("copies RawAudio-shaped float32 samples", () => {
    const audio = { audio: new Float32Array([0, 0.5, -1]), sampling_rate: 24_000 };
    const extracted = extractPcmSamples(audio);
    expect(Array.from(extracted.samples)).toEqual([0, 0.5, -1]);
    expect(extracted.sampleRate).toBe(24_000);
    expect(extracted.samples).not.toBe(audio.audio);
  });

  it("flattens a tensor-like { data } payload", () => {
    const extracted = extractPcmSamples({
      audio: { data: new Float32Array([1, 0, -1]) },
      sampling_rate: 16_000,
    });
    expect(Array.from(extracted.samples)).toEqual([1, 0, -1]);
    expect(extracted.sampleRate).toBe(16_000);
  });

  it("returns empty samples for unknown shapes", () => {
    expect(extractPcmSamples(null).samples.length).toBe(0);
  });
});

describe("scheduleClips", () => {
  it("lays clips end to end so playback has no seam", () => {
    expect(
      scheduleClips([{ durationMs: 1_000 }, { durationMs: 500 }, { durationMs: 250 }]),
    ).toEqual([
      { durationMs: 1_000, startMs: 0 },
      { durationMs: 500, startMs: 1_000 },
      { durationMs: 250, startMs: 1_500 },
    ]);
  });

  it("returns nothing for an empty timeline", () => {
    expect(scheduleClips([])).toEqual([]);
  });
});

describe("planPlaybackFrom", () => {
  const clips = [{ durationMs: 1_000 }, { durationMs: 2_000 }, { durationMs: 500 }];

  it("queues every clip back to back from the start", () => {
    const plan = planPlaybackFrom(clips, 0);
    expect(plan.startIndex).toBe(0);
    expect(plan.offsetMs).toBe(0);
    expect(plan.items).toEqual([
      { index: 0, whenMs: 0, offsetMs: 0 },
      { index: 1, whenMs: 1_000, offsetMs: 0 },
      { index: 2, whenMs: 3_000, offsetMs: 0 },
    ]);
  });

  it("skips clips fully behind the cursor and offsets into the first live one", () => {
    const plan = planPlaybackFrom(clips, 1_200);
    expect(plan.startIndex).toBe(1);
    expect(plan.offsetMs).toBe(200);
    expect(plan.items).toEqual([
      { index: 1, whenMs: 0, offsetMs: 200 },
      { index: 2, whenMs: 1_800, offsetMs: 0 },
    ]);
  });

  it("schedules the remaining clips relative to the seek point", () => {
    const plan = planPlaybackFrom(clips, 3_100);
    expect(plan.items).toEqual([{ index: 2, whenMs: 0, offsetMs: 100 }]);
  });

  it("returns nothing to schedule past the end", () => {
    expect(planPlaybackFrom(clips, 99_999).items).toEqual([]);
    expect(planPlaybackFrom([], 0).items).toEqual([]);
  });
});
