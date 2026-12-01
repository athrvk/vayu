/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { Checkbox } from "@/components/ui";

interface TickAllCheckboxProps {
	/** The list's title, which names the box: a screen reader hears which list "all" means. */
	title: string;
	/** How many of the list's tickable rows are ticked. */
	ticked: number;
	/** How many rows the list has that a tick can reach. */
	total: number;
	onChange: (on: boolean) => void;
	disabled?: boolean;
}

/**
 * The header box of a list of ticks (#4101): ticks or unticks every row at once and reads mixed
 * when only some are. Only a list whose rows the user ticks by default carries one; a list that
 * starts unticked because its ticks delete or redirect (removed, a possible rename) stays row by
 * row, as one click there would undo that rule.
 */
export function TickAllCheckbox({
	title,
	ticked,
	total,
	onChange,
	disabled = false,
}: TickAllCheckboxProps) {
	return (
		<label className="mb-1 flex items-center gap-2 text-label text-muted-foreground">
			<Checkbox
				checked={total > 0 && ticked === total}
				indeterminate={ticked > 0 && ticked < total}
				disabled={disabled || total === 0}
				onChange={(e) => onChange(e.target.checked)}
				aria-label={`Select all ${title.toLowerCase()}`}
				className="size-target"
			/>
			<span>Select all</span>
		</label>
	);
}
