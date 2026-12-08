/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The budget draft's two rules: what it refuses, and what it sends.
 *
 * Both exist to keep one thing from happening - a budget the user typed that
 * the run is never judged against. A dropped field would be silent, and an
 * empty `thresholds` object is a 400 the user would meet as "failed to start"
 * rather than as the field they left half-filled.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { budgetUnitSuffix } from "@/components/shared/threshold-metrics";
import { formatNumber } from "@/lib/format-number";
import {
	BUDGETS_EXPLAINER,
	BUDGET_FIELDS,
	CUSTOM_BUDGET_STATS,
	MAX_CUSTOM_METRIC_NAME_LENGTH,
	budgetError,
	budgetFieldsFor,
	buildThresholds,
	customBudgetRowError,
	customBudgetsError,
	describeFixedBudget,
	emptyBudgetDraft,
	emptyCustomBudgetRow,
	summariseBudgets,
	type BudgetDraft,
	type BudgetScope,
	type CustomBudgetDraft,
} from "./budgets";

const STREAMING: BudgetScope = { streaming: true, mcp: false };
const MCP: BudgetScope = { streaming: false, mcp: true };
const STREAMING_MCP: BudgetScope = { streaming: true, mcp: true };
const PLAIN: BudgetScope = { streaming: false, mcp: false };

const draft = (values: Partial<BudgetDraft> = {}): BudgetDraft => ({
	...emptyBudgetDraft(),
	...values,
});

const customRow = (values: Partial<CustomBudgetDraft> = {}): CustomBudgetDraft => ({
	...emptyCustomBudgetRow(),
	...values,
});

describe("budget validation", () => {
	it("accepts a draft with nothing declared - budgets are opt-in", () => {
		expect(budgetError(emptyBudgetDraft())).toBeNull();
		expect(buildThresholds(emptyBudgetDraft())).toBeUndefined();
	});

	it("accepts blank fields beside declared ones", () => {
		const d = draft({ latencyP99Ms: "50" });
		expect(budgetError(d)).toBeNull();
		expect(buildThresholds(d)).toEqual({ latencyP99Ms: 50 });
	});

	it("rejects a latency budget of zero, which nothing can meet", () => {
		expect(budgetError(draft({ latencyP50Ms: "0" }))).toMatch(/p50/i);
		expect(budgetError(draft({ latencyP95Ms: "-5" }))).toMatch(/p95/i);
	});

	it("accepts a zero error-rate budget, which is a real ask", () => {
		// The one inclusive floor: "no request may fail". Treating it like the
		// latency fields would make the strictest budget the unsayable one.
		expect(budgetError(draft({ maxErrorRatePct: "0" }))).toBeNull();
		expect(buildThresholds(draft({ maxErrorRatePct: "0" }))).toEqual({ maxErrorRatePct: 0 });
	});

	it("rejects an error rate outside 0-100", () => {
		expect(budgetError(draft({ maxErrorRatePct: "101" }))).toMatch(/error rate/i);
		expect(budgetError(draft({ maxErrorRatePct: "-1" }))).toMatch(/error rate/i);
	});

	it("rejects a throughput floor of zero", () => {
		expect(budgetError(draft({ minThroughputRps: "0" }))).toMatch(/throughput/i);
	});

	it("accepts a zero assertion-failure-rate budget, the same real ask as the error rate", () => {
		expect(budgetError(draft({ maxAssertionFailureRatePct: "0" }))).toBeNull();
		expect(buildThresholds(draft({ maxAssertionFailureRatePct: "0" }))).toEqual({
			maxAssertionFailureRatePct: 0,
		});
	});

	it("rejects an assertion failure rate outside 0-100", () => {
		expect(budgetError(draft({ maxAssertionFailureRatePct: "101" }))).toMatch(
			/assertion failure rate/i
		);
	});

	it("rejects text rather than sending NaN", () => {
		expect(budgetError(draft({ latencyP99Ms: "fast" }))).toMatch(/number/i);
	});

	it("names the offending budget, since five fields share one message slot", () => {
		const message = budgetError(draft({ latencyP99Ms: "50", minThroughputRps: "-1" }));
		expect(message).toMatch(/throughput/i);
		expect(message).not.toMatch(/p99/i);
	});
});

