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
 * The live panel's events/sec tile reads by the rate rule (#4188), so it agrees with the chart's
 * tooltip beneath it and with the finished card.
 *
 * Mutation check: put `formatCount(events_per_second, 1)` back on the tile and the cases read
 * "12.3" and "0.0".
 */

import { describe, it, expect } from "vitest";
import { render as rtlRender, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { TooltipProvider } from "@/components/ui";
import LiveStreamPanel from "./LiveStreamPanel";

const render = (ui: ReactElement) => rtlRender(<TooltipProvider>{ui}</TooltipProvider>);

function renderPanel(events_per_second: number) {
	// One frame draws no chart (it needs two buckets), so the panel is its tiles.
	render(
		<LiveStreamPanel
			metrics={{ stream_events: 120, events_per_second, streams_open: 2 }}
			history={[]}
		/>
	);
}

/** The tile's figure: the caption's sibling above it. */
const tileValue = () => screen.getByText("events/sec").previousElementSibling?.textContent;

describe("LiveStreamPanel events/sec tile", () => {
	it("reads a rate past 10 as whole events", () => {
		renderPanel(12.34);
		expect(tileValue()).toBe("12");
	});

	it("reads a measured rate under 0.01 as <0.01, never 0.0", () => {
		renderPanel(0.004);
		expect(tileValue()).toBe("<0.01");
	});
});
