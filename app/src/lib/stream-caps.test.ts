/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The stream caps in the start dialog's units (#4235), shared by the run's configuration panel and
 * the stream card's cap sentences.
 *
 * Mutation check: print the duration in milliseconds, or round it to whole seconds, and the
 * first two cases redden; drop the `!= null` guards and the absent cases redden.
 */

import { describe, it, expect } from "vitest";
import { formatStreamCaps } from "./stream-caps";

describe("formatStreamCaps", () => {
	it("words the duration in seconds and the count in events, duration first", () => {
		expect(formatStreamCaps(20_000, 250)).toEqual(["20 s", "250 events"]);
	});

	it("keeps a fractional second a user could have typed", () => {
		expect(formatStreamCaps(1500, 100_000)).toEqual(["1.5 s", "100,000 events"]);
	});

	it("uses the singular for a cap of one event", () => {
		expect(formatStreamCaps(undefined, 1)).toEqual(["1 event"]);
	});

	it("leaves out a cap the run does not state", () => {
		expect(formatStreamCaps(20_000, undefined)).toEqual(["20 s"]);
		expect(formatStreamCaps(undefined, undefined)).toEqual([]);
	});
});
