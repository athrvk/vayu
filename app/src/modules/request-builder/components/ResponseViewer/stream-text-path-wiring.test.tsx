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
 * The stream text path reaches `ResponseEvents` from both of its callers (#4017).
 *
 * The pane names the path the run was read with, and the three places that know it differ: the
 * stored `events` node (a restored or just-finished stream), the request's own field (a live
 * stream, whose node has not landed), and a load run's sampled node (`UnifiedResponseViewer`). The
 * component is replaced by a probe that prints the prop, so this asserts the hand-off and nothing
 * the component renders.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { useExecutionEventsStore } from "@/stores";
import type { ResponseState } from "../../types";
import UnifiedResponseViewer from "@/components/shared/response-viewer/UnifiedResponseViewer";

/** The component, as a probe that prints the one prop under test. */
const Probe = vi.hoisted(() => ({ streamTextPath }: { streamTextPath?: string }) => (
	<div data-testid="path-probe">{streamTextPath ?? "none"}</div>
));

// Both modules: `ResponseViewer` reaches the component through the barrel,
// `UnifiedResponseViewer` through the file.
vi.mock("@/components/shared/response-viewer/ResponseEvents", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/components/shared/response-viewer/ResponseEvents")
	>()),
	default: Probe,
}));
vi.mock("@/components/shared/response-viewer", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/shared/response-viewer")>()),
	ResponseEvents: Probe,
}));

vi.mock("@/components/ui", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/ui")>()),
	CodeEditor: ({ value }: { value?: string }) => <div data-testid="body-content">{value}</div>,
}));

const state: {
	response: ResponseState | null;
	isExecuting: boolean;
	request: { id: string; stream: boolean; streamTextPath: string };
} = {
	response: null,
	isExecuting: false,
	request: { id: "req_1", stream: true, streamTextPath: "" },
};
vi.mock("../../context", () => ({
	useRequestBuilderContext: () => state,
}));

const { default: ResponseViewer } = await import("./index");

const STORED = "$.choices[0].delta.content";

const streamed = (overrides: Partial<ResponseState> = {}): ResponseState => ({
	status: 200,
	statusText: "OK",
	headers: { "content-type": "text/event-stream" },
	body: "",
	bodyRaw: "",
	size: 0,
	time: 12,
	events: [],
	...overrides,
});

function showEventsTab() {
	const trigger = screen.getByRole("tab", { name: /events/i });
	trigger.focus();
	fireEvent.mouseDown(trigger);
	return screen.getByTestId("path-probe").textContent;
}

function renderViewer() {
	return render(
		<TooltipProvider>
			<ResponseViewer />
		</TooltipProvider>
	);
}

function startLiveFeed(requestId = "req_1") {
	useExecutionEventsStore
		.getState()
		.startStream({ requestId, runId: "run_1", eventsUrl: "/runs/run_1/events" });
}

describe("ResponseViewer hands the stream text path to the Events tab", () => {
	beforeEach(() => {
		cleanup();
		useExecutionEventsStore.getState().clear();
		state.response = null;
		state.isExecuting = false;
		state.request = { id: "req_1", stream: true, streamTextPath: "" };
	});

	it("reads the stored node's path once the run is stored, over the request's own", () => {
		// Mutation check: read the request's path in the stored branch and this reddens.
		state.request.streamTextPath = "$.edited_since";
		state.response = streamed({ streamTextPath: STORED });
		renderViewer();

		expect(showEventsTab()).toBe(STORED);
	});

	it("reads the request's trimmed path while the feed is live", () => {
		// Mutation check: drop the `streamTextPathOf` branch and this reddens.
		state.request.streamTextPath = ` ${STORED} `;
		state.response = streamed({ events: undefined });
		startLiveFeed();
		renderViewer();

		expect(showEventsTab()).toBe(STORED);
	});

	it("passes none for a live stream whose request declared none", () => {
		state.response = streamed({ events: undefined });
		startLiveFeed();
		renderViewer();

		expect(showEventsTab()).toBe("none");
	});

	it("passes none for a live stream another request owns", () => {
		state.request.streamTextPath = STORED;
		state.response = streamed({ events: undefined });
		startLiveFeed("req_other");
		renderViewer();

		expect(showEventsTab()).toBe("none");
	});

	it("passes none for a stored stream that declared no path", () => {
		state.request.streamTextPath = STORED;
		state.response = streamed();
		renderViewer();

		expect(showEventsTab()).toBe("none");
	});
});

describe("UnifiedResponseViewer hands a sampled node's path to the Events tab", () => {
	it("reads the sample's own path", () => {
		// Mutation check: drop the `streamTextPath` prop at the call and this reddens.
		cleanup();
		render(
			<TooltipProvider>
				<UnifiedResponseViewer
					response={{ body: "", headers: {}, status: 200 }}
					events={{
						items: [],
						totalEvents: 0,
						eventsTruncated: false,
						streamTextPath: STORED,
					}}
				/>
			</TooltipProvider>
		);

		expect(showEventsTab()).toBe(STORED);
	});
});
