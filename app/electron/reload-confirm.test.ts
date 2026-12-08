/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The question a renderer reload asks main (#4221), driven through a fake dialog and a fake
 * `ipcMain`, and the preload's side of the same channel.
 *
 * Mutation checks: answer `true` before `flushNeedsConfirmation` and the failed and pending cases
 * redden; return the dialog's answer on a rejection and the unaskable case reddens; ask without
 * `parseFlushResult` and the unreadable-report case reddens.
 */

import { readFileSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";
import { runPreload } from "./preload.testkit";
import {
	CONFIRM_RELOAD_CHANNEL,
	createReloadConfirmation,
	registerReloadConfirmIpc,
	type IpcHandleLike,
} from "./reload-confirm";
import { buildFlushFailurePrompt, type FlushFailurePrompt, type FlushResult } from "./save-flush";

function confirmation(answer: (prompt: FlushFailurePrompt) => Promise<boolean>) {
	const ask = vi.fn(answer);
	const log = vi.fn();
	return { confirm: createReloadConfirmation({ ask, log }), ask, log };
}

describe("a clean flush reloads without asking", () => {
	it("answers true and shows nothing", async () => {
		const { confirm, ask } = confirmation(() => Promise.resolve(false));

		await expect(confirm({ saved: 2, failed: 0, pending: 0 })).resolves.toBe(true);
		await expect(confirm({ saved: 0, failed: 0, pending: 0 })).resolves.toBe(true);

		expect(ask).not.toHaveBeenCalled();
	});
});

describe("an edit that did not land is asked about", () => {
	it.each<[string, FlushResult]>([
		["a failed save", { saved: 0, failed: 1, pending: 0 }],
		["a pending edit", { saved: 1, failed: 0, pending: 1 }],
		["a disk-full failure", { saved: 0, failed: 1, pending: 0, reason: "disk-full" }],
	])("asks the reload prompt for %s, and reloads on Reload anyway", async (_name, result) => {
		const { confirm, ask } = confirmation(() => Promise.resolve(true));

		await expect(confirm(result)).resolves.toBe(true);

		expect(ask).toHaveBeenCalledExactlyOnceWith(buildFlushFailurePrompt("reload", result));
	});

	it("does not reload on Keep working", async () => {
		const { confirm, ask } = confirmation(() => Promise.resolve(false));

		await expect(confirm({ saved: 0, failed: 2, pending: 0 })).resolves.toBe(false);

		expect(ask).toHaveBeenCalledOnce();
	});

	it("asks about a report it cannot read, as some edits", async () => {
		const { confirm, ask } = confirmation(() => Promise.resolve(false));

		await expect(confirm({ saved: "many" })).resolves.toBe(false);
		await expect(confirm(undefined)).resolves.toBe(false);

		expect(ask).toHaveBeenCalledTimes(2);
		expect(ask).toHaveBeenLastCalledWith(buildFlushFailurePrompt("reload", null));
	});

	it("keeps the window, and logs, when the dialog cannot be shown", async () => {
		const { confirm, log } = confirmation(() => Promise.reject(new Error("no window")));

		await expect(confirm({ saved: 0, failed: 1, pending: 0 })).resolves.toBe(false);

		expect(log).toHaveBeenCalledWith(
			"reload-confirm: could not ask about a flush that did not land",
			{ error: "Error: no window" }
		);
	});
});

describe("registerReloadConfirmIpc", () => {
	it("answers the channel with the confirmation for the renderer's report", async () => {
		const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
		const ipc: IpcHandleLike = {
			handle: (channel, listener) => handlers.set(channel, listener),
		};
		const ask = vi.fn(() => Promise.resolve(false));
		registerReloadConfirmIpc(ipc, { ask, log: vi.fn() });

		const handler = handlers.get(CONFIRM_RELOAD_CHANNEL);
		expect(handler).toBeDefined();
		await expect(handler?.({}, { saved: 1, failed: 0, pending: 0 })).resolves.toBe(true);
		await expect(handler?.({}, { saved: 0, failed: 1, pending: 0 })).resolves.toBe(false);
		expect(ask).toHaveBeenCalledOnce();
	});
});

describe("the wiring", () => {
	it("sends the report on the channel main answers, as the preload's confirmReload", async () => {
		const { api, ipcRenderer } = await runPreload<{
			confirmReload: (result: unknown) => Promise<boolean>;
		}>({ ipc: { invoke: () => Promise.resolve(true) } });
		const report = { saved: 0, failed: 1, pending: 0 };

		await expect(api.confirmReload(report)).resolves.toBe(true);

		expect(ipcRenderer.invoke.mock.calls).toEqual([[CONFIRM_RELOAD_CHANNEL, report]]);
	});

	it("registers it in main.ts with the quit's dialog", () => {
		const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
		// A guard that scanned an empty string would pass the assertion below.
		expect(main.length).toBeGreaterThan(1000);
		expect(main).toMatch(/registerReloadConfirmIpc\(ipcMain, \{\s*ask: askFlushFailure,/);
	});
});
