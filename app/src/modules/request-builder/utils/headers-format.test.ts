/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Bulk Edit accepted a format its own placeholder did not demonstrate.
 *
 * The Headers tab offered `Authorization: Bearer token` as the example to
 * follow, and the parser matched `/^([^=]+)=\s*(.*)$/` - colon lines matched
 * nothing. Unmatched lines are dropped silently, so following the placeholder,
 * or pasting a header block out of curl or devtools, returned an empty array,
 * and the panel wrote that empty array over the user's headers. No error, no
 * warning, every header gone.
 *
 * The first test below is that exact placeholder text. Revert `splitHeaderLine`
 * to the old equals-only regex and it fails with `[]`.
 */

import { describe, it, expect } from "vitest";
import {
	formatHeadersToText,
	parseHeadersFromText,
	isNoOpHeadersEdit,
	unreadHeaderLines,
} from "./headers-format";
import type { KeyValueItem } from "@/types";

/** The parsed shape, minus the generated id that varies per call. */
const pairs = (text: string) =>
	parseHeadersFromText(text).map(({ key, value }) => ({ key, value }));

/** Build the array shape `formatHeadersToText` consumes. */
const items = (...kv: Array<[string, string]>): KeyValueItem[] =>
	kv.map(([key, value], i) => ({ id: `id-${i}`, key, value, enabled: true }));

describe("the format the panel tells the user to write", () => {
	it("parses the placeholder's own example", () => {
		// Verbatim from HeadersPanel's textarea placeholder.
		const placeholder = [
			"User-Agent: MyApp/1.0",
			"Authorization: Bearer token",
			"Content-Type: application/json",
		].join("\n");

		expect(pairs(placeholder)).toEqual([
			{ key: "User-Agent", value: "MyApp/1.0" },
			{ key: "Authorization", value: "Bearer token" },
			{ key: "Content-Type", value: "application/json" },
		]);
	});

	it("writes headers back in the same colon form it reads", () => {
		expect(formatHeadersToText(items(["Accept", "application/json"]))).toBe(
			"Accept: application/json"
		);
	});

	it("round-trips without drift", () => {
		const original = items(["Accept", "application/json"], ["X-Trace", "abc-123"]);
		expect(pairs(formatHeadersToText(original))).toEqual([
			{ key: "Accept", value: "application/json" },
			{ key: "X-Trace", value: "abc-123" },
		]);
	});
});

describe("the equals form still works", () => {
	it("accepts what the old parser accepted", () => {
		// Anything a user already had typed keeps parsing.
		expect(pairs("X-Legacy=value")).toEqual([{ key: "X-Legacy", value: "value" }]);
	});

	it("reads a mixed block one line at a time", () => {
		expect(pairs("Accept: application/json\nX-Legacy=value")).toEqual([
			{ key: "Accept", value: "application/json" },
			{ key: "X-Legacy", value: "value" },
		]);
	});
});

describe("which separator wins when a line holds both", () => {
	it("splits at the colon when the equals is inside the value", () => {
		// A bearer token, a base64 payload, a signed URL - all carry `=`.
		expect(pairs("Authorization: Bearer YWJjPT0=")).toEqual([
			{ key: "Authorization", value: "Bearer YWJjPT0=" },
		]);
	});

	it("splits at the equals when the colon is inside the value", () => {
		expect(pairs("X-Origin=https://example.com:8443")).toEqual([
			{ key: "X-Origin", value: "https://example.com:8443" },
		]);
	});

	it("keeps a bare port in a Host value attached to its host", () => {
		expect(pairs("Host: example.com:8080")).toEqual([
			{ key: "Host", value: "example.com:8080" },
		]);
	});
});

describe("lines that name no header", () => {
	it.each([
		["no separator at all", "justsometext"],
		["a leading colon", ": orphaned"],
		["a leading equals", "=orphaned"],
		["whitespace before the separator", "   : orphaned"],
	])("drops %s", (_label, line) => {
		expect(pairs(line)).toEqual([]);
	});

	it("drops blank lines without dropping the rest", () => {
		expect(pairs("Accept: text/html\n\n   \nX-Trace: 1")).toEqual([
			{ key: "Accept", value: "text/html" },
			{ key: "X-Trace", value: "1" },
		]);
	});
});

