/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * `readMcpResult`: the reply of an `mcp` request read into what the pane draws
 * (#3841): the engine's final response when it wrote one (#4234), else the body,
 * a JSON reply as it is and a stream by the engine's `id` rule
 * (`mcp_reply.cpp`'s `mcp_request_id` and `McpReplyStream::observe`).
 *
 * Mutation check: make `answers` ignore the id (return `isResponse(frame)`) and
 * the mismatch, string-versus-number and response-with-no-id cases fail.
 */

import { describe, expect, it } from "vitest";
import { LARGE_BODY_BYTES } from "./utils";
import {
	base64ByteLength,
	readMcpResult,
	recordedRequestId,
	sentRequestBody,
	wholeMcpResponse,
} from "./mcp-result";

const envelope = (result: unknown) => JSON.stringify({ jsonrpc: "2.0", id: 1, result });

/** A bare `tools/call` naming no id, which the engine stamps `"id":1`. */
const BARE_CALL = JSON.stringify({ method: "tools/call", params: { name: "echo" } });

const readBody = (body: string) => readMcpResult({ body });
const readStream = (body: string) => readMcpResult({ body, requestBody: BARE_CALL });

describe("readMcpResult - a JSON reply", () => {
	it("reads every content block kind", () => {
		const reply = readBody(
			envelope({
				content: [
					{ type: "text", text: "hello" },
					{ type: "image", mimeType: "image/png", data: "AAAA" },
					{ type: "audio", mimeType: "audio/wav", data: "AAAA" },
					{ type: "resource_link", uri: "https://example.test/a", name: "a" },
					{
						type: "resource",
						resource: { uri: "file:///a.txt", mimeType: "text/plain", text: "body" },
					},
				],
			})
		);

		expect(reply).toEqual({
			kind: "result",
			isError: false,
			blocks: [
				{ kind: "text", text: "hello" },
				{ kind: "image", mimeType: "image/png", data: "AAAA" },
				{ kind: "audio", mimeType: "audio/wav", data: "AAAA" },
				{
					kind: "resource_link",
					uri: "https://example.test/a",
					name: "a",
					title: undefined,
					description: undefined,
					mimeType: undefined,
				},
				{
					kind: "resource",
					uri: "file:///a.txt",
					mimeType: "text/plain",
					text: "body",
					blob: undefined,
				},
			],
		});
	});

	it("reports isError only when it is true", () => {
		const read = (isError: unknown) =>
			readBody(envelope({ content: [], isError })) as { isError: boolean };

		expect(read(true).isError).toBe(true);
		expect(read(false).isError).toBe(false);
		expect(read("true").isError).toBe(false);
	});

	it("carries structuredContent, whatever its value", () => {
		expect(readBody(envelope({ content: [], structuredContent: { n: 1 } }))).toMatchObject({
			structuredContent: { n: 1 },
		});
		// `null` is a value the server sent; absent is not.
		const withNull = readBody(envelope({ content: [], structuredContent: null }));
		expect(withNull).toHaveProperty("structuredContent", null);
		expect(readBody(envelope({ content: [] }))).not.toHaveProperty("structuredContent");
	});

	it("reads a result with structuredContent and no content", () => {
		expect(readBody(envelope({ structuredContent: [1] }))).toEqual({
			kind: "result",
			isError: false,
			blocks: [],
			structuredContent: [1],
		});
	});

	it("keeps a block it cannot draw as unknown, in place", () => {
		const reply = readBody(
			envelope({
				content: [
					{ type: "text", text: 4 },
					{ type: "video", url: "x" },
					"nope",
					{ type: "image", mimeType: "image/png" },
					{ type: "resource", resource: {} },
				],
			})
		);

		expect(reply).toMatchObject({
			blocks: [
				{ kind: "unknown", type: "text" },
				{ kind: "unknown", type: "video" },
				{ kind: "unknown", type: "" },
				{ kind: "unknown", type: "image" },
				{ kind: "unknown", type: "resource" },
			],
		});
	});
});

describe("readMcpResult - a JSON-RPC error", () => {
	it("reads the code and message", () => {
		const reply = readBody(
			JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				error: { code: -32602, message: "Bad params" },
			})
		);

		expect(reply).toEqual({ kind: "error", code: -32602, message: "Bad params" });
	});

	it("reads an error with no numeric code", () => {
		expect(readBody(JSON.stringify({ error: { message: "nope" } }))).toEqual({
			kind: "error",
			message: "nope",
		});
	});

	it("declines an error with no message", () => {
		expect(readBody(JSON.stringify({ error: { code: 1 } }))).toBeNull();
	});
});

