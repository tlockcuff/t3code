import * as Schema from "effect/Schema";

import { NonNegativeInt, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

/** Providers whose on-disk sessions can be imported into a T3 thread. */
export const ImportableSessionProvider = Schema.Literals(["claude", "codex"]);
export type ImportableSessionProvider = typeof ImportableSessionProvider.Type;

export const ImportableSession = Schema.Struct({
  provider: ImportableSessionProvider,
  /** Provider-native session id, used to resume the original context. */
  sessionId: Schema.String,
  filePath: Schema.String,
  cwd: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  title: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  updatedAt: Schema.NullOr(Schema.String),
  messageCount: NonNegativeInt,
});
export type ImportableSession = typeof ImportableSession.Type;

export const OrchestrationListImportableSessionsInput = Schema.Struct({});
export type OrchestrationListImportableSessionsInput =
  typeof OrchestrationListImportableSessionsInput.Type;

export const OrchestrationListImportableSessionsResult = Schema.Struct({
  sessions: Schema.Array(ImportableSession),
});
export type OrchestrationListImportableSessionsResult =
  typeof OrchestrationListImportableSessionsResult.Type;

export const OrchestrationImportSessionInput = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
  provider: ImportableSessionProvider,
  sessionId: Schema.String,
  filePath: Schema.String,
  modelSelection: ModelSelection,
});
export type OrchestrationImportSessionInput = typeof OrchestrationImportSessionInput.Type;

export const OrchestrationImportSessionResult = Schema.Struct({
  threadId: ThreadId,
  importedMessageCount: NonNegativeInt,
});
export type OrchestrationImportSessionResult = typeof OrchestrationImportSessionResult.Type;

export const SESSION_IMPORT_WS_METHODS = {
  listImportableSessions: "orchestration.listImportableSessions",
  importSession: "orchestration.importSession",
} as const;

export class OrchestrationImportSessionError extends Schema.TaggedError<OrchestrationImportSessionError>()(
  "OrchestrationImportSessionError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
