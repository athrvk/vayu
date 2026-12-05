/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The push listeners the preload exposes, each against a fake `electron`.
 *
 * Every `on*` method subscribes its callback to one channel the main process sends on, hands it the
 * payload alone (never the IPC event, whose `sender` the renderer must not hold), and returns a
 * function that removes that listener. The channel spellings are what main sends on, and the
 * preload is CommonJS and cannot import them, so they are pinned here.
 */

import { readFileSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";
import { transformWithOxc } from "vite";

const preloadSource = readFileSync(new URL("./preload.ts", import.meta.url), "utf8");

type Listener = (callback: (...args: unknown[]) => void) => () => void;
type PreloadApi = Record<string, unknown> & { logs: Record<string, unknown> };

async function loadPreload() {
	const { code } = await transformWithOxc(preloadSource, "preload.ts", { lang: "ts" });
	let api: PreloadApi | undefined;
	const ipcRenderer = {
		send: vi.fn(),
		sendSync: vi.fn(),
		invoke: vi.fn(),
		on: vi.fn(),
		removeListener: vi.fn(),
	};
	const electron = {
		contextBridge: {
			exposeInMainWorld: (_name: string, value: PreloadApi) => {
				api = value;
			},
		},
		ipcRenderer,
		webFrame: {},
		webUtils: {},
	};
	new Function("require", "process", "window", code)(
		() => electron,
		{ argv: [], platform: "linux" },
		{ addEventListener: () => {} }
	);
	if (!api) throw new Error("the preload exposed nothing");
	return { api, ipcRenderer };
}

/** `[method on the API, the channel main sends on]`. `onBeforeQuit` has its own suite (`quit-flow`). */
const LISTENERS: [string, string][] = [
	["onEngineLifecycle", "engine:lifecycle"],
	["onMcpDataChanged", "mcp:data-changed"],
	["onThemeChanged", "theme:changed"],
	["onAccentSchemeChanged", "accent:changed"],
	["onWindowMaximized", "window:maximized"],
	["onContextMenuCommand", "context-menu:command"],
	["onUpdateAvailable", "update:available"],
	["onUpdateState", "update:state"],
	["onZoomCommand", "menu:zoom"],
	["onNavigateHistory", "menu:navigate"],
	["onHostSuspended", "power:suspended"],
	["onHostResumed", "power:resumed"],
	["onOpenIntent", "intent:open"],
	["onNotificationActivated", "notify:activated"],
	["logs.onRecords", "logs:records"],
];

function listenerOf(api: PreloadApi, method: string): Listener {
	const owner: Record<string, unknown> = method.startsWith("logs.") ? api.logs : api;
	const fn = owner[method.replace("logs.", "")];
	if (typeof fn !== "function") throw new Error(`the preload exposes no ${method}`);
	return fn as Listener;
}

describe("the preload's push listeners", () => {
	it.each(LISTENERS)(
		"%s listens on %s and hands over the payload alone",
		async (method, channel) => {
			const { api, ipcRenderer } = await loadPreload();
			const callback = vi.fn();

			listenerOf(api, method)(callback);

			expect(ipcRenderer.on).toHaveBeenCalledTimes(1);
			const [listenedOn, handler] = ipcRenderer.on.mock.calls[0] as [
				string,
				(event: unknown, payload: unknown) => void,
			];
			expect(listenedOn).toBe(channel);
			handler({ sender: "main" }, { pushed: method });
			expect(callback.mock.calls).toEqual([[{ pushed: method }]]);
		}
	);

	it.each(LISTENERS)("%s unsubscribes the listener it added", async (method, channel) => {
		const { api, ipcRenderer } = await loadPreload();

		const unsubscribe = listenerOf(api, method)(vi.fn());
		expect(ipcRenderer.removeListener).not.toHaveBeenCalled();
		unsubscribe();

		expect(ipcRenderer.removeListener).toHaveBeenCalledWith(
			channel,
			ipcRenderer.on.mock.calls[0]![1]
		);
	});

	it("calls an open-settings listener with no argument, as the menu sends none", async () => {
		const { api, ipcRenderer } = await loadPreload();
		const callback = vi.fn();

		listenerOf(api, "onOpenSettings")(callback);
		const [channel, handler] = ipcRenderer.on.mock.calls[0] as [
			string,
			(event: unknown, ...rest: unknown[]) => void,
		];
		handler({ sender: "main" }, "stray");

		expect(channel).toBe("menu:open-settings");
		expect(callback.mock.calls).toEqual([[]]);
	});

	it("keeps two subscribers to one channel independent", async () => {
		const { api, ipcRenderer } = await loadPreload();

		const first = listenerOf(api, "onZoomCommand")(vi.fn());
		listenerOf(api, "onZoomCommand")(vi.fn());
		first();

		expect(ipcRenderer.removeListener).toHaveBeenCalledTimes(1);
		expect(ipcRenderer.removeListener.mock.calls[0]![1]).toBe(ipcRenderer.on.mock.calls[0]![1]);
		expect(ipcRenderer.removeListener.mock.calls[0]![1]).not.toBe(
			ipcRenderer.on.mock.calls[1]![1]
		);
	});
});
