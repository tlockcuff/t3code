import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import { listContextUsage, listTokenUsageLedger } from "./usageLedger.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  yield* sql`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at
    ) VALUES ('project-1', 'Project One', '/repo', '[]', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')
  `;
  const thread = (id: string, relationship: string | null) =>
    encodeJson({
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: relationship },
    });
  for (const [id, title, relationship] of [
    ["thread-1", "Main thread", null],
    ["thread-sub", "Subagent", "subagent"],
  ] as const) {
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES (
        ${id}, 'project-1', ${title}, 'codex', 'full-access', 'default',
        '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z', ${thread(id, relationship)}
      )
    `;
  }
  yield* sql`
    INSERT INTO orchestration_v2_projection_runs (
      run_id, thread_id, ordinal, provider, status, requested_at, payload_json
    ) VALUES (
      'run-1', 'thread-1', 1, 'claudeAgent', 'completed', '2026-10-02T00:00:00.000Z',
      ${encodeJson({ modelSelection: { instanceId: "claudeAgent", model: "claude-opus-4-6" } })}
    )
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_run_attempts (
      attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
      provider_thread_id, status, payload_json
    ) VALUES (
      'attempt-1', 'thread-1', 'run-1', 1, 'node-1', 'claudeAgent', 'pt-1', 'completed', '{}'
    )
  `;
  const turn = (input: {
    readonly id: string;
    readonly threadId: string;
    readonly ordinal: number;
    readonly attemptId: string | null;
    readonly completedAt: string | null;
    readonly payload: object;
  }) => sql`
    INSERT INTO orchestration_v2_projection_provider_turns (
      provider_turn_id, thread_id, provider_thread_id, node_id, run_attempt_id, ordinal, status,
      completed_at, payload_json
    ) VALUES (
      ${input.id}, ${input.threadId}, ${`pt-${input.threadId}`}, 'node-1', ${input.attemptId},
      ${input.ordinal}, 'completed', ${input.completedAt}, ${encodeJson(input.payload)}
    )
  `;
  yield* turn({
    id: "turn-1",
    threadId: "thread-1",
    ordinal: 1,
    attemptId: "attempt-1",
    completedAt: "2026-10-02T10:00:00.000Z",
    payload: {
      tokenUsage: { usedTokens: 1_000, maxTokens: 200_000, updatedAt: "2026-10-02T09:00:00.000Z" },
      turnTokenUsage: {
        usageStatus: "complete",
        usageScope: "main_agent",
        hasSubagents: false,
        inputTokens: 1_000,
        cachedInputTokens: 400,
        outputTokens: 300,
        reasoningTokens: 100,
      },
    },
  });
  yield* turn({
    id: "turn-2",
    threadId: "thread-1",
    ordinal: 2,
    attemptId: null,
    completedAt: null,
    payload: {
      tokenUsage: { usedTokens: 5_000, maxTokens: 200_000, updatedAt: "2026-10-02T11:00:00.000Z" },
    },
  });
  yield* turn({
    id: "turn-sub",
    threadId: "thread-sub",
    ordinal: 1,
    attemptId: null,
    completedAt: "2026-10-03T10:00:00.000Z",
    payload: {
      tokenUsage: { usedTokens: 50, updatedAt: "2026-10-03T09:00:00.000Z" },
      turnTokenUsage: {
        usageStatus: "complete",
        usageScope: "main_agent",
        hasSubagents: false,
        inputTokens: 10,
        outputTokens: 5,
      },
    },
  });
  // Recorded by a fork build before V2.
  yield* sql`
    INSERT INTO usage_ledger_entries (
      activity_id, thread_id, project_id, provider_name, model, day, input_tokens,
      cached_input_tokens, output_tokens, reasoning_output_tokens, total_tokens, created_at
    ) VALUES (
      'activity-1', 'thread-old', 'project-1', 'codex', 'gpt-5.4', '2026-09-01', 7, 0, 3, 0, 10,
      '2026-09-01T00:00:00.000Z'
    )
  `;
});

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("usage ledger", (it) => {
  it.effect("reports the latest context window per user thread", () =>
    Effect.gen(function* () {
      yield* seed;
      const { threads } = yield* listContextUsage();
      assert.deepStrictEqual(
        threads.map((thread) => ({
          threadId: String(thread.threadId),
          usedTokens: thread.usedTokens,
          maxTokens: thread.maxTokens,
        })),
        [{ threadId: "thread-1", usedTokens: 5_000, maxTokens: 200_000 }],
      );
      assert.strictEqual(threads[0]?.projectTitle, "Project One");

      const ledger = yield* listTokenUsageLedger();
      assert.deepStrictEqual(
        ledger.rows.map((row) => [
          row.day,
          row.providerName,
          row.model,
          row.inputTokens,
          row.cachedInputTokens,
          row.outputTokens,
          row.reasoningOutputTokens,
          row.totalTokens,
        ]),
        [
          ["2026-10-03", "codex", "gpt-5.4", 10, 0, 5, 0, 15],
          ["2026-10-02", "claudeAgent", "claude-opus-4-6", 600, 400, 200, 100, 1_300],
          ["2026-09-01", "codex", "gpt-5.4", 7, 0, 3, 0, 10],
        ],
      );
      assert.strictEqual(ledger.totals.totalTokens, 1_325);

      const filtered = yield* listTokenUsageLedger({ fromDay: "2026-10-02", toDay: "2026-10-02" });
      assert.deepStrictEqual(
        filtered.rows.map((row) => row.day),
        ["2026-10-02"],
      );
    }),
  );
});
