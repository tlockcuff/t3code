import {
  ORCHESTRATION_WS_METHODS,
  type EnvironmentId as EnvironmentIdType,
  type OrchestrationThread,
  type OrchestrationThreadDetailPage,
  type OrchestrationThreadDetailSnapshot,
  type OrchestrationThreadStreamItem,
  SNAPSHOT_EPOCH_WILDCARD,
  type ThreadId as ThreadIdType,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom } from "effect/unstable/reactivity";

import { EnvironmentRegistry } from "../connection/registry.ts";
import { connectionProjectionPhase } from "../connection/model.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import * as ConnectionWakeups from "../connection/wakeups.ts";
import { EnvironmentCacheStore } from "../platform/persistence.ts";
import { subscribeDynamic } from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import { ThreadSnapshotLoader, type ThreadSnapshotWindow } from "./threadSnapshotHttp.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import { applyThreadDetailEvent } from "./threadReducer.ts";
import { THREAD_STATE_IDLE_TTL_MS } from "./threadRetention.ts";
import { followStreamInEnvironment } from "./runtime.ts";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadPageState,
  type EnvironmentThreadState,
  type EnvironmentThreadStatus,
} from "./threadState.ts";

// Exponential backoff for retrying transient expected failures on the thread
// subscription. Starts at 250ms (matching the previous fixed retry) and doubles
// up to a 5s cap so a persistently failing subscription no longer hammers the
// server ~4x/s over cellular for the whole atom TTL.
const THREAD_RETRY_BASE_DELAY_MS = 250;
const THREAD_RETRY_MAX_DELAY_MS = 5_000;

function statusWithoutLiveData(data: Option.Option<OrchestrationThread>): EnvironmentThreadStatus {
  return Option.isSome(data) ? "cached" : "empty";
}

/**
 * A warm cache with no messages is unsafe to resume via `afterSequence` alone.
 * Cursor replay only delivers events after the cached sequence — if the cache
 * ever saved an empty message list at a high sequence (common after
 * `thread.created` / early dispose, or a partial persist), historical
 * `thread.message-sent` events are skipped and the UI stays on the empty
 * conversation prompt until a full page reload rebuilds state.
 *
 * Prefer an HTTP snapshot whenever the cache has no messages. Empty threads
 * are cheap; recovering real history is correctness-critical.
 */
export function shouldRevalidateEmptyThreadCache(thread: OrchestrationThread): boolean {
  return thread.messages.length === 0;
}

/**
 * The thread does not exist on the server right now. That is either a genuine
 * deletion or a subscribe that raced thread creation: draft composers mount
 * this state under the client-minted thread id before the create command
 * commits, so "not found" here must NOT be treated as terminal — the thread
 * can materialize moments later. The subscribe handler raises this as
 * `OrchestrationGetSnapshotError` with a "was not found" message (see the
 * server's `subscribeThread` handler) — distinct from a transient
 * snapshot/replay error, which uses a different message. Both retry with the
 * same capped backoff; not-found additionally surfaces as deleted/absent
 * instead of as a sync error.
 */
function isThreadNotFoundFailure(cause: Cause.Cause<unknown>): boolean {
  return cause.reasons.some((reason) => {
    if (!Cause.isFailReason(reason)) {
      return false;
    }
    const error = reason.error;
    return (
      typeof error === "object" &&
      error !== null &&
      "_tag" in error &&
      (error as { _tag: unknown })._tag === "OrchestrationGetSnapshotError" &&
      "message" in error &&
      typeof (error as { message: unknown }).message === "string" &&
      (error as { message: string }).message.endsWith("was not found")
    );
  });
}

/**
 * Turn window sizes for paginated thread loads: the initial page covers the
 * last 10 user-anchored turns (subagent/fan-out turns ride along), each
 * "load earlier" tap fetches 20 more. Sized so first paint on the heaviest
 * observed threads stays around 100K gzipped while median threads load fully.
 */
export const INITIAL_THREAD_USER_TURN_LIMIT = 10;
export const OLDER_THREAD_PAGE_USER_TURN_LIMIT = 20;

function pageStateFromSnapshot(
  page: OrchestrationThreadDetailPage | undefined,
): Option.Option<EnvironmentThreadPageState> {
  return page === undefined
    ? Option.none()
    : Option.some({
        beforeCursor: page.beforeCursor,
        hasMore: page.hasMore,
        loadingOlder: false,
      });
}

interface ThreadOlderTurnRequestRegistry {
  /**
   * Registers the live state machine for a thread. Returns the deregistration
   * cleanup; registration lives exactly as long as the machine's scope, and a
   * successor machine for the same thread simply replaces the entry.
   */
  readonly register: (key: string, handler: () => void) => () => void;
  readonly request: (key: string) => boolean;
}

