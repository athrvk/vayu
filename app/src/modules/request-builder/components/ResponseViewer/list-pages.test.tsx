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
 * The response pane hands the reply's `mcp.pages` to the Tests tab's element list (#3824), so an
 * `assert.snapshot` row says it read a paged list. `ElementOutcomes.test.tsx` pins the row; this
 * pins the wire from `ResponseState.mcp` to it.
 *
 * Mutation-check: drop `listPages={shown.mcp?.pages}` from `index.tsx` and the first case fails.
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

const snapshotReply = (mcp?: ResponseState["mcp"]): ResponseState => ({
	status: 200,
	statusText: "OK",
	headers: { "content-type": "application/json" },
	body: "{}",
	bodyRaw: "{}",
	size: 2,
	time: 10,
	elements: [{ id: "snap", kind: "assert.snapshot", outcome: "ok" }],
	...(mcp && { mcp }),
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

describe("the Tests tab's snapshot row", () => {
	it("says how many list pages the reply's mcp node counted", () => {
		state.response = snapshotReply({ pages: 3 });
		openTestsTab();

		expect(screen.getByText("· 3 pages")).toBeInTheDocument();
	});

	it("says nothing about pages for a reply that carries no count", () => {
		state.response = snapshotReply();
		openTestsTab();

		expect(screen.getByText("assert.snapshot")).toBeInTheDocument();
		expect(screen.queryByText(/pages/)).toBeNull();
	});
});
