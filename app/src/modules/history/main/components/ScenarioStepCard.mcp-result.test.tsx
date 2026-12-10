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
 * node existed) shows the raw body alone. A body storage cut is never read as a result. A streamed
 * reply draws the engine's final response (`mcp.response`, #4234), masked as the body is, and one
 * stored without it is read by the stored request's `id`.
 *
 * Mutation checks: drop `mcp:` from the response `ScenarioStepCard` hands the viewer and the first
 * case fails; drop `bodyIncomplete:` and the truncated case fails; drop `response:` from the `mcp`
 * it hands and the final-response cases fail; drop `requestBody:` and the matching-id case fails;
 * draw `mcp.response` unmasked in `MaskedExchangeViewer` and the secret case fails.
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));

import {
	SECRET,
	scopeOf,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import { SECRET_UI_MASK } from "@/services/codegen";
import ScenarioStepCard from "./ScenarioStepCard";
import type { ScenarioStepRow } from "../scenario-steps";

afterEach(cleanup);

const TOOL_RESULT = JSON.stringify({
	jsonrpc: "2.0",
	id: 2,
	result: { isError: true, content: [{ type: "text", text: "City not found" }] },
});

interface StoredReply {
	mcp?: { response?: string; responseTruncated?: boolean };
	body?: string;
	bodyTruncated?: boolean;
	rawRequest?: string;
}

const callStep = ({
	mcp,
	body = TOOL_RESULT,
	bodyTruncated,
	rawRequest,
}: StoredReply = {}): ScenarioStepRow => ({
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
			...(rawRequest && {
				request: { method: "POST", url: "https://x.test/mcp", rawRequest },
			}),
			response: {
				headers: { "content-type": "application/json" },
				body,
				...(mcp && { mcp }),
				...(bodyTruncated && { bodyTruncated, bodySize: body.length * 4 }),
			},
		},
	},
});

function renderExpanded(row: ScenarioStepRow, wrapper?: ReturnType<typeof scopeOf>) {
	return render(
		<ScenarioStepCard
			step={row}
			showIteration={false}
			isExpanded
			onToggle={() => {}}
			runId="run_1"
		/>,
		{ wrapper }
	);
}

/** One `message` event carrying @p data. */
const message = (data: string) => `event: message\ndata: ${data}\n\n`;
const STREAM =
	message('{"jsonrpc":"2.0","method":"notifications/progress"}') + message(TOOL_RESULT);
/** The recorded frame of a call sent with @p id. */
const frameWithId = (id: number) =>
	`POST /mcp HTTP/1.1\r\nHost: x.test\r\n\r\n{"jsonrpc":"2.0","id":${id},"method":"tools/call"}`;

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

	it("draws a streamed step's final response from the trace's mcp node", () => {
		renderExpanded(callStep({ body: STREAM, mcp: { response: TOOL_RESULT } }));

		expect(screen.getByLabelText("MCP result")).toHaveTextContent("City not found");
	});

	it("reads a stream stored without the response by the stored request's id", () => {
		renderExpanded(callStep({ body: STREAM, mcp: {}, rawRequest: frameWithId(2) }));

		expect(screen.getByLabelText("MCP result")).toHaveTextContent("City not found");
	});

	it("draws no tool result from a stored stream whose response carries another id", () => {
		renderExpanded(callStep({ body: STREAM, mcp: {}, rawRequest: frameWithId(1) }));

		expect(screen.queryByLabelText("MCP result")).toBeNull();
	});

	it("hides a secret variable's value in the final response", () => {
		const response = JSON.stringify({
			jsonrpc: "2.0",
			id: 2,
			result: { content: [{ type: "text", text: `token ${SECRET}` }] },
		});
		renderExpanded(callStep({ body: STREAM, mcp: { response } }), scopeOf());

		const view = screen.getByLabelText("MCP result");
		expect(view).toHaveTextContent(`token ${SECRET_UI_MASK}`);
		expect(view.textContent).not.toContain(SECRET);
	});
});
