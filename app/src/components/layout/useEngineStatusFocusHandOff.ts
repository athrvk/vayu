/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Where keyboard focus goes when the Dock's restart button leaves the strip (#4226).
 *
 * The button is `aria-disabled` while the restart runs, so the press keeps focus, and then it is
 * removed: Restart pending when the restart resolves and clears the pending flag, Retry as soon as
 * the restart clears the start failure it was offering to retry, Restart when the crash it answers
 * is cleared. A focused element that is removed leaves focus on `<body>`, so the user who pressed it
 * would start again from the title bar.
 *
 * The button reports its own removal (`watchFocus`: a ref cleanup runs before the node is detached,
 * while it can still say whether it was focused), so focus is handed on only when it was the user's.
 * It goes to the engine status indicator beside the button, the thing the press was about. The hook
 * is called by each component that owns a removable button, with the one `target` ref the Dock
 * holds, because the Dock's two buttons mount under different parents and neither re-renders when
 * the other goes. `watchFocus` is passed as the button's `ref`, so a `TooltipTrigger asChild` that
 * wraps the button composes it with its own.
 *
 * Same shape as `modules/logs/useFocusHandOff.ts`, which hands a paging bar's focus to a log row.
 */

import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";

export function useEngineStatusFocusHandOff(target: RefObject<HTMLElement | null>): {
	/** The ref callback of a removable restart button, stable across renders. */
	watchFocus: (node: HTMLButtonElement | null) => void | (() => void);
} {
	/** A button that had focus was removed since the last commit. */
	const lostFocus = useRef(false);

	const watchFocus = useCallback((node: HTMLButtonElement | null) => {
		if (!node) return;
		return () => {
			if (document.activeElement === node) lostFocus.current = true;
		};
	}, []);

	// Every commit: the button's removal and the render that caused it are one commit.
	useLayoutEffect(() => {
		if (!lostFocus.current) return;
		lostFocus.current = false;
		target.current?.focus({ preventScroll: true });
	});

	return { watchFocus };
}