describe("the out-of-range message (#4240)", () => {
	const message = (values: Partial<BudgetDraft>, scope: BudgetScope = PLAIN) =>
		budgetError(draft(values), scope);

	it("words an inclusive field above its maximum as a range, naming the metric once", () => {
		expect(message({ maxErrorRatePct: "150" })).toBe(
			"Error rate must be between 0 and 100%, or blank for no budget."
		);
	});

	it("words an inclusive field below its minimum the same way", () => {
		expect(message({ maxAssertionFailureRatePct: "-1" })).toBe(
			"Assertion failure rate must be between 0 and 100%, or blank for no budget."
		);
	});

	it("leaves a count's range without a unit, with its digits grouped", () => {
		const max = formatNumber(1_000_000_000_000);
		expect(message({ streamErroredStreamsMax: "-1" }, STREAMING)).toBe(
			`Stream errors must be between 0 and ${max}, or blank for no budget.`
		);
		expect(max).not.toBe("1000000000000");
	});

	it("words an exclusive field at its minimum as more than, with a word unit spaced", () => {
		expect(message({ minThroughputRps: "0" })).toBe(
			`Throughput must be more than 0 and at most ${formatNumber(1_000_000_000)} req/s, or blank for no budget.`
		);
		expect(message({ latencyP99Ms: "0" })).toMatch(
			/^p99 latency must be more than 0 and at most .* ms, /
		);
	});

	it("never names a bound as the only legal value or repeats the comparator", () => {
		const fields = [...budgetFieldsFor({ streaming: true, mcp: true })];
		expect(fields.length).toBeGreaterThan(0);
		for (const field of fields) {
			const outside = field.minInclusive ? field.min - 1 : field.min;
			const text = budgetError(draft({ [field.key]: String(outside) }), {
				streaming: true,
				mcp: true,
			});
			expect(text, field.key).not.toBeNull();
			expect(text, field.key).not.toMatch(/ at (most|least) must be/);
			expect(text, field.key).not.toMatch(/must be 0 and/);
		}
	});
});

/**
 * `custom.<name>.<stat>` rows (issue #1579). The engine checks the key's shape
 * and the value's sign and nothing else - it does not know whether the name is
 * one this run records - so these mirror exactly that, and no more: a stricter
 * client rule would refuse a budget the engine would have accepted.
 */
describe("custom metric budget rows", () => {
	it("treats an untouched row as an unused slot, not a mistake", () => {
		expect(customBudgetRowError(emptyCustomBudgetRow())).toBeUndefined();
		expect(customBudgetsError([emptyCustomBudgetRow(), emptyCustomBudgetRow()])).toBeNull();
	});

	it("accepts a name and a ceiling", () => {
		expect(
			customBudgetRowError(customRow({ name: "checkout_ttfb", stat: "p95", value: "120" }))
		).toBeUndefined();
		// Zero is a real ask here for the same reason it is on the error rate:
		// "this metric never rises above nothing" is a budget, not a typo.
		expect(customBudgetRowError(customRow({ name: "retries", value: "0" }))).toBeUndefined();
	});

	it("refuses half a budget rather than dropping the half that was typed", () => {
		expect(customBudgetRowError(customRow({ value: "120" }))).toMatch(/needs the name/i);
		expect(customBudgetRowError(customRow({ name: "checkout_ttfb" }))).toMatch(
			/must be a number/i
		);
	});

	it("refuses a name longer than metric.record could have recorded", () => {
		const name = "m".repeat(MAX_CUSTOM_METRIC_NAME_LENGTH + 1);
		expect(customBudgetRowError(customRow({ name, value: "1" }))).toMatch(/at most 100/i);
		expect(
			customBudgetRowError(
				customRow({ name: name.slice(0, MAX_CUSTOM_METRIC_NAME_LENGTH), value: "1" })
			)
		).toBeUndefined();
	});

	it("refuses a negative ceiling and text, naming the budget it means", () => {
		expect(customBudgetRowError(customRow({ name: "ttfb", stat: "p99", value: "-1" }))).toMatch(
			/custom\.ttfb\.p99 must be zero or greater/i
		);
		expect(
			customBudgetRowError(customRow({ name: "ttfb", stat: "p99", value: "fast" }))
		).toMatch(/custom\.ttfb\.p99 must be a number/i);
	});

	it("refuses two rows that would collapse into one key", () => {
		// Same name, same stat, two values: the payload is an object, so the
		// second would silently overwrite the first - a budget typed and never
		// judged, the failure this whole file exists to prevent.
		expect(
			customBudgetsError([
				customRow({ name: "ttfb", stat: "p95", value: "100" }),
				customRow({ name: "ttfb", stat: "p95", value: "200" }),
			])
		).toMatch(/declared twice/i);
		// The same metric under two stats is two budgets, not a duplicate.
		expect(
			customBudgetsError([
				customRow({ name: "ttfb", stat: "p95", value: "100" }),
				customRow({ name: "ttfb", stat: "max", value: "200" }),
			])
		).toBeNull();
	});

	it("reads the name as typed once trimmed, in the message and in the key", () => {
		expect(customBudgetRowError(customRow({ name: "  ttfb  ", value: "-1" }))).toMatch(
			/custom\.ttfb\.p50/
		);
		expect(
			buildThresholds(emptyBudgetDraft(), false, [
				customRow({ name: "  ttfb  ", value: "5" }),
			])
		).toEqual({ "custom.ttfb.p50": 5 });
	});
});

