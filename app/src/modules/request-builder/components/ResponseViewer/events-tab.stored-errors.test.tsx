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
 * The Events tab's error total once the stored record has replaced the live feed (#4075).
 *
 * The stored list is cut at `sseMaxStoredEvents`, and an in-band error usually ends a stream, so
 * it is the first event the cut drops. The engine counts every event it received and serves the
 * count as the trace node's `errorEvents`; the pane takes its total from that, so a stream whose
 * error is past the cap keeps the mark the History row shows. The cases here hold a stored list
 * with no `isError` item and a count above zero: counting the kept list reads them as clean.
 *
 * Mutation check: take `errorCount` from `countErrorEvents(events)` alone in `ResponseViewer` and
 * the dot, header and funnel cases fail; key `completedIsMoot` on `errorEvents.length`
 * and the "drops the completed note" case fails; drop `droppedErrors` from `ResponseEvents` and the
 * "not kept" cases fail.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { useExecutionEventsStore } from "@/stores";
import type { ResponseState } from "../../types";
import { responseFromRunResult, type RunResultSample } from "../../utils/restore-response";
import type { StreamEvent } from "@/types";

// Monaco does not run under jsdom; the body panel is not what this asserts on.
vi.mock("@/components/ui", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/ui")>()),
	CodeEditor: ({ value }: { value?: string }) => <div data-testid="body-content">{value}</div>,
}));

const state: {
	response: ResponseState | null;
	isExecuting: boolean;
	request: { id: string; stream?: boolean; streamTextPath?: string };
} = { response: null, isExecuting: false, request: { id: "req_1" } };
vi.mock("../../context", () => ({
	useRequestBuilderContext: () => state,
}));

const { default: ResponseViewer } = await import("./index");

const token = (text: string): StreamEvent => ({
	event: "message",
	data: '{"choices":[{"delta":{}}]}',
	text,
});
const flagged = (data: string): StreamEvent => ({ event: "message", data, isError: true });

/** A kept list of two clean events out of three received: the third, the error, was cut. */
const stored = (overrides: Partial<ResponseState> = {}): ResponseState => ({
	status: 200,
	statusText: "OK",
	headers: { "content-type": "text/event-stream" },
	body: "",
	bodyRaw: "",
	size: 0,
	time: 12,
	events: [token("Hel"), token("lo")],
	totalEvents: 3,
	eventsTruncated: true,
	streamEndReason: "completed",
	streamText: "Hello",
	...overrides,
});

function renderViewer() {
	return render(
		<TooltipProvider>
			<ResponseViewer />
		</TooltipProvider>
	);
}

function selectTab(name: RegExp) {
	const trigger = screen.getByRole("tab", { name });
	trigger.focus();
	fireEvent.mouseDown(trigger);
}

const eventsTab = () => screen.getByRole("tab", { name: /events/i });
const dotOnEvents = () => within(eventsTab()).queryByRole("img", { name: "Stream error" });
const countOnEvents = () => eventsTab().querySelector('[data-slot="tab-count"]')?.textContent ?? "";

beforeEach(() => {
	cleanup();
	useExecutionEventsStore.getState().clear();
	state.response = null;
	state.isExecuting = false;
	state.request = { id: "req_1" };
});

describe("a stored stream whose error event is past the kept list", () => {
	it("draws the dot with Body selected, in place of the count", () => {
		state.response = stored({ storedErrorCount: 1 });
		renderViewer();
		selectTab(/body/i);

		expect(dotOnEvents()).not.toBeNull();
		expect(countOnEvents()).toBe("");
	});

	it("counts the error in the header, over the kept list's none", () => {
		state.response = stored({ storedErrorCount: 1 });
		renderViewer();
		selectTab(/events/i);

		expect(screen.getByText("1 error")).toBeTruthy();
	});

	it("reaches the pane from a trace's errorEvents member", () => {
		// The wire name is `errorEvents`; the response state's own name is `storedErrorCount`.
		const sample = {
			timestamp: 1_700_000_000_000,
			statusCode: 200,
			statusText: "OK",
			latencyMs: 12,
			trace: {
				request: { method: "GET", url: "https://api.example.com/stream", headers: {} },
				response: {
					status: 200,
					headers: { "content-type": "text/event-stream" },
					body: "",
				},
				events: {
					items: [token("Hel")],
					totalEvents: 501,
					eventsTruncated: true,
					endReason: "completed",
					errorEvents: 1,
				},
			},
		} as unknown as RunResultSample;
		state.response = responseFromRunResult(sample);
		renderViewer();
		selectTab(/body/i);

		expect(dotOnEvents()).not.toBeNull();
	});

	it("falls back to counting the kept list when the node carries no count", () => {
		// A row stored before schema version 12: no member, so the listed error is the count.
		state.response = stored({ events: [token("Hel"), flagged("boom")] });
		renderViewer();
		selectTab(/body/i);

		expect(dotOnEvents()).not.toBeNull();
	});

	it("draws no dot for a clean stream with no count", () => {
		state.response = stored();
		renderViewer();
		selectTab(/body/i);

		expect(dotOnEvents()).toBeNull();
		expect(countOnEvents()).toBe("3");
	});
});

describe("the Text view when the total exceeds the listed error events", () => {
	const openText = () => {
		renderViewer();
		selectTab(/events/i);
	};

	it("drops the completed note and says the error event was not kept", () => {
		state.response = stored({ storedErrorCount: 1 });
		openText();

		// The "not kept" callout is the Text view's verdict on the error; the note's "everything it
		// sent is here" would contradict it.
		expect(screen.queryByText("Stream closed by the server")).toBeNull();
		expect(screen.getByText("An error event was not kept")).toBeTruthy();
		expect(screen.queryByText("The server sent an error event")).toBeNull();
	});

	it("drops the completed note for a listed error and counts the rest as not kept", () => {
		state.response = stored({
			events: [token("Hel"), flagged("boom")],
			storedErrorCount: 3,
		});
		openText();

		expect(screen.getByText("The server sent an error event")).toBeTruthy();
		expect(screen.getByText("2 error events were not kept")).toBeTruthy();
		expect(screen.queryByText("Stream closed by the server")).toBeNull();
		expect(screen.getByText("3 errors")).toBeTruthy();
	});

	it("says nothing is missing when every error is listed", () => {
		state.response = stored({ events: [token("Hel"), flagged("boom")], storedErrorCount: 1 });
		openText();

		expect(screen.getByText("The server sent an error event")).toBeTruthy();
		expect(screen.queryByText(/not kept/)).toBeNull();
	});

	it("says nothing in the Rows view, where no callout is drawn", () => {
		state.response = stored({ storedErrorCount: 1 });
		openText();
		fireEvent.click(screen.getByRole("radio", { name: /rows/i }));

		expect(screen.queryByText(/not kept/)).toBeNull();
		expect(screen.getByText("1 error")).toBeTruthy();
	});
});
