/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Recording an `assert.snapshot` baseline from the reply on screen (#3807), and
 * from every page of a paged one (#3824). That the method table matches the
 * catalogue is `element-kinds.conformance.test.tsx`'s job.
 *
 * Mutation checks: record `list.items` in `baselineFromResponse` whatever
 * `list.paged` says and the paged-reply cases record page one; drop the
 * `mcp.list` branch and the whole-list cases answer "Send again".
 */

import { describe, it, expect } from "vitest";
import type { ElementDef } from "@/types";
import type { ResponseState } from "../types";
import {
	DEFAULT_SNAPSHOT_METHOD,
	baselineFromReply,
	baselineFromResponse,
	snapshotListOf,
	snapshotMethodOf,
} from "./list-snapshot-baseline";

/** The items @p body's reply lists, `null` for none. */
const itemsOf = (body: string, method: string) => baselineFromReply(body, method)?.items ?? null;

const TOOLS = [{ name: "search", inputSchema: { type: "object" } }, { name: "fetch" }];
const PROMPTS = [{ name: "summarise", arguments: [{ name: "text", required: true }] }];
const REPLY = { jsonrpc: "2.0", id: 1, result: { tools: TOOLS, prompts: PROMPTS } };

describe("baselineFromReply", () => {
	it("reads the list the method names, as the reply carried it", () => {
		expect(itemsOf(JSON.stringify(REPLY), "tools/list")).toEqual(TOOLS);
	});

	// Mutation check: read `tools` whatever the method is and the second
	// expectation answers the tools list, the first the prompts' own.
	it("reads the list of its own method, not the first one the result has", () => {
		expect(itemsOf(JSON.stringify(REPLY), "prompts/list")).toEqual(PROMPTS);
		expect(itemsOf(JSON.stringify(REPLY), "resources/list")).toBeNull();
	});

	it("finds a list under the wrong method as no list", () => {
		const toolsOnly = JSON.stringify({ result: { tools: TOOLS } });

		expect(itemsOf(toolsOnly, "prompts/list")).toBeNull();
	});

	it("records an empty list: a server that answers none has an empty baseline", () => {
		expect(itemsOf(JSON.stringify({ result: { tools: [] } }), "tools/list")).toEqual([]);
	});

	it.each([
		["a body that is not JSON", "<html>502</html>"],
		["an empty body", ""],
		["an error response", JSON.stringify({ error: { code: -32601, message: "no" } })],
		["a result with no list", JSON.stringify({ result: {} })],
		["a list that is not an array", JSON.stringify({ result: { tools: { a: 1 } } })],
		["a null result", JSON.stringify({ result: null })],
		["a JSON array", JSON.stringify([REPLY])],
		["a JSON scalar", "7"],
	])("has no list in %s", (_name, body) => {
		expect(itemsOf(body, "tools/list")).toBeNull();
	});

	it("has no list for a method the snapshot does not cover, whatever the result holds", () => {
		const body = JSON.stringify({ result: { constructor: [1], tools: TOOLS } });

		expect(itemsOf(body, "constructor")).toBeNull();
		expect(itemsOf(body, "tools/call")).toBeNull();
	});

	describe("an event stream", () => {
		const notification = JSON.stringify({
			jsonrpc: "2.0",
			method: "notifications/progress",
			params: { progress: 1 },
		});

		it("reads the last JSON-RPC response, past the notifications around it", () => {
			const body = [
				`event: message\ndata: ${notification}`,
				`event: message\ndata: ${JSON.stringify(REPLY)}`,
				`event: message\ndata: ${notification}`,
			].join("\n\n");

			expect(itemsOf(body, "tools/list")).toEqual(TOOLS);
		});

		it("reads CRLF framing and a data line with no space after the colon", () => {
			const body = `event: message\r\ndata:${JSON.stringify(REPLY)}\r\n\r\n`;

			expect(itemsOf(body, "tools/list")).toEqual(TOOLS);
		});

		it("has no list when the stream ends without a response", () => {
			expect(itemsOf(`data: ${notification}\n\n`, "tools/list")).toBeNull();
		});

		// Mutation check: drop the distinct-id refusal in `finalReply` and the
		// stream below answers the last response's list instead of none.
		it("refuses a stream whose responses carry more than one id", () => {
			const other = { jsonrpc: "2.0", id: 2, result: { tools: [{ name: "other" }] } };
			const body = [
				`event: message\ndata: ${JSON.stringify(REPLY)}`,
				`event: message\ndata: ${JSON.stringify(other)}`,
			].join("\n\n");

			expect(itemsOf(body, "tools/list")).toBeNull();
		});

		it("reads a stream that repeats one id, the last such response winning", () => {
			const later = { ...REPLY, result: { tools: [{ name: "later" }] } };
			const body = [JSON.stringify(REPLY), JSON.stringify(later)]
				.map((reply) => `event: message\ndata: ${reply}`)
				.join("\n\n");

			expect(itemsOf(body, "tools/list")).toEqual([{ name: "later" }]);
		});

		// Mutation check: read every event whatever it is named and the error
		// frame's id 2 makes this stream ambiguous, so the list vanishes.
		it("ignores an event that is not a message", () => {
			const failure = { jsonrpc: "2.0", id: 2, error: { code: -1, message: "x" } };
			const body = [
				`event: message\ndata: ${JSON.stringify(REPLY)}`,
				`event: error\ndata: ${JSON.stringify(failure)}`,
			].join("\n\n");

			expect(itemsOf(body, "tools/list")).toEqual(TOOLS);
		});

		it("reads an event with no event line as a message", () => {
			expect(itemsOf(`data: ${JSON.stringify(REPLY)}\n\n`, "tools/list")).toEqual(TOOLS);
		});
	});
});

describe("snapshotMethodOf", () => {
	it("is the element's own method", () => {
		expect(snapshotMethodOf({ method: "resources/list" })).toBe("resources/list");
	});

	it("is the default while the element names none", () => {
		expect(snapshotMethodOf({})).toBe(DEFAULT_SNAPSHOT_METHOD);
		expect(snapshotMethodOf({ method: 7 })).toBe(DEFAULT_SNAPSHOT_METHOD);
	});
});

const PAGE_ONE = [{ name: "search" }];
const WHOLE = [{ name: "search" }, { name: "fetch" }, { name: "write" }];

/** A reply to `tools/list` holding @p tools, naming a next page when @p next is set. */
function replyBody(tools: unknown[], next?: string): string {
	return JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools, nextCursor: next } });
}