describe("the payload the dialog builds", () => {
	it("sends every declared budget under the engine's own key", () => {
		expect(
			buildThresholds(
				draft({
					latencyP50Ms: "20",
					latencyP95Ms: "40",
					latencyP99Ms: "50",
					maxErrorRatePct: "0.1",
					minThroughputRps: "10000",
					maxAssertionFailureRatePct: "1",
				})
			)
		).toEqual({
			latencyP50Ms: 20,
			latencyP95Ms: 40,
			latencyP99Ms: 50,
			maxErrorRatePct: 0.1,
			minThroughputRps: 10000,
			maxAssertionFailureRatePct: 1,
		});
	});

	it("folds failRun in only alongside a declared budget", () => {
		expect(buildThresholds(draft({ latencyP99Ms: "50" }), true)).toEqual({
			latencyP99Ms: 50,
			failRun: true,
		});
		expect(buildThresholds(draft({ latencyP99Ms: "50" }), false)).toEqual({
			latencyP99Ms: 50,
		});
		// No budget declared - the engine rejects `{ failRun: true }` alone the
		// same way it rejects `{}`, so the flag must not turn an empty draft
		// into a non-empty payload.
		expect(buildThresholds(emptyBudgetDraft(), true)).toBeUndefined();
	});

	it("omits the object entirely rather than sending an empty one", () => {
		// An empty `thresholds` is a 400 from POST /runs, which the user would
		// meet as "the run would not start" with no field to blame.
		expect(buildThresholds(draft({ latencyP99Ms: "   " }))).toBeUndefined();
	});

	it("folds a custom row in beside the fixed keys", () => {
		expect(
			buildThresholds(draft({ latencyP99Ms: "50" }), false, [
				customRow({ name: "checkout_ttfb", stat: "p95", value: "120" }),
			])
		).toEqual({ latencyP99Ms: 50, "custom.checkout_ttfb.p95": 120 });
	});

	// Mutation check: commenting out `buildThresholds`'s custom-rows fold-in
	// loop reds this case and the three below it (4 of 4) - confirming they
	// actually exercise the fold, not just its absence.

	it("sends a custom budget under the engine's own key shape, stat included", () => {
		for (const stat of CUSTOM_BUDGET_STATS) {
			expect(
				buildThresholds(emptyBudgetDraft(), false, [
					customRow({ name: "m", stat, value: "1" }),
				])
			).toEqual({ [`custom.m.${stat}`]: 1 });
		}
	});

	it("counts a custom budget as a declared one, for failRun and for the empty case", () => {
		// The engine rejects `{ failRun: true }` alone; a custom budget is a
		// budget, so the flag has something to judge and rides along.
		expect(
			buildThresholds(emptyBudgetDraft(), true, [
				customRow({ name: "checkout_ttfb", stat: "max", value: "300" }),
			])
		).toEqual({ "custom.checkout_ttfb.max": 300, failRun: true });
	});

	it("skips a half-filled or blank custom row rather than sending a broken key", () => {
		// The UI refuses these (see `customBudgetRowError`); what this pins is
		// that nothing reaches the payload as `custom..p50` or as `NaN` if it
		// somehow does.
		expect(
			buildThresholds(emptyBudgetDraft(), false, [emptyCustomBudgetRow()])
		).toBeUndefined();
		expect(
			buildThresholds(emptyBudgetDraft(), false, [customRow({ name: "ttfb" })])
		).toBeUndefined();
		expect(
			buildThresholds(emptyBudgetDraft(), false, [customRow({ value: "10" })])
		).toBeUndefined();
	});

	it("leaves the six-key payload exactly as it was when custom rows are present", () => {
		// The issue's own acceptance criterion: the addition regresses nothing.
		const fixed = draft({ maxErrorRatePct: "0.1", minThroughputRps: "1000" });
		expect(buildThresholds(fixed, true, [emptyCustomBudgetRow()])).toEqual(
			buildThresholds(fixed, true)
		);
	});

	it("keys every field to a real threshold, so none can be typed and dropped", () => {
		// The table drives the fields, the validation and the payload; a key
		// that is not in RunThresholds would render a control and send nothing.
		const built = buildThresholds(
			draft(Object.fromEntries(BUDGET_FIELDS.map((f) => [f.key, "1"])) as BudgetDraft),
			false,
			[],
			STREAMING_MCP
		);
		expect(Object.keys(built ?? {})).toHaveLength(BUDGET_FIELDS.length);
	});
});

