/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * An MCP reply read for the response pane (#3841). An `mcp` request's body is the raw reply
 * (`engine/include/vayu/http/mcp_reply.hpp`): one JSON-RPC response, or a `text/event-stream` whose
 * final response the engine finds by the request's `id` and writes as `mcp.response` (#4234). This
 * reads that response into what the pane draws (`content[]`, `isError`, `structuredContent`) and
 * answers `null` for anything not a tool result, so the caller shows the raw JSON alone.
 *
 * A reply with no `mcp.response` is a JSON body, read as it is, or a stream the engine found no
 * response in, or one stored without it (an older trace, or a load sample, which keeps the request's
 * `id` as `mcp.id` instead). The stream is then read by the engine's own rule, `mcp_request_id` and
 * `McpReplyStream::observe` (`engine/src/http/mcp_reply.cpp`): the last `message` event whose data
 * is a response carrying the request's `id`, so the pane and the engine agree on which response a
 * stream carries.
 */

import { LARGE_BODY_BYTES } from "./utils";
import { isPlainObject } from "@/lib/elements";
import type { McpReplyNode } from "@/types/domain";
import { rawRequestBody } from "./wire-headers";

export type McpContentBlock =
	| { kind: "text"; text: string }
	| { kind: "image"; mimeType: string; data: string }
	| { kind: "audio"; mimeType: string; data: string }
	| {
			kind: "resource_link";
			uri: string;
			name?: string;
			title?: string;
			description?: string;
			mimeType?: string;
	  }
	| { kind: "resource"; uri: string; mimeType?: string; text?: string; blob?: string }
	/** A `type` this reader does not draw (or a known one missing its fields). */
	| { kind: "unknown"; type: string };

export type McpResult =
	| {
			kind: "result";
			isError: boolean;
			blocks: McpContentBlock[];
			/** Present when the result carried the key, whatever its value. */
			structuredContent?: unknown;
	  }
	| { kind: "error"; code?: number; message: string };

type JsonObject = Record<string, unknown>;

function stringField(object: JsonObject, key: string): string | undefined {
	const value = object[key];
	return typeof value === "string" ? value : undefined;
}

/** The decoded size of a base64 string, without decoding it. */
export function base64ByteLength(base64: string): number {
	const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
	return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

function readMedia(kind: "image" | "audio", raw: JsonObject): McpContentBlock {
	const data = stringField(raw, "data");
	const mimeType = stringField(raw, "mimeType");
	return data !== undefined && mimeType !== undefined
		? { kind, mimeType, data }
		: { kind: "unknown", type: kind };
}

function readResourceLink(raw: JsonObject): McpContentBlock {
	const uri = stringField(raw, "uri");
	if (uri === undefined) return { kind: "unknown", type: "resource_link" };
	return {
		kind: "resource_link",
		uri,
		name: stringField(raw, "name"),
		title: stringField(raw, "title"),
		description: stringField(raw, "description"),
		mimeType: stringField(raw, "mimeType"),
	};
}

function readEmbeddedResource(raw: JsonObject): McpContentBlock {
	const resource = raw.resource;
	const uri = isPlainObject(resource) ? stringField(resource, "uri") : undefined;
	if (!isPlainObject(resource) || uri === undefined) return { kind: "unknown", type: "resource" };
	return {
		kind: "resource",
		uri,
		mimeType: stringField(resource, "mimeType"),
		text: stringField(resource, "text"),
		blob: stringField(resource, "blob"),
	};
}

function readBlock(raw: unknown): McpContentBlock {
	if (!isPlainObject(raw)) return { kind: "unknown", type: "" };
	const type = stringField(raw, "type") ?? "";
	switch (type) {
		case "text": {
			const text = stringField(raw, "text");
			return text === undefined ? { kind: "unknown", type } : { kind: "text", text };
		}
		case "image":
		case "audio":
			return readMedia(type, raw);
		case "resource_link":
			return readResourceLink(raw);
		case "resource":
			return readEmbeddedResource(raw);
		default:
			return { kind: "unknown", type };
	}
}

function parseJsonObject(text: string): JsonObject | null {
	try {
		const value: unknown = JSON.parse(text);
		return isPlainObject(value) ? value : null;
	} catch {
		return null;
	}
}

/** A request's JSON-RPC `id`: any JSON value, `null` included, so it is boxed. */
export interface McpRequestId {
	value: unknown;
}

/** The id `complete_jsonrpc_call` stamps on a bare call that names none. */
const DEFAULT_REQUEST_ID = 1;

/**
 * The id the engine matches a streamed response against (`mcp_request_id`): a bare call's (an
 * object with no string `jsonrpc`), `1` when it names none or when the body is no object at all,
 * and an envelope's, none when the envelope names none. A request whose body is unknown has none.
 */
function requestIdOf(requestBody: string | undefined): McpRequestId | undefined {
	if (requestBody === undefined) return undefined;
	const call = parseJsonObject(requestBody);
	if (!call) return { value: DEFAULT_REQUEST_ID };
	if ("id" in call) return { value: call.id };
	return typeof call.jsonrpc === "string" ? undefined : { value: DEFAULT_REQUEST_ID };
}

/**
 * nlohmann's `==`, which the engine compares ids with: `1` and `1.0` are one number, `1` and `"1"`
 * are not. JSON-RPC ids are strings, numbers or `null`; a structured one compares member by member
 * in order, as the engine's `ordered_json` does.
 */
function sameId(a: unknown, b: unknown): boolean {
	if (typeof a !== "object" || a === null) return a === b;
	return typeof b === "object" && b !== null && JSON.stringify(a) === JSON.stringify(b);
}

const isResponse = (reply: JsonObject): boolean => "result" in reply || "error" in reply;

/** Whether @p frame is a response to the request with @p id; a frame with no `id` answers none. */
function answers(frame: JsonObject, id: McpRequestId): boolean {
	return "id" in frame && sameId(frame.id, id.value) && isResponse(frame);
}

/** One event as the stream spells it, before it is dispatched. */
interface SseEvent {
	type: string;
	data: string[];
}

/** @p line, a non-blank line of a stream, applied to @p event: its `event` or a `data` line. */
function readSseLine(event: SseEvent, line: string): void {
	if (line.startsWith(":")) return;
	const colon = line.indexOf(":");
	const field = colon === -1 ? line : line.slice(0, colon);
	const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
	if (field === "event") event.type = value;
	else if (field === "data") event.data.push(value);
}

/** @p event's data when it is a `message` (the type an event with no `event:` line has) answering @p id. */
function answeringFrame(event: SseEvent, id: McpRequestId): JsonObject | null {
	if (event.data.length === 0 || (event.type || "message") !== "message") return null;
	const frame = parseJsonObject(event.data.join("\n"));
	return frame && answers(frame, id) ? frame : null;
}

/**
 * The last `message` event in @p stream that answers @p id, or `null`: none does, or the request
 * has no id, which the engine matches nothing against.
 */
function streamResponseFor(stream: string, id: McpRequestId | undefined): JsonObject | null {
	if (!id) return null;
	let final: JsonObject | null = null;
	let event: SseEvent = { type: "", data: [] };
	// The closing blank line dispatches an event the stream ended inside.
	const lines = [...stream.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/), ""];
	for (const line of lines) {
		if (line !== "") {
			readSseLine(event, line);
			continue;
		}
		final = answeringFrame(event, id) ?? final;
		event = { type: "", data: [] };
	}
	return final;
}

function readEnvelope(reply: JsonObject): McpResult | null {
	const { error, result } = reply;
	if (isPlainObject(error)) {
		const message = stringField(error, "message");
		const code = error.code;
		if (message === undefined) return null;
		return { kind: "error", message, ...(typeof code === "number" && { code }) };
	}
	// Any other result (`tools/list`, `initialize`) has no content to draw.
	if (!isPlainObject(result)) return null;
	const hasContent = Array.isArray(result.content);
	const hasStructured = "structuredContent" in result;
	if (!hasContent && !hasStructured) return null;
	return {
		kind: "result",
		isError: result.isError === true,
		blocks: hasContent ? (result.content as unknown[]).map(readBlock) : [],
		...(hasStructured && { structuredContent: result.structuredContent }),
	};
}

/** What the pane holds of an MCP reply to read its result from. */
export interface McpReplySource {
	/**
	 * The engine's final response (`mcp.response`), whole ({@link wholeMcpResponse}). Read with no
	 * `id` check and at any size: the engine matched it and found it whole.
	 */
	response?: string;
	/** The reply body, when the pane holds all of it as text; absent for a prefix or bytes. */
	body?: string;
	/** The request body as sent, whose `id` a streamed body's response must carry; absent when unknown. */
	requestBody?: string;
	/**
	 * The request's `id` as the engine recorded it ({@link recordedRequestId}), for a reply kept with
	 * no request body; read in place of {@link requestBody}.
	 */
	requestId?: McpRequestId;
}

/** The final response: `mcp.response`, a JSON body, or the stream's event that answers the request. */
function finalResponse(source: McpReplySource): JsonObject | null {
	const { response, body } = source;
	if (response !== undefined) return parseJsonObject(response);
	if (body === undefined || body.length > LARGE_BODY_BYTES) return null;
	const id = source.requestId ?? requestIdOf(source.requestBody);
	return parseJsonObject(body) ?? streamResponseFor(body, id);
}

/**
 * The tool result or JSON-RPC error a reply carries, or `null`: malformed, not a tool result, a
 * stream with no response to this request, or a body past `LARGE_BODY_BYTES`, which the pane does
 * not parse.
 */
export function readMcpResult(source: McpReplySource): McpResult | null {
	const reply = finalResponse(source);
	return reply ? readEnvelope(reply) : null;
}

/**
 * `mcp.response` when the pane can read it whole: absent when the engine wrote none and when a
 * stored trace cut it, since a cut message is no response; the body is then read by the id rule.
 */
export function wholeMcpResponse(node: McpReplyNode | undefined): string | undefined {
	return node?.responseTruncated ? undefined : node?.response;
}

/**
 * A load sample's `mcp.id`, the request's `id` the engine writes where a live node would carry
 * `response`: absent on a JSON reply, on a stream with no response, and on a sample stored before
 * the key, so such a stream draws no result.
 */
export function recordedRequestId(node: McpReplyNode | undefined): McpRequestId | undefined {
	return node && "id" in node ? { value: node.id } : undefined;
}

/**
 * {@link McpReplySource.requestBody} for an exchange that recorded its frame (`rawRequest`): the
 * frame's body, unless storage cut it, which leaves the `id` unknown.
 */
export function sentRequestBody(exchange: {
	rawRequest?: string;
	rawRequestTruncated?: boolean;
}): string | undefined {
	return exchange.rawRequestTruncated ? undefined : rawRequestBody(exchange.rawRequest);
}
