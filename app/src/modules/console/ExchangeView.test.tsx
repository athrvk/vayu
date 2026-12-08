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
 * A Console row's expansion (#4115): one short stack of both header lists and both bodies in a card
 * that declares its surface, with no tab strip, no 500px panel and no height cap of its own, so a
 * 240px panel scrolls the list and nothing inside it. `ConsoleTab.test.tsx` holds what the rows
 * hand it (masking, the run's Open run); this file holds the stack's shape.
 *
 * Mutation checks: drop either `CompactHeadersViewer` from `ExchangeView` and "draws both header
 * lists and both bodies, in the order they were sent and answered" fails; drop the request body's
 * `BodyBand` and the same case and "draws no request body for a bodyless request" fail; swap the
 * stack for a tabbed viewer and "has no tab strip" fails; put a height cap back on the card and
 * "caps no height" fails; drop the `omitted` branch of `AbsentResponseBody` and "says an unkept
 * body is not kept" fails.
 *
 * Mutation checks for an MCP reply (#4129): drop `McpResult` from the stack and the cases that draw
 * the result fail; drop `exchange.responseBodyPartial` from `McpResult`'s `incomplete` and the
 * partial case fails, `responseBody?.cut` and the cut case fails; drop the `mcp` spread from
 * `maskedExchange` and the cases driven through the builder fail; drop the box's `max-h-64` and
 * "bounds the result in a box that scrolls" fails. For a streamed reply (#4234): drop `response=`
 * from `McpResult` and the final-response cases fail, read it whatever the ring's cut says and the
 * cut-response case fails; pass `requestBody` whatever `requestBodyPartial` or the ring's cut says
 * and the partial-request cases fail.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ConsoleExchange, ConsoleSendRow } from "@/stores/console-store";
import type { ResponseState } from "@/modules/request-builder/types";
import { ExchangeView } from "./ExchangeView";
import { sendConsoleRows } from "./console-rows";
import { bodyJson, section } from "./exchange-bands.testkit";

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <pre data-testid="code-editor">{value}</pre>,
}));

afterEach(cleanup);

const exchange = (overrides: Partial<ConsoleExchange> = {}): ConsoleExchange => ({
	requestHeaders: { Accept: "application/json", "Content-Type": "application/json" },
	requestBody: { text: '{"sku":"a-1"}' },
	responseHeaders: { "content-type": "application/json", "x-served-by": "edge-3" },
	responseBody: { text: '{"id":7}' },
	...overrides,
});

