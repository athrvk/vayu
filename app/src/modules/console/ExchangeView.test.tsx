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
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ConsoleExchange } from "@/stores/console-store";
import { ExchangeView } from "./ExchangeView";
import { bodyJson, section } from "./exchange-bands.testkit";

vi.mock("@/components/ui/code-editor", () => ({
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
