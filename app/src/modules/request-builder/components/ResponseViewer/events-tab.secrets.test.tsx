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
 * The response pane's Events tab draws a stream with a secret variable's value hidden (#4166), as
 * the Body tab draws its body: a server that echoes a token in an event has disclosed it. The rows,
 * the Text view's reply and its error callout are masked, stored and live alike, and a secret split
 * across events is masked by the MCP server's rule: through the joined text where the events carry
 * text (a stream text path), by each run of four or more of its characters where they do not. A
 * variable not marked secret, and a pane under no scope, draw the stream as stored, and the
 * response keeps the true events.
 *
 * Mutation checks (each run, each failed, each restored): hand `ResponseEvents` the store's and the
 * response's events unmasked (return `from` from `useShownStreamEvents`' memo) and every "hides"
 * case fails while the "as stored" ones pass; read the live list as stored (`storedStreamEnds`)
 * and the open-stream prefix case fails.
 *
 * A stored stream's body, the text its events are parsed from, takes the same rule in the Body and
 * Raw tabs (#4174), so the frames that spell a split secret out are hidden there as in the rows.
 * Mutation check: pass no stream to `useMaskedResponseBody` and the Body and Raw cases fail while
 * the "as stored" ones pass.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK as M } from "@/services/codegen";
import { useExecutionEventsStore } from "@/stores";
import { useTabSelectionStore } from "@/stores/tab-selection-store";
import type { StreamEvent } from "@/types";
import type { ResponseState } from "../../types";
import ResponseViewer from "./index";
import { NOT_SECRET, SECRET, scopeOf } from "./response-body-secrets.testkit";

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value?: string }) => <div data-testid="editor">{value}</div>,
}));

const state: {
	response: ResponseState | null;
	request: { id: string; stream?: boolean; streamTextPath?: string };
} = { response: null, request: { id: "req_1" } };
vi.mock("../../context", () => ({
	useRequestBuilderContext: () => ({ ...state, isExecuting: false, getAllVariables: () => ({}) }),
}));

beforeEach(() => {
	useTabSelectionStore.getState().clearAll();
	useExecutionEventsStore.getState().clear();
	state.request = { id: "req_1" };
});
afterEach(cleanup);

const token = (text: string): StreamEvent => ({
	event: "message",
	data: `{"delta":"${text}"}`,
	text,
});
const bare = (data: string): StreamEvent => ({ event: "message", data });

function streamed(events: StreamEvent[], overrides: Partial<ResponseState> = {}): ResponseState {
	return {
		status: 200,
		statusText: "OK",
		headers: { "content-type": "text/event-stream" },
		body: "",
		bodyRaw: "",
		size: 0,
		time: 1,
		events,
		totalEvents: events.length,
		eventsTruncated: false,
		streamEndReason: "completed",
		...overrides,
	};
}

type Scope = "secret" | "not secret" | "none";

function renderPane(response: ResponseState | null, scope: Scope = "secret") {
	state.response = response;
	const pane = (
		<TooltipProvider>
			<ResponseViewer />
		</TooltipProvider>
	);
	if (scope === "none") return render(pane);
	const Scope = scopeOf(
		scope === "secret"
			? { apiKey: { value: SECRET, secret: true } }
			: { apiKey: { value: SECRET } }
	);
	return render(<Scope>{pane}</Scope>);
}

/** The Events tab's text, the stream opening on it; in Rows when @p view says so. */
function eventsText(view: "rows" | "text"): string {
	if (view === "rows" && screen.queryByRole("radio", { name: /rows/i })) {
		fireEvent.click(screen.getByRole("radio", { name: /rows/i }));
	}
	return screen.getByRole("tabpanel").textContent ?? "";
}

