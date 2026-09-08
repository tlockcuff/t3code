/**
 * Read-aloud playback.
 *
 * Two engines, picked by capability. Kokoro runs locally on WebGPU and gives
 * the best voice; its PCM is scheduled on a Web Audio timeline so consecutive
 * clips play with no seam, and playback only starts once enough audio is queued
 * ahead that generation will not be overtaken. Browsers without WebGPU use the
 * OS voices, which start instantly and cannot starve.
 */
import { create } from "zustand";
import {
  DEFAULT_KOKORO_VOICE_ID,
  formatKokoroVoiceLabel,
  KOKORO_VOICES,
  resolveKokoroVoiceId,
} from "@t3tools/shared/kokoroVoices";
import {
  charIndexForElapsedMs,
  estimateSpeechDurationMs,
  markdownToSpeechText,
  type TtsVoiceOption,
} from "@t3tools/shared/speech";
import { bufferStatus } from "@t3tools/shared/ttsBuffer";
import { clipDurationMs, planPlaybackFrom } from "@t3tools/shared/ttsAudio";
import {
  IDLE_TTS_PLAYBACK_STATE,
  type TtsPlaybackState,
  type TtsSpeakInput,
} from "@t3tools/shared/ttsController";
import { pcmDurationMs } from "@t3tools/shared/wav";

import { stackedThreadToast, toastManager } from "~/components/ui/toast";

import { resolveOnnxWasmBaseUrl } from "./onnxWasmAssets";
import { confirmWebGpuAdapter, detectTtsEngine, type TtsEngineKind } from "./ttsEngine";
import {
  cancelSystemSpeech,
  listSystemVoices,
  speakWithSystemVoice,
  subscribeSystemVoices,
  systemSpeechAvailable,
} from "./systemSpeech";
import type { KokoroWorkerRequest, KokoroWorkerResponse } from "./kokoroWorkerProtocol";

export type { TtsPlaybackState, TtsSpeakInput, TtsStatus } from "@t3tools/shared/ttsController";

const PREVIEW_TEXT = "This is the T3 Code read aloud voice.";
/** Small lead so the first source starts cleanly rather than mid-quantum. */
const SCHEDULE_LEAD_SECONDS = 0.02;

interface PlaybackClip {
  readonly buffer: AudioBuffer;
  readonly durationMs: number;
}

export const useTtsPlaybackStore = create<TtsPlaybackState>(() => IDLE_TTS_PLAYBACK_STATE);

function emit(next: TtsPlaybackState): void {
  useTtsPlaybackStore.setState(next);
}

function currentState(): TtsPlaybackState {
  return useTtsPlaybackStore.getState();
}

function patch(partial: Partial<TtsPlaybackState>): void {
  emit({ ...currentState(), ...partial });
}

let engine: TtsEngineKind | null = null;
/** Kept so a Kokoro init failure can be retried on the OS voices. */
let pendingInput: TtsSpeakInput | null = null;

function activeEngine(): TtsEngineKind {
  if (engine === null) {
    engine = detectTtsEngine();
  }
  return engine;
}

/**
 * Kokoro can fail after we have already committed to it: a browser may
 * advertise WebGPU but fail to create an adapter, or the ONNX runtime assets
 * may not load. Rather than surfacing a dead end, drop to the OS voices for
 * the rest of the session and speak the message that was requested.
 */
function demoteToSystemVoices(reason: string): boolean {
  if (!systemSpeechAvailable()) {
    return false;
  }
  engine = "system";
  worker?.terminate();
  worker = null;
  const retry = pendingInput;
  pendingInput = null;
  console.warn(`[read-aloud] Falling back to system voices: ${reason}`);
  if (retry) {
    speakTts(retry);
  } else if (currentState().status !== "idle") {
    // Nothing to replay, but a session was in flight; clear it rather than
    // leaving a spinner up. A prewarm-time demotion has nothing to reset.
    emit({ ...IDLE_TTS_PLAYBACK_STATE });
  }
  return true;
}

// ---------------------------------------------------------------------------
// Kokoro (WebGPU) state
// ---------------------------------------------------------------------------

let requestId = 0;
let worker: Worker | null = null;
let context: AudioContext | null = null;
let clips: PlaybackClip[] = [];
let generationComplete = false;
let expectedChunks = 0;

