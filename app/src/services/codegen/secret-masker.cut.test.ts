/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * `applyCut` is `apply` for text a storage cap shortened (#4060): the tail that is a prefix of a
 * secret, in any spelling, is masked, down to one character. Text that ends in something else, and
 * a masker with nothing to hide, return what `apply` returns.
 *
 * Mutation checks (each run, each failed, each restored): compare against `values[0]` alone and the
 * spelling cases fail; start the scan at length 2 and the one-character case fails; drop the
 * `apply` call and the whole-value case fails; return the tail unmasked when `used` is set and the
 * `wasUsed` case fails; replace only the first matching tail character and the longest-tail case
 * fails. Drop the tail-first result (return the apply-first one) and the prefix-overlap case
 * fails; always prefer the tail-first result and the straddle case fails.
 */

import { describe, expect, it } from "vitest";
import { createSecretMasker } from "./prepare";

const MASK = "[M]";
const SECRET = "tok en&1";

const cut = (text: string, secrets: string[] = [SECRET]) =>
	createSecretMasker(secrets, true, undefined, MASK).applyCut(text);

describe("applyCut", () => {
	it.each([
		["one character", "body=t"],
		["mid-value", "body=tok e"],
		["one short of whole", "body=tok en&"],
		["a percent-encoded spelling", "body=tok%20en"],
		["a partial percent-escape", "body=tok%2"],
	])("masks a tail that is a prefix of the secret: %s", (_name, text) => {
		expect(cut(text)).toBe(`body=${MASK}`);
	});

	it("masks a tail that is a prefix of the JSON-escaped spelling", () => {
		// `a"b` is written `a\"b` in a JSON body, so the cut can end on the backslash.
		expect(cut('{"v":"a\\', ['a"b'])).toBe(`{"v":"${MASK}`);
	});

	it("masks the longest tail, not only its last character", () => {
		expect(cut("a tok e")).toBe(`a ${MASK}`);
	});

	it("masks a whole value before the tail", () => {
		expect(cut(`${SECRET} and tok`)).toBe(`${MASK} and ${MASK}`);
	});

	it("leaves a tail that is not a prefix of any spelling as it is", () => {
		expect(cut("body=region eu-1")).toBe("body=region eu-1");
		expect(cut("body=tok x")).toBe("body=tok x");
	});

	it("masks the prefix of whichever secret the cut ended", () => {
		expect(cut("a=ab,b=zz-s", ["abcdef", "zz-secret"])).toBe(`a=ab,b=${MASK}`);
	});

	it("masks the tail of a longer secret whose prefix is another secret", () => {
		// `abc` is masked whole, which would leave `de`, no prefix of anything.
		expect(cut("x=abcde", ["abc", "abcdef"])).toBe(`x=${MASK}`);
		expect(cut("x=abcde", ["abcdef", "abc"])).toBe(`x=${MASK}`);
	});

	it("masks the whole value first when a secret straddles the start of another", () => {
		// Tail first would stop at `cd` and show `ab`; whole values first leaves only `d`.
		expect(cut("xabcd", ["cd", "abc"])).toBe(`x${MASK}d`);
	});

	it("masks text that is itself shorter than a prefix of the secret", () => {
		expect(cut("to")).toBe(MASK);
	});

	it("leaves text alone when the masker is inactive, has no secrets, or only blank ones", () => {
		expect(createSecretMasker([SECRET], false, undefined, MASK).applyCut("body=t")).toBe(
			"body=t"
		);
		expect(cut("body=t", [])).toBe("body=t");
		expect(cut("body=t ", ["  ", ""])).toBe("body=t ");
	});

	it("reports the masker used only when a tail was masked", () => {
		const masked = createSecretMasker([SECRET], true, undefined, MASK);
		masked.applyCut("plain");
		expect(masked.wasUsed()).toBe(false);
		masked.applyCut("plain t");
		expect(masked.wasUsed()).toBe(true);
	});

	it("matches in UTF-16 string space, so a cut after an astral character masks it", () => {
		const secret = "\u{1F511}key";
		expect(cut("x\u{1F511}", [secret])).toBe(`x${MASK}`);
		expect(cut("x\u{1F511}k", [secret])).toBe(`x${MASK}`);
	});

	it("does not change what `apply` returns", () => {
		const masker = createSecretMasker([SECRET], true, undefined, MASK);
		expect(masker.apply("body=t")).toBe("body=t");
	});
});
