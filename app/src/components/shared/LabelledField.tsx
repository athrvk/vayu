/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A visible `<Label>` and the one control it names. A sibling `<Label>` names nothing: a screen
 * reader announces the control by its placeholder, or as a bare "edit text" or "combo box" (#3498).
 * The control renders through a function so it takes the `id` the label points at, minted here and
 * unique per instance. `label` goes to the control too: an input with its own `aria-label`
 * (`VariableInput` falls back to its placeholder) is named by that, which outranks `<label for>`,
 * so it must carry the label's text.
 *
 * **A hint is the control's description**, not a caption beside it (#4090): the hint gets an id and
 * the control receives it as `describedBy`, which it puts on its `aria-describedby`, so a screen
 * reader announces the hint with the field. `describedBy` is undefined without a hint, and a control
 * with a message of its own (a `FieldError`) joins both with `joinDescribedBy`
 * (`@/lib/described-by`). A caller that spreads the props into an injected text input is only as
 * good as that input: it must forward `describedBy` to the element it renders. `hintTone="warning"`
 * is for a hint that reports a valid config worth a second look (not an error, so not a
 * `FieldError`): it takes the Settings tab's warning treatment, `text-status-warning-text` and the
 * `AlertTriangle` glyph.
 */

import { useId, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { Label } from "@/components/ui";
import { cn } from "@/lib/utils";

export interface LabelledControlProps {
	id: string;
	label: string;
	/** The hint's id for the control's `aria-describedby`; undefined when the field has no hint. */
	describedBy?: string;
}

interface LabelledFieldProps {
	label: string;
	hint?: string;
	/** `warning` renders the hint as a warning; omitted, it is the muted ordinary hint. */
	hintTone?: "warning";
	className?: string;
	children: (control: LabelledControlProps) => ReactNode;
}

export function LabelledField({ label, hint, hintTone, className, children }: LabelledFieldProps) {
	const id = useId();
	const hintId = hint ? `${id}-hint` : undefined;
	return (
		<div className={cn("space-y-2", className)}>
			<Label htmlFor={id}>{label}</Label>
			{children({ id, label, describedBy: hintId })}
			{hint && hintTone === "warning" && (
				<p
					id={hintId}
					className="flex items-start gap-1.5 text-label text-status-warning-text"
				>
					<AlertTriangle className="size-icon-sm mt-0.5 shrink-0" />
					<span>{hint}</span>
				</p>
			)}
			{hint && hintTone !== "warning" && (
				<p id={hintId} className="text-label text-muted-foreground">
					{hint}
				</p>
			)}
		</div>
	);
}
