/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The tail mask of the run-output rule (#4142), in its own file because `withhold.test.ts` is held at
 * its recorded size. The engine cuts a stored body at `maxTraceBodyBytes` before any mask, so a
 * secret it went through leaves a prefix of itself at the end of the text, which no whole-value
 * match finds. On the engine's marker (`rawRequestTruncated` for the body half of `rawRequest`,
 * `bodyTruncated` or `bodyCapped` (#4144, the engine's read cap) for the sibling `body`) that prefix
 * is masked, down to one character. An event carries the same cut: an item marked `dataTruncated`
 * in its `data`, and the last item (`data`, `text`, `event`, `sourceId`) and `streamText` of an `events` list parsed
 * from a cut body, whose marker sits on the sibling `response` of a trace or on a sample's own.
 *
 * The renderer's `applyCut` is the same rule (`src/services/codegen/prepare.ts`); `electron/` cannot
 * import it, so `withhold.ts` holds a copy and the conformance block below runs both on one input.
 *
 * Mutation checks (each run, each failed, each restored): make `maskCutMember` return undefined and
 * every cut case fails while the uncut, other-field and header cases still pass; have `maskCutWireFrame`
 * cut the whole frame rather than its body half and the header-block case fails; start the tail scan at
 * length 2 and the one-character cases fail; drop the `bodyCapped` read in `isBodyCut` and the
 * `bodyCapped` cut cases fail while the `bodyTruncated` ones still pass; read `bodyCut` for
 * `rawRequest` (or the reverse) and the other-field cases fail; always return the
 * whole-value-first result and the prefix-overlap conformance case fails, always the tail-first one and
 * the straddle case fails; pass `false` for `cut` in `withholdBase64Body` and the base64 case fails; test `key === "body"`
 * rather than `BODY_MEMBERS.has(key)` in `maskCutMember` and the live-answer `bodyRaw` cut cases fail;
 * make `isCutParsedBody` return false and the parsed-body cut cases fail (#4149) while the uncut ones pass;
 * narrow it back to `typeof value === "number"` and the boolean and container cases fail, the numeric ones pass.
 * Drop `maskCutEvents` from `withholdRunMember` and every event cut case fails while the uncut ones
 * pass; set `dataCut` false and the per-event cap cases fail, stored and live; drop the sibling
 * `response` read from `eventsCut` and the trace and streamText cases fail while the sample ones
 * pass; leave the last item unmasked and the trace, sample and item `text` cases fail; mask
 * `streamText` by whole values only and the streamText cases fail. Drop the `response` branch of
 * `maskCutMember` and the cut mcp response cases (#4234) fail while the uncut and sibling ones pass.
 */

import { describe, expect, test } from "vitest";
import { createSecretMasker } from "@/services/codegen/prepare";
import { REDACTED_MARKER, secretForms, withholdRunOutput, type RunOutputRule } from "./withhold.js";

const SECRET = "s3cret-value";
const rule: RunOutputRule = { forms: secretForms([SECRET]), apiKeyHeaders: [] };

const FRAME_HEAD = "POST /x HTTP/1.1\r\nHost: h.test\r\nContent-Type: application/json\r\n\r\n";
const R = REDACTED_MARKER;

const rawRequestOf = (frame: string, cut: boolean) =>
	(
		withholdRunOutput(
			{ request: { rawRequest: frame, ...(cut ? { rawRequestTruncated: true } : {}) } },
			rule
		) as { request: { rawRequest: string } }
	).request.rawRequest;

const bodyOf = (node: Record<string, unknown>, theRule: RunOutputRule = rule) =>
	(withholdRunOutput(node, theRule) as { body: string }).body;

describe("a rawRequest body cut through a secret (#4142)", () => {
	test.each([
		["one character", '{"k":"s'],
		["mid-value", '{"k":"s3cret-'],
		["one short of whole", '{"k":"s3cret-valu'],
		["the whole value, no closing quote", '{"k":"s3cret-value'],
	])("masks the prefix the cut left: %s", (_name, body) => {
		expect(rawRequestOf(FRAME_HEAD + body, true)).toBe(`${FRAME_HEAD}{"k":"${R}`);
	});

	test("masks a whole value and the tail after it", () => {
		expect(rawRequestOf(`${FRAME_HEAD}{"a":"${SECRET}","b":"s3c`, true)).toBe(
			`${FRAME_HEAD}{"a":"${R}","b":"${R}`
		);
	});

	test("masks a partial percent-escape of a form", () => {
		const here: RunOutputRule = { forms: secretForms(["tok en&1"]), apiKeyHeaders: [] };
		const masked = withholdRunOutput(
			{ rawRequest: "POST / HTTP/1.1\r\n\r\nq=tok%2", rawRequestTruncated: true },
			here
		) as { rawRequest: string };
		expect(masked.rawRequest).toBe(`POST / HTTP/1.1\r\n\r\nq=${R}`);
	});

	test("leaves a cut that ends in ordinary text as it is", () => {
		const body = '{"region":"eu-1","note":"hel';
		expect(rawRequestOf(FRAME_HEAD + body, true)).toBe(FRAME_HEAD + body);
	});

	test("leaves an uncut body's last character, a prefix of the secret or not", () => {
		const body = '{"region":"eu-1","tag":"s';
		expect(rawRequestOf(FRAME_HEAD + body, false)).toBe(FRAME_HEAD + body);
	});

	test("never reads the header block for a prefix, whatever it ends in", () => {
		const frame = "POST / HTTP/1.1\r\nX-Note: s\r\nX-Other: s3cret-\r\n\r\n";
		expect(rawRequestOf(frame, true)).toBe(frame);
	});

	test("has no body half to cut without a blank line, and still masks whole values", () => {
		const frame = `POST / HTTP/1.1\r\nX-Note: ${SECRET} and s3c`;
		expect(rawRequestOf(frame, true)).toBe(`POST / HTTP/1.1\r\nX-Note: ${R} and s3c`);
	});

	test("keeps the request line and credential header masks beside the body's", () => {
		const masked = withholdRunOutput(
			{
				authHeaders: ["x-key"],
				authQueryParam: "sid",
				rawRequest: `POST /a?sid=q1 HTTP/1.1\r\nX-Key: abc\r\nHost: h\r\n\r\n{"k":"s3cr`,
				rawRequestTruncated: true,
			},
			rule
		) as { rawRequest: string };
		expect(masked.rawRequest).toBe(
			`POST /a?sid=${R} HTTP/1.1\r\nX-Key: ${R}\r\nHost: h\r\n\r\n{"k":"${R}`
		);
	});

	test("leaves a cut frame alone when no form is held", () => {
		const bare: RunOutputRule = { forms: [], apiKeyHeaders: [] };
		const node = { rawRequest: `${FRAME_HEAD}{"k":"s3c`, rawRequestTruncated: true };
		expect(withholdRunOutput(node, bare)).toEqual(node);
	});
});

describe("a body cut through a secret (#4142)", () => {
	test.each([
		["one character", "token=s"],
		["mid-value", "token=s3cret-"],
		["one short of whole", "token=s3cret-valu"],
	])("masks a trace body's prefix: %s", (_name, body) => {
		expect(bodyOf({ body, bodyTruncated: true })).toBe(`token=${R}`);
	});

	test.each(["request", "response"])("masks a script %s node's cut body", (side) => {
		const node = { body: '{"assertion":"s3cret-v', bodyTruncated: true, bodyBytes: 4096 };
		const masked = withholdRunOutput(
			{ scripts: { scriptRequests: [{ source: "pre", [side]: node }] } },
			rule
		) as { scripts: { scriptRequests: Array<Record<string, typeof node>> } };
		expect(masked.scripts.scriptRequests[0][side]).toEqual({
			body: `{"assertion":"${R}`,
			bodyTruncated: true,
			bodyBytes: 4096,
		});
	});

	test("leaves a cut that ends in ordinary text as it is", () => {
		const node = { body: '{"region":"eu-1","note":"hel', bodyTruncated: true };
		expect(bodyOf(node)).toBe(node.body);
	});

	test("leaves an uncut body's last character", () => {
		expect(bodyOf({ body: "tag=s" })).toBe("tag=s");
		expect(bodyOf({ body: "tag=s", bodyTruncated: false })).toBe("tag=s");
	});

	test.each([
		["one character", "token=s"],
		["mid-value", "token=s3cret-"],
		["one short of whole", "token=s3cret-valu"],
	])("masks the prefix of a body the engine's read cap cut: %s", (_name, body) => {
		expect(bodyOf({ body, bodyCapped: true })).toBe(`token=${R}`);
	});

	test("leaves a read-capped body that ends in ordinary text as it is", () => {
		const node = { body: '{"region":"eu-1","note":"hel', bodyCapped: true };
		expect(bodyOf(node)).toBe(node.body);
	});

	test("leaves the last character of a body neither marker names", () => {
		expect(bodyOf({ body: "tag=s", bodyCapped: false })).toBe("tag=s");
		expect(bodyOf({ body: "tag=s", bodyCapped: false, bodyTruncated: false })).toBe("tag=s");
	});

	test("masks a body both markers name", () => {
		expect(bodyOf({ body: "token=s3cr", bodyCapped: true, bodyTruncated: true })).toBe(
			`token=${R}`
		);
	});

	test("masks a form that is the prefix of a longer one, whole, and the longer one's tail", () => {
		const both: RunOutputRule = { forms: secretForms(["abcd", "abcdefgh"]), apiKeyHeaders: [] };
		expect(bodyOf({ body: "x=abcdefg", bodyTruncated: true }, both)).toBe(`x=${R}`);
	});

	test("never reads the marker text as a prefix of a form", () => {
		// `>` starts one form, and masking a whole value leaves `<redacted>` ending in it.
		const both: RunOutputRule = {
			forms: secretForms([SECRET, ">pw-secret"]),
			apiKeyHeaders: [],
		};
		expect(bodyOf({ body: `A ${SECRET}`, bodyTruncated: true }, both)).toBe(`A ${R}`);
	});
});

describe("a live answer's bodyRaw cut through a secret (#4146)", () => {
	const answerOf = (bodyRaw: string, cut: Record<string, boolean>) =>
		withholdRunOutput({ body: null, bodyRaw, bodyEncoding: "utf8", ...cut }, rule) as {
			bodyRaw: string;
		};

	describe.each([["bodyCapped"], ["bodyTruncated"]])("cut by %s", (marker) => {
		test.each([
			["one character", "token=s"],
			["mid-value", "token=s3cret-"],
			["one short of whole", "token=s3cret-valu"],
		])("masks the prefix the cut left: %s", (_name, bodyRaw) => {
			expect(answerOf(bodyRaw, { [marker]: true }).bodyRaw).toBe(`token=${R}`);
		});

		test("leaves a cut that ends in ordinary text as it is", () => {
			const bodyRaw = '{"region":"eu-1","note":"hel';
			expect(answerOf(bodyRaw, { [marker]: true }).bodyRaw).toBe(bodyRaw);
		});
	});

	test("leaves an uncut answer's last character", () => {
		expect(answerOf("tag=s", { bodyCapped: false }).bodyRaw).toBe("tag=s");
		expect(answerOf("tag=s", {}).bodyRaw).toBe("tag=s");
	});

	test("still masks a whole value in an uncut answer", () => {
		expect(answerOf(`t=${SECRET}`, { bodyCapped: false }).bodyRaw).toBe(`t=${R}`);
	});

	test("rawRequestTruncated leaves the bodyRaw's last character", () => {
		const node = { bodyRaw: "tag=s3c", bodyEncoding: "utf8", rawRequestTruncated: true };
		expect(withholdRunOutput(node, rule)).toEqual(node);
	});
});

describe("a live answer's parsed body, cut through a secret (#4149)", () => {
	const numeric = { forms: secretForms(["12345"]), apiKeyHeaders: [] } satisfies RunOutputRule;
	const answer = { body: 123, bodyRaw: "123", bodyEncoding: "utf8" };

	// Each cut text is a prefix of its secret that the engine still parses: a boolean, an array, an object.
	const parsedCuts: Array<[string, unknown, string, string]> = [
		["a number", 123, "123", "12345"],
		["true", true, "true", "trueblue42"],
		["false", false, "false", "falsetto-9"],
		["an array", [1, 2], "[1,2]", "[1,2]-tail"],
		["an object", { a: 1 }, '{"a":1}', '{"a":1}-tail'],
	];

	describe.each([["bodyCapped"], ["bodyTruncated"]])("cut by %s", (marker) => {
		test.each(parsedCuts)(
			"shows the secret's prefix in neither member: %s",
			(_name, body, bodyRaw, secret) => {
				const here: RunOutputRule = { forms: secretForms([secret]), apiKeyHeaders: [] };
				const node = { body, bodyRaw, bodyEncoding: "utf8", [marker]: true };
				expect(withholdRunOutput(node, here)).toEqual({ ...node, body: null, bodyRaw: R });
			}
		);

		test("nulls a boolean inside a sample's response too", () => {
			const here: RunOutputRule = { forms: secretForms(["trueblue42"]), apiKeyHeaders: [] };
			const masked = withholdRunOutput(
				{ samples: [{ response: { body: true, bodyRaw: "true", [marker]: true } }] },
				here
			) as { samples: Array<{ response: { body: unknown } }> };
			expect(masked.samples[0].response.body).toBeNull();
		});

		test("nulls the number inside a sample's response too", () => {
			const masked = withholdRunOutput(
				{ samples: [{ response: { ...answer, [marker]: true } }] },
				numeric
			) as { samples: Array<{ response: { body: unknown } }> };
			expect(masked.samples[0].response.body).toBeNull();
		});
	});

	describe.each([
		["flag false", { bodyCapped: false, bodyTruncated: false }],
		["flag absent", {}],
	])("an uncut answer, %s", (_name, flags) => {
		test.each(parsedCuts)("returns %s body as stored", (_kind, body, bodyRaw, secret) => {
			const here: RunOutputRule = { forms: secretForms([secret]), apiKeyHeaders: [] };
			const node = { body, bodyRaw, bodyEncoding: "utf8", ...flags };
			expect(withholdRunOutput(node, here)).toEqual(node);
		});
	});

	test("leaves a cut answer's other numbers and a string body alone", () => {
		const node = { body: "ok", bodyRaw: "ok", bodyCapped: true, bodyBytes: 2, status: 200 };
		expect(withholdRunOutput(node, numeric)).toEqual(node);
	});
});

describe("each marker covers its own field (#4142)", () => {
	test("rawRequestTruncated leaves the sibling body's last character", () => {
		const node = {
			rawRequest: `${FRAME_HEAD}{"k":"s3c`,
			rawRequestTruncated: true,
			body: "tag=s",
		};
		expect(withholdRunOutput(node, rule)).toEqual({
			...node,
			rawRequest: `${FRAME_HEAD}{"k":"${R}`,
		});
	});

	test("bodyTruncated leaves the sibling rawRequest's last character", () => {
		const node = { rawRequest: `${FRAME_HEAD}{"k":"s`, body: "tag=s3c", bodyTruncated: true };
		expect(withholdRunOutput(node, rule)).toEqual({ ...node, body: `tag=${R}` });
	});

	test("bodyCapped leaves the sibling rawRequest's last character", () => {
		const node = { rawRequest: `${FRAME_HEAD}{"k":"s`, body: "tag=s3c", bodyCapped: true };
		expect(withholdRunOutput(node, rule)).toEqual({ ...node, body: `tag=${R}` });
	});
});

describe("an mcp reply's final response cut through a secret (#4234)", () => {
	const RESULT_HEAD = '{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"';
	/** A trace's `response` node whose `mcp.response` ends in @p tail, @p mcp beside it. */
	const responseOf = (tail: string, mcp: Record<string, unknown>, node = {}) =>
		(
			withholdRunOutput(
				{ response: { ...node, mcp: { response: RESULT_HEAD + tail, ...mcp } } },
				rule
			) as { response: { mcp: { response: string } } }
		).response.mcp.response;

	test.each([
		["one character", "key s"],
		["mid-value", "key s3cret-"],
		["one short of whole", "key s3cret-valu"],
	])("masks the prefix responseTruncated marks: %s", (_name, tail) => {
		expect(responseOf(tail, { responseTruncated: true })).toBe(`${RESULT_HEAD}key ${R}`);
	});

	test("masks a whole value and the tail after it", () => {
		expect(responseOf(`${SECRET} and s3c`, { responseTruncated: true })).toBe(
			`${RESULT_HEAD}${R} and ${R}`
		);
	});

	test("leaves an uncut response's last character, and masks a whole value in it", () => {
		expect(responseOf(`${SECRET} tag s`, {})).toBe(`${RESULT_HEAD}${R} tag s`);
	});

	test("the response node's body markers leave mcp.response's last character", () => {
		const node = { body: "ok", bodyTruncated: true, bodyCapped: true };
		expect(responseOf("tag s", {}, node)).toBe(`${RESULT_HEAD}tag s`);
	});

	test("responseTruncated leaves the sibling message's last character", () => {
		const masked = withholdRunOutput(
			{ mcp: { response: "{}", responseTruncated: true, message: "tag s" } },
			rule
		) as { mcp: { message: string } };
		expect(masked.mcp.message).toBe("tag s");
	});
});

describe("a base64 body cut through a secret (#4142)", () => {
	const encode = (text: string) => Buffer.from(text, "latin1").toString("base64");
	const decode = (text: string) => Buffer.from(text, "base64").toString("latin1");

	test("masks the prefix in the decoded bytes, and still decodes", () => {
		// The engine keeps whole 4-character groups, so this is the encoding of a byte prefix.
		const body = encode("tok=s3cret-v");
		const masked = withholdRunOutput(
			{ body, bodyEncoding: "base64", bodyTruncated: true },
			rule
		) as { body: string };
		expect(decode(masked.body)).toBe(`tok=${R}`);
	});

	test("masks the prefix in a base64 body the engine's read cap cut", () => {
		const body = encode("tok=s3cret-v");
		const masked = withholdRunOutput(
			{ body, bodyEncoding: "base64", bodyCapped: true },
			rule
		) as {
			body: string;
		};
		expect(decode(masked.body)).toBe(`tok=${R}`);
	});

	test("leaves an uncut base64 body's last byte", () => {
		const body = encode("tok=s3cret-v");
		const masked = withholdRunOutput({ body, bodyEncoding: "base64" }, rule) as {
			body: string;
		};
		expect(masked.body).toBe(body);
	});
});

describe("withhold's tail mask equals the renderer's applyCut (#4142)", () => {
	const SPELLED = "tok en&1";
	test.each([
		["one character", [SPELLED], "body=t"],
		["mid-value", [SPELLED], "body=tok e"],
		["one short of whole", [SPELLED], "body=tok en&"],
		["a percent-encoded spelling", [SPELLED], "body=tok%20en"],
		["a partial percent-escape", [SPELLED], "body=tok%2"],
		["a whole value and a tail", [SPELLED], `${SPELLED} and tok`],
		["the JSON-escaped spelling", ['a"b4'], '{"v":"a\\'],
		["ordinary text at the end", [SPELLED], "body=region eu-1"],
		["a tail that is not a prefix", [SPELLED], "body=tok x"],
		["the cut ending the second secret", ["abcdef", "zz-secret"], "a=ab,b=zz-s"],
		["a form that is a prefix of a longer one", ["abcd", "abcdefgh"], "x=abcdefg"],
		["a form straddling another", ["cdef", "abcd"], "xabcde"],
		["no tail and no whole value", ["abcd"], "plain"],
		["nothing held", [], "body=t"],
	])("%s", (_name, secrets, text) => {
		const renderer = createSecretMasker(secrets, true, undefined, REDACTED_MARKER).applyCut(
			text
		);
		const here: RunOutputRule = { forms: secretForms(secrets), apiKeyHeaders: [] };
		expect(bodyOf({ body: text, bodyTruncated: true }, here)).toBe(renderer);
		expect(bodyOf({ body: text, bodyCapped: true }, here)).toBe(renderer);
	});
});

describe("an event cut through a secret (#4144)", () => {
	const CUTS = [
		["one character", '{"t":"s'],
		["mid-value", '{"t":"s3cret-'],
		["one short of whole", '{"t":"s3cret-valu'],
	] as const;
	const MASKED = `{"t":"${R}`;
	const WHOLE = { event: "message", data: `{"t":"${SECRET}"}` };
	const ENDS_IN_S = { event: "message", data: '{"t":"s' };

	type Events = { items: Array<Record<string, unknown>>; streamText?: string };
	const traceEventsOf = (trace: Record<string, unknown>) =>
		(withholdRunOutput({ trace }, rule) as { trace: { events: Events } }).trace.events;
	const sampleEventsOf = (response: Record<string, unknown>) =>
		(
			withholdRunOutput({ samples: [{ response }] }, rule) as {
				samples: Array<{ response: { events: Events } }>;
			}
		).samples[0].response.events;
	// A list that ended whole by its own account: a cut here comes from a body marker alone.
	const eventsNode = (items: Array<Record<string, unknown>>) => ({
		items,
		totalEvents: items.length,
		eventsTruncated: false,
		endReason: "completed",
	});

	test.each(CUTS)("masks an event the per-event cap cut, stored: %s", (_name, data) => {
		const cut = { event: "message", data, dataTruncated: true, dataBytes: 70000 };
		const events = traceEventsOf({
			response: { body: "data: x\n\n" },
			events: eventsNode([cut, ENDS_IN_S]),
		});
		expect(events.items[0]).toEqual({ ...cut, data: MASKED });
		expect(events.items[1]).toEqual(ENDS_IN_S);
	});

	test.each(CUTS)("masks an event the per-event cap cut, live: %s", (_name, data) => {
		const cut = { event: "message", data, dataTruncated: true, dataBytes: 70000 };
		const live = withholdRunOutput([WHOLE, cut, ENDS_IN_S], rule);
		expect(live).toEqual([
			{ ...WHOLE, data: `{"t":"${R}"}` },
			{ ...cut, data: MASKED },
			ENDS_IN_S,
		]);
	});

	test.each(
		CUTS.flatMap(([name, data]) => [
			[`bodyCapped, ${name}`, { bodyCapped: true }, data],
			[`bodyTruncated, ${name}`, { bodyTruncated: true }, data],
		])
	)("masks the last event of a trace whose body was cut: %s", (_name, marker, data) => {
		const body = `data: {"t":"a"}\n\ndata: ${data}`;
		const events = traceEventsOf({
			response: { body, ...marker },
			events: eventsNode([ENDS_IN_S, { event: "message", data }]),
		});
		expect(events.items).toEqual([ENDS_IN_S, { event: "message", data: MASKED }]);
	});

	test.each(CUTS)("masks the last event of a sample whose body was cut: %s", (_name, data) => {
		const events = sampleEventsOf({
			body: `data: ${data}`,
			bodyEncoding: "utf8",
			bodyTruncated: true,
			events: eventsNode([ENDS_IN_S, { event: "message", data }]),
		});
		expect(events.items).toEqual([ENDS_IN_S, { event: "message", data: MASKED }]);
	});

	test.each([
		["one character", "s"],
		["mid-value", "s3cret-"],
		["one short of whole", "s3cret-valu"],
	])("masks the streamText and withholds the last text of a cut stream: %s", (_name, tail) => {
		const events = traceEventsOf({
			response: { body: "data: 1\n\n", bodyCapped: true },
			events: {
				...eventsNode([{ event: "message", data: "1", text: `the key is ${tail}` }]),
				streamText: `reply: the key is ${tail}`,
			},
		});
		expect(events.streamText).toBe(`reply: the key is ${R}`);
		// The cut tail of the items' joined text withholds the item it reaches whole, as a stopped
		// read's row is (#4163).
		expect(events.items[0]).toEqual({ event: "message", data: R, text: R });
	});

	test.each([
		["one character", "s"],
		["mid-value", "s3cret-"],
		["one short of whole", "s3cret-valu"],
	])("masks the event and sourceId of the last frame of a cut stream: %s", (_name, tail) => {
		const events = traceEventsOf({
			response: { body: "data: 1\n\n", bodyCapped: true },
			events: eventsNode([{ event: tail, data: "1", sourceId: tail }]),
		});
		expect(events.items).toEqual([{ event: R, data: "1", sourceId: R }]);
	});

	test("reads an uncut stream's events as stored, whole values masked", () => {
		const node = {
			...eventsNode([WHOLE, ENDS_IN_S]),
			streamText: "the key is s",
		};
		expect(traceEventsOf({ response: { body: "data: x\n\n" }, events: node })).toEqual({
			...node,
			items: [{ ...WHOLE, data: `{"t":"${R}"}` }, ENDS_IN_S],
		});
		expect(sampleEventsOf({ body: "data: x", bodyTruncated: false, events: node })).toEqual({
			...node,
			items: [{ ...WHOLE, data: `{"t":"${R}"}` }, ENDS_IN_S],
		});
		expect(withholdRunOutput([ENDS_IN_S], rule)).toEqual([ENDS_IN_S]);
	});

	test("leaves a cut stream's last event alone when it ends in ordinary text", () => {
		const last = { event: "message", data: '{"t":"hel' };
		const events = traceEventsOf({
			response: { body: "data: x", bodyCapped: true },
			events: eventsNode([last]),
		});
		expect(events.items).toEqual([last]);
	});

	test("reads a cut request body as no cut of the stream", () => {
		const events = traceEventsOf({
			request: { body: "token=s3c", bodyTruncated: true },
			response: { body: "data: x\n\n" },
			events: eventsNode([ENDS_IN_S]),
		});
		expect(events.items).toEqual([ENDS_IN_S]);
	});
});