/** True when @p later follows @p earlier in document order. */
const follows = (earlier: Element, later: Element) =>
	Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("a Console row's expansion", () => {
	it("has no tab strip", () => {
		render(<ExchangeView exchange={exchange()} />);
		expect(screen.queryByRole("tablist")).toBeNull();
		expect(screen.queryByRole("tabpanel")).toBeNull();
	});

	it("draws both header lists and both bodies, in the order they were sent and answered", () => {
		const hops = [
			{ status: 302, statusText: "Found", headerLines: [], url: "https://hop.test/" },
		];
		render(<ExchangeView exchange={exchange({ redirects: hops })} />);

		const stack = [
			section("Request headers"),
			section("Request body"),
			section("Redirects"),
			section("Response headers"),
			section("Response body"),
		];
		stack.slice(1).forEach((next, i) => expect(follows(stack[i], next)).toBe(true));
		expect(section("Request headers")).toHaveTextContent("Accept:");
		expect(section("Response headers")).toHaveTextContent("x-served-by:");
		expect(bodyJson("Request body")).toEqual({ sku: "a-1" });
		expect(bodyJson("Response body")).toEqual({ id: 7 });
	});

	it("declares the surface its rules read on and caps no height", () => {
		const { container } = render(<ExchangeView exchange={exchange()} />);
		const card = container.firstElementChild as HTMLElement;

		expect(card).toHaveClass("surface-card", "shadow-none");
		expect(container.querySelector('[class*="max-h-"]')).toBeNull();
		expect(container.querySelector('[class*="h-[500px]"]')).toBeNull();
	});

	it("draws no request body for a bodyless request, and no list for a headerless side", () => {
		render(
			<ExchangeView
				exchange={exchange({
					requestBody: undefined,
					requestHeaders: {},
					responseBody: undefined,
				})}
			/>
		);
		expect(screen.queryByText("Request body")).toBeNull();
		expect(screen.queryByText("Request headers")).toBeNull();
		expect(screen.getByText("Response headers")).toBeInTheDocument();
	});

	it("draws a base64 response body from its bytes", () => {
		render(
			<ExchangeView
				exchange={exchange({
					responseHeaders: { "content-type": "application/json" },
					responseBody: { text: btoa('{"decoded":true}'), base64: true },
				})}
			/>
		);
		expect(bodyJson("Response body")).toEqual({ decoded: true });
	});

	describe("a response body the console does not draw", () => {
		const unkept = (runId?: string) =>
			render(
				<ExchangeView
					runId={runId}
					exchange={exchange({
						responseHeaders: { "content-type": "image/png" },
						responseBody: { text: "", omitted: { reason: "binary", bytes: 70 } },
					})}
				/>
			);

		it("says an unkept body is not kept, under the body's own title", () => {
			unkept();
			expect(section("Response body")).toHaveTextContent(
				"The console does not keep a binary body (70 B)."
			);
			expect(screen.queryByText("No response body")).toBeNull();
			expect(screen.queryByText(/Open the run/)).toBeNull();
		});

		it("points at the run when the row has one", () => {
			unkept("run_42");
			expect(section("Response body")).toHaveTextContent("Open the run to see it.");
		});

		it("says an empty body is empty", () => {
			render(<ExchangeView exchange={exchange({ responseBody: { text: "" } })} />);
			expect(section("Response body")).toHaveTextContent("No response body");
			expect(screen.queryByText(/does not keep/)).toBeNull();
		});
	});

	it("says which bodies the ring cut, above the stack", () => {
		render(
			<ExchangeView
				exchange={exchange({
					requestBody: { text: "{}", cut: true },
					responseBody: { text: "{}", cut: true },
				})}
			/>
		);
		const notice = screen.getByText(/The console kept the first/);
		expect(notice).toHaveTextContent("of the request and response bodies.");
		expect(follows(notice, section("Request headers"))).toBe(true);
	});
});

