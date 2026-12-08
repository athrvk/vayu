/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Where focus goes when a side panel closes around it. A closed panel is not in the DOM, so the
 * element holding focus is removed and Chromium falls to `<body>`; the panel hands focus to the
 * control that toggles it first.
 */

import { focusActiveTab } from "./tab-focus";

export type RailPanelId = "drawer" | "context";

/** Which rail edge toggles each panel; `RailButton` stamps it as `data-rail-side`. */
const RAIL_SIDE: Record<RailPanelId, "left" | "right"> = { drawer: "left", context: "right" };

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

/** To the rail button that toggles the panel; the active tab if the rail is not drawn. */
export function returnFocus(panel: RailPanelId): void {
	const button = railButtonFor(panel);
	if (button) button.focus();
	else focusActiveTab();
}