/** Sources currently queued on the timeline, so a seek/stop can cancel them. */
let scheduled: { readonly index: number; readonly node: AudioBufferSourceNode }[] = [];
/** Index of the first clip not yet scheduled; generation appends past it. */
let scheduledThrough = 0;
/** Timeline anchor: context time that corresponds to `anchorElapsedMs`. */
let anchorContextTime = 0;
let anchorElapsedMs = 0;
let playing = false;
/** Bumped whenever the schedule is torn down so stale `onended` is ignored. */
let scheduleSession = 0;

// ---------------------------------------------------------------------------
// System-voice state
// ---------------------------------------------------------------------------

let systemGeneration = 0;
let systemText = "";
let systemRate = 1;
let systemVoiceUri = "";
let systemCharOffset = 0;
let systemStartedAtMs = 0;
let systemStartElapsedMs = 0;

/**
 * Kokoro emits 24 kHz PCM. An AudioContext left at the device rate (usually
 * 48 kHz) is only required to resample by spec — WebKit does not, and plays the
 * clip at the context rate instead: double speed, an octave high. Pin the
 * context to the audio's own rate so no cross-rate playback can happen.
 */
const KOKORO_SAMPLE_RATE = 24_000;

function getContext(sampleRate: number = KOKORO_SAMPLE_RATE): AudioContext | null {
  if (typeof AudioContext === "undefined") {
    return null;
  }
  // A context cannot change rate after construction, so a clip at a different
  // rate needs a fresh one. Only reachable if the engine's output rate changes.
  // Nodes belong to the old context, so drop the schedule before closing it.
  if (context && context.sampleRate !== sampleRate) {
    const stale = context;
    clearSchedule();
    context = null;
    void stale.close();
  }
  if (!context) {
    context = new AudioContext({ sampleRate });
  }
  return context;
}

function totalDurationMs(): number {
  return clipDurationMs(clips);
}

/**
 * Total runtime of the reply. While generating, the known clips only cover part
 * of it, so the rest is estimated from the remaining text — otherwise the
 * scrubber would rescale on every chunk.
 */
function projectedDurationMs(): number {
  const generated = totalDurationMs();
  if (generationComplete || expectedChunks === 0) {
    return generated;
  }
  const produced = clips.length;
  if (produced === 0) {
    return generated;
  }
  return Math.round((generated / produced) * expectedChunks);
}

function liveElapsedMs(): number {
  if (!playing || !context) {
    return anchorElapsedMs;
  }
  const advancedMs = (context.currentTime - anchorContextTime) * 1000;
  return Math.max(0, Math.min(totalDurationMs(), Math.round(anchorElapsedMs + advancedMs)));
}

function clearSchedule(): void {
  scheduleSession += 1;
  for (const entry of scheduled) {
    entry.node.onended = null;
    try {
      entry.node.stop();
    } catch {
      // Already stopped; a stopped source throws on a second stop().
    }
    entry.node.disconnect();
  }
  scheduled = [];
  scheduledThrough = 0;
}

/** Queue every clip from `fromMs` onward, back to back. */
function scheduleFrom(fromMs: number): void {
  const audioContext = getContext();
  if (!audioContext || clips.length === 0) {
    return;
  }
  clearSchedule();
  const session = scheduleSession;
  const plan = planPlaybackFrom(clips, fromMs);
  if (plan.items.length === 0) {
    return;
  }

  const startTime = audioContext.currentTime + SCHEDULE_LEAD_SECONDS;
  anchorContextTime = startTime;
  anchorElapsedMs = fromMs;

  for (const item of plan.items) {
    const clip = clips[item.index];
    if (!clip) {
      continue;
    }
    const node = audioContext.createBufferSource();
    node.buffer = clip.buffer;
    node.connect(audioContext.destination);
    node.start(startTime + item.whenMs / 1000, item.offsetMs / 1000);
    node.onended = () => {
      if (session !== scheduleSession) {
        return;
      }
      handleClipEnded(item.index);
    };
    scheduled.push({ index: item.index, node });
  }
  scheduledThrough = clips.length;
}

/** Queue clips that arrived after the current schedule was built. */
function scheduleAppended(): void {
  const audioContext = getContext();
  if (!audioContext || scheduledThrough >= clips.length) {
    return;
  }
  const session = scheduleSession;
  let cursorMs = 0;
  for (let index = 0; index < scheduledThrough; index += 1) {
    cursorMs += clips[index]?.durationMs ?? 0;
  }
  for (let index = scheduledThrough; index < clips.length; index += 1) {
    const clip = clips[index];
    if (!clip) {
      continue;
    }
    const whenMs = cursorMs - anchorElapsedMs;
    const node = audioContext.createBufferSource();
    node.buffer = clip.buffer;
    node.connect(audioContext.destination);
    node.start(anchorContextTime + Math.max(0, whenMs) / 1000);
    node.onended = () => {
      if (session !== scheduleSession) {
        return;
      }
      handleClipEnded(index);
    };
    scheduled.push({ index, node });
    cursorMs += clip.durationMs;
  }
  scheduledThrough = clips.length;
}

