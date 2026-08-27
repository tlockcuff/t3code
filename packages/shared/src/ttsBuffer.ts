/**
 * Buffer-ahead policy for streamed speech.
 *
 * Chunk size alone cannot prevent a stall: if the synthesizer is slower than
 * real time, playback always catches up eventually. What prevents a stall is
 * refusing to start until there is enough audio queued ahead of the playhead,
 * and measuring whether generation is actually keeping up.
 */

/** Seconds of audio that must exist before playback starts. */
export const START_LEAD_MS = 4_000;
/** Below this much audio ahead of the playhead, generation is falling behind. */
export const LOW_WATER_MS = 2_000;

export interface BufferStatus {
  readonly bufferedAheadMs: number;
  readonly canStart: boolean;
  readonly starving: boolean;
}

export function bufferStatus(input: {
  readonly generatedMs: number;
  readonly elapsedMs: number;
  readonly generationComplete: boolean;
  readonly startLeadMs?: number;
  readonly lowWaterMs?: number;
}): BufferStatus {
  const startLeadMs = input.startLeadMs ?? START_LEAD_MS;
  const lowWaterMs = input.lowWaterMs ?? LOW_WATER_MS;
  const bufferedAheadMs = Math.max(0, input.generatedMs - input.elapsedMs);
  return {
    bufferedAheadMs,
    // Once generation is done there is nothing left to wait for, however short.
    canStart: input.generationComplete || bufferedAheadMs >= startLeadMs,
    starving: !input.generationComplete && bufferedAheadMs < lowWaterMs,
  };
}

/**
 * Observed synthesis speed as a multiple of real time. Above 1 means the
 * engine produces audio faster than it is consumed, so streaming is safe.
 */
export function realTimeFactor(generatedMs: number, elapsedWallClockMs: number): number {
  if (elapsedWallClockMs <= 0) {
    return 0;
  }
  return generatedMs / elapsedWallClockMs;
}
