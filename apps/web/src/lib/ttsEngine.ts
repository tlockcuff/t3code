/**
 * Which speech engine this browser can actually run.
 *
 * Kokoro is only viable on WebGPU. On the WASM backend it is CPU-only and
 * single-threaded (no COOP/COEP means no SharedArrayBuffer), which generates
 * slower than real time — playback starves mid-reply. Browsers without WebGPU
 * therefore fall back to the OS voices rather than a synthesizer that stalls.
 */
export type TtsEngineKind = "kokoro" | "system" | "none";

export function detectTtsEngine(): TtsEngineKind {
  if (typeof window === "undefined") {
    return "none";
  }
  if (hasWebGpu() && typeof Worker !== "undefined" && typeof AudioContext !== "undefined") {
    return "kokoro";
  }
  if (typeof window.speechSynthesis !== "undefined") {
    return "system";
  }
  return "none";
}

function hasWebGpu(): boolean {
  return typeof navigator !== "undefined" && "gpu" in navigator && navigator.gpu != null;
}

/**
 * WebGPU adapters can be advertised but fail to initialize (blocklisted driver,
 * headless). Confirm one before committing to a 100 MB model download.
 */
export async function confirmWebGpuAdapter(): Promise<boolean> {
  if (!hasWebGpu()) {
    return false;
  }
  try {
    const adapter = await navigator.gpu.requestAdapter();
    return adapter != null;
  } catch {
    return false;
  }
}
