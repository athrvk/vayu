/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { useEffect, useRef } from "react";
import { useLayoutStore, type DrawerView, type Tab } from "@/stores";

/** The drawer view a tab type belongs with, or null when the type does not move the drawer. */
function drawerViewFor(type: Tab["type"]): DrawerView | null {
	if (type === "variables") return "variables";
	if (type === "settings") return "settings";
	if (type === "collection" || type === "request") return "collections";
	// A run's list is History, so a run tab belongs with it, with the drawer open. Opening a run
	// must not throw the user out of the History list, and revealing History is what keeps them in it.
	if (type === "run") return "history";
	/*
	 * The dashboard deliberately moves nothing, written out rather than left to fall off the end: a
	 * missing branch reads the same as one nobody considered (how the `run` case was a bug), and
	 * invites one added for completeness.
	 *
	 * The dashboard is a detour from a request, not a list item: only the request builder opens it,
	 * when a load test starts, with `entityId: null`, and its back button returns to
	 * `sourceRequestId` rather than closing. The drawer is already on Collections with that request
	 * revealed, where the user came from and where Back sends them; switching to History would
	 * discard that context twice per round trip. A judgement call: a running test does appear in
	 * History (`listRuns` applies no status filter, and the sidebar offers a "Running" filter), so
	 * History would be contrary to the flow, not nonsensical.
	 */
	return null;
}

/**
 * Points the drawer at the view matching the active tab: the collections tree for requests and
 * collections, the variables list, History for a run. Fires when the active tab's type differs
 * from the last type the effect followed, so a same-type switch leaves a drawer the user closed
 * alone (#1863).
 */
export function useDrawerViewSync(
	openTabs: readonly Tab[],
	activeTab: Tab | null,
	activeTabId: string | null
): void {
	const revealDrawerView = useLayoutStore((s) => s.revealDrawerView);
	const openTabsRef = useRef(openTabs);
	const previousActiveIdRef = useRef<string | null>(null);
	// Not the previous render's type: a skipped close must not consume the transition, or the
	// user's next same-type switch would not reveal (#4283).
	const followedTypeRef = useRef<Tab["type"] | null>(null);
	const activeType = activeTab?.type ?? null;
	useEffect(() => {
		openTabsRef.current = openTabs;
	}, [openTabs]);
	useEffect(() => {
		// No tab is a state the effect follows: the next open reveals even if its type matches the
		// tab that was closed last.
		if (activeType === null) {
			followedTypeRef.current = null;
			return;
		}
		/*
		 * The reveal follows navigation, not a close's replacement: when the tab that was active is
		 * gone, `closeTabs` picked this one, and the drawer stays on the list the user is working in
		 * (a list that deletes the open entity would otherwise unmount under its own focus plan).
		 * Every user activation leaves the previous tab open, so it still reveals.
		 */
		const previousId = previousActiveIdRef.current;
		if (previousId !== null && !openTabsRef.current.some((t) => t.id === previousId)) return;
		if (activeType === followedTypeRef.current) return;
		followedTypeRef.current = activeType;
		const view = drawerViewFor(activeType);
		if (view !== null) revealDrawerView(view);
	}, [activeType, activeTabId, revealDrawerView]);
	useEffect(() => {
		// Declared after the reveal effect: that one reads the id this commit replaces.
		previousActiveIdRef.current = activeTabId;
	}, [activeTabId]);
}
