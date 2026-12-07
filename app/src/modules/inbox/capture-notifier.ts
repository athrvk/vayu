/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Telling the user a webhook arrived while they were elsewhere (#1388).
 *
 * Every other system notification is terminal and rare (a run ends once, an update lands once, a
 * sign-in completes once). A capture's rate is the source's, and a retrying source can deliver
 * hundreds a minute, so this is the one event with two gates and a window:
 *
 * - The global opt-in, which `systemNotify.post` reads for every kind.
 * - This inbox's own toggle, read here, off by default even when the global one is on, so the
 *   setting turned on for run results cannot make a busy inbox loud.
 * - A coalescing window, so a burst is one notification saying how many arrived.
 *
 * The window is trailing, not leading, which is why `createThrottledBatcher` has the option:
 * posting the first capture at once and the rest on the timer would post twice for one burst, and
 * the issue allows one. A lone capture is announced a window late, immaterial for a reader who is
 * by definition in another application, and the price of "twenty captures produce one notification
 * saying twenty".
 *
 * The window is not a setting: it is a property of what an OS notification is for, not of this
 * user's webhook source, and #1358's rule is that the shared notification settings say nothing
 * about the inbox.
 *
 * The body names the latest capture's path with each secret variable's value as `••••` (#4180): a
 * notification shows on the lock screen and in a screen share. The masker is asked for at the post,
 * not when the notifier is made, so a variable marked secret while the inbox is watched is hidden;
 * with none to be had the body names the method alone, never the stored path.
 */

import { createThrottledBatcher, type ThrottledBatcher } from "@/services/throttled-batcher";
import { NOTIFY_KINDS, systemNotify } from "@/services/notify";
import { inboxNotifiesOnCapture } from "@/stores";
import { pluralize } from "@/modules/dashboard/utils/format";
import type { SecretMasker } from "@/modules/request-builder/utils/secret-display";
import type { InboxCapture } from "@/types";
import { maskCaptureText } from "./utils";

/**
 * How long one inbox's captures are gathered before a notification posts. Ten seconds because the
 * reader is in another window, so the delay costs nothing, and a shorter window would split an
 * ordinary retry storm across several notifications, the noise the per-inbox toggle exists to
 * prevent.
 */
export const INBOX_CAPTURE_NOTIFY_WINDOW_MS = 10_000;

/** Gathers one inbox's captures and posts at most one notification per window. */
export interface CaptureNotifier {
	/** A capture arrived. Ignored unless this inbox's toggle is on. */
	record(capture: InboxCapture): void;
	/** Drop what is buffered and its pending post - the stream is over. */
	dispose(): void;
}

/** The secret variables in scope now, or `undefined` while their values cannot be read. */
export type CaptureMaskerSource = () => SecretMasker | undefined;

/** What one window of captures is announced as, its path masked by @p masker. */
export function captureNotification(
	batch: readonly InboxCapture[],
	masker: SecretMasker | undefined
): {
	title: string;
	body: string;
} {
	// The most recent capture, as the issue asks: a body naming the first of
	// twenty describes the moment the window opened, not the inbox's state now.
	const latest = batch[batch.length - 1];
	const where = masker
		? `${latest.method} ${maskCaptureText(masker, latest.path)}`
		: latest.method;
	if (batch.length === 1) {
		return { title: "Inbox received a request", body: where };
	}
	return {
		title: `Inbox received ${batch.length} ${pluralize(batch.length, "request")}`,
		body: `${batch.length} ${pluralize(batch.length, "request")} captured - latest ${where}`,
	};
}

/**
 * Watch one inbox. Per inbox, not one notifier for all: the window limits how often *this* inbox
 * may interrupt, and a shared one would let a chatty inbox spend the quiet one's turn.
 */
export function createCaptureNotifier(
	inboxId: string,
	maskerNow: CaptureMaskerSource
): CaptureNotifier {
	const batcher: ThrottledBatcher<InboxCapture> = createThrottledBatcher<InboxCapture>(
		(batch) => {
			// Again at the post, not only at the capture: a toggle turned off
			// during the window silences the burst it was turned off for.
			if (!inboxNotifiesOnCapture(inboxId)) return;
			const { title, body } = captureNotification(batch, maskerNow());
			systemNotify.post({
				kind: NOTIFY_KINDS.inboxCaptured,
				title,
				body,
				// The inbox tab is where the capture landed, and it is the tab
				// that retargets, so a click lands on this inbox even when
				// another one is on screen.
				target: { view: "inbox", inboxId },
			});
		},
		{ leading: false, intervalMs: INBOX_CAPTURE_NOTIFY_WINDOW_MS }
	);

	return {
		record(capture: InboxCapture): void {
			// Read at the capture, not at subscribe time: captures recorded
			// while the toggle was off are not announced by turning it on.
			if (!inboxNotifiesOnCapture(inboxId)) return;
			batcher.push(capture);
		},
		dispose(): void {
			// Discarded, not flushed. A stream ends because the user switched inbox, closed the tab
			// or quit (all in a focused window, where a notification is suppressed anyway), or
			// because the toggle went off, the engine stopped the inbox or the stream cap evicted
			// it, none of which leaves an inbox to announce a capture for.
			batcher.discard();
		},
	};
}
