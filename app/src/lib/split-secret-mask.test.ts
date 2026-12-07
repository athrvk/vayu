/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The run rule's search (#4162) counts code points, never code units, on both of its paths: text
 * with no surrogate is scanned by code unit, where the two counts agree, and text holding one is
 * read as characters, so a secret run that holds an astral character is found and never split. The
 * MCP suites (`tools.withholding.stream-events.test.ts`) and the app's
 * (`secret-display.stream-events.test.ts`) hold the rule itself; this file holds the two paths of
 * its search.
 *
 * Mutation checks: send every text down the code-unit path (`codeUnitFragmentRanges`) and the
 * astral run case fails while the ASCII one passes; split a value by code unit in `secretFragments`
 * and the same case fails.
 *
 * A stream body's frame mapping (#4174) finds each event's `data` as a `data:` line's value.
 * Mutation checks: drop the bare `data:` test in `isDataValue` and the no-space case falls to the
 * run rule; accept every match in `frameDataRanges` and the field-name case masks inside `data:`.
 */

import { describe, expect, it } from "vitest";
import { maskSplitSecrets, maskStreamBody, type SplitSecretRule } from "./split-secret-mask";

const WHOLE = { lastCut: false, endedWhole: true };

function ruleFor(secret: string): SplitSecretRule {
	return { forms: [secret], values: [secret], marker: "#" };
}

/** One event with no `text`, masked by the run rule alone. */
function maskedData(data: string, secret: string): string {
	const events = [{ event: "message", data }];
	return maskSplitSecrets(events, events, ruleFor(secret), WHOLE)[0].data;
}

describe("the run rule's search for four characters of a secret", () => {
	it("masks a run in ASCII text", () => {
		expect(maskedData('{"d":"y-9f2"}', "key-9f2a")).toBe('{"d":"#"}');
	});

	it("masks a run that holds an astral character, which is two code units", () => {
		expect(maskedData("x b\u{1F511}cd y", "ab\u{1F511}cd")).toBe("x # y");
	});

	it("leaves three characters alone though an astral one makes them four code units", () => {
		expect(maskedData("x b\u{1F511}c y", "ab\u{1F511}cd")).toBe("x b\u{1F511}c y");
	});
});

/** @p body masked by the split rule its events, each holding the `data` and `text` given, take. */
function maskedBody(body: string, datas: string[], secret: string): string {
	const raw = datas.map((data) => ({ data, text: data }));
	const masked = maskSplitSecrets(raw, raw, ruleFor(secret), WHOLE);
	return maskStreamBody(body, { raw, masked }, ruleFor(secret), false);
}

describe("a stream body's frames mapped to its events", () => {
	it("maps a value written straight after `data:`, with no space", () => {
		// Unmapped, the run rule would leave `ke`, two characters of the secret.
		const body = "data:ke\n\ndata:y-9f2a\n\n";
		expect(maskedBody(body, ["ke", "y-9f2a"], "key-9f2a")).toBe("data:#\n\ndata:#\n\n");
	});

	it("skips a match of an event's data inside a field name", () => {
		const body = "data: ta\n\ndata: -key9\n\n";
		expect(maskedBody(body, ["ta", "-key9"], "ta-key9")).toBe("data: #\n\ndata: #\n\n");
	});
});
