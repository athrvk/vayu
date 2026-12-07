/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Keep a live stream on every inbox that may notify (#1400). Mounted in `App.tsx`, not in the inbox
 * view, for `useHostSleepRecorder`'s reason: the event this exists for arrives while the user is
 * somewhere else. An inbox tab is mounted only while it is the active tab, so a stream it owned
 * would go the moment the user clicked a request tab on the way out of the window, precisely when
 * the `Notify` toggle is meant to speak. `inbox-watch-service` owns the sockets; this is the
 * standing answer to which inboxes it should hold, recomputed as the list and the toggles change.
 *
 * The inbox list is observed here only while at least one inbox may notify: it polls every
 * `SERVICES_POLL_INTERVAL_MS`, and a root observer that nobody reads is waste (#1150). The pruning
 * of dead ids is bound to the same read: an id belongs to the engine process that minted it, and
 * this is where the engine's answer arrives.
 *
 * It also provides the masker a notification hides a secret variable's value in the path with
 * (#4180): the globals and the active environment, the scope the inbox list row masks against. Only
 * once both have been read: a masker over a read still in flight knows no secret, and the
 * notification would draw the stored path rather than fall back to the method alone.
 */

import { useEffect, useMemo } from "react";
import { useEnvironmentsQuery, useGlobalsQuery, useInboxesQuery } from "@/queries";
import { useInboxNotifyStore } from "@/stores";
import { inboxWatchService } from "@/services/inbox-watch-service";
import { uiSecretMasker } from "@/modules/request-builder/utils/secret-display";
import { useVariableResolver } from "./useVariableResolver";

/** Hand the watch service a masker over the globals and the active environment, once both are read. */
function useCaptureMaskerProvider(): void {
	const { getAllVariables } = useVariableResolver();
	const globalsRead = useGlobalsQuery().data !== undefined;
	const environmentsRead = useEnvironmentsQuery().data !== undefined;
	const variablesRead = globalsRead && environmentsRead;

	useEffect(() => {
		if (!variablesRead) return;
		return inboxWatchService.provideMasker(() => uiSecretMasker(getAllVariables()));
	}, [variablesRead, getAllVariables]);
}

export function useInboxWatchers(): void {
	useCaptureMaskerProvider();
	const enabled = useInboxNotifyStore((s) => s.enabled);
	const retainInboxes = useInboxNotifyStore((s) => s.retainInboxes);
	const anyEnabled = Object.keys(enabled).length > 0;
	const { data: inboxes, isSuccess } = useInboxesQuery({ enabled: anyEnabled });

	// Pruned against an answer the engine actually gave: a failed or unsettled read leaves the map
	// alone, because "no inboxes" and "could not ask" are not the same list (#1388). Here rather
	// than in the inbox view, so it prunes while that tab is closed too (#1400).
	useEffect(() => {
		if (!isSuccess || !inboxes) return;
		retainInboxes(inboxes.map((i) => i.inboxId));
	}, [isSuccess, inboxes, retainInboxes]);

	// Ordered by port, the one stable key an inbox record carries: which inboxes
	// keep their stream when there are more of them than slots must not depend
	// on the engine's map order, which is not stable across polls.
	const watched = useMemo(
		() =>
			(inboxes ?? [])
				.filter((inbox) => inbox.running && enabled[inbox.inboxId] === true)
				.sort((a, b) => a.port - b.port)
				.map((inbox) => inbox.inboxId),
		[inboxes, enabled]
	);
	// The set's contents, not its identity: every poll answers with a new array,
	// and re-running the reconciler on each of them would be a no-op it has to
	// prove rather than one it never starts.
	const watchedKey = watched.join("\n");

	useEffect(() => {
		inboxWatchService.reconcile(watchedKey === "" ? [] : watchedKey.split("\n"));
	}, [watchedKey]);
}
