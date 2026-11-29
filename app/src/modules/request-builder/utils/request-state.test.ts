/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * `createDefaultRequestState` and the Settings-tab badge predicate.
 *
 * `createDefaultRequestState` takes an optional `httpVersion` override so a
 * caller with access to the engine's `defaultHttpVersion` config can seed a
 * new draft on it, while staying pure and synchronous itself - see the
 * docblock on the function.
 *
 * `isRequestSettingsNonDefault` used to be `isRedirectPolicyNonDefault` and
 * only compared `followRedirects` / `maxRedirects`. It now also compares
 * `httpVersion`, so a request that changes only its protocol still badges the
 * Settings tab.
 */

import { describe, it, expect } from "vitest";
import { createDefaultRequestState, isRequestSettingsNonDefault } from "./request-state";
import { streamFirstContentMarkerError, streamTextPathError } from "./execute-mapping";
import { DEFAULT_HTTP_VERSION } from "@/constants/request";

describe("createDefaultRequestState", () => {
	it("defaults httpVersion to DEFAULT_HTTP_VERSION when no override is given", () => {
		expect(createDefaultRequestState().httpVersion).toBe(DEFAULT_HTTP_VERSION);
	});

	it("uses the given override instead of the hardcoded default", () => {
		expect(createDefaultRequestState("http2").httpVersion).toBe("http2");
	});

	it("starts with no timeout of its own, never a copy of the setting (#2937)", () => {
		expect(createDefaultRequestState().timeout).toBeNull();
	});
});

const OWN_TIMEOUT = 1500;

describe("isRequestSettingsNonDefault", () => {
	const defaults = {
		followRedirects: true,
		maxRedirects: 10,
		timeout: null as number | null,
		httpVersion: DEFAULT_HTTP_VERSION,
		verifySSL: true,
		stream: false,
		streamTextPath: "",
		streamFirstContentMarker: "",
		disableCookies: false,
		disabledSystemHeaders: [] as string[],
		disableUrlEncoding: false,
	};

	it("is false when every field matches the engine defaults", () => {
		expect(isRequestSettingsNonDefault(defaults)).toBe(false);
	});

	it("is true when followRedirects differs", () => {
		expect(isRequestSettingsNonDefault({ ...defaults, followRedirects: false })).toBe(true);
	});

	it("is true when maxRedirects differs", () => {
		expect(isRequestSettingsNonDefault({ ...defaults, maxRedirects: 5 })).toBe(true);
	});

	it("is true for any own timeout, and false once it is cleared back to the default (#2937)", () => {
		// `null` is the default ("use the setting"); a number badges whatever it is,
		// including one that happens to equal today's setting.
		expect(isRequestSettingsNonDefault({ ...defaults, timeout: OWN_TIMEOUT })).toBe(true);
		expect(isRequestSettingsNonDefault({ ...defaults, timeout: null })).toBe(false);
	});

	it("is true when httpVersion differs, even with both redirect fields at their defaults", () => {
		// This is the case the rename exists for: a request that only changes
		// its protocol must still badge the Settings tab.
		expect(isRequestSettingsNonDefault({ ...defaults, httpVersion: "http2" })).toBe(true);
	});

	it("is true when TLS verification is off and nothing else differs", () => {
		// The field whose non-default state is the one worth badging most:
		// a request that accepts any certificate looks exactly like one that
		// does not until this tab says so (issue #706).
		expect(isRequestSettingsNonDefault({ ...defaults, verifySSL: false })).toBe(true);
	});

	it("is true when the event-stream flag is on and nothing else differs", () => {
		// Same case one field over (issue #574): turning a request into a
		// stream is the largest change this tab can make, and it must badge
		// even though every other setting is untouched.
		expect(isRequestSettingsNonDefault({ ...defaults, stream: true })).toBe(true);
	});

	it("is true when a stream text path is declared and nothing else differs", () => {
		expect(isRequestSettingsNonDefault({ ...defaults, streamTextPath: "$.delta.text" })).toBe(
			true
		);
	});

	it("is true when a first content marker is declared and nothing else differs", () => {
		expect(
			isRequestSettingsNonDefault({
				...defaults,
				streamFirstContentMarker: "content_block_delta",
			})
		).toBe(true);
	});

	// Postman's protocol switches (issue #1765): each one alone badges the tab,
	// because a request that skips the jar, a header or the encoding looks
	// like one that does not until the tab says so.
	it("is true when the cookie jar is off and nothing else differs", () => {
		expect(isRequestSettingsNonDefault({ ...defaults, disableCookies: true })).toBe(true);
	});

	it("is true when a stored automatic header is off and nothing else differs", () => {
		expect(
			isRequestSettingsNonDefault({ ...defaults, disabledSystemHeaders: ["user-agent"] })
		).toBe(true);
	});

	it("is true when URL encoding is off and nothing else differs", () => {
		expect(isRequestSettingsNonDefault({ ...defaults, disableUrlEncoding: true })).toBe(true);
	});
});

// The Settings tab's mark is what keeps a refused stream field findable when the tab sits in the
// "+N" overflow (the menu draws the same mark, #4021): a field the engine would refuse is never at
// its default, so the tab is always marked while one is wrong.
describe("a stream field the engine would refuse marks the Settings tab", () => {
	const streaming = createDefaultRequestState();

	it("holds for a bad text path", () => {
		const request = { ...streaming, stream: true, streamTextPath: "choices[0]" };
		expect(streamTextPathError(request)).toBeDefined();
		expect(isRequestSettingsNonDefault(request)).toBe(true);
	});

	it("holds for a bad first content marker", () => {
		const request = { ...streaming, stream: true, streamFirstContentMarker: "a".repeat(257) };
		expect(streamFirstContentMarkerError(request)).toBeDefined();
		expect(isRequestSettingsNonDefault(request)).toBe(true);
	});
});
