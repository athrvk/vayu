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
 * A load run's captured sample draws the tool result above its raw reply when the sample's trace
 * carries the engine's flat `mcp` node (#4129), as a collection run's step does
 * (`ScenarioStepCard.mcp-result.test.tsx`). The node rides the trace, not the captured row, which
 * `GET /runs/:id/samples` joins by result id. A sample without the node (another kind of request,
 * or a run stored without it) shows the raw body alone, and a
 * body storage cut is never read as a result. A load sample keeps no request and no final
 * response (#4234), so a streamed reply is matched against the request `id` the engine recorded on
 * the node (`mcp.id`), by the engine's rule: a response under another `id`, or a sample stored with
 * none, draws no result.
 *
 * Mutation checks: drop `mcp:` from the response `SampleRequestCard` hands the viewer and the first
 * case fails; drop `bodyIncomplete:` and the truncated case fails; hand `{}` in place of
 * `recordedRequestId` and the matching streamed case fails.
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import { screen, cleanup } from "@testing-library/react";
import { render } from "@/test/render-with-tooltips";

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));

import SampleRequestCard from "./SampleRequestCard";
import type { SampleResult } from "../../types";
import type { McpReplyNode, RunSample } from "@/types/domain";

afterEach(cleanup);

const TOOL_RESULT = JSON.stringify({
	jsonrpc: "2.0",
	id: 2,
	result: { isError: true, content: [{ type: "text", text: "City not found" }] },
});

const STREAMED_RESULT = `event: message\ndata: ${TOOL_RESULT}\n\n`;

interface StoredSample {
	mcp?: McpReplyNode;
	body?: string;
	bodyTruncated?: boolean;
}

function renderExpanded({ mcp, body = TOOL_RESULT, bodyTruncated }: StoredSample = {}) {
	const sample: SampleResult = {
		id: 7,
		timestamp: 1_700_000_000_000,
		statusCode: 200,
		latencyMs: 12,
		trace: mcp ? { mcp } : {},
	};
	const captured: RunSample = {
		resultId: 7,
		response: {
			headers: { "content-type": "application/json" },
			body,
			bodyBytes: body.length * (bodyTruncated ? 4 : 1),
			...(bodyTruncated && { bodyTruncated }),
		},
	};
	return render(
		<SampleRequestCard
			sample={sample}
			index={0}
			isExpanded
			onToggle={() => {}}
			captured={captured}
		/>
	);
}

describe("SampleRequestCard's MCP result", () => {
	it("draws the tool result above the raw reply for a sample whose trace has the mcp node", () => {
		renderExpanded({ mcp: {} });

		const view = screen.getByLabelText("MCP result");
		expect(view).toHaveTextContent("Tool reported an error");
		expect(view).toHaveTextContent("City not found");
		const raw = screen.getByTestId("code-editor");
		expect(raw).toHaveTextContent("jsonrpc");
		expect(view.compareDocumentPosition(raw) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it("shows the raw reply alone for a sample without the node", () => {
		renderExpanded();

		expect(screen.queryByLabelText("MCP result")).toBeNull();
		expect(screen.getByTestId("code-editor")).toBeInTheDocument();
	});

	it("says the capture was truncated and draws no result for a cut MCP reply", () => {
		renderExpanded({ mcp: {}, bodyTruncated: true });

		expect(screen.getByText("Body truncated")).toBeInTheDocument();
		expect(screen.queryByLabelText("MCP result")).toBeNull();
		expect(screen.getByTestId("code-editor")).toBeInTheDocument();
	});

	it("draws a streamed sample's result when it answers the id the node recorded", () => {
		renderExpanded({ mcp: { id: 2 }, body: STREAMED_RESULT });

		expect(screen.getByLabelText("MCP result")).toHaveTextContent("City not found");
	});

	it.each<[string, McpReplyNode]>([
		["another id", { id: 3 }],
		["the id as a string", { id: "2" }],
		["no recorded id", {}],
	])("draws no result from a streamed sample whose node has %s", (_label, mcp) => {
		renderExpanded({ mcp, body: STREAMED_RESULT });

		expect(screen.queryByLabelText("MCP result")).toBeNull();
		expect(screen.getByTestId("code-editor")).toBeInTheDocument();
	});
});
