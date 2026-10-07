import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as SqlClient from "effect/sql/SqlClient";

import { forkMigrationEntries } from "./ForkMigrations.ts";
import { migrationManifest, runMigrations } from "./Migrations.ts";
import UsageLedger from "./ForkMigrations/001_UsageLedger.ts";
import PushDevices from "./ForkMigrations/002_PushDevices.ts";
import ProjectionProjectsSpace from "./ForkMigrations/003_ProjectionProjectsSpace.ts";
import TitleState from "./Migrations/052_ProjectionThreadTitleState.ts";
import PullRequestFilesViewed from "./Migrations/053_PullRequestFilesViewed.ts";
import AutoSettleDisabledAt from "./Migrations/054_ProjectionThreadsAutoSettleDisabledAt.ts";

// The ledger the live fork database recorded above upstream's schema 51.
const FORK_LEDGER = [
  [52, "PushDevices"],
  [53, "ProjectionThreadHasRunningSubagents"],
  [54, "ProjectionEpoch"],
  [55, "ProjectionProjectsSpace"],
  [56, "RepairCollidedProjectionMigrations"],
  [57, "UsageLedger"],
  [58, "RepairCollidedProjectionMigrations"],
  [59, "RepairProjectionThreadMessageContext"],
  [60, "ProjectionThreadTitleState"],
  [61, "RepairCollidedAuthAndThreadColumns"],
  [62, "PullRequestFilesViewed"],
  [63, "ProjectionThreadsAutoSettleDisabledAt"],
] as const;

const seedForkDatabase = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations({ toMigrationInclusive: 51 });
  yield* UsageLedger;
  yield* PushDevices;
  yield* ProjectionProjectsSpace;
  yield* TitleState;
  yield* PullRequestFilesViewed;
  yield* AutoSettleDisabledAt;
  // Fork renumbering also shifted names below 52.
  yield* sql`UPDATE effect_sql_migrations SET name = 'ProjectionProjectsSpace' WHERE migration_id = 40`;
  for (const [id, name] of FORK_LEDGER) {
    yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${id}, ${name})`;
  }
  yield* sql`
    INSERT INTO push_devices (device_id, label, push_token, aps_environment, ios_major_version, updated_at)
    VALUES ('device-1', 'Phone', 'token', 'production', 18, '2026-09-01')
  `;
});

const ledger = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

describe("fork migration ledger", () => {
  it.effect("moves a fork database onto upstream's ids so V2 migrations run", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedForkDatabase;

      const executed = yield* runMigrations();
      assert.deepStrictEqual(
        executed.map(([id]) => id),
        migrationManifest.filter(([id]) => id >= 52).map(([id]) => id),
      );
      assert.deepStrictEqual(yield* ledger, migrationManifest);
      assert.strictEqual(
        (yield* sql`SELECT name FROM sqlite_master WHERE name = 'orchestration_v2_events'`).length,
        1,
      );
      assert.strictEqual((yield* sql`SELECT * FROM push_devices`).length, 1);
      const forkLedger = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM fork_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        forkLedger.map((row) => [row.migration_id, row.name] as const),
        forkMigrationEntries.map(([id, name]) => [id, name] as const),
      );

      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* ledger, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("applies fork schema to a fresh database", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      assert.deepStrictEqual(yield* ledger, migrationManifest);
      const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(projection_projects)`;
      assert.isTrue(columns.some((column) => column.name === "space"));
      for (const table of ["usage_ledger_entries", "usage_ledger_cursors", "push_devices"]) {
        assert.strictEqual(
          (yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${table}`)
            .length,
          1,
        );
      }
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to reconcile migrations it does not recognize", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedForkDatabase;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (64, 'Mystery')`;
      const exit = yield* Effect.exit(runMigrations());
      assert.isTrue(Exit.isFailure(exit));
      assert.strictEqual((yield* ledger).at(-1)?.[1], "Mystery");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
