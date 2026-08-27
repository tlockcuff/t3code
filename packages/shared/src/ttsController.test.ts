import { describe, expect, it, vi } from "vite-plus/test";

import { createTtsPlaybackController, type SpeechEngineHandle } from "./ttsController.ts";

function createFakeHandle() {
  let current: Parameters<SpeechEngineHandle["speak"]>[0] | null = null;
  const handle: SpeechEngineHandle & {
    fireBoundary: (charIndex: number) => void;
    fireEnd: () => void;
    fireError: (message: string) => void;
  } = {
    getVoices: () => [
      {
        voiceURI: "local-en",
        name: "Samantha",
        lang: "en-US",
        localService: true,
        default: true,
      },
      {
        voiceURI: "cloud-en",
        name: "Google",
        lang: "en-US",
        localService: false,
        default: false,
      },
    ],
    onVoicesChanged: (listener) => {
      return () => {
        void listener;
      };
    },
    speak: (utterance) => {
      current = utterance;
    },
    cancel: vi.fn(() => {
      current = null;
    }),
    fireBoundary: (charIndex) => current?.onBoundary(charIndex),
    fireEnd: () => current?.onEnd(),
    fireError: (message) => current?.onError(message),
  };
  return handle;
}

describe("createTtsPlaybackController", () => {
  it("speaks stripped markdown and reports duration", () => {
    const handle = createFakeHandle();
    const controller = createTtsPlaybackController(handle, () => 1_000);

    controller.speak({
      messageId: "msg-1",
      markdown: "**Hello** world",
      voiceUri: "local-en",
      rate: 1,
    });

    const state = controller.getState();
    expect(state.status).toBe("playing");
    expect(state.messageId).toBe("msg-1");
    expect(state.spokenText).toBe("Hello world");
    expect(state.durationMs).toBeGreaterThan(0);
    expect(state.elapsedMs).toBe(0);
  });

  it("pauses by stopping the utterance and resumes from that offset", () => {
    const handle = createFakeHandle();
    const controller = createTtsPlaybackController(handle, () => 1_000);
    controller.speak({
      messageId: "msg-1",
      markdown: "Hello world from the agent",
      voiceUri: "local-en",
      rate: 1,
    });
    controller.pause();
    expect(controller.getState().status).toBe("paused");
    expect(handle.cancel).toHaveBeenCalled();
    controller.resume();
    expect(controller.getState().status).toBe("playing");
  });

  it("seeks by restarting the remaining text", () => {
    const handle = createFakeHandle();
    const controller = createTtsPlaybackController(handle, () => 1_000);
    controller.speak({
      messageId: "msg-1",
      markdown: Array.from({ length: 80 }, (_, index) => `word${index}`).join(" "),
      voiceUri: "local-en",
      rate: 1,
    });
    controller.seekTo(15_000);
    expect(handle.cancel).toHaveBeenCalled();
    expect(controller.getState().status).toBe("playing");
    expect(controller.getState().elapsedMs).toBeGreaterThan(0);
  });

  it("returns idle after the utterance ends", () => {
    const handle = createFakeHandle();
    const controller = createTtsPlaybackController(handle, () => 1_000);
    controller.speak({
      messageId: "msg-1",
      markdown: "Hello world",
      voiceUri: "local-en",
      rate: 1,
    });
    handle.fireEnd();
    expect(controller.getState().status).toBe("idle");
    expect(controller.getState().messageId).toBeNull();
  });

  it("lists local voices only when the engine has them", () => {
    const handle = createFakeHandle();
    const controller = createTtsPlaybackController(handle);
    expect(controller.listVoices("en-US").map((voice) => voice.uri)).toEqual(["local-en"]);
  });

  it("ignores empty messages", () => {
    const handle = createFakeHandle();
    const controller = createTtsPlaybackController(handle);
    controller.speak({
      messageId: "msg-1",
      markdown: "```ts\nconst x = 1\n```",
      voiceUri: "local-en",
      rate: 1,
    });
    expect(controller.getState()).toMatchObject({
      status: "idle",
      error: "Nothing to read.",
    });
  });
});
