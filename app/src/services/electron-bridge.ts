/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The guard the Electron-only services share: the preload bridge, or nothing outside Electron or
 * on a preload that predates the method. Answering the bridge rather than the method keeps the
 * `this` an `ipcRenderer`-backed call needs, and lets a caller resolve it once and use it from
 * there on.
 */

export type ElectronBridge = NonNullable<Window["electronAPI"]>;

export function bridgeWith(method: keyof ElectronBridge): ElectronBridge | undefined {
	if (typeof window === "undefined") return undefined;
	const api = window.electronAPI;
	return api?.[method] ? api : undefined;
}
