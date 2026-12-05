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
 * The viewer draws an MCP tool result above the raw body when the response says it is MCP
 * (`ResponseData.mcp`, #4038), from the body alone: a caller that does not flag the reply gets the
 * raw body as before, and a body the caller marks incomplete is never read as a result.
 *
 * Mutation checks: drop the `McpResultView` branch and the flagged case fails; read the flag as
 * always true and the unflagged case fails; drop `incomplete={response.bodyIncomplete}` and the
 * incomplete case fails.
 */

import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));

import UnifiedResponseViewer from "./UnifiedResponseViewer";
import type { ResponseData } from "./types";

const BODY = JSON.stringify({
	jsonrpc: "2.0",
	id: 1,
	result: { isError: true, content: [{ type: "text", text: "City not found" }] },
});

const response = (overrides: Partial<ResponseData> = {}): ResponseData => ({
	body: BODY,
	headers: { "content-type": "application/json" },
	...overrides,
});

describe("UnifiedResponseViewer's MCP result", () => {
	it("draws the tool result above the raw body for a reply flagged MCP", () => {
		render(<UnifiedResponseViewer response={response({ mcp: true })} />);

		const view = screen.getByLabelText("MCP result");
		expect(view).toHaveTextContent("Tool reported an error");
		expect(view).toHaveTextContent("City not found");
		const raw = screen.getByTestId("code-editor");
		expect(view.compareDocumentPosition(raw) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(view.contains(raw)).toBe(false);
	});

	it("shares the panel with the raw body instead of adding a second scroller", () => {
		render(<UnifiedResponseViewer response={response({ mcp: true })} />);

		const panel = screen.getByRole("tabpanel");
		const column = screen.getByLabelText("MCP result").parentElement;
		expect(panel.className).toContain("h-[500px]");
		expect(column?.parentElement).toBe(panel);
		expect(column?.className).toContain("flex-col");
		expect(column?.className).toContain("h-full");
		expect(column?.className).not.toContain("overflow");
	});

	it("shows the raw body alone for the same body without the flag", () => {
		render(<UnifiedResponseViewer response={response()} />);

		expect(screen.queryByLabelText("MCP result")).toBeNull();
		expect(screen.getByTestId("code-editor")).toBeInTheDocument();
	});

	it("shows the raw body alone for a flagged reply whose body is incomplete", () => {
		render(<UnifiedResponseViewer response={response({ mcp: true, bodyIncomplete: true })} />);

		expect(screen.queryByLabelText("MCP result")).toBeNull();
		expect(screen.getByTestId("code-editor")).toBeInTheDocument();
	});

	it("shows the empty body state, not a result view, for a flagged reply with no body", () => {
		render(<UnifiedResponseViewer response={response({ mcp: true, body: "" })} />);

		expect(screen.queryByLabelText("MCP result")).toBeNull();
		expect(screen.getByText("No response body")).toBeInTheDocument();
	});
});
