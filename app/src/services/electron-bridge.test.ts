/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { bridgeWith } from "./electron-bridge";

describe("bridgeWith", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("answers the bridge itself when it has the method", () => {
		const api = { holdWakeLock: vi.fn() };
		vi.stubGlobal("window", { electronAPI: api });

		expect(bridgeWith("holdWakeLock")).toBe(api);
	});

	it("answers nothing when the bridge lacks the method, as an older preload does", () => {
		vi.stubGlobal("window", { electronAPI: { setRunProgress: vi.fn() } });

		expect(bridgeWith("holdWakeLock")).toBeUndefined();
	});

	it("answers nothing outside Electron, where there is no bridge", () => {
		vi.stubGlobal("window", {});

		expect(bridgeWith("holdWakeLock")).toBeUndefined();
	});

	it("answers nothing where there is no window at all", () => {
		vi.stubGlobal("window", undefined);

		expect(bridgeWith("holdWakeLock")).toBeUndefined();
	});
});
