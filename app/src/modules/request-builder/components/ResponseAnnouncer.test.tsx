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
 * What these tests can and cannot show.
 *
 * They assert that the live region exists before there is anything to announce,
 * that its text is what we want spoken, and that a second identical response
 * still mutates the DOM. jsdom speaks nothing, so none of this proves a screen
 * reader announces - it proves the preconditions for announcement hold, which
 * is where the Toaster's original bug lived.
 *
 * Mutation check for the failure's spoken text (#4158): spell `response.errorMessage` in place of
 * `spokenError` in the message and "does not speak a secret variable's value" fails; make
 * `useSentRequestMasker`'s `needed` false and it fails too.
 */

import { describe, it, expect } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SECRET_UI_MASK } from "@/services/codegen";
import { RequestBuilderContext } from "../context/RequestBuilderContext";
import type { RequestBuilderContextValue, ResponseState } from "../types";
import {
	NOT_SECRET,
	SECRET,
	scopeOf,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import ResponseAnnouncer from "./ResponseAnnouncer";

function makeResponse(overrides: Partial<ResponseState> = {}): ResponseState {
	return {
		status: 200,
		statusText: "OK",
		headers: {},
		body: "",
		size: 1024,
		time: 340,
		...overrides,
	};
}

// The announcer reads exactly two members off the context. Building a whole
// provider would couple this test to every unrelated field the builder grows.
function renderWith(value: { response: ResponseState | null; isExecuting: boolean }) {
	return render(
		<RequestBuilderContext.Provider value={value as unknown as RequestBuilderContextValue}>
			<ResponseAnnouncer />
		</RequestBuilderContext.Provider>
	);
}

describe("ResponseAnnouncer", () => {
	it("is in the DOM before there is anything to announce", () => {
		// The Toaster bug: a live region that mounts together with its first
		// message is commonly not announced at all.
		renderWith({ response: null, isExecuting: false });
		const region = screen.getByRole("status");
		expect(region).toBeInTheDocument();
		expect(region).toHaveTextContent("");
	});

	it("carries polite, atomic live semantics", () => {
		renderWith({ response: null, isExecuting: false });
		const region = screen.getByRole("status");
		expect(region).toHaveAttribute("aria-live", "polite");
		expect(region).toHaveAttribute("aria-atomic", "true");
	});

	it("announces status and a spoken-friendly duration", () => {
		renderWith({ response: makeResponse(), isExecuting: false });
		expect(screen.getByRole("status")).toHaveTextContent("Response 200 OK, 340 milliseconds");
	});

	it("speaks seconds rather than four-figure milliseconds", () => {
		renderWith({ response: makeResponse({ time: 2400 }), isExecuting: false });
		expect(screen.getByRole("status")).toHaveTextContent("2.40 seconds");
	});

	it("speaks the shared digits, singular at exactly one, and a sub-0.01 ms time in words", () => {
		const spoken = (time: number) => {
			const { unmount } = renderWith({
				response: makeResponse({ time }),
				isExecuting: false,
			});
			const text = screen.getByRole("status").textContent;
			unmount();
			return text;
		};
		expect(spoken(0.5)).toBe("Response 200 OK, 0.5 milliseconds");
		expect(spoken(1)).toBe("Response 200 OK, 1 millisecond");
		expect(spoken(0.004)).toBe("Response 200 OK, less than 0.01 milliseconds");
	});

	it("reports a client-side failure by its message, not as status 0", () => {
		renderWith({
			response: makeResponse({
				status: 0,
				statusText: "",
				errorMessage: "Could not resolve host",
			}),
			isExecuting: false,
		});
		const text = screen.getByRole("status").textContent ?? "";
		expect(text).toContain("Couldn't get a response. Could not resolve host");
		expect(text).not.toContain("0 ");
	});

	describe("a failure that quotes a secret variable's value (#4158)", () => {
		const failure = makeResponse({
			status: 0,
			statusText: "",
			errorMessage: `Could not connect to https://h.example.test/${SECRET}/x?r=${NOT_SECRET}`,
		});
		const spoken = (wrapper?: ReturnType<typeof scopeOf>) => {
			render(
				<RequestBuilderContext.Provider
					value={
						{
							response: failure,
							isExecuting: false,
						} as unknown as RequestBuilderContextValue
					}
				>
					<ResponseAnnouncer />
				</RequestBuilderContext.Provider>,
				{ wrapper }
			);
			return screen.getByRole("status").textContent;
		};

		it("does not speak a secret variable's value", () => {
			expect(spoken(scopeOf())).toBe(
				`Couldn't get a response. Could not connect to https://h.example.test/${SECRET_UI_MASK}/x?r=${NOT_SECRET}`
			);
		});

		it("speaks the same text as stored when the variable is not marked secret", () => {
			expect(
				spoken(scopeOf({ apiKey: { value: SECRET }, region: { value: NOT_SECRET } }))
			).toContain(SECRET);
		});

		it("speaks it as stored with no scope to mask against", () => {
			expect(spoken()).toContain(SECRET);
		});
	});

	it("summarises test results when the request ran tests", () => {
		renderWith({
			response: makeResponse({
				testResults: [
					{ name: "a", passed: true },
					{ name: "b", passed: false },
				],
			}),
			isExecuting: false,
		});
		expect(screen.getByRole("status")).toHaveTextContent("1 of 2 tests failed");
	});

	describe("stream errors", () => {
		const message = (n: number) =>
			Array.from({ length: n }, () => ({ event: "message", data: "x", isError: true }));
		const spoken = (events: ResponseState["events"]) => {
			renderWith({ response: makeResponse({ events }), isExecuting: false });
			return screen.getByRole("status").textContent;
		};

		it("names one error in the singular", () => {
			expect(spoken(message(1))).toBe("Response 200 OK, 340 milliseconds, 1 stream error");
		});

		it("names several in the plural, counting only the marked events", () => {
			expect(spoken([...message(2), { event: "message", data: "fine" }])).toBe(
				"Response 200 OK, 340 milliseconds, 2 stream errors"
			);
		});

		// Mutation check: count `response.events` alone and this case speaks nothing.
		it("speaks the stored count when the error is past the kept events", () => {
			renderWith({
				response: makeResponse({
					events: [{ event: "message", data: "fine" }],
					storedErrorCount: 1,
				}),
				isExecuting: false,
			});
			expect(screen.getByRole("status").textContent).toBe(
				"Response 200 OK, 340 milliseconds, 1 stream error"
			);
		});

		it("says nothing for a stream without one, or a response that is not a stream", () => {
			expect(spoken([{ event: "message", data: "fine" }])).toBe(
				"Response 200 OK, 340 milliseconds"
			);
			cleanup();
			expect(spoken(undefined)).toBe("Response 200 OK, 340 milliseconds");
		});
	});

	it("acknowledges the send, since Ctrl+Enter moves focus nowhere", () => {
		renderWith({ response: null, isExecuting: true });
		expect(screen.getByRole("status")).toHaveTextContent("Sending request");
	});

	it("replaces the text node when a second response repeats the first", () => {
		// Byte-identical text means React leaves the DOM alone and the second
		// response is announced as nothing. The key bump is what prevents that.
		const { rerender } = renderWith({ response: makeResponse(), isExecuting: false });
		const first = screen.getByRole("status").firstElementChild;

		rerender(
			<RequestBuilderContext.Provider
				value={
					{
						response: makeResponse(),
						isExecuting: false,
					} as unknown as RequestBuilderContextValue
				}
			>
				<ResponseAnnouncer />
			</RequestBuilderContext.Provider>
		);

		const second = screen.getByRole("status").firstElementChild;
		expect(second).not.toBe(first);
		expect(screen.getByRole("status")).toHaveTextContent("Response 200 OK, 340 milliseconds");
	});
});
