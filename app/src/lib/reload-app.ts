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

/**
 * How long a reload waits for the flush: the quit's ceiling (`FLUSH_TIMEOUT_MS` in
 * `electron/save-flush.ts`), mirrored because the renderer and the main process import neither
 * each other; `electron/reload-app.parity.test.ts` holds the two equal. No save call sets a request
 * timeout, so without a bound a save against a stopped engine holds the reload for the HTTP
 * client's 30 s default (`DEFAULT_REQUEST_TIMEOUT_MS`).
 */
export const RELOAD_FLUSH_TIMEOUT_MS = 2000;

/** What a flush that threw reports: not proof that nothing was lost, so the reload asks. */
const FLUSH_THREW: FlushTally = { saved: 0, failed: 1, pending: 0 };

/** What a flush still running at the bound reports: an edit that has not landed, so the reload asks. */
const FLUSH_UNSETTLED: FlushTally = { saved: 0, failed: 0, pending: 1 };

const landedCleanly = (result: FlushTally): boolean => result.failed === 0 && result.pending === 0;

async function flushAll(): Promise<FlushTally> {
	try {
		return await useSaveStore.getState().flushAll();
	} catch {
		return FLUSH_THREW;
	}
}

/** The flush's tally, or `FLUSH_UNSETTLED` when it has not settled within the bound. */
function flushPendingSaves(): Promise<FlushTally> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const bound = new Promise<FlushTally>((resolve) => {
		timer = setTimeout(() => resolve(FLUSH_UNSETTLED), RELOAD_FLUSH_TIMEOUT_MS);
	});
	return Promise.race([flushAll(), bound]).finally(() => clearTimeout(timer));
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
 * Flush every pending save (for at most `RELOAD_FLUSH_TIMEOUT_MS`), ask when one did not land or
 * has not answered, and reload unless the user keeps working.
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
