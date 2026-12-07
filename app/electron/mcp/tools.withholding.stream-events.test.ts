/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { describe, expect, test, vi } from "vitest";
import type { McpSafetyConfig } from "./config.js";
import type { EngineClient } from "./engine-client.js";
import { RUN_REPORT_RESOURCE } from "./resources.js";
import { ctxWith, page } from "./tools.testkit.js";
import {
	ALLOW_API,
	REVEAL,
	read,
	runClient,
	STREAM_ENDED as ENDED,
} from "./tools.withholding.testkit.js";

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

interface ReadOptions {
	rowless?: boolean;
	safety?: Partial<McpSafetyConfig>;
	/** Engine reads to replace, a scope holding another secret among them. */
	client?: Partial<Record<keyof EngineClient, unknown>>;
}

/** `run_request`'s answer for a streamed read that collected @p events and stopped as @p stop says. */
const readEvents = async (
	events: Array<Record<string, unknown>>,
	stop: Record<string, unknown>,
	options: ReadOptions = {}
) => {
	const client = runClient({
		...options.client,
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

const CAPPED = { completed: false, capReached: true };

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
		["the cap", CAPPED],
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

	// Every reason but `completed` is the engine cutting the stream, and a frame with no readable
	// reason is judged the same way. Mutation check: decide on `consumed.completed` alone in
	// `runStreamingRequest` and these read `glob-` and `sec` back.
	test.each([
		"stopped",
		"shutdown",
		"maxStreamEvents",
		"maxStreamDurationMs",
		"idleTimeout",
		"error",
	])(
		"masks a prefix as cut when the engine ended the stream with reason %s",
		async (endReason) => {
			const body = await readEvents(split.slice(0, 3), { ...ENDED, endReason });
			expect(body.events).toEqual([split[0], WITHHELD, WITHHELD]);
			expectNoFragment(body.events);
			expect(body.text).toBe("hello key <redacted>");
		}
	);

	test("masks a prefix as cut when the completion frame carried no reason", async () => {
		const body = await readEvents(split.slice(0, 3), { completed: true, capReached: false });
		expect(body.events).toEqual([split[0], WITHHELD, WITHHELD]);
		expect(body.text).toBe("hello key <redacted>");
	});

	// Mutation check: drop the zero-length guard in `withholdStreamEvents` and both rows inside the
	// span read `<redacted>` and gain a `text`.
	test("keeps a textless row inside a split secret as stored", async () => {
		const ping = { event: "ping" };
		const failure = { event: "message", data: '{"error":"overloaded"}', isError: true };
		const events = [token("key glob-"), ping, failure, token("sec"), token("ret-1")];
		const rows = await readEvents(events, ENDED);
		expect(rows.events).toEqual([WITHHELD, ping, failure, WITHHELD, WITHHELD]);
		const rowless = await readEvents(events, ENDED, { rowless: true });
		expect(rowless.errorEvents).toEqual([failure]);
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

	// Mutation check: step the scan past each match (`at + form.length`) and the second row reads
	// `XYZ`, half the secret.
	test("finds a form's overlapping occurrence across a boundary", async () => {
		const getGlobals = vi.fn().mockResolvedValue({
			id: "globals",
			variables: { rep: { value: "XYZXYZ", secret: true, enabled: true } },
		});
		const body = await readEvents([token("aXYZXYZ"), token("XYZ")], ENDED, {
			client: { getGlobals },
		});
		expect(body.events).toEqual([WITHHELD, WITHHELD]);
	});

	test("withholds a stopped read's last row ending in a whole form", async () => {
		const body = await readEvents([token("hello "), token("a glob-secret-1")], CAPPED);
		expect(body.events).toEqual([token("hello "), WITHHELD]);
	});

	// The cut tail's one-character false positive: `big` ends in `g`, the first character of
	// `glob-secret-1`, so a stopped read withholds it; `world` ends in no form's first character.
	test("withholds a non-secret row only where a stopped read ends in a form's first character", async () => {
		const over = await readEvents([token("hello "), token("big")], CAPPED);
		expect(over.events).toEqual([token("hello "), WITHHELD]);
		const clean = await readEvents([token("hello "), token("world")], CAPPED);
		expect(clean.events).toEqual([token("hello "), token("world")]);
	});

	test("returns every row as stored with reveal on", async () => {
		const ended = await readEvents(split, ENDED, { safety: REVEAL });
		expect(ended.events).toEqual(split);
		const stopped = await readEvents(split.slice(0, 3), CAPPED, {
			rowless: true,
			safety: REVEAL,
		});
		expect(stopped.text).toBe("hello key glob-sec");
	});
});

/** A stored stream's `events` node as the engine parses it back out of the body. */
const eventsNode = (items: Array<Record<string, unknown>>) => ({
	items,
	streamText: items.map((item) => item.text).join(""),
	totalEvents: items.length,
	eventsTruncated: false,
});

type StoredItems = Array<Record<string, unknown>>;

/** What a stored stream fixture overrides: its `response` node's members, and its `events` node's. */
interface StoredOverrides {
	response?: Record<string, unknown>;
	node?: Record<string, unknown>;
}

/** A report whose one trace holds @p items, its nodes marked as @p overrides says. */
const reportOf = (items: StoredItems, { response, node }: StoredOverrides = {}) => ({
	metadata: { runId: "run_1", status: "completed" },
	summary: { totalRequests: 1 },
	results: [
		{
			id: 1,
			statusCode: 200,
			trace: {
				request: { method: "GET", url: "https://api.example.com/v1" },
				response: { body: "data: {}\n\n", ...response },
				events: { ...eventsNode(items), ...node },
			},
		},
	],
});

/** A stored stream as a read serves it: the `events` node, and the `body` it was parsed from. */
interface StoredStream {
	events: { items: StoredItems; streamText?: string };
	body: unknown;
}

type Trace = { response: { body: unknown }; events: StoredStream["events"] };

const traceStream = (trace: Trace): StoredStream => ({
	events: trace.events,
	body: trace.response.body,
});

/** Each surface that serves a stored stream: get_run_report, get_run_samples, the report resource. */
const STORED_STREAMS: Array<
	[string, (items: StoredItems, overrides?: StoredOverrides) => Promise<StoredStream>]
> = [
	[
		"get_run_report",
		async (items, overrides) => {
			const client = runClient({
				getRunReport: vi.fn().mockResolvedValue(reportOf(items, overrides)),
			});
			const { body } = await read("get_run_report", client, undefined, { runId: "run_1" });
			return traceStream(body.results[0].trace);
		},
	],
	[
		"get_run_samples",
		async (items, { response, node } = {}) => {
			const sample = {
				resultId: 1,
				response: {
					body: "data: {}",
					...response,
					events: { ...eventsNode(items), ...node },
				},
			};
			const client = runClient({ getRunSamples: vi.fn().mockResolvedValue(page([sample])) });
			const { body } = await read("get_run_samples", client, undefined, { runId: "run_1" });
			const served = body.data[0].response;
			return { events: served.events, body: served.body };
		},
	],
	[
		"the report resource",
		async (items, overrides) => {
			const client = runClient({
				getRunReport: vi.fn().mockResolvedValue(reportOf(items, overrides)),
			});
			const report = (await RUN_REPORT_RESOURCE.read(ctxWith(client), "run_1")) as {
				results: Array<{ trace: Trace }>;
			};
			return traceStream(report.results[0].trace);
		},
	],
];

/** The stored list after each surface that serves it. */
const STORED_READS = STORED_STREAMS.map(
	([name, readStream]) =>
		[
			name,
			async (items: StoredItems, response?: Record<string, unknown>) =>
				(await readStream(items, { response })).events.items,
		] as const
);

// Mutation check: return `masked` as it stands from `withholdStoredStreamEvents` (no span mapping
// for a stored list) and the split cases read each fragment back; pass `endedWhole` true for a cut
// list and the cut case reads `glob-` and `sec`.
describe.each(STORED_READS)(
	"%s's stored events when a secret spans several items (#4163)",
	(_, readItems) => {
		const split = [
			token("hello "),
			token("key glob-"),
			token("sec"),
			token("ret-1"),
			token(" bye"),
		];

		test("withholds every item the secret crosses", async () => {
			const items = await readItems(split);
			expect(items).toEqual([split[0], WITHHELD, WITHHELD, WITHHELD, split[4]]);
			expectNoFragment(items);
		});

		test("withholds the items a secret's prefix ends a cut body in", async () => {
			const items = await readItems(split.slice(0, 3), { bodyCapped: true });
			expect(items).toEqual([split[0], WITHHELD, WITHHELD]);
			expectNoFragment(items);
		});

		test("reads a non-secret split as stored", async () => {
			const items = [token("key glob-"), token("sec"), token("ond")];
			expect(await readItems(items)).toEqual(items);
		});

		// The fixture's node carries no `endReason`, as a load sample's does not.
		test("reads a prefix as stored when the list ended whole", async () => {
			expect(await readItems(split.slice(0, 3))).toEqual(split.slice(0, 3));
		});
	}
);

/** One event with no `text`: a request with no `streamTextPath`, or a payload its path does not read. */
const frame = (data: string, extra: Record<string, unknown> = {}) => ({
	event: "message",
	data,
	...extra,
});

const frames = (datas: string[], extra: Record<string, unknown> = {}) =>
	datas.map((data) => frame(data, extra));

const SECRET = "glob-secret-1";

/** Every four-character run of the global secret, none of which a masked row may show. */
const SECRET_RUNS = Array.from({ length: SECRET.length - 3 }, (_, at) => SECRET.slice(at, at + 4));

const expectNoRun = (rows: unknown) => {
	const shown = JSON.stringify(rows);
	for (const run of SECRET_RUNS) expect(shown, run).not.toContain(run);
};

const R = "<redacted>";

/** Streams of events with no `text` that split the global secret: each one's `data` as served and as read. */
const SPLIT_DATA: Array<[string, string[], string[]]> = [
	[
		"two rows",
		['{"delta":"key glob-se"}', '{"delta":"cret-1 ok"}'],
		[`{"delta":"key ${R}"}`, `{"delta":"${R} ok"}`],
	],
	[
		"three rows of four characters or more",
		['{"delta":"key glob"}', '{"delta":"-secr"}', '{"delta":"et-1"}'],
		[`{"delta":"key ${R}"}`, `{"delta":"${R}"}`, `{"delta":"${R}"}`],
	],
	// The middle row's three characters stay: the owner's floor for a fragment.
	[
		"three rows, one under four characters",
		['{"t":"key glob-"}', '{"t":"sec"}', '{"t":"ret-1"}'],
		[`{"t":"key ${R}"}`, '{"t":"sec"}', `{"t":"${R}"}`],
	],
	// Each piece is under four characters, so only the match over the joined `data` finds them.
	[
		"a bare token stream",
		["hi gl", "ob-", "sec", "ret", "-1 ok"],
		[`hi ${R}`, R, R, R, `${R} ok`],
	],
];

/** Streams of events with no `text` that read as stored. */
const KEPT_DATA: Array<[string, string[]]> = [
	[
		"runs of three characters or fewer between JSON framing",
		['{"t":"glo"}', '{"t":"b-s"}', '{"t":"ecr"}', '{"t":"et-"}', '{"t":"1"}'],
	],
	["a stream holding no secret", ['{"delta":"hello "}', '{"delta":"world"}']],
];

// Mutation check: return `event` unchanged from `maskEventFragments` (no fragment pass) and
// every split case reads its runs back; drop `joinedDataRanges` and the bare token stream does.
describe("run_request's event rows with no text when a secret spans several (#4162)", () => {
	test.each(SPLIT_DATA)("masks every run of four or more in %s", async (_, served, read) => {
		const body = await readEvents(frames(served), ENDED);
		expect(body.events).toEqual(frames(read));
		expectNoRun(body.events);
	});

	test.each(SPLIT_DATA)(
		"masks %s flagged as errors, with events false",
		async (_, served, read) => {
			const flagged = { isError: true };
			const body = await readEvents(frames(served, flagged), ENDED, { rowless: true });
			expect(body.errorEvents).toEqual(frames(read, flagged));
			expectNoRun(body.errorEvents);
		}
	);

	test.each(KEPT_DATA)("reads %s as stored", async (_, served) => {
		const body = await readEvents([...frames(served), { event: "ping" }], ENDED);
		expect(body.events).toEqual([...frames(served), { event: "ping" }]);
	});

	test("masks a run a secret shares, overlapping runs as one marker", async () => {
		const body = await readEvents(frames(['{"delta":"secretary"}']), ENDED);
		expect(body.events).toEqual(frames([`{"delta":"${R}ary"}`]));
	});

	test("masks the rows with no text in a stream whose other rows have it", async () => {
		const failure = frame('{"error":"glob-secr"}', { isError: true });
		const body = await readEvents([token("key glob-"), failure], ENDED);
		expect(body.events).toEqual([token("key glob-"), { ...failure, data: `{"error":"${R}"}` }]);
	});

	// Mutation check: drop `dataTruncated` from the cut test in `maskEventFragment` and the
	// last `g` reads back.
	test("keeps the cut tail of a row the per-event cap cut", async () => {
		const cut = { dataTruncated: true };
		const body = await readEvents(frames(["key glob z g"], cut), ENDED);
		expect(body.events).toEqual(frames([`key ${R} z ${R}`], cut));
	});

	test("returns the rows as stored with reveal on", async () => {
		const served = frames(SPLIT_DATA[0][1]);
		const body = await readEvents(served, ENDED, { safety: REVEAL });
		expect(body.events).toEqual(served);
	});
});

describe.each(STORED_READS)("%s's stored items with no text (#4162)", (_, readItems) => {
	test.each(SPLIT_DATA)("masks every run of four or more in %s", async (_, served, read) => {
		const items = await readItems(frames(served));
		expect(items).toEqual(frames(read));
		expectNoRun(items);
	});

	test.each(KEPT_DATA)("reads %s as stored", async (_, served) => {
		expect(await readItems(frames(served))).toEqual(frames(served));
	});

	// Mutation check: pass `lastCut` false from `withholdStoredStreamEvents` and the last `g` reads back.
	test("keeps the cut tail of the last item a cut body ended", async () => {
		const items = await readItems(frames(["hello", "glob z g"]), { bodyCapped: true });
		expect(items).toEqual(frames(["hello", `${R} z ${R}`]));
	});
});

/** Every way a stored list says its stream did not end whole: each reason but `completed`, and the list's own flag. */
const UNWHOLE_LISTS: Array<[string, Record<string, unknown>]> = [
	...[
		"stopped",
		"shutdown",
		"maxStreamEvents",
		"maxStreamDurationMs",
		"idleTimeout",
		"error",
	].map((endReason): [string, Record<string, unknown>] => [`reason ${endReason}`, { endReason }]),
	["eventsTruncated", { eventsTruncated: true }],
];

/** The lists that ended whole: reason `completed`, and no reason at all (a load sample's node). */
const WHOLE_LISTS: Array<[string, Record<string, unknown>]> = [
	["reason completed", { endReason: "completed" }],
	["no reason", {}],
];

/** A stream the transfer's own end cut inside a frame: the engine flushes it unterminated, unmarked. */
const CUT_FRAME = '{"t":"key gl';
const CUT_FRAME_BODY = `data: {"t":"hello "}\n\ndata: ${CUT_FRAME}`;

// Mutation check: drop the `endReason` test from `storedStreamCut` and the reason cases read
// `glob-`, `sec` and `gl` back; drop the `eventsTruncated` test and the flag's case does; skip the
// `response` hand-down in `withholdRunMember` and a trace's body keeps its `gl`.
describe.each(STORED_STREAMS)(
	"%s's stored stream that did not end whole (#4162)",
	(_, readStream) => {
		const prefix = [token("hello "), token("key glob-"), token("sec")];

		test.each(UNWHOLE_LISTS)(
			"withholds the items and streamText a secret's prefix ends in, %s",
			async (_, node) => {
				const { events } = await readStream(prefix, { node });
				expect(events.items).toEqual([prefix[0], WITHHELD, WITHHELD]);
				expectNoFragment(events.items);
				expect(events.streamText).toBe("hello key <redacted>");
			}
		);

		test.each(UNWHOLE_LISTS)(
			"masks the body and the last item a frame cut by the transfer's end, %s",
			async (_, node) => {
				const items = [token("hello "), frame(CUT_FRAME)];
				const stream = await readStream(items, {
					response: { body: CUT_FRAME_BODY },
					node,
				});
				expect(stream.events.items).toEqual([items[0], frame(`{"t":"key ${R}`)]);
				expect(stream.body).toBe(`data: {"t":"hello "}\n\ndata: {"t":"key ${R}`);
			}
		);

		test.each(WHOLE_LISTS)("reads a list that ended whole as stored, %s", async (_, node) => {
			const ended = await readStream(prefix, { node });
			expect(ended.events.items).toEqual(prefix);
			expect(ended.events.streamText).toBe("hello key glob-sec");
			const items = [token("hello "), frame(CUT_FRAME)];
			const cut = await readStream(items, { response: { body: CUT_FRAME_BODY }, node });
			expect(cut.events.items).toEqual(items);
			expect(cut.body).toBe(CUT_FRAME_BODY);
		});
	}
);

// A live frame the transfer's own end cut carries no marker, so the run rule is what masks it, and a
// prefix of one to three characters stays, the owner's floor. Mutation check: find no range in
// `maskEventFragment` and the stopped frame reads `glob-se` back.
describe("run_request's frame cut by the transfer's own end (#4162)", () => {
	test.each(["stopped", "maxStreamDurationMs", "idleTimeout", "error"])(
		"masks the runs of four or more in the last frame, reason %s",
		async (endReason) => {
			const events = [token("hello "), frame('{"t":"key glob-se')];
			const body = await readEvents(events, { ...ENDED, endReason });
			expect(body.events).toEqual([events[0], frame(`{"t":"key ${R}`)]);
			expectNoRun(body.events);
		}
	);

	test("keeps a prefix under four characters", async () => {
		const events = [token("hello "), frame(CUT_FRAME)];
		const body = await readEvents(events, { ...ENDED, endReason: "stopped" });
		expect(body.events).toEqual(events);
	});
});

/** A token event whose payload carries @p other beside the `t` member its path reads. */
const tokenWith = (text: string, other: Record<string, unknown>) => ({
	event: "token",
	data: JSON.stringify({ t: text, ...other }),
	text,
});

/** Token events that split the global secret across a member their path does not read: as served and as read. */
const OTHER_MEMBER: Array<[string, StoredItems, StoredItems]> = [
	[
		"a member the path does not read",
		[tokenWith("hello", { id: "glob-se" }), tokenWith(" world", { id: "cret-1" })],
		[
			{ event: "token", data: `{"t":"hello","id":"${R}"}`, text: "hello" },
			{ event: "token", data: `{"t":" world","id":"${R}"}`, text: " world" },
		],
	],
	[
		"an event's sourceId and event name",
		[
			{ ...token("hello"), sourceId: "glob-sec" },
			{ ...token(" world"), event: "ret-1" },
		],
		[
			{ ...token("hello"), sourceId: R },
			{ ...token(" world"), event: R },
		],
	],
];

// Mutation check: skip an event with text in `maskEventFragments` and every case reads its runs
// back; drop the `readTextRanges` filter and "reads a non-secret split as stored" masks `glob`.
describe("run_request's event rows with text and a secret outside it (#4162)", () => {
	test.each(OTHER_MEMBER)("masks every run of four or more in %s", async (_, served, shown) => {
		const body = await readEvents(served, ENDED);
		expect(body.events).toEqual(shown);
		expectNoRun(body.events);
	});

	test.each(OTHER_MEMBER)(
		"masks %s flagged as errors, with events false",
		async (_, served, shown) => {
			const flagged = { isError: true };
			const body = await readEvents(
				served.map((event) => ({ ...event, ...flagged })),
				ENDED,
				{ rowless: true }
			);
			expect(body.errorEvents).toEqual(shown.map((event) => ({ ...event, ...flagged })));
		}
	);

	test("keeps the part of data its text spells, which the span rule judges", async () => {
		const events = [tokenWith("glob-secret-2", { n: 1 })];
		const body = await readEvents(events, ENDED);
		expect(body.events).toEqual(events);
	});
});

describe.each(STORED_READS)(
	"%s's stored items with text and a secret outside it (#4162)",
	(_, readItems) => {
		test.each(OTHER_MEMBER)(
			"masks every run of four or more in %s",
			async (_, served, shown) => {
				const items = await readItems(served);
				expect(items).toEqual(shown);
				expectNoRun(items);
			}
		);
	}
);

/** The global secret split over three frames, each frame's payload on one `data:` line. */
const THREE_FRAME_BODY = 'data: {"t":"key glob-"}\n\ndata: {"t":"sec"}\n\ndata: {"t":"ret-1"}\n\n';

/** One `data:` line per item: the body the engine parses the items back out of. */
const bodyOf = (items: StoredItems) => items.map((item) => `data: ${item.data}\n\n`).join("");

/** A frame whose payload sits on two `data:` lines, which the parser joins with a line feed. */
const twoLineFrame = (head: string, rest: string) => ({
	served: `data: ${head}\ndata: ${rest}\n\n`,
	item: frame(`${head}\n${rest}`),
});

// Mutation check: return `body` unmasked from `maskStreamBody` and every masked case reads `glob`
// back; return `maskUnmappedBody` over the whole body for mapped events too and the span-mapped
// case reads `sec` back.
describe.each(STORED_STREAMS)(
	"%s's stored stream body when a secret spans its frames (#4174)",
	(_, readStream) => {
		test("masks each frame the secret spans as its item's data reads", async () => {
			const items = [token("key glob-"), token("sec"), token("ret-1")];
			expect(bodyOf(items)).toBe(THREE_FRAME_BODY);
			const stream = await readStream(items, { response: { body: THREE_FRAME_BODY } });
			expect(stream.events.items).toEqual([WITHHELD, WITHHELD, WITHHELD]);
			expect(stream.body).toBe(`data: ${R}\n\ndata: ${R}\n\ndata: ${R}\n\n`);
			expectNoFragment(stream.body);
		});

		test("masks every run of four or more where no item maps to a frame", async () => {
			const twoLine = [
				twoLineFrame('{"t":', '"key glob-"}'),
				twoLineFrame('{"t":', '"sec"}'),
				twoLineFrame('{"t":', '"ret-1"}'),
			];
			const body = twoLine.map((each) => each.served).join("");
			const stream = await readStream(
				twoLine.map((each) => each.item),
				{ response: { body } }
			);
			expect(stream.body).toBe(
				`data: {"t":\ndata: "key ${R}"}\n\ndata: {"t":\ndata: "sec"}\n\n` +
					`data: {"t":\ndata: "${R}"}\n\n`
			);
			expectNoRun(stream.body);
		});

		test("masks every run of four or more in a body whose list holds no item", async () => {
			const stream = await readStream([], {
				response: { body: THREE_FRAME_BODY },
				node: { totalEvents: 3 },
			});
			expect(stream.body).toBe(
				`data: {"t":"key ${R}"}\n\ndata: {"t":"sec"}\n\ndata: {"t":"${R}"}\n\n`
			);
		});

		test("masks a run in the lines around a frame's data", async () => {
			const item = { ...token("hi"), sourceId: "glob-sec" };
			const body = `event: token\nid: glob-sec\n${bodyOf([item])}`;
			const stream = await readStream([item], { response: { body } });
			expect(stream.events.items).toEqual([{ ...item, sourceId: R }]);
			expect(stream.body).toBe(`event: token\nid: ${R}\ndata: {"t":"hi"}\n\n`);
		});

		test("masks a secret inside one frame in place", async () => {
			const items = [token("a glob-secret-1 b")];
			const stream = await readStream(items, { response: { body: bodyOf(items) } });
			expect(stream.body).toBe(`data: {"t":"a ${R} b"}\n\n`);
		});

		test.each([
			["a split that is not a secret", [token("key glob-"), token("sec"), token("ond")]],
			["runs of three characters or fewer", frames(['{"t":"glo"}', '{"t":"b-s"}'])],
		])("reads %s as stored", async (_, items) => {
			const body = bodyOf(items);
			expect((await readStream(items, { response: { body } })).body).toBe(body);
		});

		// Mutation check: mask a base64 body by whole spellings alone in `maskBodyBytes` and the
		// decoded body reads `glob` back.
		test("masks the runs in a base64 body's bytes", async () => {
			const items = [token("key glob-"), token("sec"), token("ret-1")];
			const stream = await readStream(items, {
				response: {
					body: Buffer.from(THREE_FRAME_BODY).toString("base64"),
					bodyEncoding: "base64",
				},
			});
			const decoded = Buffer.from(stream.body as string, "base64").toString("utf8");
			expect(decoded).toBe(
				`data: {"t":"key ${R}"}\n\ndata: {"t":"sec"}\n\ndata: {"t":"${R}"}\n\n`
			);
		});
	}
);
