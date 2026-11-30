/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 * @vitest-environment jsdom
 */

/**
 * The request's name on a Console row (#4008) is a `TruncatedText` that must never be a `shrink-0`
 * box: it is user text and would push the URL, the status and the actions out of a narrow row.
 * jsdom has no layout, so the rendered classes are what is asserted. On the Send's title the name
 * keeps a floor and a share of the row and the URL's shrink weight is the larger, so a long URL
 * gives up its room first; remove the floor or the weight and "keeps a floor" or "lets the URL
 * shrink first" fails; add `shrink-0` to either name and that row's "never shrink-0" case fails.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, within } from "@testing-library/react";
import { render } from "@/test/render-with-tooltips";
import { useConsoleStore, type ConsoleRow, type ConsoleRowInput } from "@/stores/console-store";
import { LineRow } from "./LineRow";
import { RequestRow } from "./RequestRow";

const NAME = "Create order";
const URL_TEXT = "https://api.test/orders";

const exchange = { requestHeaders: {}, responseHeaders: {} };

const rowsFrom = (inputs: ConsoleRowInput[]): ConsoleRow[] => {
	act(() => useConsoleStore.getState().append(inputs));
	return [...useConsoleStore.getState().rows];
};

beforeEach(() => useConsoleStore.getState().clear());
afterEach(cleanup);

/** The class list of the element drawing @p text, asserted to exist so the guard scanned something. */
function classesOf(container: HTMLElement, text: string): string {
	const element = within(container).getByText(text);
	expect(element.className).not.toBe("");
	return element.className;
}

describe("the name on a Send's title", () => {
	const draw = (kind: "send" | "scriptRequest") => {
		const [row] = rowsFrom([
			kind === "send"
				? {
						kind,
						method: "GET",
						url: URL_TEXT,
						status: 200,
						timeMs: 1,
						sizeBytes: 1,
						exchange,
						requestName: NAME,
					}
				: {
						kind,
						source: "pre",
						method: "GET",
						url: URL_TEXT,
						status: 200,
						timeMs: 1,
						sizeBytes: 1,
						exchange,
						requestName: NAME,
					},
		]);
		if (row.kind !== "send" && row.kind !== "scriptRequest")
			throw new Error("not a request row");
		return render(<RequestRow row={row} isExpanded={false} onToggle={() => {}} />).container;
	};

	it.each(["send", "scriptRequest"] as const)("is never shrink-0 on a %s", (kind) => {
		expect(classesOf(draw(kind), NAME)).not.toMatch(/(^|\s)shrink-0(\s|$)/);
	});

	it("keeps a floor and a share of the row, and truncates", () => {
		const classes = classesOf(draw("send"), NAME);
		expect(classes).toMatch(/\bmin-w-16\b/);
		expect(classes).toMatch(/\bmax-w-\[40%\]/);
		expect(classes).toMatch(/\btruncate\b/);
	});

	it("lets the URL shrink first", () => {
		const container = draw("send");
		const url = classesOf(container, URL_TEXT);
		const weight = Number(/\bshrink-\[(\d+)\]/.exec(url)?.[1]);
		expect(weight).toBeGreaterThan(1);
		expect(url).toMatch(/\bmin-w-0\b/);
		expect(url).toMatch(/\btruncate\b/);
		expect(classesOf(container, NAME)).not.toMatch(/\bshrink-\[/);
	});
});

describe("the name on a script line", () => {
	const drawLine = () => {
		const [row] = rowsFrom([
			{ kind: "line", source: "pre", level: "log", message: "warming up", requestName: NAME },
		]);
		if (row.kind !== "line") throw new Error("not a line row");
		return render(<LineRow row={row} />).container;
	};

	it("is never shrink-0, truncates and is capped", () => {
		const classes = classesOf(drawLine(), NAME);
		expect(classes).not.toMatch(/(^|\s)shrink-0(\s|$)/);
		expect(classes).toMatch(/\bmin-w-0\b/);
		expect(classes).toMatch(/\bmax-w-40\b/);
		expect(classes).toMatch(/\btruncate\b/);
	});
});
