/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The one scroller model of the follow tests (`useStickToEnd`, #3671; the Console's and the Logs
 * tab's lists, #4006). jsdom lays nothing out, so `modelScroller` gives one element what a browser
 * would: a `scrollHeight` the case grows (what `content-visibility: auto` does a frame after a row
 * is laid out), a `scrollTop` clamped to what scrolls on every read and write, a `scrollTo` that
 * moves it, and a box for `getBoundingClientRect`, which `scrollWithin` reads. `placeInViewport`
 * boxes a row inside it. `stubResizeObserver` is the other half: the case says the list's box
 * resized, as `useStickToEnd`'s observer is told in a browser, and reads which elements are being
 * watched. Nothing here lays out a row: a row's size is whatever a case places it at.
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
	/** Every live observer reports a resize. */
	fire: () => void;
	/** The elements observed now; an observer that disconnected or unobserved holds none. */
	observing: () => Element[];
}

/** A `ResizeObserver` a case fires by hand; stubbed for the test, restored by `unstubAllGlobals`. */
export function stubResizeObserver(): ResizeObservers {
	const live = new Set<{ report: () => void; nodes: Set<Element> }>();
	vi.stubGlobal(
		"ResizeObserver",
		class {
			private readonly record = { report: () => {}, nodes: new Set<Element>() };
			constructor(callback: ResizeObserverCallback) {
				this.record.report = () => callback([], this as unknown as ResizeObserver);
			}
			observe(node: Element) {
				this.record.nodes.add(node);
				live.add(this.record);
			}
			disconnect() {
				this.record.nodes.clear();
				live.delete(this.record);
			}
			unobserve(node: Element) {
				this.record.nodes.delete(node);
			}
		}
	);
	return {
		fire: () => live.forEach(({ report }) => report()),
		observing: () => [...live].flatMap(({ nodes }) => [...nodes]),
	};
}
