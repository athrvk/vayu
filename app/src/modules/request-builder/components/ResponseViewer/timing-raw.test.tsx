/**
 * @vitest-environment jsdom
 */
/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The Timing tab's palette, and the Raw tab's two silent no-ops.
 *
 * **Two phases were painted from outside the categorical set.** TTFB took
 * `--primary` and Download took `--success`. The design system forbids a chart
 * series on `--primary` because it tracks the user's accent, and this is what
 * that costs: under the green scheme `--primary` is hue 142 and `--success` is
 * hue 142, three points of lightness apart, so two of five phases rendered as
 * the same swatch. Under the default orange, TTFB sat 14 degrees from Connect's
 * amber. `--success` was independently wrong - a status token spent on a series
 * with no status.
 *
 * The colours are inline `style` values rather than classes, so this reads them
 * off the element. jsdom does not resolve `var()`, which is the point: the
 * assertion is about *which token was named*, and naming is exactly what went
 * wrong.
 *
 * **The Raw tab's old empty state could never render, and is gone.** The guard
 * was `if (!rawRequest && !response)` where `response` is a required object -
 * always truthy. `buildRawResponse` always emits a status line, so a response
 * that arrived is never empty. The one empty case is a status 0 failure with no
 * recorded request, which has its own condition (issue #1884).
 *
 * **And its editor asked for a language that did not exist.** Monaco ships no
 * `http`; unknown ids fall back to plain text, so the one tab whose job is
 * reading a protocol exchange was undifferentiated grey.
 */

import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import type { ResponseTiming } from "../../types";

/** Captures what language the Raw tab actually asks its editor for. */
const editorProps: { language?: string; value?: string; options?: Record<string, unknown> }[] = [];
vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: (p: { language?: string; value?: string; options?: Record<string, unknown> }) => {
		editorProps.push(p);
		return <div data-testid="code-editor" />;
	},
}));

const ResponseTimingTab = (await import("./ResponseTimingTab")).default;
const RawRequestResponse = (await import("./RawRequestResponse")).default;

const { registerHttpLanguage, HTTP_LANGUAGE_ID, SENT_MARKER, RECEIVED_MARKER, markLines } =
	await import("@/lib/http-language");

/** `Array.at` is outside this tsconfig's lib target. */
const last = () => editorProps[editorProps.length - 1];

const timing: ResponseTiming = {
	totalMs: 1011,
	wireMs: 1008,
	queueWaitMs: 0.2,
	dnsMs: 64,
	connectMs: 214,
	tlsMs: 517,
	firstByteMs: 213,
	downloadMs: 12,
};

function swatchTokens() {
	const { container } = render(
		<TooltipProvider>
			<ResponseTimingTab timing={timing} />
		</TooltipProvider>
	);
	return Array.from(container.querySelectorAll<HTMLElement>("[style]"))
		.map((el) => el.getAttribute("style") ?? "")
		.map((s) => /var\((--[a-z0-9-]+)\)/.exec(s)?.[1])
		.filter((t): t is string => Boolean(t));
}

describe("the timing waterfall's palette", () => {
	it("names a token for every phase (guards the scan itself)", () => {
		// The bar segments and the legend swatches both carry one.
		expect(swatchTokens().length).toBeGreaterThanOrEqual(5);
	});

	it("spends no accent-tracking token on a series", () => {
		// `--primary` and `--chart-1` are the same value per scheme, and both
		// move with the user's accent - so either can land on a neighbour.
		const tokens = swatchTokens();
		expect(tokens).not.toContain("--primary");
		expect(tokens).not.toContain("--chart-1");
	});

	it("spends no status token on a series", () => {
		const tokens = swatchTokens();
		for (const token of tokens) {
			expect(token).not.toMatch(
				new RegExp(String.raw`^--(success|destructive|warning|status)`)
			);
		}
	});

	it("gives the five phases five distinct hues", () => {
		// The failure this replaces was two phases resolving to the same colour,
		// which is invisible in the source because the tokens were spelled
		// differently.
		const phases = swatchTokens().filter((t) => t.startsWith("--chart-"));
		expect(new Set(phases).size).toBe(5);
	});
});

