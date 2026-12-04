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
 * The stream card and the Compare view print one stored figure with the same digits (#4188): both
 * go through `formatRate`, so neither can keep a floor or a decimal count of its own.
 *
 * Mutation check: give the card its own rate formatter (two decimals below 10) and the p50 case
 * reads "2.50" against Compare's "2.5".
 */

import { describe, it, expect } from "vitest";
import { render as rtlRender, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { TooltipProvider } from "@/components/ui";
import type { RunReport } from "@/types";
import { formatValue } from "@/modules/history/main/components/run-comparison-format";
import { StreamMetrics } from "./StreamMetrics";

const render = (ui: ReactElement) => rtlRender(<TooltipProvider>{ui}</TooltipProvider>);

const events = { min: 1, max: 60, p50: 40, p90: 55, p95: 58, p99: 60, count: 3 };
const base = { completions: 3, totalEvents: 120, capped: 0, events };

/** The digits Compare prints for a figure, its " events/s" unit removed. */
function compareDigits(metric: string, value: number): string {
	return formatValue({ metric }, value).replace(/ events\/s$/, "");
}

describe("the stream card and Compare read one rate alike", () => {
	const cases: Array<[string, number]> = [
		["a slow median", 0.004],
		["a rate under 10", 2.5],
		["a rate past 10", 12.34],
	];

	it.each(cases)("eventRate.p50: %s", (_name, p50) => {
		const stream = {
			...base,
			eventsPerSecond: 1,
			eventRate: { p50, p95: 1, p99: 1, max: 1, count: 3 },
		};
		render(<StreamMetrics report={{ stream } as unknown as RunReport} />);
		const row = screen.getByText("events/s", { selector: "span" }).parentElement;
		expect(row?.children[1]?.textContent).toBe(compareDigits("stream.eventRate.p50", p50));
	});

	it.each(cases)("eventsPerSecond: %s", (_name, eventsPerSecond) => {
		const stream = { ...base, eventsPerSecond };
		render(<StreamMetrics report={{ stream } as unknown as RunReport} />);
		const tile = screen.getByText("events/s", { selector: "div" }).previousElementSibling;
		expect(tile?.textContent).toBe(compareDigits("stream.eventsPerSecond", eventsPerSecond));
	});

	it("prints <0.01 for a 0.004 median and 12 for a 12.34 rate on both", () => {
		expect(compareDigits("stream.eventRate.p50", 0.004)).toBe("<0.01");
		expect(compareDigits("stream.eventsPerSecond", 12.34)).toBe("12");
	});
});
