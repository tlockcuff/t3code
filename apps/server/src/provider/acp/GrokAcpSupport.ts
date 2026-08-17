import {
  type GrokSettings,
  type ProviderInteractionMode,
  ProviderDriverKind,
  type RuntimeMode,
  type ServerProviderSlashCommand,
  type ThreadTokenUsageSnapshot,
} from "@t3tools/contracts";
import * as Crypto from "effect/Crypto";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/unstable/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";
import { normalizeModelSlug } from "@t3tools/shared/model";

import * as AcpSessionRuntime from "./AcpSessionRuntime.ts";
import {
  type AcpAvailableCommand,
  type AcpSessionMode,
  type AcpSessionModeState,
  type AcpToolCallState,
} from "./AcpRuntimeModel.ts";
import { makeXAiPromptCompletionRuntime } from "./XAiAcpExtension.ts";

const GROK_API_KEY_ENV = "XAI_API_KEY";
const GROK_OAUTH2_REFERRER_ENV = "GROK_OAUTH2_REFERRER";
const T3_CODE_OAUTH_REFERRER = "t3code";
const GROK_AUTH_METHOD_API_KEY = "xai.api_key";
const GROK_AUTH_METHOD_CACHED_TOKEN = "cached_token";
const GROK_DRIVER_KIND = ProviderDriverKind.make("grok");

type GrokAcpRuntimeGrokSettings = Pick<GrokSettings, "binaryPath">;

interface GrokAcpRuntimeInput extends Omit<
  AcpSessionRuntime.AcpSessionRuntimeOptions,
  "authMethodId" | "clientCapabilities" | "spawn"
> {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly grokSettings: GrokAcpRuntimeGrokSettings | null | undefined;
  readonly environment?: NodeJS.ProcessEnv;
}

export function buildGrokAcpSpawnInput(
  grokSettings: GrokAcpRuntimeGrokSettings | null | undefined,
  cwd: string,
  environment?: NodeJS.ProcessEnv,
): AcpSessionRuntime.AcpSpawnInput {
  return {
    command: grokSettings?.binaryPath || "grok",
    args: ["agent", "stdio"],
    cwd,
    env: {
      ...environment,
      [GROK_OAUTH2_REFERRER_ENV]: T3_CODE_OAUTH_REFERRER,
    },
  };
}

function resolveGrokAuthMethodId(environment: NodeJS.ProcessEnv | undefined): string {
  return environment?.[GROK_API_KEY_ENV]?.trim()
    ? GROK_AUTH_METHOD_API_KEY
    : GROK_AUTH_METHOD_CACHED_TOKEN;
}

export const makeGrokAcpRuntime = (
  input: GrokAcpRuntimeInput,
): Effect.Effect<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  EffectAcpErrors.AcpError,
  Crypto.Crypto | Scope.Scope
> =>
  Effect.gen(function* () {
    const acpContext = yield* Layer.build(
      AcpSessionRuntime.layer({
        ...input,
        spawn: buildGrokAcpSpawnInput(input.grokSettings, input.cwd, input.environment),
        authMethodId: resolveGrokAuthMethodId(input.environment),
      }).pipe(
        Layer.provide(
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
        ),
      ),
    );
    const runtime = yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
      Effect.provide(acpContext),
    );
    return yield* makeXAiPromptCompletionRuntime(runtime);
  });

const GROK_DEFAULT_MODEL_ID = "grok-4.6";

export function resolveGrokAcpBaseModelId(model: string | null | undefined): string {
  const trimmed = model?.trim();
  const base = trimmed && trimmed.length > 0 ? trimmed : GROK_DEFAULT_MODEL_ID;
  return normalizeModelSlug(base, GROK_DRIVER_KIND) ?? GROK_DEFAULT_MODEL_ID;
}

/** Grok wire values for `/effort` and `session/set_model` `_meta.reasoningEffort`. */
export const GROK_EFFORT_OPTION_ID = "effort" as const;

/** Grok 4.6 Fast / Priority — 2× the base token card. */
export const GROK_FAST_MODE_OPTION_ID = "fastMode" as const;

