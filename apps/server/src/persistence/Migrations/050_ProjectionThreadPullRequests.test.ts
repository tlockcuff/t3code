import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

it.layer(Layer.fresh(NodeSqliteClient.layer({ filename: ":memory:" })))(
  "050 without the legacy column",
  (it) => {
    it.effect("creates the link table when migration 042's column never landed", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 49 });
        // Fork renumbering has left databases where 042 never ran under its own
        // id, so the backfill source is absent. Before the guard this failed the
        // whole migration transaction and the server could not boot.
        yield* sql`ALTER TABLE projection_threads DROP COLUMN linked_pull_request_json`;

        yield* runMigrations({ toMigrationInclusive: 50 });

        const tables = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name = 'projection_thread_pull_requests'
      `;
        assert.strictEqual(tables.length, 1);
        const rows = yield* sql`SELECT * FROM projection_thread_pull_requests`;
        assert.deepStrictEqual(rows, []);
      }),
    );
  },
);
