/**
 * @vitest-environment jsdom
 */
/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The renderer's one reload flushes the save registry, asks the main process when an edit did not
 * land, and reloads only on consent (#4221).
 *
 * Mutation checks: put a bare `window.location.reload()` before the flush and the order case
 * reddens; drop the `landedCleanly` gate and the clean case asks; reload without the answer and the
 * refusal and rejection cases redden; run `beforeReload` ahead of the answer and the refusal case
 * reddens. A reload that waits on a flush that never settles (#4265) reddens the hung-flush case
 * when `RELOAD_FLUSH_TIMEOUT_MS`'s race is removed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reloadApp, RELOAD_FLUSH_TIMEOUT_MS } from "./reload-app";
import { resetSaveStoreForTests, useSaveStore } from "@/stores/save-store";

type Order = string[];

let order: Order;
let reload: ReturnType<typeof vi.fn>;

function stubBridge(confirmReload?: (result: unknown) => Promise<boolean>) {
	vi.stubGlobal("electronAPI", confirmReload ? { confirmReload } : {});
}

function registerDirty(save: () => Promise<void>) {
	useSaveStore.getState().registerContext({
		id: "collection-1",
		name: "Collection",
		hasPendingChanges: true,
		save: async () => {
			order.push("save");
			await save();
		},
	});
}

beforeEach(() => {
	resetSaveStoreForTests();
	order = [];
	reload = vi.fn(() => order.push("reload"));
	vi.stubGlobal("location", { ...window.location, reload });
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	resetSaveStoreForTests();
});

describe("reloadApp with everything saved", () => {
	it("saves a dirty context before it reloads, and asks nothing", async () => {
		const confirmReload = vi.fn(() => Promise.resolve(false));
		stubBridge(confirmReload);
		registerDirty(() => Promise.resolve());

		await expect(reloadApp()).resolves.toBe(true);

		expect(order).toEqual(["save", "reload"]);
		expect(confirmReload).not.toHaveBeenCalled();
	});

	it("reloads at once with nothing registered", async () => {
		const confirmReload = vi.fn(() => Promise.resolve(false));
		stubBridge(confirmReload);

		await expect(reloadApp()).resolves.toBe(true);

		expect(order).toEqual(["reload"]);
		expect(confirmReload).not.toHaveBeenCalled();
	});

	it("runs beforeReload between the flush and the reload", async () => {
		stubBridge(() => Promise.resolve(true));
		registerDirty(() => Promise.resolve());

		await reloadApp(() => order.push("beforeReload"));

		expect(order).toEqual(["save", "beforeReload", "reload"]);
	});
});

describe("reloadApp with an edit that did not land", () => {
	it("holds the reload until the question is answered, then reloads on consent", async () => {
		let answer!: (proceed: boolean) => void;
		const confirmReload = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
		stubBridge(confirmReload);
		registerDirty(() => Promise.reject(new Error("engine down")));

		const done = reloadApp(() => order.push("beforeReload"));
		await vi.waitFor(() => expect(confirmReload).toHaveBeenCalledOnce());

		expect(confirmReload).toHaveBeenCalledWith({ saved: 0, failed: 1, pending: 0 });
		expect(reload).not.toHaveBeenCalled();

		answer(true);
		await expect(done).resolves.toBe(true);

		expect(order).toEqual(["save", "beforeReload", "reload"]);
	});

	it("leaves the window and beforeReload alone on Keep working", async () => {
		stubBridge(() => Promise.resolve(false));
		registerDirty(() => Promise.reject(new Error("engine down")));
		const beforeReload = vi.fn();

		await expect(reloadApp(beforeReload)).resolves.toBe(false);

		expect(reload).not.toHaveBeenCalled();
		expect(beforeReload).not.toHaveBeenCalled();
	});

	it("treats a question that cannot be asked as a no", async () => {
		stubBridge(() => Promise.reject(new Error("ipc closed")));
		registerDirty(() => Promise.reject(new Error("engine down")));

		await expect(reloadApp()).resolves.toBe(false);

		expect(reload).not.toHaveBeenCalled();
	});

	it("asks when the flush itself throws, rather than reading it as clean", async () => {
		const confirmReload = vi.fn(() => Promise.resolve(false));
		stubBridge(confirmReload);
		vi.spyOn(useSaveStore.getState(), "flushAll").mockRejectedValue(new Error("boom"));

		await expect(reloadApp()).resolves.toBe(false);

		expect(confirmReload).toHaveBeenCalledWith({ saved: 0, failed: 1, pending: 0 });
		expect(reload).not.toHaveBeenCalled();
	});

	it("reloads outside Electron, where there is no bridge to ask through", async () => {
		stubBridge();
		registerDirty(() => Promise.reject(new Error("engine down")));

		await expect(reloadApp()).resolves.toBe(true);

		expect(order).toEqual(["save", "reload"]);
	});
});

describe("reloadApp with a flush that does not settle", () => {
	// A save against a stopped engine waits out the HTTP client's own 30 s default.
	const hangingFlush = () =>
		vi.spyOn(useSaveStore.getState(), "flushAll").mockReturnValue(new Promise(() => {}));

	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("asks at the bound with the flush counted as pending, and reloads on consent", async () => {
		const confirmReload = vi.fn(() => Promise.resolve(true));
		stubBridge(confirmReload);
		hangingFlush();

		const done = reloadApp();
		await vi.advanceTimersByTimeAsync(RELOAD_FLUSH_TIMEOUT_MS - 1);

		expect(confirmReload).not.toHaveBeenCalled();
		expect(reload).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);

		expect(confirmReload).toHaveBeenCalledWith({ saved: 0, failed: 0, pending: 1 });
		await expect(done).resolves.toBe(true);
		expect(reload).toHaveBeenCalledOnce();
	});

	it("leaves the window and beforeReload alone on Keep working", async () => {
		stubBridge(() => Promise.resolve(false));
		hangingFlush();
		const beforeReload = vi.fn();

		const done = reloadApp(beforeReload);
		await vi.advanceTimersByTimeAsync(RELOAD_FLUSH_TIMEOUT_MS);

		await expect(done).resolves.toBe(false);
		expect(reload).not.toHaveBeenCalled();
		expect(beforeReload).not.toHaveBeenCalled();
	});

	it("reloads at once, and the bound never fires after, when the flush settles in time", async () => {
		const confirmReload = vi.fn(() => Promise.resolve(false));
		stubBridge(confirmReload);
		registerDirty(() => Promise.resolve());

		await expect(reloadApp()).resolves.toBe(true);

		expect(order).toEqual(["save", "reload"]);
		expect(confirmReload).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(RELOAD_FLUSH_TIMEOUT_MS);
		expect(confirmReload).not.toHaveBeenCalled();
		expect(reload).toHaveBeenCalledOnce();
	});
});