describe("the http language the Raw tab asks for", () => {
	it("is registered, because Monaco ships no such language", () => {
		const registered: string[] = [];
		const fake = {
			languages: {
				getLanguages: () => registered.map((id) => ({ id })),
				register: ({ id }: { id: string }) => registered.push(id),
				setMonarchTokensProvider: () => {},
			},
		} as unknown as typeof import("monaco-editor");

		registerHttpLanguage(fake);
		expect(registered).toEqual([HTTP_LANGUAGE_ID]);
	});

	it("does not register twice, which would stack a second tokenizer", () => {
		const registered: string[] = [];
		const fake = {
			languages: {
				getLanguages: () => registered.map((id) => ({ id })),
				register: ({ id }: { id: string }) => registered.push(id),
				setMonarchTokensProvider: () => {},
			},
		} as unknown as typeof import("monaco-editor");

		registerHttpLanguage(fake);
		registerHttpLanguage(fake);
		expect(registered).toHaveLength(1);
	});
});

describe("the Raw tab", () => {
	const response = { status: 200, statusText: "OK", headers: { server: "nginx" }, body: "{}" };

	it("marks every line with its direction, curl-style", () => {
		/*
		 * Postman and Bruno both mean "the unformatted response body" by Raw, and
		 * put the whole exchange somewhere else - Bruno's Timeline, Postman's
		 * Console. JMeter splits it across tabs. None of them glues the halves
		 * together with a rule through the middle, which is what this did.
		 *
		 * `>` and `<` are what `curl -v` and HTTPie print, so every line says
		 * which half it belongs to and an excerpt stays unambiguous without its
		 * boundary.
		 */
		editorProps.length = 0;
		render(<RawRequestResponse rawRequest="GET /orders HTTP/1.1" response={response} />);

		const lines = (last()?.value ?? "").split("\n");
		expect(lines).toContain(`${SENT_MARKER} GET /orders HTTP/1.1`);
		expect(lines.some((l) => l.startsWith(`${RECEIVED_MARKER} HTTP/1.1 200`))).toBe(true);

		// Every non-empty line carries a marker - no bare payload lines.
		for (const line of lines.filter(Boolean)) {
			expect(line[0]).toMatch(/[<>]/);
		}
	});

	it("keeps no separator line, because the markers replaced it", () => {
		// The 60 box characters were a fixed width in a resizable pane, and they
		// landed in the clipboard as content that is not part of any HTTP message.
		editorProps.length = 0;
		render(<RawRequestResponse rawRequest="GET / HTTP/1.1" response={response} />);

		const value = last()?.value ?? "";
		expect(value).not.toMatch(/─{3,}/);
		expect(value).not.toContain("#");
	});

	it("asks for the language that now exists", () => {
		editorProps.length = 0;
		render(<RawRequestResponse rawRequest="GET / HTTP/1.1" response={response} />);
		expect(last()?.language).toBe(HTTP_LANGUAGE_ID);
	});

	it("still renders the response when the request was not recorded", () => {
		// Restored traces omit `rawRequest`. That is not an empty tab.
		editorProps.length = 0;
		render(<RawRequestResponse rawRequest="" response={response} />);

		const value = last()?.value ?? "";
		expect(value).toContain("200");
		// Nothing was sent, so nothing carries the sent marker.
		expect(value).not.toMatch(/^>/m);
	});

	it("has no empty state for a response that arrived, whether or not the request was recorded", () => {
		/*
		 * The original guard `!rawRequest && !response` could not fire -
		 * `response` is a required object. `buildRawResponse` always emits a
		 * status line, so a response that arrived is never an empty tab.
		 */
		editorProps.length = 0;
		render(
			<RawRequestResponse
				rawRequest=""
				response={{ status: 200, statusText: "OK", headers: {}, body: "" }}
			/>
		);
		expect(screen.queryByText(/no raw data available/i)).toBeNull();
		expect(last()?.value).toContain("HTTP/1.1 200 OK");
	});

	it("prints no response under the request when nothing came back (status 0)", () => {
		// `HTTP/1.1 0` is a status line no server sent.
		editorProps.length = 0;
		render(
			<RawRequestResponse
				rawRequest="GET /slow HTTP/1.1"
				response={{ status: 0, statusText: "", headers: {}, body: "" }}
			/>
		);

		const lines = (last()?.value ?? "").split("\n");
		expect(lines).toContain(`${SENT_MARKER} GET /slow HTTP/1.1`);
		expect(lines.some((l) => l.startsWith(RECEIVED_MARKER))).toBe(false);
		expect(last()?.value).not.toContain("HTTP/1.1 0");
	});

	it("says no request was recorded for status 0 without one, rather than an editor", () => {
		editorProps.length = 0;
		render(
			<RawRequestResponse
				rawRequest=""
				response={{ status: 0, statusText: "", headers: {}, body: "" }}
			/>
		);

		expect(editorProps).toHaveLength(0);
		expect(screen.getByText("No request was recorded")).toBeTruthy();
	});
});

