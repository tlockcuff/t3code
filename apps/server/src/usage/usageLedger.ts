import {
  ProjectId,
  ThreadId,
  type OrchestrationContextUsageThread,
  type OrchestrationListContextUsageInput,
  type OrchestrationListContextUsageResult,
  type OrchestrationListTokenUsageLedgerInput,
  type OrchestrationListTokenUsageLedgerResult,
  type OrchestrationTokenUsageLedgerRow,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { estimateCostUsd, MODEL_PRICING_VERSION, roundUsd } from "./modelPricing.ts";

/**
 * T3-only usage history, derived from orchestration V2 provider turns.
 *
 * Provider adapters record live context usage (`tokenUsage`) and the turn's
 * final token counts (`turnTokenUsage`) on each provider turn, and the
 * projection persists them, so nothing here writes. `usage_ledger_entries`
 * holds rows recorded by fork builds before V2; they predate every V2 turn,
 * so the two sources never overlap.
 */

const nonEmpty = (value: string | null | undefined, fallback: string): string => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : fallback;
};

const nonNegativeIntOrNull = (value: number | null): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;

interface ContextUsageRow {
  readonly threadId: string;
  readonly projectId: string;
  readonly projectTitle: string | null;
  readonly title: string;
  readonly archivedAt: string | null;
  readonly updatedAt: string;
  readonly usedTokens: number | null;
  readonly maxTokens: number | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cachedInputTokens: number | null;
}

/** Latest live context-window report per thread. Subagent threads are omitted. */
export const listContextUsage = Effect.fn("usage.listContextUsage")(function* (
  input: OrchestrationListContextUsageInput = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const projectId = input.projectId ?? null;
  const includeArchived = input.includeArchived === true ? 1 : 0;
  const rows = yield* sql<ContextUsageRow>`
    WITH latest AS (
      SELECT
        thread_id,
        payload_json,
        ROW_NUMBER() OVER (
          PARTITION BY thread_id
          ORDER BY json_extract(payload_json, '$.tokenUsage.updatedAt') DESC
        ) AS rank
      FROM orchestration_v2_projection_provider_turns
      WHERE json_extract(payload_json, '$.tokenUsage') IS NOT NULL
    )
    SELECT
      t.thread_id AS "threadId",
      t.project_id AS "projectId",
      p.title AS "projectTitle",
      t.title AS "title",
      t.archived_at AS "archivedAt",
      json_extract(l.payload_json, '$.tokenUsage.updatedAt') AS "updatedAt",
      json_extract(l.payload_json, '$.tokenUsage.usedTokens') AS "usedTokens",
      json_extract(l.payload_json, '$.tokenUsage.maxTokens') AS "maxTokens",
      json_extract(l.payload_json, '$.tokenUsage.inputTokens') AS "inputTokens",
      json_extract(l.payload_json, '$.tokenUsage.outputTokens') AS "outputTokens",
      json_extract(l.payload_json, '$.tokenUsage.cachedInputTokens') AS "cachedInputTokens"
    FROM latest l
    JOIN orchestration_v2_projection_threads t ON t.thread_id = l.thread_id
    LEFT JOIN projection_projects p ON p.project_id = t.project_id
    WHERE l.rank = 1
      AND t.deleted_at IS NULL
      AND (${includeArchived} = 1 OR t.archived_at IS NULL)
      AND (${projectId} IS NULL OR t.project_id = ${projectId})
      AND COALESCE(json_extract(t.payload_json, '$.lineage.relationshipToParent'), '') != 'subagent'
    ORDER BY "updatedAt" DESC
  `;
  const threads = rows.flatMap((row): ReadonlyArray<OrchestrationContextUsageThread> => {
    const usedTokens = nonNegativeIntOrNull(row.usedTokens);
    if (usedTokens === null) return [];
    const maxTokens = nonNegativeIntOrNull(row.maxTokens);
    return [
      {
        threadId: ThreadId.make(row.threadId),
        projectId: ProjectId.make(row.projectId),
        projectTitle: nonEmpty(row.projectTitle, "Untitled project"),
        title: nonEmpty(row.title, "Untitled thread"),
        archivedAt: row.archivedAt,
        updatedAt: row.updatedAt,
        usedTokens,
        maxTokens: maxTokens === null || maxTokens === 0 ? null : maxTokens,
        totalProcessedTokens: null,
        inputTokens: nonNegativeIntOrNull(row.inputTokens),
        outputTokens: nonNegativeIntOrNull(row.outputTokens),
        cachedInputTokens: nonNegativeIntOrNull(row.cachedInputTokens),
      },
    ];
  });
  return { threads } satisfies OrchestrationListContextUsageResult;
});

interface LedgerAggregateRow {
  readonly day: string;
  readonly projectId: string | null;
  readonly projectTitle: string | null;
  readonly model: string | null;
  readonly providerName: string | null;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  readonly reasoningOutputTokens: number;
  readonly totalTokens: number;
}

const trimmedOrNull = (value: string | null): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

/**
 * Daily token totals per project, model, and provider, priced with the local
 * model table.
 *
 * V2 turn usage counts cache reads inside `inputTokens` and reasoning inside
 * `outputTokens`; the ledger keeps the four buckets disjoint so pricing does
 * not count a token twice.
 */
