/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The sentence the request builder's Timing tab (`ResponseTimingTab.test.tsx` holds what it prints)
 * and the session Console's rows share for phases summed over a redirect chain.
 *
 * Mutation check: count `redirectCount` requests instead of `redirectCount + 1` and both cases
 * fail; drop `pluralize` and the three-hop case reads "3 redirect".
 */

import { describe, expect, it } from "vitest";
import { summedPhasesNote } from "./summed-phases-note";

describe("summedPhasesNote", () => {
	it.each([
		[1, "Phases are summed over 2 requests: 1 redirect and the final response."],
		[3, "Phases are summed over 4 requests: 3 redirects and the final response."],
	])("words %i hop(s) as one request more than the hops", (hops, note) => {
		expect(summedPhasesNote(hops)).toBe(note);
	});
});
