import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import { runMigrations } from "../Migrations.ts";
import repairProjectionThreadMessageContext from "./059_RepairProjectionThreadMessageContext.ts";

const layer = it.layer(Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" })));

layer("059_RepairProjectionThreadMessageContext", (it) => {
  it.effect("adds context_json to databases whose ID 51 was taken by UsageLedger", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 50 });

      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES
          (51, 'UsageLedger'),
          (52, 'PushDevices'),
          (53, 'ProjectionThreadHasRunningSubagents'),
          (54, 'ProjectionEpoch'),
          (55, 'ProjectionProjectsSpace'),
          (56, 'RepairCollidedProjectionMigrations'),
          (57, 'RepairCollidedProjectionMigrations'),
          (58, 'RepairCollidedProjectionMigrations')
      `;

      const before = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(projection_thread_messages)
      `;
      assert.isFalse(before.some((column) => column.name === "context_json"));

      const executed = yield* runMigrations({ toMigrationInclusive: 59 });
      assert.deepStrictEqual(executed, [[59, "RepairProjectionThreadMessageContext"]]);

      const after = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(projection_thread_messages)
      `;
      assert.isTrue(after.some((column) => column.name === "context_json"));

      yield* repairProjectionThreadMessageContext;
    }),
  );
});
