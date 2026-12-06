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
 * A streaming collection step draws the Events tab a load sample has, from the `events` node its
 * stored trace carries (#4131): the rows, and the note that names a text path which matched
 * nothing. A step without the node is not a stream and gets no tab, as History's samples do not.
 *
 * Mutation check: drop the `events` prop `ScenarioStepCard` hands the viewer and the first two
 * cases fail.
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import { screen, cleanup, fireEvent } from "@testing-library/react";
import { render } from "@/test/render-with-tooltips";

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));

import ScenarioStepCard from "./ScenarioStepCard";
import type { ScenarioStepRow } from "../scenario-steps";
import type { RunResultStreamEvents } from "@/types/domain";

afterEach(cleanup);

const STREAM_BODY = 'data: {"delta":{"content":"Hi"}}\n\ndata: [DONE]\n\n';

const ROWS: RunResultStreamEvents["items"] = [
	{ event: "message", data: '{"delta":{"content":"Hi"}}' },
	{ event: "message", data: "[DONE]" },
];

type StoredEvents = Partial<RunResultStreamEvents>;

function streamStep(events?: StoredEvents): ScenarioStepRow {
	return {
		iteration: 0,
		stepIndex: 0,
		name: "chat completion",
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
				response: {
					headers: { "content-type": "text/event-stream" },
					body: STREAM_BODY,
				},
				...(events && {
					events: {
						items: ROWS,
						totalEvents: ROWS.length,
						eventsTruncated: false,
						endReason: "completed",
						...events,
					},
				}),
			},
		},
	};
}

function renderExpanded(row: ScenarioStepRow) {
	return render(
		<ScenarioStepCard
			step={row}
			showIteration={false}
			isExpanded
			onToggle={() => {}}
			runId="run_1"
		/>
	);
}

/** Radix switches a tab on pointer-down, not on click. */
function openEventsTab() {
	fireEvent.mouseDown(screen.getByRole("tab", { name: /events/i }));
}

describe("ScenarioStepCard's Events tab", () => {
	it("lists the rows of a step whose trace carries the events node", async () => {
		renderExpanded(streamStep({}));

		openEventsTab();

		expect(await screen.findByText("2 events")).toBeInTheDocument();
		expect(screen.getByText("[DONE]")).toBeInTheDocument();
	});

	it("names the declared path when it matched no event", async () => {
		renderExpanded(streamStep({ streamText: "", streamTextPath: "$.delta.text" }));

		openEventsTab();

		const note = await screen.findByText(/matched no event/);
		expect(note).toHaveTextContent("Stream text path $.delta.text matched no event.");
	});

	it("draws no note for a step whose path read text", async () => {
		renderExpanded(streamStep({ streamText: "Hi", streamTextPath: "$.delta.content" }));

		openEventsTab();

		expect(await screen.findByTestId("stream-text")).toHaveTextContent("Hi");
		expect(screen.queryByText(/matched no event/)).toBeNull();
	});

	it("has no Events tab for a step without the node", () => {
		renderExpanded(streamStep());

		expect(screen.getByRole("tab", { name: /response/i })).toBeInTheDocument();
		expect(screen.queryByRole("tab", { name: /events/i })).toBeNull();
	});
});