function response(body: string, extra: Partial<ResponseState> = {}): ResponseState {
	return {
		status: 200,
		statusText: "OK",
		headers: {},
		body,
		bodyRaw: body,
		time: 1,
		size: 1,
		...extra,
	};
}

describe("baselineFromReply, paging", () => {
	it("says a reply that names a next page is one page", () => {
		expect(baselineFromReply(replyBody(PAGE_ONE, "c2"), "tools/list")).toEqual({
			items: PAGE_ONE,
			paged: true,
		});
	});

	it.each([
		["no cursor", undefined],
		["an empty cursor", ""],
	])("reads a reply with %s as the whole list", (_name, next) => {
		expect(baselineFromReply(replyBody(WHOLE, next), "tools/list")?.paged).toBe(false);
	});
});

describe("baselineFromResponse", () => {
	it("records every page the engine read, not the page on screen", () => {
		const shown = response(replyBody(PAGE_ONE, "c2"), {
			mcp: { pages: 3, list: { method: "tools/list", items: WHOLE } },
		});

		expect(baselineFromResponse(shown, "tools/list")).toEqual({ baseline: WHOLE });
	});

	it("never records page one of a paged reply the engine did not read whole", () => {
		expect(baselineFromResponse(response(replyBody(PAGE_ONE, "c2")), "tools/list")).toEqual({
			reason: "The reply holds one page of the list - Send again to read every page",
		});
	});

	it("says a streamed send reads no more than its first page", () => {
		const streamed = response(replyBody(PAGE_ONE, "c2"), { events: [] });

		expect(baselineFromResponse(streamed, "tools/list")).toEqual({
			reason: "The reply holds one page of the list, and a streamed send reads no more - turn off streaming to record every page",
		});
	});

	it("says why the engine could not read the list to its end", () => {
		const error =
			"tools/list was not read to its end: page 2 handed back a cursor already sent, so the list would never end";
		const shown = response(replyBody(PAGE_ONE, "c2"), {
			mcp: { list: { method: "tools/list", error } },
		});

		expect(baselineFromResponse(shown, "tools/list")).toEqual({ reason: error });
	});

	it("reads a list read for another method as none of this row's", () => {
		const shown = response(replyBody(PAGE_ONE, "c2"), {
			mcp: { list: { method: "prompts/list", items: [{ name: "p" }] } },
		});

		expect(baselineFromResponse(shown, "tools/list")).toEqual({
			reason: "The reply holds one page of the list - Send again to read every page",
		});
	});

	it("records an unpaged reply's own list", () => {
		expect(baselineFromResponse(response(replyBody(WHOLE)), "tools/list")).toEqual({
			baseline: WHOLE,
		});
	});

	it("names what is missing before a Send and for a reply with no such list", () => {
		expect(baselineFromResponse(null, "tools/list")).toEqual({
			reason: "Send the request first - there is no reply to record",
		});
		expect(baselineFromResponse(response(replyBody(WHOLE)), "prompts/list")).toEqual({
			reason: "The current reply holds no prompts list to record",
		});
	});
});

describe("snapshotListOf", () => {
	const snapshot = (config: Record<string, unknown>, enabled = true): ElementDef =>
		({ id: "s", kind: "assert.snapshot", enabled, config }) as ElementDef;
	const other: ElementDef = {
		id: "o",
		kind: "assert.status",
		enabled: true,
		config: {},
	} as ElementDef;

	it("asks an mcp Send for the first snapshot row's list, complete or not", () => {
		expect(
			snapshotListOf({
				bodyMode: "mcp",
				elements: [other, snapshot({ method: "prompts/list" }), snapshot({})],
			})
		).toEqual({ snapshotList: "prompts/list" });
		expect(snapshotListOf({ bodyMode: "mcp", elements: [snapshot({})] })).toEqual({
			snapshotList: "tools/list",
		});
	});

	it("asks for nothing without a snapshot row or an mcp body", () => {
		expect(snapshotListOf({ bodyMode: "mcp", elements: [other] })).toEqual({});
		expect(snapshotListOf({ bodyMode: "json", elements: [snapshot({})] })).toEqual({});
	});
});
