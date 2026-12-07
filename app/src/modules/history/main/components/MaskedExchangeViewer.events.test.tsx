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
 * A History card's Events tab hides a secret variable's value in the stream it draws (#4166), as
 * the card's body does: a load run's sampled response (`SampleRequestCard`) and a collection run's
 * step (`ScenarioStepCard`), both through `MaskedExchangeViewer`. The rows and the Text view's reply
 * are masked, a secret split across events by the MCP server's rule (through the joined text where
 * the events carry text, by each run of four or more of its characters where they do not), and a
 * list that is a prefix of the stream (`eventsTruncated`) or parsed from a cut body is masked at the
 * end of its last item too. A variable not marked secret, and a card under no scope, draw the
 * stream as stored.
 *
 * Mutation checks (each run, each failed, each restored): hand `UnifiedResponseViewer` the
 * caller's `events` in `MaskedExchangeViewer` and every "hides" case fails for both cards while the
 * "as stored" ones pass; pass `bodyIncomplete` as undefined to `storedStreamEnds` and the cut-body
 * cases fail while the prefix-list ones pass.
 *
 * The card's body, the text its events are parsed from, takes the same rule (#4174), so the frames
 * that spell a split secret out are hidden there as in the rows. Mutation check: pass no stream to
 * `maskResponseBodyFields` in `MaskedExchangeViewer` and the body cases fail for both cards while
 * the "as stored" ones pass.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK as M } from "@/services/codegen";
import {
	SECRET,
	scopeOf,
	type TestVariables,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import type { RunResultSample } from "@/modules/request-builder/utils/restore-response";
import type { RunResultStreamEvents, RunSample, StreamEvent } from "@/types/domain";
import SampleRequestCard from "./SampleRequestCard";
import ScenarioStepCard from "./ScenarioStepCard";

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));

afterEach(cleanup);

type EventsNode = Omit<RunResultStreamEvents, "endReason" | "startedAt">;

/** What a card is drawn from: its stored `events` node, the body, and whether a cap cut it. */
interface Stream {
	node: EventsNode;
	body?: string;
	bodyCut?: boolean;
}

function sampleCard({ node, body = "", bodyCut }: Stream) {
	const captured: RunSample = {
		resultId: 1,
		response: {
			headers: { "content-type": "text/event-stream" },
			body,
			bodyBytes: 0,
			bodyTruncated: bodyCut,
			events: node,
		},
	};
	return (
		<SampleRequestCard
			sample={{ timestamp: 1_700_000_000_000, statusCode: 200, latencyMs: 5 }}
			index={0}
			isExpanded={true}
			onToggle={() => {}}
			captured={captured}
		/>
	);
}

function stepCard({ node, body = "", bodyCut }: Stream) {
	const result = {
		timestamp: 1_750_000_000_000,
		statusCode: 200,
		latencyMs: 12,
		trace: {
			request: { method: "GET", url: "https://x.test/stream" },
			response: {
				headers: { "content-type": "text/event-stream" },
				body,
				bodyTruncated: bodyCut,
			},
			// A step's node stores no `endReason`: nothing per step records why a stream ended.
			events: node as RunResultStreamEvents,
		},
	} as RunResultSample;
	const step = {
		iteration: 0,
		stepIndex: 0,
		name: "Stream",
		outcome: "passed" as const,
		statusCode: 200,
		latencyMs: 12,
		result,
	};
	return (
		<ScenarioStepCard
			step={step}
			showIteration={false}
			isExpanded={true}
			onToggle={() => {}}
			runId="run_1"
		/>
	);
}

const CARDS = [
	["a load run's sampled response", sampleCard],
	["a collection run's step", stepCard],
] as const;

const token = (text: string): StreamEvent => ({
	event: "message",
	data: `{"delta":"${text}"}`,
	text,
});
const bare = (data: string): StreamEvent => ({ event: "message", data });

const nodeOf = (items: StreamEvent[], more: Partial<EventsNode> = {}): EventsNode => ({
	items,
	totalEvents: items.length,
	eventsTruncated: false,
	...more,
});

/** Draws @p card under a scope holding @p variables (the secret by default), or under none for null. */
function renderCard(
	card: (stream: Stream) => ReactNode,
	stream: Stream,
	variables?: TestVariables | null
) {
	const Scope = variables === null ? undefined : scopeOf(variables);
	render(
		<TooltipProvider>{Scope ? <Scope>{card(stream)}</Scope> : card(stream)}</TooltipProvider>
	);
}