describe("the Events tab, with a secret variable in scope", () => {
	it("hides a value an event echoes in its row and keeps the rest", () => {
		renderPane(streamed([bare(`{"token":"${SECRET}","region":"${NOT_SECRET}"}`)]));

		const rows = eventsText("rows");
		expect(rows).not.toContain(SECRET);
		expect(rows).toContain(`{"token":"${M}","region":"${NOT_SECRET}"}`);
	});

	it("hides it in the Text view's reply and in its error callout", () => {
		const failed: StreamEvent = { ...bare(`{"error":"bad key ${SECRET}"}`), isError: true };
		renderPane(streamed([token(`key ${SECRET}`), failed], { streamText: `key ${SECRET}` }));

		const text = eventsText("text");
		expect(text).not.toContain(SECRET);
		expect(text).toContain(`key ${M}`);
		expect(text).toContain(`bad key ${M}`);
	});

	it("hides a secret split across events that carry text, in every row it spans", () => {
		const events = [token("Key: s3cr"), token("3t-ke"), token("y-9f2"), token(" done")];
		renderPane(streamed(events, { streamText: `Key: ${SECRET} done` }));

		expect(eventsText("text")).toContain(`Key: ${M} done`);
		const rows = eventsText("rows");
		expect(rows).not.toMatch(/s3cr|3t-ke|y-9f2/);
		expect(rows).toContain(" done");
	});

	it("hides each run of four or more of a secret split across events with no text", () => {
		renderPane(
			streamed([bare('{"d":"s3cr3t"}'), bare('{"d":"-key-9f2"}'), bare('{"d":"s3c"}')])
		);

		const rows = eventsText("rows");
		expect(rows).not.toMatch(/s3cr3t|-key-9f2/);
		expect(rows).toContain(`{"d":"${M}"}`);
		expect(rows).toContain('{"d":"s3c"}');
	});

	it("hides it in a live stream's rows and reply, the prefix it ends in included", () => {
		state.request = { id: "req_1", stream: true, streamTextPath: "$.delta" };
		const store = useExecutionEventsStore.getState();
		store.startStream({ requestId: "req_1", runId: "run_1", eventsUrl: "/runs/run_1/events" });
		store.noteOpen("run_1", { statusCode: 200, statusText: "OK", headers: {} });
		store.addEvents("run_1", [token(`key ${SECRET} then s3c`)]);
		renderPane(null);

		const text = eventsText("text");
		expect(text).not.toContain(SECRET);
		expect(text).toContain(`key ${M} then ${M}`);
	});

	it("keeps the true events in the response", () => {
		const response = streamed([bare(SECRET)]);
		renderPane(response);

		expect(response.events?.[0].data).toBe(SECRET);
	});
});

describe("the Events tab drawn as stored", () => {
	const echoing = () => streamed([bare(`{"token":"${SECRET}"}`)]);

	it("keeps a value whose variable is not marked secret", () => {
		renderPane(echoing(), "not secret");

		expect(eventsText("rows")).toContain(`{"token":"${SECRET}"}`);
	});

	it("keeps it under no scope", () => {
		renderPane(echoing(), "none");

		expect(eventsText("rows")).toContain(`{"token":"${SECRET}"}`);
	});
});

/** A secret split over three frames, each carried by a token event, and the body they are parsed from. */
const SPLIT = [token("Key: s3cr"), token("3t-ke"), token("y-9f2")];
const SPLIT_BODY = SPLIT.map((event) => `data: ${event.data}\n\n`).join("");

const splitStream = () =>
	streamed(SPLIT, { body: SPLIT_BODY, bodyRaw: SPLIT_BODY, streamText: `Key: ${SECRET}` });

/** The editor text of the tab named @p name, the pane drawn already. */
function tabText(name: RegExp): string {
	const trigger = screen.getByRole("tab", { name });
	trigger.focus();
	fireEvent.mouseDown(trigger);
	return screen.getByRole("tabpanel").textContent ?? "";
}

describe("a stored stream's body, with a secret variable in scope", () => {
	it.each([
		["Body", /^body$/i],
		["Raw", /^raw$/i],
	])("hides a secret split across its frames in the %s tab", (_tab, name) => {
		renderPane(splitStream());

		const text = tabText(name);
		expect(text).not.toMatch(/s3cr|3t-ke|y-9f2/);
		expect(text).toContain(`data: ${M}`);
	});

	it("keeps the true body in the response", () => {
		const response = splitStream();
		renderPane(response);

		expect(response.body).toBe(SPLIT_BODY);
	});
});

describe("a stored stream's body drawn as stored", () => {
	it.each([
		["a variable not marked secret", "not secret"],
		["no scope", "none"],
	] as const)("keeps the frames under %s", (_case, scope) => {
		renderPane(splitStream(), scope);

		expect(tabText(/^body$/i)).toContain(SPLIT_BODY.trim());
	});
});
