import {
  ProviderDriverKind,
  type ServerProvider,
  type ServerProviderUsage,
  type ServerProviderUsageWindowLegacy,
  type SidebarUsageDisplayMode,
} from "@t3tools/contracts";

export const USAGE_SIDEBAR_DRIVERS = [
  ProviderDriverKind.make("claudeAgent"),
  ProviderDriverKind.make("codex"),
  ProviderDriverKind.make("cursor"),
  ProviderDriverKind.make("grok"),
] as const;

export type UsageSidebarDriver = (typeof USAGE_SIDEBAR_DRIVERS)[number];

export type ProviderUsageSidebarEntry = {
  readonly instanceId: string;
  readonly driver: UsageSidebarDriver;
  readonly displayName: string;
  readonly planLabel: string | undefined;
  readonly usage: ServerProviderUsage;
  readonly primaryWindow: ServerProviderUsage["windows"][number];
  readonly usedPercent: number;
  readonly remainingPercent: number;
};

function isUsageSidebarDriver(driver: ProviderDriverKind): driver is UsageSidebarDriver {
  return (USAGE_SIDEBAR_DRIVERS as ReadonlyArray<ProviderDriverKind>).includes(driver);
}

function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

/**
 * Prefer the settings-style auth label (plan type). Never surface emails.
 */
export function resolveUsagePlanLabel(provider: ServerProvider): string | undefined {
  const authLabel = provider.auth.label?.trim();
  if (authLabel && !looksLikeEmail(authLabel)) {
    return authLabel;
  }

  const usageLabel = provider.usage?.planLabel?.trim();
  if (!usageLabel) return undefined;
  if (looksLikeEmail(usageLabel)) return undefined;

  // "email@x.com (pro)" → "Pro"
  const parenMatch = usageLabel.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (parenMatch) {
    const before = parenMatch[1]?.trim() ?? "";
    const inside = parenMatch[2]?.trim() ?? "";
    if (looksLikeEmail(before) && inside) {
      return inside.charAt(0).toUpperCase() + inside.slice(1);
    }
  }

  return usageLabel;
}

export function clampUsagePercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

export function remainingFromUsed(usedPercent: number): number {
  return clampUsagePercent(100 - clampUsagePercent(usedPercent));
}

export function displayUsagePercent(usedPercent: number, mode: SidebarUsageDisplayMode): number {
  const used = clampUsagePercent(usedPercent);
  return mode === "remaining" ? remainingFromUsed(used) : used;
}

