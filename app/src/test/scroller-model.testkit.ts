/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A scroller for the follow tests (#4006). jsdom lays nothing out, so this gives one element what a
 * browser would: a `scrollHeight` the case grows (what `content-visibility: auto` does a frame after
 * a row is laid out), a `scrollTop` clamped to what scrolls, a `scrollTo` that moves it, and a box
 * for `getBoundingClientRect`, which `scrollWithin` reads. `stubResizeObserver` is the other half:
 * the case says the list's box resized, as `useStickToEnd`'s observer is told in a browser.
 */

import { vi } from "vitest";

export interface ScrollerModel {
	/** Grow or shrink the content; `scrollTop` is clamped to the new extent when next read. */
	setHeight: (height: number) => void;
	readonly top: () => number;
	/** The element's own `scrollTo`, which the model's `scrollTop` follows. */
	scrollTo: ReturnType<typeof vi.fn>;
}

/** Lay @p scroller out as @p height of content in a @p viewport tall box, scrolled to the top. */
export function modelScroller(
	scroller: HTMLElement,
	{ height, viewport }: { height: number; viewport: number }
): ScrollerModel {
	let content = height;
	let top = 0;
	const clamp = (value: number) => Math.min(Math.max(value, 0), content - viewport);
	Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => content });
	Object.defineProperty(scroller, "clientHeight", { configurable: true, value: viewport });
	Object.defineProperty(scroller, "scrollTop", {
		configurable: true,
		get: () => clamp(top),
		set: (value: number) => {
			top = clamp(value);
		},
	});
	const scrollTo = vi.fn((options: ScrollToOptions) => {
		top = clamp(options.top ?? 0);
	});
	scroller.scrollTo = scrollTo as unknown as typeof scroller.scrollTo;
	scroller.getBoundingClientRect = () => new DOMRect(0, 0, 300, viewport);
	return {
		setHeight: (next) => {
			content = next;
		},
		top: () => scroller.scrollTop,
		scrollTo,
	};
}

/** Where @p element sits in the viewport, which `scrollWithin` reads from it. */
export function placeInViewport(
	element: Element,
	{ top, height }: { top: number; height: number }
) {
	element.getBoundingClientRect = () => new DOMRect(0, top, 300, height);
}

export interface ResizeObservers {
	/** Every list the hook observes reports a resize. */
	fire: () => void;
}

/** A `ResizeObserver` a case fires by hand; stubbed for the test, restored by `unstubAllGlobals`. */
export function stubResizeObserver(): ResizeObservers {
	const live = new Set<() => void>();
	vi.stubGlobal(
		"ResizeObserver",
		class {
			private readonly report: () => void;
			constructor(callback: ResizeObserverCallback) {
				this.report = () => callback([], this as unknown as ResizeObserver);
			}
			observe() {
				live.add(this.report);
			}
			disconnect() {
				live.delete(this.report);
			}
			unobserve() {}
		}
	);
	return { fire: () => live.forEach((report) => report()) };
}