function makeThreadOlderTurnRequestRegistry(): ThreadOlderTurnRequestRegistry {
  const handlers = new Map<string, () => void>();
  return {
    register: (key, handler) => {
      handlers.set(key, handler);
      return () => {
        if (handlers.get(key) === handler) {
          handlers.delete(key);
        }
      };
    },
    request: (key) => {
      const handler = handlers.get(key);
      if (handler === undefined) {
        return false;
      }
      handler();
      return true;
    },
  };
}

const defaultOlderTurnRequestRegistry = makeThreadOlderTurnRequestRegistry();

/**
 * Channel from UI actions to the live per-thread state machines. The machines
 * resolve it from the Effect environment (overridable in tests); the default
 * instance is shared with the sync `requestOlderThreadTurns` entry point so
 * the apps get working wiring without providing anything.
 */
export class ThreadOlderTurnRequests extends Context.Reference<ThreadOlderTurnRequestRegistry>(
  "@t3tools/client-runtime/state/threads/ThreadOlderTurnRequests",
  { defaultValue: () => defaultOlderTurnRequestRegistry },
) {}

/**
 * Asks the live state machine for `threadId` to fetch the next older page.
 * Returns false when no machine is live or no fetch was started (no cursor,
 * already loading); callers render from `EnvironmentThreadState.page` and can
 * treat false as "nothing to do".
 */
export function requestOlderThreadTurns(
  environmentId: EnvironmentIdType,
  threadId: ThreadIdType,
): boolean {
  return defaultOlderTurnRequestRegistry.request(threadKey({ environmentId, threadId }));
}

function formatThreadError(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : "Could not synchronize the thread.";
}

function shouldPersistThread(thread: OrchestrationThread): boolean {
  const status = thread.session?.status;
  return status !== "starting" && status !== "running";
}

