/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * How each pass/fail budget reads, keyed by the engine's metric name, which travels verbatim from
 * `POST /runs` through the stored summary to the report. A metric with no row here (a
 * `custom.<name>.<stat>` budget, one a newer sidecar judges) renders under its raw key rather than
 * vanishing from a verdict counting it ({@link budgetName}). `label` heads a budgets-card row;
 * `short` is the one-word form a sentence lists ("2 of 4 budgets missed: p95, throughput").
 */
export interface ThresholdMetricMeta {
	label: string;
	short: string;
	unit: string;
	/** A floor passes *above* its limit; every other budget is a ceiling. */
	floor?: boolean;
}

export const THRESHOLD_METRICS: Record<string, ThresholdMetricMeta> = {
	latencyP50Ms: { label: "p50 latency", short: "p50", unit: "ms" },
	latencyP95Ms: { label: "p95 latency", short: "p95", unit: "ms" },
	latencyP99Ms: { label: "p99 latency", short: "p99", unit: "ms" },
	maxErrorRatePct: { label: "Error rate", short: "error rate", unit: "%" },
	minThroughputRps: { label: "Throughput", short: "throughput", unit: "req/s", floor: true },
	maxAssertionFailureRatePct: {
		label: "Assertion failure rate",
		short: "assertion failures",
		unit: "%",
	},
	streamTimeToFirstEventP95Ms: {
		label: "Time to first event p95",
		short: "time to first event p95",
		unit: "ms",
	},
	streamTimeToFirstMatchP95Ms: {
		label: "Time to first match p95",
		short: "time to first match p95",
		unit: "ms",
	},
	streamEventsPerSecondMin: {
		label: "Events per second",
		short: "event rate",
		unit: "events/s",
		floor: true,
	},
	streamErroredStreamsMax: { label: "Stream errors", short: "stream errors", unit: "" },
	// Counts carry no unit: "≤ 5" is five failed replies, and the check's `actual` is a plain number.
	maxToolErrors: { label: "MCP tool errors", short: "MCP tool errors", unit: "" },
	maxProtocolErrors: {
		label: "MCP protocol errors",
		short: "MCP protocol errors",
		unit: "",
	},
	maxTransportErrors: {
		label: "MCP transport errors",
		short: "MCP transport errors",
		unit: "",
	},
	maxToolErrorRatePct: { label: "MCP tool error rate", short: "MCP tool error rate", unit: "%" },
	maxProtocolErrorRatePct: {
		label: "MCP protocol error rate",
		short: "MCP protocol error rate",
		unit: "%",
	},
	maxTransportErrorRatePct: {
		label: "MCP transport error rate",
		short: "MCP transport error rate",
		unit: "%",
	},
};

/** The short name of a budget in running text; an unknown metric keeps its raw key. */
export function budgetName(metric: string): string {
	return THRESHOLD_METRICS[metric]?.short ?? metric;
}
