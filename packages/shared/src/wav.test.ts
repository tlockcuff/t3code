import { describe, expect, it } from "vite-plus/test";

import { encodePcm16WavBytes, pcmDurationMs } from "./wav.ts";

describe("encodePcm16WavBytes", () => {
  it("writes a mono PCM header for the sample rate and length", () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
    const bytes = encodePcm16WavBytes(samples, 24_000);
    const ascii = (start: number, length: number) =>
      String.fromCharCode(...bytes.slice(start, start + length));

    expect(ascii(0, 4)).toBe("RIFF");
    expect(ascii(8, 4)).toBe("WAVE");
    expect(ascii(12, 4)).toBe("fmt ");
    expect(ascii(36, 4)).toBe("data");
    expect(bytes.byteLength).toBe(44 + samples.length * 2);
    expect(new DataView(bytes.buffer).getUint32(24, true)).toBe(24_000);
    expect(new DataView(bytes.buffer).getUint16(22, true)).toBe(1);
  });

  it("computes clip duration from sample count", () => {
    expect(pcmDurationMs(24_000, 24_000)).toBe(1_000);
    expect(pcmDurationMs(12_000, 24_000)).toBe(500);
  });
});
