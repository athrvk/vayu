/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The history list's one tab stop, and which row holds it: `tree-focus.ts`'s roving-tabindex shape
 * (one Tab stop for the list, not one per row) for the flat case, without its depth/parent logic.
 * `useHistoryListFocus.ts` is the keydown half.
 */

/**
 * A row's activator, the stretched button `RunItem` renders last, which opens the run. Not the
 * tree's `data-tree-activate`: this list is not a tree, and sharing it would let a future tree-only
 * fix silently reach here.
 */
export const HISTORY_ROW_ACTIVATE = "[data-history-activate]";

/** Wraps each row's activator and carries its run's id, so a row can be found again after a re-render. */
export const HISTORY_ROW = "[data-history-run-id]";

/** The run id of the row `activator` belongs to. */
export function historyRowRunId(activator: HTMLElement): string | undefined {
	return activator.closest<HTMLElement>(HISTORY_ROW)?.dataset.historyRunId;
}

/** The activator of the row for `runId`, or `null` when it is not mounted. */
export function historyRowFor(
	container: HTMLElement | null | undefined,
	runId: string
): HTMLElement | null {
	return (
		container?.querySelector<HTMLElement>(
			`[data-history-run-id="${CSS.escape(runId)}"] ${HISTORY_ROW_ACTIVATE}`
		) ?? null
	);
}

/** Every row's activator, in the order the list renders them. Day-group
 *  headers carry no such attribute, so they are never in this list. */
export function historyRows(container: HTMLElement | null | undefined): HTMLElement[] {
	return Array.from(container?.querySelectorAll<HTMLElement>(HISTORY_ROW_ACTIVATE) ?? []);
}

/**
 * Focus `row` and move the list's single tab stop onto it. Every other row is reset first:
 * promoting the destination alone leaks a stop per call, as `focusTreeRow` documents (a DOM
 * mutation over an unchanged vdom prop, so React re-renders to nothing and each stray `0`
 * survives).
 */
export function focusHistoryRow(
	container: HTMLElement | null | undefined,
	row: HTMLElement | null | undefined
): void {
	if (!row) return;
	for (const item of historyRows(container)) item.tabIndex = -1;
	row.tabIndex = 0;
	row.focus();
}
