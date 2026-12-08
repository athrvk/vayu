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
 * The two-ended window (#3670, #4012): which items are mounted as the list is
 * appended to and trimmed and each sentinel is reached. What the Logs list adds
 * (a jump's opener, a drop off the newest end) is `useLogWindow.test.tsx`'s.
 *
 * Mutation checks (revert, confirm red, restore): leave the window at the
 * newest end when its first row is dropped and the trim case reds; drop the
 * cap from `grownUp`
 * or `grownDown` and its sentinel case mounts past `TWO_ENDED_WINDOW_MAX_ROWS`;
 * drop the `beforeGrowUp` call and the "tells the caller" case reds; re-anchor
 * only on a new reset key and the Follow off, trim and bottom sentinel cases
 * lose the reader's rows; keep the anchor across a new reset key and the
 * replaced-list case stays grown; keep the grown count on a resume and the
 * resume case mounts the cap; drop to one step whenever following, not on the
 * change to it, and the growth made while following is lost. For `reveal`: drop the `at < start`
 * branch of `grownTo` and the row above reds; drop the `at >= end` branch and the row below reds;
 * return true for a row already mounted and the "already mounted" case reds.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { stubSentinelObserver, type SentinelObserver } from "@/test/sentinel-observer.testkit";
import {
	TWO_ENDED_WINDOW_MAX_ROWS,
	TWO_ENDED_WINDOW_STEP,
	useTwoEndedWindow,
} from "./useTwoEndedWindow";

interface Row {
	n: number;
}

const rows = (from: number, to: number): Row[] =>
	Array.from({ length: to - from }, (_, n) => ({ n: from + n }));

/** The numbers of the first and last rows @p shown spans. */
function span(shown: readonly Row[]): [number | null, number | null] {
	return [shown[0]?.n ?? null, shown[shown.length - 1]?.n ?? null];
}

interface Props {
	items: Row[];
	follow: boolean;
	resetKey: unknown;
}

function renderWindow(initial: Props, beforeGrowUp?: () => void) {
	return renderHook(
		(props: Props) =>
			useTwoEndedWindow(props.items, {
				follow: props.follow,
				resetKey: props.resetKey,
				beforeGrowUp,
			}),
		{ initialProps: initial }
	);
}

let observer: SentinelObserver;

beforeEach(() => {
	observer = stubSentinelObserver();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

/** Attach each sentinel the window asks for, as its list renders them. */
function attach(view: ReturnType<typeof renderWindow>) {
	const top = document.createElement("div");
	const bottom = document.createElement("div");
	act(() => {
		view.result.current.topSentinelRef(top);
		view.result.current.bottomSentinelRef(bottom);
	});
	return { top, bottom };
}

describe("useTwoEndedWindow", () => {
	it("mounts the newest step and moves with the tail while following", () => {
		const items = rows(0, 300);
		const view = renderWindow({ items, follow: true, resetKey: 1 });

		expect(view.result.current.shown).toHaveLength(TWO_ENDED_WINDOW_STEP);
		expect(span(view.result.current.shown)).toEqual([100, 299]);
		expect(view.result.current.start).toBe(100);
		expect(view.result.current.hasAbove).toBe(true);
		expect(view.result.current.hasBelow).toBe(false);

		view.rerender({ items: [...items, ...rows(300, 350)], follow: true, resetKey: 1 });

		expect(span(view.result.current.shown)).toEqual([150, 349]);
	});

	it("stays on the reader's rows when following stops, and leaves rows appended below unmounted", () => {
		const items = rows(0, 300);
		const view = renderWindow({ items, follow: true, resetKey: 1 });
		view.rerender({ items, follow: false, resetKey: 1 });

		view.rerender({ items: [...items, ...rows(300, 1_000)], follow: false, resetKey: 1 });

		expect(span(view.result.current.shown)).toEqual([100, 299]);
		expect(view.result.current.hasBelow).toBe(true);
	});

	it("keeps its first row through a trim of the oldest, and starts at the oldest held once that row goes", () => {
		const items = rows(0, 300);
		const view = renderWindow({ items, follow: true, resetKey: 1 });
		view.rerender({ items, follow: false, resetKey: 1 });

		view.rerender({
			items: [...items.slice(50), ...rows(300, 350)],
			follow: false,
			resetKey: 1,
		});
		expect(span(view.result.current.shown)).toEqual([100, 299]);
		expect(view.result.current.start).toBe(50);

		view.rerender({
			items: [...items.slice(150), ...rows(300, 400)],
			follow: false,
			resetKey: 1,
		});
		expect(span(view.result.current.shown)).toEqual([150, 349]);
		expect(view.result.current.hasAbove).toBe(false);
	});

	it("grows a step older at the top sentinel, and past the cap gives up the newest rows", () => {
		const items = rows(0, TWO_ENDED_WINDOW_MAX_ROWS + TWO_ENDED_WINDOW_STEP + 1);
		const view = renderWindow({ items, follow: false, resetKey: 1 });
		const { top } = attach(view);
		expect(span(view.result.current.shown)).toEqual([601, 800]);

		act(() => observer.reach(top));
		expect(span(view.result.current.shown)).toEqual([401, 800]);
		act(() => observer.reach(top));
		expect(view.result.current.shown).toHaveLength(TWO_ENDED_WINDOW_MAX_ROWS);
		act(() => observer.reach(top));

		expect(view.result.current.shown).toHaveLength(TWO_ENDED_WINDOW_MAX_ROWS);
		expect(span(view.result.current.shown)).toEqual([1, 600]);
		expect(view.result.current.hasBelow).toBe(true);
	});

	it("tells the caller before the top sentinel grows the window, and not for the bottom one", () => {
		// The caller holds the reader's place across a growth above them (#3675).
		const beforeGrowUp = vi.fn();
		const items = rows(0, 1_000);
		const view = renderWindow({ items, follow: false, resetKey: 1 }, beforeGrowUp);
		const { top, bottom } = attach(view);

		act(() => observer.reach(bottom));
		expect(beforeGrowUp).not.toHaveBeenCalled();

		act(() => observer.reach(top));
		expect(beforeGrowUp).toHaveBeenCalledTimes(1);
		expect(view.result.current.shown).toHaveLength(2 * TWO_ENDED_WINDOW_STEP);
	});

	it("mounts the next step at the bottom sentinel, and past the cap gives up the oldest rows", () => {
		const items = rows(0, 300);
		const view = renderWindow({ items, follow: true, resetKey: 1 });
		view.rerender({ items, follow: false, resetKey: 1 });
		view.rerender({ items: [...items, ...rows(300, 1_000)], follow: false, resetKey: 1 });
		const { bottom } = attach(view);

		act(() => observer.reach(bottom));
		expect(span(view.result.current.shown)).toEqual([100, 499]);
		act(() => observer.reach(bottom));
		expect(span(view.result.current.shown)).toEqual([100, 699]);
		act(() => observer.reach(bottom));

		expect(view.result.current.shown).toHaveLength(TWO_ENDED_WINDOW_MAX_ROWS);
		expect(span(view.result.current.shown)).toEqual([300, 899]);
		expect(view.result.current.hasAbove).toBe(true);
	});

	it("drops to the newest step when following resumes, and stays there once it stops again", () => {
		const items = rows(0, 1_000);
		const view = renderWindow({ items, follow: false, resetKey: 1 });
		const { top } = attach(view);
		act(() => observer.reach(top));
		act(() => observer.reach(top));
		expect(view.result.current.shown).toHaveLength(TWO_ENDED_WINDOW_MAX_ROWS);

		view.rerender({ items, follow: true, resetKey: 1 });
		expect(span(view.result.current.shown)).toEqual([800, 999]);

		view.rerender({ items, follow: false, resetKey: 1 });
		expect(span(view.result.current.shown)).toEqual([800, 999]);
	});

	it("keeps a growth the top sentinel made while still following", () => {
		// The sentinel can be reached in the frame before a scroll up stops following.
		const items = rows(0, 1_000);
		const view = renderWindow({ items, follow: true, resetKey: 1 });
		const { top } = attach(view);

		act(() => observer.reach(top));
		expect(span(view.result.current.shown)).toEqual([600, 999]);

		view.rerender({ items, follow: false, resetKey: 1 });
		expect(span(view.result.current.shown)).toEqual([600, 999]);
	});

	it("starts at the newest step again on a new reset key, and not on a longer list under the same one", () => {
		const items = rows(0, 1_000);
		const view = renderWindow({ items, follow: false, resetKey: "a" });
		const { top } = attach(view);
		act(() => observer.reach(top));
		expect(span(view.result.current.shown)).toEqual([600, 999]);

		view.rerender({ items: [...items, ...rows(1_000, 1_100)], follow: false, resetKey: "a" });
		expect(span(view.result.current.shown)).toEqual([600, 999]);

		view.rerender({ items: rows(2_000, 2_500), follow: false, resetKey: "b" });
		expect(span(view.result.current.shown)).toEqual([2_300, 2_499]);
	});

	it("mounts every row where there is no observer to reach the rest by", () => {
		vi.unstubAllGlobals();
		vi.stubGlobal("IntersectionObserver", undefined);
		const items = rows(0, 1_000);

		const view = renderWindow({ items, follow: false, resetKey: 1 });

		expect(view.result.current.shown).toHaveLength(1_000);
		expect(view.result.current.start).toBe(0);
		expect(view.result.current.hasAbove).toBe(false);
		expect(view.result.current.hasBelow).toBe(false);
	});

	it("mounts a row above the window, a step towards it, and past the cap gives up the newest rows", () => {
		const items = rows(0, 300);
		const view = renderWindow({ items, follow: true, resetKey: 1 });
		view.rerender({ items, follow: false, resetKey: 1 });
		expect(span(view.result.current.shown)).toEqual([100, 299]);

		act(() => expect(view.result.current.reveal(items[99])).toBe(true));
		expect(span(view.result.current.shown)).toEqual([0, 299]);

		const long = rows(0, 1_000);
		view.rerender({ items: long, follow: false, resetKey: 2 });
		expect(span(view.result.current.shown)).toEqual([800, 999]);
		act(() => expect(view.result.current.reveal(long[100])).toBe(true));
		expect(span(view.result.current.shown)).toEqual([100, 699]);
	});

	it("mounts a row below the window, and past the cap gives up the oldest rows", () => {
		const held = rows(0, 300);
		const view = renderWindow({ items: held, follow: true, resetKey: 1 });
		view.rerender({ items: held, follow: false, resetKey: 1 });
		const items = [...held, ...rows(300, 1_000)];
		view.rerender({ items, follow: false, resetKey: 1 });
		expect(span(view.result.current.shown)).toEqual([100, 299]);

		act(() => expect(view.result.current.reveal(items[300])).toBe(true));
		expect(span(view.result.current.shown)).toEqual([100, 499]);

		act(() => expect(view.result.current.reveal(items[900])).toBe(true));
		expect(span(view.result.current.shown)).toEqual([301, 900]);
	});

	it("leaves the window alone for a row it already mounts, or that the list does not hold", () => {
		const items = rows(0, 1_000);
		const view = renderWindow({ items, follow: false, resetKey: 1 });
		const before = view.result.current.shown;

		act(() => expect(view.result.current.reveal(items[900])).toBe(false));
		act(() => expect(view.result.current.reveal({ n: 5_000 })).toBe(false));

		expect(view.result.current.shown).toEqual(before);
	});
});
