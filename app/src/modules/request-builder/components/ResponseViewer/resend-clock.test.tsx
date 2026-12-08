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
 * A buffered Send over a response already on screen counts too (#4230).
 *
 * The pane keeps the previous exchange for the whole send, so the "Sending request" placeholder
 * (#4054) is never drawn for it and nothing said how long this Send had been running. The band's
 * trailing slot carries the clock, from the press, while the exchange's figures stay under the dim.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { useExecutionEventsStore } from "@/stores";
import { TIMING } from "@/config/timing";
import { formatBytes } from "@/lib/format-number";
import { formatInstant } from "@/lib/time-value";
import type { ResponseState } from "../../types";

// Monaco does not run under jsdom; the body panel is not what this asserts on.
vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value?: string }) => <div data-testid="body-content">{value}</div>,
}));

const state: {
	response: ResponseState | null;
	isExecuting: boolean;
	request: { id?: string; stream?: boolean };
} = {
	response: null,
	isExecuting: false,
	request: { id: "req_1" },
};
vi.mock("../../context", () => ({
	useRequestBuilderContext: () => state,
}));

const { default: ResponseViewer } = await import("./index");

const PRESS_AT = 1_700_000_000_000;

const previousExchange = (): ResponseState => ({
	status: 201,
	statusText: "Created",
	headers: { "content-type": "application/json" },
	body: "{}",
	bodyRaw: "{}",
	size: 2048,
	time: 1200,
	receivedAt: new Date(PRESS_AT - 60_000).toISOString(),
});

function renderViewer() {
	return render(
		<TooltipProvider>
			<ResponseViewer />
		</TooltipProvider>
	);
}

/** The age chip's text, in whatever language the platform answers in. */
const age = () => formatInstant(previousExchange().receivedAt as string, "relative");

/** The band's trailing clock, found by its label; its text is the label and the figure. */
const clockText = () => screen.getByText(/^Sending… /).textContent;

describe("a buffered Send over a shown response", () => {
	beforeEach(() => {
		cleanup();
		vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
		vi.setSystemTime(PRESS_AT);
		useExecutionEventsStore.getState().clear();
		state.response = previousExchange();
		state.isExecuting = false;
		state.request = { id: "req_1" };
	});
	afterEach(() => vi.useRealTimers());

	it("draws the clock from the press and advances it", () => {
		useExecutionEventsStore.getState().beginSend("req_1");
		state.isExecuting = true;
		vi.setSystemTime(PRESS_AT + 3000);
		renderViewer();

		// Mutation check: stop passing `sendingFrom` to the band and no clock is drawn.
		expect(clockText()).toBe("Sending… 3.00 s");

		act(() => {
			vi.setSystemTime(PRESS_AT + 3500); // plus the one tick advanced below
			vi.advanceTimersByTime(TIMING.STREAM_CLOCK_TICK_MS);
		});
		expect(clockText()).toBe("Sending… 3.60 s");
	});

	it("keeps the previous exchange's status, time and size in the band", () => {
		useExecutionEventsStore.getState().beginSend("req_1");
		state.isExecuting = true;
		renderViewer();

		expect(screen.getByText(/201/)).toBeTruthy();
		expect(screen.getByText("1.20 s")).toBeTruthy();
		expect(screen.getByText(formatBytes(2048))).toBeTruthy();
	});

	it("is gone, and the age chip is back, once the Send lands", () => {
		useExecutionEventsStore.getState().beginSend("req_1");
		state.isExecuting = true;
		const { rerender } = renderViewer();
		expect(screen.queryByText(/^Sending… /)).not.toBeNull();
		expect(screen.queryByText(age())).toBeNull();

		state.isExecuting = false;
		rerender(
			<TooltipProvider>
				<ResponseViewer />
			</TooltipProvider>
		);

		expect(screen.queryByText(/^Sending… /)).toBeNull();
		expect(screen.getByText(age())).toBeTruthy();
	});

	it("starts a re-send's clock at its own press, not the earlier one's", () => {
		useExecutionEventsStore.getState().beginSend("req_1");
		vi.setSystemTime(PRESS_AT + 10_000);
		useExecutionEventsStore.getState().beginSend("req_1");
		state.isExecuting = true;
		vi.setSystemTime(PRESS_AT + 12_000);
		renderViewer();

		// Mutation check: read the first press and this is "12.00 s".
		expect(clockText()).toBe("Sending… 2.00 s");
	});

	it("draws no clock for a request with no id, which has no press", () => {
		state.request = {};
		state.isExecuting = true;
		renderViewer();

		expect(screen.queryByText(/^Sending… /)).toBeNull();
		// Its band is still the previous exchange, dimmed whole by the root as before.
		expect(screen.getByText("1.20 s")).toBeTruthy();
	});
});
