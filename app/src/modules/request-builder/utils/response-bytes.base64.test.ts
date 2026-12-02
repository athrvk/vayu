/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * `base64FromBytes` is the inverse of `bytesFromBase64`, over a body larger than the slice it
 * encodes in (#4147).
 *
 * Mutation check: encode only the first slice in `base64FromBytes` and "round-trips a body past
 * one slice" fails.
 */

import { describe, expect, it } from "vitest";
import { base64FromBytes, bytesFromBase64 } from "./response-bytes";

describe("base64FromBytes", () => {
	it("round-trips every byte value", () => {
		const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
		expect([...bytesFromBase64(base64FromBytes(bytes))]).toEqual([...bytes]);
	});

	it("round-trips a body past one slice", () => {
		const bytes = Uint8Array.from({ length: 0x8000 * 2 + 5 }, (_, i) => i % 251);
		expect(base64FromBytes(bytes)).toBe(Buffer.from(bytes).toString("base64"));
	});

	it("encodes no bytes as the empty string", () => {
		expect(base64FromBytes(new Uint8Array(0))).toBe("");
	});
});