/** One `message` event carrying @p data. */
const message = (data: unknown) => `event: message\ndata: ${JSON.stringify(data)}\n\n`;

/** A response carrying @p id whose one text block is @p text. */
const answer = (id: unknown, text: string) => ({
	jsonrpc: "2.0",
	id,
	result: { content: [{ type: "text", text }] },
});

describe("readMcpResult - an event stream", () => {
	it("reads the final response after progress notifications", () => {
		const stream =
			message({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } }) +
			message({
				jsonrpc: "2.0",
				id: 1,
				result: { content: [{ type: "text", text: "done" }] },
			});

		expect(readStream(stream)).toMatchObject({
			kind: "result",
			blocks: [{ kind: "text", text: "done" }],
		});
	});

	it("takes the last response and ignores other event types", () => {
		const stream =
			message({ id: 1, result: { content: [{ type: "text", text: "first" }] } }) +
			message({ id: 1, result: { content: [{ type: "text", text: "last" }] } }) +
			`event: ping\ndata: ${JSON.stringify({ id: 1, result: { content: [] } })}\n\n`;

		expect(readStream(stream)).toMatchObject({ blocks: [{ kind: "text", text: "last" }] });
	});

	it("takes an event with no type as a message, across CRLF lines and joined data", () => {
		const stream = ': comment\r\ndata: {"id":1,\r\ndata: "result":{"content":[]}}\r\n\r\n';

		expect(readStream(stream)).toEqual({ kind: "result", isError: false, blocks: [] });
	});

	it("reads an error carried by the stream", () => {
		expect(readStream(message({ id: 1, error: { code: -1, message: "boom" } }))).toEqual({
			kind: "error",
			code: -1,
			message: "boom",
		});
	});

	it("reads a final event the stream ended inside", () => {
		expect(readStream('data: {"id":1,"result":{"content":[]}}')).toMatchObject({
			kind: "result",
		});
	});

	it("declines a stream with no response", () => {
		const stream = message({ jsonrpc: "2.0", method: "notifications/progress" });

		expect(readStream(stream)).toBeNull();
	});
});

describe("readMcpResult - a stream answers the request's id", () => {
	const sentWithId = (id: unknown) =>
		JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "echo" } });
	const read = (body: string, requestBody: string | undefined) =>
		readMcpResult({ body, requestBody });

	it("draws no result from a response that carries another id", () => {
		expect(read(message(answer(1, "other")), sentWithId(7))).toBeNull();
	});

	it("takes the last response to this request, not a later one to another", () => {
		const stream = message(answer(7, "mine")) + message(answer(8, "theirs"));

		expect(read(stream, sentWithId(7))).toMatchObject({ blocks: [{ text: "mine" }] });
	});

	it("tells a string id from a number", () => {
		expect(read(message(answer("1", "string")), sentWithId(1))).toBeNull();
		expect(read(message(answer("1", "string")), sentWithId("1"))).toMatchObject({
			blocks: [{ text: "string" }],
		});
	});

	it("reads 1 and 1.0 as one id", () => {
		const stream = 'data: {"id":1.0,"result":{"content":[{"type":"text","text":"one"}]}}\n\n';

		expect(read(stream, sentWithId(1))).toMatchObject({ blocks: [{ text: "one" }] });
	});

	it("matches a null id to a request sent with one", () => {
		expect(read(message(answer(null, "null")), sentWithId(null))).toMatchObject({
			blocks: [{ text: "null" }],
		});
	});

	it("never matches a response with no id", () => {
		const stream = message({ jsonrpc: "2.0", result: { content: [] } });

		expect(read(stream, BARE_CALL)).toBeNull();
	});

	it("stamps a bare call that names no id as 1, and reads one that names its own", () => {
		expect(read(message(answer(1, "default")), BARE_CALL)).toMatchObject({
			blocks: [{ text: "default" }],
		});
		expect(read(message(answer(2, "default")), BARE_CALL)).toBeNull();
		const named = JSON.stringify({ method: "tools/call", id: "abc" });
		expect(read(message(answer("abc", "named")), named)).toMatchObject({
			blocks: [{ text: "named" }],
		});
	});

	it("reads a request body that is no JSON object as id 1, as the engine does", () => {
		expect(read(message(answer(1, "default")), "")).toMatchObject({ kind: "result" });
		expect(read(message(answer(1, "default")), "[1]")).toMatchObject({ kind: "result" });
	});

	it("matches nothing for an envelope that names no id, or a request it does not know", () => {
		const notification = JSON.stringify({ jsonrpc: "2.0", method: "notifications/x" });

		expect(read(message(answer(1, "any")), notification)).toBeNull();
		expect(read(message(answer(1, "any")), undefined)).toBeNull();
	});

	it("reads a JSON reply as it is, whatever its id", () => {
		expect(read(JSON.stringify(answer(99, "json")), sentWithId(1))).toMatchObject({
			blocks: [{ text: "json" }],
		});
	});
});

