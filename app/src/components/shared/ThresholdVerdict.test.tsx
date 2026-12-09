/**
 * @vitest-environment jsdom
 */
/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The verdict's job is to be unambiguous about a run that failed its budget, so
 * the cases that matter are the ways it could mislead: showing nothing for a
 * run that was judged, showing a section for one that was not, printing a floor
 * as if it were a ceiling, or silently dropping a check a newer engine sent.
 */

import { describe, it, expect } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { ThresholdVerdict } from "./ThresholdVerdict";
import type { RunReport } from "@/types/domain";

type Verdict = NonNullable<RunReport["thresholdValidation"]>;
type Check = Verdict["checks"][number];

const verdict = (over: Partial<Verdict> = {}): Verdict => ({
	checks: [{ metric: "latencyP99Ms", limit: 50, actual: 47.2, passed: true }],
	passed: 1,
	failed: 0,
	verdict: "passed",
	...over,
});

describe("ThresholdVerdict", () => {
	it("renders nothing for a run that declared no budgets", () => {
		// Every run recorded before budgets existed is this run. "Not judged"
		// has to read as absence, not as a card full of zeros.
		const { container } = render(<ThresholdVerdict verdict={undefined} />);
		expect(container).toBeEmptyDOMElement();
	});

	it("renders nothing for a section carrying no checks", () => {
		const { container } = render(
			<ThresholdVerdict verdict={verdict({ checks: [], passed: 0, failed: 0 })} />
		);
		expect(container).toBeEmptyDOMElement();
	});

	it("says a run passed, with the measurement beside the budget it met", () => {
		render(<ThresholdVerdict verdict={verdict()} />);
		expect(screen.getByText("Passed")).toBeInTheDocument();
		expect(screen.getByText("1 of 1 budgets met.")).toBeInTheDocument();
		expect(screen.getByText(/p99 latency/)).toBeInTheDocument();
		expect(screen.getByText("47.20ms")).toBeInTheDocument();
	});

	it("says a run failed when any single budget was missed", () => {
		// The whole point of the verdict: four green checks do not make a pass.
		render(
			<ThresholdVerdict
				verdict={verdict({
					checks: [
						{ metric: "latencyP50Ms", limit: 20, actual: 10, passed: true },
						{ metric: "maxErrorRatePct", limit: 0.1, actual: 1, passed: false },
					],
					passed: 1,
					failed: 1,
					verdict: "failed",
				})}
			/>
		);
		expect(screen.getByText("Failed")).toBeInTheDocument();
		expect(screen.getByText("1 of 2 budgets met.")).toBeInTheDocument();
	});

	it("prints a throughput floor as a floor, not as a ceiling", () => {
		// Every other budget is a ceiling, so a shared comparator would describe
		// the opposite budget from the one the verdict was computed against.
		render(
			<ThresholdVerdict
				verdict={verdict({
					checks: [
						{ metric: "minThroughputRps", limit: 1000, actual: 900, passed: false },
					],
					passed: 0,
					failed: 1,
					verdict: "failed",
				})}
			/>
		);
		expect(screen.getByText(/≥ 1000 req\/s/)).toBeInTheDocument();
	});

	it("prints the ceilings with the comparator that matches them", () => {
		render(<ThresholdVerdict verdict={verdict()} />);
		expect(screen.getByText(/≤ 50ms/)).toBeInTheDocument();
	});

	it("labels the assertion failure rate budget (issue #1497)", () => {
		render(
			<ThresholdVerdict
				verdict={verdict({
					checks: [
						{
							metric: "maxAssertionFailureRatePct",
							limit: 0,
							actual: 10,
							passed: false,
						},
					],
					passed: 0,
					failed: 1,
					verdict: "failed",
				})}
			/>
		);
		expect(screen.getByText(/Assertion failure rate/)).toBeInTheDocument();
		expect(screen.getByText(/≤ 0%/)).toBeInTheDocument();
	});

	describe("MCP error class budgets (#3830)", () => {
		// Mutation check: delete a metric's THRESHOLD_METRICS entry and its row reads the raw key.
		// The counts carry no unit and the rates carry %; both are ceilings.
		it.each([
			["maxToolErrors", "MCP tool errors", "(≤ 5)", "7"],
			["maxProtocolErrors", "MCP protocol errors", "(≤ 5)", "7"],
			["maxTransportErrors", "MCP transport errors", "(≤ 5)", "7"],
			["maxToolErrorRatePct", "MCP tool error rate", "(≤ 5%)", "7%"],
			["maxProtocolErrorRatePct", "MCP protocol error rate", "(≤ 5%)", "7%"],
			["maxTransportErrorRatePct", "MCP transport error rate", "(≤ 5%)", "7%"],
		])("labels %s as %s, a ceiling in its own unit", (metric, label, limit, actual) => {
			render(
				<ThresholdVerdict
					verdict={verdict({
						checks: [{ metric, limit: 5, actual: 7, passed: false }],
						passed: 0,
						failed: 1,
						verdict: "failed",
					})}
				/>
			);
			expect(screen.getByText(label)).toBeInTheDocument();
			expect(screen.queryByText(metric)).not.toBeInTheDocument();
			expect(screen.getByText(limit)).toBeInTheDocument();
			expect(screen.getByText(actual)).toBeInTheDocument();
		});
	});

	describe("a figure that reads as its limit (#4241)", () => {
		const render1 = (check: Check, passed: boolean) =>
			render(
				<ThresholdVerdict
					verdict={verdict({
						checks: [check],
						passed: passed ? 1 : 0,
						failed: passed ? 0 : 1,
						verdict: passed ? "passed" : "failed",
					})}
				/>
			);

		// Mutation check: print the measured value through `formatWholeOrTwoDecimals` and the first
		// row reads `0.00%`, the second `0.00%` under a limit of `0.00%`.
		it.each([
			["a zero limit, a handful of failures in a large run", 0, 0.003, "(≤ 0%)", "0.003%"],
			["a limit finer than two decimals", 0.001, 0.0004, "(≤ 0.001%)", "0.0004%"],
		])("tells a missed %s from its limit", (_name, limit, actual, limitText, actualText) => {
			render1({ metric: "maxErrorRatePct", limit, actual, passed: false }, false);
			expect(screen.getByText(limitText)).toBeInTheDocument();
			expect(screen.getByText(actualText)).toBeInTheDocument();
			expect(screen.queryByText("0.00%")).not.toBeInTheDocument();
		});

		// Mutation check: join every unit with no space and the throughput rows read `500req/s`.
		it.each([
			["minThroughputRps", "(≥ 500 req/s)", "480.20 req/s"],
			["streamEventsPerSecondMin", "(≥ 500 events/s)", "480.20 events/s"],
		])("spaces a word unit, as the dialog does: %s", (metric, limitText, actualText) => {
			render1({ metric, limit: 500, actual: 480.2, passed: false }, false);
			expect(screen.getByText(limitText)).toBeInTheDocument();
			expect(screen.getByText(actualText)).toBeInTheDocument();
		});

		it("leaves ms and % attached to their number", () => {
			render1({ metric: "latencyP95Ms", limit: 200, actual: 200.3, passed: false }, false);
			expect(screen.getByText("(≤ 200ms)")).toBeInTheDocument();
			expect(screen.getByText("200.30ms")).toBeInTheDocument();
		});
	});

	describe("stream budgets (issue #3234)", () => {
		it("labels the first-event ceiling in milliseconds", () => {
			render(
				<ThresholdVerdict
					verdict={verdict({
						checks: [
							{
								metric: "streamTimeToFirstEventP95Ms",
								limit: 800,
								actual: 950,
								passed: false,
							},
						],
						passed: 0,
						failed: 1,
						verdict: "failed",
					})}
				/>
			);
			expect(screen.getByText(/Time to first event p95/)).toBeInTheDocument();
			expect(screen.getByText(/≤ 800ms/)).toBeInTheDocument();
			expect(screen.getByText("950ms")).toBeInTheDocument();
		});

		// Mutation check: delete the metric's THRESHOLD_METRICS entry and the row
		// reads the raw `streamTimeToFirstMatchP95Ms` key.
		it("labels the first-match ceiling in milliseconds, and an unmatched run as unmeasured (#3774)", () => {
			render(
				<ThresholdVerdict
					verdict={verdict({
						checks: [
							{
								metric: "streamTimeToFirstMatchP95Ms",
								limit: 900,
								actual: 1388,
								passed: false,
							},
							{
								metric: "streamTimeToFirstMatchP95Ms",
								limit: 900,
								actual: 0,
								passed: false,
								evaluated: false,
							},
						],
						passed: 0,
						failed: 2,
						verdict: "failed",
					})}
				/>
			);
			expect(screen.getAllByText(/Time to first match p95/)).toHaveLength(2);
			expect(screen.queryByText(/streamTimeToFirstMatchP95Ms/)).not.toBeInTheDocument();
			expect(screen.getAllByText(/≤ 900ms/)).toHaveLength(2);
			expect(screen.getByText("1388ms")).toBeInTheDocument();
		});

		// Mutation check: delete the metric's THRESHOLD_METRICS entry and the row reads the raw key.
		it("labels the stream errors ceiling as a plain count, a 0 limit included (#4077)", () => {
			render(
				<ThresholdVerdict
					verdict={verdict({
						checks: [
							{
								metric: "streamErroredStreamsMax",
								limit: 0,
								actual: 6,
								passed: false,
							},
						],
						passed: 0,
						failed: 1,
						verdict: "failed",
					})}
				/>
			);
			expect(screen.getByText("Stream errors")).toBeInTheDocument();
			expect(screen.queryByText("streamErroredStreamsMax")).not.toBeInTheDocument();
			expect(screen.getByText("(≤ 0)")).toBeInTheDocument();
			expect(screen.getByText("6")).toBeInTheDocument();
		});

		it("prints the event rate as a floor, and a stream budget on a run with no stream as unmeasured", () => {
			render(
				<ThresholdVerdict
					verdict={verdict({
						checks: [
							{
								metric: "streamEventsPerSecondMin",
								limit: 200,
								actual: 0,
								passed: false,
								evaluated: false,
							},
						],
						passed: 0,
						failed: 1,
						verdict: "failed",
					})}
				/>
			);
			expect(screen.getByText(/Events per second/)).toBeInTheDocument();
			expect(screen.getByText(/≥ 200 events\/s/)).toBeInTheDocument();
			expect(screen.getByText("no samples")).toBeInTheDocument();
		});
	});

	it("shows a metric it has no label for rather than dropping it", () => {
		// The counts come from the engine. A check rendered away would leave
		// "1 of 2 budgets met" above a single row and no way to see the other.
		render(
			<ThresholdVerdict
				verdict={verdict({
					checks: [{ metric: "latencyP999Ms", limit: 80, actual: 90, passed: false }],
					passed: 0,
					failed: 1,
					verdict: "failed",
				})}
			/>
		);
		expect(screen.getByText(/latencyP999Ms/)).toBeInTheDocument();
		expect(screen.getByText("90")).toBeInTheDocument();
	});

	it("shows no samples for a check the run could not measure, and counts it as unmeasurable", () => {
		// Issue #1484: a latency ceiling with zero completed requests used to
		// print "0ms" and pass. Mutation check: reverting the `evaluated`
		// branch back to always formatting `check.actual` prints "0ms" here
		// instead, and this assertion fails.
		render(
			<ThresholdVerdict
				verdict={verdict({
					checks: [
						{ metric: "latencyP99Ms", limit: 200, passed: false, evaluated: false },
					],
					passed: 0,
					failed: 1,
					verdict: "failed",
				})}
			/>
		);
		expect(screen.getByText("no samples")).toBeInTheDocument();
		expect(screen.getByText("0 of 1 budgets met, 1 not measurable.")).toBeInTheDocument();
	});

	describe("an unevaluated custom check's reason (#4227)", () => {
		const unevaluated = (
			metric: string,
			unevaluatedReason?: NonNullable<Check["unevaluatedReason"]>
		): Verdict =>
			verdict({
				checks: [{ metric, limit: 0, passed: false, evaluated: false, unevaluatedReason }],
				passed: 0,
				failed: 1,
				verdict: "failed",
			});

		it.each(["trend", "counter", "rate"] as const)(
			"names the %s the run recorded where it would read no samples",
			(metricType) => {
				// Mutation check: dropping the `stat_not_of_type` branch prints "no samples".
				render(
					<ThresholdVerdict
						verdict={unevaluated("custom.x.p50", {
							code: "stat_not_of_type",
							metricType,
						})}
					/>
				);
				expect(screen.getByText(`not a ${metricType} stat`)).toBeInTheDocument();
				expect(screen.queryByText("no samples")).not.toBeInTheDocument();
				expect(
					screen.getByText("0 of 1 budgets met, 1 not measurable.")
				).toBeInTheDocument();
			}
		);

		it.each([
			["a name the run never recorded", { code: "not_recorded" } as const],
			["a check with no reason (an older report)", undefined],
		])("still reads no samples for %s", (_label, reason) => {
			render(<ThresholdVerdict verdict={unevaluated("custom.x.value", reason)} />);
			expect(screen.getByText("no samples")).toBeInTheDocument();
			expect(screen.queryByText(/not a .* stat/)).not.toBeInTheDocument();
		});
	});

	it("treats a report with no evaluated field at all as fully measured", () => {
		// A pre-#1484 engine never wrote the key. Mutation check: reading
		// `check.evaluated !== false` as `check.evaluated === true` instead
		// would print "no samples" for every check such a report carries.
		render(<ThresholdVerdict verdict={verdict()} />);
		expect(screen.getByText("1 of 1 budgets met.")).toBeInTheDocument();
		expect(screen.queryByText("no samples")).not.toBeInTheDocument();
	});

	it("keeps a whole-number budget whole", () => {
		cleanup();
		render(
			<ThresholdVerdict
				verdict={verdict({
					checks: [{ metric: "maxErrorRatePct", limit: 0, actual: 0, passed: true }],
				})}
			/>
		);
		expect(screen.getByText(/≤ 0%/)).toBeInTheDocument();
		expect(screen.getByText("0%")).toBeInTheDocument();
	});

	describe("on a stopped run (issue #2194)", () => {
		const JUDGED = "Judged on what was measured up to that point.";

		it("says how much of the plan the verdict covers, leaving the counts alone", () => {
			// Mutation check: dropping the `stopped` branch removes the note;
			// ignoring `plannedSeconds` prints "after 3s." with no "of a planned".
			render(
				<ThresholdVerdict
					verdict={verdict()}
					stopped={{ elapsedSeconds: 3, plannedSeconds: 20 }}
				/>
			);
			expect(
				screen.getByText(`Run stopped after 3s of a planned 20s. ${JUDGED}`)
			).toBeInTheDocument();
			expect(screen.getByText("1 of 1 budgets met.")).toBeInTheDocument();
			expect(screen.getByText("Passed")).toBeInTheDocument();
		});

		it("keeps a failed verdict failed", () => {
			render(
				<ThresholdVerdict
					verdict={verdict({ passed: 0, failed: 1, verdict: "failed" })}
					stopped={{ elapsedSeconds: 3, plannedSeconds: 20 }}
				/>
			);
			expect(screen.getByText("Failed")).toBeInTheDocument();
			expect(screen.getByText("0 of 1 budgets met.")).toBeInTheDocument();
		});

		it("prints a planned minute as 1m, not 1m 0s", () => {
			render(
				<ThresholdVerdict
					verdict={verdict()}
					stopped={{ elapsedSeconds: 75, plannedSeconds: 120 }}
				/>
			);
			expect(
				screen.getByText(`Run stopped after 1m 15s of a planned 2m. ${JUDGED}`)
			).toBeInTheDocument();
		});

		it("drops the planned clause when the run declared no duration", () => {
			render(<ThresholdVerdict verdict={verdict()} stopped={{ elapsedSeconds: 3 }} />);
			expect(screen.getByText(`Run stopped after 3s. ${JUDGED}`)).toBeInTheDocument();
		});

		it("drops the planned clause once the run reached the plan", () => {
			render(
				<ThresholdVerdict
					verdict={verdict()}
					stopped={{ elapsedSeconds: 20, plannedSeconds: 20 }}
				/>
			);
			expect(screen.getByText(`Run stopped after 20s. ${JUDGED}`)).toBeInTheDocument();
		});

		it("says only that it stopped early when the elapsed time is unknown", () => {
			render(<ThresholdVerdict verdict={verdict()} stopped={{ plannedSeconds: 20 }} />);
			expect(screen.getByText(`Run stopped early. ${JUDGED}`)).toBeInTheDocument();
		});

		it("prints no note for a run that was not stopped", () => {
			render(<ThresholdVerdict verdict={verdict()} />);
			expect(screen.queryByText(/Run stopped/)).not.toBeInTheDocument();
		});

		it("prints no note when there is no verdict to qualify", () => {
			const { container } = render(
				<ThresholdVerdict verdict={undefined} stopped={{ elapsedSeconds: 3 }} />
			);
			expect(container).toBeEmptyDOMElement();
		});
	});

	describe("carried budgets (issue #2195)", () => {
		const THREE = verdict({
			checks: [
				{ metric: "latencyP50Ms", limit: 20, actual: 10, passed: true },
				{ metric: "latencyP99Ms", limit: 200, actual: 150, passed: true },
				{ metric: "maxErrorRatePct", limit: 1, actual: 2, passed: false },
			],
			passed: 2,
			failed: 1,
			verdict: "failed",
		});

		it("tags the carried row and no other", () => {
			// Mutation check: tagging every row, or none, fails the row scoping.
			render(<ThresholdVerdict verdict={THREE} carriedBudgets={["latencyP99Ms"]} />);
			const tags = screen.getAllByText("carried over");
			expect(tags).toHaveLength(1);
			const row = tags[0].closest("li");
			expect(row).toHaveTextContent(/p99 latency/);
			expect(row).not.toHaveTextContent(/p50 latency|Error rate/);
		});

		it("counts the carried checks in the summary", () => {
			render(<ThresholdVerdict verdict={THREE} carriedBudgets={["latencyP99Ms"]} />);
			expect(screen.getByText("2 of 3 budgets met (1 carried over).")).toBeInTheDocument();
		});

		it("puts the carried count before the not-measurable clause", () => {
			render(
				<ThresholdVerdict
					verdict={verdict({
						checks: [
							{ metric: "latencyP50Ms", limit: 20, actual: 10, passed: true },
							{ metric: "latencyP99Ms", limit: 200, passed: false, evaluated: false },
							{ metric: "maxErrorRatePct", limit: 1, actual: 0, passed: true },
						],
						passed: 2,
						failed: 1,
						verdict: "failed",
					})}
					carriedBudgets={["latencyP99Ms"]}
				/>
			);
			expect(
				screen.getByText("2 of 3 budgets met (1 carried over), 1 not measurable.")
			).toBeInTheDocument();
		});

		it("counts a carried key once per check, and ignores one with no check", () => {
			// The list is the client's record; the engine may have judged fewer
			// budgets. Mutation check: using the list's length for the count prints
			// "(3 carried over)" here.
			render(
				<ThresholdVerdict
					verdict={THREE}
					carriedBudgets={["latencyP99Ms", "minThroughputRps", "custom.cart.p95"]}
				/>
			);
			expect(screen.getAllByText("carried over")).toHaveLength(1);
			expect(screen.getByText("2 of 3 budgets met (1 carried over).")).toBeInTheDocument();
		});

		it.each([
			["absent", undefined],
			["empty", []],
		])("looks as it always did when the list is %s", (_name, carriedBudgets) => {
			render(<ThresholdVerdict verdict={THREE} carriedBudgets={carriedBudgets} />);
			expect(screen.queryByText("carried over")).not.toBeInTheDocument();
			expect(screen.getByText("2 of 3 budgets met.")).toBeInTheDocument();
		});

		it("paints the tag through the Badge primitive, radius included", () => {
			render(<ThresholdVerdict verdict={verdict()} carriedBudgets={["latencyP99Ms"]} />);
			expect(screen.getByText("carried over").className).toMatch(/\brounded-(sm|md|lg)\b/);
		});
	});

	it("paints the verdict chip through the Badge primitive, radius included", () => {
		// Rendered and read off `className`, not source-scanned: the colour
		// arrives in a variable, and a box with *no* radius class is exactly
		// what no scan can see (app/CLAUDE.md). Mutation check: revert the
		// `<Badge variant="chip">` to the hand-rolled `<span>` this used to be
		// and the radius assertion fails - the box was pinned square for anyone
		// on the Rounded setting.
		render(<ThresholdVerdict verdict={verdict({ failed: 1, passed: 0, verdict: "failed" })} />);
		const chip = screen.getByText("Failed");
		expect(chip.className).toMatch(/\brounded-(sm|md|lg)\b/);
		// The tint plus a `-text` token, never the bare indicator fill as a
		// foreground - the three-token rule the status guards enforce.
		expect(chip.className).toContain("text-destructive-text");
		// Lookahead, not a bare word boundary: `-` is a word boundary, so
		// `\btext-destructive\b` matches the prefix of `text-destructive-text`
		// and the assertion would fail on the correct token.
		expect(chip.className).not.toMatch(/\btext-destructive(?!-text)\b/);
		cleanup();
	});
});
