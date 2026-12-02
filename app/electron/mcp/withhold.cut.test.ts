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
 * is masked, down to one character.
 *
 * The renderer's `applyCut` is the same rule (`src/services/codegen/prepare.ts`); `electron/` cannot
 * import it, so `withhold.ts` holds a copy and the conformance block below runs both on one input.
 *
 * Mutation checks (each run, each failed, each restored): make `maskCutMember` return undefined and
 * every cut case fails while the uncut, other-field and header cases still pass; have `maskCutWireFrame`
 * cut the whole frame rather than its body half and the header-block case fails; start the tail scan at
 * length 2 and the one-character cases fail; drop the `bodyCapped` read in `recordMasking` and the
 * `bodyCapped` cut cases fail while the `bodyTruncated` ones still pass; read `bodyCut` for
 * `rawRequest` (or the reverse) and the other-field cases fail; always return the
 * whole-value-first result and the prefix-overlap conformance case fails, always the tail-first one and
 * the straddle case fails; pass `false` for `cut` in `withholdBase64Body` and the base64 case fails; test `key === "body"`
 * rather than `BODY_MEMBERS.has(key)` in `maskCutMember` and the live-answer `bodyRaw` cut cases fail.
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
