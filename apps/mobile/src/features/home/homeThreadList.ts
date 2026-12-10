import * as Arr from "effect/Array";
import * as Order from "effect/Order";
import * as HomeProjectScopes from "@t3tools/client-runtime/state/home-project-scopes";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, SidebarProjectGroupingMode } from "@t3tools/contracts";

import { m, type MessageResolver } from "../../i18n/messages";

export {
  findHomeProjectScope,
  homeProjectIconFallbacksByKey,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
  type HomeProjectScope,
  type HomeProjectSortOrder,
} from "@t3tools/client-runtime/state/home-project-scopes";

/**
 * Resolves the active space label to the one the list should filter by.
 * A label no loaded project carries (renamed, removed, environment offline)
 * behaves as unset so the list never silently empties.
 */
export function resolveHomeSpaceFilter(
  projects: ReadonlyArray<EnvironmentProject>,
  space: string | null,
): string | null {
  return space !== null && projects.some((project) => project.space === space) ? space : null;
}

/** Distinct non-null space labels across projects, sorted for the Space filter menu. */
export function collectHomeSpaces(
  projects: ReadonlyArray<EnvironmentProject>,
): ReadonlyArray<string> {
  return Arr.sort(
    Array.from(new Set(projects.flatMap((project) => (project.space ? [project.space] : [])))),
    Order.String,
  );
}

export function buildHomeProjectScopes(
  input: {
    readonly projects: ReadonlyArray<EnvironmentProject>;
    readonly environmentId: EnvironmentId | null;
    /** Already resolved through `resolveHomeSpaceFilter`; null means every space. */
    readonly space?: string | null;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<HomeProjectScopes.HomeProjectScope> {
  const space = input.space ?? null;
  return HomeProjectScopes.buildHomeProjectScopes(
    space === null
      ? input
      : { ...input, projects: input.projects.filter((project) => project.space === space) },
    resolve,
  );
}
