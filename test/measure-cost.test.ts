import { expect, test } from "bun:test";
import { csvRow, estimateImageCost, estimateTextCost, reportedOrEstimated } from "../scripts/measure-cost.ts";

test("estimates text cost from tokens with the configured price", () => {
  const cost = estimateTextCost({ promptTokens: 1_000_000, completionTokens: 1_000_000, cost: 0, calls: 1 }, "anthropic/claude-sonnet-4.5");
  expect(cost).toBeCloseTo(18);
});

test("unknown models use the fallback prices", () => {
  expect(estimateImageCost(10, "unknown/model")).toBeCloseTo(0.4);
  expect(estimateTextCost({ promptTokens: 1_000_000, completionTokens: 0, cost: 0, calls: 1 }, "unknown/model")).toBeCloseTo(3);
});

test("prefers the cost reported by the provider", () => {
  expect(reportedOrEstimated(0.5, 0.1)).toEqual({ value: 0.5, source: "reported" });
  expect(reportedOrEstimated(0, 0.1)).toEqual({ value: 0.1, source: "estimated" });
});

test("csv rows quote strings and escape quotes", () => {
  expect(csvRow([1, 'a "b", c'])).toBe('1,"a ""b"", c"');
});
