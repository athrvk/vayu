/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { describe, expect, test, vi } from "vitest";
import type { McpSafetyConfig } from "./config.js";
import { ALLOW_API, REVEAL, read, runClient } from "./tools.withholding.testkit.js";

/** One token event as a relay serves it: its `text`, and the `data` that text was read from. */
const token = (text: string, extra: Record<string, unknown> = {}) => ({
	event: "token",
	data: JSON.stringify({ t: text }),
	text,
	...extra,
});

const WITHHELD = { event: "token", data: "<redacted>", text: "<redacted>" };

/** Every fragment of the split secret below, none of which any withheld row may show. */
const FRAGMENTS = ["glob-", "sec", "ret-1"];

const expectNoFragment = (rows: unknown) => {
	const shown = JSON.stringify(rows);
	for (const fragment of FRAGMENTS) expect(shown, fragment).not.toContain(fragment);
};

/** `run_request`'s answer for a streamed read that collected @p events and stopped as @p stop says. */
const readEvents = async (
	events: Array<Record<string, unknown>>,
	stop: { completed: boolean; capReached: boolean },
	options: { rowless?: boolean; safety?: Partial<McpSafetyConfig> } = {}
) => {
	const client = runClient({
		composeRequest: vi.fn().mockResolvedValue({
			method: "GET",
			url: "https://api.example.com/v1",
			stream: true,
			streamTextPath: "$.t",
		}),
		executeRequest: vi
			.fn()
			.mockResolvedValue({ runId: "run_s", eventsUrl: "/runs/run_s/events" }),
		consumeStreamEvents: vi.fn().mockResolvedValue({ events, ...stop }),
	});
	const args = { requestId: "req_1", ...(options.rowless && { events: false }) };
	return (await read("run_request", client, { ...ALLOW_API, ...options.safety }, args)).body;
};

const ENDED = { completed: true, capReached: false };

// The global secret `glob-secret-1`, split over three token events between two that hold none of it.
// Mutation check: return `masked` for every row in `withholdStreamEvents` (no span mapping) and the
// split cases read each fragment back.
describe("run_request's event rows when a secret spans several events (#4157)", () => {
	const split = [
		token("hello "),
		token("key glob-"),
		token("sec"),
		token("ret-1"),
		token(" bye"),
	];

	test("withholds every row the secret crosses, completed read, default events", async () => {
		const body = await readEvents(split, ENDED);
		expect(body.events).toEqual([split[0], WITHHELD, WITHHELD, WITHHELD, split[4]]);
		expectNoFragment(body.events);
		expect(body.text).toBe("hello key <redacted> bye");
	});

	test("withholds a flagged row by the span all the events join, with events false", async () => {
		const flagged = { isError: true };
		const events = [
			token("key glob-"),
			token("sec", flagged),
			token("ret-1"),
			token("rate limited", flagged),
		];
		const body = await readEvents(events, ENDED, { rowless: true });
		// Alone, `sec` matches no form: the span is found over every event, not the flagged ones.
		expect(body.errorEvents).toEqual([{ ...WITHHELD, ...flagged }, events[3]]);
		expect(body.errorEventCount).toBe(2);
		expect(body).not.toHaveProperty("events");
		expectNoFragment(body.errorEvents);
	});

	// Mutation check: drop the cut tail's span and the stopped reads show `glob-` and `sec`.
	test.each([
		["the cap", { completed: false, capReached: true }],
		["the budget", { completed: false, capReached: false }],
	])("withholds the rows a secret's prefix ends in when %s stopped the read", async (_, stop) => {
		const body = await readEvents(split.slice(0, 3), stop);
		expect(body.events).toEqual([split[0], WITHHELD, WITHHELD]);
		expectNoFragment(body.events);
		expect(body.text).toBe("hello key <redacted>");
	});

	test("reads a prefix as stored when the stream ended on its own", async () => {
		const body = await readEvents(split.slice(0, 3), ENDED);
		expect(body.events).toEqual(split.slice(0, 3));
	});

	test("reads a non-secret split as stored", async () => {
		const events = [token("key glob-"), token("sec"), token("ond")];
		const body = await readEvents(events, ENDED);
		expect(body.events).toEqual(events);
	});

	// Mutation check: drop the `insideOne` exemption and this row reads `<redacted>` whole.
	test("masks a secret inside one event in place, keeping the rest of the row", async () => {
		const body = await readEvents([token("a glob-secret-1 b")], ENDED);
		expect(body.events).toEqual([
			{ event: "token", data: '{"t":"a <redacted> b"}', text: "a <redacted> b" },
		]);
	});

	test("returns every row as stored with reveal on", async () => {
		const cut = { completed: false, capReached: true };
		const ended = await readEvents(split, ENDED, { safety: REVEAL });
		expect(ended.events).toEqual(split);
		const stopped = await readEvents(split.slice(0, 3), cut, { rowless: true, safety: REVEAL });
		expect(stopped.text).toBe("hello key glob-sec");
	});
});