describe("stream budgets (issue #3234)", () => {
	const streamDraft = draft({
		streamTimeToFirstEventP95Ms: "800",
		streamTimeToFirstMatchP95Ms: "900",
		streamEventsPerSecondMin: "200",
		streamErroredStreamsMax: "0",
	});

	it("are the only fields a run without a stream step lacks, besides the MCP ones", () => {
		const streamOnly = BUDGET_FIELDS.filter((field) => field.streamOnly).map((f) => f.key);
		expect(streamOnly).toEqual([
			"streamTimeToFirstEventP95Ms",
			"streamTimeToFirstMatchP95Ms",
			"streamEventsPerSecondMin",
			"streamErroredStreamsMax",
		]);
		expect(budgetFieldsFor(STREAMING_MCP)).toHaveLength(BUDGET_FIELDS.length);
		expect(budgetFieldsFor(MCP).map((f) => f.key)).toEqual(
			BUDGET_FIELDS.filter((f) => !f.streamOnly).map((f) => f.key)
		);
	});

	it("warns that a preamble event reads near zero on the time to first event budget (issue #3774)", () => {
		const hint = BUDGET_FIELDS.find((f) => f.key === "streamTimeToFirstEventP95Ms")?.hint ?? "";
		expect(hint).toMatch(/preamble event/);
		expect(hint).toMatch(/reads near zero/);
		expect(hint).toMatch(/not time to first token/);
		expect(hint).toMatch(/passes falsely/);
	});

	it("round-trips into the engine's keys for a streaming request", () => {
		expect(buildThresholds(streamDraft, false, [], STREAMING)).toEqual({
			streamTimeToFirstEventP95Ms: 800,
			streamTimeToFirstMatchP95Ms: 900,
			streamEventsPerSecondMin: 200,
			streamErroredStreamsMax: 0,
		});
	});

	// Mutation check: delete the field from BUDGET_FIELDS and the thresholds
	// above lose the key, the engine's own one, so the budget is never judged.
	it("names the first match budget with the engine's key, label and the marker it needs (issue #3774)", () => {
		const field = BUDGET_FIELDS.find((f) => f.key === "streamTimeToFirstMatchP95Ms");
		expect(field?.label).toBe("Time to first match p95 at most");
		expect(field?.hint).toMatch(/first content marker/);
		expect(field?.hint).toMatch(/no stream matched/);
		expect(field?.hint).toMatch(/budget fails/);
	});

	it("points the first event budget at the first match budget for a first token (issue #3774)", () => {
		const hint = BUDGET_FIELDS.find((f) => f.key === "streamTimeToFirstEventP95Ms")?.hint ?? "";
		expect(hint).toMatch(/first match/);
	});

	it("sends none of them for a request that does not stream", () => {
		expect(buildThresholds(streamDraft, true, [], MCP)).toBeUndefined();
		expect(buildThresholds({ ...streamDraft, latencyP99Ms: "50" })).toEqual({
			latencyP99Ms: 50,
		});
	});

	it("keeps the engine's ranges: positive, the first event at most a day, the rate at most 1e9", () => {
		const bad = (values: Partial<BudgetDraft>) => budgetError(draft(values), STREAMING);
		expect(bad({ streamTimeToFirstEventP95Ms: "0" })).toMatch(/time to first event p95/i);
		expect(bad({ streamTimeToFirstEventP95Ms: "86400001" })).toMatch(
			new RegExp(`at most ${formatNumber(86_400_000)} ms,`)
		);
		expect(bad({ streamTimeToFirstEventP95Ms: "86400000" })).toBeNull();
		expect(bad({ streamTimeToFirstMatchP95Ms: "0" })).toMatch(/time to first match p95/i);
		expect(bad({ streamTimeToFirstMatchP95Ms: "86400001" })).toMatch(
			new RegExp(`at most ${formatNumber(86_400_000)} ms,`)
		);
		expect(bad({ streamTimeToFirstMatchP95Ms: "86400000" })).toBeNull();
		expect(bad({ streamEventsPerSecondMin: "0" })).toMatch(/events per second/i);
		expect(bad({ streamEventsPerSecondMin: "1000000001" })).toMatch(
			/at most [\d,.\s]+ events\/s,/
		);
		expect(bad({ streamEventsPerSecondMin: "1000000000" })).toBeNull();
	});

	// Mutation check: set `min: 0, minInclusive: false` on the field and "0" is refused, so the
	// "no stream may error" budget cannot be typed.
	it("accepts 0 as the stream errors ceiling, refuses a negative and one over 1e12 (#4077)", () => {
		const bad = (values: Partial<BudgetDraft>) => budgetError(draft(values), STREAMING);
		expect(bad({ streamErroredStreamsMax: "0" })).toBeNull();
		expect(bad({ streamErroredStreamsMax: "3" })).toBeNull();
		expect(bad({ streamErroredStreamsMax: "-1" })).toMatch(/stream errors/i);
		expect(bad({ streamErroredStreamsMax: "1000000000000" })).toBeNull();
		expect(bad({ streamErroredStreamsMax: "1000000000001" })).toMatch(/stream errors/i);
	});

	it("sends a typed 0 stream errors ceiling and drops it for a request that does not stream (#4077)", () => {
		const zero = draft({ streamErroredStreamsMax: "0" });
		expect(buildThresholds(zero, false, [], STREAMING)).toEqual({ streamErroredStreamsMax: 0 });
		expect(buildThresholds(zero, false, [], MCP)).toBeUndefined();
	});

	it("does not refuse a remembered value the run will not carry", () => {
		const stale = draft({ streamEventsPerSecondMin: "0" });
		expect(budgetError(stale, STREAMING)).not.toBeNull();
		expect(budgetError(stale, MCP)).toBeNull();
	});

	it("counts on the closed card only when the request streams", () => {
		expect(summariseBudgets(streamDraft, [], STREAMING)).toBe("4 budgets active");
		expect(summariseBudgets(streamDraft, [], MCP)).toBe("No budgets");
		expect(summariseBudgets(draft({ streamEventsPerSecondMin: "200" }), [], STREAMING)).toBe(
			"1 budget active - Events per second at least 200 events/s"
		);
	});
});

