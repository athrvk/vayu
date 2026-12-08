/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Where keyboard focus goes when a paging bar's button leaves the list (#4226).
 *
 * A page that lands usually unmounts the bar it was asked from: the older bar is drawn only while
 * the window starts at the oldest line held, so the lines just read sit above the window; at the
 * start of the logs the button gives way to the status line; Search newer's bar is gone once the
 * tail is reached. A focused element that is removed leaves focus on `<body>`, so the reader who
 * pressed it would start again from the title bar.
 *
 * The button reports its own removal (`watchFocus`: a ref cleanup runs before the node is
 * detached, while it can still say whether it was focused), so focus is handed on only when it was
 * the reader's. The row it goes to is the line nearest the reader (`lastPage.edge`: the newest of a
 * page older, the oldest of a page newer), where the bar stood and where reading continues. That
 * row may be above or below the window, so the window is asked to mount it first and the focus is
 * placed in the commit after. With no row to go to (the list holds no line, or dropped the edge as
 * the page landed) focus goes to the scroller, a target focus can be put on and never a tab stop
 * (`tabIndex={-1}`).
 */

import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";
import { scrollWithin } from "@/lib/scroll-within";
import type { LogEntry } from "@/types/electron";
import { entryKey } from "./log-entry";
import type { LogsState } from "./logs-store";

/** The row's `<li>`, named by `entryKey`. */
export const rowSelector = (key: number) => `[data-log-key="${key}"]`;

/** The row's own button: the first thing in it that carries `aria-expanded`. */
const rowButton = (row: HTMLElement) => row.querySelector<HTMLElement>("[aria-expanded]") ?? row;

type LastPage = NonNullable<LogsState["lastPage"]>;

export interface FocusHandOff {
	/** The ref callback of a paging bar's button, stable across renders. */
	watchFocus: (node: HTMLButtonElement | null) => void | (() => void);
}

export function useFocusHandOff(
	scroller: RefObject<HTMLElement | null>,
	/** The store's `lastPage`: a new object for each page that lands. */
	lastPage: LastPage | null,
	/** `useLogWindow`'s: true when it mounted more rows to reach the entry, which a commit follows. */
	reveal: (entry: LogEntry) => boolean,
	scrollOwn: (move: () => void) => void
): FocusHandOff {
	/** A button that had focus was removed since the last commit. */
	const lostFocus = useRef(false);
	/** The edge `reveal` was asked to mount: the commit that follows places the focus. */
	const revealing = useRef<LogEntry | null>(null);
	const seenPage = useRef<LastPage | null>(null);

	const watchFocus = useCallback((node: HTMLButtonElement | null) => {
		if (!node) return;
		return () => {
			if (document.activeElement === node) lostFocus.current = true;
		};
	}, []);

	// Every commit: the page, the removal of its bar and the window's change are one commit.
	useLayoutEffect(() => {
		const landed = lastPage !== seenPage.current ? lastPage : null;
		seenPage.current = lastPage;
		const lost = lostFocus.current;
		lostFocus.current = false;
		const retried = revealing.current;
		revealing.current = null;
		const container = scroller.current;
		if (!container || (!retried && !(lost && landed))) return;

		const edge = retried ?? landed?.edge ?? null;
		const row = edge && container.querySelector<HTMLElement>(rowSelector(entryKey(edge)));

		if (row) {
			scrollOwn(() => scrollWithin(container, row, { block: "nearest" }));
			rowButton(row).focus({ preventScroll: true });
			return;
		}
		if (edge && !retried && reveal(edge)) {
			revealing.current = edge;
			return;
		}
		container.focus({ preventScroll: true });
	});

	return { watchFocus };
}
