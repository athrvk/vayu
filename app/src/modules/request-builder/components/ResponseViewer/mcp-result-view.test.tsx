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
 * The MCP result view where the request builder mounts it (#3841): the Body
 * tab shows it above the raw reply for a reply carrying the engine's `mcp` node
 * and for no other, whatever the draft's body type says (#4038), and the raw
 * reply stays in its own pane beneath it. The reading and the drawing are
 * `mcp-result.test.ts` and `McpResultView.test.tsx`.
 *
 * A streamed reply draws the engine's final response (`mcp.response`, #4234)
 * under a capped body, and one without it is read by the `id` of the request
 * the recorded frame sent, never past a frame storage cut.
 *
 * Mutation checks: key the mount on `request.bodyMode` again and the cases that
 * switch the draft's body type after a Send fail; drop `response=` from
 * `ShownMcpResult` and the final-response case fails; drop `requestBody=` and
 * the matching-id case fails; read `mcp.response` whatever `responseTruncated`
 * says and the cut-response case fails.
 */

import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ResponseState } from "../../types";

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: () => <div data-testid="code-editor" />,
}));

let response: ResponseState | null = null;
let bodyMode = "mcp";
vi.mock("../../context", () => ({
	useRequestBuilderContext: () => ({
		response,
		isExecuting: false,
		request: { id: null, bodyMode },
	}),
}));

const { default: ResponseViewer } = await import("./index");

const BODY = JSON.stringify({
	jsonrpc: "2.0",
	id: 1,
	result: { isError: true, content: [{ type: "text", text: "City not found" }] },
});

const MCP_REPLY: Partial<ResponseState> = { mcp: {} };

function shown(overrides: Partial<ResponseState>): ResponseState {
	return {
		status: 200,
		statusText: "OK",
		headers: { "content-type": "application/json" },
		body: BODY,
		size: BODY.length,
		time: 12,
		...overrides,
	};
}

function show(mode: string, overrides: Partial<ResponseState> = {}) {
	bodyMode = mode;
	response = shown(overrides);
	return render(
		<TooltipProvider>
			<ResponseViewer />
		</TooltipProvider>
	);
}

describe("MCP result view in the response Body tab", () => {
	it("draws the result above the raw reply for a reply carrying the mcp node", () => {
		show("mcp", MCP_REPLY);

		const view = screen.getByLabelText("MCP result");
		expect(view).toHaveTextContent("Tool reported an error");
		expect(view).toHaveTextContent("City not found");
		// The raw reply keeps its own pane after the view.
		const raw = screen.getByTestId("code-editor");
		expect(view.compareDocumentPosition(raw) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(view.contains(raw)).toBe(false);
	});

	it.each(["none", "json", "raw", "graphql"])(
		"draws no result view for a reply without the node, whatever a %s draft says",
		(mode) => {
			show(mode);

			expect(screen.queryByLabelText("MCP result")).toBeNull();
			expect(screen.getByTestId("code-editor")).toBeInTheDocument();
		}
	);

	it("draws no result view for a reply without the node under an mcp draft", () => {
		show("mcp");

		expect(screen.queryByLabelText("MCP result")).toBeNull();
	});

	it("keeps the view when the draft's body type changes after a Send in MCP mode", () => {
		const { rerender } = show("mcp", MCP_REPLY);
		expect(screen.getByLabelText("MCP result")).toBeInTheDocument();

		bodyMode = "json";
		rerender(
			<TooltipProvider>
				<ResponseViewer />
			</TooltipProvider>
		);

		expect(screen.getByLabelText("MCP result")).toHaveTextContent("City not found");
	});

	it("does not draw a view for a non-MCP reply when the draft switches to MCP", () => {
		const { rerender } = show("json");

		bodyMode = "mcp";
		rerender(
			<TooltipProvider>
				<ResponseViewer />
			</TooltipProvider>
		);

		expect(screen.queryByLabelText("MCP result")).toBeNull();
	});

	it("draws no result view for an mcp reply the engine capped", () => {
		show("mcp", { ...MCP_REPLY, bodyCapped: true });

		expect(screen.queryByLabelText("MCP result")).toBeNull();
		expect(screen.getByTestId("code-editor")).toBeInTheDocument();
	});

	it("draws no result view for an mcp reply storage truncated", () => {
		show("mcp", { ...MCP_REPLY, bodyTruncated: true });

		expect(screen.queryByLabelText("MCP result")).toBeNull();
		expect(screen.getByTestId("code-editor")).toBeInTheDocument();
	});

	describe("a streamed reply", () => {
		const progress =
			'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n';
		const STREAM = `${progress}event: message\ndata: ${BODY}\n\n`;
		const STREAMED: Partial<ResponseState> = {
			headers: { "content-type": "text/event-stream" },
			body: STREAM,
		};
		const frameWithId = (id: number) =>
			`POST /mcp HTTP/1.1\r\nHost: x.test\r\n\r\n{"jsonrpc":"2.0","id":${id},"method":"tools/call"}`;

		it("draws the engine's final response under a body the engine capped", () => {
			show("mcp", { ...STREAMED, body: progress, bodyCapped: true, mcp: { response: BODY } });

			expect(screen.getByLabelText("MCP result")).toHaveTextContent("City not found");
		});

		it("reads a stream with no final response by the id the frame sent", () => {
			show("mcp", { ...STREAMED, mcp: {}, rawRequest: frameWithId(1) });

			expect(screen.getByLabelText("MCP result")).toHaveTextContent("City not found");
		});

		it("draws no result from a stream whose response carries another id", () => {
			show("mcp", { ...STREAMED, mcp: {}, rawRequest: frameWithId(2) });

			expect(screen.queryByLabelText("MCP result")).toBeNull();
		});

		it("reads no id from a frame storage cut", () => {
			show("mcp", {
				...STREAMED,
				mcp: {},
				rawRequest: frameWithId(1),
				rawRequestTruncated: true,
			});

			expect(screen.queryByLabelText("MCP result")).toBeNull();
		});

		it("draws no cut final response, reading the body in its place", () => {
			const cut = { response: BODY.slice(0, 20), responseTruncated: true };
			show("mcp", { ...STREAMED, mcp: cut, rawRequest: frameWithId(1) });

			expect(screen.getByLabelText("MCP result")).toHaveTextContent("City not found");
		});
	});
});
