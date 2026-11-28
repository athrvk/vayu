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
 * A stored step's `assert.snapshot` row says how many list pages the step read (#3824): the
 * trace's `response.mcp.pages` reaches the element list inside the expansion, as the response
 * pane's does.
 *
 * Mutation-check: drop `listPages={response.mcp?.pages}` from `ScenarioStepCard.tsx` and the first
 * case fails.
 */

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import ScenarioStepCard from "./ScenarioStepCard";
import type { ScenarioStepRow } from "../scenario-steps";

afterEach(cleanup);

/** A stored row whose trace holds one `assert.snapshot` outcome and, optionally, an `mcp` node. */
const snapshotStep = (mcp?: { pages: number }): ScenarioStepRow => ({
	iteration: 0,
	stepIndex: 0,
	name: "List tools",
	outcome: "passed",
	statusCode: 200,
	latencyMs: 12,
	result: {
		timestamp: 1_700_000_000_000,
		statusCode: 200,
		latencyMs: 12,
		trace: {
			iteration: 0,
			stepIndex: 0,
			response: { headers: {}, body: "{}", ...(mcp && { mcp }) },
			elements: [{ id: "snap", kind: "assert.snapshot", outcome: "ok" }],
		},
	},
});

function renderExpanded(row: ScenarioStepRow) {
	return render(
		<ScenarioStepCard
			step={row}
			showIteration={false}
			isExpanded
			onToggle={() => {}}
			runId="run_1"
		/>
	);
}

describe("ScenarioStepCard's snapshot row", () => {
	it("says how many list pages the stored reply's mcp node counted", () => {
		renderExpanded(snapshotStep({ pages: 3 }));

		expect(screen.getByText("· 3 pages")).toBeTruthy();
	});

	it("says nothing about pages for a trace that carries no count", () => {
		renderExpanded(snapshotStep());

		expect(screen.getByText("assert.snapshot")).toBeTruthy();
		expect(screen.queryByText(/pages/)).toBeNull();
	});
});
