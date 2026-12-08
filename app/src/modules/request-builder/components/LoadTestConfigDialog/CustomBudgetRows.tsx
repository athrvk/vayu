/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The `custom.<name>.<stat>` budget rows (#1579), one component for both budget dialogs, as
 * `budgets.ts` and `NumberField` are: a copy would miss this one's fixes and drift on what a
 * half-filled row means. The name is typed, not picked: the engine checks the key's shape, not that
 * the run records the name (`docs/engine/api-reference/load-runs.md`, the thresholds block), so a
 * picker would need every `metric.record` down the chain, for no correctness gain. The stat is a
 * closed set, so a select.
 */

import { Plus, X } from "lucide-react";
import { CopyForAgentButton } from "@/components/shared";
import {
	Button,
	Input,
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
	TooltipIconButton,
} from "@/components/ui";
import { thresholdReference, type ThresholdOwner } from "@/lib/agent-reference";
import {
	CUSTOM_BUDGET_STAT_READS,
	CUSTOM_BUDGET_STATS,
	type CustomBudgetDraft,
	type CustomBudgetStat,
	customBudgetKey,
	emptyCustomBudgetRow,
} from "./budgets";

export interface CustomBudgetRowsProps {
	rows: CustomBudgetDraft[];
	onChange: (rows: CustomBudgetDraft[]) => void;
	/**
	 * Namespaces every DOM id, as `NumberField`'s callers do, so both dialogs could mount at once.
	 */
	idPrefix: string;
	disabled?: boolean;
	/**
	 * The saved request these budgets belong to; without it (the collection runner) rows have no
	 * "Copy for agent".
	 */
	referenceOwner?: ThresholdOwner;
}

export function CustomBudgetRows({
	rows,
	onChange,
	idPrefix,
	disabled,
	referenceOwner,
}: CustomBudgetRowsProps) {
	const update = (id: string, patch: Partial<CustomBudgetDraft>) =>
		onChange(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));

	return (
		<div className="space-y-2">
			{rows.length > 0 && (
				/*
				 * Column captions, not a label per row (which would print "Metric name" per
				 * budget). They are `aria-hidden`; each control's own `aria-label` names its row
				 * for a screen reader.
				 */
				<div
					className="flex items-center gap-2 text-label text-muted-foreground"
					aria-hidden="true"
				>
					<span className="min-w-0 flex-1">Metric name</span>
					<span className="w-24">Stat</span>
					<span className="w-24">At most</span>
					{referenceOwner && <span className="w-control-sm shrink-0" />}
					{/* The remove button's column, so the captions line up with the fields. */}
					<span className="w-9" />
				</div>
			)}

			{rows.map((row, index) => (
				<div key={row.id} className="flex items-center gap-2">
					<Input
						id={`${idPrefix}-custom-budget-name-${row.id}`}
						type="text"
						value={row.name}
						onChange={(e) => update(row.id, { name: e.target.value })}
						placeholder="checkout_ttfb"
						aria-label={`Custom budget ${index + 1} metric name`}
						className="min-w-0 flex-1 text-sm"
						disabled={disabled}
					/>
					<Select
						value={row.stat}
						onValueChange={(value) =>
							update(row.id, { stat: value as CustomBudgetStat })
						}
						disabled={disabled}
					>
						<SelectTrigger
							id={`${idPrefix}-custom-budget-stat-${row.id}`}
							className="w-24 shrink-0 text-sm"
							aria-label={`Custom budget ${index + 1} stat`}
						>
							{/* The trigger stays the bare stat; the options say what it reads. */}
							<SelectValue>{row.stat}</SelectValue>
						</SelectTrigger>
						<SelectContent>
							{CUSTOM_BUDGET_STATS.map((stat) => (
								<SelectItem key={stat} value={stat}>
									<span className="font-mono">{stat}</span>{" "}
									<span className="ml-1 text-xs">
										{CUSTOM_BUDGET_STAT_READS[stat]}
									</span>
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Input
						id={`${idPrefix}-custom-budget-value-${row.id}`}
						type="number"
						inputMode="numeric"
						min={0}
						value={row.value}
						onChange={(e) => update(row.id, { value: e.target.value })}
						placeholder="No budget"
						aria-label={`Custom budget ${index + 1} ceiling`}
						className="w-24 shrink-0 text-sm"
						disabled={disabled}
					/>
					{referenceOwner && (
						<CustomBudgetCopyButton row={row} index={index} owner={referenceOwner} />
					)}
					<TooltipIconButton
						type="button"
						variant="rowActionDestructive"
						className="shrink-0"
						label={`Remove custom budget ${index + 1}`}
						tooltip="Remove budget"
						onClick={() => onChange(rows.filter((other) => other.id !== row.id))}
						disabled={disabled}
						icon={<X className="size-icon" />}
					/>
				</div>
			))}

			<Button
				type="button"
				variant="outline"
				size="sm"
				onClick={() => onChange([...rows, emptyCustomBudgetRow()])}
				disabled={disabled}
			>
				<Plus className="size-icon-sm" />
				Add custom metric budget
			</Button>
		</div>
	);
}

/**
 * Only a named row has the button; before that the slot keeps its width so columns do not shift.
 */
function CustomBudgetCopyButton({
	row,
	index,
	owner,
}: {
	row: CustomBudgetDraft;
	index: number;
	owner: ThresholdOwner;
}) {
	const name = row.name.trim();
	if (name === "") return <span className="size-control-sm shrink-0" aria-hidden="true" />;

	return (
		<CopyForAgentButton
			reference={thresholdReference({ key: customBudgetKey(name, row.stat) }, owner)}
			label={`Copy custom budget ${index + 1} for agent`}
		/>
	);
}

/** The one paragraph both dialogs say above the rows. */
export function CustomBudgetHint() {
	return (
		<p className="text-label leading-relaxed text-muted-foreground">
			A ceiling on a value the run records itself - a metric.record element or a pm.metrics
			call - under the name it is recorded with. A trend takes p50, p95, p99 or max; a counter
			or a rate takes value or rate (a counter's total, a rate's percentage). A name the run
			never records, or a stat its metric does not have, is reported as unevaluated and counts
			as a missed budget.
		</p>
	);
}
