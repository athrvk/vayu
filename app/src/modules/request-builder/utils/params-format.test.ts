/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The params bulk editor dropped two kinds of line in silence, and the panel
 * wrote the result over the user's params either way.
 *
 * The old parser was `/^([^=]+)=\s*(.*)$/` - `=` or nothing:
 *
 *   - `Authorization: Bearer abc` has no `=`, so pasting a header block by
 *     mistake returned `[]`, and every param the user had was replaced by
 *     nothing. No error, no warning, same failure the Headers tab already had
 *     fixed for itself.
 *   - `page` matched nothing either, although `?page` is a legal valueless
 *     parameter and `buildUrlWithParams` already emits exactly that.
 *
 * **Why params and headers cannot share one separator**, which is the question
 * that turned these up: a param *name* may legally contain a colon
 * (`filter:status=open` - JIRA, Elasticsearch, OData), a header name may not.
 * So headers split at whichever of `:` or `=` comes first, while params must
 * let `=` win wherever it is and consult `:` only when there is no `=` at all.
 * The shared rule is one level up - see `kv-line.ts`.
 */

import { describe, it, expect } from "vitest";
import {
	formatParamsToText,
	parseParamsFromText,
	isNoOpParamsEdit,
	unreadParamLines,
} from "./params-format";
import type { KeyValueItem } from "@/types";

const pairs = (text: string) => parseParamsFromText(text).map(({ key, value }) => ({ key, value }));

const items = (...kv: Array<[string, string]>): KeyValueItem[] =>
	kv.map(([key, value], i) => ({ id: `id-${i}`, key, value, enabled: true }));

describe("the format the panel tells the user to write", () => {
	it("parses the placeholder's own example", () => {
		// Verbatim from the ParamsPanel textarea placeholder.
		expect(pairs("page=1\nlimit=10\nsort=name")).toEqual([
			{ key: "page", value: "1" },
			{ key: "limit", value: "10" },
			{ key: "sort", value: "name" },
		]);
	});

	it("round-trips without drift", () => {
		const original = items(["page", "1"], ["q", "hello world"]);
		expect(pairs(formatParamsToText(original))).toEqual([
			{ key: "page", value: "1" },
			{ key: "q", value: "hello world" },
		]);
	});
});

describe("a param name may contain a colon", () => {
	it("splits at the equals, not the colon", () => {
		// The line that proves params and headers cannot share a rule. Under the
		// headers rule (first of either) this becomes `filter` / `status=open`.
		expect(pairs("filter:status=open")).toEqual([{ key: "filter:status", value: "open" }]);
	});

	it("keeps a colon inside a value attached to it", () => {
		expect(pairs("redirect=https://example.com/cb")).toEqual([
			{ key: "redirect", value: "https://example.com/cb" },
		]);
	});

	it("keeps a time value intact", () => {
		expect(pairs("from=12:30")).toEqual([{ key: "from", value: "12:30" }]);
	});
});

describe("a header block pasted here", () => {
	it("parses instead of vanishing", () => {
		// The whole failure: no `=` anywhere, so the old parser returned [] and
		// the panel wrote that over the user's params.
		expect(pairs("Authorization: Bearer abc\nAccept: application/json")).toEqual([
			{ key: "Authorization", value: "Bearer abc" },
			{ key: "Accept", value: "application/json" },
		]);
	});

	it("still prefers the equals when a line has both", () => {
		expect(pairs("X-Origin=https://example.com:8443")).toEqual([
			{ key: "X-Origin", value: "https://example.com:8443" },
		]);
	});
});

