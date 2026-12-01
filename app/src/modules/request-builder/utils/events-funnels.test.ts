/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache License, Version 2.0
 * found in the LICENSE file in the "app" directory of this source tree.
 */

/**
 * Both stream-event funnels carry the engine's error mark (issue #3996), the stream text path
 * (#4017) and the stored error count (#4075).
 *
 * A streamed event reaches the Events tab twice: live, through the relay's frame parser
 * (`parseMessageFrame`, which whitelists member by member), and stored, through the trace's
 * `events` node (`eventsFromTrace`, which passes the items through). A member the parser forgets
 * shows on the stored list and not the live one, and nothing else notices. This drives both with
 * the same wire event and asserts they agree; it is the shape of `validation-funnels.test.ts`.
 */

import { describe, expect, it } from "vitest";

import { parseMessageFrame } from "../hooks/useExecutionEvents";
import type { SanityResult } from "@/types";
import { responseFromExecuteResult, streamTextPathOf } from "./execute-mapping";
import { eventsFromTrace, responseFromRunResult, type RunResultSample } from "./restore-response";

/** One event as the engine writes it on the relay and in the stored node: the same object. */
const WIRE = {
	event: "message",
	data: '{"error":{"message":"Overloaded"}}',
	receivedAt: 1_750_000_000_000,
	isError: true,
};

const PLAIN = { event: "message", data: "hello", receivedAt: 1_750_000_000_001 };

const traceWith = (
	items: unknown[],
	extra: Record<string, unknown> = {}
): NonNullable<RunResultSample["trace"]> =>
	({
		request: { method: "GET", url: "https://api.example.com/stream", headers: {} },
		response: { status: 200, headers: { "content-type": "text/event-stream" }, body: "" },
		events: {
			items,
			totalEvents: items.length,
			eventsTruncated: false,
			endReason: "completed",
			...extra,
		},
	}) as unknown as NonNullable<RunResultSample["trace"]>;

describe("the live funnel", () => {
	it("keeps the mark on the parsed frame", () => {
		expect(parseMessageFrame(WIRE)?.isError).toBe(true);
	});

	it("leaves the member absent on an unmarked frame", () => {
		expect(parseMessageFrame(PLAIN)).not.toHaveProperty("isError");
	});
});

describe("the stored funnel", () => {
	it("passes the mark through the trace's items", () => {
		expect(eventsFromTrace(traceWith([WIRE, PLAIN])).events).toEqual([WIRE, PLAIN]);
	});

	it("reaches the response the pane renders", () => {
		const sample = {
			timestamp: 1_700_000_000_000,
			statusCode: 200,
			statusText: "OK",
			latencyMs: 12,
			trace: traceWith([WIRE, PLAIN]),
		} as unknown as RunResultSample;
		expect(responseFromRunResult(sample)?.events?.map((e) => e.isError)).toEqual([
			true,
			undefined,
		]);
	});
});

describe("funnel parity", () => {
	it.each([
		["a marked event", WIRE],
		["an unmarked one", PLAIN],
	])("shows %s the same live and restored", (_name, wire) => {
		// Remove the `isError` member from `parseMessageFrame` and the marked case fails.
		const live = parseMessageFrame(wire);
		const restored = eventsFromTrace(traceWith([wire])).events?.[0];
		expect(live).toEqual(restored);
	});
});

describe("the stream text path", () => {
	// The live pane has no `ResponseState.events` until the stream ends: it reads the request's own
	// field through `streamTextPathOf`, the same function that put it on the wire, and the engine
	// stores what the wire carried. The two readings of one declared path must be one string.
	it.each([
		["a plain path", "$.choices[0].delta.content"],
		["a padded one, which the wire carries trimmed", "  $.delta.text \n"],
	])("is the same string live and restored for %s", (_name, declared) => {
		// Remove the `streamTextPath` spread from `eventsFromTrace` and this fails.
		const live = streamTextPathOf({ stream: true, streamTextPath: declared }).streamTextPath;
		const restored = eventsFromTrace(
			traceWith([PLAIN], { streamTextPath: live })
		).streamTextPath;
		expect(live).toBe(declared.trim());
		expect(restored).toBe(live);
	});

	it("is absent on both sides when none was declared", () => {
		expect(streamTextPathOf({ stream: true, streamTextPath: "  " })).toEqual({});
		expect(eventsFromTrace(traceWith([PLAIN]))).not.toHaveProperty("streamTextPath");
	});

	it("reaches the response the pane renders", () => {
		const sample = {
			timestamp: 1_700_000_000_000,
			statusCode: 200,
			statusText: "OK",
			latencyMs: 12,
			trace: traceWith([PLAIN], { streamTextPath: "$.t" }),
		} as unknown as RunResultSample;
		expect(responseFromRunResult(sample)?.streamTextPath).toBe("$.t");
	});
});

describe("the stored error count", () => {
	// The engine counts every event received and serves it as the node's `errorEvents`; the state's
	// name is `storedErrorCount`, so the pane's own `errorEvents` list is not shadowed.
	it("is carried from the node's wire name", () => {
		// Remove the `storedErrorCount` spread from `eventsFromTrace` and this fails.
		expect(eventsFromTrace(traceWith([PLAIN], { errorEvents: 2 })).storedErrorCount).toBe(2);
	});

	it.each([
		["absent, a clean stream or a row from before the count", undefined],
		["zero", 0],
		["not a number", "1"],
	])("is left off the state when the node's member is %s", (_name, errorEvents) => {
		expect(eventsFromTrace(traceWith([PLAIN], { errorEvents }))).not.toHaveProperty(
			"storedErrorCount"
		);
	});

	it("reaches the response the pane renders", () => {
		const sample = {
			timestamp: 1_700_000_000_000,
			statusCode: 200,
			statusText: "OK",
			latencyMs: 12,
			trace: traceWith([PLAIN], { errorEvents: 1 }),
		} as unknown as RunResultSample;
		expect(responseFromRunResult(sample)?.storedErrorCount).toBe(1);
	});

	it("has no live counterpart: /execute answers a stream with 202 and no events node", () => {
		// The live pane counts over the relay (`execution-events-store`'s running count), so
		// `responseFromExecuteResult` has no stored node to read and never sets the member.
		const live = responseFromExecuteResult({
			status: 202,
			statusText: "Accepted",
			headers: {},
			body: null,
			bodyRaw: "",
		} as unknown as SanityResult);
		expect(live).not.toHaveProperty("storedErrorCount");
		expect(live.events).toBeUndefined();
	});
});