describe("no header is protected from bulk edit any more (issue #1229)", () => {
	// The app used to seed and defend `X-Vayu-Version`, so bulk edit hid it on
	// the way out and refused it on the way in. Nothing here is Vayu's now: the
	// engine adds what it adds at send time, and the table is the user's alone -
	// so a name that happens to look like one of the old ones round-trips like
	// any other. Restore either filter and both cases below fail.
	it("parses a header the old parser silently dropped", () => {
		expect(pairs("X-Vayu-Version: 9.9.9\nAccept: */*")).toEqual([
			{ key: "X-Vayu-Version", value: "9.9.9" },
			{ key: "Accept", value: "*/*" },
		]);
	});

	it("offers every row for editing on the way out", () => {
		const text = formatHeadersToText(items(["X-Vayu-Version", "1.0.0"], ["Accept", "*/*"]));
		expect(text).toBe("X-Vayu-Version: 1.0.0\nAccept: */*");
	});
});

describe("repeated names", () => {
	it("keeps both, which is what the panel's hint now says", () => {
		// The hint used to promise "duplicate keys will override previous
		// values". Nothing dedupes, and repeated headers are legal HTTP.
		expect(pairs("Set-Cookie: a=1\nSet-Cookie: b=2")).toEqual([
			{ key: "Set-Cookie", value: "a=1" },
			{ key: "Set-Cookie", value: "b=2" },
		]);
	});
});

describe("a disabled row round-trips disabled (issue #1480)", () => {
	it("writes a disabled row with a leading `// `", () => {
		const rows: KeyValueItem[] = [
			{ id: "1", key: "Authorization", value: "Bearer abc", enabled: false },
			{ id: "2", key: "Accept", value: "*/*", enabled: true },
		];
		expect(formatHeadersToText(rows)).toBe("// Authorization: Bearer abc\nAccept: */*");
	});

	it("reads the marker back as enabled: false, and leaves the rest of the line alone", () => {
		const parsed = parseHeadersFromText("// Authorization: Bearer abc\nAccept: */*");
		expect(parsed.map(({ key, value, enabled }) => ({ key, value, enabled }))).toEqual([
			{ key: "Authorization", value: "Bearer abc", enabled: false },
			{ key: "Accept", value: "*/*", enabled: true },
		]);
	});

	it("also disables a hand-typed marker with no space after the slashes", () => {
		const parsed = parseHeadersFromText("//Authorization: Bearer abc");
		expect(parsed[0]).toMatchObject({ enabled: false, key: "Authorization" });
	});

	it("does not mistake `//` inside a value for the marker", () => {
		// The marker is anchored to the start of the line; a Referer header
		// legitimately carries `//` well past its own start.
		const parsed = parseHeadersFromText("Referer: https://example.com/a//b");
		expect(parsed[0]).toEqual({
			id: parsed[0].id,
			key: "Referer",
			value: "https://example.com/a//b",
			enabled: true,
		});
	});

	// Mutation check: reverting formatHeadersToText to always write "" instead
	// of "// " for a disabled row collapses this whole round trip - the second
	// test above would still pass (nothing to strip), but the first reds.
	it("round-trips a mix of enabled and disabled rows byte for byte", () => {
		const rows: KeyValueItem[] = [
			{ id: "1", key: "X-On", value: "1", enabled: true },
			{ id: "2", key: "X-Off", value: "2", enabled: false },
		];
		const text = formatHeadersToText(rows);
		expect(pairs(text)).toEqual([
			{ key: "X-On", value: "1" },
			{ key: "X-Off", value: "2" },
		]);
		expect(parseHeadersFromText(text).map((h) => h.enabled)).toEqual([true, false]);
	});
});

describe("a value keeps its whitespace (issue #1480)", () => {
	it("preserves a trailing space", () => {
		expect(pairs("X-Sig: abc ")).toEqual([{ key: "X-Sig", value: "abc " }]);
	});

	it("preserves a leading space past the one conventional space after the separator", () => {
		expect(pairs("X-Sig:  abc")).toEqual([{ key: "X-Sig", value: " abc" }]);
	});

	it("round-trips a value with meaningful whitespace unchanged", () => {
		const original: KeyValueItem[] = [{ id: "1", key: "X-Sig", value: "abc ", enabled: true }];
		expect(pairs(formatHeadersToText(original))).toEqual([{ key: "X-Sig", value: "abc " }]);
	});

	// Mutation check: restoring the old `.trim()` on the value makes this red
	// while every other test in this file (whose fixtures have no stray
	// whitespace) stays green - which is exactly how the bug shipped unnoticed.
	it("still has no separator-adjacent space in a value with none to begin with", () => {
		expect(pairs("Accept: application/json")).toEqual([
			{ key: "Accept", value: "application/json" },
		]);
	});
});

