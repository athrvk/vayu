/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A response body's fields masked for display (#4147): `body` and `bodyRaw` as text, once when they
 * are one string, `rawBytes` by bytes with its `isText` and `notice` kept, a cap's cut honoured,
 * and every field nothing matched handed back as the same value.
 *
 * Mutation checks (each run, each failed, each restored): return the fields unmasked with a masker
 * and the masking cases fail; mask `bodyRaw` with `body`'s result whatever it holds and the
 * separate-strings case fails; mask `bodyRaw` again when it equals `body` and the mask-once case
 * fails; pass `undefined` for `cut` and the cut cases fail; spread a fresh `rawBytes` object
 * whatever matched and the unchanged-bytes identity case fails; drop the `...rawBytes` spread and
 * the `isText`/`notice` case fails.
 *
 * A stored stream's body (#4174) takes the split rule its events do: with events that map to its
 * frames, each frame reads as its event's masked `data`; with none that map, and in its bytes,
 * every run of four or more characters of a secret value is masked. Mutation checks: mask a stream
 * body with `maskStoredText` and the text cases fail; mask its bytes with `maskStoredBytes` and the
 * bytes case fails.
 */

import { describe, expect, it, vi } from "vitest";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { StreamEvent } from "@/types/domain";
import {
	maskResponseBodyFields,
	maskStoredBytes,
	maskStreamEvents,
	storedStreamEnds,
	uiSecretMasker,
	type ResponseBodyFields,
} from "./secret-display";
import type { ResponseBytes } from "./response-bytes";

const SECRET = "s3cr3t-key-9f2";
const masker = () => uiSecretMasker({ token: { value: SECRET, secret: true } });
const bytesOf = (text: string) => new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;
const textOf = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("maskStoredBytes", () => {
	it("masks whole values, and a cut tail only when cut", () => {
		const body = bytesOf(`k=${SECRET} t=s3c`);
		expect(textOf(maskStoredBytes(masker(), body, undefined))).toBe(
			`k=${SECRET_UI_MASK} t=s3c`
		);
		expect(textOf(maskStoredBytes(masker(), body, true))).toBe(
			`k=${SECRET_UI_MASK} t=${SECRET_UI_MASK}`
		);
	});
});

describe("maskResponseBodyFields", () => {
	it("hands every field back as given under no masker", () => {
		const fields: ResponseBodyFields = {
			body: SECRET,
			bodyRaw: SECRET,
			rawBytes: { data: bytesOf(SECRET), isText: true },
		};
		const result = maskResponseBodyFields(undefined, fields, true);
		expect(result.body).toBe(SECRET);
		expect(result.bodyRaw).toBe(SECRET);
		expect(result.rawBytes).toBe(fields.rawBytes);
	});

	it("masks the Pretty body and the received body as separate strings", () => {
		const result = maskResponseBodyFields(
			masker(),
			{ body: `{\n  "k": "${SECRET}"\n}`, bodyRaw: `{"k":"${SECRET}"}` },
			false
		);
		expect(result.body).toBe(`{\n  "k": "${SECRET_UI_MASK}"\n}`);
		expect(result.bodyRaw).toBe(`{"k":"${SECRET_UI_MASK}"}`);
	});

	it("searches a body that is its own received text once", () => {
		const once = masker();
		const apply = vi.spyOn(once, "apply");
		const text = `k=${SECRET}`;
		const result = maskResponseBodyFields(once, { body: text, bodyRaw: text }, false);
		expect(result.bodyRaw).toBe(`k=${SECRET_UI_MASK}`);
		expect(apply).toHaveBeenCalledTimes(1);
	});

	it("masks a secret's prefix a cap left at the end of each field", () => {
		const result = maskResponseBodyFields(
			masker(),
			{
				body: "k=s3c",
				bodyRaw: '{"k":"s3c',
				rawBytes: { data: bytesOf("k=s3"), isText: true },
			},
			true
		);
		expect(result.body).toBe(`k=${SECRET_UI_MASK}`);
		expect(result.bodyRaw).toBe(`{"k":"${SECRET_UI_MASK}`);
		expect(textOf(result.rawBytes!.data)).toBe(`k=${SECRET_UI_MASK}`);
	});

	it("keeps an uncut body's last character", () => {
		const result = maskResponseBodyFields(masker(), { body: "k=s3c" }, undefined);
		expect(result.body).toBe("k=s3c");
		expect(result.bodyRaw).toBeUndefined();
	});

	it("masks the bytes and keeps what the text beside them is", () => {
		const rawBytes: ResponseBytes = {
			data: bytesOf(`k=${SECRET}`),
			isText: true,
			notice: { charset: "windows-1252", replaced: true },
		};
		const result = maskResponseBodyFields(masker(), { body: "", rawBytes }, false);
		expect(textOf(result.rawBytes!.data)).toBe(`k=${SECRET_UI_MASK}`);
		expect(result.rawBytes!.isText).toBe(true);
		expect(result.rawBytes!.notice).toBe(rawBytes.notice);
		expect(rawBytes.data).toEqual(bytesOf(`k=${SECRET}`));
	});

	it("hands back the same bytes object when no byte matched", () => {
		const rawBytes: ResponseBytes = { data: bytesOf("plain"), isText: false };
		expect(maskResponseBodyFields(masker(), { body: "", rawBytes }, true).rawBytes).toBe(
			rawBytes
		);
	});
});

