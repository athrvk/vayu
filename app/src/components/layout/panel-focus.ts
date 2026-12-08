/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Where focus goes when a panel closes around it (#4222). A closed panel is not in the DOM, so the
 * element holding focus is removed and Chromium falls to `<body>`: the next F6 restarts at the
 * title bar and a screen reader is left at the document. Every keyboard route that closes a panel
 * (the chords, the palette commands, the context bar's Close button, Escape on an overlaying panel)
 * hands focus to the control that toggles it first, so one rule answers every close.
 */

import { useLayoutStore } from "@/stores";
import { REGION_ATTRIBUTE, type AppRegion } from "./region-focus";
import { focusActiveTab } from "./tab-focus";

/** The panels with a toggle chord. */
export type PanelId = "drawer" | "context" | "bottom";

/** The panels a rail edge toggles; `RailButton` stamps its edge as `data-rail-side`. */
export type RailPanelId = Exclude<PanelId, "bottom">;

const RAIL_SIDE: Record<RailPanelId, "left" | "right"> = { drawer: "left", context: "right" };

/** Marks the Dock's button for the bottom panel, so a close can hand focus back to it. */
export const BOTTOM_PANEL_TOGGLE_ATTRIBUTE = "data-bottom-panel-toggle";

/** The props that mark the toggle, spread onto it: `<Button {...bottomPanelToggleProps()} />`. */
export function bottomPanelToggleProps(): Record<typeof BOTTOM_PANEL_TOGGLE_ATTRIBUTE, ""> {
	return { [BOTTOM_PANEL_TOGGLE_ATTRIBUTE]: "" };
}

const REGION: Record<PanelId, AppRegion> = {
	drawer: "drawer",
	context: "context",
	bottom: "bottom-panel",
};

/** Selects the rail buttons on the edge that toggles `panel`. */
export function railSideSelector(panel: RailPanelId): string {
	return `[data-rail-side="${RAIL_SIDE[panel]}"]`;
}

/**
 * The rail button that toggles `panel`: the lit one, else the rail's roving stop, since the context
 * rail has a button per section and none is "the" opener.
 */
function railButtonFor(panel: RailPanelId): HTMLElement | null {
	const buttons = Array.from(document.querySelectorAll<HTMLElement>(railSideSelector(panel)));
	return (
		buttons.find((b) => b.getAttribute("aria-pressed") === "true") ??
		buttons.find((b) => b.tabIndex === 0) ??
		null
	);
}

function toggleFor(panel: PanelId): HTMLElement | null {
	if (panel === "bottom") {
		return document.querySelector<HTMLElement>(`[${BOTTOM_PANEL_TOGGLE_ATTRIBUTE}]`);
	}
	return railButtonFor(panel);
}

/** To the control that toggles the panel; the active tab if it is not drawn. */
export function returnFocus(panel: PanelId): void {
	const button = toggleFor(panel);
	if (button) button.focus();
	else focusActiveTab();
}

function isOpen(panel: PanelId): boolean {
	const { drawerOpen, contextBarOpen, bottomPanelOpen } = useLayoutStore.getState();
	if (panel === "drawer") return drawerOpen;
	return panel === "context" ? contextBarOpen : bottomPanelOpen;
}

export function setPanelOpen(panel: PanelId, open: boolean): void {
	const { setDrawerOpen, setContextBarOpen, setBottomPanelOpen } = useLayoutStore.getState();
	if (panel === "drawer") setDrawerOpen(open);
	else if (panel === "context") setContextBarOpen(open);
	else setBottomPanelOpen(open);
}

function focusIsInside(panel: PanelId): boolean {
	const active = document.activeElement;
	if (!(active instanceof HTMLElement)) return false;
	return (
		document.querySelector(`[${REGION_ATTRIBUTE}="${REGION[panel]}"]`)?.contains(active) ??
		false
	);
}

/**
 * Close `panel`, first handing focus to its toggle when focus is inside it: the close unmounts the
 * element that holds focus, so the move has to come before it.
 */
export function closePanelKeepingFocus(panel: PanelId): void {
	if (focusIsInside(panel)) returnFocus(panel);
	setPanelOpen(panel, false);
}

/** The keyboard routes' toggle. Opening leaves focus where it is; F6 reaches the panel. */
export function togglePanel(panel: PanelId): void {
	if (isOpen(panel)) closePanelKeepingFocus(panel);
	else setPanelOpen(panel, true);
}
