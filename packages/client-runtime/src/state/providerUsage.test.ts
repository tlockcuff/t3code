import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  formatUsageDisplayLabel,
  formatUsagePercent,
  formatUsageReset,
  displayUsagePercent,
  getProviderUsageSidebarEntries,
  projectedUsedPercentAtReset,
  remainingFromUsed,
  resolveUsagePlanLabel,
  usageElapsedShare,
  usagePaceAtReset,
} from "./providerUsage.ts";

function makeProvider(
  overrides: Partial<ServerProvider> & Pick<ServerProvider, "instanceId" | "driver">,
): ServerProvider {
  return {
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-07-10T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("SidebarUsageStatus.logic", () => {
  it("computes remaining percent from used", () => {
    expect(remainingFromUsed(23)).toBe(77);
    expect(remainingFromUsed(100)).toBe(0);
    expect(remainingFromUsed(-5)).toBe(100);
  });

  it("formats percent and reset labels", () => {
    expect(formatUsagePercent(77.2)).toBe("77%");
    const now = 1_700_000_000_000;
    expect(formatUsageReset(now + 90 * 60_000, now)).toBe("1h 30m");
    expect(formatUsageReset(now + 45 * 60_000, now)).toBe("45m");
    // Truncates, so the label only counts down between refreshes.
    expect(formatUsageReset(now + (19 * 60 + 13) * 60_000 + 59_000, now)).toBe("19h 13m");
    expect(formatUsageReset(now + 50 * 60 * 60_000, now)).toBe("2d 2h");
  });

  it("switches display percent between used and remaining", () => {
    expect(displayUsagePercent(23, "used")).toBe(23);
    expect(displayUsagePercent(23, "remaining")).toBe(77);
    expect(formatUsageDisplayLabel(23, "used")).toBe("23% used");
    expect(formatUsageDisplayLabel(23, "remaining")).toBe("77% left");
  });

  it("projects usage at reset from the elapsed share of the window", () => {
    const now = 1_700_000_000_000;
    // A 300m window with 200m left is 1/3 elapsed, so 20% spent paces to 60%.
    const third = { usedPercent: 20, windowMinutes: 300, resetsAt: now + 200 * 60_000 };
    expect(usageElapsedShare(third, now)).toBeCloseTo(1 / 3);
    expect(projectedUsedPercentAtReset(third, now)).toBeCloseTo(60);

    // Spending faster than the clock still cannot project past the quota.
    const blown = { usedPercent: 90, windowMinutes: 300, resetsAt: now + 200 * 60_000 };
    expect(projectedUsedPercentAtReset(blown, now)).toBe(100);
  });

  it("withholds a projection until the window has history to extrapolate from", () => {
    const now = 1_700_000_000_000;
    // 2% into the window: a single percent used would extrapolate to half the quota.
    expect(
      projectedUsedPercentAtReset(
        { usedPercent: 1, windowMinutes: 300, resetsAt: now + 294 * 60_000 },
        now,
      ),
    ).toBeNull();
    // No clock at all, so there is nothing to pace against.
    expect(
      projectedUsedPercentAtReset({ usedPercent: 40, resetsAt: now + 60_000 }, now),
    ).toBeNull();
    expect(projectedUsedPercentAtReset({ usedPercent: 40, windowMinutes: 300 }, now)).toBeNull();
  });

  it("phrases the pace marker in the active display mode", () => {
    const now = 1_700_000_000_000;
    const window = { usedPercent: 20, windowMinutes: 300, resetsAt: now + 200 * 60_000 };
    expect(usagePaceAtReset(window, "used", now)).toEqual({
      markerPercent: 60,
      projectedRemainingPercent: 40,
      label: "~60% used at reset",
    });
    // The remaining-mode bar fills with what is left, so its marker mirrors.
    expect(usagePaceAtReset(window, "remaining", now)).toEqual({
      markerPercent: 40,
      // Urgency follows quota, not the marker, so both modes agree here.
      projectedRemainingPercent: 40,
      label: "~40% left at reset",
    });
    expect(usagePaceAtReset({ usedPercent: 20 }, "used", now)).toBeNull();
  });

  it("collects only enabled providers with ok usage windows", () => {
    const entries = getProviderUsageSidebarEntries([
      makeProvider({
        instanceId: ProviderInstanceId.make("claude"),
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Claude",
        auth: {
          status: "authenticated",
          label: "Claude Max Subscription",
          email: "user@example.com",
        },
        usage: {
          status: "ok",
          planLabel: "user@example.com (max)",
          windows: [{ id: "five_hour", label: "5-hour", usedPercent: 23 }],
          updatedAt: "2026-07-10T00:00:00.000Z",
        },
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        usage: {
          status: "unavailable",
          windows: [],
          updatedAt: "2026-07-10T00:00:00.000Z",
        },
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("opencode"),
        driver: ProviderDriverKind.make("opencode"),
        usage: {
          status: "ok",
          windows: [{ id: "primary", label: "Primary", usedPercent: 10 }],
          updatedAt: "2026-07-10T00:00:00.000Z",
        },
      }),
    ]);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.driver).toBe(ProviderDriverKind.make("claudeAgent"));
    expect(entries[0]?.remainingPercent).toBe(77);
    expect(entries[0]?.planLabel).toBe("Claude Max Subscription");
  });

  it("filters entries by the sidebar usage allowlist", () => {
    const providers = [
      makeProvider({
        instanceId: ProviderInstanceId.make("claude"),
        driver: ProviderDriverKind.make("claudeAgent"),
        usage: {
          status: "ok",
          windows: [{ id: "five_hour", label: "5-hour", usedPercent: 10 }],
          updatedAt: "2026-07-10T00:00:00.000Z",
        },
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        usage: {
          status: "ok",
          windows: [{ id: "primary", label: "Primary", usedPercent: 20 }],
          updatedAt: "2026-07-10T00:00:00.000Z",
        },
      }),
    ];

    expect(getProviderUsageSidebarEntries(providers, [ProviderDriverKind.make("codex")])).toEqual([
      expect.objectContaining({ driver: ProviderDriverKind.make("codex") }),
    ]);
    expect(getProviderUsageSidebarEntries(providers, [])).toEqual([]);
  });

  it("prefers auth plan labels and strips emails from usage plan labels", () => {
    expect(
      resolveUsagePlanLabel(
        makeProvider({
          instanceId: ProviderInstanceId.make("cursor"),
          driver: ProviderDriverKind.make("cursor"),
          auth: { status: "authenticated", label: "Cursor Pro Subscription" },
          usage: {
            status: "ok",
            planLabel: "tlockcuff@gmail.com (pro)",
            windows: [{ id: "total", label: "Included total", usedPercent: 30 }],
            updatedAt: "2026-07-10T00:00:00.000Z",
          },
        }),
      ),
    ).toBe("Cursor Pro Subscription");

    expect(
      resolveUsagePlanLabel(
        makeProvider({
          instanceId: ProviderInstanceId.make("grok"),
          driver: ProviderDriverKind.make("grok"),
          auth: { status: "unknown" },
          usage: {
            status: "ok",
            planLabel: "tlockcuff@gmail.com",
            windows: [{ id: "weekly", label: "Weekly credits", usedPercent: 40 }],
            updatedAt: "2026-07-10T00:00:00.000Z",
          },
        }),
      ),
    ).toBeUndefined();
  });
});
