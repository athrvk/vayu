/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * @vitest-environment jsdom
 */

/**
 * The History row's stream-error mark (#4076).
 *
 * A streaming exchange can read 200 and still have reported errors, so the status glyph says
 * nothing of it. `resultSummary.streamErrorEvents` is on a design row only; the mark and the
 * activator's name read the same words from `streamErrorsPhrase`.
 *
 * Mutation checks, each reverted: ignoring the field in the mark fails the present-mark cases;
 * dropping the name clause fails the accessible-name cases; dropping the `design` narrowing
 * fails the load-run case; a non-empty phrase for a count of 0 fails the zero cases; a fixed
 * plural fails the singular case.
 */
import { describe, it, expect } from "vitest";
import { screen } from "@testing-library/react";
import { render } from "@/test/render-with-tooltips";
import RunItem from "./RunItem";
import type { Run } from "@/types";

function designRun(resultSummary: { streamErrorEvents?: number } | undefined): Run {
	return {
		id: "run_1",
		type: "design",
		status: "completed",
		startTime: 1_750_000_000_000,
		endTime: 1_750_000_003_000,
		requestId: "req_1",
		environmentId: null,
		summary: { url: "https://api.example.test/events", method: "GET" },
		resultSummary: resultSummary && { statusCode: 200, latencyMs: 12, ...resultSummary },
	} as Run;
}

function mount(run: Run) {
	render(<RunItem run={run} onSelect={() => {}} onDelete={() => {}} isDeleting={false} />);
}

const MARK = /^The stream reported/;

describe("RunItem stream-error mark", () => {
	it.each([
		[2, "The stream reported 2 errors"],
		[1, "The stream reported 1 error"],
	])("marks a design run with %i stream error events", (count, words) => {
		mount(designRun({ streamErrorEvents: count }));
		expect(screen.getByRole("img", { name: words })).toBeInTheDocument();
	});

	it.each([
		["absent", {}],
		["zero", { streamErrorEvents: 0 }],
	])("draws no mark when the count is %s", (_label, summary) => {
		mount(designRun(summary));
		expect(screen.queryByRole("img", { name: MARK })).not.toBeInTheDocument();
	});

	it("draws no mark on a design run with no resultSummary", () => {
		mount(designRun(undefined));
		expect(screen.queryByRole("img", { name: MARK })).not.toBeInTheDocument();
	});

	it.each([
		[2, "Open Send, completed, The stream reported 2 errors, https://api.example.test/events"],
		[1, "Open Send, completed, The stream reported 1 error, https://api.example.test/events"],
	])("says %i in the activator's name, in the mark's words", (count, name) => {
		mount(designRun({ streamErrorEvents: count }));
		expect(screen.getByRole("button", { name })).toBeInTheDocument();
	});

	it.each([
		["absent", {}],
		["zero", { streamErrorEvents: 0 }],
	])("leaves the words out of the activator's name when the count is %s", (_label, summary) => {
		mount(designRun(summary));
		const activator = screen.getByRole("button", { name: /^Open / });
		expect(activator.getAttribute("aria-label")).not.toMatch(/stream/i);
	});

	// The field is typed on the design member only; a load row that somehow carried it is not
	// marked, so a mark can never say what the load row's own error rate already does.
	it("does not mark a load run that carries the member", () => {
		const load = {
			...designRun(undefined),
			type: "load",
			resultSummary: { rps: 10, streamErrorEvents: 3 },
		} as unknown as Run;
		mount(load);
		expect(screen.queryByRole("img", { name: MARK })).not.toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: /^Open Load test/ }).getAttribute("aria-label")
		).not.toMatch(/stream/i);
	});
});
