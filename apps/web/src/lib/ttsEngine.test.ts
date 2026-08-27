import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { confirmWebGpuAdapter, detectTtsEngine } from "./ttsEngine";

function setGlobals(input: {
  gpu?: unknown;
  worker?: boolean;
  audioContext?: boolean;
  speechSynthesis?: boolean;
}) {
  vi.stubGlobal("navigator", input.gpu === undefined ? {} : { gpu: input.gpu });
  vi.stubGlobal("Worker", input.worker === false ? undefined : class {});
  vi.stubGlobal("AudioContext", input.audioContext === false ? undefined : class {});
  vi.stubGlobal("window", {
    ...(input.speechSynthesis === false ? {} : { speechSynthesis: {} }),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("detectTtsEngine", () => {
  it("picks Kokoro when WebGPU, workers and audio are all present", () => {
    setGlobals({ gpu: {} });
    expect(detectTtsEngine()).toBe("kokoro");
  });

  it("falls back to system voices without WebGPU", () => {
    setGlobals({});
    expect(detectTtsEngine()).toBe("system");
  });

  it("falls back to system voices when audio output is missing", () => {
    setGlobals({ gpu: {}, audioContext: false });
    expect(detectTtsEngine()).toBe("system");
  });

  it("reports none when nothing can speak", () => {
    setGlobals({ speechSynthesis: false });
    expect(detectTtsEngine()).toBe("none");
  });
});

describe("confirmWebGpuAdapter", () => {
  it("confirms when an adapter is returned", async () => {
    setGlobals({ gpu: { requestAdapter: () => Promise.resolve({}) } });
    expect(await confirmWebGpuAdapter()).toBe(true);
  });

  it("rejects when the browser returns no adapter", async () => {
    setGlobals({ gpu: { requestAdapter: () => Promise.resolve(null) } });
    expect(await confirmWebGpuAdapter()).toBe(false);
  });

  it("rejects when requesting an adapter throws", async () => {
    setGlobals({
      gpu: {
        requestAdapter: () => Promise.reject(new Error("blocklisted driver")),
      },
    });
    expect(await confirmWebGpuAdapter()).toBe(false);
  });

  it("rejects when WebGPU is absent entirely", async () => {
    setGlobals({});
    expect(await confirmWebGpuAdapter()).toBe(false);
  });
});
