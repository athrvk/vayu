/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The renderer's one reload (#4221): Reload app on a crashed tab or window, and Reset to defaults.
 * Nothing else calls `window.location.reload()`, because a reload empties the save registry and the
 * entity drafts, which are module state. It flushes first, as a quit does, and asks before it
 * discards an edit that did not land.
 */

import { useSaveStore, type FlushTally } from "@/stores/save-store";

/** What a flush that threw reports: not proof that nothing was lost, so the reload asks. */
const FLUSH_THREW: FlushTally = { saved: 0, failed: 1, pending: 0 };

const landedCleanly = (result: FlushTally): boolean => result.failed === 0 && result.pending === 0;

async function flushPendingSaves(): Promise<FlushTally> {
	try {
		return await useSaveStore.getState().flushAll();
	} catch {
		return FLUSH_THREW;
	}
}

/**
 * Whether an edit that did not land may be discarded. The question is the main process's native
 * dialog, because the window-sized crash fallback has no React tree to draw one in. A question that
 * cannot be asked is a no. Outside Electron there is no bridge and nothing to ask with.
 */
async function mayDiscard(result: FlushTally): Promise<boolean> {
	const confirmReload = window.electronAPI?.confirmReload;
	if (!confirmReload) return true;
	try {
		return await confirmReload(result);
	} catch {
		return false;
	}
}

/**
 * Flush every pending save, ask when one did not land, and reload unless the user keeps working.
 * `beforeReload` runs only once the reload is going ahead, so a refusal leaves everything it would
 * have touched as it was. Resolves whether the reload was started; it never rejects on a flush or
 * a dialog.
 */
export async function reloadApp(beforeReload?: () => void): Promise<boolean> {
	const result = await flushPendingSaves();
	if (!landedCleanly(result) && !(await mayDiscard(result))) return false;
	beforeReload?.();
	window.location.reload();
	return true;
}
