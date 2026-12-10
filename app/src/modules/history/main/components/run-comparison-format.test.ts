/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { describe, expect, it } from "vitest";
import { formatPercent, formatWholeOrTwoDecimals } from "@/lib/format-number";
import { formatPctChange, formatValue, metricLabel } from "./run-comparison-format";

describe("formatValue", () => {
	it("draws a latency through formatLatency, unit unspaced", () => {
		expect(formatValue({ metric: "latency.p95" }, 42)).toBe("42ms");
		expect(formatValue({ metric: "latency.p99" }, 1234)).toBe("1.23s");
	});

	it("switches a negative latency delta to seconds where a positive one does", () => {
		expect(formatValue({ metric: "latency.p95" }, -1500)).toBe("-1.50s");
		expect(formatValue({ metric: "latency.p95" }, -300)).toBe("-300ms");
	});

	it("draws the error rate through formatErrorRate, one decimal", () => {
		expect(formatValue({ metric: "summary.errorRate" }, 1)).toMatch(/^1[.,]0%$/);
	});

	it("floors a rate that rounds to nothing at <0.1%, and leaves zero as 0.0%", () => {
		expect(formatValue({ metric: "summary.errorRate" }, 0.03)).toBe("<0.1%");
		expect(formatValue({ metric: "summary.errorRate" }, 0)).toMatch(/^0[.,]0%$/);
	});

	it("signs a negative error-rate delta by its magnitude, never -0.0%", () => {
		expect(formatValue({ metric: "summary.errorRate" }, -0.03)).toBe("-<0.1%");
		expect(formatValue({ metric: "summary.errorRate" }, -1)).toMatch(/^-1[.,]0%$/);
		expect(formatValue({ metric: "summary.errorRate" }, -0)).not.toMatch(/^-/);
	});
});

describe("formatPctChange", () => {
	it("signs a change and floors one that rounds to nothing at <0.1%", () => {
		expect(formatPctChange(10)).toBe("+10.0%");
		expect(formatPctChange(-10)).toBe("-10.0%");
		expect(formatPctChange(0.04)).toBe("+<0.1%");
		expect(formatPctChange(-0.04)).toBe("-<0.1%");
	});

	// Mutation check: route the magnitude through `formatErrorRate` and this fails, printing +1900.0%.
	it("keeps the thousands separator on a change of 1,000% or more (#4262)", () => {
		expect(formatPctChange(1900)).toBe(`+${formatPercent(1900)}%`);
		expect(formatPctChange(-1900)).toBe(`-${formatPercent(1900)}%`);
	});

	it("reads an exact zero as 0.0% with no sign", () => {
		expect(formatPctChange(0)).toMatch(/^0[.,]0%$/);
		expect(formatPctChange(-0)).toMatch(/^0[.,]0%$/);
	});
});

describe("stream figures", () => {
	it("draws the waits and the longest gap as latencies", () => {
		expect(formatValue({ metric: "stream.timeToFirstEvent.p50" }, 120)).toBe("120ms");
		expect(formatValue({ metric: "stream.timeToFirstMatch.p95" }, 1500)).toBe("1.50s");
		expect(formatValue({ metric: "stream.maxEventGap.p95" }, -300)).toBe("-300ms");
	});

	it("draws both rates per second and the event count bare", () => {
		expect(formatValue({ metric: "stream.eventRate.p50" }, 36)).toBe("36 events/s");
		expect(formatValue({ metric: "stream.eventsPerSecond" }, 7.5)).toBe("7.5 events/s");
		expect(formatValue({ metric: "stream.events.p50" }, 20)).toBe("20");
	});

	it("draws a measured rate under 0.01 as <0.01, never 0 (#4188)", () => {
		expect(formatValue({ metric: "stream.eventRate.p50" }, 0.004)).toBe("<0.01 events/s");
		expect(formatValue({ metric: "summary.avgRps" }, 0.004)).toBe("<0.01 rps");
	});

	it("draws the error counts as bare counts, a delta signed (#4077)", () => {
		expect(formatValue({ metric: "stream.erroredStreams" }, 3)).toBe("3");
		expect(formatValue({ metric: "stream.errorEvents" }, 0)).toBe("0");
		expect(formatValue({ metric: "stream.errorEvents" }, -5)).toBe("-5");
	});
});

// Overview's rule (`CustomMetricsSummary`) for every type, and a rate with its "%" (#4088). Mutation
// check: drop the rate branch of `formatCustomValue` and the rate cases fail.
describe("custom metrics", () => {
	const counter = { metric: "customMetrics.hits.value", type: "counter" } as const;
	const rate = { metric: "customMetrics.ok.value", type: "rate" } as const;
	const trend = { metric: "customMetrics.ttfb.p95", type: "trend" } as const;

	it("draws a counter as Overview does: a whole number bare", () => {
		expect(formatValue(counter, 12)).toBe("12");
		expect(formatValue(counter, 2.5)).toBe(formatWholeOrTwoDecimals(2.5));
	});

	it("draws a trend to two decimals, where formatNumber would give three", () => {
		expect(formatValue(trend, 1234.567)).toBe(formatWholeOrTwoDecimals(1234.567));
		expect(formatValue(trend, 1234.567)).toMatch(/^1234[.,]57$/);
	});

	it("draws a rate, and its delta in points, with a percent sign", () => {
		expect(formatValue(rate, 85.5)).toBe(`${formatWholeOrTwoDecimals(85.5)}%`);
		expect(formatValue(rate, 85.5)).toMatch(/^85[.,]50%$/);
		expect(formatValue(rate, 90)).toBe("90%");
		expect(formatValue(rate, -5)).toBe("-5%");
	});

	it("reads the unit off the row's type, not its name", () => {
		expect(formatValue({ metric: "customMetrics.ok.value" }, 90)).toBe("90");
	});
});

describe("metricLabel", () => {
	it("names a fixed metric by its label", () => {
		expect(metricLabel("latency.p95")).toBe("P95 latency");
		expect(metricLabel("stream.timeToFirstEvent.p50")).toBe("Time to first event (P50)");
	});

	// Mutation check: delete the two entries and the rows read their raw paths. The wording is the
	// engine's own stream table rows (`stream_totals_table` in `run_export_view.cpp`).
	it("names the two stream error counts as the export does (#4077)", () => {
		expect(metricLabel("stream.erroredStreams")).toBe("Streams with an error event");
		expect(metricLabel("stream.errorEvents")).toBe("Error events");
	});

	it("names a custom metric by the script's name, with the percentile for a trend", () => {
		expect(metricLabel("customMetrics.hits.value")).toBe("hits");
		expect(metricLabel("customMetrics.ttfb.p95")).toBe("ttfb (P95)");
	});

	it("keeps a dotted custom name whole", () => {
		expect(metricLabel("customMetrics.http.reqs.value")).toBe("http.reqs");
	});

	it("returns a metric it has no label for as it came", () => {
		expect(metricLabel("summary.other")).toBe("summary.other");
		expect(metricLabel("customMetrics.broken")).toBe("customMetrics.broken");
	});
});
