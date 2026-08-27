/// <reference lib="webworker" />

import { env, KokoroTTS } from "kokoro-js";
import { KOKORO_MODEL_ID, resolveKokoroVoiceId } from "@t3tools/shared/kokoroVoices";
import { splitSpeechChunks } from "@t3tools/shared/speech";
import { extractPcmSamples } from "@t3tools/shared/ttsAudio";

import type { KokoroWorkerRequest, KokoroWorkerResponse } from "./kokoroWorkerProtocol";

/**
 * WebGPU only. On the WASM backend Kokoro runs single-threaded on the CPU and
 * generates slower than real time, so playback starves part way through a
 * reply; browsers without WebGPU use the OS voices instead. fp16 is the right
 * dtype for GPU — q8 exists for CPU size, and on WASM it is actually slower
 * than fp32 because there are no optimized int8 kernels there.
 */
const DEVICE = "webgpu" as const;
const DTYPE = "fp16" as const;
/** Sentence-sized: first audio should arrive fast; the lead buffer prevents stalls. */
const CHUNK_CHARS = 240;

let model: KokoroTTS | null = null;
let loadPromise: Promise<KokoroTTS> | null = null;
let activeRequestId = 0;
let workQueue: Promise<void> = Promise.resolve();

function post(message: KokoroWorkerResponse, transfer: Transferable[] = []): void {
  (self as DedicatedWorkerGlobalScope).postMessage(message, transfer);
}

/**
 * The WebGPU backend is the JSEP build, which still fetches an ONNX Runtime
 * WASM glue module. Point it at our same-origin copy — the default is a public
 * CDN, which fails offline, under a strict CSP, and in the desktop app.
 */
function applyWasmPaths(wasmPaths: string): void {
  env.wasmPaths = wasmPaths;
}

async function loadModel(wasmPaths: string): Promise<KokoroTTS> {
  applyWasmPaths(wasmPaths);
  if (model) {
    return model;
  }
  if (loadPromise) {
    return loadPromise;
  }
  loadPromise = KokoroTTS.from_pretrained(KOKORO_MODEL_ID, {
    dtype: DTYPE,
    device: DEVICE,
    progress_callback: (progress: { status?: string; loaded?: number; total?: number }) => {
      if (progress.status !== "progress" || !progress.total) {
        return;
      }
      post({
        type: "progress",
        loaded: progress.loaded ?? 0,
        total: progress.total,
      });
    },
  })
    .then((tts) => {
      model = tts;
      return tts;
    })
    .catch((cause: unknown) => {
      loadPromise = null;
      throw cause;
    });
  return loadPromise;
}

self.onmessage = (event: MessageEvent<KokoroWorkerRequest>) => {
  const request = event.data;
  if (request.type === "generate") {
    activeRequestId = request.requestId;
  }
  workQueue = workQueue.then(
    () => handleRequest(request),
    () => handleRequest(request),
  );
};

async function handleRequest(request: KokoroWorkerRequest): Promise<void> {
  try {
    applyWasmPaths(request.wasmPaths);
    if (request.type === "load") {
      await loadModel(request.wasmPaths);
      post({ type: "ready", requestId: request.requestId });
      return;
    }
    if (request.requestId !== activeRequestId) {
      return;
    }

    const tts = await loadModel(request.wasmPaths);
    const voice = resolveKokoroVoiceId(request.voice) as "af_heart";
    // The tokenizer truncates at 509 tokens, so a long reply must be split
    // regardless; sentence-sized chunks also let the first clip play sooner.
    const chunks = splitSpeechChunks(request.text, CHUNK_CHARS);
    post({ type: "chunk-count", requestId: request.requestId, count: chunks.length });

    for (const chunk of chunks) {
      if (request.requestId !== activeRequestId) {
        return;
      }
      const audio = await tts.generate(chunk, { voice, speed: request.speed });
      if (request.requestId !== activeRequestId) {
        return;
      }
      const { samples, sampleRate } = extractPcmSamples(audio);
      if (samples.length === 0) {
        continue;
      }
      post(
        {
          type: "chunk",
          requestId: request.requestId,
          samples,
          sampleRate,
        },
        [samples.buffer],
      );
    }
    if (request.requestId === activeRequestId) {
      post({ type: "done", requestId: request.requestId });
    }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "Kokoro failed to generate speech.";
    post({ type: "error", requestId: request.requestId, message });
  }
}
