import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  EventId,
  MessageId,
  OrchestrationImportSessionError,
  ProviderDriverKind,
  TurnItemId,
  type ModelSelection,
  type OrchestrationImportSessionInput,
  type OrchestrationImportSessionResult,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2TurnItem,
  type ProjectId,
  type ProviderThreadId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as IdAllocator from "../orchestration-v2/IdAllocator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/Services/ProviderRegistry.ts";
import { loadSessionForImport } from "./sessionDiscovery.ts";
import {
  buildResumeCursor,
  driverKindForProvider,
  planBackfillMessages,
  resolveImportModelSelection,
  type PlannedMessage,
} from "./sessionImportPlan.ts";

const IMPORT_EVENT_PREFIX = "session-import:v2";
const isImportSessionError = Schema.is(OrchestrationImportSessionError);

function messageEvents(
  threadId: ThreadId,
  ordinal: number,
  planned: PlannedMessage,
): ReadonlyArray<OrchestrationV2DomainEvent> {
  const messageId = MessageId.make(`${threadId}:${planned.messageId}`);
  const at = DateTime.makeUnsafe(planned.createdAt);
  const common = {
    id: TurnItemId.make(`${IMPORT_EVENT_PREFIX}:turn-item:${threadId}:${planned.messageId}`),
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  };
  const turnItem: OrchestrationV2TurnItem =
    planned.role === "user"
      ? {
          ...common,
          createdBy: "user",
          creationSource: "server",
          type: "user_message",
          messageId,
          inputIntent: "turn_start",
          text: planned.text,
          attachments: [],
        }
      : {
          ...common,
          type: "assistant_message",
          messageId,
          text: planned.text,
          streaming: false,
        };
  return [
    {
      id: EventId.make(`${IMPORT_EVENT_PREFIX}:message:${threadId}:${planned.messageId}`),
      type: "message.updated",
      threadId,
      occurredAt: at,
      payload: {
        createdBy: planned.role === "user" ? "user" : "agent",
        creationSource: "server",
        id: messageId,
        threadId,
        runId: null,
        nodeId: null,
        role: planned.role,
        text: planned.text,
        attachments: [],
        streaming: false,
        createdAt: at,
        updatedAt: at,
      },
    },
    {
      id: EventId.make(`${IMPORT_EVENT_PREFIX}:turn-item:${threadId}:${planned.messageId}`),
      type: "turn-item.updated",
      threadId,
      occurredAt: at,
      payload: turnItem,
    },
  ];
}

/**
 * Events that create an imported thread: the app thread, its transcript, and a
 * provider thread bound to the native session so the next turn resumes it.
 * The thread is marked as imported history, which gives a provider switch the
 * transcript as handoff context and keeps the relay from announcing it.
 */
export function buildImportedThreadEvents(input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly branch: string | null;
  readonly driver: ProviderDriverKind;
  readonly modelSelection: ModelSelection;
  readonly providerThreadId: ProviderThreadId;
  readonly nativeSessionId: string;
  readonly messages: ReadonlyArray<PlannedMessage>;
  readonly now: DateTime.Utc;
}): ReadonlyArray<OrchestrationV2DomainEvent> {
  const first = input.messages[0];
  const last = input.messages.at(-1);
  const createdAt = first ? DateTime.makeUnsafe(first.createdAt) : input.now;
  const updatedAt = last ? DateTime.makeUnsafe(last.createdAt) : input.now;
  const appThread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "server",
    id: input.threadId,
    projectId: input.projectId,
    title: input.title,
    providerInstanceId: input.modelSelection.instanceId,
    modelSelection: input.modelSelection,
    runtimeMode: "full-access",
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    branch: input.branch,
    worktreePath: null,
    linkedPullRequest: null,
    branchPullRequest: null,
    activeProviderThreadId: input.providerThreadId,
    historyOrigin: "v1_import",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: input.threadId },
    forkedFrom: null,
    createdAt,
    updatedAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
  const providerThread: OrchestrationV2ProviderThread = {
    id: input.providerThreadId,
    driver: input.driver,
    providerInstanceId: input.modelSelection.instanceId,
    providerSessionId: null,
    appThreadId: input.threadId,
    ownerNodeId: null,
    nativeThreadRef: { driver: input.driver, nativeId: input.nativeSessionId, strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    createdAt,
    updatedAt,
  };
  return [
    {
      id: EventId.make(`${IMPORT_EVENT_PREFIX}:thread:${input.threadId}:created`),
      type: "thread.created",
      threadId: input.threadId,
      providerInstanceId: input.modelSelection.instanceId,
      occurredAt: createdAt,
      payload: appThread,
    },
    ...input.messages.flatMap((message, index) =>
      messageEvents(input.threadId, index + 1, message),
    ),
    {
      id: EventId.make(`${IMPORT_EVENT_PREFIX}:provider-thread:${input.providerThreadId}`),
      type: "provider-thread.updated",
      threadId: input.threadId,
      driver: input.driver,
      providerInstanceId: input.modelSelection.instanceId,
      occurredAt: updatedAt,
      payload: providerThread,
    },
  ];
}

