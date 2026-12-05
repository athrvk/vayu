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
 * A stored `tools/call` step draws the tool result above its raw reply when its trace carries the
 * engine's `response.mcp` node (#4038), as the request builder does: History is where a collection
 * run is read, and a step without the node (another kind of request, or a run stored before the
 * node existed) shows the raw body alone. A body storage cut is never read as a result.
 *
 * Mutation checks: drop `mcp:` from the response `ScenarioStepCard` hands the viewer and the first
 * case fails; drop `bodyIncomplete:` and the truncated case fails.
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));

import ScenarioStepCard from "./ScenarioStepCard";
import type { ScenarioStepRow } from "../scenario-steps";

afterEach(cleanup);

const TOOL_RESULT = JSON.stringify({
	jsonrpc: "2.0",
	id: 2,
	result: { isError: true, content: [{ type: "text", text: "City not found" }] },
});

interface StoredReply {
	mcp?: Record<string, never>;
	bodyTruncated?: boolean;
}

const callStep = ({ mcp, bodyTruncated }: StoredReply = {}): ScenarioStepRow => ({
	iteration: 0,
	stepIndex: 0,
	name: "tools/call get_weather",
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
			response: {
				headers: { "content-type": "application/json" },
				body: TOOL_RESULT,
				...(mcp && { mcp }),
				...(bodyTruncated && { bodyTruncated, bodySize: TOOL_RESULT.length * 4 }),
			},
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

describe("ScenarioStepCard's MCP result", () => {
	it("draws the tool result above the raw reply for a step whose trace has the mcp node", () => {
		renderExpanded(callStep({ mcp: {} }));

		const view = screen.getByLabelText("MCP result");
		expect(view).toHaveTextContent("Tool reported an error");
		expect(view).toHaveTextContent("City not found");
		expect(screen.getByTestId("code-editor")).toBeInTheDocument();
	});

	it("shows the raw reply alone for a step without the node", () => {
		renderExpanded(callStep());

		expect(screen.queryByLabelText("MCP result")).toBeNull();
		expect(screen.getByTestId("code-editor")).toBeInTheDocument();
	});

	it("says the body was truncated and draws no result for a cut MCP reply", () => {
		renderExpanded(callStep({ mcp: {}, bodyTruncated: true }));

		expect(screen.getByText("Body truncated for storage")).toBeInTheDocument();
		expect(screen.queryByLabelText("MCP result")).toBeNull();
		expect(screen.getByTestId("code-editor")).toBeInTheDocument();
	});
});