export function currentGrokModelIdFromSessionSetup(
  sessionSetupResult:
    | EffectAcpSchema.LoadSessionResponse
    | EffectAcpSchema.NewSessionResponse
    | EffectAcpSchema.ResumeSessionResponse,
): string | undefined {
  return sessionSetupResult.models?.currentModelId?.trim() || undefined;
}

export function normalizeGrokEffort(effort: string | null | undefined): string | undefined {
  const trimmed = effort?.trim().toLowerCase();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeGrokFastMode(value: boolean | null | undefined): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

const GROK_ACP_PLAN_MODE_ALIASES = ["plan", "architect"] as const;
const GROK_ACP_IMPLEMENT_MODE_ALIASES = [
  "code",
  "agent",
  "default",
  "chat",
  "implement",
  "normal",
] as const;
const GROK_ACP_ASK_MODE_ALIASES = ["ask"] as const;
const GROK_ACP_AUTO_MODE_ALIASES = ["auto"] as const;
const GROK_ACP_ACCEPT_EDITS_MODE_ALIASES = [
  "acceptEdits",
  "accept_edits",
  "accept-edits",
  "acceptedits",
] as const;
const GROK_ACP_YOLO_MODE_ALIASES = [
  "always-approve",
  "always_approve",
  "alwaysapprove",
  "yolo",
  "bypassPermissions",
  "bypass_permissions",
  "bypass",
] as const;

const GROK_ACP_SESSION_EXTRAS_TIMEOUT = Duration.millis(400);

function normalizeModeSearchText(mode: AcpSessionMode): string {
  return [mode.id, mode.name, mode.description]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function findGrokAcpModeByAliases(
  modes: ReadonlyArray<AcpSessionMode>,
  aliases: ReadonlyArray<string>,
): AcpSessionMode | undefined {
  const normalizedAliases = aliases.map((alias) => alias.toLowerCase());
  for (const alias of normalizedAliases) {
    const exact = modes.find((mode) => {
      const id = mode.id.toLowerCase();
      const name = mode.name.toLowerCase();
      return id === alias || name === alias;
    });
    if (exact) {
      return exact;
    }
  }
  for (const alias of normalizedAliases) {
    const partial = modes.find((mode) => normalizeModeSearchText(mode).includes(alias));
    if (partial) {
      return partial;
    }
  }
  return undefined;
}

function isGrokAcpPlanMode(mode: AcpSessionMode): boolean {
  return findGrokAcpModeByAliases([mode], GROK_ACP_PLAN_MODE_ALIASES) !== undefined;
}

export function grokSessionMetaFromRuntimeMode(
  runtimeMode: RuntimeMode,
): { readonly [key: string]: unknown } | undefined {
  if (runtimeMode === "full-access") {
    return { yoloMode: true };
  }
  if (runtimeMode === "auto") {
    return { autoMode: true };
  }
  return undefined;
}

export function resolveGrokAcpRequestedModeId(input: {
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly modeState: AcpSessionModeState | undefined;
}): string | undefined {
  const modeState = input.modeState;
  if (!modeState) {
    return undefined;
  }

  if (input.interactionMode === "plan") {
    return findGrokAcpModeByAliases(modeState.availableModes, GROK_ACP_PLAN_MODE_ALIASES)?.id;
  }

  if (input.runtimeMode === "approval-required") {
    return (
      findGrokAcpModeByAliases(modeState.availableModes, GROK_ACP_ASK_MODE_ALIASES)?.id ??
      findGrokAcpModeByAliases(modeState.availableModes, GROK_ACP_IMPLEMENT_MODE_ALIASES)?.id ??
      modeState.availableModes.find((mode) => !isGrokAcpPlanMode(mode))?.id ??
      modeState.currentModeId
    );
  }

  if (input.runtimeMode === "auto") {
    return (
      findGrokAcpModeByAliases(modeState.availableModes, GROK_ACP_AUTO_MODE_ALIASES)?.id ??
      findGrokAcpModeByAliases(modeState.availableModes, GROK_ACP_IMPLEMENT_MODE_ALIASES)?.id ??
      modeState.availableModes.find((mode) => !isGrokAcpPlanMode(mode))?.id ??
      modeState.currentModeId
    );
  }

  if (input.runtimeMode === "auto-accept-edits") {
    return (
      findGrokAcpModeByAliases(modeState.availableModes, GROK_ACP_ACCEPT_EDITS_MODE_ALIASES)?.id ??
      findGrokAcpModeByAliases(modeState.availableModes, GROK_ACP_IMPLEMENT_MODE_ALIASES)?.id ??
      modeState.availableModes.find((mode) => !isGrokAcpPlanMode(mode))?.id ??
      modeState.currentModeId
    );
  }

  return (
    findGrokAcpModeByAliases(modeState.availableModes, GROK_ACP_YOLO_MODE_ALIASES)?.id ??
    findGrokAcpModeByAliases(modeState.availableModes, GROK_ACP_IMPLEMENT_MODE_ALIASES)?.id ??
    modeState.availableModes.find((mode) => !isGrokAcpPlanMode(mode))?.id ??
    modeState.currentModeId
  );
}

export function applyGrokAcpSessionConfiguration<E>(input: {
  readonly runtime: Pick<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    "setMode" | "getModeState"
  >;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly mapError: (cause: EffectAcpErrors.AcpError) => E;
}): Effect.Effect<void, E> {
  return Effect.gen(function* () {
    const requestedModeId = resolveGrokAcpRequestedModeId({
      interactionMode: input.interactionMode,
      runtimeMode: input.runtimeMode,
      modeState: yield* input.runtime.getModeState,
    });
    if (!requestedModeId) {
      return;
    }
    yield* input.runtime.setMode(requestedModeId).pipe(Effect.mapError(input.mapError));
  });
}

export function slashCommandsFromAcpAvailableCommands(
  commands: ReadonlyArray<AcpAvailableCommand>,
): ReadonlyArray<ServerProviderSlashCommand> {
  return commands.map((command) => ({
    name: command.name,
    ...(command.description ? { description: command.description } : {}),
    ...(command.inputHint ? { input: { hint: command.inputHint } } : {}),
  }));
}

export function extractGrokProposedPlanMarkdown(toolCall: AcpToolCallState): string | undefined {
  const haystack = [toolCall.title, toolCall.kind, toolCall.command]
    .filter((value): value is string => typeof value === "string")
    .join(" ");
  if (!/exit[_-]?plan|create[_-]?plan|proposed[_-]?plan/i.test(haystack)) {
    const rawName =
      isRecord(toolCall.data.rawInput) && typeof toolCall.data.rawInput.name === "string"
        ? toolCall.data.rawInput.name
        : undefined;
    if (!rawName || !/exit[_-]?plan|create[_-]?plan|proposed[_-]?plan/i.test(rawName)) {
      return undefined;
    }
  }
  const rawInput = toolCall.data.rawInput;
  if (isRecord(rawInput)) {
    if (typeof rawInput.plan === "string" && rawInput.plan.trim().length > 0) {
      return rawInput.plan.trim();
    }
    if (typeof rawInput.planMarkdown === "string" && rawInput.planMarkdown.trim().length > 0) {
      return rawInput.planMarkdown.trim();
    }
  }
  if (typeof toolCall.detail === "string" && /(?:^|\n)\s*#/.test(toolCall.detail)) {
    return toolCall.detail.trim();
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function collectGrokAcpSessionExtras(
  runtime: Pick<AcpSessionRuntime.AcpSessionRuntime["Service"], "getEvents">,
): Effect.Effect<{
  readonly slashCommands: ReadonlyArray<ServerProviderSlashCommand>;
}> {
  return Effect.gen(function* () {
    const slashCommandsRef = yield* Ref.make<ReadonlyArray<ServerProviderSlashCommand>>([]);
    const firstCommands = yield* Deferred.make<void>();
    yield* Stream.runForEach(runtime.getEvents(), (event) =>
      Effect.gen(function* () {
        if (event._tag === "EventStreamBarrier") {
          return;
        }
        if (event._tag === "AvailableCommandsUpdated") {
          yield* Ref.set(slashCommandsRef, slashCommandsFromAcpAvailableCommands(event.commands));
          yield* Deferred.succeed(firstCommands, undefined).pipe(Effect.ignore);
        }
      }),
    ).pipe(
      Effect.raceFirst(Deferred.await(firstCommands)),
      Effect.timeoutOption(GROK_ACP_SESSION_EXTRAS_TIMEOUT),
      Effect.asVoid,
    );
    return {
      slashCommands: yield* Ref.get(slashCommandsRef),
    };
  });
}

export function mergeGrokTokenUsage(
  previous: ThreadTokenUsageSnapshot | undefined,
  next: ThreadTokenUsageSnapshot,
): ThreadTokenUsageSnapshot {
  return {
    ...previous,
    ...next,
    usedTokens: next.usedTokens > 0 ? next.usedTokens : (previous?.usedTokens ?? next.usedTokens),
    ...((next.maxTokens ?? previous?.maxTokens)
      ? { maxTokens: next.maxTokens ?? previous?.maxTokens }
      : {}),
  };
}

/**
 * Applies model, reasoning-effort, and/or fast-mode selection through Grok ACP
 * `session/set_model`. Effort is `_meta.reasoningEffort` (same values as
 * `/effort`). Fast mode is `_meta.fastMode` — Grok 4.6's 2× Priority / Fast
 * variant.
 */
export function applyGrokAcpModelSelection<E>(input: {
  readonly runtime: Pick<AcpSessionRuntime.AcpSessionRuntime["Service"], "setSessionModel">;
  readonly currentModelId: string | undefined;
  readonly currentEffort?: string | undefined;
  readonly currentFastMode?: boolean | undefined;
  readonly requestedModelId: string | undefined;
  readonly requestedEffort?: string | undefined;
  readonly requestedFastMode?: boolean | undefined;
  readonly mapError: (cause: EffectAcpErrors.AcpError) => E;
}): Effect.Effect<
  {
    readonly modelId: string | undefined;
    readonly effort: string | undefined;
    readonly fastMode: boolean | undefined;
  },
  E
> {
  const currentEffort = normalizeGrokEffort(input.currentEffort);
  const requestedEffort = normalizeGrokEffort(input.requestedEffort);
  const currentFastMode = normalizeGrokFastMode(input.currentFastMode);
  const requestedFastMode = normalizeGrokFastMode(input.requestedFastMode);
  const shouldSwitchModel =
    input.requestedModelId !== undefined && input.requestedModelId !== input.currentModelId;
  const shouldSwitchEffort = requestedEffort !== undefined && requestedEffort !== currentEffort;
  const shouldSwitchFastMode =
    requestedFastMode !== undefined && requestedFastMode !== currentFastMode;

  if (!shouldSwitchModel && !shouldSwitchEffort && !shouldSwitchFastMode) {
    return Effect.succeed({
      modelId: input.currentModelId,
      effort: currentEffort,
      fastMode: currentFastMode,
    });
  }

  const modelIdToSet = shouldSwitchModel
    ? input.requestedModelId
    : (input.currentModelId ?? input.requestedModelId);
  if (!modelIdToSet) {
    return Effect.succeed({
      modelId: input.currentModelId,
      effort: currentEffort,
      fastMode: currentFastMode,
    });
  }

  const nextEffort = shouldSwitchEffort ? requestedEffort : currentEffort;
  const nextFastMode = shouldSwitchFastMode ? requestedFastMode : currentFastMode;
  const meta: { reasoningEffort?: string; fastMode?: boolean } = {
    ...(nextEffort !== undefined ? { reasoningEffort: nextEffort } : {}),
    ...(nextFastMode !== undefined ? { fastMode: nextFastMode } : {}),
  };
  return input.runtime
    .setSessionModel(modelIdToSet, Object.keys(meta).length > 0 ? { _meta: meta } : undefined)
    .pipe(
      Effect.mapError(input.mapError),
      Effect.as({
        modelId: modelIdToSet,
        effort: nextEffort,
        fastMode: nextFastMode,
      }),
    );
}
