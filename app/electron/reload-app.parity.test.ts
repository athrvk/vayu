/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A reload waits for its flush as long as a quit does (#4265). The renderer and the main process
 * import neither each other, so each holds the number; they disagreeing is a reload that gives up
 * on a save the quit would still have waited for, or the reverse.
 */

import { describe, expect, it } from "vitest";
import { RELOAD_FLUSH_TIMEOUT_MS } from "@/lib/reload-app";
import { FLUSH_TIMEOUT_MS } from "./save-flush.js";

describe("the reload's flush bound", () => {
	it("is the quit's", () => {
		expect(RELOAD_FLUSH_TIMEOUT_MS).toBe(FLUSH_TIMEOUT_MS);
	});
});
