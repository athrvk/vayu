/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The Logs list's window (#3670): `useTwoEndedWindow` over the held lines (up to 10,000), with what
 * only the logs store does. Its `generation` is the window's reset key.
 *
 * **The store drops either end.** Following and paging newer drop the oldest lines, and Search older
 * drops the newest; a first row dropped off the newest end leaves the window on the newest rows.
 *
 * **A jump opens the window on its time** (`jumpTarget`, #3674), not on the newest rows: a few rows
 * before the first line at or after it, so the line the reader asked for is mounted whatever is
 * newer. While the jump's first page newer is read (`jumpPaging`) the window is unsettled: it shows
 * the time where a line at or after it is held and the newest rows where not, but holds no first
 * row and neither sentinel grows it, so the page's arrival opens it on the time whatever it carries
 * and wherever the reader had reached. Once the page has landed the window is anchored on that
 * line, or on the newest rows when none is held.
 */

import {
	TWO_ENDED_WINDOW_MAX_ROWS,
	TWO_ENDED_WINDOW_STEP,
	useTwoEndedWindow,
} from "@/hooks/useTwoEndedWindow";
import type { LogEntry } from "@/types/electron";
import { firstAtOrAfter } from "./log-entry";

/** The first window after the list is replaced, and how far a sentinel grows it. */
export const LOG_WINDOW_STEP = TWO_ENDED_WINDOW_STEP;
/** The most rows mounted at once. */
export const LOG_WINDOW_MAX_ROWS = TWO_ENDED_WINDOW_MAX_ROWS;
/** The rows a jump's window mounts above the time, for the reader to see it in context. */
const JUMP_CONTEXT_ROWS = LOG_WINDOW_STEP / 4;

/**
 * Whether the store dropped @p entry off the newest end (Search older, at the
 * bound) rather than the oldest (following). `ts` is ISO UTC, so strings order;
 * a line without one is taken as dropped from the oldest.
 */
function droppedNewest(records: readonly LogEntry[], entry: LogEntry): boolean {
	const newest = records[records.length - 1];
	return !!newest && "ts" in entry && "ts" in newest && entry.ts > newest.ts;
}

/**
 * Where the window that opens on the line at or after @p target starts, kept
 * full where rows are held above it; null while no line is.
 */
function startAroundTarget(
	records: readonly LogEntry[],
	count: number,
	target: string | null
): number | null {
	if (target === null) return null;
	const at = firstAtOrAfter(records, target);
	if (at === records.length) return null;
	return Math.max(0, Math.min(at - JUMP_CONTEXT_ROWS, records.length - count));
}

/** Where @p target falls among the @p shownLength rows from @p start, or null when not beside them. */
function markerIndex(
	records: readonly LogEntry[],
	start: number,
	shownLength: number,
	target: string | null
): number | null {
	if (target === null) return null;
	const at = firstAtOrAfter(records, target) - start;
	return at >= 0 && at <= shownLength ? at : null;
}

export interface LogWindow {
	/** The rows to mount, oldest first. */
	shown: LogEntry[];
	/** Held rows sit above the window: render the top sentinel, with `topSentinelRef`. */
	hasAbove: boolean;
	/** Held rows sit below the window: render the bottom sentinel, with `bottomSentinelRef`. */
	hasBelow: boolean;
	/**
	 * Where the jump's time falls among `shown`: the marker goes before the row
	 * at this index, after the last when it is `shown.length`. Null with no jump,
	 * or while the window is elsewhere.
	 */
	jumpAt: number | null;
	topSentinelRef: (node: HTMLElement | null) => void;
	bottomSentinelRef: (node: HTMLElement | null) => void;
	/** `useTwoEndedWindow`'s: mount a held line that is outside the window. */
	reveal: (entry: LogEntry) => boolean;
}

/**
 * The window over @p records, oldest first; @p generation changes whenever the
 * store replaces the list, and starts the window again: at the newest step, or
 * on @p jumpTarget, the instant a jump landed on, while not following.
 * @p jumpPaging is the store's "the jump's first page newer is still being
 * read": the window holds off settling on the time until it is false.
 */
export function useLogWindow(
	records: LogEntry[],
	follow: boolean,
	generation: number,
	/** Called just before the top sentinel grows the window: `useHoldPlace`'s function. */
	beforeGrowUp?: () => void,
	jumpTarget: string | null = null,
	jumpPaging = false
): LogWindow {
	const { shown, start, hasAbove, hasBelow, topSentinelRef, bottomSentinelRef, reveal } =
		useTwoEndedWindow(records, {
			follow,
			resetKey: generation,
			beforeGrowUp,
			openAt: (held, count) => startAroundTarget(held, count, jumpTarget),
			unsettled: jumpPaging,
			droppedNewest,
		});
	return {
		shown,
		hasAbove,
		hasBelow,
		jumpAt: markerIndex(records, start, shown.length, jumpTarget),
		topSentinelRef,
		bottomSentinelRef,
		reveal,
	};
}
