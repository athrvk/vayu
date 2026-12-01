/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The session Console's list (#3634): the ring's rows, oldest first and newest last, in the tab's
 * own scroller.
 *
 * **The filter runs before the window is taken.** The toolbar's filter applies to every ring row
 * first, so a match above what is mounted is still listed. The filter is the window's reset key:
 * narrowing starts from the newest step again, and a row appended to the ring does not.
 *
 * **The window is bounded and has two ends** (`useTwoEndedWindow`, #4012), the Logs list's: at most
 * a few hundred rows are mounted of the ring's thousands, so an append costs the same however far
 * the reader has scrolled. A sentinel above the first row and one below the last mount a step as
 * either end scrolls into view, and growing above the reader keeps their place (`useHoldPlace`,
 * #3675), so a steady scroll up reaches the oldest row. The dropped-rows notice sits above the
 * oldest row the ring holds, so it is drawn only once the window starts there.
 *
 * **It follows the newest while scrolled to the end**, as a console does: a new row brings the list
 * down only when the reader was already at the bottom. The tab owns the state, so the toolbar's
 * Follow switch shows and sets what the scroll does. Scrolling up stops following and scrolling
 * back to the end resumes it (`useStickToEnd`, #3671), but only the end of the ring: the end of the
 * window with rows still below it is not. Opening or closing a row is the reader's act too: it
 * stops following, so the list does not pin to its end as the row grows, and an opened row is
 * scrolled into view inside this scroller (`useRevealOpened`, #4006).
 */

import { useCallback, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/shared/EmptyState";
import { Button } from "@/components/ui";
import { useHoldPlace } from "@/hooks/useHoldPlace";
import { useRevealOpened } from "@/hooks/useRevealOpened";
import { useStickToEnd } from "@/hooks/useStickToEnd";
import { useTwoEndedWindow } from "@/hooks/useTwoEndedWindow";
import { formatBytes, formatNumber } from "@/lib/format-number";
import { pluralize } from "@/modules/dashboard/utils/format";
import type { SecretMasker } from "@/modules/request-builder/utils/secret-display";
import {
	CONSOLE_MAX_BYTES,
	CONSOLE_MAX_ROWS,
	selectConsoleEvictedCount,
	selectConsoleRows,
	useConsoleStore,
	type ConsoleRow,
} from "@/stores/console-store";
import { filterConsoleRows, type ConsoleFilter } from "./console-filter";
import { LineRow } from "./LineRow";
import { RequestRow } from "./RequestRow";
import { StepRow } from "./StepRow";
import { useStepSecretMasker } from "./useStepSecretMasker";

/** Said once, above the oldest row the ring still holds (drawn once the window reaches it). */
function EvictedNotice({ count }: { count: number }) {
	if (count === 0) return null;
	return (
		<p className="px-4 py-1.5 text-xs text-muted-foreground">
			{formatNumber(count)} older {pluralize(count, "row")} dropped: the console keeps the
			newest {formatNumber(CONSOLE_MAX_ROWS)} rows or {formatBytes(CONSOLE_MAX_BYTES)}.
			History keeps each run, up to its own retention limit.
		</p>
	);
}

interface RowItemProps {
	row: ConsoleRow;
	expanded: boolean;
	onToggle: (id: number) => void;
	stepMasker: SecretMasker;
}

function RowItem({ row, expanded, onToggle, stepMasker }: RowItemProps) {
	switch (row.kind) {
		case "line":
			return <LineRow row={row} />;
		case "step":
			return (
				<StepRow row={row} isExpanded={expanded} onToggle={onToggle} masker={stepMasker} />
			);
		case "send":
		case "scriptRequest":
			return <RequestRow row={row} isExpanded={expanded} onToggle={onToggle} />;
	}
}

/** The row's `<li>`, named by the ring's row id. */
const rowSelector = (id: number) => `[data-row-id="${id}"]`;

interface ConsoleListProps {
	filter: ConsoleFilter;
	onClearFilter: () => void;
	following: boolean;
	onFollowingChange: (following: boolean) => void;
}

export function ConsoleList({
	filter,
	onClearFilter,
	following,
	onFollowingChange,
}: ConsoleListProps) {
	const rows = useConsoleStore(selectConsoleRows);
	const evictedCount = useConsoleStore(selectConsoleEvictedCount);
	const stepMasker = useStepSecretMasker();
	const listed = useMemo(
		() => filterConsoleRows(rows, filter, stepMasker),
		[rows, filter, stepMasker]
	);
	const scroller = useRef<HTMLDivElement>(null);
	// Before the pin below: an effect that follows the newest row must win.
	const holdPlace = useHoldPlace(scroller);
	const { shown, hasAbove, hasBelow, topSentinelRef, bottomSentinelRef } = useTwoEndedWindow(
		listed,
		{ follow: following, resetKey: filter, beforeGrowUp: holdPlace }
	);
	const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
	const { onScroll, listRef, scrollOwn } = useStickToEnd(scroller, {
		following,
		onFollowingChange,
		canResume: !hasBelow,
		rows: listed,
	});
	const revealOnOpen = useRevealOpened(scroller, expanded, scrollOwn, rowSelector);

	const toggle = useCallback(
		(id: number) => {
			// Before the row changes: an opened row grows the list, and a list that is still
			// following would pin to its end and take the row the reader clicked out of view.
			onFollowingChange(false);
			revealOnOpen(id);
			setExpanded((current) => {
				const next = new Set(current);
				if (!next.delete(id)) next.add(id);
				return next;
			});
		},
		[onFollowingChange, revealOnOpen]
	);

	if (rows.length === 0) {
		return (
			<EmptyState
				variant="inline"
				title="Nothing sent yet. Each Send and collection-run step in this window is listed here, with its scripts' requests and console lines."
			/>
		);
	}

	return (
		<div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
			{!hasAbove && <EvictedNotice count={evictedCount} />}
			{hasAbove && <div ref={topSentinelRef} aria-hidden="true" />}
			{/* The ring holds rows, so an empty list is the filter's doing. */}
			{listed.length === 0 ? (
				<EmptyState
					variant="inline"
					title="No rows match these filters."
					action={
						<Button type="button" variant="link" onClick={onClearFilter}>
							Clear the filters
						</Button>
					}
				/>
			) : (
				<ul ref={listRef} aria-label="Console rows" className="divide-y divide-rule">
					{shown.map((row) => (
						<li key={row.id} data-row-id={row.id} className="skip-offscreen">
							<RowItem
								row={row}
								expanded={expanded.has(row.id)}
								onToggle={toggle}
								stepMasker={stepMasker}
							/>
						</li>
					))}
				</ul>
			)}
			{hasBelow && <div ref={bottomSentinelRef} aria-hidden="true" />}
		</div>
	);
}
