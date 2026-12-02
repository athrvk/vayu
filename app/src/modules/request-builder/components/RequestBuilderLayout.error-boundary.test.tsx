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
 * A render error in one request pane is caught at that pane: the URL bar and the other pane stay
 * mounted, which is what keeps the draft's state out of the crash's reach.
 *
 * Mutation check: remove the `ErrorBoundary` around `RequestTabs` (or `ResponseViewer`) in the
 * layout and the matching case fails with the uncaught render error; drop a boundary's `resetKey`
 * and the case that switches the request keeps the fallback.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import RequestBuilderLayout from "./RequestBuilderLayout";

/** Which pane the stubs throw from; set per case. */
const crash = { editor: false, response: false };

/** The request the context reports; changed by a case to show another request taking over. */
const current = { id: "r1" };

vi.mock("../context", () => ({
	useRequestBuilderContext: () => ({
		request: { id: current.id, url: "https://example.com" },
		isExecuting: false,
		isStreaming: false,
		executeRequest: vi.fn(),
		startLoadTest: vi.fn(),
		canStartLoadTest: true,
	}),
}));
vi.mock("./useRequestCrumbs", () => ({
	useRequestCrumbs: () => [{ id: "request", label: "List pets" }],
}));
vi.mock("./UrlBar", () => ({ default: () => <div data-testid="url-bar" /> }));
vi.mock("./ExternalChangeNotice", () => ({ default: () => null }));
vi.mock("./ResponseAnnouncer", () => ({ default: () => null }));
vi.mock("./RequestTabs", () => ({
	default: () => {
		if (crash.editor) throw new Error("body tab exploded");
		return <div data-testid="request-tabs" />;
	},
}));
vi.mock("./ResponseViewer", () => ({
	default: () => {
		if (crash.response) throw new Error("response exploded");
		return <div data-testid="response-viewer" />;
	},
}));

beforeEach(() => {
	crash.editor = false;
	crash.response = false;
	current.id = "r1";
	// React reports the thrown render to the console; the cases assert on the boundary instead.
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("the request builder's pane boundaries", () => {
	it("keeps the URL bar and the response pane when the request editor throws", () => {
		crash.editor = true;
		render(<RequestBuilderLayout />);

		expect(screen.getByText("Couldn't render the request editor")).toBeInTheDocument();
		expect(screen.getByText("body tab exploded")).toBeInTheDocument();
		expect(screen.getByTestId("url-bar")).toBeInTheDocument();
		expect(screen.getByTestId("response-viewer")).toBeInTheDocument();
	});

	it("keeps the URL bar and the request editor when the response pane throws", () => {
		crash.response = true;
		render(<RequestBuilderLayout />);

		expect(screen.getByText("Couldn't render the response")).toBeInTheDocument();
		expect(screen.getByText("response exploded")).toBeInTheDocument();
		expect(screen.getByTestId("url-bar")).toBeInTheDocument();
		expect(screen.getByTestId("request-tabs")).toBeInTheDocument();
	});

	it.each([
		["request editor", "editor", "request-tabs"],
		["response", "response", "response-viewer"],
	] as const)(
		"clears the %s crash when the provider shows another request",
		(region, pane, testId) => {
			crash[pane] = true;
			const { rerender } = render(<RequestBuilderLayout />);
			expect(screen.getByText(`Couldn't render the ${region}`)).toBeInTheDocument();

			// `RequestBuilderProvider` stays mounted across a request-to-request tab switch, so the
			// layout is re-rendered, never remounted.
			crash[pane] = false;
			current.id = "r2";
			rerender(<RequestBuilderLayout />);

			expect(screen.getByTestId(testId)).toBeInTheDocument();
			expect(screen.queryByText(/Couldn't render/)).not.toBeInTheDocument();
		}
	);
});
