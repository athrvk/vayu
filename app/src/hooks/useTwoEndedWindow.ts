/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A window with two ends over a list that is appended to and trimmed (#3670, #4012): the rows
 * mounted out of everything held, at most `TWO_ENDED_WINDOW_MAX_ROWS` of them however many are held.
 *
 * **Anchored on the reader's rows.** While following, the window is the newest items, and following
 * again starts it at one step: a reader back at the end leaves the rows they read above unmounted.
 * Otherwise its first item is held as the item itself, never as an index: a list that drops its
 * oldest items moves every index under the window. Items appended below sit past the lower end and
 * mount only when the reader scrolls to them, so an append costs nothing until it is read. A
 * sentinel at each end grows the window by a step towards it, and past the cap the far end gives
 * the rows up.
 *
 * Growing a plain list rather than measuring rows is `useGrowingWindow`'s argument (rows vary in
 * height): `content-visibility` on the rows skips layout for those off screen. Rows mounted above
 * the reader are held in place by the caller (`useHoldPlace`, #3675), which the top sentinel's
 * growth asks for just before it happens: the browser does not anchor at `scrollTop` 0, and without
 * it the sentinel stays in view and the window stops at one step. Only that growth moves the
 * scroller; the follow pin, the bottom sentinel and a new `resetKey` do not.
 *
 * **A caller that must act on a row outside the window** (focus it, scroll to it) asks `reveal` to
 * mount it, and acts in the commit after.
 *
 * **Where a window with no first row opens is the caller's**: on the newest step unless `openAt`
 * names a start. While `unsettled` it holds no first row and neither sentinel grows it, so the
 * caller's opener still decides where it lands once the rows it opens on are held.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { GROWING_WINDOW_STEP } from "./useGrowingWindow";

/** The first window after the list is replaced, and how far a sentinel grows it. */
export const TWO_ENDED_WINDOW_STEP = GROWING_WINDOW_STEP;
/** The most rows mounted at once. */
export const TWO_ENDED_WINDOW_MAX_ROWS = 3 * TWO_ENDED_WINDOW_STEP;

export interface TwoEndedWindowOptions<T> {
	/** The window is the newest items, and moves with every append. */
	follow: boolean;
	/** Changes (by `Object.is`) whenever the caller replaces the list, and starts the window again. */
	resetKey: unknown;
	/** Called just before the top sentinel grows the window: `useHoldPlace`'s function. */
	beforeGrowUp?: () => void;
	/**
	 * Where a window with no first row starts, given the rows it spans; null, or no opener, for the
	 * newest rows. Read only while not following.
	 */
	openAt?: (items: readonly T[], count: number) => number | null;
	/** The rows `openAt` opens on are not all held yet: hold no first row, and grow at neither end. */
	unsettled?: boolean;
	/**
	 * Whether a first row the list no longer holds was dropped off the newest end, which leaves the
	 * window on the newest rows. Without it a dropped first row is taken as the oldest's.
	 */
	droppedNewest?: (items: readonly T[], first: T) => boolean;
}

export interface TwoEndedWindow<T> {
	/** The rows to mount, oldest first. */
	shown: T[];
	/** The index of `shown[0]` in the items. */
	start: number;
	/** Held rows sit above the window: render the top sentinel, with `topSentinelRef`. */
	hasAbove: boolean;
	/** Held rows sit below the window: render the bottom sentinel, with `bottomSentinelRef`. */
	hasBelow: boolean;
	topSentinelRef: (node: HTMLElement | null) => void;
	bottomSentinelRef: (node: HTMLElement | null) => void;
	/**
	 * Mount @p item, at least a step of rows towards it, so a caller can focus or scroll to it. Reads
	 * the rows of the render it is called from, so call it from that commit's layout effect. True
	 * when rows were added, which the next commit mounts; false for a row the list does not hold or
	 * one already mounted.
	 */
	reveal: (item: T) => boolean;
}

type Placement<T> = Pick<
	TwoEndedWindowOptions<T>,
	"follow" | "openAt" | "unsettled" | "droppedNewest"
>;

/** What a sentinel's growth reads: the last committed render's, as its callback runs after it. */
interface GrowthInputs<T> {
	items: readonly T[];
	placement: Placement<T>;
	unsettled: boolean;
}

interface Anchor<T> {
	resetKey: unknown;
	/** The first row of the window; undefined until there is one, which means the opener's rows. */
	first: T | undefined;
	/** The rows the window spans from `first`, never more than `TWO_ENDED_WINDOW_MAX_ROWS`. */
	count: number;
	/** `follow` as this anchor last saw it: a change to true is a resume, which drops to one step. */
	following: boolean;
}

interface Bounds {
	start: number;
	end: number;
	/** The opener's rows are not all held yet: no first row is held. */
	unsettled?: boolean;
}

function initialAnchor<T>(resetKey: unknown, following: boolean): Anchor<T> {
	return { resetKey, first: undefined, count: TWO_ENDED_WINDOW_STEP, following };
}

/**
 * The anchor this render reads: a new list starts again, and a resume drops to the newest step.
 * Only the change is read, not `follow` itself, so a top sentinel reached in the frame before a
 * scroll up stops following still grows the window it leaves behind.
 */
function currentAnchor<T>(anchor: Anchor<T>, resetKey: unknown, follow: boolean): Anchor<T> {
	if (!Object.is(anchor.resetKey, resetKey)) return initialAnchor<T>(resetKey, follow);
	if (anchor.following === follow) return anchor;
	if (!follow) return { ...anchor, following: false };
	return { ...anchor, count: TWO_ENDED_WINDOW_STEP, following: true };
}

/** The @p count rows from @p start, clamped to the @p length held. */
function spanFrom(start: number, length: number, count: number): Bounds {
	const from = Math.max(0, start);
	return { start: from, end: Math.min(length, from + count) };
}

function boundsOf<T>(items: readonly T[], anchor: Anchor<T>, placement: Placement<T>): Bounds {
	const { length } = items;
	if (placement.follow) return spanFrom(length - anchor.count, length, anchor.count);
	if (anchor.first === undefined) {
		const opened = placement.openAt?.(items, anchor.count) ?? null;
		const bounds = spanFrom(opened ?? length - anchor.count, length, anchor.count);
		return placement.unsettled ? { ...bounds, unsettled: true } : bounds;
	}
	const at = items.indexOf(anchor.first);
	if (at !== -1) return spanFrom(at, length, anchor.count);
	// A first row the list has dropped leaves the window at the end it was dropped from.
	const fromNewest = placement.droppedNewest?.(items, anchor.first) ?? false;
	return spanFrom(fromNewest ? length - anchor.count : 0, length, anchor.count);
}

/**
 * The window grown to take in the row at @p at, at least a step towards it: up gives the newest
 * rows up past the cap, down the oldest. A row already inside, or not held, leaves it as it is.
 */
function grownTo<T>(
	items: readonly T[],
	anchor: Anchor<T>,
	placement: Placement<T>,
	at: number
): Anchor<T> {
	const { start, end, unsettled } = boundsOf(items, anchor, placement);
	if (unsettled || at < 0 || at >= items.length || (at >= start && at < end)) return anchor;
	if (at < start) {
		const top = Math.max(0, Math.min(at, start - TWO_ENDED_WINDOW_STEP));
		const count = Math.min(TWO_ENDED_WINDOW_MAX_ROWS, anchor.count + start - top);
		return { ...anchor, first: items[top], count };
	}
	const bottom = Math.min(items.length, Math.max(at + 1, end + TWO_ENDED_WINDOW_STEP));
	const top = Math.max(start, bottom - TWO_ENDED_WINDOW_MAX_ROWS);
	return { ...anchor, first: items[top], count: bottom - top };
}

/** The top sentinel reached: a step older, giving up the newest rows past the cap. */
function grownUp<T>(items: readonly T[], anchor: Anchor<T>, placement: Placement<T>): Anchor<T> {
	return grownTo(items, anchor, placement, boundsOf(items, anchor, placement).start - 1);
}

/** The bottom sentinel reached: a step newer, giving up the oldest rows past the cap. */
function grownDown<T>(items: readonly T[], anchor: Anchor<T>, placement: Placement<T>): Anchor<T> {
	return grownTo(items, anchor, placement, boundsOf(items, anchor, placement).end);
}

/**
 * A callback ref that calls @p onReached whenever its element scrolls into
 * view. A callback ref, as `useGrowingWindow`'s is, so a sentinel that
 * unmounts and mounts again is observed again.
 */
export function useSentinel(onReached: () => void): (node: HTMLElement | null) => void {
	const observer = useRef<IntersectionObserver | null>(null);
	const sentinelRef = useCallback(
		(node: HTMLElement | null) => {
			observer.current?.disconnect();
			observer.current = null;
			if (!node) return;
			observer.current = new IntersectionObserver((entries) => {
				if (entries.some((entry) => entry.isIntersecting)) onReached();
			});
			observer.current.observe(node);
		},
		[onReached]
	);
	useEffect(() => () => observer.current?.disconnect(), []);
	return sentinelRef;
}

/**
 * The window over @p items, oldest first. Each item is anchored on by identity, so an item is an
 * object the list keeps as it appends and trims.
 */
export function useTwoEndedWindow<T extends object>(
	items: readonly T[],
	options: TwoEndedWindowOptions<T>
): TwoEndedWindow<T> {
	const { resetKey, beforeGrowUp, follow } = options;
	const [anchor, setAnchor] = useState(() => initialAnchor<T>(resetKey, follow));

	const latest = useRef<GrowthInputs<T>>({ items, placement: options, unsettled: false });
	const current = currentAnchor(anchor, resetKey, follow);
	const bounds = boundsOf(items, current, options);
	useEffect(() => {
		latest.current = { items, placement: options, unsettled: !!bounds.unsettled };
	});
	const growUp = useCallback(() => {
		// A growth that will not happen must not leave a held place for the next commit.
		if (latest.current.unsettled) return;
		beforeGrowUp?.();
		setAnchor((prev) => grownUp(latest.current.items, prev, latest.current.placement));
	}, [beforeGrowUp]);
	const growDown = useCallback(
		() => setAnchor((prev) => grownDown(latest.current.items, prev, latest.current.placement)),
		[]
	);
	const topSentinelRef = useSentinel(growUp);
	const bottomSentinelRef = useSentinel(growDown);
	// Not through `latest`: that is written by a passive effect, after the layout effect this is
	// called from, and would answer for the rows before the commit that added the one revealed.
	const reveal = (item: T) => {
		const grown = grownTo(items, current, options, items.indexOf(item));
		if (grown === current) return false;
		setAnchor(grown);
		return true;
	};

	/*
	 * No observer, no window: jsdom has none, and withholding rows nothing can
	 * reach would turn a missing optimisation into missing data, as
	 * `useGrowingWindow` reasons. Chromium always has one.
	 */
	if (typeof IntersectionObserver === "undefined") {
		return {
			shown: items.slice(),
			start: 0,
			hasAbove: false,
			hasBelow: false,
			topSentinelRef,
			bottomSentinelRef,
			reveal,
		};
	}

	const { start, end, unsettled = false } = bounds;
	/*
	 * Re-anchored during render, as `useGrowingWindow` resets: while following
	 * the first row moves with every append, and holding it means the window is
	 * already anchored on the reader's rows when following stops. Not while
	 * unsettled: the rows the opener will open on are not all held.
	 */
	if (current !== anchor || (!unsettled && items[start] !== current.first)) {
		setAnchor({ ...current, first: unsettled ? undefined : items[start] });
	}
	return {
		shown: items.slice(start, end),
		start,
		hasAbove: start > 0,
		hasBelow: end < items.length,
		topSentinelRef,
		bottomSentinelRef,
		reveal,
	};
}