/** The last scheduled clip finished: either the reply is done or we starved. */
function handleClipEnded(index: number): void {
  if (index < clips.length - 1) {
    return;
  }
  if (generationComplete) {
    finish();
    return;
  }
  playing = false;
  anchorElapsedMs = totalDurationMs();
  patch({ status: "buffering", elapsedMs: anchorElapsedMs });
}

function play(fromMs: number): void {
  const audioContext = getContext();
  if (!audioContext) {
    return;
  }
  playing = true;
  void audioContext.resume().catch(() => undefined);
  scheduleFrom(fromMs);
  patch({
    status: "playing",
    elapsedMs: fromMs,
    durationMs: projectedDurationMs(),
    error: null,
  });
}

function finish(error: string | null = null): void {
  requestId += 1;
  systemGeneration += 1;
  playing = false;
  generationComplete = false;
  expectedChunks = 0;
  clearSchedule();
  clips = [];
  anchorElapsedMs = 0;
  anchorContextTime = 0;
  cancelSystemSpeech();
  emit({ ...IDLE_TTS_PLAYBACK_STATE, error });
  if (error) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Could not read aloud",
        description: error,
      }),
    );
  }
}

function appendClip(samples: Float32Array, sampleRate: number): void {
  const audioContext = getContext(sampleRate);
  if (!audioContext) {
    return;
  }
  // Kokoro produced audio, so it works here; no need to hold the retry.
  pendingInput = null;
  const buffer = audioContext.createBuffer(1, samples.length, sampleRate);
  buffer.getChannelData(0).set(samples);
  clips = [...clips, { buffer, durationMs: pcmDurationMs(samples.length, sampleRate) }];

  const state = currentState();
  if (state.status === "paused") {
    patch({ durationMs: projectedDurationMs() });
    return;
  }

  if (playing) {
    // Extend the timeline without disturbing the source that is already going.
    scheduleAppended();
    patch({ durationMs: projectedDurationMs() });
    return;
  }

  // Not playing: either we have never started, or we starved. Only (re)start
  // once there is enough audio queued ahead to survive the next gap.
  const resumeFrom = state.status === "buffering" ? anchorElapsedMs : 0;
  const status = bufferStatus({
    generatedMs: totalDurationMs(),
    elapsedMs: resumeFrom,
    generationComplete,
  });
  if (status.canStart) {
    play(resumeFrom);
    return;
  }
  patch({
    status: "buffering",
    durationMs: projectedDurationMs(),
    bufferedAheadMs: status.bufferedAheadMs,
  });
}

function handleWorkerMessage(event: MessageEvent<KokoroWorkerResponse>): void {
  const message = event.data;
  if (message.type === "progress") {
    if (currentState().status === "loading") {
      patch({ error: null, loadedBytes: message.loaded, totalBytes: message.total });
    }
    return;
  }
  if (message.type === "ready") {
    return;
  }
  if (!("requestId" in message) || message.requestId !== requestId) {
    return;
  }
  if (message.type === "error") {
    if (demoteToSystemVoices(message.message)) {
      return;
    }
    finish(message.message);
    return;
  }
  if (message.type === "chunk-count") {
    expectedChunks = message.count;
    return;
  }
  if (message.type === "done") {
    generationComplete = true;
    if (clips.length === 0) {
      finish("Nothing to read.");
      return;
    }
    if (!playing) {
      // Starved, or still buffering, but nothing more is coming.
      const state = currentState();
      if (state.status === "buffering") {
        play(anchorElapsedMs);
        return;
      }
      if (state.status !== "paused") {
        finish();
        return;
      }
    }
    patch({ durationMs: totalDurationMs() });
    return;
  }

  if (message.samples.length === 0) {
    return;
  }
  appendClip(message.samples, message.sampleRate);
}

async function ensureWorker(): Promise<Worker> {
  if (worker) {
    return worker;
  }
  const module = await import("./kokoro.worker.ts?worker");
  const next = new module.default();
  next.addEventListener("message", handleWorkerMessage);
  next.addEventListener("error", () => {
    if (demoteToSystemVoices("worker failed to start")) {
      return;
    }
    finish("Kokoro worker failed to start.");
  });
  worker = next;
  return next;
}

