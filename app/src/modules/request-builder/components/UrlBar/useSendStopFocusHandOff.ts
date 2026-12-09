/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Where keyboard focus goes when Send and Stop trade places (#4226).
 *
 * While a stream is open Send *is* Stop, but they are two elements, so the one that held focus is
 * unmounted and focus falls to `<body>`. Each reports its own removal (`watchSend` / `watchStop`: a
 * ref cleanup runs before the node is detached, while it can still say whether it was focused), so
 * focus moves only when it was the user's.
 *
 * - **Send removed (the stream opened): the URL field, never Stop.** Stop is click-only because it is
 *   destructive; handing it focus would let a second Enter end the stream the first one started.
 *   The field takes focus without selecting, so the next keystroke edits the URL rather than
 *   replacing it.
 * - **Stop removed (the stream ended): Send**, the control that took its place. An empty URL leaves
 *   Send `disabled`, which cannot hold focus, so the URL field takes it instead.
 *
 * Same shape as `modules/logs/useFocusHandOff.ts`.
 */

import { useCallback, useLayoutEffect, useRef } from "react";
import { REQUEST_URL_INPUT_ID } from "@/constants/dom-ids";

type Removed = "send" | "stop" | null;

export function useSendStopFocusHandOff(): {
	/** The ref callback of the Send button, stable across renders. */
	watchSend: (node: HTMLButtonElement | null) => void | (() => void);
	/** The ref callback of the Stop button, stable across renders. */
	watchStop: (node: HTMLButtonElement | null) => void | (() => void);
} {
	/** The button that had focus when it was removed since the last commit. */
	const removed = useRef<Removed>(null);
	const sendNode = useRef<HTMLButtonElement | null>(null);

	const watchSend = useCallback((node: HTMLButtonElement | null) => {
		if (!node) return;
		sendNode.current = node;
		return () => {
			sendNode.current = null;
			if (document.activeElement === node) removed.current = "send";
		};
	}, []);

	const watchStop = useCallback((node: HTMLButtonElement | null) => {
		if (!node) return;
		return () => {
			if (document.activeElement === node) removed.current = "stop";
		};
	}, []);

	// Every commit: the button's removal and its replacement mount in one commit, so the new node
	// is attached (and `sendNode` set) by the time this runs.
	useLayoutEffect(() => {
		const lost = removed.current;
		if (!lost) return;
		removed.current = null;
		const send = sendNode.current;
		const target =
			lost === "stop" && send && !send.disabled
				? send
				: document.getElementById(REQUEST_URL_INPUT_ID);
		target?.focus({ preventScroll: true });
	});

	return { watchSend, watchStop };
}