describe("what the Raw editor is configured to show", () => {
	const response = { status: 200, statusText: "OK", headers: {}, body: "{}" };

	it("hides the line numbers and the gutter they sat in", () => {
		/*
		 * Every line opens with `>` or `<`, so a number column is a second
		 * left-hand rail competing with the one that carries meaning. Turning the
		 * numbers off alone is not enough - Monaco keeps reserving the gutter
		 * unless the two width options go to zero as well.
		 */
		editorProps.length = 0;
		render(<RawRequestResponse rawRequest="GET / HTTP/1.1" response={response} />);

		const opts = last()?.options ?? {};
		expect(opts.lineNumbers).toBe("off");
		expect(opts.lineNumbersMinChars).toBe(0);
		expect(opts.lineDecorationsWidth).toBe(0);
	});
});

describe("where a bare marker appears", () => {
	/*
	 * Validating the rendered Raw tab turned up a comment that lied: `markLines`
	 * claimed trailing blank lines were "dropped and re-added as a bare marker".
	 * They are only dropped. The behaviour is right and the comment was wrong, so
	 * the behaviour is pinned here rather than left as an accident of a regex.
	 *
	 * The rule that falls out of dropping only *trailing* whitespace: a bare
	 * marker appears wherever a blank line separates a head from a body, and
	 * nowhere else. curl prints that line at the end of a bodyless head too; this
	 * does not, because there it separates nothing.
	 */
	it("shows one between a request's head and its body", () => {
		const post = 'POST /o HTTP/1.1\r\nHost: x\r\n\r\n{"q":2}\r\n';
		expect(markLines(post, SENT_MARKER).split("\n")).toEqual([
			`${SENT_MARKER} POST /o HTTP/1.1`,
			`${SENT_MARKER} Host: x`,
			SENT_MARKER,
			`${SENT_MARKER} {"q":2}`,
		]);
	});

	it("shows none after a bodyless request, where it would separate nothing", () => {
		// The GET case, which is what surfaced the wrong comment.
		const get = "GET /json HTTP/1.1\r\nHost: httpbin.org\r\n\r\n";
		const lines = markLines(get, SENT_MARKER).split("\n");
		expect(lines).toEqual([
			`${SENT_MARKER} GET /json HTTP/1.1`,
			`${SENT_MARKER} Host: httpbin.org`,
		]);
		expect(lines[lines.length - 1]).not.toBe(SENT_MARKER);
	});

	it("shows one between a response's head and its body", () => {
		const res = 'HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n{"a":1}\n';
		expect(markLines(res, RECEIVED_MARKER).split("\n")).toEqual([
			`${RECEIVED_MARKER} HTTP/1.1 200 OK`,
			`${RECEIVED_MARKER} content-type: application/json`,
			RECEIVED_MARKER,
			`${RECEIVED_MARKER} {"a":1}`,
		]);
	});
});
