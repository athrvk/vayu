/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The question a renderer reload asks before it discards a save that did not land (#4221).
 *
 * A quit or a window close is driven by main, which asks the renderer to flush (`quit-flow.ts`). A
 * reload is the renderer's own act, so it flushes itself and sends only the result. The question
 * stays here, in a native dialog, because the window-sized crash fallback has no React tree to draw
 * one in. The wording is the quit's, with the reload's verb (`buildFlushFailurePrompt`).
 *
 * Kept out of main.ts so it can be tested: main.ts creates windows and starts the engine at import
 * time, which no unit test can do.
 */

import {
	buildFlushFailurePrompt,
	flushNeedsConfirmation,
	parseFlushResult,
	type FlushFailurePrompt,
} from "./save-flush.js";

/** The renderer sends its `FlushResult` here and is answered whether to go ahead and reload. */
export const CONFIRM_RELOAD_CHANNEL = "app:confirm-reload";

export interface ReloadConfirmDeps {
	/** Put the loss question in front of the user; true is "reload anyway". */
	ask: (prompt: FlushFailurePrompt) => Promise<boolean>;
	/** Where a question that could not be asked is reported. */
	log: (msg: string, fields?: Record<string, unknown>) => void;
}

/**
 * Whether the reload may go ahead for what the flush reported. A clean flush answers true without
 * asking; a report main cannot read is asked about, as a flush that never answered is. A question
 * that cannot be asked is a no, since keeping the window is the answer that discards nothing.
 */
export function createReloadConfirmation(
	deps: ReloadConfirmDeps
): (raw: unknown) => Promise<boolean> {
	return async (raw) => {
		const result = parseFlushResult(raw);
		if (!flushNeedsConfirmation(result)) return true;
		try {
			return await deps.ask(buildFlushFailurePrompt("reload", result));
		} catch (error) {
			deps.log("reload-confirm: could not ask about a flush that did not land", {
				error: String(error),
			});
			return false;
		}
	};
}

/** The slice of `ipcMain` this registers on. */
export interface IpcHandleLike {
	handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): unknown;
}

export function registerReloadConfirmIpc(ipc: IpcHandleLike, deps: ReloadConfirmDeps): void {
	const confirm = createReloadConfirmation(deps);
	ipc.handle(CONFIRM_RELOAD_CHANNEL, (_event, raw) => confirm(raw));
}