describe("budgetUnitSuffix: one unit join for the card and the dialog (#4241)", () => {
	// Mutation check: drop the space of the word-unit branch and the throughput rows read `500req/s`.
	it.each([
		["%", "card", "%"],
		["%", "sentence", "%"],
		["ms", "card", "ms"],
		["ms", "sentence", " ms"],
		["req/s", "card", " req/s"],
		["req/s", "sentence", " req/s"],
		["events/s", "card", " events/s"],
		["", "card", ""],
		["", "sentence", ""],
	] as const)("%s on the %s reads %j", (unit, surface, expected) => {
		expect(budgetUnitSuffix(unit, surface)).toBe(expected);
	});

	it("is what the dialog's sentence spells a fixed budget with", () => {
		const throughput = BUDGET_FIELDS.find((field) => field.key === "minThroughputRps");
		expect(throughput && describeFixedBudget(throughput, "500")).toBe(
			"Throughput at least 500 req/s"
		);
	});
});

describe("summariseBudgets", () => {
	it("says no budget is active for an empty draft", () => {
		expect(summariseBudgets(emptyBudgetDraft())).toBe("No budgets");
	});

	it("names a lone fixed budget, with its unit", () => {
		expect(summariseBudgets(draft({ latencyP99Ms: "200" }))).toBe(
			"1 budget active - p99 latency at most 200 ms"
		);
		expect(summariseBudgets(draft({ maxErrorRatePct: "0.5" }))).toBe(
			"1 budget active - Error rate at most 0.5%"
		);
	});

	it("names a lone custom budget by its engine key", () => {
		expect(
			summariseBudgets(emptyBudgetDraft(), [
				customRow({ name: "cart", stat: "p95", value: "5" }),
			])
		).toBe("1 budget active - custom.cart.p95 at most 5");
	});

	it("counts fixed fields and custom rows together", () => {
		expect(
			summariseBudgets(draft({ latencyP99Ms: "200", maxErrorRatePct: "1" }), [
				customRow({ name: "cart", value: "5" }),
			])
		).toBe("3 budgets active");
	});

	it("ignores blank fields and custom rows the payload would drop", () => {
		expect(
			summariseBudgets(draft({ latencyP99Ms: "  " }), [
				customRow({ name: "cart" }),
				customRow({ value: "5" }),
			])
		).toBe("No budgets");
	});

	it("counts exactly what buildThresholds would send", () => {
		const fixed = draft({ latencyP50Ms: "10", minThroughputRps: "5" });
		const rows = [customRow({ name: "a", value: "1" }), customRow({ name: "b" })];
		expect(Object.keys(buildThresholds(fixed, false, rows) ?? {})).toHaveLength(3);
		expect(summariseBudgets(fixed, rows)).toBe("3 budgets active");
	});
});