export function formatUsageReset(
  resetsAt: number | null | undefined,
  nowMs: number,
): string | null {
  if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt)) return null;
  const deltaMs = resetsAt - nowMs;
  if (deltaMs <= 0) return "resetting";
  // Truncate rather than round so the label only ever counts down: rounding
  // would let "19h 13m" tick up to "19h 14m" between refreshes.
  const minutes = Math.floor(deltaMs / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

export function formatUsagePercent(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (value >= 99.5) return "100%";
  if (value <= 0.5) return "0%";
  if (value < 10) return `${value.toFixed(0)}%`;
  return `${Math.round(value)}%`;
}

export function formatUsageDisplayLabel(
  usedPercent: number,
  mode: SidebarUsageDisplayMode,
): string {
  const percent = formatUsagePercent(displayUsagePercent(usedPercent, mode));
  return mode === "remaining" ? `${percent} left` : `${percent} used`;
}

/**
 * Keep allowlist order stable and limited to drivers that can show usage.
 */
export function normalizeSidebarUsageDrivers(
  drivers: ReadonlyArray<ProviderDriverKind>,
): Array<UsageSidebarDriver> {
  const enabled = new Set(drivers);
  return USAGE_SIDEBAR_DRIVERS.filter((driver) => enabled.has(driver));
}

export function getProviderUsageSidebarEntries(
  providers: ReadonlyArray<ServerProvider>,
  allowedDrivers: ReadonlyArray<ProviderDriverKind> = USAGE_SIDEBAR_DRIVERS,
): ReadonlyArray<ProviderUsageSidebarEntry> {
  const allowed = new Set(allowedDrivers);
  const entries: Array<ProviderUsageSidebarEntry> = [];
  for (const provider of providers) {
    if (!provider.enabled || !provider.installed) continue;
    if (!isUsageSidebarDriver(provider.driver)) continue;
    if (!allowed.has(provider.driver)) continue;
    const usage = provider.usage;
    if (!usage || usage.status !== "ok" || usage.windows.length === 0) continue;
    const primaryWindow = usage.windows[0];
    if (!primaryWindow) continue;
    const usedPercent = clampUsagePercent(primaryWindow.usedPercent);
    entries.push({
      instanceId: provider.instanceId,
      driver: provider.driver,
      displayName: provider.displayName?.trim() || provider.driver,
      planLabel: resolveUsagePlanLabel(provider),
      usage,
      primaryWindow,
      usedPercent,
      remainingPercent: remainingFromUsed(usedPercent),
    });
  }
  return entries;
}

export type UsageTone = "critical" | "warning" | "normal";

/**
 * Urgency always keys off remaining capacity, regardless of display mode.
 *
 * This returns a semantic tone rather than a class name: this package is shared with the React
 * Native app, and Tailwind only scans the web app's sources — so class names authored here would
 * never be compiled into the stylesheet. Each platform maps the tone to its own styling.
 */
export function usageTone(remainingPercent: number): UsageTone {
  if (remainingPercent <= 10) return "critical";
  if (remainingPercent <= 25) return "warning";
  return "normal";
}

/**
 * How far into a window the clock is, 0..1, or null when the window never
 * reports its length or reset. Both are optional on the legacy wire shape,
 * so every pacing caller has to handle their absence.
 */
export function usageElapsedShare(
  window: Pick<ServerProviderUsageWindowLegacy, "windowMinutes" | "resetsAt">,
  nowMs: number,
): number | null {
  const { windowMinutes, resetsAt } = window;
  if (typeof windowMinutes !== "number" || !Number.isFinite(windowMinutes) || windowMinutes <= 0) {
    return null;
  }
  if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt)) return null;
  const lengthMs = windowMinutes * 60_000;
  return Math.min(1, Math.max(0, (lengthMs - (resetsAt - nowMs)) / lengthMs));
}

/**
 * Below this share of the window, a projection says more about rounding than
 * about spending: at 2% elapsed a single percent used already extrapolates to
 * half the quota. Pacing stays hidden until the window has enough history.
 */
const PACE_MIN_ELAPSED = 0.05;

/**
 * Where the current pace lands by reset: usage extrapolated over the whole
 * window, as a percent of quota, clamped to 0..100. Null when the window has
 * no clock or is too young to extrapolate from.
 *
 * A window already spent past 100% is reported as 100 rather than dropped, so
 * a blown budget still draws its marker at the end of the bar.
 */
export function projectedUsedPercentAtReset(
  window: Pick<ServerProviderUsageWindowLegacy, "usedPercent" | "windowMinutes" | "resetsAt">,
  nowMs: number,
): number | null {
  const elapsed = usageElapsedShare(window, nowMs);
  if (elapsed === null || elapsed < PACE_MIN_ELAPSED) return null;
  return clampUsagePercent(clampUsagePercent(window.usedPercent) / elapsed);
}

/**
 * The pacing readout for one window: where the bar's marker goes, and the
 * projection phrased in the user's chosen display mode.
 *
 * `markerPercent` is in the bar's own coordinates, so it follows the display
 * mode the fill uses: "used" bars fill left-to-right with spend and mark the
 * projected spend, while "remaining" bars fill with what is left and mark what
 * would be left at reset.
 */
export function usagePaceAtReset(
  window: Pick<ServerProviderUsageWindowLegacy, "usedPercent" | "windowMinutes" | "resetsAt">,
  mode: SidebarUsageDisplayMode,
  nowMs: number,
): {
  readonly markerPercent: number;
  readonly projectedRemainingPercent: number;
  readonly label: string;
} | null {
  const projectedUsed = projectedUsedPercentAtReset(window, nowMs);
  if (projectedUsed === null) return null;
  const markerPercent = displayUsagePercent(projectedUsed, mode);
  // The projection is an estimate, so it is hedged with "~" and never shown to
  // a precision the underlying pace cannot support.
  const percent = formatUsagePercent(markerPercent);
  return {
    markerPercent,
    // Urgency keys off quota, so callers colour the projection by what it
    // leaves at reset rather than by the marker's position in the bar.
    projectedRemainingPercent: remainingFromUsed(projectedUsed),
    label: mode === "remaining" ? `~${percent} left at reset` : `~${percent} used at reset`,
  };
}
