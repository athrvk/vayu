/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A row's `description` as a muted line under it (#4237).
 *
 * It is a line and not a column: the request pane is about 530px wide and key
 * and value already share it (`grid.ts`), so a row without a description pays
 * nothing and renders nothing here. The line is clipped to one row; a click
 * opens the whole text, in a textarea where the table is editable and as a
 * plain block where it is not.
 *
 * The open state is local on purpose. It is one row's concern, and lifting it
 * to the table would repaint every row on each toggle past `KeyValueRow`'s
 * `memo` (#1716).
 *
 * Open and empty stays open: clearing the text drops the member upstream, so
 * the row stops carrying a description while the user is still in the field,
 * and the textarea must outlive that. It closes on blur or Escape.
 */

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Textarea } from "@/components/ui";
import { cn } from "@/lib/utils";

interface RowDescriptionProps {
	description: string | undefined;
	/** The row's key, for the textarea's name. */
	label: string;
	/** Dims with the row, since the line sits outside the row's own box. */
	enabled: boolean;
	/** The row paints the protected tint; the line continues it. */
	tinted: boolean;
	editable: boolean;
	onChange: (description: string) => void;
}

/**
 * Lines up under the key column: the enable box's track, the row's own `px-1`
 * and one `gap-2`.
 */
const LINE_INSET = "pl-[calc(var(--spacing-target)+0.75rem)] pr-1";

export default function RowDescription({
	description,
	label,
	enabled,
	tinted,
	editable,
	onChange,
}: RowDescriptionProps) {
	const [open, setOpen] = useState(false);
	const field = useRef<HTMLTextAreaElement>(null);
	const line = useRef<HTMLButtonElement>(null);
	// Escape hands focus back to the line it opened from; a blur must not.
	const returnFocus = useRef(false);

	const editing = open && editable;
	useEffect(() => {
		if (editing) field.current?.focus();
	}, [editing]);
	useEffect(() => {
		if (open || !returnFocus.current) return;
		returnFocus.current = false;
		line.current?.focus();
	}, [open]);

	if (!description && !editing) return null;

	const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.key !== "Escape") return;
		// A dialog or the palette around the table must not also close.
		e.stopPropagation();
		// An emptied line no longer renders, so focus goes to the row's own key field.
		if (description) returnFocus.current = true;
		else
			field.current
				?.closest("div")
				?.previousElementSibling?.querySelector<HTMLInputElement>(
					"input:not([type=checkbox])"
				)
				?.focus();
		setOpen(false);
	};

	return (
		<div
			className={cn(LINE_INSET, !enabled && "opacity-50", tinted && "bg-muted/30 rounded-md")}
		>
			{editing ? (
				<Textarea
					ref={field}
					rows={1}
					aria-label={`Description of ${label || "this row"}`}
					value={description ?? ""}
					onChange={(e) => onChange(e.target.value)}
					onBlur={() => setOpen(false)}
					onKeyDown={onKeyDown}
					className="min-h-0 resize-none px-2 py-1 text-xs field-sizing-content"
				/>
			) : (
				<button
					ref={line}
					type="button"
					aria-expanded={open}
					onClick={() => setOpen((was) => !was)}
					className={cn(
						"block w-full min-w-0 rounded-md text-left text-xs text-muted-foreground hover:text-foreground",
						open ? "whitespace-pre-wrap break-words" : "truncate"
					)}
				>
					{description}
				</button>
			)}
		</div>
	);
}
