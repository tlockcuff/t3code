import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as EffectAcpErrors from "effect-acp/errors";

import {
  applyGrokAcpModelSelection,
  buildGrokAcpSpawnInput,
  extractGrokProposedPlanMarkdown,
  grokSessionMetaFromRuntimeMode,
  resolveGrokAcpBaseModelId,
  resolveGrokAcpRequestedModeId,
  slashCommandsFromAcpAvailableCommands,
} from "./GrokAcpSupport.ts";

describe("resolveGrokAcpBaseModelId", () => {
  it("normalizes empty and custom Grok model ids", () => {
    expect(resolveGrokAcpBaseModelId(undefined)).toBe("grok-4.6");
    expect(resolveGrokAcpBaseModelId("   ")).toBe("grok-4.6");
    expect(resolveGrokAcpBaseModelId("grok-build")).toBe("grok-4.6");
    expect(resolveGrokAcpBaseModelId("  grok-test-custom-model  ")).toBe("grok-test-custom-model");
  });
});

describe("buildGrokAcpSpawnInput", () => {
  it("passes the T3 Code referrer through Grok OAuth env", () => {
    const spawn = buildGrokAcpSpawnInput({ binaryPath: "/usr/local/bin/grok" }, "/tmp/project", {
      XAI_API_KEY: "secret",
      GROK_OAUTH2_REFERRER: "other-client",
    });

    expect(spawn).toEqual({
      command: "/usr/local/bin/grok",
      args: ["agent", "stdio"],
      cwd: "/tmp/project",
      env: {
        XAI_API_KEY: "secret",
        GROK_OAUTH2_REFERRER: "t3code",
      },
    });
  });
});

describe("applyGrokAcpModelSelection", () => {
  const makeRecordingRuntime = (failure?: EffectAcpErrors.AcpError) => {
    const modelCalls: Array<{
      modelId: string;
      options?: { readonly _meta?: { readonly [key: string]: unknown } };
    }> = [];
    const runtime = {
      setSessionModel: (
        modelId: string,
        options?: { readonly _meta?: { readonly [key: string]: unknown } },
      ) =>
        Effect.gen(function* () {
          modelCalls.push({ modelId, ...(options ? { options } : {}) });
          if (failure) return yield* failure;
          return {};
        }),
    };
    return { runtime, modelCalls };
  };

  it.effect("calls session/set_model when the requested model differs from current", () =>
    Effect.gen(function* () {
      const { runtime, modelCalls } = makeRecordingRuntime();
      const result = yield* applyGrokAcpModelSelection({
        runtime,
        currentModelId: "grok-4.6",
        requestedModelId: "grok-mock-alt",
        mapError: (cause) => cause.message,
      });
      expect(modelCalls).toEqual([{ modelId: "grok-mock-alt" }]);
      expect(result).toEqual({ modelId: "grok-mock-alt", effort: undefined, fastMode: undefined });
    }),
  );

  it.effect("skips set_model when requested matches current", () =>
    Effect.gen(function* () {
      const { runtime, modelCalls } = makeRecordingRuntime();
      const result = yield* applyGrokAcpModelSelection({
        runtime,
        currentModelId: "grok-4.6",
        requestedModelId: "grok-4.6",
        mapError: (cause) => cause.message,
      });
      expect(modelCalls).toEqual([]);
      expect(result).toEqual({ modelId: "grok-4.6", effort: undefined, fastMode: undefined });
    }),
  );

  it.effect("skips set_model when no model is requested", () =>
    Effect.gen(function* () {
      const { runtime, modelCalls } = makeRecordingRuntime();
      const result = yield* applyGrokAcpModelSelection({
        runtime,
        currentModelId: "grok-4.6",
        requestedModelId: undefined,
        mapError: (cause) => cause.message,
      });
      expect(modelCalls).toEqual([]);
      expect(result).toEqual({ modelId: "grok-4.6", effort: undefined, fastMode: undefined });
    }),
  );

  it.effect("applies effort via set_model _meta when effort changes on the same model", () =>
    Effect.gen(function* () {
      const { runtime, modelCalls } = makeRecordingRuntime();
      const result = yield* applyGrokAcpModelSelection({
        runtime,
        currentModelId: "grok-4.6",
        currentEffort: "xhigh",
        requestedModelId: "grok-4.6",
        requestedEffort: "low",
        mapError: (cause) => cause.message,
      });
      expect(modelCalls).toEqual([
        {
          modelId: "grok-4.6",
          options: { _meta: { reasoningEffort: "low" } },
        },
      ]);
      expect(result).toEqual({ modelId: "grok-4.6", effort: "low", fastMode: undefined });
    }),
  );

  it.effect("applies model and effort together when both change", () =>
    Effect.gen(function* () {
      const { runtime, modelCalls } = makeRecordingRuntime();
      const result = yield* applyGrokAcpModelSelection({
        runtime,
        currentModelId: "grok-4.6",
        currentEffort: "xhigh",
        requestedModelId: "grok-4.5",
        requestedEffort: "medium",
        mapError: (cause) => cause.message,
      });
      expect(modelCalls).toEqual([
        {
          modelId: "grok-4.5",
          options: { _meta: { reasoningEffort: "medium" } },
        },
      ]);
      expect(result).toEqual({ modelId: "grok-4.5", effort: "medium", fastMode: undefined });
    }),
  );

  it.effect("skips set_model when model and effort already match", () =>
    Effect.gen(function* () {
      const { runtime, modelCalls } = makeRecordingRuntime();
      const result = yield* applyGrokAcpModelSelection({
        runtime,
        currentModelId: "grok-4.6",
        currentEffort: "high",
        requestedModelId: "grok-4.6",
        requestedEffort: "high",
        mapError: (cause) => cause.message,
      });
      expect(modelCalls).toEqual([]);
      expect(result).toEqual({ modelId: "grok-4.6", effort: "high", fastMode: undefined });
    }),
  );

  it.effect("propagates session/set_model failures via mapError", () =>
    Effect.gen(function* () {
      const failure = EffectAcpErrors.AcpRequestError.invalidParams("session id not known");
      const { runtime } = makeRecordingRuntime(failure);
      const error = yield* Effect.flip(
        applyGrokAcpModelSelection({
          runtime,
          currentModelId: "grok-4.6",
          requestedModelId: "grok-mock-alt",
          mapError: (cause) => cause.message,
        }),
      );
      expect(error).toBe(failure.message);
    }),
  );

  it.effect("applies fast mode via set_model _meta.fastMode", () =>
    Effect.gen(function* () {
      const { runtime, modelCalls } = makeRecordingRuntime();
      const result = yield* applyGrokAcpModelSelection({
        runtime,
        currentModelId: "grok-4.6",
        currentFastMode: false,
        requestedModelId: "grok-4.6",
        requestedFastMode: true,
        mapError: (cause) => cause.message,
      });
      expect(modelCalls).toEqual([
        {
          modelId: "grok-4.6",
          options: { _meta: { fastMode: true } },
        },
      ]);
      expect(result).toEqual({ modelId: "grok-4.6", effort: undefined, fastMode: true });
    }),
  );

  it.effect("applies effort and fast mode together", () =>
    Effect.gen(function* () {
      const { runtime, modelCalls } = makeRecordingRuntime();
      const result = yield* applyGrokAcpModelSelection({
        runtime,
        currentModelId: "grok-4.6",
        currentEffort: "xhigh",
        currentFastMode: false,
        requestedModelId: "grok-4.6",
        requestedEffort: "low",
        requestedFastMode: true,
        mapError: (cause) => cause.message,
      });
      expect(modelCalls).toEqual([
        {
          modelId: "grok-4.6",
          options: { _meta: { reasoningEffort: "low", fastMode: true } },
        },
      ]);
      expect(result).toEqual({ modelId: "grok-4.6", effort: "low", fastMode: true });
    }),
  );

  it.effect("skips set_model when fast mode already matches", () =>
    Effect.gen(function* () {
      const { runtime, modelCalls } = makeRecordingRuntime();
      const result = yield* applyGrokAcpModelSelection({
        runtime,
        currentModelId: "grok-4.6",
        currentFastMode: true,
        requestedModelId: "grok-4.6",
        requestedFastMode: true,
        mapError: (cause) => cause.message,
      });
      expect(modelCalls).toEqual([]);
      expect(result).toEqual({ modelId: "grok-4.6", effort: undefined, fastMode: true });
    }),
  );
});