describe("a valueless parameter", () => {
	it("survives a round trip", () => {
		// `?page` is legal, and `buildUrlWithParams` already emits it - so losing
		// it here was the editor disagreeing with the thing that sends it.
		expect(pairs("page")).toEqual([{ key: "page", value: "" }]);
	});

	it("is read from a line with no `=`, and an empty value from `page=` (#1772)", () => {
		const [bare, empty] = parseParamsFromText("page\nsort=");
		expect(bare).toMatchObject({ key: "page", value: "", valueless: true });
		expect(empty).toMatchObject({ key: "sort", value: "" });
		expect(empty.valueless).toBeUndefined();
	});

	it("writes back as a bare key, and an empty value as `page=` (#1772)", () => {
		// Each line is what `buildUrlWithParams` sends for the row.
		const [valueless, empty] = items(["page", ""], ["sort", ""]);
		expect(formatParamsToText([{ ...valueless, valueless: true }, empty])).toBe("page\nsort=");
	});

	it("counts gaining or losing the `=` as an edit (#1772)", () => {
		const [row] = items(["page", ""]);
		expect(isNoOpParamsEdit("page=", [row])).toBe(true);
		expect(isNoOpParamsEdit("page", [row])).toBe(false);
		expect(isNoOpParamsEdit("page=", [{ ...row, valueless: true }])).toBe(false);
	});

	it("does not turn a valued param into a bare one", () => {
		expect(formatParamsToText(items(["page", "2"]))).toBe("page=2");
	});
});

describe("lines that name nothing", () => {
	it.each([
		["a leading equals", "=orphaned"],
		["a leading colon", ": orphaned"],
		["whitespace before the separator", "   = orphaned"],
	])("drops %s", (_label, line) => {
		// An empty key is a row the user can neither identify nor fix.
		expect(pairs(line)).toEqual([]);
	});

	it("drops blank lines without dropping the rest", () => {
		expect(pairs("page=1\n\n   \nlimit=10")).toEqual([
			{ key: "page", value: "1" },
			{ key: "limit", value: "10" },
		]);
	});
});

describe("a disabled row round-trips disabled (issue #1480)", () => {
	it("writes a disabled row with a leading `// `", () => {
		const rows: KeyValueItem[] = [
			{ id: "1", key: "debug", value: "1", enabled: false },
			{ id: "2", key: "page", value: "2", enabled: true },
		];
		expect(formatParamsToText(rows)).toBe("// debug=1\npage=2");
	});

	it("reads the marker back as enabled: false", () => {
		const parsed = parseParamsFromText("// debug=1\npage=2");
		expect(parsed.map(({ key, value, enabled }) => ({ key, value, enabled }))).toEqual([
			{ key: "debug", value: "1", enabled: false },
			{ key: "page", value: "2", enabled: true },
		]);
	});

	it("disables a bare, valueless key too", () => {
		const parsed = parseParamsFromText("// verbose");
		expect(parsed[0]).toMatchObject({ key: "verbose", value: "", enabled: false });
	});
});

describe("a value keeps its whitespace (issue #1480)", () => {
	it("preserves a trailing space", () => {
		expect(pairs("q=hello ")).toEqual([{ key: "q", value: "hello " }]);
	});

	it("round-trips a value with meaningful whitespace unchanged", () => {
		const original: KeyValueItem[] = [{ id: "1", key: "q", value: "hello ", enabled: true }];
		expect(pairs(formatParamsToText(original))).toEqual([{ key: "q", value: "hello " }]);
	});
});

describe("isNoOpParamsEdit", () => {
	const rows: KeyValueItem[] = [
		{ id: "1", key: "page", value: "1", enabled: true },
		{ id: "2", key: "debug", value: "1", enabled: false },
	];

	it("is true for the exact text the panel would offer for these rows", () => {
		expect(isNoOpParamsEdit(formatParamsToText(rows), rows)).toBe(true);
	});

	it("is false when a row's enabled state actually changed", () => {
		const reEnabled = formatParamsToText(rows).replace("// debug=1", "debug=1");
		expect(isNoOpParamsEdit(reEnabled, rows)).toBe(false);
	});
});

describe("path rows stay out of bulk edit (issue #1764)", () => {
	const rows: KeyValueItem[] = [
		{ id: "q", key: "page", value: "1", enabled: true },
		{ id: "p", key: "id", value: "42", enabled: true, in: "path" },
	];

	it("are not written as lines", () => {
		expect(formatParamsToText(rows)).toBe("page=1");
	});

	it("do not make an unchanged commit look like an edit", () => {
		expect(isNoOpParamsEdit("page=1", rows)).toBe(true);
	});
});

