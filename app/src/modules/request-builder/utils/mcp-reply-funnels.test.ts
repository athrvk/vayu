/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache License, Version 2.0
 * found in the LICENSE file in the "app" directory of this source tree.
 */

/**
 * Both response funnels carry what an `mcp` reply says beside its body (#3824): the list pages
 * the step read and the whole of a paged list the Send asked for. The baseline action records
 * that list from a restored response as from a live one, so a funnel that drops it records
 * nothing after a restart; the parity case reddens when either funnel loses the spread. They
 * carry the node's presence too (#4038): `mcp: {}` for a healthy reply is what tells the pane the
 * reply is MCP, in the builder and in History alike. And they carry an event stream's final
 * response with its cut mark (#4234), which the result view draws in place of reading the stream.
 *
 * Mutation checks: drop `...mcpReplyOf(node.mcp)` from `responseHeadFromTrace` and the restore and
 * parity cases fail; drop it from `responseFromExecuteResult` and the live and parity cases do.
 * Restore the early return for a node with neither pages nor list in `mcpReplyOf` and the presence
 * cases fail in both funnels. Drop the `response` spread from `mcpReplyOf` and the response
 * cases fail in both funnels and in parity.
 */

import { describe, expect, it } from "vitest";

import type { SanityResult } from "@/types";
import { mcpReplyOf, responseFromExecuteResult } from "./execute-mapping";
import { responseFromRunResult, type RunResultSample } from "./restore-response";

const ITEMS = [{ name: "search" }, { name: "fetch" }];
const NODE = { pages: 2, list: { method: "tools/list", items: ITEMS } };
/** A streamed reply's node: the final response the engine matched, as the live answer writes it. */
const STREAMED = { response: '{"jsonrpc":"2.0","id":1,"result":{"content":[]}}' };
const BODY = '{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"search"}],"nextCursor":"c2"}}';

const executeResult = (mcp?: unknown): SanityResult =>
	({
		status: 200,
		statusText: "OK",
		headers: { "content-type": "application/json" },
		body: null,
		bodyRaw: BODY,
		bodySize: BODY.length,
		...(mcp === undefined ? {} : { mcp }),
	}) as unknown as SanityResult;

const runResult = (mcp?: unknown): RunResultSample =>
	({
		timestamp: 1_700_000_000_000,
		statusCode: 200,
		statusText: "OK",
		latencyMs: 12,
		trace: {
			request: { method: "POST", url: "https://mcp.example.com/mcp", headers: {} },
			response: {
				headers: { "content-type": "application/json" },
				body: BODY,
				...(mcp === undefined ? {} : { mcp }),
			},
		},
	}) as unknown as RunResultSample;

describe("mcpReplyOf", () => {
	it("keeps the page count and a whole list", () => {
		expect(mcpReplyOf(NODE)).toEqual({ mcp: NODE });
		const error = { method: "tools/list", error: "tools/list was not read to its end: x" };
		expect(mcpReplyOf({ list: error })).toEqual({ mcp: { list: error } });
	});

	it("keeps an event stream's final response, and its cut mark only beside it", () => {
		expect(mcpReplyOf(STREAMED)).toEqual({ mcp: STREAMED });
		const cut = { response: '{"jsonrpc":"2.0","id"', responseTruncated: true };
		expect(mcpReplyOf(cut)).toEqual({ mcp: cut });
		expect(mcpReplyOf({ responseTruncated: true })).toEqual({ mcp: {} });
		expect(mcpReplyOf({ response: { id: 1 } })).toEqual({ mcp: {} });
	});

	it.each([
		["a node with neither", {}],
		["a failure node", { errorClass: "protocol", code: -32602, message: "no" }],
		["one page", { pages: 1 }],
		["a list with no method", { list: { items: ITEMS } }],
		["a list with neither items nor error", { list: { method: "tools/list" } }],
	])("keeps the node's presence, and no member, for %s", (_name, node) => {
		expect(mcpReplyOf(node)).toEqual({ mcp: {} });
	});

	it.each([
		["no node", undefined],
		["null", null],
		["a string", "mcp"],
		["an array", []],
	])("carries nothing for %s", (_name, node) => {
		expect(mcpReplyOf(node)).toEqual({});
	});
});

describe("the live funnel", () => {
	it("carries the node", () => {
		expect(responseFromExecuteResult(executeResult(NODE)).mcp).toEqual(NODE);
	});

	it("keeps a healthy reply's empty node as present", () => {
		expect(responseFromExecuteResult(executeResult({})).mcp).toEqual({});
	});

	it("carries a stream's final response", () => {
		expect(responseFromExecuteResult(executeResult(STREAMED)).mcp).toEqual(STREAMED);
	});

	it("leaves it absent for a reply with no node", () => {
		expect(responseFromExecuteResult(executeResult())).not.toHaveProperty("mcp");
	});
});

describe("the restore funnel", () => {
	it("carries the node", () => {
		expect(responseFromRunResult(runResult(NODE))?.mcp).toEqual(NODE);
	});

	it("keeps a healthy stored reply's empty node as present", () => {
		expect(responseFromRunResult(runResult({}))?.mcp).toEqual({});
	});

	it("carries a stored stream's final response and the mark of a cut one", () => {
		expect(responseFromRunResult(runResult(STREAMED))?.mcp).toEqual(STREAMED);
		const cut = { ...STREAMED, responseTruncated: true };
		expect(responseFromRunResult(runResult(cut))?.mcp).toEqual(cut);
	});

	it("leaves it absent for a stored reply with no node", () => {
		expect(responseFromRunResult(runResult())).not.toHaveProperty("mcp");
	});
});

describe("funnel parity", () => {
	it("shows the same node live and restored", () => {
		const live = responseFromExecuteResult(executeResult(NODE));
		const restored = responseFromRunResult(runResult(NODE));
		expect(restored?.mcp).toEqual(live.mcp);
		expect(live.mcp).toBeDefined();
	});

	it("shows a stream's final response the same live and restored", () => {
		const live = responseFromExecuteResult(executeResult(STREAMED));
		expect(responseFromRunResult(runResult(STREAMED))?.mcp).toEqual(live.mcp);
		expect(live.mcp?.response).toBe(STREAMED.response);
	});

	it("shows an empty node as present live and restored", () => {
		expect(responseFromRunResult(runResult({}))?.mcp).toEqual(
			responseFromExecuteResult(executeResult({})).mcp
		);
	});

	it("shows no node as absent live and restored", () => {
		expect(responseFromExecuteResult(executeResult())).not.toHaveProperty("mcp");
		expect(responseFromRunResult(runResult())).not.toHaveProperty("mcp");
	});
});
