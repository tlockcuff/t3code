export interface TimedClip {
  readonly durationMs: number;
}

export type ClipEndedAction = "play-next" | "wait" | "finish";

export function clipDurationMs(clips: ReadonlyArray<TimedClip>): number {
  return clips.reduce((sum, clip) => sum + clip.durationMs, 0);
}

/** Find the clip and offset for a global playback position. */
export function locatePlaybackClip(
  clips: ReadonlyArray<TimedClip>,
  elapsedMs: number,
): { readonly index: number; readonly offsetMs: number } | null {
  if (clips.length === 0) {
    return null;
  }
  const total = clipDurationMs(clips);
  const target = Math.min(Math.max(0, elapsedMs), Math.max(0, total - 1));
  let cursor = 0;
  for (let index = 0; index < clips.length; index += 1) {
    const durationMs = clips[index]?.durationMs ?? 0;
    if (target < cursor + durationMs || index === clips.length - 1) {
      return { index, offsetMs: Math.max(0, target - cursor) };
    }
    cursor += durationMs;
  }
  return { index: clips.length - 1, offsetMs: 0 };
}

export function decideAfterClipEnded(
  clipIndex: number,
  clipCount: number,
  generationComplete: boolean,
): ClipEndedAction {
  if (clipIndex + 1 < clipCount) {
    return "play-next";
  }
  if (generationComplete) {
    return "finish";
  }
  return "wait";
}

/**
 * Where a clip sits on the gapless timeline. Clips are scheduled back to back,
 * so a clip's start is just the sum of every clip before it.
 */
export interface ScheduledClip extends TimedClip {
  readonly startMs: number;
}

/** Lay clips end to end so playback has no seam between them. */
export function scheduleClips(clips: ReadonlyArray<TimedClip>): ScheduledClip[] {
  const scheduled: ScheduledClip[] = [];
  let cursor = 0;
  for (const clip of clips) {
    scheduled.push({ durationMs: clip.durationMs, startMs: cursor });
    cursor += clip.durationMs;
  }
  return scheduled;
}

/**
 * Which clips still need scheduling for a play that starts at `fromMs`, and
 * where inside the first of them playback should begin. Clips already fully
 * behind the cursor are skipped; the rest queue in order with no gap.
 */
export function planPlaybackFrom(
  clips: ReadonlyArray<TimedClip>,
  fromMs: number,
): {
  readonly startIndex: number;
  readonly offsetMs: number;
  readonly items: ReadonlyArray<{
    readonly index: number;
    readonly whenMs: number;
    readonly offsetMs: number;
  }>;
} {
  const scheduled = scheduleClips(clips);
  const total = clipDurationMs(clips);
  const target = Math.min(Math.max(0, fromMs), Math.max(0, total));
  const items: { index: number; whenMs: number; offsetMs: number }[] = [];
  let startIndex = clips.length;
  let offsetMs = 0;

  for (let index = 0; index < scheduled.length; index += 1) {
    const clip = scheduled[index];
    if (!clip) {
      continue;
    }
    const endMs = clip.startMs + clip.durationMs;
    if (endMs <= target) {
      continue;
    }
    if (items.length === 0) {
      startIndex = index;
      offsetMs = Math.max(0, target - clip.startMs);
      items.push({ index, whenMs: 0, offsetMs });
      continue;
    }
    items.push({ index, whenMs: Math.max(0, clip.startMs - target), offsetMs: 0 });
  }

  return { startIndex, offsetMs, items };
}

/** Kokoro/transformers may hand back RawAudio, a tensor, or a typed array. */
export function extractPcmSamples(audio: unknown): {
  readonly samples: Float32Array;
  readonly sampleRate: number;
} {
  const record = isRecord(audio) ? audio : null;
  const nested = record && "audio" in record ? record.audio : audio;
  const source =
    isRecord(nested) && "data" in nested && !isTypedArray(nested) ? nested.data : nested;
  return {
    samples: toFloat32Samples(source),
    sampleRate:
      typeof record?.sampling_rate === "number" && record.sampling_rate > 0
        ? record.sampling_rate
        : 24_000,
  };
}

function toFloat32Samples(source: unknown): Float32Array {
  if (source instanceof Float32Array) {
    return source.slice();
  }
  if (isTypedArray(source)) {
    return new Float32Array(source as ArrayLike<number>);
  }
  if (Array.isArray(source)) {
    return new Float32Array(source);
  }
  return new Float32Array(0);
}

function isTypedArray(value: unknown): value is ArrayLike<number> & ArrayBufferView {
  return ArrayBuffer.isView(value) && typeof (value as { length?: unknown }).length === "number";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
