import * as Effect from "effect/Effect";

import Migration0045 from "./045_ProjectionProjectsAutoPull.ts";
import Migration0046 from "./046_RepairAutomaticSettlementTimestamps.ts";
import Migration0047 from "./047_ProjectionProjectIcon.ts";
import Migration0048 from "./048_ProjectionThreadBranchPullRequest.ts";
import Migration0049 from "./049_ProjectionThreadsActiveOrderKey.ts";
import Migration0050 from "./050_ProjectionThreadPullRequests.ts";
import Migration0052 from "./052_ProjectionContextUsageIndex.ts";

// Some development builds recorded IDs 45-51 for an older migration sequence.
// Released builds then skipped the migrations now assigned to those IDs,
// leaving projection queries ahead of the schema. Each migration is
// idempotent, so replay the whole collided range under a fresh ID.
export default Effect.gen(function* () {
  yield* Migration0045;
  yield* Migration0046;
  yield* Migration0047;
  yield* Migration0048;
  yield* Migration0049;
  yield* Migration0050;
  yield* Migration0052;
});