describe("readMcpResult - the engine's final response", () => {
	it("reads mcp.response in place of the body, with no id check", () => {
		const reply = readMcpResult({
			response: JSON.stringify(answer(99, "engine")),
			body: message(answer(1, "body")),
			requestBody: BARE_CALL,
		});

		expect(reply).toMatchObject({ blocks: [{ text: "engine" }] });
	});

	it("reads it with no body at all, and past the size the pane formats", () => {
		const padding = "x".repeat(LARGE_BODY_BYTES);
		const response = JSON.stringify(answer(1, padding));

		expect(response.length).toBeGreaterThan(LARGE_BODY_BYTES);
		expect(readMcpResult({ response })).toMatchObject({ kind: "result" });
	});
});

describe("readMcpResult - a load sample's recorded id", () => {
	it("matches the stream against the recorded id in place of the request body", () => {
		const stream = message(answer("req-7", "recorded"));

		expect(readMcpResult({ body: stream, requestId: { value: "req-7" } })).toMatchObject({
			blocks: [{ text: "recorded" }],
		});
		expect(
			readMcpResult({ body: stream, requestId: { value: 7 }, requestBody: BARE_CALL })
		).toBeNull();
	});
});

describe("recordedRequestId", () => {
	it("boxes the node's id, null included, and is absent when the node names none", () => {
		expect(recordedRequestId({ id: 2 })).toEqual({ value: 2 });
		expect(recordedRequestId({ id: null })).toEqual({ value: null });
		expect(recordedRequestId({})).toBeUndefined();
		expect(recordedRequestId(undefined)).toBeUndefined();
	});
});

describe("wholeMcpResponse", () => {
	it("is the node's response, and absent when storage cut it or there is none", () => {
		expect(wholeMcpResponse({ response: "{}" })).toBe("{}");
		expect(wholeMcpResponse({ response: '{"id"', responseTruncated: true })).toBeUndefined();
		expect(wholeMcpResponse({})).toBeUndefined();
		expect(wholeMcpResponse(undefined)).toBeUndefined();
	});
});

describe("sentRequestBody", () => {
	const frame = 'POST /mcp HTTP/1.1\r\nHost: x\r\n\r\n{"method":"tools/call"}';

	it("is the frame's body, unless storage cut the frame", () => {
		expect(sentRequestBody({ rawRequest: frame })).toBe('{"method":"tools/call"}');
		expect(sentRequestBody({ rawRequest: frame, rawRequestTruncated: true })).toBeUndefined();
	});

	it("is empty for a frame with no body, and absent with no frame or no blank line", () => {
		expect(sentRequestBody({ rawRequest: "POST /mcp HTTP/1.1\r\nHost: x\r\n\r\n" })).toBe("");
		expect(sentRequestBody({ rawRequest: "POST /mcp HTTP/1.1\r\nHost: x" })).toBeUndefined();
		expect(sentRequestBody({})).toBeUndefined();
	});
});

describe("readMcpResult - what is not a tool result", () => {
	it.each([
		["malformed JSON", '{"result":{"content":['],
		["empty", ""],
		["an array", "[1,2]"],
		["a scalar", "42"],
		["a result with no content", envelope({ tools: [] })],
		["a null result", envelope(null)],
		["plain text", "Internal Server Error"],
	])("declines %s", (_name, text) => {
		expect(readBody(text)).toBeNull();
	});

	it("declines a body past the size the pane formats, without parsing it", () => {
		const padding = "x".repeat(LARGE_BODY_BYTES);
		const text = envelope({ content: [{ type: "text", text: padding }] });

		expect(text.length).toBeGreaterThan(LARGE_BODY_BYTES);
		expect(readBody(text)).toBeNull();
	});
});

describe("base64ByteLength", () => {
	it.each([
		["", 0],
		["QQ==", 1],
		["QUI=", 2],
		["QUJD", 3],
	])("sizes %j as %i bytes", (base64, size) => {
		expect(base64ByteLength(base64)).toBe(size);
	});
});
