/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The header tick of a list of ticks (#4101): the MCP re-import report's Added and Changed lists
 * and the OpenAPI sync's New operations and Changed groups. It sits in the list's `fieldset`, so a
 * screen reader hears the list's name and then this box, and it is never drawn on a list whose
 * rows are never ticked for the user (a deletion, a guessed rename), where one click would undo
 * that rule for all of them.
 */

import { Checkbox } from "@/components/ui";

/** How much of a list is ticked: none of it, some of it (the box reads mixed), or all of it. */
export type TickState = "none" | "some" | "all";

export function tickState(ticked: number, total: number): TickState {
	if (ticked === 0) return "none";
	return ticked === total ? "all" : "some";
}

interface TickAllBoxProps {
	/** The list's title, so the box's name says which list it ticks: "Select all added". */
	title: string;
	state: TickState;
	/** Nothing in the list can be ticked, or the whole report is read-only. */
	disabled?: boolean;
	/** Ticking a mixed list ticks all of it, as a native mixed box does. */
	onChange: (on: boolean) => void;
}

export function TickAllBox({ title, state, disabled = false, onChange }: TickAllBoxProps) {
	return (
		<label className="mb-1 flex items-center gap-2 text-label">
			<Checkbox
				checked={state === "all"}
				indeterminate={state === "some"}
				disabled={disabled}
				onChange={(e) => onChange(e.target.checked)}
				aria-label={`Select all ${title.toLowerCase()}`}
				// `size-target`: a bare checkbox is its own hit target, as the rows' are.
				className="size-target"
			/>
			<span className="text-muted-foreground">Select all</span>
		</label>
	);
}