describe("MCP error class budgets (#3830)", () => {
	const COUNT_KEYS = ["maxToolErrors", "maxProtocolErrors", "maxTransportErrors"] as const;
	const RATE_KEYS = [
		"maxToolErrorRatePct",
		"maxProtocolErrorRatePct",
		"maxTransportErrorRatePct",
	] as const;
	const ALL_KEYS = [...COUNT_KEYS, ...RATE_KEYS];

	// Mutation check: drop one of the rows from BUDGET_FIELDS and this reds.
	it("the editor offers the three classes, as a count and as a rate, on an mcp run", () => {
		const offered = budgetFieldsFor(MCP).map((field) => field.key);
		for (const key of ALL_KEYS) expect(offered, key).toContain(key);
		for (const key of ALL_KEYS) {
			expect(BUDGET_FIELDS.find((f) => f.key === key)?.streamOnly, key).toBeFalsy();
		}
	});

	/**
	 * Mutation check (#4034): drop `mcpOnly` from `mcpErrorClassFields` and this, the payload case
	 * below and the carried and dialog cases that read `budgetFieldsFor` go red; the six are then
	 * offered, summarised and sent on a request with no `mcp` step.
	 */
	it("the editor offers none of the six to a run with no mcp step, streaming or not", () => {
		for (const scope of [PLAIN, STREAMING]) {
			const offered = budgetFieldsFor(scope).map((field) => field.key);
			for (const key of ALL_KEYS) expect(offered, key).not.toContain(key);
		}
		expect(
			budgetFieldsFor(MCP)
				.filter((f) => f.mcpOnly)
				.map((f) => f.key)
		).toEqual(expect.arrayContaining([...ALL_KEYS]));
		expect(BUDGET_FIELDS.filter((f) => f.mcpOnly)).toHaveLength(ALL_KEYS.length);
	});

	it("labels every one of the six as MCP", () => {
		for (const field of BUDGET_FIELDS.filter((f) => f.mcpOnly)) {
			expect(field.label, field.key).toMatch(/^MCP (tool|protocol|transport) error/);
		}
	});

	it("gives every field its own id, so no label is tied to another's input", () => {
		const ids = BUDGET_FIELDS.map((field) => field.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it.each(ALL_KEYS)("%s accepts 0, the budget of 'none may fail'", (key) => {
		expect(budgetError(draft({ [key]: "0" }), MCP)).toBeNull();
		expect(buildThresholds(draft({ [key]: "0" }), false, [], MCP)).toEqual({ [key]: 0 });
	});

	it.each(ALL_KEYS)("%s refuses a negative or non-numeric budget", (key) => {
		expect(budgetError(draft({ [key]: "-1" }), MCP)).not.toBeNull();
		expect(budgetError(draft({ [key]: "many" }), MCP)).toMatch(/must be a number/);
	});

	it.each(RATE_KEYS)("%s is a percentage, 0 to 100 inclusive", (key) => {
		expect(budgetError(draft({ [key]: "100" }), MCP)).toBeNull();
		expect(budgetError(draft({ [key]: "100.5" }), MCP)).toMatch(/must be between 0 and 100%,/);
	});

	it.each(COUNT_KEYS)("%s is a count with no unit, up to the engine's 1e12", (key) => {
		expect(budgetError(draft({ [key]: "1000000000000" }), MCP)).toBeNull();
		expect(budgetError(draft({ [key]: "1000000000001" }), MCP)).toMatch(
			new RegExp(`must be between 0 and ${formatNumber(1_000_000_000_000)},`)
		);
		expect(BUDGET_FIELDS.find((f) => f.key === key)?.unit).toBe("");
	});

	it("sends each declared budget under the engine's key", () => {
		const values = Object.fromEntries(ALL_KEYS.map((key, i) => [key, String(i)]));
		expect(buildThresholds(draft(values), false, [], MCP)).toEqual({
			maxToolErrors: 0,
			maxProtocolErrors: 1,
			maxTransportErrors: 2,
			maxToolErrorRatePct: 3,
			maxProtocolErrorRatePct: 4,
			maxTransportErrorRatePct: 5,
		});
	});

	it("sends none of them for a run with no mcp step, whatever the draft holds", () => {
		const values = Object.fromEntries(ALL_KEYS.map((key) => [key, "0"]));
		expect(buildThresholds(draft(values), true, [], PLAIN)).toBeUndefined();
		expect(
			buildThresholds(draft({ ...values, latencyP99Ms: "50" }), false, [], STREAMING)
		).toEqual({
			latencyP99Ms: 50,
		});
	});

	it("does not refuse or count a remembered value the run will not carry", () => {
		const stale = draft({ maxToolErrors: "-1" });
		expect(budgetError(stale, MCP)).not.toBeNull();
		expect(budgetError(stale, PLAIN)).toBeNull();
		expect(summariseBudgets(draft({ maxToolErrors: "5" }), [], PLAIN)).toBe("No budgets");
	});

	it("reads a count in the collapsed card with no stray unit", () => {
		expect(summariseBudgets(draft({ maxToolErrors: "5" }), [], MCP)).toBe(
			"1 budget active - MCP tool errors at most 5"
		);
		expect(summariseBudgets(draft({ maxToolErrorRatePct: "5" }), [], MCP)).toBe(
			"1 budget active - MCP tool error rate at most 5%"
		);
	});
});

describe("the budgets explainer", () => {
	const here = dirname(fileURLToPath(import.meta.url));
	const sources = [
		join(here, "BudgetsSection.tsx"),
		join(here, "../../../collections/RunCollectionDialog.tsx"),
	].map((path) => ({ path, text: readFileSync(path, "utf8") }));

	it("does not refer to a history the user may not have", () => {
		expect(BUDGETS_EXPLAINER.length).toBeGreaterThan(0);
		expect(BUDGETS_EXPLAINER).not.toMatch(/as before/i);
	});

	it("is the one copy both dialogs render", () => {
		for (const { path, text } of sources) {
			expect(text.length, `${path} was read empty`).toBeGreaterThan(0);
			expect(text, path).toContain("{BUDGETS_EXPLAINER}");
			expect(text, path).not.toMatch(/judged against whatever you declare/i);
		}
	});

	it("tells the user where the p99 value comes from and what clearing it does", () => {
		const p99 = BUDGET_FIELDS.find((field) => field.key === "latencyP99Ms");
		expect(p99?.seededHint).toContain("Settings › Dashboard › p99 threshold");
		expect(p99?.seededHint).toMatch(/clear it to run without a latency budget/i);
	});
});
