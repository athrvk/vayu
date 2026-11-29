/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Keep a row the reader just opened in view (#4006): the Console's and the Logs tab's lists.
 *
 * An opened row grows below its header, so a row the reader clicked near the bottom of the scroller
 * ends up partly or wholly out of it. The caller says which row it toggled with the returned
 * function; once the commit that opened it has landed, the row's own scroller is scrolled by the
 * least that shows it (`scrollWithin`, never `scrollIntoView`, #1612). A row that was closed by the
 * toggle is left where it is.
 *
 * A row taller than the scroller cannot be shown whole, and scrolling by the least that shows its
 * bottom would carry its summary off the top. Such a row is revealed by its summary (the row's first
 * `[aria-expanded]` element), which stays in view with the expansion opening below it.
 *
 * The scroll goes through `scrollOwn` (`useStickToEnd`) so the scroll event it causes is not read
 * as the reader reaching the end. It runs in the commit's layout phase, once the opened row's
 * detail is laid out; a `skip-offscreen` row below settles to its real height a frame later, which
 * moves the end but not the row, because the list has stopped following by then.
 */

import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";
import { scrollWithin } from "@/lib/scroll-within";

const isTallerThan = (container: Element, row: Element) =>
	row.getBoundingClientRect().height > container.getBoundingClientRect().height;

const summaryOf = (row: Element) => row.querySelector("[aria-expanded]");

export function useRevealOpened<K>(
	scroller: RefObject<HTMLElement | null>,
	opened: ReadonlySet<K>,
	scrollOwn: (move: () => void) => void,
	/** The CSS selector of the row @p key names, within the scroller. A stable function. */
	selectorFor: (key: K) => string
): (key: K) => void {
	const toggled = useRef<{ key: K } | null>(null);

	useLayoutEffect(() => {
		const pending = toggled.current;
		toggled.current = null;
		const container = scroller.current;
		if (!pending || !container || !opened.has(pending.key)) return;
		const row = container.querySelector(selectorFor(pending.key));
		if (!row) return;
		const target = isTallerThan(container, row) ? (summaryOf(row) ?? row) : row;
		scrollOwn(() => scrollWithin(container, target, { block: "nearest" }));
	}, [opened, scroller, scrollOwn, selectorFor]);

	return useCallback((key: K) => {
		toggled.current = { key };
	}, []);
}