export const makeEnvironmentThreadState = Effect.fn("EnvironmentThreadState.make")(function* (
  threadId: ThreadIdType,
) {
  const supervisor = yield* EnvironmentSupervisor;
  const cache = yield* EnvironmentCacheStore;
  const snapshotLoader = yield* ThreadSnapshotLoader;
  const wakeups = yield* Effect.serviceOption(ConnectionWakeups.ConnectionWakeups);
  const environmentId = supervisor.target.environmentId;
  const cached = yield* cache.loadThread(environmentId, threadId).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not load cached thread.").pipe(
        Effect.annotateLogs({
          environmentId,
          threadId,
          error: error.message,
        }),
        Effect.as(Option.none<OrchestrationThreadDetailSnapshot>()),
      ),
    ),
  );
  const cachedThread = Option.map(cached, (snapshot) => snapshot.thread);
  const state = yield* SubscriptionRef.make<EnvironmentThreadState>({
    data: cachedThread,
    status: statusWithoutLiveData(cachedThread),
    error: Option.none(),
    // A cached windowed snapshot restores its page cursor so "load earlier"
    // works while rendering from cache; a cached full snapshot has no page.
    page: Option.flatMap(cached, (snapshot) => pageStateFromSnapshot(snapshot.page)),
  });
  // Seed the resume cursor from the cached snapshot so a warm cache can catch up
  // via `afterSequence` instead of re-downloading the full thread body.
  const lastSequence = yield* SubscriptionRef.make(
    Option.match(cached, { onNone: () => 0, onSome: (snapshot) => snapshot.snapshotSequence }),
  );
  // Track the epoch the resume cursor belongs to. Sent on subscribe so the
  // server can detect a DB reset/restore (new epoch) and serve a fresh snapshot
  // instead of a cursor replay the client could never reconcile. Refreshed on
  // every snapshot frame so a post-reset snapshot re-anchors the epoch.
  const lastEpoch = yield* SubscriptionRef.make(
    Option.match(cached, {
      onNone: () => Option.none<string>(),
      onSome: (snapshot) => Option.some(snapshot.epoch),
    }),
  );
  const awaitingCompletion = yield* Ref.make(false);
  // Bumped whenever loaded history may have been rewritten out from under an
  // in-flight older-page fetch (snapshot replacement, revert, deletion). A
  // page response captured under an older epoch is discarded, not merged.
  const historyEpoch = yield* Ref.make(0);
  // Serializes stream-item application against older-page staleness checks +
  // merges. Without it, a revert or snapshot processed between loadOlderTurns'
  // epoch check and its merge could still slip resurrected history in.
  const applyLock = yield* Semaphore.make(1);
  // Whether the connected server accepts windowed reads; set per subscription
  // from the session config. Gates loadOlderTurns so a reconnect to a
  // pre-pagination server never sends unsupported window parameters.
  const paginationSupported = yield* Ref.make(false);
  // An older page whose thread watermark is ahead of the live state, parked
  // until the subscription catches up (see mergeOlderPage's caller). At most
  // one can exist because loadOlderTurns no-ops while loadingOlder is true.
  const pendingOlderPage = yield* Ref.make<{
    readonly snapshot: OrchestrationThreadDetailSnapshot;
    readonly epoch: number;
  } | null>(null);
  const persistence = yield* Queue.sliding<OrchestrationThreadDetailSnapshot>(1);

  // Set when an empty warm cache could not be revalidated over HTTP. Cleared
  // once a live snapshot frame arrives so subsequent resumes can use cursors.
  const forceFullSnapshotResumeRef = yield* Ref.make(false);

  const persist = Effect.fn("EnvironmentThreadState.persist")(function* (
    snapshot: OrchestrationThreadDetailSnapshot,
  ) {
    yield* cache.saveThread(environmentId, snapshot).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not persist the thread cache.").pipe(
          Effect.annotateLogs({
            environmentId,
            threadId,
            error: error.message,
          }),
        ),
      ),
    );
  });

  yield* Stream.fromQueue(persistence).pipe(
    Stream.debounce("500 millis"),
    Stream.runForEach(persist),
    Effect.forkScoped,
  );

  const setSynchronizing = SubscriptionRef.update(state, (current) =>
    current.status === "deleted"
      ? current
      : {
          ...current,
          status: "synchronizing" as const,
          error: Option.none(),
        },
  );
  const setReady = SubscriptionRef.update(state, (current) =>
    current.status === "live" || current.status === "deleted"
      ? current
      : {
          ...current,
          status: "synchronizing" as const,
          error: Option.none(),
        },
  );
  const setDisconnected = Effect.gen(function* () {
    yield* Ref.set(awaitingCompletion, false);
    // The capability belongs to the session that advertised it. During a
    // reconnect, a new prepared connection can exist before the new session's
    // config arrives; leaving the old value would let loadOlderTurns send
    // window parameters to a server that may not accept them (review
    // finding). makeSubscribeInput re-sets it from the next session's config.
    yield* Ref.set(paginationSupported, false);
    yield* SubscriptionRef.update(state, (current) => ({
      ...current,
      status: current.status === "deleted" ? current.status : statusWithoutLiveData(current.data),
    }));
  });
  const setStreamError = (cause: Cause.Cause<unknown>) =>
    Ref.set(awaitingCompletion, false).pipe(
      Effect.andThen(
        SubscriptionRef.update(state, (current) => ({
          ...current,
          status:
            current.status === "deleted" ? current.status : statusWithoutLiveData(current.data),
          error: Option.some(formatThreadError(cause)),
        })),
      ),
    );

  const setThread = Effect.fn("EnvironmentThreadState.setThread")(function* (
    thread: OrchestrationThread,
    // "keep" preserves the current page state (live events touch only loaded
    // recent turns); a snapshot or merged page passes its own page state.
    page: Option.Option<EnvironmentThreadPageState> | "keep",
  ) {
    const waiting = yield* Ref.get(awaitingCompletion);
    yield* SubscriptionRef.update(state, (current) => ({
      data: Option.some(thread),
      status: waiting ? ("synchronizing" as const) : ("live" as const),
      error: Option.none(),
      page: page === "keep" ? current.page : page,
    }));
    // Active threads can update many times per second and retain large tool
    // payloads. The server remains the source of truth while a turn is active;
    // persist once it settles so cache encoding stays off the streaming path.
    // Persist the thread together with the sequence AND epoch it reflects so the
    // next warm cache can resume from exactly here — and so a later epoch check
    // can detect a server reset/restore.
    if (shouldPersistThread(thread)) {
      const snapshotSequence = yield* SubscriptionRef.get(lastSequence);
      const epoch = yield* SubscriptionRef.get(lastEpoch);
      const currentPage = yield* SubscriptionRef.get(state).pipe(Effect.map((value) => value.page));
      yield* Queue.offer(persistence, {
        snapshotSequence,
        epoch: Option.getOrElse(epoch, () => SNAPSHOT_EPOCH_WILDCARD),
        thread,
        // Persist the window boundary with the window's content so a cache
        // restore can keep paging from where the loaded history ends.
        ...Option.match(currentPage, {
          onNone: () => ({}),
          onSome: (value) =>
            ({
              page: {
                beforeCursor: value.beforeCursor,
                hasMore: value.hasMore,
                snapshotSequence,
              },
            }) as const,
        }),
      });
    }
  });

  const setDeleted = Effect.fn("EnvironmentThreadState.setDeleted")(function* () {
    yield* Ref.set(awaitingCompletion, false);
    yield* Ref.update(historyEpoch, (epoch) => epoch + 1);
    yield* SubscriptionRef.set(state, {
      data: Option.none(),
      status: "deleted",
      error: Option.none(),
      page: Option.none(),
    });
    yield* cache.removeThread(environmentId, threadId).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not remove the cached thread.").pipe(
          Effect.annotateLogs({
            environmentId,
            threadId,
            error: error.message,
          }),
        ),
      ),
    );
  });

  // Load a fresh detail snapshot over HTTP, waiting for a prepared connection so
  // the request can be authenticated (mirrors the socket path, which waits for a
  // live session). Returns `Option.none()` when no snapshot can be established.
  const loadColdSnapshot = Effect.fn("EnvironmentThreadState.loadColdSnapshot")(function* (
    window?: ThreadSnapshotWindow,
  ) {
    const prepared = yield* SubscriptionRef.changes(supervisor.prepared).pipe(
      Stream.filter(Option.isSome),
      Stream.map((current) => current.value),
      Stream.runHead,
    );
    return Option.isSome(prepared)
      ? yield* snapshotLoader.load(prepared.value, threadId, window)
      : Option.none<OrchestrationThreadDetailSnapshot>();
  });

  // Merges an older disjoint page below the currently loaded window. All four
  // windowed collections prepend; identity dedupe guards the (server-bug or
  // cursor-misuse) case of overlapping pages so a row never renders twice.
  const mergeOlderPage = Effect.fn("EnvironmentThreadState.mergeOlderPage")(function* (
    snapshot: OrchestrationThreadDetailSnapshot,
  ) {
    // The merge is built inside the update callback so it composes with
    // whatever thread value is current at commit time. The applyLock already
    // serializes this against event application; the atomic build is defense
    // in depth against future callers outside the lock.
    let merged: OrchestrationThread | null = null;
    yield* SubscriptionRef.update(state, (value) => {
      if (Option.isNone(value.data)) {
        return value;
      }
      const loaded = value.data.value;
      const older = snapshot.thread;
      const mergeById = <T extends { readonly id: string }>(
        olderRows: ReadonlyArray<T>,
        loadedRows: ReadonlyArray<T>,
      ): ReadonlyArray<T> => {
        const seen = new Set(loadedRows.map((row) => row.id));
        return [...olderRows.filter((row) => !seen.has(row.id)), ...loadedRows];
      };
      const seenCheckpoints = new Set(loaded.checkpoints.map((row) => row.turnId));
      merged = {
        // Thread metadata stays the loaded (newer) snapshot's; only the
        // windowed collections gain rows from the older page.
        ...loaded,
        messages: mergeById(older.messages, loaded.messages),
        activities: mergeById(older.activities, loaded.activities),
        proposedPlans: mergeById(older.proposedPlans, loaded.proposedPlans),
        checkpoints: [
          ...older.checkpoints.filter((row) => !seenCheckpoints.has(row.turnId)),
          ...loaded.checkpoints,
        ],
      };
      return {
        ...value,
        data: Option.some(merged),
        page: pageStateFromSnapshot(snapshot.page),
      };
    });
    // Persist the widened window under the *loaded* watermark: the merged
    // content is only known consistent with the state it merged into, not
    // with the page's own (possibly newer) sequence.
    if (merged !== null && shouldPersistThread(merged)) {
      const snapshotSequence = yield* SubscriptionRef.get(lastSequence);
      const epoch = yield* SubscriptionRef.get(lastEpoch);
      yield* Queue.offer(persistence, {
        snapshotSequence,
        epoch: Option.getOrElse(epoch, () => SNAPSHOT_EPOCH_WILDCARD),
        thread: merged,
        ...(snapshot.page === undefined ? {} : { page: { ...snapshot.page, snapshotSequence } }),
      });
    }
  });

  // Merges a parked older page once the live state has caught up to the
  // page's thread watermark, or discards it if history was rewritten
  // (epoch advanced) while it waited. Must run under applyLock.
  const tryMergePendingOlderPage = Effect.fn("EnvironmentThreadState.tryMergePendingOlderPage")(
    function* () {
      const pending = yield* Ref.get(pendingOlderPage);
      if (pending === null) {
        return;
      }
      const epochNow = yield* Ref.get(historyEpoch);
      if (epochNow !== pending.epoch) {
        yield* Ref.set(pendingOlderPage, null);
        yield* SubscriptionRef.update(state, (value) => ({
          ...value,
          page: Option.map(value.page, (existing) => ({ ...existing, loadingOlder: false })),
        }));
        return;
      }
      const watermark = pending.snapshot.page?.threadSequence;
      const loadedSequence = yield* SubscriptionRef.get(lastSequence);
      if (watermark !== undefined && watermark > loadedSequence) {
        return;
      }
      yield* Ref.set(pendingOlderPage, null);
      yield* mergeOlderPage(pending.snapshot);
    },
  );

  // Body of applyItem, running under applyLock.
  const applyItemLocked = Effect.fn("EnvironmentThreadState.applyItemLocked")(function* (
    item: OrchestrationThreadStreamItem,
  ) {
    if (item.kind === "synchronized") {
      yield* Ref.set(awaitingCompletion, false);
      yield* SubscriptionRef.update(state, (current) =>
        Option.isSome(current.data) && current.status !== "deleted"
          ? { ...current, status: "live" as const, error: Option.none() }
          : current,
      );
      return;
    }

    if (item.kind === "snapshot") {
      // A fresh snapshot replaces all loaded history, including older
      // pages: a turn reverted while disconnected would otherwise survive
      // in the preserved history with no event left to remove it. The
      // epoch bump discards any older-page fetch racing this snapshot.
      yield* Ref.update(historyEpoch, (epoch) => epoch + 1);
      // Advance the cursor first: `setThread` reads it to tag the persisted
      // snapshot with the sequence it reflects. Re-anchor the epoch too: a fresh
      // snapshot served after a server reset/restore carries the new epoch, and
      // wholesale-replacing the thread discards the pre-reset cached state.
      yield* SubscriptionRef.set(lastSequence, item.snapshot.snapshotSequence);
      yield* SubscriptionRef.set(lastEpoch, Option.some(item.snapshot.epoch));
      yield* Ref.set(forceFullSnapshotResumeRef, false);
      yield* setThread(item.snapshot.thread, pageStateFromSnapshot(item.snapshot.page));
      return;
    }

    const sequence = yield* SubscriptionRef.get(lastSequence);
    if (item.event.sequence <= sequence) {
      return;
    }

    const current = yield* SubscriptionRef.get(state);
    if (Option.isNone(current.data)) {
      if (item.event.type === "thread.deleted") {
        yield* SubscriptionRef.set(lastSequence, item.event.sequence);
        yield* setDeleted();
        return;
      }
      // A non-delete event arrived with no base thread data to apply it to.
      // Do NOT advance the cursor: consuming-but-not-applying it would let a
      // later resubscribe skip past it permanently (the previous code advanced
      // the cursor unconditionally, dropping the event). Instead reload a fresh
      // snapshot; applying it advances the cursor past this event, and any
      // events replayed after it dedupe by sequence.
      const reloaded = yield* loadColdSnapshot();
      if (Option.isSome(reloaded)) {
        // Advance the cursor first: `setThread` reads it to tag the persisted
        // snapshot with the sequence it reflects.
        yield* SubscriptionRef.set(lastSequence, reloaded.value.snapshotSequence);
        yield* SubscriptionRef.set(lastEpoch, Option.some(reloaded.value.epoch));
        yield* setThread(reloaded.value.thread, pageStateFromSnapshot(reloaded.value.page));
      }
      return;
    }
    // The event applies against real base data, so advance the cursor before
    // reducing (`setThread` tags the persisted snapshot with this sequence). A
    // "unchanged" result is still fully consumed — it just doesn't mutate this
    // thread — so the cursor advances for it too.
    yield* SubscriptionRef.set(lastSequence, item.event.sequence);
    // A live event applied on top of real data means we now hold genuine
    // history past the (possibly unrevalidated empty) seed, so a later resume
    // can safely replay from the cursor. Clear the force flag that would
    // otherwise keep re-requesting a full snapshot on every resubscribe.
    yield* Ref.set(forceFullSnapshotResumeRef, false);
    if (item.event.type === "thread.reverted") {
      // A revert rewrites loaded history (whole turns disappear), so an
      // older-page fetch in flight may straddle the removed range; the epoch
      // bump discards it. The stored page cursor stays valid: cursors are an
      // (anchor, turnId) keyset derived from event content, which survives
      // the revert projector's row rewrite, so no refresh is needed — the
      // revert reducer's turn filtering fully handles loaded history.
      yield* Ref.update(historyEpoch, (epoch) => epoch + 1);
    }
    const result = applyThreadDetailEvent(current.data.value, item.event);
    if (result.kind === "updated") {
      yield* setThread(result.thread, "keep");
    } else if (result.kind === "deleted") {
      yield* setDeleted();
    }
    // The event may have advanced the live state past a parked page's
    // watermark; merge it as soon as that happens.
    yield* tryMergePendingOlderPage();
  });

  const applyItem = Effect.fn("EnvironmentThreadState.applyItem")(function* (
    item: OrchestrationThreadStreamItem,
  ) {
    yield* applyLock.withPermits(1)(applyItemLocked(item));
  });

  const loadOlderTurns = Effect.fn("EnvironmentThreadState.loadOlderTurns")(function* () {
    // Gated on the connected server's capability: a reconnect to a
    // pre-pagination server must never receive window parameters.
    if (!(yield* Ref.get(paginationSupported))) {
      return;
    }
    const current = yield* SubscriptionRef.get(state);
    const page = Option.getOrNull(current.page);
    if (page === null || page.loadingOlder || !page.hasMore || page.beforeCursor === null) {
      return;
    }
    const prepared = Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
    if (prepared === null) {
      return;
    }
    const epochAtStart = yield* Ref.get(historyEpoch);
    yield* SubscriptionRef.update(state, (value) => ({
      ...value,
      page: Option.map(value.page, (existing) => ({ ...existing, loadingOlder: true })),
    }));
    const window: ThreadSnapshotWindow = {
      turnLimit: OLDER_THREAD_PAGE_USER_TURN_LIMIT,
      beforeCursor: page.beforeCursor,
    };
    const response = yield* snapshotLoader.load(prepared, threadId, window);
    // Staleness check and merge run under the same lock as stream-item
    // application, so a revert/snapshot cannot land between them (TOCTOU
    // review finding) — anything that rewrites history bumps the epoch
    // before this permit is acquired.
    yield* applyLock.withPermits(1)(
      Effect.gen(function* () {
        const epochNow = yield* Ref.get(historyEpoch);
        const loadedSequence = yield* SubscriptionRef.get(lastSequence);
        // A page carrying a sequence older than the loaded state was read
        // from a projection behind what we render; merging it could
        // resurrect turns a newer snapshot or revert already removed.
        const stale =
          epochNow !== epochAtStart ||
          Option.match(response, {
            onNone: () => false,
            onSome: (snapshot) => snapshot.snapshotSequence < loadedSequence,
          });
        if (Option.isNone(response) || stale) {
          yield* SubscriptionRef.update(state, (value) => ({
            ...value,
            page: Option.map(value.page, (existing) => ({ ...existing, loadingOlder: false })),
          }));
          return;
        }
        // A page read AHEAD of the live state may include content (e.g.
        // streaming deltas of an out-of-window turn) the subscription has
        // not delivered yet; merging now and then replaying those events
        // would duplicate them. Park the page until the live state reaches
        // the page's thread-scoped watermark; loadingOlder stays true so
        // the UI shows progress and no second fetch starts. Pages from
        // pre-watermark servers (threadSequence absent) merge immediately,
        // preserving the old behavior.
        const watermark = response.value.page?.threadSequence;
        if (watermark !== undefined && watermark > loadedSequence) {
          yield* Ref.set(pendingOlderPage, {
            snapshot: response.value,
            epoch: epochNow,
          });
          return;
        }
        yield* mergeOlderPage(response.value);
      }),
    );
  });

  yield* SubscriptionRef.changes(supervisor.state).pipe(
    Stream.runForEach((connectionState) => {
      switch (connectionProjectionPhase(connectionState)) {
        case "synchronizing":
          return setSynchronizing;
        case "disconnected":
          return setDisconnected;
        case "ready":
          return setReady;
      }
    }),
    Effect.forkScoped,
  );

  // Current backoff delay for retrying expected failures. Reset to the base
  // whenever an item is successfully applied (the stream recovered).
  const retryDelayMs = yield* Ref.make(THREAD_RETRY_BASE_DELAY_MS);

  const handleExpectedFailure = (cause: Cause.Cause<unknown>) =>
    Effect.gen(function* () {
      if (isThreadNotFoundFailure(cause)) {
        // Surface as deleted/absent, but keep the retry loop alive: this
        // state is mounted under client-minted thread ids before the create
        // command commits (draft composers), so a terminal latch here froze
        // brand-new conversations — the thread was created moments after the
        // failed subscribe and no live update ever rendered until a full
        // reload. The capped backoff keeps genuinely deleted threads from
        // hammering the server until the atom's idle TTL unmounts it.
        yield* setDeleted();
      } else {
        yield* setStreamError(cause);
      }
      // Back off exponentially (capped) before the subscription is re-issued so
      // a persistently failing subscription does not retry forever at 250ms.
      const delayMs = yield* Ref.get(retryDelayMs);
      yield* Ref.set(retryDelayMs, Math.min(delayMs * 2, THREAD_RETRY_MAX_DELAY_MS));
      yield* Effect.sleep(Duration.millis(delayMs));
    });

  const foregroundResubscriptions = Option.match(wakeups, {
    onNone: () => Stream.never,
    onSome: (service) =>
      service.changes.pipe(Stream.filter(ConnectionWakeups.shouldResubscribeAfterWakeup)),
  });

  // Resolved per subscription attempt, not once: see the equivalent comment in
  // state/shell.ts. Combines empty-cache revalidation / epoch resume (local)
  // with windowed pagination capability gating (upstream).
  const makeSubscribeInput = Effect.fn("EnvironmentThreadState.makeSubscribeInput")(function* (
    session: RpcSession,
  ) {
    const config = yield* session.initialConfig.pipe(
      Effect.orElseSucceed(
        () =>
          ({}) as {
            threadResumeCompletionMarker?: boolean;
            threadSnapshotPagination?: boolean;
          },
      ),
    );
    const supportsCompletionMarker = config.threadResumeCompletionMarker === true;
    // Windowed loads are gated on the server capability: pre-pagination
    // servers reject unknown query params, and a windowed WS fallback to
    // such a server would silently hide history.
    const supportsPagination = config.threadSnapshotPagination === true;
    yield* Ref.set(paginationSupported, supportsPagination);
    yield* Ref.set(awaitingCompletion, supportsCompletionMarker);
    yield* setSynchronizing;

    let current = yield* SubscriptionRef.get(state);
    // A windowed cache resuming against a server without pagination is a
    // trap: afterSequence resume keeps only the window, and the missing
    // older turns can never be loaded (the server has no cursor reads).
    // Drop the window marker and treat the data as needing a full reload.
    if (!supportsPagination && Option.isSome(current.page)) {
      yield* Ref.update(historyEpoch, (epoch) => epoch + 1);
      yield* SubscriptionRef.update(state, (value) => ({
        ...value,
        data: Option.none(),
        status: value.status === "deleted" ? value.status : ("empty" as const),
        page: Option.none(),
      }));
      yield* SubscriptionRef.set(lastSequence, 0);
      yield* SubscriptionRef.set(lastEpoch, Option.none());
      current = yield* SubscriptionRef.get(state);
    }

    // Cold load, or revalidate an empty warm cache (cursor-resume of an empty
    // cache permanently hides earlier message events). Completion-marker
    // servers replay missing history themselves, so empty revalidation is
    // skipped for them.
    const emptyNeedsRevalidation =
      Option.isSome(current.data) &&
      shouldRevalidateEmptyThreadCache(current.data.value) &&
      !supportsCompletionMarker;
    let usedUnrevalidatedEmptyCache = false;
    if (current.status !== "deleted" && (Option.isNone(current.data) || emptyNeedsRevalidation)) {
      const prepared = yield* SubscriptionRef.get(supervisor.prepared).pipe(
        Effect.flatMap(
          Option.match({
            onSome: Effect.succeed,
            onNone: () =>
              SubscriptionRef.changes(supervisor.prepared).pipe(
                Stream.filter(Option.isSome),
                Stream.map((value) => value.value),
                Stream.runHead,
                Effect.map(Option.getOrThrow),
              ),
          }),
        ),
      );
      const httpSnapshot = yield* snapshotLoader.load(
        prepared,
        threadId,
        supportsPagination ? { turnLimit: INITIAL_THREAD_USER_TURN_LIMIT } : undefined,
      );
      if (Option.isSome(httpSnapshot)) {
        yield* applyItem({ kind: "snapshot", snapshot: httpSnapshot.value });
        current = yield* SubscriptionRef.get(state);
      } else if (emptyNeedsRevalidation) {
        usedUnrevalidatedEmptyCache = true;
      }
    }

    // applyItem clears the force flag on every snapshot. Re-arm it only when
    // the empty-cache revalidation failed so the first socket frame is a full
    // snapshot rather than a cursor replay past missing history.
    if (usedUnrevalidatedEmptyCache) {
      yield* Ref.set(forceFullSnapshotResumeRef, true);
    }

    const sequence = yield* SubscriptionRef.get(lastSequence);
    // Resume from the cursor whenever we hold thread data, unless an
    // unrevalidated empty cache armed the force flag.
    const canResume = Option.isSome(current.data) && !Ref.getUnsafe(forceFullSnapshotResumeRef);
    if (!supportsCompletionMarker && canResume) {
      yield* SubscriptionRef.update(state, (value) => ({
        ...value,
        status: value.status === "deleted" ? value.status : ("live" as const),
        error: Option.none(),
      }));
    }

    const completionMarker = supportsCompletionMarker
      ? { requestCompletionMarker: true as const }
      : {};
    const paginationWindow = supportsPagination
      ? { turnLimit: INITIAL_THREAD_USER_TURN_LIMIT }
      : {};
    if (!canResume) {
      return { threadId, ...completionMarker, ...paginationWindow };
    }
    // Send the epoch the cursor belongs to so the server can detect a DB
    // reset/restore and reply with a fresh snapshot instead of a doomed
    // cursor replay.
    return Option.match(SubscriptionRef.getUnsafe(lastEpoch), {
      onNone: () => ({
        threadId,
        afterSequence: sequence,
        ...completionMarker,
        ...paginationWindow,
      }),
      onSome: (epoch) => ({
        threadId,
        afterSequence: sequence,
        epoch,
        ...completionMarker,
        ...paginationWindow,
      }),
    });
  });

  yield* setSynchronizing;
  yield* Effect.forkScoped(
    subscribeDynamic(ORCHESTRATION_WS_METHODS.subscribeThread, makeSubscribeInput, {
      onExpectedFailure: handleExpectedFailure,
      // The retry delay is applied inside `handleExpectedFailure` (exponential
      // backoff), so the RPC layer re-subscribes immediately afterwards.
      retryExpectedFailureAfter: "0 millis",
      resubscribe: foregroundResubscriptions,
    }).pipe(
      // A recovered stream resets the backoff so the next transient blip starts
      // fresh at the base delay.
      Stream.tap(() => Ref.set(retryDelayMs, THREAD_RETRY_BASE_DELAY_MS)),
      Stream.runForEach(applyItem),
    ),
  );

  // Expose loadOlderTurns to UI actions through the request registry.
  // Requests funnel through a sliding queue drained serially, so mashing
  // "load earlier" coalesces (loadOlderTurns itself no-ops while a fetch is
  // in flight).
  const olderTurnRequestRegistry = yield* ThreadOlderTurnRequests;
  const olderTurnRequests = yield* Queue.sliding<void>(1);
  yield* Stream.fromQueue(olderTurnRequests).pipe(
    Stream.runForEach(() => loadOlderTurns()),
    Effect.forkScoped,
  );
  const deregister = olderTurnRequestRegistry.register(
    threadKey({ environmentId, threadId }),
    () => {
      Queue.offerUnsafe(olderTurnRequests, undefined);
    },
  );
  yield* Effect.addFinalizer(() => Effect.sync(deregister));

  yield* Effect.addFinalizer(() =>
    Effect.all([
      SubscriptionRef.get(state),
      SubscriptionRef.get(lastSequence),
      SubscriptionRef.get(lastEpoch),
    ]).pipe(
      Effect.flatMap(([current, snapshotSequence, epoch]) =>
        Option.match(current.data, {
          onNone: () => Effect.void,
          onSome: (thread) =>
            shouldPersistThread(thread)
              ? persist({
                  snapshotSequence,
                  epoch: Option.getOrElse(epoch, () => SNAPSHOT_EPOCH_WILDCARD),
                  thread,
                  ...Option.match(current.page, {
                    onNone: () => ({}),
                    onSome: (page) =>
                      ({
                        page: {
                          beforeCursor: page.beforeCursor,
                          hasMore: page.hasMore,
                          snapshotSequence,
                        },
                      }) as const,
                  }),
                })
              : Effect.void,
        }),
      ),
    ),
  );

  return state;
});