/** The card's Events tab text, in Rows unless @p view is the Text view. */
function eventsText(
	card: (stream: Stream) => ReactNode,
	stream: Stream,
	view: "rows" | "text" = "rows",
	variables?: TestVariables | null
): string {
	renderCard(card, stream, variables);
	const trigger = screen.getByRole("tab", { name: /events/i });
	trigger.focus();
	fireEvent.mouseDown(trigger);
	const rows = screen.queryByRole("radio", { name: /rows/i });
	if (view === "rows" && rows) fireEvent.click(rows);
	return screen.getByRole("tabpanel").textContent ?? "";
}

describe.each(CARDS)("the Events tab of %s, with a secret variable in scope", (_name, card) => {
	it("hides a value an event echoes in its row", () => {
		const text = eventsText(card, { node: nodeOf([bare(`{"token":"${SECRET}"}`)]) });

		expect(text).not.toContain(SECRET);
		expect(text).toContain(`{"token":"${M}"}`);
	});

	it("hides a secret split across events that carry text, in the reply and every row", () => {
		const items = [token("Key: s3cr"), token("3t-ke"), token("y-9f2"), token(" done")];
		const stream = { node: nodeOf(items, { streamText: `Key: ${SECRET} done` }) };

		expect(eventsText(card, stream, "text")).toContain(`Key: ${M} done`);
		cleanup();
		const rows = eventsText(card, stream);
		expect(rows).not.toMatch(/s3cr|3t-ke|y-9f2/);
		expect(rows).toContain(" done");
	});

	it("hides each run of four or more of a secret split across events with no text", () => {
		const items = [bare('{"d":"s3cr3t"}'), bare('{"d":"-key-9f2"}'), bare('{"d":"s3c"}')];
		const rows = eventsText(card, { node: nodeOf(items) });

		expect(rows).not.toMatch(/s3cr3t|-key-9f2/);
		expect(rows).toContain('{"d":"s3c"}');
	});

	it.each([
		["a list that is a prefix of the stream", { eventsTruncated: true }, false],
		["a list parsed from a cut body", {}, true],
	])("hides the prefix of a secret %s ends in", (_cut, more, bodyCut) => {
		const node = nodeOf([bare("first"), bare('{"d":"s3')], more);

		expect(eventsText(card, { node, bodyCut })).toContain(`{"d":"${M}`);
	});

	it("leaves the same ending alone when the list ended whole", () => {
		const node = nodeOf([bare("first"), bare('{"d":"s3')]);

		expect(eventsText(card, { node })).toContain('{"d":"s3');
	});
});

describe.each(CARDS)("the Events tab of %s drawn as stored", (_name, card) => {
	const stream = { node: nodeOf([bare(`{"token":"${SECRET}"}`)]) };

	it("keeps a value whose variable is not marked secret", () => {
		const text = eventsText(card, stream, "rows", { apiKey: { value: SECRET } });

		expect(text).toContain(`{"token":"${SECRET}"}`);
	});

	it("keeps it under no scope", () => {
		expect(eventsText(card, stream, "rows", null)).toContain(`{"token":"${SECRET}"}`);
	});
});

/** A secret split over three frames, each carried by a token event, and the body they are parsed from. */
const SPLIT = [token("Key: s3cr"), token("3t-ke"), token("y-9f2")];
const SPLIT_STREAM: Stream = {
	node: nodeOf(SPLIT),
	body: SPLIT.map((event) => `data: ${event.data}\n\n`).join(""),
};

/** The card's body as its viewer draws it on opening. */
function bodyText(card: (stream: Stream) => ReactNode, variables?: TestVariables | null): string {
	renderCard(card, SPLIT_STREAM, variables);
	return screen.getAllByTestId("code-editor").pop()?.textContent ?? "";
}

describe.each(CARDS)("the body of %s's stream", (_name, card) => {
	it("hides a secret split across its frames, as the rows do", () => {
		const text = bodyText(card);

		expect(text).not.toMatch(/s3cr|3t-ke|y-9f2/);
		expect(text).toBe(`data: ${M}\n\n`.repeat(3));
	});

	it.each([
		["a variable not marked secret", { apiKey: { value: SECRET } }],
		["no scope", null],
	] as const)("keeps the frames under %s", (_case, variables) => {
		expect(bodyText(card, variables)).toBe(SPLIT_STREAM.body);
	});
});
