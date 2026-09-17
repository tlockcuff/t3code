import type {
  EnvironmentPushRegisterResult,
  EnvironmentPushUnregisterResult,
} from "@t3tools/contracts";
import type { RelayDeviceRegistrationRequest } from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { PreparedConnection } from "../connection/model.ts";
import type { RemoteEnvironmentAuthorization } from "../authorization/service.ts";
import type { ManagedRelayDpopSigner } from "../relay/managedRelay.ts";
import {
  makeEnvironmentHttpApiUrlBuilder,
  type RemoteEnvironmentRequestError,
} from "../rpc/http.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";

const DEFAULT_PUSH_REGISTRATION_TIMEOUT_MS = 8_000;

/**
 * Registers a device's APNs push token directly with its paired environment
 * server (self-hosted push), using the same authenticated-HTTP path as the
 * other environment endpoints. No managed relay / Clerk handshake is involved —
 * the device's existing environment session authorizes the request.
 */
export const registerPushDeviceOverHttp = Effect.fn(
  "clientRuntime.state.registerPushDeviceOverHttp",
)(function* (input: {
  readonly prepared: PreparedConnection;
  readonly payload: RelayDeviceRegistrationRequest;
  readonly signer: Option.Option<ManagedRelayDpopSigner["Service"]>;
  readonly remoteAuthorization?: Option.Option<RemoteEnvironmentAuthorization["Service"]>;
  readonly timeoutMs?: number;
}) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...input,
    group: "push",
    method: "POST",
    url: (httpBaseUrl) => makeEnvironmentHttpApiUrlBuilder(httpBaseUrl).push.registerDevice(),
    timeoutMs: input.timeoutMs ?? DEFAULT_PUSH_REGISTRATION_TIMEOUT_MS,
    request: ({ client, headers }) => client.registerDevice({ payload: input.payload, headers }),
  });
});

export const unregisterPushDeviceOverHttp = Effect.fn(
  "clientRuntime.state.unregisterPushDeviceOverHttp",
)(function* (input: {
  readonly prepared: PreparedConnection;
  readonly deviceId: string;
  readonly signer: Option.Option<ManagedRelayDpopSigner["Service"]>;
  readonly remoteAuthorization?: Option.Option<RemoteEnvironmentAuthorization["Service"]>;
  readonly timeoutMs?: number;
}) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...input,
    group: "push",
    method: "DELETE",
    url: (httpBaseUrl) =>
      makeEnvironmentHttpApiUrlBuilder(httpBaseUrl).push.unregisterDevice({
        params: { deviceId: input.deviceId },
      }),
    timeoutMs: input.timeoutMs ?? DEFAULT_PUSH_REGISTRATION_TIMEOUT_MS,
    request: ({ client, headers }) =>
      client.unregisterDevice({ params: { deviceId: input.deviceId }, headers }),
  });
});

export type RegisterPushDeviceError = RemoteEnvironmentRequestError;
export type { EnvironmentPushRegisterResult, EnvironmentPushUnregisterResult };