export const listTokenUsageLedger = Effect.fn("usage.listTokenUsageLedger")(function* (
  input: OrchestrationListTokenUsageLedgerInput = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const fromDay = input.fromDay ?? null;
  const toDay = input.toDay ?? null;
  const projectId = input.projectId ?? null;
  const rows = yield* sql<LedgerAggregateRow>`
    WITH v2_turns AS (
      SELECT
        substr(pt.completed_at, 1, 10) AS day,
        t.project_id AS project_id,
        COALESCE(r.provider, t.default_provider) AS provider_name,
        COALESCE(
          json_extract(r.payload_json, '$.modelSelection.model'),
          json_extract(t.payload_json, '$.modelSelection.model')
        ) AS model,
        COALESCE(json_extract(pt.payload_json, '$.turnTokenUsage.inputTokens'), 0) AS input_all,
        COALESCE(json_extract(pt.payload_json, '$.turnTokenUsage.cachedInputTokens'), 0) AS cached,
        COALESCE(json_extract(pt.payload_json, '$.turnTokenUsage.outputTokens'), 0) AS output_all,
        COALESCE(json_extract(pt.payload_json, '$.turnTokenUsage.reasoningTokens'), 0) AS reasoning
      FROM orchestration_v2_projection_provider_turns pt
      JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
      LEFT JOIN orchestration_v2_projection_run_attempts ra ON ra.attempt_id = pt.run_attempt_id
      LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = ra.run_id
      WHERE pt.completed_at IS NOT NULL
        AND json_extract(pt.payload_json, '$.turnTokenUsage') IS NOT NULL
    ),
    entries AS (
      SELECT
        day,
        project_id,
        provider_name,
        model,
        input_tokens,
        cached_input_tokens,
        output_tokens,
        reasoning_output_tokens,
        total_tokens
      FROM usage_ledger_entries
      UNION ALL
      SELECT
        day,
        project_id,
        provider_name,
        model,
        MAX(0, input_all - MIN(cached, input_all)),
        MIN(cached, input_all),
        MAX(0, output_all - MIN(reasoning, output_all)),
        MIN(reasoning, output_all),
        input_all + output_all
      FROM v2_turns
      WHERE input_all + output_all > 0
    )
    SELECT
      e.day AS "day",
      e.project_id AS "projectId",
      p.title AS "projectTitle",
      e.model AS "model",
      e.provider_name AS "providerName",
      SUM(e.input_tokens) AS "inputTokens",
      SUM(e.cached_input_tokens) AS "cachedInputTokens",
      SUM(e.output_tokens) AS "outputTokens",
      SUM(e.reasoning_output_tokens) AS "reasoningOutputTokens",
      SUM(e.total_tokens) AS "totalTokens"
    FROM entries e
    LEFT JOIN projection_projects p ON p.project_id = e.project_id
    WHERE (${fromDay} IS NULL OR e.day >= ${fromDay})
      AND (${toDay} IS NULL OR e.day <= ${toDay})
      AND (${projectId} IS NULL OR e.project_id = ${projectId})
    GROUP BY e.day, e.project_id, p.title, e.model, e.provider_name
    ORDER BY e.day DESC, p.title ASC, e.model ASC
  `;

  const ledgerRows = rows.map((row): OrchestrationTokenUsageLedgerRow => {
    const model = trimmedOrNull(row.model);
    return {
      day: row.day,
      projectId: row.projectId === null ? null : ProjectId.make(row.projectId),
      projectTitle: trimmedOrNull(row.projectTitle),
      model,
      providerName: trimmedOrNull(row.providerName),
      inputTokens: row.inputTokens,
      cachedInputTokens: row.cachedInputTokens,
      outputTokens: row.outputTokens,
      reasoningOutputTokens: row.reasoningOutputTokens,
      totalTokens: row.totalTokens,
      estimatedCostUsd: roundUsd(
        estimateCostUsd({
          model,
          inputTokens: row.inputTokens,
          cachedInputTokens: row.cachedInputTokens,
          outputTokens: row.outputTokens,
          reasoningOutputTokens: row.reasoningOutputTokens,
          totalTokens: row.totalTokens,
        }),
      ),
    };
  });

  const totals = ledgerRows.reduce(
    (acc, row) => ({
      inputTokens: acc.inputTokens + row.inputTokens,
      cachedInputTokens: acc.cachedInputTokens + row.cachedInputTokens,
      outputTokens: acc.outputTokens + row.outputTokens,
      reasoningOutputTokens: acc.reasoningOutputTokens + row.reasoningOutputTokens,
      totalTokens: acc.totalTokens + row.totalTokens,
      estimatedCostUsd: acc.estimatedCostUsd + row.estimatedCostUsd,
    }),
    {
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
    },
  );

  return {
    rows: ledgerRows,
    totals: { ...totals, estimatedCostUsd: roundUsd(totals.estimatedCostUsd) },
    pricingVersion: MODEL_PRICING_VERSION,
  } satisfies OrchestrationListTokenUsageLedgerResult;
});
