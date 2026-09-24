import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import { runMigrations } from "../Migrations.ts";
import repairCollidedProjectionMigrations from "./058_RepairCollidedProjectionMigrations.ts";

const layer = it.layer(Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" })));

layer("058_RepairCollidedProjectionMigrations", (it) => {
  it.effect("repairs schemas whose migration IDs were occupied by an older sequence", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 44 });

      yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at
        )
        VALUES (
          'project-1', 'Project', '/tmp/project-1', '[]',
          '2026-09-08T00:00:00.000Z', '2026-09-08T00:00:00.000Z', NULL
        )
      `;

      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES
          (45, 'ProjectionProjectsDefaultThreadEnvMode'),
          (46, 'ProjectionProjectFaviconPath'),
          (47, 'AuthSessionClientConnection'),
          (48, 'ProjectionThreadLinkedPullRequest'),
          (49, 'ProjectionThreadsUnsettledAt'),
          (50, 'ClearAutomaticProjectModelDefaults'),
          (51, 'ProjectionThreadMessageContext'),
          (52, 'ProjectionContextUsageIndex'),
          (53, 'UsageLedger'),
          (54, 'PushDevices'),
          (55, 'ProjectionThreadHasRunningSubagents'),
          (56, 'ProjectionEpoch'),
          (57, 'ProjectionProjectsSpace')
      `;

      const executed = yield* runMigrations({ toMigrationInclusive: 58 });
      assert.deepStrictEqual(executed, [[58, "RepairCollidedProjectionMigrations"]]);

      const projects = yield* sql<{
        readonly autoPull: number;
        readonly projectIconJson: string | null;
      }>`
        SELECT auto_pull AS "autoPull", project_icon_json AS "projectIconJson"
        FROM projection_projects
        WHERE project_id = 'project-1'
      `;
      assert.deepStrictEqual(projects, [{ autoPull: 0, projectIconJson: null }]);

      const threadColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(projection_threads)
      `;
      assert.isTrue(threadColumns.some((column) => column.name === "branch_pull_request_json"));
      assert.isTrue(threadColumns.some((column) => column.name === "active_order_key"));

      const indexes = yield* sql<{ readonly name: string }>`
        PRAGMA index_list(projection_thread_activities)
      `;
      assert.isTrue(
        indexes.some((index) => index.name === "idx_projection_thread_activities_context_window"),
      );

      yield* repairCollidedProjectionMigrations;
    }),
  );
});
