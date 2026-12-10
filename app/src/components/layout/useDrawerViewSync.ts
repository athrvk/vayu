/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { useEffect, useRef } from "react";
import { useLayoutStore, type Tab } from "@/stores";

/**
 * Points the drawer at the view matching the active tab: the collections tree for requests and
 * collections, the variables list, History for a run. Fires on a change of tab type only.
 */
export function useDrawerViewSync(
	openTabs: readonly Tab[],
	activeTab: Tab | null,
	activeTabId: string | null
): void {
	const revealDrawerView = useLayoutStore((s) => s.revealDrawerView);
	// Auto-open the matching drawer view when navigating to a tab whose entity
	// lives in a drawer (collections tree for requests/collections, variables list).
	const openTabsRef = useRef(openTabs);
	const previousActiveIdRef = useRef<string | null>(null);
	useEffect(() => {
		openTabsRef.current = openTabs;
	}, [openTabs]);
	useEffect(() => {
		/*
		 * The reveal follows navigation, not a close's replacement: when the tab that was active is
		 * gone, `closeTabs` picked this one, and the drawer stays on the list the user is working in
		 * (a list that deletes the open entity would otherwise unmount under its own focus plan).
		 * Every user activation leaves the previous tab open, so it still reveals.
		 */
		const previousId = previousActiveIdRef.current;
		if (previousId !== null && !openTabsRef.current.some((t) => t.id === previousId)) return;
		if (activeTab?.type === "variables") {
			revealDrawerView("variables");
		} else if (activeTab?.type === "settings") {
			revealDrawerView("settings");
		} else if (activeTab?.type === "collection" || activeTab?.type === "request") {
			revealDrawerView("collections");
		} else if (activeTab?.type === "run") {
			/*
			 * A run's list is History, so a run tab belongs with it, with the drawer open. Opening
			 * a run must not throw the user out of the History list, and revealing History is what
			 * keeps them in it.
			 */
			revealDrawerView("history");
		} else if (activeTab?.type === "dashboard") {
			/*
			 * Deliberately nothing, written out rather than left to fall off the end: a missing
			 * branch reads the same as one nobody considered (how the `run` case was a bug), and
			 * invites one added for completeness.
			 *
			 * The dashboard is a detour from a request, not a list item: only the request builder
			 * opens it, when a load test starts, with `entityId: null`, and its back button returns
			 * to `sourceRequestId` rather than closing. The drawer is already on Collections with
			 * that request revealed, where the user came from and where Back sends them; switching
			 * to History would discard that context twice per round trip. A judgement call: a
			 * running test does appear in History (`listRuns` applies no status filter, and the
			 * sidebar offers a "Running" filter), so History would be contrary to the flow, not
			 * nonsensical.
			 */
		}
	}, [activeTab?.type, revealDrawerView]);
	useEffect(() => {
		// Declared after the reveal effect: that one reads the id this commit replaces.
		previousActiveIdRef.current = activeTabId;
	}, [activeTabId]);
}
