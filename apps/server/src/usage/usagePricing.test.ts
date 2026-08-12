import { describe, expect, it } from "vite-plus/test";

import { lookupRate, parseRateTable, priceUsage } from "./usagePricing.ts";

describe("parseRateTable local grok-4.6 fill-in", () => {
  it("prices grok-4.6 at the official $2 / $6 card when LiteLLM omits it", () => {
    const table = parseRateTable({});
    const rate = lookupRate(table, "grok-4.6");

    expect(rate).not.toBeNull();
    expect(rate?.inputCostPerToken).toBeCloseTo(2 / 1_000_000, 12);
    expect(rate?.outputCostPerToken).toBeCloseTo(6 / 1_000_000, 12);
    expect(rate?.cacheReadCostPerToken).toBeCloseTo(0.5 / 1_000_000, 12);
    expect(rate?.cacheCreationCostPerToken).toBeCloseTo(2 / 1_000_000, 12);
  });

  it("prices the grok-4.6 fast variant at 2× the base card", () => {
    const table = parseRateTable({});
    const rate = lookupRate(table, "grok-4.6-fast");

    expect(rate?.inputCostPerToken).toBeCloseTo(4 / 1_000_000, 12);
    expect(rate?.outputCostPerToken).toBeCloseTo(12 / 1_000_000, 12);
    expect(rate?.cacheReadCostPerToken).toBeCloseTo(1 / 1_000_000, 12);
  });

  it("does not overwrite a LiteLLM grok-4.6 entry", () => {
    const table = parseRateTable({
      "xai/grok-4.6": {
        input_cost_per_token: 9e-6,
        output_cost_per_token: 8e-6,
        cache_read_input_token_cost: 1e-6,
      },
    });
    const rate = lookupRate(table, "grok-4.6");

    expect(rate?.inputCostPerToken).toBe(9e-6);
    expect(rate?.outputCostPerToken).toBe(8e-6);
    expect(rate?.cacheReadCostPerToken).toBe(1e-6);
  });

  it("estimates a million-token turn at the published rates", () => {
    const table = parseRateTable({});
    const priced = priceUsage(
      table,
      "grok-4.6",
      {
        uncachedInputTokens: 1_000_000,
        cachedInputTokens: 1_000_000,
        cacheCreationTokens: 0,
        outputTokens: 1_000_000,
        reasoningTokens: 0,
      },
      null,
    );

    expect(priced.costSource).toBe("modelPriced");
    expect(priced.costUsd).toBeCloseTo(2 + 0.5 + 6, 6);
  });
});
