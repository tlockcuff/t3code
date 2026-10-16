import type { ServerProvider, SidebarUsageDisplayMode } from "@t3tools/contracts";
import {
  displayUsagePercent,
  formatUsageDisplayLabel,
  formatUsageReset,
  getProviderUsageSidebarEntries,
  remainingFromUsed,
  usagePaceAtReset,
  type ProviderUsageSidebarEntry,
} from "@t3tools/client-runtime/state/provider-usage";
import { useMemo } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useServerConfigs } from "../../state/entities";

// Urgency always keys off remaining capacity, matching web. Mobile has no
// `warning` theme token, so the middle tier uses a literal amber.
const WARNING_COLOR = "#d97706";

export function useUsageColors() {
  const theme = useUniwindTheme();
  return {
    muted: String(theme["--color-foreground-muted"]),
    danger: String(theme["--color-danger"]),
    primary: String(theme["--color-primary"]),
    track: String(theme["--color-border"]),
  };
}

export function usageToneColor(
  remainingPercent: number,
  colors: { readonly muted: string; readonly danger: string },
): string {
  if (remainingPercent <= 10) return colors.danger;
  if (remainingPercent <= 25) return WARNING_COLOR;
  return colors.muted;
}

export function usageBarColor(
  remainingPercent: number,
  colors: { readonly primary: string; readonly danger: string },
): string {
  if (remainingPercent <= 10) return colors.danger;
  if (remainingPercent <= 25) return WARNING_COLOR;
  return colors.primary;
}

/**
 * Provider usage across every connected environment, deduped by instance id.
 * Uses the same allowlist + ok-status filtering the web sidebar applies.
 */
export function useProviderUsageEntries(): ReadonlyArray<ProviderUsageSidebarEntry> {
  const serverConfigs = useServerConfigs();
  return useMemo(() => {
    const seen = new Set<string>();
    const providers: Array<ServerProvider> = [];
    for (const config of serverConfigs.values()) {
      for (const provider of config.providers) {
        if (seen.has(provider.instanceId)) continue;
        seen.add(provider.instanceId);
        providers.push(provider);
      }
    }
    return getProviderUsageSidebarEntries(providers);
  }, [serverConfigs]);
}

/**
 * A single usage window: label and pace projection above the bar, spend and
 * countdown below it. The bar's fill is the current figure and the hairline
 * marks where the current pace lands at reset.
 */
export function UsageWindowRow(props: {
  readonly label: string;
  readonly usedPercent: number;
  readonly windowMinutes?: number | null;
  readonly displayMode: SidebarUsageDisplayMode;
  readonly resetsAt?: number | null;
  readonly nowMs?: number;
  readonly size?: "compact" | "regular";
}) {
  const colors = useUsageColors();
  const regular = props.size === "regular";
  const nowMs = props.nowMs ?? Date.now();
  const remaining = remainingFromUsed(props.usedPercent);
  const displayPercent = displayUsagePercent(props.usedPercent, props.displayMode);
  const resetLabel = formatUsageReset(props.resetsAt, nowMs);
  const pace = usagePaceAtReset(
    {
      usedPercent: props.usedPercent,
      ...(props.windowMinutes !== undefined ? { windowMinutes: props.windowMinutes } : {}),
      ...(props.resetsAt !== undefined ? { resetsAt: props.resetsAt } : {}),
    },
    props.displayMode,
    nowMs,
  );
  const labelClass = regular ? "text-base" : "text-[11px]";
  return (
    <View className={regular ? "gap-1.5" : "gap-1"}>
      <View className="flex-row items-center justify-between gap-2">
        <Text className={`flex-1 ${labelClass} text-foreground`} numberOfLines={1}>
          {props.label}
        </Text>
        {pace ? (
          <Text
            className={`shrink-0 ${labelClass}`}
            style={{ color: usageToneColor(pace.projectedRemainingPercent, colors) }}
            numberOfLines={1}
          >
            {pace.label}
          </Text>
        ) : null}
      </View>
      <View className={regular ? "h-1.5 justify-center" : "h-1 justify-center"}>
        <View
          className="absolute inset-x-0 h-full overflow-hidden rounded-full"
          style={{ backgroundColor: colors.track }}
        >
          <View
            className="h-full rounded-full"
            style={{
              width: `${displayPercent}%`,
              backgroundColor: usageBarColor(remaining, colors),
            }}
          />
        </View>
        {pace ? (
          <View
            className="absolute w-px rounded-full"
            style={{
              left: `${pace.markerPercent}%`,
              top: -1,
              bottom: -1,
              backgroundColor: colors.muted,
            }}
          />
        ) : null}
      </View>
      <View className="flex-row items-center justify-between gap-2">
        <Text
          className={`shrink-0 ${labelClass}`}
          style={{ color: usageToneColor(remaining, colors) }}
        >
          {formatUsageDisplayLabel(props.usedPercent, props.displayMode)}
        </Text>
        {resetLabel ? (
          <Text className={`shrink-0 ${labelClass} text-foreground-muted`} numberOfLines={1}>
            {resetLabel === "resetting" ? "Resetting" : `Resets in ${resetLabel}`}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