export function threadStateChanges(environmentId: EnvironmentIdType, threadId: ThreadIdType) {
  return followStreamInEnvironment(
    environmentId,
    Stream.unwrap(makeEnvironmentThreadState(threadId).pipe(Effect.map(SubscriptionRef.changes))),
  );
}

export function createEnvironmentThreadStateAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry | EnvironmentCacheStore | ThreadSnapshotLoader | R,
    E
  >,
) {
  const stateAtomFamily = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return runtime
      .atom(threadStateChanges(environmentId, threadId), {
        initialValue: EMPTY_ENVIRONMENT_THREAD_STATE,
      })
      .pipe(
        Atom.setIdleTTL(THREAD_STATE_IDLE_TTL_MS),
        Atom.withLabel(`environment-thread-state:${key}`),
      );
  });

  const stateAtom = (environmentId: EnvironmentIdType, threadId: ThreadIdType) =>
    stateAtomFamily(threadKey({ environmentId, threadId }));

  const stateValueAtomFamily = Atom.family((key: string) =>
    Atom.make((get) =>
      Option.getOrElse(
        AsyncResult.value(get(stateAtomFamily(key))),
        () => EMPTY_ENVIRONMENT_THREAD_STATE,
      ),
    ).pipe(
      Atom.setIdleTTL(THREAD_STATE_IDLE_TTL_MS),
      Atom.withLabel(`environment-thread-state-value:${key}`),
    ),
  );

  const stateValueAtom = (environmentId: EnvironmentIdType, threadId: ThreadIdType) =>
    stateValueAtomFamily(threadKey({ environmentId, threadId }));

  return {
    stateAtom,
    stateValueAtom,
  };
}

export * from "./archivedThreads.ts";
export * from "./checkpointDiff.ts";
export * from "./composerPathSearch.ts";
export * from "./threadCommands.ts";
export * from "./threadFeedback.ts";
export * from "./threadDetail.ts";
export * from "./threadReducer.ts";
export * from "./threadRetention.ts";
export * from "./threadSettled.ts";
export * from "./threadShell.ts";
export * from "./threadSnapshotHttp.ts";
export * from "./threadSort.ts";
export * from "./threadState.ts";