describe("Grok ACP session modes", () => {
  const modeState = {
    currentModeId: "ask",
    availableModes: [
      { id: "ask", name: "Ask" },
      { id: "plan", name: "Plan" },
      { id: "code", name: "Code" },
      { id: "always-approve", name: "Always approve" },
      { id: "auto", name: "Auto" },
    ],
  };

  it("maps T3 plan and permission modes onto Grok ACP mode ids", () => {
    expect(
      resolveGrokAcpRequestedModeId({
        interactionMode: "plan",
        runtimeMode: "full-access",
        modeState,
      }),
    ).toBe("plan");
    expect(
      resolveGrokAcpRequestedModeId({
        interactionMode: "default",
        runtimeMode: "approval-required",
        modeState,
      }),
    ).toBe("ask");
    expect(
      resolveGrokAcpRequestedModeId({
        interactionMode: "default",
        runtimeMode: "auto",
        modeState,
      }),
    ).toBe("auto");
    expect(
      resolveGrokAcpRequestedModeId({
        interactionMode: "default",
        runtimeMode: "full-access",
        modeState,
      }),
    ).toBe("always-approve");
  });

  it("sets session/new yolo and auto metadata from T3 runtime mode", () => {
    expect(grokSessionMetaFromRuntimeMode("full-access")).toEqual({ yoloMode: true });
    expect(grokSessionMetaFromRuntimeMode("auto")).toEqual({ autoMode: true });
    expect(grokSessionMetaFromRuntimeMode("approval-required")).toBeUndefined();
  });

  it("maps ACP commands to provider slash commands and extracts exit-plan markdown", () => {
    expect(
      slashCommandsFromAcpAvailableCommands([
        { name: "compact", description: "Compress history", inputHint: "focus" },
      ]),
    ).toEqual([{ name: "compact", description: "Compress history", input: { hint: "focus" } }]);
    expect(
      extractGrokProposedPlanMarkdown({
        toolCallId: "tool-1",
        title: "exit_plan_mode",
        status: "completed",
        data: {
          toolCallId: "tool-1",
          rawInput: { plan: "# Approach\n\nDo the thing." },
        },
      }),
    ).toBe("# Approach\n\nDo the thing.");
    expect(
      extractGrokProposedPlanMarkdown({
        toolCallId: "tool-2",
        title: "bash",
        data: { toolCallId: "tool-2", rawInput: { command: "ls" } },
      }),
    ).toBeUndefined();
  });
});
