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
 * The stream card (issue #576).
 *
 * The load-bearing case is the first one: the section is absent for every run
 * that did not stream, and rendering zeros there would tell a user their
 * ordinary load test measured an event rate and found none.
 *
 * Mutation-check (#3776): drop the `maxEventGap` or `eventRate` read from the
 * component and its present case fails; draw a row without its guard and its
 * absent case fails.
 */

import { describe, it, expect } from "vitest";
import { render as rtlRender, screen, cleanup } from "@testing-library/react";
import type { ReactElement } from "react";
import { TooltipProvider } from "@/components/ui";
import type { RunReport } from "@/types";
import { StreamMetrics } from "./StreamMetrics";

// The card carries an InfoChip, which is a Radix tooltip and needs its
// provider - the dashboard supplies one at the shell.
const render = (ui: ReactElement) => rtlRender(<TooltipProvider>{ui}</TooltipProvider>);

function report(
	stream?: RunReport["stream"],
	configuration?: NonNullable<RunReport["metadata"]>["configuration"]
): RunReport {
	return { stream, metadata: configuration && { configuration } } as unknown as RunReport;
}

/** A tile's caption is a div; a row's label is a span, so the one string can name both. */
const tileCaption = (text: string) => screen.getByText(text, { selector: "div" });
const rowLabel = (text: string) => screen.getByText(text, { selector: "span" });
const queryRowLabel = (text: string) => screen.queryByText(text, { selector: "span" });

const events = { min: 1, max: 60, p50: 40, p90: 55, p95: 58, p99: 60, count: 3 };

describe("StreamMetrics", () => {
	it("renders nothing for a run that did not stream", () => {
		const { container } = render(<StreamMetrics report={report(undefined)} />);
		expect(container).toBeEmptyDOMElement();
		cleanup();

		// And nothing at all for a report the dashboard has not loaded yet.
		const empty = render(<StreamMetrics report={null} />);
		expect(empty.container).toBeEmptyDOMElement();
	});

	it("shows the rate, the totals and the per-stream distribution", () => {
		render(
			<StreamMetrics
				report={report({
					completions: 3,
					totalEvents: 120,
					capped: 1,
					eventsPerSecond: 12.5,
					events,
				})}
			/>
		);
		expect(screen.getByText("13")).toBeInTheDocument();
		expect(screen.getByText("120")).toBeInTheDocument();
		expect(tileCaption("events/s")).toBeInTheDocument();
		// The per-stream p50, which is the number that separates "one long
		// stream" from "many short ones" at the same rate.
		expect(screen.getByText("40")).toBeInTheDocument();
	});

	// Mutation check: put `formatCount(value, 1)` back on the tile and a slow run reads 0.0.
	it("reads a slow run's rate as <0.01 on the tile, never 0.0", () => {
		render(
			<StreamMetrics
				report={report({
					completions: 3,
					totalEvents: 120,
					capped: 1,
					eventsPerSecond: 0.004,
					events,
				})}
			/>
		);
		expect(screen.getByText("<0.01")).toBeInTheDocument();
		expect(screen.queryByText("0.0")).not.toBeInTheDocument();
	});

	it("warns when every stream was ended by a cap", () => {
		// The honest reading of a run whose totals are its own bounds: without
		// this the event count looks like a property of the target.
		render(
			<StreamMetrics
				report={report({
					completions: 4,
					totalEvents: 40,
					capped: 4,
					eventsPerSecond: 4,
					events,
				})}
			/>
		);
		expect(screen.getByText(/measure the caps, not the target/i)).toBeInTheDocument();
	});

	it("says so plainly when the server closed every stream", () => {
		render(
			<StreamMetrics
				report={report({
					completions: 4,
					totalEvents: 40,
					capped: 0,
					eventsPerSecond: 4,
					events,
				})}
			/>
		);
		expect(screen.getByText(/closed by the server - no cap was reached/i)).toBeInTheDocument();
		expect(screen.queryByText(/measure the caps/i)).not.toBeInTheDocument();
	});

	// Mutation check (#4235): drop `capsNamed` from either sentence and its case reddens; name the
	// caps without the guard and the unstated case reads "ended by a cap ()".
	it("names the caps in the every-stream-capped sentence when the report holds them", () => {
		render(
			<StreamMetrics
				report={report(
					{ completions: 4, totalEvents: 40, capped: 4, eventsPerSecond: 4, events },
					{ maxStreamDurationMs: 20_000, maxStreamEvents: 250 }
				)}
			/>
		);
		expect(
			screen.getByText(/ended by a cap \(20 s or 250 events\) rather than by the server/)
		).toBeInTheDocument();
	});

	it("names the caps in the mixed-run sentence when the report holds them", () => {
		render(
			<StreamMetrics
				report={report(
					{ completions: 10, totalEvents: 100, capped: 3, eventsPerSecond: 10, events },
					{ maxStreamDurationMs: 20_000, maxStreamEvents: 250 }
				)}
			/>
		);
		expect(
			screen.getByText(
				"3 of 10 streams were ended by a cap (20 s or 250 events); the rest were closed by the server."
			)
		).toBeInTheDocument();
	});

	it("keeps the cap sentences as they were when the report states no caps", () => {
		const capped = { completions: 4, totalEvents: 40, capped: 4, eventsPerSecond: 4, events };
		const { container, unmount } = render(<StreamMetrics report={report(capped, {})} />);
		expect(
			screen.getByText(
				"Every stream was ended by a cap rather than by the server, so these counts measure the caps, not the target. Raise them to see further."
			)
		).toBeInTheDocument();
		expect(container.textContent).not.toContain("(");
		unmount();

		render(<StreamMetrics report={report({ ...capped, completions: 10, capped: 3 })} />);
		expect(
			screen.getByText(
				"3 of 10 streams were ended by a cap; the rest were closed by the server."
			)
		).toBeInTheDocument();
	});

	it("counts a mixed run without claiming either extreme", () => {
		render(
			<StreamMetrics
				report={report({
					completions: 10,
					totalEvents: 100,
					capped: 3,
					eventsPerSecond: 10,
					events,
				})}
			/>
		);
		expect(screen.getByText(/3 of 10 streams were ended by a cap/i)).toBeInTheDocument();
	});

	describe("time to first event (issue #3234)", () => {
		const base = { completions: 4, totalEvents: 40, capped: 0, eventsPerSecond: 4, events };

		it("shows the p50, p95, p99 and max of the first event, in milliseconds", () => {
			render(
				<StreamMetrics
					report={report({
						...base,
						timeToFirstEvent: { p50: 412, p95: 655, p99: 803, max: 910, count: 4 },
					})}
				/>
			);
			const row = screen.getByText("first event").parentElement;
			expect(row).toHaveTextContent("412ms655ms803ms910ms");
		});

		it("reads a first event past a second in seconds", () => {
			render(
				<StreamMetrics
					report={report({
						...base,
						timeToFirstEvent: { p50: 1500, p95: 2000, p99: 2500, max: 3000, count: 4 },
					})}
				/>
			);
			expect(screen.getByText("first event").parentElement).toHaveTextContent(
				"1.50s2.00s2.50s3.00s"
			);
		});

		it("draws no row when the report carries none, rather than a first event of 0ms", () => {
			render(<StreamMetrics report={report(base)} />);
			expect(screen.queryByText("first event")).not.toBeInTheDocument();
			// The per-stream row is untouched.
			expect(screen.getByText("per stream")).toBeInTheDocument();
		});
	});

	describe("time to the first content marker (issue #3774)", () => {
		const base = { completions: 4, totalEvents: 40, capped: 0, eventsPerSecond: 4, events };
		const timeToFirstEvent = { p50: 2, p95: 4, p99: 5, max: 6, count: 4 };
		const timeToFirstMatch = { p50: 1204, p95: 1388, p99: 1910, max: 2480, count: 4 };

		it("shows the first match beside a near-zero first event, so the two compare", () => {
			render(
				<StreamMetrics report={report({ ...base, timeToFirstEvent, timeToFirstMatch })} />
			);
			expect(screen.getByText("first event").parentElement).toHaveTextContent(
				"2.00ms4.00ms5.00ms6.00ms"
			);
			expect(screen.getByText("first match").parentElement).toHaveTextContent(
				"1.20s1.39s1.91s2.48s"
			);
		});

		// Mutation check: draw the row unconditionally and a run with no marker
		// reads a first match of NaN.
		it("draws no row when the report carries none, and leaves the first event row alone", () => {
			render(<StreamMetrics report={report({ ...base, timeToFirstEvent })} />);
			expect(screen.queryByText("first match")).not.toBeInTheDocument();
			expect(screen.getByText("first event")).toBeInTheDocument();
		});

		it("draws the row without a first event row, since each is its own figure", () => {
			render(<StreamMetrics report={report({ ...base, timeToFirstMatch })} />);
			expect(screen.getByText("first match")).toBeInTheDocument();
			expect(screen.queryByText("first event")).not.toBeInTheDocument();
		});
	});

	describe("streams that carried an error event (issue #4077)", () => {
		const base = { completions: 3, totalEvents: 120, capped: 0, eventsPerSecond: 12.5, events };
		const line = (text: string) => screen.queryByText(text);

		// Mutation check: drop the `> 0` guard and the 0 case draws "0 of 3 streams ..."; read
		// `stream.errorEvents` for the count and the two-of-three case reads 5.
		it("says how many of the streams reported an error", () => {
			render(
				<StreamMetrics report={report({ ...base, erroredStreams: 2, errorEvents: 5 })} />
			);
			expect(line("2 of 3 streams reported an error")).toBeInTheDocument();
		});

		it("reads singular for one stream and plural for all of them", () => {
			render(
				<StreamMetrics report={report({ ...base, erroredStreams: 1, errorEvents: 1 })} />
			);
			expect(line("1 of 3 streams reported an error")).toBeInTheDocument();
			cleanup();

			render(
				<StreamMetrics report={report({ ...base, erroredStreams: 3, errorEvents: 3 })} />
			);
			expect(line("3 of 3 streams reported an error")).toBeInTheDocument();
			cleanup();

			render(
				<StreamMetrics
					report={report({ ...base, completions: 1, erroredStreams: 1, errorEvents: 1 })}
				/>
			);
			expect(line("1 of 1 stream reported an error")).toBeInTheDocument();
		});

		it("is drawn in the error text colour, above the cap line", () => {
			render(
				<StreamMetrics report={report({ ...base, erroredStreams: 2, errorEvents: 5 })} />
			);
			const errored = screen.getByText("2 of 3 streams reported an error");
			expect(errored.className).toContain("text-status-error-text");
			const cap = screen.getByText(
				"Every stream was closed by the server - no cap was reached."
			);
			expect(
				errored.compareDocumentPosition(cap) & Node.DOCUMENT_POSITION_FOLLOWING
			).toBeTruthy();
		});

		it("draws no line without the member, and none for a zero", () => {
			render(<StreamMetrics report={report(base)} />);
			expect(screen.queryByText(/reported an error/)).not.toBeInTheDocument();
			cleanup();

			render(
				<StreamMetrics report={report({ ...base, erroredStreams: 0, errorEvents: 0 })} />
			);
			expect(screen.queryByText(/reported an error/)).not.toBeInTheDocument();
		});
	});

	describe("row layout", () => {
		// jsdom has no layout, so this holds the classes that give the rows one line
		// and one column grid: the label column fits "per stream" plus its chip
		// (74px measured), and each row is its own grid, so every row must carry the
		// same template or the p50..max columns stop lining up.
		// Mutation-check: put `68px` back on one row, or drop `whitespace-nowrap`
		// from one label, and the matching case fails.
		const full = {
			completions: 4,
			totalEvents: 40,
			capped: 0,
			eventsPerSecond: 4,
			events,
			timeToFirstEvent: { p50: 412, p95: 655, p99: 803, max: 910, count: 4 },
			timeToFirstMatch: { p50: 512, p95: 755, p99: 903, max: 1010, count: 4 },
			maxEventGap: { p50: 27, p95: 34, p99: 41, max: 312, count: 4 },
			eventRate: { p50: 40, p95: 41.2, p99: 41.9, max: 42.3, count: 4 },
		};
		const LABELS = ["per stream", "first event", "first match", "max gap", "events/s"];

		const columnTemplate = (el: HTMLElement | null) =>
			el?.className.split(/\s+/).filter((c) => c.startsWith("grid-cols-")) ?? [];

		it.each(LABELS)("keeps the %s label on one line", (label) => {
			render(<StreamMetrics report={report(full)} />);
			expect(rowLabel(label).className).toContain("whitespace-nowrap");
		});

		it("gives the header and every figure row one column template, none of them 68px", () => {
			render(<StreamMetrics report={report(full)} />);
			const header = screen.getByText("p50").parentElement;
			const rows = LABELS.map((label) => rowLabel(label).parentElement);
			expect(rows).toHaveLength(5);

			const headerTemplate = columnTemplate(header);
			expect(headerTemplate).toHaveLength(1);
			for (const row of rows) {
				expect(columnTemplate(row)).toEqual(headerTemplate);
			}
			expect([header, ...rows].some((el) => el?.className.includes("68px"))).toBe(false);
		});
	});

	describe("pace of each stream (issue #3776)", () => {
		const base = { completions: 4, totalEvents: 40, capped: 0, eventsPerSecond: 4, events };
		const maxEventGap = { p50: 27, p95: 34, p99: 41, max: 312, count: 4 };
		const eventRate = { p50: 40, p95: 41.2, p99: 41.9, max: 42.3, count: 4 };
		const timeToFirstEvent = { p50: 412, p95: 655, p99: 803, max: 910, count: 4 };

		/** The events/s row's four cells, p50 to max, as drawn. */
		function rateCells(): (string | null)[] {
			const row = rowLabel("events/s").parentElement;
			return Array.from(row?.children ?? [])
				.slice(1)
				.map((cell) => cell.textContent);
		}

		it("shows the largest gap in milliseconds and the rate in events per second", () => {
			render(<StreamMetrics report={report({ ...base, maxEventGap, eventRate })} />);
			expect(screen.getByText("max gap").parentElement).toHaveTextContent(
				"27.0ms34.0ms41.0ms312ms"
			);
			expect(rateCells()).toEqual(["40", "41", "42", "42"]);
		});

		it("keeps a slow stream's measured rate off zero", () => {
			// 0.033 events/s at one decimal read "0.0", a zero for a rate the
			// engine measured. Mutation check: format the cells with `formatCount(value)`
			// and this reads 0 twice.
			const slow = { p50: 0.004, p95: 0.033, p99: 4.25, max: 12.6, count: 4 };
			render(<StreamMetrics report={report({ ...base, eventRate: slow })} />);
			expect(rateCells()).toEqual(["<0.01", "0.03", "4.25", "13"]);
		});

		it("reads a gap past a second in seconds", () => {
			render(
				<StreamMetrics
					report={report({
						...base,
						maxEventGap: { p50: 1500, p95: 2000, p99: 2500, max: 3000, count: 4 },
					})}
				/>
			);
			expect(screen.getByText("max gap").parentElement).toHaveTextContent(
				"1.50s2.00s2.50s3.00s"
			);
		});

		it("draws no gap row when the report carries none, and still draws the rate", () => {
			render(<StreamMetrics report={report({ ...base, eventRate })} />);
			expect(screen.queryByText("max gap")).not.toBeInTheDocument();
			expect(rowLabel("events/s")).toBeInTheDocument();
		});

		it("draws no rate row when the report carries none, and still draws the gap", () => {
			render(<StreamMetrics report={report({ ...base, maxEventGap })} />);
			expect(queryRowLabel("events/s")).not.toBeInTheDocument();
			expect(screen.getByText("max gap")).toBeInTheDocument();
		});

		it("draws neither pace row without them, and leaves the first event row alone", () => {
			render(<StreamMetrics report={report({ ...base, timeToFirstEvent })} />);
			expect(screen.queryByText("max gap")).not.toBeInTheDocument();
			expect(queryRowLabel("events/s")).not.toBeInTheDocument();
			expect(screen.getByText("first event")).toBeInTheDocument();
		});

		it("draws the pace rows without a first event row", () => {
			render(<StreamMetrics report={report({ ...base, maxEventGap, eventRate })} />);
			expect(screen.queryByText("first event")).not.toBeInTheDocument();
			expect(screen.getByText("max gap")).toBeInTheDocument();
			expect(rowLabel("events/s")).toBeInTheDocument();
		});
	});
});