function postWorker(request: KokoroWorkerRequest): void {
  const id = request.requestId;
  void ensureWorker()
    .then((instance) => {
      if (id !== requestId && request.type === "generate") {
        return;
      }
      instance.postMessage(request);
    })
    .catch((cause) => {
      if (id !== requestId) {
        return;
      }
      const reason = cause instanceof Error ? cause.message : "Kokoro worker failed to start.";
      if (demoteToSystemVoices(reason)) {
        return;
      }
      finish(reason);
    });
}

// ---------------------------------------------------------------------------
// System-voice playback
// ---------------------------------------------------------------------------

function speakSystemFrom(charOffset: number): void {
  const remaining = systemText.slice(charOffset);
  if (remaining.trim().length === 0) {
    finish();
    return;
  }
  const generation = (systemGeneration += 1);
  systemCharOffset = charOffset;
  systemStartElapsedMs = estimateSystemElapsed(charOffset);
  systemStartedAtMs = Date.now();
  patch({
    status: "playing",
    elapsedMs: systemStartElapsedMs,
    durationMs: estimateSpeechDurationMs(systemText, systemRate),
    error: null,
  });
  speakWithSystemVoice(
    { text: remaining, voiceUri: systemVoiceUri, rate: systemRate },
    {
      onBoundary: (charIndex) => {
        if (generation !== systemGeneration) {
          return;
        }
        systemStartElapsedMs = estimateSystemElapsed(systemCharOffset + Math.max(0, charIndex));
        systemStartedAtMs = Date.now();
        patch({ elapsedMs: systemStartElapsedMs });
      },
      onEnd: () => {
        if (generation !== systemGeneration) {
          return;
        }
        finish();
      },
      onError: (message) => {
        if (generation !== systemGeneration) {
          return;
        }
        finish(message);
      },
    },
  );
}

function estimateSystemElapsed(charIndex: number): number {
  const total = estimateSpeechDurationMs(systemText, systemRate);
  if (systemText.length === 0) {
    return 0;
  }
  return Math.round((Math.min(charIndex, systemText.length) / systemText.length) * total);
}

