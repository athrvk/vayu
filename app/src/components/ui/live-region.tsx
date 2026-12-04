/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The visually hidden polite region every spoken-only message goes through (#4186): a result with
 * no visible line, such as a send's status, a run's end or an insertion that lands out of sight.
 * It meets the two rules a live region has, in one place.
 *
 * 1. It speaks only when its content *changes*, so a repeat of the same words needs a new node:
 *    the text sits in a child keyed on `seq`, and bumping `seq` replaces that child.
 * 2. It must be in the DOM before its message, so the region itself never remounts: the key is
 *    on the child, never on this element, and a caller renders it unconditionally, empty until
 *    there is something to say.
 *
 * `useAnnouncement` supplies `{ text, seq }` for a message spoken from an event handler; a message
 * derived during render (`RunAnnouncer`, `ResponseAnnouncer`) keeps its own `seq`.
 */

export interface LiveRegionProps {
	text: string;
	/** Bumped per message, so a repeat of the same text is still a change. */
	seq: number;
}

export function LiveRegion({ text, seq }: LiveRegionProps) {
	return (
		<div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
			{/*
			 * aria-atomic is written out: `role="status"` implies "true", the value wanted, but the
			 * Toaster assumed false and was wrong, so every call site states it. One utterance,
			 * whole message, suits a single-line region.
			 */}
			<span key={seq}>{text}</span>
		</div>
	);
}
