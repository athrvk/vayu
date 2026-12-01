/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The Spec tab's Sync section: re-read the bound document, say what moved, and apply the parts the
 * user ticks (issues #654 and #655, phase 2 of #625).
 *
 * The read half and the write half stay separate all the way down. Every judgement about what
 * changed is `POST /specs/diff`'s (engine-side, #854, beside the reader that says what a document
 * produces), and every judgement about what to *write* is `spec-apply`'s; the first stores nothing
 * and the second only builds a payload, so the rules that matter (a field somebody edited is never
 * overwritten unless they ask, a removal is never a default) are provable without a row to damage.
 * This component ticks boxes and calls two engine routes.
 *
 * **Applying is one call because it has to be one transaction.** `POST /specs/sync` writes the
 * document, moves the binding and applies the rows together; a sync that stopped halfway would
 * leave the collection bound to a document its requests do not reflect, the state binding exists to
 * make impossible.
 *
 * **Every apply stores the document; the ticks decide which rows ride along** (issue #717). The
 * comparison covers request-shaped fields, so a document that only moved a response schema, a
 * status or its `servers` block produces three empty buckets, and gating Apply on them would leave
 * the commonest contract change unapplyable, with the stored document and the response-schema and
 * coverage indexes stale forever while the UI truthfully says the document changed. The apply is
 * labelled for which of the two it is about to be, as an unlabelled one would be a write nobody
 * asked for.
 *
 * **The stored document is never read here** (issues #712, #854): the engine compares its own
 * stored bytes against the re-fetched ones, so all this needs of the binding is `sourceUrl` (where
 * to re-fetch from), which `useSpecMetaReader` answers without the document.
 *
 * The counts are stated in full, zeros included, for `MatchSummary`'s reason: "4 changed" alone
 * reads as the whole answer, while "4 changed, 0 added, 0 removed, 12 unchanged" is the answer.
 */

import { useId, useState } from "react";
import { AlertTriangle, Check, Loader2, RefreshCw, Upload } from "lucide-react";

import { Button, Card, Checkbox, DeleteConfirmDialog, ICON_MOTION } from "@/components/ui";
import { Callout, CopyForAgentButton } from "@/components/shared";
import { specOperationReference } from "@/lib/agent-reference";
import { apiService } from "@/services/api";
import { useSpecDocumentLimit } from "@/hooks/useSpecDocumentLimit";
import { useDiffSpecMutation, useSpecMetaReader, useSyncSpecMutation } from "@/queries/specs";
import {
	buildSyncPayload,
	defaultSelection,
	isEmptySelection,
	operationKey,
	type SpecApplySelection,
} from "@/services/openapi/spec-apply";
import { NoSpecSourceError, refetchSpec } from "@/services/openapi/spec-refetch";
import type { RefReport } from "@/services/importers/ref-bundler";
import type {
	Collection,
	SpecDiffChanged,
	SpecDiffResponse,
	SpecField,
	SpecFileLocation,
	SpecOperation,
} from "@/types";
import RefDisclosure from "./RefDisclosure";
import { SaveFailed, SectionLabel } from "./shared";
import { TickAllCheckbox } from "../TickAllCheckbox";
import { pickByCount, pluralize } from "@/modules/dashboard/utils/format";

interface SpecSyncProps {
	/** The bound collection - what a sync is allowed to write, and where it writes. */
	collection: Collection;
	/** Every stored collection, to find the tag folder an added operation lands in. */
	collections: readonly Collection[];
	/**
	 * The bound document's id, from the collection's own binding (issue #712); the id, not the
	 * document or even its bytes (#854): the engine compares its own stored document, so this only
	 * looks up where that document was fetched from.
	 */
	specId: string;
	/**
	 * The picked file the binding names (#2765) - which, after a backup is
	 * restored on another machine, may not exist on this one.
	 */
	specFile: SpecFileLocation | undefined;
	/**
	 * Told whether a check could read `specFile`, when the check read it (a
	 * document with a URL is fetched instead). Not told when this build cannot
	 * read files at all, which says nothing about the file.
	 */
	onFileRead?: (readable: boolean) => void;
}

type CheckState =
	| { phase: "idle" }
	| { phase: "checking" }
	| { phase: "error"; message: string }
	| { phase: "unchanged" }
	| {
			phase: "diff";
			diff: SpecDiffResponse;
			unresolvedRefs: number;
			refReport: RefReport;
			/** The bytes that were diffed, and the ones an apply stores - never a re-fetch. */
			content: string;
			/**
			 * Where the bound document said it came from, read with it (issue #712). Carried from
			 * the check to the apply, not held beside this state: an apply stores a row recording
			 * the same origin, and a second piece of state for it would go stale the moment a sync
			 * moved the binding to a new document.
			 */
			sourceUrl: string | null;
			selection: SpecApplySelection;
	  }
	| { phase: "applied"; created: number; updated: number; deleted: number };

export default function SpecSync({
	collection,
	collections,
	specId,
	specFile,
	onFileRead,
}: SpecSyncProps) {
	const { maxBytes } = useSpecDocumentLimit();
	const [state, setState] = useState<CheckState>({ phase: "idle" });
	const [confirmingDeletes, setConfirmingDeletes] = useState(false);
	const syncSpec = useSyncSpecMutation();
	const diffSpec = useDiffSpecMutation();
	const readSpecMeta = useSpecMetaReader();

	const handleCheck = async () => {
		if (state.phase === "checking") return;
		setState({ phase: "checking" });
		try {
			/*
			 * Where the bound document came from, all this needs of it (issues #712, #854): the
			 * re-fetch goes to that source, and the comparison against the stored bytes is the
			 * engine's. Cached beside the tab's own card, so this normally costs no request.
			 */
			const meta = await readSpecMeta(specId);
			const readsFile = !meta.sourceUrl && !!specFile;

			const { text, unresolvedRefs, fetched, refused } = await refetchSpec(
				{
					sourceUrl: meta.sourceUrl,
					...(specFile ? { file: specFile } : {}),
				},
				{
					maxBytes,
					// Spec-only path, so the fetch carries the document's own
					// live cap (issue #784).
					fetchUrl: async (url, options) =>
						(await apiService.importFetch(url, maxBytes, undefined, undefined, options))
							.content,
					...(window.electronAPI?.readSpecFile
						? { readSpecFile: window.electronAPI.readSpecFile }
						: {}),
				}
			).catch((e: unknown) => {
				if (readsFile && !(e instanceof NoSpecSourceError)) onFileRead?.(false);
				throw e;
			});
			if (readsFile) onFileRead?.(true);

			const diff = await diffSpec.mutateAsync({
				collectionId: collection.id,
				spec: { content: text },
			});
			// The engine compares the bytes it stores against the ones just sent -
			// the same bytes it hashes - so "unchanged" is one answer rather than a
			// second opinion formed here.
			if (diff.identical) {
				setState({ phase: "unchanged" });
				return;
			}

			setState({
				phase: "diff",
				diff,
				unresolvedRefs,
				refReport: { fetched, refused },
				content: text,
				sourceUrl: meta.sourceUrl,
				selection: defaultSelection(diff),
			});
		} catch (e) {
			setState({ phase: "error", message: (e as Error).message });
		}
	};

	const setSelection = (next: SpecApplySelection) =>
		setState((current) =>
			current.phase === "diff" ? { ...current, selection: next } : current
		);

	const handleApply = () => {
		if (state.phase !== "diff") return;
		const payload = buildSyncPayload({
			collectionId: collection.id,
			diff: state.diff,
			selection: state.selection,
			content: state.content,
			// The document is re-fetched from the source the binding recorded, so
			// the new row records the same one - a file-sourced document keeps
			// having no URL rather than acquiring one.
			sourceUrl: state.sourceUrl,
			collections,
		});
		syncSpec.mutate(payload, {
			onSuccess: (result) => {
				setConfirmingDeletes(false);
				setState({
					phase: "applied",
					created: result.created,
					updated: result.updated,
					deleted: result.deleted,
				});
			},
		});
	};

	const pendingDeletes = state.phase === "diff" ? state.selection.removed.size : 0;
	/** No rows ticked - the apply is the document-level one, and says so. */
	const documentOnly = state.phase === "diff" && isEmptySelection(state.selection);

	return (
		<div>
			<SectionLabel>Sync</SectionLabel>
			<Card pad="sm" className="space-y-3">
				<div className="flex items-center gap-2">
					<Button
						variant="outline"
						onClick={() => void handleCheck()}
						// Pressable as soon as the collection names a document (issue
						// #712): what it needs is fetched by the click, and the checking
						// spinner covers that wait honestly.
						disabled={state.phase === "checking" || syncSpec.isPending}
					>
						{state.phase === "checking" ? (
							<Loader2 className="size-icon animate-spin" />
						) : (
							<RefreshCw className="size-icon" />
						)}
						Check for changes
					</Button>
					<span className="text-label text-muted-foreground">
						Re-reads the document and compares it. Nothing is written until you apply.
					</span>
				</div>

				{state.phase === "error" && (
					<Callout severity="blocking" title="Couldn't check this document">
						{state.message}
					</Callout>
				)}

				{state.phase === "unchanged" && (
					<p className="flex items-center gap-2 text-xs text-status-success-text">
						<Check className="size-icon-sm shrink-0" />
						Up to date - the document is byte for byte the one this collection is bound
						to.
					</p>
				)}

				{state.phase === "applied" && (
					<p className="flex items-center gap-2 text-xs text-status-success-text">
						<Check className="size-icon-sm shrink-0" />
						{state.created + state.updated + state.deleted === 0 ? (
							<>
								Applied - the stored document, its response schemas and its coverage
								index are updated, and no request changed. This collection is now
								bound to the document you just synced.
							</>
						) : (
							<>
								Applied - {state.created} {pluralize(state.created, "request")}{" "}
								created, {state.updated} updated, {state.deleted} deleted. This
								collection is now bound to the document you just synced.
							</>
						)}
					</p>
				)}

				{state.phase === "diff" && (
					<>
						<DiffReport
							collection={collection}
							diff={state.diff}
							unresolvedRefs={state.unresolvedRefs}
							refReport={state.refReport}
							selection={state.selection}
							onChange={setSelection}
						/>
						<div className="flex items-center gap-2">
							<Button
								onClick={() =>
									pendingDeletes > 0 ? setConfirmingDeletes(true) : handleApply()
								}
								disabled={syncSpec.isPending}
							>
								{syncSpec.isPending ? (
									<Loader2 className="size-icon animate-spin" />
								) : (
									<Upload
										className="size-icon"
										data-icon-motion={ICON_MOTION.lift}
									/>
								)}
								{documentOnly ? "Update the stored document" : "Apply selected"}
							</Button>
							<span className="text-label text-muted-foreground">
								{applySummary(state.selection)}
							</span>
						</div>
					</>
				)}

				<SaveFailed mutation={syncSpec} what="this sync" />
			</Card>

			{/*
			 * The count-naming confirm every destructive path here uses: a sync can delete several
			 * requests in one click, and the number is what a user needs before agreeing; "delete
			 * the removed operations" cannot be weighed.
			 */}
			<DeleteConfirmDialog
				open={confirmingDeletes}
				onOpenChange={setConfirmingDeletes}
				title="Delete requests this document no longer declares?"
				description={
					<>
						{pendingDeletes} {pluralize(pendingDeletes, "request")} and everything saved
						on {pluralize(pendingDeletes, "it", "them")} are removed. The rest of this
						sync is applied in the same step.
					</>
				}
				onConfirm={handleApply}
				isDeleting={syncSpec.isPending}
				confirmLabel="Apply and delete"
			/>
		</div>
	);
}

/**
 * "3 to create, 1 to update, 0 to delete": what the button is about to do. The document is named on
 * both branches because it is written on both: with nothing ticked it is the whole change, and with
 * rows ticked it still rides along, which binds the collection to what it just synced.
 */
function applySummary(selection: SpecApplySelection): string {
	if (isEmptySelection(selection))
		return "Stores the new document, response schemas and coverage index - no request rows change.";
	// A ticked declined operation is a create like any other: the engine cannot
	// tell it from an added one, and neither should the sentence.
	const creates = selection.added.size + selection.declined.size;
	return (
		`${creates} to create · ${selection.changed.size} to update · ` +
		`${selection.removed.size} to delete, and the new document`
	);
}

/**
 * The document moved, but nothing it says about *this collection's* operations did: the three empty
 * buckets. Named rather than inferred from the summary, as "0 · 0 · 0 · N" is the one reading a
 * user cannot act on without being told what it means (#717).
 */
function documentLevelOnly(diff: SpecDiffResponse): boolean {
	return (
		diff.added.length === 0 &&
		diff.declined.length === 0 &&
		diff.removed.length === 0 &&
		diff.changed.length === 0
	);
}

interface SelectionProps {
	selection: SpecApplySelection;
	onChange: (next: SpecApplySelection) => void;
}

function DiffReport({
	collection,
	diff,
	unresolvedRefs,
	refReport,
	selection,
	onChange,
}: {
	collection: Collection;
	diff: SpecDiffResponse;
	unresolvedRefs: number;
	refReport: RefReport;
} & SelectionProps) {
	const toggleAdded = (key: string, on: boolean) => {
		const added = new Set(selection.added);
		if (on) added.add(key);
		else added.delete(key);
		onChange({ ...selection, added });
	};

	const toggleDeclined = (key: string, on: boolean) => {
		const declined = new Set(selection.declined);
		if (on) declined.add(key);
		else declined.delete(key);
		onChange({ ...selection, declined });
	};

	const toggleRemoved = (id: string, on: boolean) => {
		const removed = new Set(selection.removed);
		if (on) removed.add(id);
		else removed.delete(id);
		onChange({ ...selection, removed });
	};

	const setChanged = (id: string, fields: ReadonlySet<SpecField> | null) => {
		const changed = new Map(selection.changed);
		if (fields) changed.set(id, fields);
		else changed.delete(id);
		onChange({ ...selection, changed });
	};

	const addedKeys = diff.added.map((entry) => operationKey(entry.operation));
	const tickAllAdded = (on: boolean) =>
		onChange({ ...selection, added: new Set(on ? addedKeys : []) });

	// A request already being applied keeps the fields chosen for it; only the rest are added.
	const tickAllChanged = (on: boolean) => {
		const changed = new Map<string, ReadonlySet<SpecField>>();
		if (on) {
			for (const item of diff.changed) {
				changed.set(
					item.requestId,
					selection.changed.get(item.requestId) ?? untouchedFields(item)
				);
			}
		}
		onChange({ ...selection, changed });
	};

	return (
		<div className="space-y-3">
			<div className="rounded-md border border-rule surface-sunken p-3 space-y-1">
				<p className="text-xs font-semibold">The document has changed</p>
				<p className="text-label text-muted-foreground">
					{diff.added.length} new {pluralize(diff.added.length, "operation")} ·{" "}
					{diff.declined.length > 0 && (
						<>
							{diff.declined.length} {pluralize(diff.declined.length, "operation")}{" "}
							whose request you deleted ·{" "}
						</>
					)}
					{diff.removed.length} {pluralize(diff.removed.length, "request")} whose
					operation is gone · {diff.changed.length} changed · {diff.unchanged} unchanged
				</p>
				{documentLevelOnly(diff) && (
					<p className="text-label text-muted-foreground">
						Document-level changes only - no operation this collection maps has moved.
						Response schemas, statuses and <code>servers</code> live on the document
						rather than on a request, so applying stores the new document and rebuilds
						the response-schema and coverage indexes.
					</p>
				)}
				{diff.unmapped > 0 && (
					<p className="text-label text-muted-foreground">
						{diff.unmapped}{" "}
						{pickByCount(diff.unmapped, {
							one: "request carries no operation and is not part of this comparison.",
							other: "requests carry no operation and are not part of this comparison.",
						})}
					</p>
				)}
			</div>

			<RefDisclosure
				unresolvedRefs={unresolvedRefs}
				refReport={refReport}
				missingFrom="this comparison"
			/>

			{diff.added.length > 0 && (
				<Group
					title="New operations"
					hint="Ticked ones become requests, filed by tag the way an import files them."
					tickAll={{
						ticked: addedKeys.filter((key) => selection.added.has(key)).length,
						total: addedKeys.length,
						onChange: tickAllAdded,
					}}
				>
					{diff.added.map((entry) => (
						<CheckRow
							key={operationKey(entry.operation)}
							checked={selection.added.has(operationKey(entry.operation))}
							onChange={(on) => toggleAdded(operationKey(entry.operation), on)}
							title={entry.draft.name}
							detail={operationKey(entry.operation)}
							note={entry.folder ? `into ${entry.folder}` : undefined}
							operation={entry.operation}
							collection={collection}
						/>
					))}
				</Group>
			)}

			{diff.declined.length > 0 && (
				<Group
					title="Operations whose request you deleted"
					hint="Unticked - you deleted these requests, so a sync does not bring them back. Tick one to create it again."
				>
					{diff.declined.map((entry) => (
						<CheckRow
							key={operationKey(entry.operation)}
							checked={selection.declined.has(operationKey(entry.operation))}
							onChange={(on) => toggleDeclined(operationKey(entry.operation), on)}
							title={entry.draft.name}
							detail={operationKey(entry.operation)}
							note={entry.folder ? `into ${entry.folder}` : undefined}
							operation={entry.operation}
							collection={collection}
						/>
					))}
				</Group>
			)}

			{diff.removed.length > 0 && (
				<Group
					title="Operations the document no longer declares"
					hint="Unticked by default - deleting a request takes everything saved on it."
				>
					{diff.removed.map((entry) => (
						<CheckRow
							key={entry.requestId}
							checked={selection.removed.has(entry.requestId)}
							onChange={(on) => toggleRemoved(entry.requestId, on)}
							title={entry.name}
							detail={operationKey(entry.operation)}
							note="delete"
							destructive
							operation={entry.operation}
							collection={collection}
						/>
					))}
				</Group>
			)}

			{diff.changed.length > 0 && (
				<Group
					title="Changed"
					hint="Tick the fields to take from the document. Ones you changed yourself start unticked."
					tickAll={{
						ticked: diff.changed.filter((item) => selection.changed.has(item.requestId))
							.length,
						total: diff.changed.length,
						onChange: tickAllChanged,
					}}
				>
					{diff.changed.map((changed) => (
						<ChangedRow
							key={changed.requestId}
							changed={changed}
							collection={collection}
							fields={selection.changed.get(changed.requestId)}
							onChange={(fields) => setChanged(changed.requestId, fields)}
						/>
					))}
				</Group>
			)}

			<p className="text-label text-muted-foreground">
				Applying a change also refreshes that request&rsquo;s response examples from the
				document - the ones a previous import or sync wrote. Examples you saved from a live
				response are never replaced.
			</p>
		</div>
	);
}

/**
 * "Copy for agent" on an operation row (#2047). Beside the row's `<label>`, not
 * inside it, so a copy never reads as a tick. The collection is the one being
 * synced, the one `diff_spec` and `sync_spec` take.
 */
function OperationCopyButton({
	operation,
	collection,
}: {
	operation: SpecOperation;
	collection: Collection;
}) {
	return (
		<CopyForAgentButton
			reference={specOperationReference(operation, collection)}
			label={`Copy ${operationKey(operation)} for agent`}
		/>
	);
}

/** What ticking a changed request takes: every field the user has not edited here. */
function untouchedFields(changed: SpecDiffChanged): ReadonlySet<SpecField> {
	return new Set(
		changed.fields.filter((field) => !field.userTouched).map((field) => field.field)
	);
}

function ChangedRow({
	changed,
	collection,
	fields,
	onChange,
}: {
	changed: SpecDiffChanged;
	collection: Collection;
	/** The ticked fields, or `undefined` when this request is not being applied. */
	fields: ReadonlySet<SpecField> | undefined;
	onChange: (fields: ReadonlySet<SpecField> | null) => void;
}) {
	const applying = fields !== undefined;

	const toggleField = (field: SpecField, on: boolean) => {
		const next = new Set(fields ?? []);
		if (on) next.add(field);
		else next.delete(field);
		onChange(next);
	};

	return (
		<li className="rounded-md border border-rule surface-sunken p-2 space-y-1">
			<div className="flex items-center gap-2">
				<label className="flex min-w-0 flex-1 items-center gap-2">
					<Checkbox
						checked={applying}
						onChange={(e) =>
							onChange(e.target.checked ? untouchedFields(changed) : null)
						}
						aria-label={`Apply changes to ${changed.name}`}
						// `size-target` (issue #1679), not `size-icon`: as for the field-level
						// checkbox below, a bare checkbox is its own hit target. `items-center`,
						// not `items-baseline`, above: a checkbox this size floats above a
						// single-line label at its text baseline instead of sitting level with it.
						className="size-target"
					/>
					<span className="text-xs font-medium">{changed.name}</span>
					<span className="text-label font-mono text-muted-foreground break-all">
						{operationKey(changed.operation)}
					</span>
				</label>
				<OperationCopyButton operation={changed.operation} collection={collection} />
			</div>

			{changed.renamed && (
				<p className="text-label text-muted-foreground">
					Followed by its {changed.matchedBy === "operationId" ? "operationId" : "path"}:
					this request records {operationKey(changed.boundOperation)}, and applying
					records the new identity.
				</p>
			)}

			{changed.previousUnknown && (
				<p className="text-label text-muted-foreground">
					The bound document does not describe this operation, so an edit of yours and a
					change of the document&rsquo;s cannot be told apart here - nothing is ticked for
					you.
				</p>
			)}

			{changed.fields.length > 0 && (
				<ul className="space-y-1">
					{changed.fields.map((field) => (
						<li key={field.field} className="text-label">
							<label className="flex items-center gap-1.5">
								<Checkbox
									checked={fields?.has(field.field) ?? false}
									disabled={!applying}
									onChange={(e) => toggleField(field.field, e.target.checked)}
									aria-label={`Apply ${field.field} to ${changed.name}`}
									// `size-target` (issue #1679), not `size-icon-sm`: a bare
									// checkbox is its own hit target, same as `KeyValueRow`'s.
									// `items-center`, not `items-baseline`, above - see the
									// group checkbox's comment.
									className="size-target"
								/>
								<span className="font-semibold">{field.field}</span>
								{field.userTouched && (
									<span className="text-status-warning-text">
										<AlertTriangle className="mr-1 inline size-icon-sm align-[-1px]" />
										edited here
									</span>
								)}
							</label>
							<span className="block pl-5 text-muted-foreground break-all">
								{field.current || "empty"} &rarr; {field.next || "empty"}
							</span>
						</li>
					))}
				</ul>
			)}
		</li>
	);
}

function Group({
	title,
	hint,
	tickAll,
	children,
}: {
	title: string;
	hint: string;
	/** Given, the group draws a header box ticking every row; see `TickAllCheckbox`. */
	tickAll?: { ticked: number; total: number; onChange: (on: boolean) => void };
	children: React.ReactNode;
}) {
	const hintId = useId();
	return (
		<fieldset className="min-w-0" aria-describedby={hintId}>
			<legend className="text-label font-semibold">{title}</legend>
			<p id={hintId} className="mb-1.5 text-label text-muted-foreground">
				{hint}
			</p>
			{tickAll && <TickAllCheckbox title={title} {...tickAll} />}
			<ul className="space-y-1.5">{children}</ul>
		</fieldset>
	);
}

function CheckRow({
	checked,
	onChange,
	title,
	detail,
	note,
	destructive = false,
	operation,
	collection,
}: {
	checked: boolean;
	onChange: (on: boolean) => void;
	title: string;
	detail: string;
	note?: string;
	/** Ticking deletes a request, so the checkbox's name says so. */
	destructive?: boolean;
	operation: SpecOperation;
	collection: Collection;
}) {
	return (
		<li className="flex items-center gap-2 rounded-md border border-rule surface-sunken p-2">
			<label className="flex min-w-0 flex-1 items-baseline gap-2">
				<Checkbox
					checked={checked}
					onChange={(e) => onChange(e.target.checked)}
					aria-label={`${destructive ? "Delete " : ""}${title} (${detail})`}
					// `size-target` (issue #1679), not `size-icon`: same reason as
					// the field-level checkbox above - a bare checkbox is its own
					// hit target.
					className="size-target"
				/>
				<span className="text-xs font-medium">{title}</span>
				<span className="text-label font-mono text-muted-foreground break-all">
					{detail}
				</span>
				{note && <span className="text-label text-muted-foreground">{note}</span>}
			</label>
			<OperationCopyButton operation={operation} collection={collection} />
		</li>
	);
}
