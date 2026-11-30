/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/** How much of a list is ticked: none of it, some of it (the header reads mixed), or all of it. */
export type TickState = "none" | "some" | "all";

export function tickState(ticked: number, total: number): TickState {
	if (ticked === 0) return "none";
	return ticked === total ? "all" : "some";
}
