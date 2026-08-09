import { useAtomValue } from "@effect/atom-react";
import type { SidebarUsageDisplayMode, UsageProviderKind } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { primaryServerProvidersAtom } from "../../state/server";
import { useUsage } from "../../state/usage";
import {
  displayUsagePercent,
  formatUsageDisplayLabel,
  formatUsagePercent,
  formatUsageReset,
  getProviderUsageSidebarEntries,
  remainingFromUsed,
  type ProviderUsageSidebarEntry,
} from "@t3tools/client-runtime/state/provider-usage";
import { formatTokens, formatUsd, makeWindow } from "@t3tools/shared/usageFormat";
import {
  PROVIDER_COLOR,
  PROVIDER_LABEL,
  PROVIDER_MARK,
  PROVIDER_ORDER,
} from "../usage/usageProviders";
import { usageBarClass, usageToneClass } from "../usageToneClasses";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { cn } from "~/lib/utils";

/** Sidebar always shows a short rolling window; the full page picks 7/30/90. */
const SIDEBAR_USAGE_DAYS = 7;

function UsageWindowRow(props: {
  readonly label: string;
  readonly usedPercent: number;
  readonly displayMode: SidebarUsageDisplayMode;
  readonly resetsAt?: number | null;
}) {
  const remaining = remainingFromUsed(props.usedPercent);
  const displayPercent = displayUsagePercent(props.usedPercent, props.displayMode);
  const resetLabel = formatUsageReset(props.resetsAt, Date.now());
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 text-[11px] leading-none">
        <span className="truncate text-muted-foreground">{props.label}</span>
        <span className={cn("shrink-0 tabular-nums", usageToneClass(remaining))}>
          {formatUsageDisplayLabel(props.usedPercent, props.displayMode)}
          {resetLabel ? ` · ${resetLabel}` : ""}
        </span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-muted/60">
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-200",
            usageBarClass(remaining),
          )}
          style={{ width: `${displayPercent}%` }}
        />
      </div>
    </div>
  );
}

function CompactCostSummary(props: {
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly providers: ReadonlyArray<{
    readonly provider: UsageProviderKind;
    readonly costUsd: number;
    readonly totalTokens: number;
  }>;
  readonly isLoading: boolean;
}) {
  if (props.isLoading) {
    return (
      <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground/70">
        Loading usage…
      </span>
    );
  }

  if (props.totalTokens <= 0 && props.costUsd <= 0) {
    return (
      <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground/70">
        No usage · {SIDEBAR_USAGE_DAYS}d
      </span>
    );
  }

  const ordered = PROVIDER_ORDER.filter((provider) =>
    props.providers.some((row) => row.provider === provider && row.totalTokens > 0),
  );

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <span className="shrink-0 text-[11px] tabular-nums text-sidebar-foreground/90">
        {formatUsd(props.costUsd)}
        <span className="text-muted-foreground/70"> · {formatTokens(props.totalTokens)}</span>
        <span className="text-muted-foreground/50"> · {SIDEBAR_USAGE_DAYS}d</span>
      </span>
      {ordered.length > 0 ? (
        <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          {ordered.map((provider) => {
            const Mark = PROVIDER_MARK[provider];
            return (
              <span
                key={provider}
                className="inline-flex shrink-0 items-center gap-0.5"
                title={PROVIDER_LABEL[provider]}
              >
                <Mark className="size-3 opacity-80" aria-hidden="true" />
              </span>
            );
          })}
        </span>
      ) : null}
    </div>
  );
}

function CompactRateLimitSummary(props: {
  readonly entries: ReadonlyArray<ProviderUsageSidebarEntry>;
  readonly displayMode: SidebarUsageDisplayMode;
}) {
  return (
    <div className="grid min-w-0 flex-1 grid-cols-4 gap-x-2 gap-y-1">
      {props.entries.map((entry) => {
        const displayPercent = displayUsagePercent(entry.usedPercent, props.displayMode);
        const label = formatUsageDisplayLabel(entry.usedPercent, props.displayMode);
        return (
          <span
            key={entry.instanceId}
            className={cn(
              "inline-flex min-w-0 items-center gap-1 text-[11px] tabular-nums",
              usageToneClass(entry.remainingPercent),
            )}
            title={`${entry.displayName}${entry.planLabel ? ` · ${entry.planLabel}` : ""}: ${label}`}
          >
            <span className="whitespace-nowrap">{formatUsagePercent(displayPercent)}</span>
          </span>
        );
      })}
    </div>
  );
}

function TranscriptProviderRow(props: {
  readonly provider: UsageProviderKind;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly costShare: number;
}) {
  const Mark = PROVIDER_MARK[props.provider];
  return (
    <div className="flex flex-col gap-1.5 rounded-md bg-sidebar-accent/40 px-2 py-2">
      <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-sidebar-foreground">
        <Mark className="size-3 shrink-0" aria-hidden="true" />
        <span className="truncate">{PROVIDER_LABEL[props.provider]}</span>
      </div>
      <div className="flex items-baseline justify-between gap-2 text-[11px] tabular-nums">
        <span className="text-sidebar-foreground/90">{formatUsd(props.costUsd)}</span>
        <span className="text-muted-foreground">
          {formatTokens(props.totalTokens)}
          {props.costShare > 0 ? ` · ${Math.round(props.costShare * 100)}%` : ""}
        </span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-muted/60">
        <div
          className="h-full rounded-full"
          style={{
            width: `${Math.max(2, Math.min(100, props.costShare * 100))}%`,
            backgroundColor: PROVIDER_COLOR[props.provider],
          }}
        />
      </div>
    </div>
  );
}

