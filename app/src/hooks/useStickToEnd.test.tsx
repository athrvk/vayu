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
 * A list that follows its end keeps following while its rows settle (#3671).
 *
 * jsdom lays nothing out, so the scroller is modelled (`scroller-model.testkit`):
 * a `scrollHeight` the case grows (what `content-visibility: auto` does a frame
 * after the pin), a `scrollTop` clamped to the real maximum the way a browser
 * clamps it, and a `ResizeObserver` the case fires.
 *
 * Mutation checks (revert, confirm red, restore): drop the observer's `pin()`
 * and the "settles after the pin" case reds on the `scrollTop`; drop the
 * `pinnedTop` comparison in `onScroll` and the same case reds on "following"
 * (the pin's own scroll event reads a gap of 66px). For the caller's own scroll
 * (#3674): hand `scrollOwn`'s `move` straight to the caller without recording its
 * position and the "caller's scroll" case reds on "following"; drop the
 * `ownTop` clear in `onScroll` and the "only the one event" case reds. For the pin's event
 * (#4122): put `followingRef.current &&` back before the `pinned` comparison and the "switched off
 * between a pin" case reds; drop the `pinnedTop` clear and the "only the one event of a pin" case
 * reds; record `pinnedTop` whether or not the pin moved `scrollTop` and "a pin that moved nothing" reds.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import {
	modelScroller,
	stubResizeObserver,
	type ResizeObservers,
	type ScrollerModel,
} from "@/test/scroller-model.testkit";
import { END_TOLERANCE_PX, useStickToEnd } from "./useStickToEnd";

const VIEWPORT = 100;

interface HarnessProps {
	rows: readonly number[];
	canResume?: boolean;
	showList?: boolean;
}

/** What the "move" button scrolls the scroller with: the caller's own scroll. */
let callerMove: () => void = () => {};

function Harness({ rows, canResume, showList = true }: HarnessProps) {
	const scroller = useRef<HTMLDivElement>(null);
	const [following, setFollowing] = useState(true);
	const { onScroll, listRef, scrollOwn } = useStickToEnd(scroller, {
		following,
		onFollowingChange: setFollowing,
		canResume,
		rows,
	});
	return (
		<div ref={scroller} onScroll={onScroll} data-testid="scroller" data-following={following}>
			<button type="button" onClick={() => scrollOwn(() => callerMove())}>
				move
			</button>
			<button type="button" onClick={() => setFollowing(false)}>
				stop following
			</button>
			{showList && (
				<ul ref={listRef}>
					{rows.map((row) => (
						<li key={row}>row {row}</li>
					))}
				</ul>
			)}
		</div>
	);
}

let model: ScrollerModel;
let resizes: ResizeObservers;

beforeEach(() => {
	resizes = stubResizeObserver();
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

const scroller = () => screen.getByTestId("scroller");
const isFollowing = () => scroller().dataset.following === "true";

/** Mount, lay the scroller out, then hand the hook new rows: the pin has a height to read. */
function mount(props: HarnessProps, height: number) {
	const view = render(<Harness {...props} showList={false} />);
	model = modelScroller(scroller(), { height, viewport: VIEWPORT });
	view.rerender(<Harness {...props} rows={[...props.rows]} />);
	return view;
}

/** The reader scrolls to @p to. */
function readerScrollsTo(to: number) {
	scroller().scrollTop = to;
	fireEvent.scroll(scroller());
}

/** The caller scrolls to @p to through `scrollOwn`; the browser reports it as a scroll event a frame later. */
function callerScrollsTo(to: number) {
	callerMove = () => {
		scroller().scrollTop = to;
	};
	fireEvent.click(screen.getByRole("button", { name: "move" }));
	fireEvent.scroll(scroller());
}

const resize = () => act(() => resizes.fire());

describe("useStickToEnd", () => {
	it("pins the list to its end when it mounts and when the rows change", () => {
		const view = mount({ rows: [1, 2, 3] }, 1000);
		expect(scroller().scrollTop).toBe(900);

		model.setHeight(1100);
		view.rerender(<Harness rows={[1, 2, 3, 4]} />);
		expect(scroller().scrollTop).toBe(1000);
		expect(isFollowing()).toBe(true);
	});

	it("keeps following when the rows settle to a larger height after the pin", () => {
		mount({ rows: [1, 2, 3] }, 1000);
		expect(scroller().scrollTop).toBe(900);

		// The rows resolve from their estimates: 66px more than the pin saw.
		model.setHeight(1066);
		// The scroll event the pin caused arrives now and reads a gap of 66px.
		fireEvent.scroll(scroller());
		expect(isFollowing()).toBe(true);

		resize();
		expect(scroller().scrollTop).toBe(966);
		expect(isFollowing()).toBe(true);
	});

	it("observes the element the rows are in, and stops when it goes", () => {
		const view = mount({ rows: [1] }, 1000);
		expect(resizes.observing()).toEqual([scroller().querySelector("ul")]);

		view.rerender(<Harness rows={[1]} showList={false} />);
		expect(resizes.observing()).toEqual([]);
	});

	it("stops following when the reader scrolls up, and leaves the list where they put it", () => {
		const view = mount({ rows: [1, 2, 3] }, 1000);

		readerScrollsTo(300);
		expect(isFollowing()).toBe(false);

		model.setHeight(1100);
		view.rerender(<Harness rows={[1, 2, 3, 4]} />);
		resize();
		expect(scroller().scrollTop).toBe(300);
		expect(isFollowing()).toBe(false);
	});

	it("follows again when the reader scrolls back to the end", () => {
		const view = mount({ rows: [1, 2, 3] }, 1000);
		readerScrollsTo(300);
		expect(isFollowing()).toBe(false);

		readerScrollsTo(900 - END_TOLERANCE_PX);
		expect(isFollowing()).toBe(true);

		model.setHeight(1100);
		view.rerender(<Harness rows={[1, 2, 3, 4]} />);
		expect(scroller().scrollTop).toBe(1000);
	});

	it("does not follow again on a scroll that stops short of the end", () => {
		mount({ rows: [1, 2, 3] }, 1000);
		readerScrollsTo(300);
		readerScrollsTo(900 - END_TOLERANCE_PX - 1);
		expect(isFollowing()).toBe(false);
	});

	it("leaves a reader at the end where they are when the caller refuses to resume", () => {
		mount({ rows: [1, 2, 3], canResume: false }, 1000);
		readerScrollsTo(300);
		readerScrollsTo(900);
		expect(isFollowing()).toBe(false);
	});

	it("does not read the caller's own scroll to the end as the reader arriving there", () => {
		mount({ rows: [1, 2, 3] }, 1000);
		readerScrollsTo(300);
		expect(isFollowing()).toBe(false);

		callerScrollsTo(900 - END_TOLERANCE_PX);

		expect(isFollowing()).toBe(false);
	});

	it("ignores only the one event of the caller's scroll: the reader arriving at the same place later follows", () => {
		mount({ rows: [1, 2, 3] }, 1000);
		readerScrollsTo(300);
		callerScrollsTo(900 - END_TOLERANCE_PX);
		readerScrollsTo(300);
		expect(isFollowing()).toBe(false);

		readerScrollsTo(900 - END_TOLERANCE_PX);

		expect(isFollowing()).toBe(true);
	});

	it("keeps Follow off when it is switched off between a pin and the scroll event that pin causes (#4122)", () => {
		const view = mount({ rows: [1, 2, 3] }, 1000);
		fireEvent.scroll(scroller());

		model.setHeight(1100);
		view.rerender(<Harness rows={[1, 2, 3, 4]} />);
		expect(scroller().scrollTop).toBe(1000);

		fireEvent.click(screen.getByRole("button", { name: "stop following" }));
		expect(isFollowing()).toBe(false);
		// The pin's event arrives after the switch and reads the end of the list.
		fireEvent.scroll(scroller());

		expect(isFollowing()).toBe(false);
	});

	it("ignores only the one event of a pin: the reader arriving at the same place later follows", () => {
		const view = mount({ rows: [1, 2, 3] }, 1000);
		fireEvent.scroll(scroller());
		model.setHeight(1100);
		view.rerender(<Harness rows={[1, 2, 3, 4]} />);
		fireEvent.click(screen.getByRole("button", { name: "stop following" }));
		fireEvent.scroll(scroller());
		readerScrollsTo(300);

		readerScrollsTo(1000);

		expect(isFollowing()).toBe(true);
	});

	it("leaves nothing to swallow after a pin that moved nothing", () => {
		const view = mount({ rows: [1, 2, 3] }, 1000);
		fireEvent.scroll(scroller());
		// Same height: the pin finds the list at its end already and no event follows.
		view.rerender(<Harness rows={[1, 2, 3, 4]} />);
		fireEvent.click(screen.getByRole("button", { name: "stop following" }));

		readerScrollsTo(900);

		expect(isFollowing()).toBe(true);
	});

	it("does not pin on a resize while the reader is scrolled away", () => {
		mount({ rows: [1, 2, 3] }, 1000);
		readerScrollsTo(300);

		model.setHeight(1066);
		resize();
		expect(scroller().scrollTop).toBe(300);
	});
});
