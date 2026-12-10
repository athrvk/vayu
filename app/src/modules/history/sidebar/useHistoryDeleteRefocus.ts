/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { useEffect, type RefObject } from "react";
import { useRemovalRefocus } from "@/hooks/useRemovalRefocus";
import { focusHistoryRow, historyRowFor, historyRowRunId, historyRows } from "./history-row-focus";

/**
 * Where focus goes after a run is deleted from the history list (#4278): the list's half of
 * `useRemovalRefocus`, which holds the timing and the rule.
 *
 * The delete dialog is controlled with no trigger, so Radix's close-focus has nowhere to land and
 * the row is about to go. Focus goes to the row after it, else the one before, once the row leaves;
 * the successor is named from the mounted rows while the doomed one is still there. A list with no
 * row left takes focus itself (it carries `tabIndex={-1}`): the sidebar stays open on it, so
 * `<body>` is never the answer.
 *
 * @param pendingRunId the run the open dialog would delete, `null` when none is pending.
 * @param rowsKey anything that changes with the mounted rows, so the successor is re-read when a
 *        poll changes them under the open dialog.
 */
export function useHistoryDeleteRefocus(
	listRef: RefObject<HTMLElement | null>,
	pendingRunId: string | null,
	rowsKey: unknown
) {
	const { capture, onCloseAutoFocus } = useRemovalRefocus();

	useEffect(() => {
		if (!pendingRunId) return;
		const mounted = historyRows(listRef.current);
		const index = mounted.findIndex((row) => historyRowRunId(row) === pendingRunId);
		const neighbour = index === -1 ? undefined : (mounted[index + 1] ?? mounted[index - 1]);
		const successorId = neighbour && historyRowRunId(neighbour);

		capture({
			doomed: () => historyRowFor(listRef.current, pendingRunId),
			successor: () =>
				(successorId ? historyRowFor(listRef.current, successorId) : null) ??
				listRef.current,
			// The list is not a row: moving the roving stop onto it would take the stop off the rows.
			focus: (element) =>
				element === listRef.current
					? element.focus()
					: focusHistoryRow(listRef.current, element),
		});
	}, [capture, listRef, pendingRunId, rowsKey]);

	return { onCloseAutoFocus };
}