/**
 * Sidebar footer usage strip.
 *
 * Primary numbers come from the same transcript scan as `/usage` (7-day window).
 * Rate-limit windows from live provider snapshots remain as an expanded detail
 * when the environment reports them.
 */
export function SidebarUsageStatus() {
  const navigate = useNavigate();
  const providers = useAtomValue(primaryServerProvidersAtom);
  const sidebarUsageDrivers = usePrimarySettings((settings) => settings.sidebarUsageDrivers);
  const displayMode = usePrimarySettings((settings) => settings.sidebarUsageDisplayMode);

  const window = useMemo(() => makeWindow(SIDEBAR_USAGE_DAYS), []);
  const { merged, isPending, isPartial, refresh } = useUsage(window);

  const rateLimitEntries = useMemo(
    () => getProviderUsageSidebarEntries(providers, sidebarUsageDrivers),
    [providers, sidebarUsageDrivers],
  );

  const transcriptProviders = useMemo(
    () =>
      merged.providers
        .filter((row) => row.totalTokens > 0 || row.costUsd > 0)
        .toSorted((a, b) => b.costUsd - a.costUsd),
    [merged.providers],
  );

  const hasNumbers = merged.totalTokens > 0 || merged.costUsd > 0;
  const settling = isPending || isPartial;
  const hasRateLimits = rateLimitEntries.length > 0;
  const [open, setOpen] = useState(false);

  // Keep expanded "partial" labels honest without thrashing while collapsed.
  const [, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!open) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [open]);

  // Always reserve the strip once environments exist so the footer does not
  // pop in after the first scan. Rate-limit-only still shows when no scan yet.
  if (!hasNumbers && !settling && !hasRateLimits) {
    return null;
  }

  // Prefer transcript cost when we have numbers or a scan in flight.
  const showCostCompact = hasNumbers || settling || !hasRateLimits;

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="w-full">
      <CollapsibleTrigger
        className={cn(
          "group flex w-full items-center gap-1 rounded-lg px-2 py-1.5 text-left",
          "text-muted-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
          "outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
        )}
        aria-label={open ? "Collapse usage" : "Expand usage"}
      >
        {showCostCompact ? (
          <CompactCostSummary
            costUsd={merged.costUsd}
            totalTokens={merged.totalTokens}
            providers={transcriptProviders}
            isLoading={settling && !hasNumbers}
          />
        ) : (
          <CompactRateLimitSummary entries={rateLimitEntries} displayMode={displayMode} />
        )}
        <ChevronRightIcon
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground/60 transition-transform duration-150",
            open && "rotate-90",
          )}
        />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="flex flex-col gap-1.5 px-1 pb-1 pt-0.5">
          {transcriptProviders.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <div className="px-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground/60">
                Last {SIDEBAR_USAGE_DAYS} days
              </div>
              {transcriptProviders.map((row) => (
                <TranscriptProviderRow
                  key={row.provider}
                  provider={row.provider}
                  costUsd={row.costUsd}
                  totalTokens={row.totalTokens}
                  costShare={row.costShare}
                />
              ))}
            </div>
          ) : null}

          {hasRateLimits ? (
            <div className="flex flex-col gap-1.5">
              <div className="px-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground/60">
                Plan windows
              </div>
              {rateLimitEntries.map((entry) => (
                <div
                  key={entry.instanceId}
                  className="flex flex-col gap-2 rounded-md bg-sidebar-accent/40 px-2 py-2"
                >
                  <div className="truncate text-[11px] font-medium text-sidebar-foreground">
                    {entry.displayName}
                    {entry.planLabel ? (
                      <span className="font-normal text-muted-foreground/80">
                        {" "}
                        · {entry.planLabel}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex flex-col gap-2">
                    {entry.usage.windows.map((windowRow) => (
                      <UsageWindowRow
                        key={windowRow.id}
                        label={windowRow.label}
                        usedPercent={windowRow.usedPercent}
                        displayMode={displayMode}
                        {...(windowRow.resetsAt !== undefined
                          ? { resetsAt: windowRow.resetsAt }
                          : {})}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          <div className="flex items-center gap-1">
            <button
              type="button"
              className={cn(
                "flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md px-2 py-1.5 text-[11px]",
                "text-muted-foreground/80",
                "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                "outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
              )}
              onClick={() => void navigate({ to: "/usage" })}
            >
              <span className="min-w-0 truncate text-left">View usage details</span>
              {settling ? (
                <span className="shrink-0 text-muted-foreground/60">Updating…</span>
              ) : null}
            </button>
            <button
              type="button"
              aria-label="Refresh usage"
              className={cn(
                "shrink-0 rounded-md p-1.5 text-muted-foreground/70",
                "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                "outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
              )}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                refresh();
              }}
            >
              <RefreshCwIcon className="size-3" />
            </button>
          </div>
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
