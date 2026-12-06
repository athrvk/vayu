/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { readFileSync } from "node:fs";
import { vi } from "vitest";
import { transformWithOxc } from "vite";

/**
 * Runs the real `preload.ts` against a fake `electron`, for the tests of what
 * the preload exposes and sends. The preload is a CommonJS script handed
 * `require`, `process` and `window`, so this transpiles it and evaluates it with
 * those three in scope; it is the only place a test does that.
 *
 * The fake `require` answers `electron` and throws on anything else, so a
 * preload that starts requiring a Node module (which a sandboxed preload cannot
 * do) fails a test instead of passing on a lenient stub.
 */

const preloadSource = readFileSync(new URL("./preload.ts", import.meta.url), "utf8");

type IpcFn = (channel: string, ...args: unknown[]) => unknown;

export interface PreloadOptions {
	/** `process.argv`: where main passes the preload its flags. */
	argv?: string[];
	/** What the fake `ipcRenderer` answers; each call is recorded either way. */
	ipc?: { send?: IpcFn; sendSync?: IpcFn; invoke?: IpcFn };
	/** What `webUtils.getPathForFile` answers. */
	getPathForFile?: (file: unknown) => string;
	/** Members added to the fake `window` beside a no-op `addEventListener`. */
	window?: Record<string, unknown>;
}

/** Evaluate the preload; `api` is what it passed to `contextBridge.exposeInMainWorld`. */
export async function runPreload<Api = Record<string, unknown>>(options: PreloadOptions = {}) {
	const { code } = await transformWithOxc(preloadSource, "preload.ts", { lang: "ts" });
	let api: Api | undefined;
	const ipcRenderer = {
		send: vi.fn(options.ipc?.send ?? (() => {})),
		sendSync: vi.fn(options.ipc?.sendSync ?? (() => {})),
		invoke: vi.fn(options.ipc?.invoke ?? (() => {})),
		on: vi.fn(),
		removeListener: vi.fn(),
	};
	const electron = {
		contextBridge: {
			exposeInMainWorld: (_name: string, value: Api) => {
				api = value;
			},
		},
		ipcRenderer,
		webFrame: {},
		webUtils: { getPathForFile: options.getPathForFile },
	};
	const requireElectron = (name: string) => {
		if (name !== "electron") throw new Error(`preload required ${name}`);
		return electron;
	};
	new Function("require", "process", "window", code)(
		requireElectron,
		{ argv: options.argv ?? [], platform: "linux" },
		{ addEventListener: () => {}, ...options.window }
	);
	if (!api) throw new Error("the preload exposed nothing");
	return { api, ipcRenderer };
}