/**
 * A bulk commit keeps the id of each row a line restates, so
 * `buildUrlWithParams` still sees it as carried over (issue #1771): an older
 * version's decoded `+05:00` for `%2B05%3A00` keeps its bytes through an edit
 * of another line.
 */
describe("a bulk commit keeps the ids of unchanged rows", () => {
	it("reuses each previous row's id once, and gives a changed line a new one", () => {
		// Mutation check: always calling `generateId` gives every line a new id.
		const previous: KeyValueItem[] = [
			{ id: "1", key: "tz", value: "+05:00", enabled: true },
			{ id: "2", key: "a", value: "1", enabled: true },
			{ id: "3", key: "a", value: "1", enabled: true },
		];
		const parsed = parseParamsFromText("tz=+05:00\na=1\na=1\na=1\nx=2", previous);
		expect(parsed.map((p) => p.id).slice(0, 3)).toEqual(["1", "2", "3"]);
		expect(["1", "2", "3"]).not.toContain(parsed[3].id);
		expect(["1", "2", "3"]).not.toContain(parsed[4].id);
	});
});

describe("a bulk commit keeps what the text cannot spell (#4237)", () => {
	const row = (id: string, value: string, extra: Partial<KeyValueItem> = {}): KeyValueItem => ({
		id,
		key: "tag",
		value,
		enabled: true,
		...extra,
	});

	it("gives a restating line the row's members, with the text's own enabled and bareness", () => {
		const previous = [
			row("1", "a", { description: "first", source: "body-mode", type: "text" }),
			{ ...row("2", "", { description: "bare" }), key: "flag", valueless: true as const },
		];
		const [kept, notBare] = parseParamsFromText("// tag=a\nflag=", previous);
		expect(kept).toEqual({ ...previous[0], enabled: false });
		expect(notBare).toMatchObject({ key: "flag", value: "", description: "bare" });
		expect(notBare.valueless).toBeUndefined();
	});

	it("gives an edited line its row's description and a new id", () => {
		const [edited] = parseParamsFromText("tag=b", [row("1", "a", { description: "first" })]);
		expect(edited).toMatchObject({ key: "tag", value: "b", description: "first" });
		expect(edited.id).not.toBe("1");
	});

	it("leaves a description off a line that matches no key", () => {
		const [added] = parseParamsFromText("other=b", [row("1", "a", { description: "first" })]);
		expect(added.description).toBeUndefined();
	});

	it("claims restating lines before edited ones, then the first unclaimed row of the key", () => {
		const previous = [
			row("1", "a", { description: "first" }),
			row("2", "b", { description: "second" }),
			row("3", "c", { description: "third" }),
		];
		// `tag=z` edits a row, but `tag=a` below restates the first: the edit takes the second.
		const parsed = parseParamsFromText("tag=z\ntag=a\ntag=y\ntag=x", previous);
		expect(parsed.map((p) => [p.id === "1", p.description])).toEqual([
			[false, "second"],
			[true, "first"],
			[false, "third"],
			[false, undefined],
		]);
	});
});

describe("unreadParamLines (#3694)", () => {
	it("names a line with an empty key and the line it sits on, while the rest still parse", () => {
		const text = "a=1\n=novalue\nb=2";
		expect(unreadParamLines(text)).toEqual([{ lineNumber: 2, text: "=novalue" }]);
		expect(pairs(text)).toEqual([
			{ key: "a", value: "1" },
			{ key: "b", value: "2" },
		]);
	});

	it("counts blank lines in the number but does not report them", () => {
		expect(unreadParamLines("a=1\n\n\n: orphaned")).toEqual([
			{ lineNumber: 4, text: ": orphaned" },
		]);
	});

	it("does not call a bare word unread: it is a valueless param", () => {
		expect(unreadParamLines("page\nfilter:status=open\n// debug")).toEqual([]);
	});

	it("reads a disabled line by the parser's rule: marker stripped, then split", () => {
		expect(unreadParamLines("// =novalue\n//")).toEqual([
			{ lineNumber: 1, text: "// =novalue" },
			{ lineNumber: 2, text: "//" },
		]);
	});
});
