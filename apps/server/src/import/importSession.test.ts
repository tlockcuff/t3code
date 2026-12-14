// @effect-diagnostics nodeBuiltinImport:off - the session file is read by the
// importer's synchronous transcript parser, so the fixture is written the same way.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  OrchestrationV2DomainEvent,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as SessionImporter from "./importSession.ts";

const SESSION_ID = "11111111-2222-3333-4444-555555555555";
const projectId = ProjectId.make("project-import");
const threadId = ThreadId.make("thread-import");
const claudeInstance = ProviderInstanceId.make("claudeAgent");
const encodeDomainEvent = Schema.encodeEffect(OrchestrationV2DomainEvent);

const writeClaudeSession = () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-session-import-"));
  const filePath = NodePath.join(directory, `${SESSION_ID}.jsonl`);
  const record = (type: "user" | "assistant", content: unknown, timestamp: string) =>
    JSON.stringify({
      type,
      sessionId: SESSION_ID,
      cwd: "/repo",
      gitBranch: "main",
      timestamp,
      message: { role: type, content },
    });
  NodeFS.writeFileSync(
    filePath,
    [
      record("user", "Fix the flaky test", "2026-09-01T10:00:00.000Z"),
      record("assistant", [{ type: "text", text: "Fixed it." }], "2026-09-01T10:01:00.000Z"),
    ].join("\n"),
  );
  return filePath;
};

it.effect("imports a Claude session as a resumable V2 thread", () => {
  const writes: Array<ReadonlyArray<OrchestrationV2DomainEvent>> = [];
  const upserts: Array<unknown> = [];
  const filePath = writeClaudeSession();
  const testLayer = SessionImporter.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([
            {
              instanceId: claudeInstance,
              driver: "claudeAgent",
              enabled: true,
              availability: "available",
              models: [{ slug: "claude-opus-5", isCustom: false }],
            } as never,
          ]),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getById: () => Effect.succeedSome({ id: projectId, workspaceRoot: "/repo" } as never),
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(null),
        }),
        Layer.mock(EventSink.EventSinkV2)({
          write: (input) => Effect.sync(() => (writes.push(input.events), [])),
        }),
        Layer.mock(ProviderSessionRuntime.ProviderSessionRuntimeRepository)({
          upsert: (input) => Effect.sync(() => void upserts.push(input)),
        }),
        IdAllocator.layer,
      ),
    ),
    Layer.provideMerge(NodeCrypto.layer),
  );

  return Effect.gen(function* () {
    const importer = yield* SessionImporter.SessionImporter;
    const result = yield* importer.importSession({
      projectId,
      threadId,
      provider: "claude",
      sessionId: SESSION_ID,
      filePath,
      // The project's default is another provider; the import must still run on Claude.
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    });
    expect(result).toEqual({ threadId, importedMessageCount: 2 });

    const events = writes[0] ?? [];
    expect(events.map((event) => event.type)).toEqual([
      "thread.created",
      "message.updated",
      "turn-item.updated",
      "message.updated",
      "turn-item.updated",
      "provider-thread.updated",
    ]);
    // The event store encodes every event; an invalid payload would fail there.
    yield* Effect.forEach(events, (event) => encodeDomainEvent(event));
    const created = events.find((event) => event.type === "thread.created");
    const providerThread = events.find((event) => event.type === "provider-thread.updated");
    expect(created?.payload).toMatchObject({
      id: threadId,
      projectId,
      title: "Fix the flaky test",
      branch: "main",
      modelSelection: { instanceId: claudeInstance, model: "claude-opus-5" },
      activeProviderThreadId: providerThread?.payload.id,
      historyOrigin: "v1_import",
    });
    expect(providerThread?.payload).toMatchObject({
      appThreadId: threadId,
      nativeThreadRef: { driver: "claudeAgent", nativeId: SESSION_ID, strength: "strong" },
    });
    expect(upserts).toEqual([
      expect.objectContaining({
        threadId,
        providerName: "claudeAgent",
        providerInstanceId: claudeInstance,
        resumeCursor: { threadId, resume: SESSION_ID },
      }),
    ]);

    const rejected = yield* importer
      .importSession({
        projectId,
        threadId,
        provider: "claude",
        sessionId: "not-a-uuid",
        filePath,
        modelSelection: { instanceId: claudeInstance, model: "claude-opus-5" },
      })
      .pipe(Effect.flip);
    expect(rejected.message).toContain("not resumable");
    expect(writes).toHaveLength(1);
  }).pipe(Effect.provide(testLayer));
});
