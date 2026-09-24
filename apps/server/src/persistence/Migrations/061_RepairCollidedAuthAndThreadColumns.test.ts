import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

const columnNames = (table: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(${sql.literal(table)})`;
    return columns.map((column) => column.name);
  });

it.layer(Layer.fresh(NodeSqliteClient.layer({ filename: ":memory:" })))(
  "061_RepairCollidedAuthAndThreadColumns",
  (it) => {
    it.effect("restores the columns the collided 41-44 range never added", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 60 });

        // Reproduce a fork database whose 41-44 IDs were consumed by other
        // names, so these columns never landed even though 058 ran.
        yield* sql`ALTER TABLE projection_threads DROP COLUMN linked_pull_request_json`;
        yield* sql`ALTER TABLE projection_threads DROP COLUMN unsettled_at`;
        yield* sql`ALTER TABLE auth_sessions DROP COLUMN client_surface`;
        yield* sql`ALTER TABLE auth_sessions DROP COLUMN client_app_version`;

        yield* runMigrations({ toMigrationInclusive: 61 });

        const threads = yield* columnNames("projection_threads");
        assert.ok(threads.includes("linked_pull_request_json"));
        assert.ok(threads.includes("unsettled_at"));
        const sessions = yield* columnNames("auth_sessions");
        assert.ok(sessions.includes("client_surface"));
        assert.ok(sessions.includes("client_app_version"));

        // The read model selects these columns; this is the query that failed.
        yield* sql`SELECT linked_pull_request_json, unsettled_at FROM projection_threads`;
      }),
    );

    it.effect("is a no-op when the columns already exist", () =>
      Effect.gen(function* () {
        yield* runMigrations({ toMigrationInclusive: 61 });
        const threads = yield* columnNames("projection_threads");
        assert.ok(threads.includes("linked_pull_request_json"));
        assert.strictEqual(threads.filter((name) => name === "linked_pull_request_json").length, 1);
      }),
    );
  },
);