describe("maskResponseBodyFields on a stored stream's body", () => {
	const M = SECRET_UI_MASK;
	const token = (text: string): StreamEvent => ({
		event: "message",
		data: JSON.stringify({ t: text }),
		text,
	});
	const SPLIT = [token("key s3cr"), token("3t-"), token("key-9f2")];
	const bodyOf = (events: StreamEvent[]) =>
		events.map((event) => `data: ${event.data}\n\n`).join("");

	/** The body's fields masked with @p events as the Events tab masks them. */
	function maskedWith(fields: ResponseBodyFields, events: StreamEvent[]) {
		const shown = masker();
		const ends = storedStreamEnds({});
		const masked = maskStreamEvents(shown, { events, streamText: undefined }, ends).events;
		return maskResponseBodyFields(shown, fields, false, { raw: events, masked });
	}

	it("reads each frame a split secret spans as its event's masked data", () => {
		const body = bodyOf(SPLIT);
		const result = maskedWith({ body, bodyRaw: body }, SPLIT);
		expect(result.body).toBe(`data: ${M}\n\n`.repeat(3));
		expect(result.bodyRaw).toBe(result.body);
	});

	it("masks every run of four or more where the events do not map to its frames", () => {
		const body = 'data: {"t":\ndata: "key s3cr"}\n\ndata: {"t":\ndata: "3t-key-9f2"}\n\n';
		const events = ['{"t":\n"key s3cr"}', '{"t":\n"3t-key-9f2"}'].map((data) => ({
			event: "message",
			data,
		}));
		expect(maskedWith({ body }, events).body).toBe(
			`data: {"t":\ndata: "key ${M}"}\n\ndata: {"t":\ndata: "${M}"}\n\n`
		);
	});

	it("masks every run of four or more in its bytes", () => {
		const rawBytes = { data: bytesOf(bodyOf(SPLIT)), isText: true };
		const result = maskedWith({ body: "", rawBytes }, SPLIT);
		expect(textOf(result.rawBytes!.data)).toBe(
			`data: {"t":"key ${M}"}\n\ndata: {"t":"3t-"}\n\ndata: {"t":"${M}"}\n\n`
		);
	});

	it("reads a body holding no secret as stored", () => {
		const events = [token("key s3c"), token("ond")];
		const body = bodyOf(events);
		expect(maskedWith({ body }, events).body).toBe(body);
	});
});
