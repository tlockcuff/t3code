/**
 * Fork-only schema changes, tracked in their own ledger.
 *
 * Upstream's `effect_sql_migrations` compares ids only, so any fork migration
 * recorded there masks the upstream migration that later claims the same id
 * (see docs/internals/legacy-orchestration-migration.md, "Divergent migration
 * ids"). Fork migrations therefore live in `fork_sql_migrations` and run after
 * upstream's. Every entry must stay idempotent: databases that applied them
 * under the old shared ledger replay them here.
 */
import * as Effect from "effect/Effect";
import * as Migrator from "effect/unstable/sql/Migrator";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import UsageLedger from "./ForkMigrations/001_UsageLedger.ts";
import PushDevices from "./ForkMigrations/002_PushDevices.ts";
import ProjectionProjectsSpace from "./ForkMigrations/003_ProjectionProjectsSpace.ts";

export const FORK_MIGRATIONS_TABLE = "fork_sql_migrations";

export const forkMigrationEntries = [
  [1, "UsageLedger", UsageLedger],
  [2, "PushDevices", PushDevices],
  [3, "ProjectionProjectsSpace", ProjectionProjectsSpace],
] as const;

const run = Migrator.make({});

export const runForkMigrations = () =>
  run({
    table: FORK_MIGRATIONS_TABLE,
    loader: Migrator.fromRecord(
      Object.fromEntries(
        forkMigrationEntries.map(([id, name, migration]) => [`${id}_${name}`, migration]),
      ),
    ),
  });

// Names fork builds recorded in effect_sql_migrations before the fork ledger
// existed. Their ids drifted per database, so match by name, not id.
const LEGACY_FORK_MIGRATION_NAMES = new Set([
  "ProjectionContextUsageIndex",
  "UsageLedger",
  "PushDevices",
  "ProjectionThreadHasRunningSubagents",
  "ProjectionEpoch",
  "ProjectionProjectsSpace",
  "RepairCollidedProjectionMigrations",
  "RepairProjectionThreadMessageContext",
  "RepairCollidedAuthAndThreadColumns",
]);

// Upstream migrations fork builds ran under renumbered ids (60, 62, 63). They
// are idempotent, so dropping their rows lets them replay at upstream's ids.
const RENUMBERED_UPSTREAM_NAMES = new Set([
  "ProjectionThreadTitleState",
  "PullRequestFilesViewed",
  "ProjectionThreadsAutoSettleDisabledAt",
]);

/**
 * Rewrites a fork database's shared ledger to upstream's numbering before the
 * upstream migrator reads it. Fork builds always carried upstream's schema
 * through `lastSharedId` (their repair migrations replayed every collided
 * range), so rows up to that id are renamed to the manifest, and every later
 * row is dropped so upstream's later migrations run. Fork tables and columns
 * stay in place; the fork ledger replays its idempotent entries over them.
 */
export const reconcileForkMigrationLedger = Effect.fn("reconcileForkMigrationLedger")(function* (
  manifest: ReadonlyArray<readonly [number, string]>,
  lastSharedId: number,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const tables = yield* sql`
        SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
      `;
      if (tables.length === 0) return false;
      const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations
      `;
      if (!history.some((row) => LEGACY_FORK_MIGRATION_NAMES.has(row.name))) return false;
      const unexpected = history.filter(
        (row) =>
          row.migration_id > lastSharedId &&
          !LEGACY_FORK_MIGRATION_NAMES.has(row.name) &&
          !RENUMBERED_UPSTREAM_NAMES.has(row.name),
      );
      if (unexpected.length > 0) {
        return yield* new Migrator.MigrationError({
          kind: "BadState",
          message: `Cannot reconcile fork migration ledger with unexpected migrations: ${unexpected
            .map((row) => `${row.migration_id}_${row.name}`)
            .join(", ")}`,
        });
      }
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id > ${lastSharedId}`;
      for (const [id, name] of manifest) {
        if (id > lastSharedId) continue;
        yield* sql`UPDATE effect_sql_migrations SET name = ${name} WHERE migration_id = ${id}`;
      }
      return true;
    }),
  );
});
