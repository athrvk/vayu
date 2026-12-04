/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The webhook inbox tab (#480): starts an engine-hosted listener, hands over its URL and shows what
 * arrives, live, so testing the receiving half of a webhook needs no webhook.site or ngrok tunnel.
 *
 * One tab, not one per inbox: an inbox is engine-process state with no id worth restoring into a
 * tab, and the engine allows one live stream per inbox (each holds a pool thread), so watching
 * several at once would spend threads on lists nobody reads.
 *
 * The tab names *which* inbox it shows (#554) by its own `entityId`, written by whoever opens it (a
 * drawer row, or the switcher in this header) and never mirrored into local state: two records of
 * one selection is how the drawer came to open a tab on a different inbox than the row clicked.
 */

import { useId, useState } from "react";
import {
	Check,
	Copy,
	Eraser,
	Inbox as InboxIcon,
	Play,
	RotateCw,
	Square,
	Trash2,
} from "lucide-react";
import {
	Badge,
	Button,
	DeleteConfirmDialog,
	DisabledHint,
	IconSwap,
	HeadingSection,
	Label,
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
	Switch,
	Tooltip,
	TooltipContent,
	TooltipTrigger,
	TooltipValue,
	ICON_MOTION,
	TooltipIconButton,
} from "@/components/ui";
import {
	Callout,
	EmptyState,
	ErrorState,
	ListSkeleton,
	MethodBadge,
	NonLoopbackBadge,
	TruncatedText,
} from "@/components/shared";
import {
	useClearInboxCapturesMutation,
	useInboxCapturesQuery,
	useInboxesQuery,
	useLoadMoreInboxCapturesMutation,
	useStartInboxMutation,
	useStopInboxMutation,
	useUpdateInboxResponseMutation,
} from "@/queries";
import { useInboxNotifyStore, useTabsStore, useToastStore } from "@/stores";
import { useEngineServing } from "@/modules/services/useRunningServices";
import { useCopy } from "@/hooks";
import { TimeValue } from "@/components/shared/TimeValue";
import { cn } from "@/lib/utils";
import { inboxReference } from "@/lib/agent-reference";
import { describeOriginPolicy } from "@/lib/allowed-origins";
import { shownService } from "@/lib/shown-service";
import { truncateUrl } from "@/lib/truncate-url";
import { pickByCount } from "@/modules/dashboard/utils/format";
import { SentRequestScope } from "@/modules/request-builder/context";
import { useSentRequestMasker } from "@/modules/request-builder/hooks/useSentRequestMasker";
import type { SecretMasker } from "@/modules/request-builder/utils/secret-display";
import type { Inbox, InboxCannedResponse, InboxCapture } from "@/types";
import { CannedResponseControls } from "./CannedResponseControls";
import { CaptureDetail } from "./CaptureDetail";
import { DeleteInboxDialog } from "./DeleteInboxDialog";
import { InboxStartOptions } from "./InboxStartOptions";
import { capturesAtRisk, useInboxDeletion } from "./useInboxDeletion";
import { useInboxLive } from "./useInboxLive";
import { cannedResponseKey, maskCaptureText } from "./utils";

/**
 * The per-inbox half of capture notifications (#1388). Here, not in the Notifications settings
 * panel, because it is a property of one inbox, like its canned response: the panel's opt-in
 * governs the events that happen once, and this whether *this* listener may speak for them. Both
 * must be on, so the hint names the other: a toggle that does nothing because of a setting on
 * another screen is worse than no toggle.
 */
function NotifyOnCaptureToggle({ inboxId }: { inboxId: string }) {
	const switchId = useId();
	const enabled = useInboxNotifyStore((s) => s.enabled[inboxId] === true);
	const setEnabled = useInboxNotifyStore((s) => s.setEnabled);
	return (
		<div className="flex items-center gap-2">
			<Label htmlFor={switchId} className="text-xs text-muted-foreground">
				Notify
			</Label>
			{/*
			 * `Switch` and `Label` composed directly, as `OAuth2Form` and `RunCollectionDialog` do
			 * for a control in a line of other controls: `ToggleRow` is the settings *row* (a
			 * full-width `justify-between` box with a description slot and the settings search's
			 * `data-setting-row` marker), none of which belongs in a header strip.
			 *
			 * Radix renders a button, which the visible label associates with but does not name, so
			 * the switch carries its own name, the reason `ToggleRow` carries both.
			 */}
			<Switch
				id={switchId}
				checked={enabled}
				onCheckedChange={(on) => setEnabled(inboxId, on)}
				aria-label="Notify on capture"
				title="Notify through the system when this inbox captures a request while Vayu is in the background. Needs system notifications on in Settings."
				className="shrink-0"
			/>
		</div>
	);
}

interface CaptureRowProps {
	capture: InboxCapture;
	selected: boolean;
	onSelect: () => void;
	masker: SecretMasker | undefined;
}

/**
 * Characters of a capture's path the row shows: what fits the `w-72` list beside
 * the method and time at compact density. `truncateUrl` keeps the tail, which
 * CSS `truncate` (the net under this) would cut and which tells captures apart.
 */
const CAPTURE_PATH_CHARS = 11;

/**
 * A row draws a secret variable's value as `••••` in the path and the query, as the detail pane
 * does (#4016). The path is masked before it is truncated and before the tooltip's equality test,
 * so a value is never half-cut into a spelling the masker would miss.
 */
function CaptureRow({ capture, selected, onSelect, masker }: CaptureRowProps) {
	const path = maskCaptureText(masker, capture.path);
	const query = maskCaptureText(masker, capture.query);
	const shownPath = truncateUrl(path, CAPTURE_PATH_CHARS);
	const row = (
		<button
			type="button"
			onClick={onSelect}
			aria-current={selected}
			className={cn(
				"flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors",
				selected ? "bg-accent text-accent-foreground" : "hover:bg-muted/50"
			)}
		>
			<span className="flex w-full items-center gap-2">
				<MethodBadge method={capture.method} variant="text" size="sm" className="w-[5ch]" />
				<span className="truncate font-mono text-xs">{shownPath}</span>
				<span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
					<TimeValue value={capture.receivedAt} style="time" />
				</span>
			</span>
			{/* The truncation marker belongs here as well as in the detail pane:
			    scanning the list for the payload that broke something, a row
			    reading "8 MB" is a row whose body is a prefix, and nothing said
			    so until it was opened (issue #556). */}
			<span className="text-xs text-muted-foreground">
				{capture.bodyBytes} bytes{capture.bodyTruncated ? " (truncated)" : ""}
				{query ? ` · ?${query}` : ""}
			</span>
		</button>
	);
	if (shownPath === path) return row;

	// The row is the trigger, so focus reveals the path as well as hover: a native
	// `title` never shows on focus (#3492).
	return (
		<Tooltip>
			<TooltipTrigger asChild>{row}</TooltipTrigger>
			<TooltipContent side="right">
				<TooltipValue className="font-mono">{path}</TooltipValue>
			</TooltipContent>
		</Tooltip>
	);
}

interface CaptureRowsProps {
	captures: InboxCapture[];
	selectedId: number | undefined;
	onSelect: (captureId: number) => void;
}

/** The list's rows under one masker, built here once rather than per row. */
function CaptureRows({ captures, selectedId, onSelect }: CaptureRowsProps) {
	const masker = useSentRequestMasker();
	return captures.map((capture) => (
		<CaptureRow
			key={capture.id}
			capture={capture}
			selected={selectedId === capture.id}
			onSelect={() => onSelect(capture.id)}
			masker={masker}
		/>
	));
}

/**
 * The Clear confirmation's wording. @p listed is what the loaded page holds;
 * when it is short of @p total the sentence says so, because "All 50" over an
 * inbox of 120 understates the loss by exactly the part the user cannot see.
 */
function clearDescription(total: number, listed: number): string {
	// Zero is unreachable: Clear is disabled while there is nothing to clear.
	const consequence =
		listed < total
			? `All ${total} recorded requests, including the ones not shown here, are removed.`
			: pickByCount(total, {
					one: "The one recorded request in this inbox is removed.",
					other: `All ${total} recorded requests in this inbox are removed.`,
				});
	return `${consequence} This can't be undone.`;
}

/**
 * The tab's half of inbox deletion (#553), its own component so the hook is never called for an
 * inbox that does not exist (`InboxView` returns its empty state first). It passes the capture
 * total it already has, which the record's polled count can lag by up to a services poll.
 */
function DeleteInboxButton({ inbox, listedTotal }: { inbox: Inbox; listedTotal: number }) {
	const deletion = useInboxDeletion(inbox, listedTotal);
	return (
		<>
			<Button
				variant="outline"
				size="sm"
				onClick={deletion.requestDelete}
				disabled={deletion.isDeleting}
			>
				<Trash2 className="size-icon-sm" aria-hidden="true" />
				Delete
			</Button>
			<DeleteInboxDialog deletion={deletion} />
		</>
	);
}

export default function InboxView() {
	const showToast = useToastStore((s) => s.showToast);
	const { copy } = useCopy();
	// A second instance: the URL button swaps its glyph and the text button beside
	// it toasts, and each needs its own `copied` so one copy never checks the other.
	const { copy: copyUrl, copied: urlCopied } = useCopy({ feedback: "icon" });
	const openTabs = useTabsStore((s) => s.openTabs);
	const activeTabId = useTabsStore((s) => s.activeTabId);
	const openTab = useTabsStore((s) => s.openTab);
	const { data: inboxes = [], isError, error, refetch } = useInboxesQuery();
	// Which capture, and of which inbox: ids are per-inbox, so a bare number
	// carried across a switch can select a row in the inbox switched *to*.
	const [selection, setSelection] = useState<{ inboxId: string; captureId: number } | null>(null);
	// Clearing wipes every capture the inbox has recorded - as permanent as
	// deleting the inbox itself, so it goes through the same confirmation
	// rather than firing on the first click (issue #1689).
	const [confirmClearOpen, setConfirmClearOpen] = useState(false);

	// The notify map is pruned against the engine's list by `useInboxWatchers`,
	// at the app level: an id is dead once the engine that minted it exits, and
	// pruning here meant pruning only while this tab was open (#1400).

	const startInbox = useStartInboxMutation();
	const stopInbox = useStopInboxMutation();
	const updateResponse = useUpdateInboxResponseMutation();
	const clearCaptures = useClearInboxCapturesMutation();

	// The tab is the address (see the file comment): this reads it, and `show`
	// below is the only writer, so the drawer and the switcher change the same
	// thing.
	const activeTab = openTabs.find((t) => t.id === activeTabId);
	const addressedInboxId = activeTab?.type === "inbox" ? activeTab.entityId : null;
	const show = (inboxId: string) => openTab({ type: "inbox", entityId: inboxId });

	// The engine lists inboxes in map order, unstable across polls, so the switcher and the
	// fallback below order by port: a record carries no creation stamp and does not gain one
	// (#555), and port is its stable key.
	const ordered = [...inboxes].sort((a, b) => a.port - b.port);

	// Derived, not synced into state: the engine is the list of inboxes, and an address it no
	// longer has falls back to its first. An effect writing the fallback into the tab would say the
	// same a render later, and be wrong for that render.
	const inbox: Inbox | null = shownService(inboxes, (i) => i.inboxId === addressedInboxId);

	const capturesQuery = useInboxCapturesQuery(inbox?.inboxId ?? null);
	// `captures` defaults to `[]`, so an in-flight fetch is indistinguishable
	// from an empty inbox by length alone (#1928); this is the one place that
	// tells them apart.
	const capturesLoading = capturesQuery.isLoading;
	const captures = capturesQuery.data?.data ?? [];
	const capturesTotal = capturesQuery.data?.pagination.total ?? 0;
	const hasMoreCaptures = capturesQuery.data?.pagination.hasMore === true;
	const loadMore = useLoadMoreInboxCapturesMutation();
	// The record outlives the engine process that held its listener, so the
	// cached flag alone reads Running after a crash (#3506); the same gate the
	// services drawer puts on its rows.
	const serving = useEngineServing();
	const running = inbox?.running === true && serving;
	const live = useInboxLive(inbox?.inboxId ?? null, running);

	const selectedCaptureId =
		selection !== null && selection.inboxId === inbox?.inboxId ? selection.captureId : null;
	const selectedCapture = captures.find((c) => c.id === selectedCaptureId) ?? captures[0] ?? null;

	if (isError) {
		return (
			<ErrorState
				title="Couldn't load the inboxes"
				detail={error instanceof Error ? error.message : undefined}
				onRetry={() => void refetch()}
			/>
		);
	}

	/**
	 * One error discipline for the whole inbox lifecycle (#555, item 7): start, update, delete and
	 * both stops and Clear toast their failure, so a refused stop never leaves a button that
	 * visibly did nothing and no reason anywhere.
	 */
	const reportFailure = (fallback: string) => (mutationError: unknown) =>
		showToast(
			mutationError instanceof Error ? `${fallback} - ${mutationError.message}` : fallback,
			"error"
		);

	const onStarted = (started: Inbox) => show(started.inboxId);

	const start = () => {
		startInbox.mutate(
			{},
			{
				onSuccess: onStarted,
				onError: reportFailure("Couldn't start the inbox"),
			}
		);
	};

	const loadMoreCaptures = () => {
		if (!inbox) return;
		loadMore.mutate(
			// The offset is what is on screen: the stream has prepended everything
			// recorded since the last fetch, so the next unseen capture sits at
			// exactly this index (see the mutation's own note).
			{ inboxId: inbox.inboxId, offset: captures.length },
			{ onError: reportFailure("Couldn't load more captures") }
		);
	};

	// A rejection is how `CannedResponseControls` learns the apply failed - it
	// reports through the save store (`persist`'s `reportFailed`), which
	// replaced this call's own toast (issue #1450).
	const applyResponse = (response: Partial<InboxCannedResponse>): Promise<void> =>
		inbox
			? updateResponse.mutateAsync({ inboxId: inbox.inboxId, response }).then(() => undefined)
			: Promise.resolve();

	if (!inbox) {
		return (
			<EmptyState
				icon={InboxIcon}
				title="No inbox running."
				description="Start one to get a local URL that records every request sent to it - no tunnel, no third party."
				action={
					<div className="flex items-center gap-1">
						<Button onClick={start} disabled={startInbox.isPending}>
							<Play
								className="size-icon"
								aria-hidden="true"
								data-icon-motion={ICON_MOTION.scale}
							/>
							Start inbox
						</Button>
						<InboxStartOptions onStarted={onStarted} disabled={startInbox.isPending} />
					</div>
				}
			/>
		);
	}

	// What Clear destroys is the whole ring, not the loaded page (issue #1913);
	// the same count Delete confirms with.
	const clearableCount = capturesAtRisk(inbox, capturesTotal);

	return (
		<div className="flex h-full min-h-0 flex-col">
			<header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
				<InboxIcon className="size-icon text-muted-foreground" aria-hidden="true" />
				{/* The tab's `h1` is the address, the inbox's identity; the hidden
				    prefix says what it is the address of (#3498). */}
				<h1>
					<span className="sr-only">Webhook inbox </span>
					<code className="font-mono text-xs">{inbox.url}</code>
				</h1>
				<TooltipIconButton
					size="sm"
					label="Copy inbox URL"
					onClick={() => void copyUrl(inbox.url, "Inbox URL")}
					icon={
						<IconSwap
							state={urlCopied ? "copied" : "copy"}
							icons={{
								copy: <Copy className="size-icon-sm" aria-hidden="true" />,
								copied: (
									<Check
										className="size-icon-sm text-status-success-text"
										aria-hidden="true"
									/>
								),
							}}
						/>
					}
				/>
				<Button
					variant="ghost"
					size="sm"
					className="h-control-sm gap-1.5 px-2 text-xs"
					onClick={() => void copy(inboxReference(inbox), "Reference")}
				>
					<Copy className="size-icon-sm" aria-hidden="true" />
					Copy for agent
				</Button>

				{!inbox.loopback && <NonLoopbackBadge bind={inbox.bind} />}
				<Badge variant="outline">
					{running ? (live.watching ? "Live" : "Running") : "Stopped"}
				</Badge>
				{/* Always said, the default included: "Any" is the answer to whether
				    a page in the browser can read this, which an absent line would
				    leave the reader to infer (#2367). */}
				<TruncatedText className="max-w-xs text-xs text-muted-foreground">
					{describeOriginPolicy(inbox.allowedOrigins)}
				</TruncatedText>
				<NotifyOnCaptureToggle inboxId={inbox.inboxId} />

				{/* The tab's multi-inbox story, which it never had: with several
				    listeners running, this is the only way to reach one of them
				    without going back through the drawer. Absent for a single
				    inbox, where a switcher with one entry is just a control that
				    does nothing. */}
				{inboxes.length > 1 && (
					<Select value={inbox.inboxId} onValueChange={show}>
						<SelectTrigger
							className="h-control-sm w-auto gap-1 text-xs"
							aria-label="Inbox"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{ordered.map((option) => (
								<SelectItem key={option.inboxId} value={option.inboxId}>
									{`Port ${option.port}${option.running && serving ? "" : " (stopped)"}`}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				)}

				<div className="ml-auto flex items-center gap-2">
					{/* Eraser, not the bin: Delete sits beside it and takes the
					    whole inbox, and two adjacent destructive controls sharing one
					    icon is how a listener gets deleted by someone meaning to empty
					    the list. */}
					{/* The empty case is the one a user meets: an inbox that has
					    just been cleared, or one that has not been hit yet, looks
					    exactly like a Clear that is broken (issue #1690). The hint
					    explains the state the button is in; the dialog below confirms
					    the click when it is not in it. */}
					<DisabledHint
						reason={
							clearCaptures.isPending
								? "Clearing the captures"
								: capturesLoading
									? "Loading the captures"
									: clearableCount === 0 && "No captures to clear"
						}
					>
						<Button
							variant="outline"
							size="sm"
							onClick={() => setConfirmClearOpen(true)}
							disabled={
								clearCaptures.isPending || capturesLoading || clearableCount === 0
							}
						>
							<Eraser className="size-icon-sm" aria-hidden="true" />
							Clear
						</Button>
					</DisabledHint>
					{running ? (
						<Button
							variant="outline"
							size="sm"
							onClick={() =>
								stopInbox.mutate(inbox.inboxId, {
									onError: reportFailure("Couldn't stop the inbox"),
								})
							}
							disabled={stopInbox.isPending}
						>
							<Square className="size-icon-sm" aria-hidden="true" />
							Stop
						</Button>
					) : (
						<>
							<Button size="sm" onClick={start} disabled={startInbox.isPending}>
								<Play
									className="size-icon-sm"
									aria-hidden="true"
									data-icon-motion={ICON_MOTION.scale}
								/>
								Start new
							</Button>
							<InboxStartOptions
								onStarted={onStarted}
								disabled={startInbox.isPending}
							/>
						</>
					)}
					{/* Last, and the only control here that ends the record rather than
					    the listener. Before it, a stopped inbox could only be left
					    behind (issue #553). */}
					<DeleteInboxButton inbox={inbox} listedTotal={capturesTotal} />
				</div>
			</header>

			<DeleteConfirmDialog
				open={confirmClearOpen}
				onOpenChange={setConfirmClearOpen}
				title="Clear captures?"
				description={clearDescription(clearableCount, captures.length)}
				confirmLabel="Clear"
				onConfirm={() =>
					clearCaptures.mutate(inbox.inboxId, {
						onSuccess: () => setConfirmClearOpen(false),
						onError: (error) => {
							setConfirmClearOpen(false);
							reportFailure("Couldn't clear the captures")(error);
						},
					})
				}
				isDeleting={clearCaptures.isPending}
			/>

			{/* Keyed on what the engine is serving, so a change made elsewhere
			    re-seeds the drafts by remount rather than by an effect. */}
			<CannedResponseControls
				key={cannedResponseKey(inbox.inboxId, inbox.response)}
				response={inbox.response}
				pending={updateResponse.isPending}
				stopped={!running}
				onApply={applyResponse}
			/>

			{/*
			 * The stream stopped, not the listener: the inbox still records, this list has only
			 * stopped hearing about it. The badge alone would read "Running" forever, like an inbox
			 * nothing sends to (#506).
			 */}
			{live.stopped && (
				<div className="px-3 pt-2">
					<Callout
						severity="warning"
						title="Live updates stopped"
						action={
							<Button variant="outline" size="sm" onClick={live.resume}>
								<RotateCw className="size-icon-sm" aria-hidden="true" />
								Resume
							</Button>
						}
					>
						the reconnects were refused. Captures are still being recorded and this list
						will catch up on the ones it missed.
					</Callout>
				</div>
			)}

			{/* The list and the detail pane mask a secret variable's value against the globals and
			    the active environment: a capture names no collection (#4016). */}
			<SentRequestScope collectionId={undefined}>
				<div className="flex min-h-0 flex-1">
					<aside className="flex w-72 min-h-0 shrink-0 flex-col border-r border-border">
						<div className="flex items-center justify-between px-3 py-2">
							<span className="text-xs font-medium text-muted-foreground">
								Captured
							</span>
							<Badge variant="outline">{capturesLoading ? "-" : capturesTotal}</Badge>
						</div>
						{/* What the list is showing against what the inbox holds. The
					    surface fetched one page and said nothing about the rest, so
					    an inbox at its retention ceiling showed the newest 50 and
					    read as an inbox that had received 50 (issue #556). */}
						{captures.length < capturesTotal && (
							<p className="px-3 pb-1 text-xs text-muted-foreground">
								Showing {captures.length} of {capturesTotal}
							</p>
						)}
						<div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
							{capturesLoading ? (
								<ListSkeleton rows={4} leading={false} badge />
							) : captures.length === 0 ? (
								<EmptyState
									variant="inline"
									title="No captures yet. Point a webhook at the URL above."
								/>
							) : (
								<>
									<CaptureRows
										captures={captures}
										selectedId={selectedCapture?.id}
										onSelect={(captureId) =>
											setSelection({ inboxId: inbox.inboxId, captureId })
										}
									/>
									{hasMoreCaptures && (
										<Button
											variant="ghost"
											size="sm"
											className="mt-1 w-full"
											onClick={loadMoreCaptures}
											disabled={loadMore.isPending}
										>
											{loadMore.isPending ? "Loading…" : "Load more"}
										</Button>
									)}
								</>
							)}
						</div>
					</aside>

					<div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
						<HeadingSection>
							<CaptureDetail capture={selectedCapture} inboxUrl={inbox.url} />
						</HeadingSection>
					</div>
				</div>
			</SentRequestScope>
		</div>
	);
}
