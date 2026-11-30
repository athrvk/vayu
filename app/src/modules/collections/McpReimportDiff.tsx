/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The Import dialog's report on an MCP server it has imported before (#3842): what the server lists
 * now, set against each collection an earlier import of it built, so a renamed tool reads as one
 * change rather than as a second collection. Each row is ticked to be written to that collection
 * (#3994), the way `SpecSync` ticks what a document moved: added and changed start ticked, and a
 * removal never does, since deleting a request takes everything saved on it. A possible rename
 * (#3997) is the diff's guess from an equal input schema and starts unticked as well: it sits
 * beside the added and removed rows it pairs, which stand as they are until it is ticked, and
 * then show unticked and disabled, since the rename writes for both.
 *
 * Controlled: the ticks live with the dialog, whose footer holds the action that writes them (and
 * the request the diff was computed from), so this draws the rows and reports a tick.
 */

import { useId } from "react";

import { Button, Checkbox } from "@/components/ui";
import { pluralize } from "@/modules/dashboard/utils/format";
import type {
	ImportMcpDiffAdded,
	ImportMcpDiffChanged,
	ImportMcpDiffMatch,
	ImportMcpDiffKind,
	ImportMcpDiffRenameCandidate,
} from "@/types";
import {
	addedRowId,
	isEmptyMcpSelection,
	renamedHalves,
	withAllTicked,
	withTicked,
	type McpSelection,
} from "./mcp-reimport-selection";
import { TickAllBox } from "./TickAllBox";
import { tickState } from "./tick-state";

const FIELD_LABELS: Record<ImportMcpDiffChanged["fields"][number], string> = {
	description: "description",
	inputSchema: "input schema",
	outputSchema: "output schema",
};

/** One line of a list: what it is called, what kind of entry it is, and what moved about it. */
interface DiffRow {
	id: string;
	label: string;
	kind: ImportMcpDiffKind;
	detail?: string;
	/** Shown unticked and untouchable: a ticked rename stands in for this row. */
	locked?: boolean;
	/** Ticking deletes a request, so the checkbox's name says so. */
	destructive?: boolean;
}

/** The checkbox's name: the row's visible words, led by "Delete" when ticking deletes. */
function rowName(row: DiffRow): string {
	const name = `${row.label} (${row.kind})${row.detail ? `: ${row.detail}` : ""}`;
	return row.destructive ? `Delete ${name}` : name;
}

function addedRow(entry: ImportMcpDiffAdded): DiffRow {
	return { id: addedRowId(entry), label: entry.name, kind: entry.kind };
}

function changedRow(entry: ImportMcpDiffChanged): DiffRow {
	const detail = entry.fields.map((field) => FIELD_LABELS[field]).join(", ");
	return {
		id: entry.requestId,
		label: entry.name,
		kind: entry.kind,
		...(detail === "" ? {} : { detail }),
	};
}

/** A possible rename reads `old → new`; `fields` may be empty, and a pair that also differs states them. */
function renameRow(entry: ImportMcpDiffRenameCandidate): DiffRow {
	return { ...changedRow(entry), label: `${entry.renamedFrom} → ${entry.key}` };
}

interface DiffListProps {
	title: string;
	hint: string;
	rows: DiffRow[];
	ticked: ReadonlySet<string>;
	onTick: (id: string, on: boolean) => void;
	/**
	 * Given, the list draws a header tick over its rows that moves them all in one write. Only the
	 * lists whose rows start ticked take one: a removal or a guessed rename is never ticked for the
	 * user, and one click on a header would undo that for the whole list.
	 */
	onTickAll?: (ids: readonly string[], on: boolean) => void;
	disabled: boolean;
}

/** A list of ticks is a named group, so a screen reader hears which list a box belongs to. */
function DiffList({ title, hint, rows, ticked, onTick, onTickAll, disabled }: DiffListProps) {
	const hintId = useId();
	if (rows.length === 0) return null;
	// A locked row is covered by a ticked rename and is drawn unticked whatever its stored tick,
	// so the header neither counts it nor writes it.
	const tickable = rows.filter((row) => !row.locked).map((row) => row.id);
	return (
		<fieldset className="min-w-0" aria-describedby={hintId}>
			<legend className="text-label font-semibold">{title}</legend>
			<p id={hintId} className="mb-1 text-label text-muted-foreground">
				{hint}
			</p>
			{onTickAll && (
				<TickAllBox
					title={title}
					state={tickState(
						tickable.filter((id) => ticked.has(id)).length,
						tickable.length
					)}
					disabled={disabled || tickable.length === 0}
					onChange={(on) => onTickAll(tickable, on)}
				/>
			)}
			<ul className="space-y-0.5">
				{rows.map((row) => (
					<DiffListRow
						key={row.id}
						row={row}
						checked={ticked.has(row.id)}
						onTick={onTick}
						disabled={disabled}
					/>
				))}
			</ul>
		</fieldset>
	);
}

interface DiffListRowProps {
	row: DiffRow;
	checked: boolean;
	onTick: (id: string, on: boolean) => void;
	disabled: boolean;
}

function DiffListRow({ row, checked, onTick, disabled }: DiffListRowProps) {
	const lockedId = useId();
	return (
		<li className="text-label">
			<label className="flex flex-wrap items-center gap-x-2">
				<Checkbox
					checked={!row.locked && checked}
					disabled={disabled || row.locked === true}
					onChange={(e) => onTick(row.id, e.target.checked)}
					aria-label={rowName(row)}
					{...(row.locked ? { "aria-describedby": lockedId } : {})}
					// `size-target`, not `size-icon`: a bare checkbox is its own hit target,
					// and `items-center` keeps one this size level with a single-line label.
					className="size-target"
				/>
				<span className="font-mono break-all">{row.label}</span>
				<span className="text-muted-foreground">
					{row.kind}
					{row.detail ? ` - ${row.detail}` : ""}
				</span>
				{row.locked && (
					<span id={lockedId} className="text-muted-foreground">
						Covered by the rename above
					</span>
				)}
			</label>
		</li>
	);
}

interface MatchReportProps {
	match: ImportMcpDiffMatch;
	selection: McpSelection;
	onSelectionChange: (next: McpSelection) => void;
	disabled: boolean;
	/** Set when this match carries its own action, as it does with several matches. */
	onUpdate?: () => void;
}

function MatchReport({
	match,
	selection,
	onSelectionChange,
	disabled,
	onUpdate,
}: MatchReportProps) {
	const { added, changed, removed, renameCandidates } = match;
	const halves = renamedHalves(match, selection);
	const tick = (key: keyof McpSelection) => (id: string, on: boolean) =>
		onSelectionChange({ ...selection, [key]: withTicked(selection[key], id, on) });
	const tickAll = (key: keyof McpSelection) => (ids: readonly string[], on: boolean) =>
		onSelectionChange({ ...selection, [key]: withAllTicked(selection[key], ids, on) });
	return (
		<div role="group" aria-label={match.name} className="space-y-1.5">
			<p className="text-xs font-medium">{match.name}</p>
			<p className="text-label text-muted-foreground">
				{added.length} added · {changed.length} changed · {removed.length} removed
			</p>
			{match.identical && (
				<p className="text-label text-muted-foreground">
					Nothing differs: the server lists what this collection holds.
				</p>
			)}
			<DiffList
				title="Added"
				hint="Ticked ones become requests, filed under Tools, Resources or Prompts by kind."
				rows={added.map((entry) => ({
					...addedRow(entry),
					locked: halves.added.has(addedRow(entry).id),
				}))}
				ticked={selection.added}
				onTick={tick("added")}
				onTickAll={tickAll("added")}
				disabled={disabled}
			/>
			<DiffList
				title="Changed"
				hint="Ticked ones are updated in place: only the fields listed are written."
				rows={changed.map(changedRow)}
				ticked={selection.changed}
				onTick={tick("changed")}
				onTickAll={tickAll("changed")}
				disabled={disabled}
			/>
			<DiffList
				title="Possible rename"
				hint="A guess from a matching input schema, so unticked by default. Ticked, the request is renamed in place and keeps its arguments, assertions and examples, and the two rows it pairs are left alone. Unticked, they stand as an added and a removed entry."
				rows={renameCandidates.map(renameRow)}
				ticked={selection.renamed}
				onTick={tick("renamed")}
				disabled={disabled}
			/>
			<DiffList
				title="Removed"
				hint="Unticked by default - deleting a request takes everything saved on it."
				rows={removed.map((entry) => ({
					...addedRow(entry),
					id: entry.requestId,
					locked: halves.removed.has(entry.requestId),
					destructive: true,
				}))}
				ticked={selection.removed}
				onTick={tick("removed")}
				disabled={disabled}
			/>
			{onUpdate && (
				<Button
					variant="outline"
					size="sm"
					onClick={onUpdate}
					disabled={disabled || isEmptyMcpSelection(selection)}
				>
					Update existing
				</Button>
			)}
		</div>
	);
}

interface McpReimportDiffProps {
	matches: readonly ImportMcpDiffMatch[];
	/** The ticks of one match: its defaults until the user moves one. */
	selectionFor: (match: ImportMcpDiffMatch) => McpSelection;
	onSelectionChange: (collectionId: string, next: McpSelection) => void;
	/** An update is being written, or nothing may be ticked for another reason. */
	disabled?: boolean;
	/**
	 * Writes the ticked rows of one match. Given, each match draws its own action: a footer's one
	 * button cannot say which of several collections it updates, so the dialog passes this only then.
	 */
	onUpdate?: (collectionId: string) => void;
	/**
	 * What an earlier update of a match wrote, as one line. A match with a result is drawn as that
	 * line alone, so a landed update cannot be applied twice and the other matches stay tickable.
	 */
	resultFor?: (match: ImportMcpDiffMatch) => string | undefined;
}

export function McpReimportDiff({
	matches,
	selectionFor,
	onSelectionChange,
	disabled = false,
	onUpdate,
	resultFor,
}: McpReimportDiffProps) {
	return (
		<section
			aria-label="Earlier import of this server"
			className="space-y-3 rounded-md border border-rule surface-sunken p-3"
		>
			<div className="space-y-1">
				<p className="text-xs font-semibold">You already imported this server</p>
				<p className="text-label text-muted-foreground">
					What the server lists now, set against the{" "}
					{pluralize(matches.length, "collection")} an earlier import made. Update
					existing writes the ticked rows to the collection they are listed under; Import
					anyway creates a new collection and leaves the existing{" "}
					{pluralize(matches.length, "one", "ones")} as{" "}
					{pluralize(matches.length, "it is", "they are")}.
				</p>
			</div>
			{matches.map((match) => {
				const result = resultFor?.(match);
				if (result) {
					return (
						<div key={match.collectionId} role="group" aria-label={match.name}>
							<p className="text-label text-muted-foreground">{result}</p>
						</div>
					);
				}
				return (
					<MatchReport
						key={match.collectionId}
						match={match}
						selection={selectionFor(match)}
						onSelectionChange={(next) => onSelectionChange(match.collectionId, next)}
						disabled={disabled}
						{...(onUpdate ? { onUpdate: () => onUpdate(match.collectionId) } : {})}
					/>
				);
			})}
		</section>
	);
}
