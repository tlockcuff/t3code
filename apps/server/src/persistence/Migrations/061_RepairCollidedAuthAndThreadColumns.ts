import * as Effect from "effect/Effect";

import Migration0041 from "./041_AuthSessionClientConnection.ts";
import Migration0042 from "./042_ProjectionThreadLinkedPullRequest.ts";
import Migration0043 from "./043_ProjectionThreadsUnsettledAt.ts";
import Migration0044 from "./044_ClearAutomaticProjectModelDefaults.ts";

// 058 replayed the collided range as 45-52, but the fork's renumbering had
// shifted IDs 41-44 too: those databases recorded 41-44 under the names now
// assigned to 37-40, so `auth_sessions.client_surface`,
// `client_app_version`, `projection_threads.linked_pull_request_json` and
// `unsettled_at` were never added. The read model selects those columns, so
// `listThreads` failed with a bare SQLITE(1) logic error.
//
// 041-043 guard on PRAGMA table_info and 044 only nulls fields that are
// already null on a second run, so replaying the range is a no-op wherever
// it already landed.
export default Effect.gen(function* () {
  yield* Migration0041;
  yield* Migration0042;
  yield* Migration0043;
  yield* Migration0044;
});