function liveSystemElapsedMs(): number {
  const total = estimateSpeechDurationMs(systemText, systemRate);
  return Math.min(total, systemStartElapsedMs + Math.max(0, Date.now() - systemStartedAtMs));
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function wasmPathsForPage(): string {
  return resolveOnnxWasmBaseUrl(window.location.href, import.meta.env.BASE_URL || "/");
}

export function getTtsPlaybackState(): TtsPlaybackState {
  const state = currentState();
  if (state.status !== "playing") {
    return state;
  }
  const elapsedMs = activeEngine() === "system" ? liveSystemElapsedMs() : liveElapsedMs();
  return elapsedMs === state.elapsedMs ? state : { ...state, elapsedMs };
}

export function isTtsSupported(): boolean {
  return activeEngine() !== "none";
}

/** True when this browser runs the local Kokoro model rather than OS voices. */
export function usesKokoroEngine(): boolean {
  return activeEngine() === "kokoro";
}

/**
 * Start downloading and initializing Kokoro without speaking, so the model is
 * warm before the first click. No-op on the system-voice path.
 */
export function prewarmTts(): void {
  if (activeEngine() !== "kokoro" || worker) {
    return;
  }
  // A browser can advertise WebGPU and still fail to produce an adapter, so
  // confirm one before pulling down a large model.
  void confirmWebGpuAdapter().then((ok) => {
    if (!ok) {
      demoteToSystemVoices("no WebGPU adapter available");
      return;
    }
    if (activeEngine() === "kokoro" && !worker) {
      postWorker({ type: "load", requestId: 0, wasmPaths: wasmPathsForPage() });
    }
  });
}

export function listTtsVoices(locale = "en-US"): TtsVoiceOption[] {
  if (activeEngine() === "system") {
    return listSystemVoices(locale);
  }
  return KOKORO_VOICES.map((voice) => ({
    uri: voice.uri,
    name: formatKokoroVoiceLabel(voice),
    lang: voice.lang,
    localService: true,
    default: voice.default,
  }));
}

export function subscribeTtsVoices(listener: () => void): () => void {
  if (activeEngine() === "system") {
    return subscribeSystemVoices(listener);
  }
  listener();
  return () => undefined;
}

export function speakTts(input: TtsSpeakInput): void {
  const kind = activeEngine();
  if (kind === "none") {
    emit({ ...IDLE_TTS_PLAYBACK_STATE, error: "Read aloud is not available in this browser." });
    return;
  }
  const spokenText = markdownToSpeechText(input.markdown);
  if (spokenText.length === 0) {
    finish("Nothing to read.");
    return;
  }

  if (kind === "system") {
    systemGeneration += 1;
    cancelSystemSpeech();
    systemText = spokenText;
    systemRate = input.rate;
    systemVoiceUri = input.voiceUri;
    emit({
      ...IDLE_TTS_PLAYBACK_STATE,
      status: "playing",
      messageId: input.messageId,
      spokenText,
      durationMs: estimateSpeechDurationMs(spokenText, input.rate),
    });
    speakSystemFrom(0);
    return;
  }

  pendingInput = input;
  requestId += 1;
  playing = false;
  generationComplete = false;
  expectedChunks = 0;
  clearSchedule();
  clips = [];
  anchorElapsedMs = 0;
  anchorContextTime = 0;
  const id = requestId;
  // Created inside the click so autoplay policy unlocks the context.
  getContext();
  emit({
    ...IDLE_TTS_PLAYBACK_STATE,
    status: "loading",
    messageId: input.messageId,
    spokenText,
  });
  const wasmPaths = wasmPathsForPage();
  postWorker({ type: "load", requestId: id, wasmPaths });
  postWorker({
    type: "generate",
    requestId: id,
    text: spokenText,
    voice: resolveKokoroVoiceId(input.voiceUri),
    speed: input.rate,
    wasmPaths,
  });
}

export function pauseTts(): void {
  const state = currentState();
  if (state.status !== "playing" && state.status !== "buffering") {
    return;
  }
  if (activeEngine() === "system") {
    const elapsedMs = liveSystemElapsedMs();
    systemGeneration += 1;
    cancelSystemSpeech();
    patch({ status: "paused", elapsedMs });
    return;
  }
  const elapsedMs = liveElapsedMs();
  playing = false;
  clearSchedule();
  anchorElapsedMs = elapsedMs;
  patch({ status: "paused", elapsedMs });
}

export function resumeTts(): void {
  const state = currentState();
  if (state.status !== "paused") {
    return;
  }
  if (activeEngine() === "system") {
    speakSystemFrom(charIndexForElapsedMs(systemText, state.elapsedMs, systemRate));
    return;
  }
  if (clips.length === 0) {
    patch({ status: "buffering" });
    return;
  }
  play(Math.min(state.elapsedMs, Math.max(0, totalDurationMs() - 1)));
}

export function toggleTtsPause(): void {
  const status = currentState().status;
  if (status === "paused") {
    resumeTts();
    return;
  }
  if (status === "playing" || status === "buffering") {
    pauseTts();
  }
}

export function stopTts(): void {
  finish();
}

export function seekTtsTo(ms: number): void {
  const state = currentState();
  if (state.status === "idle" || state.status === "loading") {
    return;
  }
  if (activeEngine() === "system") {
    const target = Math.max(0, ms);
    systemGeneration += 1;
    cancelSystemSpeech();
    if (state.status === "paused") {
      patch({ elapsedMs: target });
      return;
    }
    speakSystemFrom(charIndexForElapsedMs(systemText, target, systemRate));
    return;
  }

  const durationMs = totalDurationMs();
  if (durationMs <= 0) {
    return;
  }
  const target = Math.min(Math.max(0, ms), Math.max(0, durationMs - 1));
  if (state.status === "paused") {
    clearSchedule();
    anchorElapsedMs = target;
    patch({ elapsedMs: target });
    return;
  }
  play(target);
}

export function seekTtsBy(deltaMs: number): void {
  const current = getTtsPlaybackState();
  if (current.status === "idle" || current.status === "loading") {
    return;
  }
  seekTtsTo(current.elapsedMs + deltaMs);
}

export function previewTts(input: { readonly voiceUri: string; readonly rate: number }): void {
  speakTts({
    messageId: null,
    markdown: PREVIEW_TEXT,
    voiceUri: input.voiceUri,
    rate: input.rate,
  });
}

export function toggleMessageReadAloud(input: TtsSpeakInput): void {
  const current = currentState();
  if (
    input.messageId !== null &&
    current.messageId === input.messageId &&
    current.status !== "idle"
  ) {
    stopTts();
    return;
  }
  speakTts(input);
}

/** Exposed for settings copy that explains which engine is in use. */
export function systemVoicesAvailable(): boolean {
  return systemSpeechAvailable();
}

export { DEFAULT_KOKORO_VOICE_ID };
