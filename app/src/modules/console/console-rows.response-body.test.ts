/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A secret variable's value in a response body, as the Console's builder keeps the row (#4147): a
 * Send's body and a script request's, each masked with the row's marker before the ring cuts it, the
 * cut flag deciding whether a secret's prefix at the end is hidden too, a base64 body by its bytes.
 * `ExchangeView.response-body.test.tsx` holds what the row draws.
 *
 * Mutation checks (each run, each failed, each restored): return the Send's body from
 * `sendResponseBody` without `secretMaskedBody` and "hides the value in a Send's body" and every
 * cut case fail; pass no cut flag there and "hides the prefix a cap left" fails; pass
 * `response.bodyCapped` alone and the "truncated" row of it fails; mask every body's tail
 * (`applyCut` for all) and "leaves a trailing character that is not a cut prefix" fails; mask the
 * script request's `responseBody` without `secretMaskedBody` and the script cases fail; drop its
 * cut argument and both "hides the prefix a cut left" rows fail; pass `bodyTruncated` alone there
 * and the "the engine capped" row fails; mask a base64 body's text
 * (`maskStoredText` for all) and "hides the value in a base64 body at every alignment" fails; drop
 * the `catch` of `maskStoredBase64` and "keeps a body that is not base64 and does not throw" fails;
 * mask the Send's body in the ring (`withBodiesCut`, after `cutBody`) instead of `sendResponseBody`
 * and "leaves no prefix of a value the ring's cut would split" fails.
 *
 * A streamed Send's stored body takes its events' split rule (#4174), so the frames that spell a
 * secret out are hidden as the pane's Body tab hides them. Mutation check: mask the Send's body
 * with `secretMaskedBody` whatever `storedStreamMasking` answers and the split case fails.
 */

import { beforeEach, describe, expect, it } from "vitest";
import type { ScriptRequestRecord } from "@/types";
import type { ResponseState } from "@/modules/request-builder/types";
import {
	CONSOLE_BODY_MAX_CHARS,
	useConsoleStore,
	type ConsoleScriptRequestRow,
	type ConsoleSendRow,
} from "@/stores/console-store";
import { appendSendToConsole, sendConsoleRows, type CompletedSend } from "./console-rows";

const SECRET = "s3cr3t/key";

const reply = (overrides: Partial<ResponseState> = {}): ResponseState => ({
	status: 200,
	statusText: "OK",
	headers: { "content-type": "application/json" },
	body: `{"echo":"${SECRET}"}`,
	bodyRaw: `{"echo":"${SECRET}"}`,
	size: 20,
	time: 5,
	...overrides,
});

const sent = (response: ResponseState, secrets: string[] = [SECRET]): CompletedSend => ({
	method: "GET",
	url: "https://api.test/v1",
	response,
	secrets,
});

const sendBody = (response: ResponseState, secrets?: string[]) =>
	(sendConsoleRows(sent(response, secrets))[0] as ConsoleSendRow).exchange.responseBody;

const scriptRecord = (response: ScriptRequestRecord["response"]): ScriptRequestRecord => ({
	source: "pre",
	status: 200,
	totalMs: 4,
	request: { method: "GET", url: "https://api.test/t" },
	response,
});

const scriptBody = (response: ScriptRequestRecord["response"], secrets: string[] = [SECRET]) => {
	const rows = sendConsoleRows(
		sent(
			reply({
				consoleLogs: [
					{ source: "pre", level: "info", message: "GET t 200", scriptRequest: 0 },
				],
				scriptRequests: [scriptRecord(response)],
			}),
			secrets
		)
	);
	const row = rows.find((r) => r.kind === "scriptRequest") as ConsoleScriptRequestRow;
	return row.exchange.responseBody;
};

const base64Of = (bytes: Uint8Array | string) => Buffer.from(bytes).toString("base64");
const decoded = (text: string | undefined) => Buffer.from(text ?? "", "base64");

describe("a Send's response body", () => {
	it("hides the value in a Send's body", () => {
		expect(sendBody(reply())).toEqual({ text: '{"echo":"<redacted>"}' });
	});

	it("draws a variable that is not marked secret as received", () => {
		expect(sendBody(reply(), [])).toEqual({ text: `{"echo":"${SECRET}"}` });
	});

	it.each([
		["the engine capped", { bodyCapped: true }],
		["storage truncated", { bodyTruncated: true }],
	])("hides the prefix a cap left when %s the body", (_who, flags) => {
		const body = sendBody(reply({ bodyRaw: '{"echo":"s3cr3t/', ...flags }));
		expect(body?.text).toBe('{"echo":"<redacted>');
	});

	it("leaves a trailing character that is not a cut prefix, and one a whole body ends on", () => {
		// The `s` is the first character of the secret; only a cut body can have left it as one.
		expect(sendBody(reply({ bodyRaw: '{"n":"mess' }))?.text).toBe('{"n":"mess');
		expect(sendBody(reply({ bodyRaw: '{"n":"mess', bodyCapped: true }))?.text).toBe(
			'{"n":"mes<redacted>'
		);
		expect(sendBody(reply({ bodyRaw: '{"n":"mess', bodyCapped: false }))?.text).toBe(
			'{"n":"mess'
		);
	});

	it("keeps a binary body as a marker with its size, never its bytes", () => {
		const binary = reply({
			headers: { "content-type": "image/png" },
			body: "",
			bodyRaw: undefined,
			rawBytes: { data: new TextEncoder().encode(`PNG${SECRET}`), isText: false },
			size: 13,
		});
		expect(sendBody(binary)).toEqual({ text: "", omitted: { reason: "binary", bytes: 13 } });
	});

	it("hides the value in the text of a body the app decoded from base64", () => {
		const text = `café ${SECRET}`;
		const decodedBody = reply({
			body: text,
			bodyRaw: text,
			rawBytes: { data: new TextEncoder().encode(text), isText: true },
		});
		expect(sendBody(decodedBody)).toEqual({ text: "café <redacted>" });
	});
});

describe("a script request's response body", () => {
	it("hides the value in a text body", () => {
		expect(scriptBody({ headers: {}, body: `k=${SECRET}` })).toEqual({ text: "k=<redacted>" });
	});

	it("draws a variable that is not marked secret as stored", () => {
		expect(scriptBody({ headers: {}, body: `k=${SECRET}` }, [])).toEqual({
			text: `k=${SECRET}`,
		});
	});

	it.each([
		["the engine capped", { bodyCapped: true }],
		["storage truncated", { bodyTruncated: true }],
	])("hides the prefix a cut left when %s the body", (_who, flags) => {
		expect(scriptBody({ headers: {}, body: "a=s3cr3", ...flags })?.text).toBe("a=<redacted>");
	});

	it("leaves the same ending alone when nothing cut the body", () => {
		const prefix = "a=s3cr3";
		expect(scriptBody({ headers: {}, body: prefix })?.text).toBe(prefix);
		expect(scriptBody({ headers: {}, body: prefix, bodyCapped: false })?.text).toBe(prefix);
	});

	describe("as base64", () => {
		const base64Body = (bytes: Uint8Array | string, extra = {}) =>
			scriptBody({ headers: {}, body: base64Of(bytes), bodyEncoding: "base64", ...extra });

		it.each([[""], ["a"], ["ab"]])(
			"hides the value in a base64 body at every alignment (%j before it)",
			(lead) => {
				const body = base64Body(`${lead}${SECRET}!`);
				expect(body?.base64).toBe(true);
				expect(decoded(body?.text).toString()).toBe(`${lead}<redacted>!`);
			}
		);

		it("hides the value in the bytes of a body that is not UTF-8", () => {
			const bytes = Uint8Array.from([0xff, 0xfe, ...new TextEncoder().encode(SECRET), 0x00]);
			const text = decoded(base64Body(bytes)?.text);
			expect([...text]).toEqual([
				0xff,
				0xfe,
				...new TextEncoder().encode("<redacted>"),
				0x00,
			]);
		});

		it.each([[{ bodyTruncated: true }], [{ bodyCapped: true }]])(
			"hides the prefix a cut left, in the bytes (%j)",
			(flags) => {
				const body = base64Body("a=s3cr3", flags);
				expect(decoded(body?.text).toString()).toBe("a=<redacted>");
			}
		);

		it("keeps the same text when nothing matched, and when the variable is not secret", () => {
			const text = base64Of("nothing to hide");
			expect(scriptBody({ headers: {}, body: text, bodyEncoding: "base64" })?.text).toBe(
				text
			);
			const withSecret = base64Of(`k=${SECRET}`);
			const body = scriptBody({ headers: {}, body: withSecret, bodyEncoding: "base64" }, []);
			expect(body?.text).toBe(withSecret);
		});

		it("keeps a body that is not base64 and does not throw", () => {
			const body = scriptBody({
				headers: {},
				body: `!not base64! ${SECRET}`,
				bodyEncoding: "base64",
			});
			expect(body).toEqual({ text: "!not base64! <redacted>", base64: true });
		});
	});
});

describe("the ring", () => {
	beforeEach(() => useConsoleStore.getState().clear());

	it("leaves no prefix of a value the ring's cut would split", () => {
		// The value starts three characters before the cut, so a mask applied after it would find
		// only `s3c` and keep it.
		const head = "x".repeat(CONSOLE_BODY_MAX_CHARS - 3);
		const long = `${head}${SECRET}tail`;
		appendSendToConsole(sent(reply({ body: long, bodyRaw: long })));

		const [row] = useConsoleStore.getState().rows as readonly ConsoleSendRow[];
		const body = row.exchange.responseBody;
		expect(body?.cut).toBe(true);
		expect(body?.text.startsWith(head)).toBe(true);
		expect(body?.text.slice(head.length)).toBe("<re");
	});

	it("retains the true text of no body, a Send's or a script request's", () => {
		appendSendToConsole(
			sent(
				reply({
					consoleLogs: [
						{ source: "pre", level: "info", message: "GET t 200", scriptRequest: 0 },
					],
					scriptRequests: [
						scriptRecord({
							headers: {},
							body: base64Of(`k=${SECRET}`),
							bodyEncoding: "base64",
						}),
					],
				})
			)
		);

		const held = JSON.stringify(useConsoleStore.getState().rows);
		expect(held).not.toContain(SECRET);
		expect(held).not.toContain(base64Of(`k=${SECRET}`));
	});
});

describe("a streamed Send's stored body", () => {
	const token = (text: string) => ({ event: "message", data: JSON.stringify({ t: text }), text });
	const streamed = (pieces: string[]) => {
		const events = pieces.map(token);
		const body = events.map((event) => `data: ${event.data}\n\n`).join("");
		return reply({ headers: {}, body, bodyRaw: body, events, streamEndReason: "completed" });
	};

	it("hides a secret split across its frames, as its events read", () => {
		expect(sendBody(streamed(["key s3c", "r3t/", "key"]))?.text).toBe(
			"data: <redacted>\n\n".repeat(3)
		);
	});

	it("keeps a stream that holds no secret as received", () => {
		const response = streamed(["key s3c", "ond"]);
		expect(sendBody(response)?.text).toBe(response.body);
	});
});