const fail = (message: string) => Effect.fail(new OrchestrationImportSessionError({ message }));

const make = Effect.gen(function* () {
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;

  /** Imports one Claude or Codex session file as a new thread that resumes the native session. */
  const importSession = Effect.fn("SessionImporter.importSession")(
    function* (input: OrchestrationImportSessionInput) {
      const resumeCursor = buildResumeCursor(input.provider, input.sessionId, input.threadId);
      if (resumeCursor === null) {
        return yield* fail(`Session id is not resumable for provider ${input.provider}.`);
      }
      // The session can only be resumed by its own driver, so the thread runs on
      // an instance of that driver whatever the client asked for. Clients send
      // the project's default selection, which is often another provider.
      const driver = ProviderDriverKind.make(driverKindForProvider(input.provider));
      const modelSelection = resolveImportModelSelection({
        driverKind: driver,
        providers: yield* providers.getProviders,
        requested: input.modelSelection,
      });
      if (modelSelection === null) {
        return yield* fail(
          `No enabled ${input.provider} provider is configured, so this session cannot be resumed.`,
        );
      }
      const project = yield* projects.getById(input.projectId);
      if (Option.isNone(project)) {
        return yield* fail("The project for this import no longer exists.");
      }
      if ((yield* threads.getThreadShell(input.threadId)) !== null) {
        return yield* fail("A thread with this id already exists.");
      }

      const parsed = loadSessionForImport(input.provider, input.filePath);
      if (parsed === null) {
        return yield* fail("Session file could not be read or contains no messages.");
      }
      if (parsed.summary.sessionId !== input.sessionId) {
        return yield* fail("Session file no longer matches the requested session.");
      }

      const nowMs = yield* Clock.currentTimeMillis;
      const messages = planBackfillMessages(parsed.messages, nowMs);
      const providerThreadId = idAllocator.derive.providerThread({
        driver,
        nativeThreadId: input.sessionId,
      });
      const events = buildImportedThreadEvents({
        threadId: input.threadId,
        projectId: input.projectId,
        title: parsed.summary.title?.trim() || `Imported ${input.provider} session`,
        branch: parsed.summary.branch,
        driver,
        modelSelection,
        providerThreadId,
        nativeSessionId: input.sessionId,
        messages,
        now: DateTime.makeUnsafe(nowMs),
      });

      yield* runtimes.upsert({
        threadId: input.threadId,
        providerName: driver,
        providerInstanceId: modelSelection.instanceId,
        adapterKey: driver,
        runtimeMode: "full-access",
        status: "stopped",
        lastSeenAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
        resumeCursor,
        runtimePayload: { cwd: project.value.workspaceRoot },
      });
      yield* eventSink.write({ events });

      return {
        threadId: input.threadId,
        importedMessageCount: messages.length,
      } satisfies OrchestrationImportSessionResult;
    },
    Effect.tapError((cause) => Effect.logError("session import failed", { cause })),
    Effect.mapError((cause) =>
      isImportSessionError(cause)
        ? cause
        : new OrchestrationImportSessionError({ message: "Failed to import session", cause }),
    ),
  );

  return { importSession };
});

export class SessionImporter extends Context.Service<
  SessionImporter,
  Effect.Success<typeof make>
>()("t3/import/importSession/SessionImporter") {}

export const layer = Layer.effect(SessionImporter, make);