describe("isNoOpHeadersEdit", () => {
	const rows: KeyValueItem[] = [
		{ id: "1", key: "Accept", value: "*/*", enabled: true },
		{ id: "2", key: "X-Off", value: "2", enabled: false },
	];

	it("is true for the exact text the panel would offer for these rows", () => {
		expect(isNoOpHeadersEdit(formatHeadersToText(rows), rows)).toBe(true);
	});

	it("is true even when ids differ, since ids are never part of the text", () => {
		const reparsed = parseHeadersFromText(formatHeadersToText(rows));
		expect(isNoOpHeadersEdit(formatHeadersToText(reparsed), rows)).toBe(true);
	});

	it("is false when a row's enabled state actually changed", () => {
		const reEnabled = formatHeadersToText(rows).replace("// X-Off: 2", "X-Off: 2");
		expect(isNoOpHeadersEdit(reEnabled, rows)).toBe(false);
	});

	it("is false when a value actually changed", () => {
		expect(isNoOpHeadersEdit("Accept: text/html\n// X-Off: 2", rows)).toBe(false);
	});
});

describe("a bulk commit keeps what the text cannot spell (#4237)", () => {
	const row = (id: string, key: string, value: string, extra: Partial<KeyValueItem> = {}) => ({
		id,
		key,
		value,
		enabled: true,
		...extra,
	});

	it("gives a restating line its row's id and description, and drops the source marker", () => {
		const previous = [row("1", "Accept", "*/*", { description: "d", source: "body-mode" })];
		const [kept] = parseHeadersFromText("// Accept: */*", previous);
		expect(kept).toEqual({
			id: "1",
			key: "Accept",
			value: "*/*",
			enabled: false,
			description: "d",
		});
	});

	it("gives an edited line its row's description by name in any case, with a new id", () => {
		const [edited] = parseHeadersFromText("accept: text/html", [
			row("1", "Accept", "*/*", { description: "d" }),
		]);
		expect(edited).toMatchObject({ key: "accept", value: "text/html", description: "d" });
		expect(edited.id).not.toBe("1");
	});

	it("claims restating lines before edited ones, then the first unclaimed row of the name", () => {
		const previous = [
			row("1", "Set-Cookie", "a=1", { description: "first" }),
			row("2", "Set-Cookie", "b=2", { description: "second" }),
		];
		const parsed = parseHeadersFromText("Set-Cookie: z\nSet-Cookie: a=1", previous);
		expect(parsed.map((h) => [h.id === "1", h.description])).toEqual([
			[false, "second"],
			[true, "first"],
		]);
	});
});

describe("unreadHeaderLines (#3694)", () => {
	it("names a line with no separator and the line it sits on, while the rest still parse", () => {
		const text = "A: 1\nnocolon\nB: 2";
		expect(unreadHeaderLines(text)).toEqual([{ lineNumber: 2, text: "nocolon" }]);
		expect(pairs(text)).toEqual([
			{ key: "A", value: "1" },
			{ key: "B", value: "2" },
		]);
	});

	it("counts blank lines in the number but does not report them", () => {
		expect(unreadHeaderLines("A: 1\n\n   \nnocolon\n: orphaned")).toEqual([
			{ lineNumber: 4, text: "nocolon" },
			{ lineNumber: 5, text: ": orphaned" },
		]);
	});

	it("reads a disabled line by the parser's rule: marker stripped, then split", () => {
		expect(unreadHeaderLines("// A: 1\n// nocolon\n//")).toEqual([
			{ lineNumber: 2, text: "// nocolon" },
			{ lineNumber: 3, text: "//" },
		]);
	});

	it("reports nothing for valid and blank lines", () => {
		expect(unreadHeaderLines("A: 1\n\n// B=2\n")).toEqual([]);
		expect(unreadHeaderLines("")).toEqual([]);
	});
});
