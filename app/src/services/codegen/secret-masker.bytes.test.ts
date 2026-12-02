/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * `applyBytes` is `apply`, and `applyCut` when cut, over a base64 body's bytes (#4147): each secret
 * spelling is matched as its UTF-8 bytes and as its Latin-1 bytes, as the MCP server's
 * `withholdBase64Body` does, and the placeholder is written as its UTF-8 bytes. Bytes that match
 * nothing come back as the same instance.
 *
 * Mutation checks (each run, each failed, each restored): return the input from `applyBytes`
 * unconditionally and every masking case fails; drop the as-written spelling from `byteSpellings`
 * and the Latin-1 case fails; drop the UTF-8 spelling and the multibyte case fails; ignore `cut`
 * and the cut cases fail; always cut and the uncut-tail case fails; read the bytes with
 * `TextDecoder("latin1")` and the C1-control case fails; return a fresh array when nothing matched
 * and the identity case fails; build the text from the first chunk alone and the chunk-boundary
 * case fails; write the placeholder as text rather than its UTF-8 bytes and the placeholder case
 * fails.
 */

import { describe, expect, it } from "vitest";
import { createSecretMasker } from "./prepare";

const MASK = "[M]";
const SECRET = "tok en&1";
const utf8 = new TextEncoder();

const bytesOf = (text: string) => utf8.encode(text) as Uint8Array<ArrayBuffer>;
const latin1Bytes = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const textOf = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const masker = (secrets: string[] = [SECRET], placeholder = MASK) =>
	createSecretMasker(secrets, true, undefined, placeholder);

const masked = (bytes: Uint8Array<ArrayBuffer>, cut = false, secrets: string[] = [SECRET]) =>
	masker(secrets).applyBytes(bytes, cut);

describe("applyBytes", () => {
	it("masks a whole secret's UTF-8 bytes", () => {
		expect(textOf(masked(bytesOf(`a=${SECRET};b=${SECRET}`)))).toBe(`a=${MASK};b=${MASK}`);
	});

	it("masks an encoded spelling, as `apply` does on text", () => {
		expect(textOf(masked(bytesOf("q=tok%20en%261")))).toBe(`q=${MASK}`);
	});

	it("masks a multibyte secret by its UTF-8 bytes", () => {
		const secret = "kéy-\u{1F511}";
		expect(textOf(masked(bytesOf(`[${secret}]`), false, [secret]))).toBe(`[${MASK}]`);
	});

	it("masks a secret written in Latin-1, one byte per character", () => {
		const secret = "kéy-ü";
		const body = new Uint8Array([0x3c, ...latin1Bytes(secret), 0x3e]);
		expect(textOf(masked(body, false, [secret]))).toBe(`<${MASK}>`);
	});

	it("writes a placeholder past ASCII as its UTF-8 bytes", () => {
		expect(textOf(masker([SECRET], "••••").applyBytes(bytesOf(`x${SECRET}`)))).toBe("x••••");
	});

	it("keeps every other byte, the C1 range included", () => {
		const around = [0x00, 0x80, 0x81, 0x9f, 0xa0, 0xff];
		const body = new Uint8Array([...around, ...bytesOf(SECRET), ...around]);
		expect([...masked(body)]).toEqual([...around, ...bytesOf(MASK), ...around]);
	});

	it("masks a secret that straddles a chunk boundary of a large body", () => {
		const filler = "x".repeat(0x2000 - 3);
		const result = textOf(masked(bytesOf(`${filler}${SECRET}${filler}`)));
		expect(result).toBe(`${filler}${MASK}${filler}`);
	});

	it.each([
		["one byte", "body=t"],
		["mid-value", "body=tok e"],
		["a partial percent-escape", "body=tok%2"],
	])("masks a cut tail that is a prefix of the secret: %s", (_name, text) => {
		expect(textOf(masked(bytesOf(text), true))).toBe(`body=${MASK}`);
	});

	it("masks a cut that ends inside a multibyte character of the secret", () => {
		const secret = "ké-1";
		// `é` is 0xC3 0xA9; the cut keeps 0xC3 only.
		const body = new Uint8Array([...bytesOf("v=k"), 0xc3]);
		expect(textOf(masked(body, true, [secret]))).toBe(`v=${MASK}`);
	});

	it("leaves an uncut body's last byte alone when it merely equals a secret's first", () => {
		const body = bytesOf("body=t");
		expect(masked(body)).toBe(body);
	});

	it("returns the same instance when nothing matched, cut or not", () => {
		const body = bytesOf("nothing secret here");
		expect(masked(body)).toBe(body);
		expect(masked(body, true)).toBe(body);
	});

	it("returns the same instance when the masker is inactive or has no secrets", () => {
		const body = bytesOf(`a=${SECRET}`);
		expect(createSecretMasker([SECRET], false, undefined, MASK).applyBytes(body)).toBe(body);
		expect(masked(body, true, [])).toBe(body);
	});

	it("reports the masker used only when a byte was masked", () => {
		const bytesMasker = masker();
		bytesMasker.applyBytes(bytesOf("plain"));
		expect(bytesMasker.wasUsed()).toBe(false);
		bytesMasker.applyBytes(bytesOf(`a=${SECRET}`));
		expect(bytesMasker.wasUsed()).toBe(true);
	});
});