describe("an MCP reply in a Console row's expansion (#4129)", () => {
	const TOOL_RESULT = JSON.stringify({
		jsonrpc: "2.0",
		id: 2,
		result: { isError: true, content: [{ type: "text", text: "City not found" }] },
	});
	const mcpExchange = (overrides: Partial<ConsoleExchange> = {}) =>
		exchange({ mcp: {}, responseBody: { text: TOOL_RESULT }, ...overrides });

	const resultView = () => screen.getByLabelText("MCP result");

	it("draws the tool result above the response body band", () => {
		render(<ExchangeView exchange={mcpExchange()} />);

		expect(resultView()).toHaveTextContent("Tool reported an error");
		expect(resultView()).toHaveTextContent("City not found");
		expect(follows(section("Response headers"), resultView())).toBe(true);
		expect(follows(resultView(), section("Response body"))).toBe(true);
		expect(bodyJson("Response body")).toEqual(JSON.parse(TOOL_RESULT));
	});

	it("bounds the result in a box that scrolls, leaving the view's own class alone", () => {
		render(<ExchangeView exchange={mcpExchange()} />);

		const box = resultView().parentElement;
		expect(box).toHaveClass("max-h-64", "overflow-auto");
		expect(resultView()).toHaveClass("shrink-0", "max-h-[50%]", "overflow-auto");
	});

	it("draws the response body band alone for an exchange not flagged as MCP", () => {
		render(<ExchangeView exchange={mcpExchange({ mcp: undefined })} />);

		expect(screen.queryByLabelText("MCP result")).toBeNull();
		expect(bodyJson("Response body")).toEqual(JSON.parse(TOOL_RESULT));
	});

	it.each([
		["the ring cut", { responseBody: { text: TOOL_RESULT, cut: true as const } }],
		["the engine capped or storage truncated", { responseBodyPartial: true as const }],
	])("draws the band alone for a body %s", (_who, overrides) => {
		render(<ExchangeView exchange={mcpExchange(overrides)} />);

		expect(screen.queryByLabelText("MCP result")).toBeNull();
		expect(section("Response body")).toBeInTheDocument();
	});

	it("draws no empty box for a reply that is no tool result", () => {
		const { container } = render(
			<ExchangeView exchange={mcpExchange({ responseBody: { text: "not json" } })} />
		);

		expect(screen.queryByLabelText("MCP result")).toBeNull();
		const box = container.querySelector(".max-h-64");
		expect(box).toBeEmptyDOMElement();
		expect(box).toHaveClass("empty:hidden");
	});

	describe("a streamed reply (#4234)", () => {
		const STREAM = `event: message\ndata: ${TOOL_RESULT}\n\n`;
		const sentWithId = (id: number) => ({
			text: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call" }),
		});
		const streamed = (overrides: Partial<ConsoleExchange> = {}) =>
			mcpExchange({ responseBody: { text: STREAM }, ...overrides });

		it("draws the final response the row kept", () => {
			render(
				<ExchangeView exchange={streamed({ mcp: { response: { text: TOOL_RESULT } } })} />
			);

			expect(resultView()).toHaveTextContent("City not found");
		});

		it("draws no final response the ring cut", () => {
			const cut = { text: TOOL_RESULT, cut: true as const };
			render(<ExchangeView exchange={streamed({ mcp: { response: cut } })} />);

			expect(screen.queryByLabelText("MCP result")).toBeNull();
		});

		it("reads the stream by the request body's id, and draws nothing for another", () => {
			const { unmount } = render(
				<ExchangeView exchange={streamed({ requestBody: sentWithId(2) })} />
			);
			expect(resultView()).toHaveTextContent("City not found");
			unmount();

			render(<ExchangeView exchange={streamed({ requestBody: sentWithId(1) })} />);
			expect(screen.queryByLabelText("MCP result")).toBeNull();
		});

		it.each([
			["storage cut", { requestBody: sentWithId(2), requestBodyPartial: true as const }],
			["the ring cut", { requestBody: { ...sentWithId(2), cut: true as const } }],
		])("reads no id from a request body %s", (_who, overrides) => {
			render(<ExchangeView exchange={streamed(overrides)} />);

			expect(screen.queryByLabelText("MCP result")).toBeNull();
		});
	});

	describe("as the Console's builder hands it over", () => {
		const reply = (overrides: Partial<ResponseState> = {}): ResponseState => ({
			status: 200,
			statusText: "OK",
			headers: { "content-type": "application/json" },
			body: TOOL_RESULT,
			bodyRaw: TOOL_RESULT,
			size: TOOL_RESULT.length,
			time: 12,
			...overrides,
		});
		const rowExchange = (response: ResponseState): ConsoleExchange =>
			(
				sendConsoleRows({
					method: "POST",
					url: "https://mcp.test/",
					response,
					secrets: [],
				})[0] as ConsoleSendRow
			).exchange;

		it("draws the result for a reply carrying the mcp node", () => {
			render(<ExchangeView exchange={rowExchange(reply({ mcp: {} }))} />);

			expect(resultView()).toHaveTextContent("City not found");
		});

		it("draws none for a reply without it", () => {
			render(<ExchangeView exchange={rowExchange(reply())} />);

			expect(screen.queryByLabelText("MCP result")).toBeNull();
		});

		it.each([["bodyCapped"], ["bodyTruncated"]] as const)(
			"draws none for a reply whose %s is set",
			(flag) => {
				render(<ExchangeView exchange={rowExchange(reply({ mcp: {}, [flag]: true }))} />);

				expect(screen.queryByLabelText("MCP result")).toBeNull();
				expect(section("Response body")).toBeInTheDocument();
			}
		);

		it("draws a streamed reply's final response with a secret's value masked", () => {
			const secretReply = TOOL_RESULT.replace("City not found", "key s3cr3t-9");
			const stream = `event: message\ndata: ${secretReply}\n\n`;
			const row = sendConsoleRows({
				method: "POST",
				url: "https://mcp.test/",
				response: reply({ body: stream, bodyRaw: stream, mcp: { response: secretReply } }),
				secrets: ["s3cr3t-9"],
			})[0] as ConsoleSendRow;
			render(<ExchangeView exchange={row.exchange} />);

			expect(resultView()).toHaveTextContent("key <redacted>");
			expect(resultView().textContent).not.toContain("s3cr3t-9");
		});
	});
});
