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
 * A failed assert element on the Tests tab (issue #4028).
 *
 * The engine lists the verdict twice: in `testResults` (the count every chip
 * reads) and as the element's own `elements` outcome. Drawing both put the same
 * message on screen twice; the Elements row is the one that stays, because it
 * also names the element and the level it came from.
 */

import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import type { ResponseState } from "../../types";
import ResponseViewer from "./index";

// Monaco does not run under jsdom; the body panel is not what this asserts on.
vi.mock("@/components/ui", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/ui")>()),
	CodeEditor: ({ value }: { value?: string }) => <div data-testid="body-content">{value}</div>,
}));

const state: { response: ResponseState | null; isExecuting: boolean; request: { id: null } } = {
	response: null,
	isExecuting: false,
	request: { id: null },
};
vi.mock("../../context", () => ({
	useRequestBuilderContext: () => state,
}));

const MESSAGE = "expected 404 to equal 200";

const response = (overrides: Partial<ResponseState> = {}): ResponseState => ({
	status: 404,
	statusText: "Not Found",
	headers: { "content-type": "application/json" },
	body: "{}",
	bodyRaw: "{}",
	size: 2,
	time: 10,
	...overrides,
});

function openTestsTab() {
	render(
		<TooltipProvider>
			<ResponseViewer />
		</TooltipProvider>
	);
	// Radix selects on pointer-down, which a jsdom `click` never produces.
	const trigger = screen.getByRole("tab", { name: /tests/i });
	trigger.focus();
	fireEvent.mouseDown(trigger);
}

describe("the Tests tab with an assert element and no script", () => {
	it("shows the failure message once, on the Elements row", () => {
		state.response = response({
			testResults: [
				{ name: "assert.status", passed: false, error: MESSAGE, source: "element" },
			],
			elements: [
				{
					id: "a1",
					kind: "assert.status",
					name: "status is 200",
					outcome: "failed",
					message: MESSAGE,
					origin: { kind: "collection", id: "c1", name: "Root" },
				},
			],
		});
		openTestsTab();

		expect(screen.getAllByText(MESSAGE)).toHaveLength(1);
		// The row that stays is the one that says which element and which level.
		expect(screen.getByText("status is 200")).toBeInTheDocument();
		expect(screen.getByText('from "Root"')).toBeInTheDocument();
		// The summary still totals the verdict, and no script heading is drawn.
		expect(screen.getByText("failed", { exact: false, selector: "p" })).toBeInTheDocument();
		expect(screen.queryByText("Post-request script")).toBeNull();
	});

	it("shows a required extractor's miss once", () => {
		const why = "no match for '$.data.token'";
		state.response = response({
			testResults: [{ name: "extract token", passed: false, error: why, source: "element" }],
			elements: [
				{
					id: "x1",
					kind: "extract.jsonpath",
					outcome: "missing",
					required: true,
					message: why,
				},
			],
		});
		openTestsTab();

		expect(screen.getAllByText(why)).toHaveLength(1);
		expect(screen.getByText("missing (required)")).toBeInTheDocument();
	});
});
