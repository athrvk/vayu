/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The redirect policy has to survive the load chain, and its riskiest hop is
 * this one: `followRedirects` / `maxRedirects` are new columns, so every request
 * saved before they existed comes back from `GET /requests` without them. Read
 * naively, `raw.followRedirects ?? false` or a bare `raw.maxRedirects` would
 * turn every pre-existing request into "do not follow" / "zero hops" - the
 * opposite of how it behaved yesterday.
 */

import { describe, expect, it } from "vitest";
import { RequestTransformer } from "./request-transformer";
import {
	DEFAULT_DISABLE_COOKIES,
	DEFAULT_DISABLE_URL_ENCODING,
	DEFAULT_FOLLOW_REDIRECTS,
	DEFAULT_HTTP_VERSION,
	DEFAULT_MAX_REDIRECTS,
	DEFAULT_VERIFY_SSL,
} from "@/constants/request";

const base = {
	id: "req_1",
	collectionId: "col_1",
	name: "Example",
	method: "GET",
	url: "https://example.com",
	createdAt: 1_700_000_000_000,
	updatedAt: 1_700_000_000_000,
};

describe("RequestTransformer redirect policy", () => {
	it("defaults a row that predates the columns to the engine defaults", () => {
		const req = RequestTransformer.toFrontend({ ...base });
		expect(req.followRedirects).toBe(DEFAULT_FOLLOW_REDIRECTS);
		expect(req.maxRedirects).toBe(DEFAULT_MAX_REDIRECTS);
	});

	it("preserves a stored non-default policy", () => {
		const req = RequestTransformer.toFrontend({
			...base,
			followRedirects: false,
			maxRedirects: 2,
		});
		expect(req.followRedirects).toBe(false);
		expect(req.maxRedirects).toBe(2);
	});

	it("reads a row with no verifySSL as verifying", () => {
		// The same hop, and the one where the wrong default is a security
		// decision: every request stored before the column existed comes back
		// without the key, and must not read as "accept any certificate"
		// (issue #706).
		expect(RequestTransformer.toFrontend({ ...base }).verifySSL).toBe(DEFAULT_VERIFY_SSL);
	});

	it("preserves a stored verifySSL of false", () => {
		expect(RequestTransformer.toFrontend({ ...base, verifySSL: false }).verifySSL).toBe(false);
	});

	it("ignores a non-boolean verifySSL rather than coercing it", () => {
		// `"false"` is truthy, so a coercing read would turn a corrupted row
		// into a verifying one silently - the reason every field here checks
		// the type rather than the value.
		expect(RequestTransformer.toFrontend({ ...base, verifySSL: "false" }).verifySSL).toBe(
			DEFAULT_VERIFY_SSL
		);
	});

	it("keeps a stored maxRedirects of 0 rather than treating it as absent", () => {
		// `?? DEFAULT` is correct here but `|| DEFAULT` is not: 0 is falsy and a
		// legitimate value (follow nothing, but still report the 3xx).
		const req = RequestTransformer.toFrontend({ ...base, maxRedirects: 0 });
		expect(req.maxRedirects).toBe(0);
	});

	it("clamps a stored value outside the range the engine accepts", () => {
		expect(RequestTransformer.toFrontend({ ...base, maxRedirects: 9999 }).maxRedirects).toBe(
			100
		);
		expect(RequestTransformer.toFrontend({ ...base, maxRedirects: -1 }).maxRedirects).toBe(0);
	});

	it("falls back when the stored value is not a number", () => {
		const req = RequestTransformer.toFrontend({ ...base, maxRedirects: "ten" });
		expect(req.maxRedirects).toBe(DEFAULT_MAX_REDIRECTS);
	});
});

/**
 * A request's own timeout (issue #2937). `null` is a real value - "use the
 * `defaultTimeout` setting" - so unlike every other setting here a missing or
 * unreadable one must not be filled with a default: a number invented at this
 * hop would reach the editor state and the next autosave would store it,
 * pinning today's setting on a request that stated none.
 */
describe("RequestTransformer timeout", () => {
	const STORED_TIMEOUT = 1500;

	it("keeps a stored timeout", () => {
		expect(RequestTransformer.toFrontend({ ...base, timeout: STORED_TIMEOUT }).timeout).toBe(
			STORED_TIMEOUT
		);
	});

	it("keeps null as null rather than filling in a default", () => {
		expect(RequestTransformer.toFrontend({ ...base, timeout: null }).timeout).toBeNull();
	});

	it("reads a row from an engine that predates the column as no timeout of its own", () => {
		expect(RequestTransformer.toFrontend({ ...base }).timeout).toBeNull();
	});

	it("reads a value that is not a number as no timeout of its own", () => {
		for (const timeout of ["30s", true, {}, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(
				RequestTransformer.toFrontend({ ...base, timeout }).timeout,
				String(timeout)
			).toBeNull();
		}
	});
});

/**
 * `httpVersion` is a new column, same story as the redirect policy above: a
 * row written before this feature existed - or by a newer engine with a
 * protocol this app does not know about - must not surface as a value the
 * request-builder can't render or send back unchanged.
 */
describe("RequestTransformer httpVersion coercion", () => {
	it("keeps a valid stored value", () => {
		const req = RequestTransformer.toFrontend({ ...base, httpVersion: "http2" });
		expect(req.httpVersion).toBe("http2");
	});

	it("falls back to auto for a value outside the domain", () => {
		// A row written by a newer engine version, or a corrupted one.
		const req = RequestTransformer.toFrontend({ ...base, httpVersion: "http3" });
		expect(req.httpVersion).toBe(DEFAULT_HTTP_VERSION);
	});

	it("falls back to auto when the field is absent", () => {
		const req = RequestTransformer.toFrontend({ ...base });
		expect(req.httpVersion).toBe(DEFAULT_HTTP_VERSION);
	});
});

/**
 * `specOperation` is the request half of the binding (issue #637). The engine
 * serializes `null` for a request that names none - the key is always present -
 * so the common case is a non-object arriving here, and it has to leave as an
 * absent key rather than as `null`, which no reader here checks for.
 */
describe("RequestTransformer spec operation", () => {
	it("carries an identity through, operationId and all", () => {
		const req = RequestTransformer.toFrontend({
			...base,
			specOperation: { operationId: "getPet", method: "GET", path: "/pets/{petId}" },
		});
		expect(req.specOperation).toEqual({
			operationId: "getPet",
			method: "GET",
			path: "/pets/{petId}",
		});
	});

	it("keeps an identity that declares no operationId", () => {
		const req = RequestTransformer.toFrontend({
			...base,
			specOperation: { method: "POST", path: "/pets" },
		});
		expect(req.specOperation).toEqual({ method: "POST", path: "/pets" });
	});

	it("reads the engine's null as no operation, with the key absent", () => {
		const req = RequestTransformer.toFrontend({ ...base, specOperation: null });
		expect("specOperation" in req).toBe(false);
	});

	it("drops a half-written identity rather than passing one with no path", () => {
		// Every later diff keys off method *and* path; an identity missing one is
		// not an identity, and matching on it would name the wrong operation.
		for (const bad of [{ method: "GET" }, { path: "/pets" }, { method: "", path: "/pets" }]) {
			const req = RequestTransformer.toFrontend({ ...base, specOperation: bad });
			expect(req.specOperation).toBeUndefined();
		}
	});
});

/**
 * `methodSource` (issue #1505) marks `method` as still owned by the GraphQL
 * or MCP body mode (#4035). Same absent-key rule as `specOperation` above, for
 * the same reader-facing reason - and the accepted values are validated rather
 * than passed through opaquely, unlike a header row's `source`: a marker this app
 * does not recognize must read as no marker, not as a value nothing here acts
 * on but nothing clears either.
 */
describe("RequestTransformer method source", () => {
	it("carries the marker through", () => {
		const req = RequestTransformer.toFrontend({ ...base, methodSource: "graphql" });
		expect(req.methodSource).toBe("graphql");
	});

	it("carries the MCP marker through", () => {
		const req = RequestTransformer.toFrontend({ ...base, methodSource: "mcp" });
		expect(req.methodSource).toBe("mcp");
	});

	it("reads the engine's null as no marker, with the key absent", () => {
		const req = RequestTransformer.toFrontend({ ...base, methodSource: null });
		expect("methodSource" in req).toBe(false);
	});

	it("reads a marker predating this column as no marker", () => {
		const req = RequestTransformer.toFrontend({ ...base });
		expect("methodSource" in req).toBe(false);
	});

	it("drops a value it does not recognize rather than passing it through", () => {
		const req = RequestTransformer.toFrontend({ ...base, methodSource: "typed-it-myself" });
		expect(req.methodSource).toBeUndefined();
	});
});

/**
 * A summary row (#2546) carries exactly the tree's keys, read the way the full
 * row reads them - a list row and a detail row of one request must agree on
 * every column they share, or the tree and the builder disagree about it.
 */
describe("RequestTransformer summary", () => {
	const summaryRow = {
		id: "req_1",
		collectionId: "col_1",
		name: "Example",
		method: "POST",
		url: "https://example.com",
		order: 3,
		createdAt: 1_700_000_000_000,
		specOperation: { operationId: "createPet", method: "post", path: "/pets" },
	};

	it("reads exactly the summary's keys", () => {
		expect(RequestTransformer.toSummary(summaryRow)).toEqual({
			id: "req_1",
			collectionId: "col_1",
			name: "Example",
			method: "POST",
			url: "https://example.com",
			order: 3,
			createdAt: new Date(1_700_000_000_000).toISOString(),
			specOperation: { operationId: "createPet", method: "post", path: "/pets" },
		});
	});

	it("reads the engine's null as no operation, with the key absent", () => {
		const summary = RequestTransformer.toSummary({ ...summaryRow, specOperation: null });
		expect("specOperation" in summary).toBe(false);
	});

	it("agrees with the full row on every key they share", () => {
		const full = RequestTransformer.toFrontend({ ...base, ...summaryRow });
		const summary = RequestTransformer.toSummary(summaryRow);
		for (const [key, value] of Object.entries(summary)) {
			expect(full[key as keyof typeof summary]).toEqual(value);
		}
	});

	it("refuses a row with no id, as the full read does", () => {
		expect(() => RequestTransformer.toSummary({ ...summaryRow, id: undefined })).toThrow();
	});
});

/**
 * `mockResponseMode` / `mockExampleId` (issue #481 phase 3) name which saved
 * example a mock server answers with. `mockResponseMode` is always present,
 * same "unrecognized reads as the default" rule as `httpVersion` above; a row
 * stored before this column existed already behaved as `"first"`.
 * `mockExampleId` follows the absent-key rule `specOperation` and
 * `methodSource` above follow.
 */
describe("RequestTransformer mock response mode", () => {
	it("carries a stored mode and example id through", () => {
		const req = RequestTransformer.toFrontend({
			...base,
			mockResponseMode: "random",
			mockExampleId: "exa_1",
		});
		expect(req.mockResponseMode).toBe("random");
		expect(req.mockExampleId).toBe("exa_1");
	});

	it("defaults to first when the field is absent", () => {
		const req = RequestTransformer.toFrontend({ ...base });
		expect(req.mockResponseMode).toBe("first");
		expect("mockExampleId" in req).toBe(false);
	});

	it("defaults to first for a mode this build does not recognize", () => {
		const req = RequestTransformer.toFrontend({
			...base,
			mockResponseMode: "sometimes",
			mockExampleId: null,
		});
		expect(req.mockResponseMode).toBe("first");
		expect("mockExampleId" in req).toBe(false);
	});
});

describe("RequestTransformer Postman protocol switches (#1765)", () => {
	it("reads a row that predates the columns as jar on, encoded, nothing left out", () => {
		const request = RequestTransformer.toFrontend({ ...base });
		expect(request.disableCookies).toBe(DEFAULT_DISABLE_COOKIES);
		expect(request.disabledSystemHeaders).toEqual([]);
		expect(request.disableUrlEncoding).toBe(DEFAULT_DISABLE_URL_ENCODING);
		expect("postmanProtocolBehavior" in request).toBe(false);
	});

	it("preserves stored values, and the export carrier verbatim", () => {
		// The engine's JSON text, member order and all (a parsed object would
		// lose the order a Duplicate must write back).
		const carrier = '{"tlsDisabledProtocols":["TLSv1"],"disableCookies":true}';
		const request = RequestTransformer.toFrontend({
			...base,
			disableCookies: true,
			disabledSystemHeaders: ["user-agent", "accept"],
			disableUrlEncoding: true,
			postmanProtocolBehavior: carrier,
		});
		expect(request.disableCookies).toBe(true);
		expect(request.disabledSystemHeaders).toEqual(["user-agent", "accept"]);
		expect(request.disableUrlEncoding).toBe(true);
		expect(request.postmanProtocolBehavior).toBe(carrier);
	});

	it("lowercases, dedupes and drops non-strings in a header list from an older engine", () => {
		const request = RequestTransformer.toFrontend({
			...base,
			disabledSystemHeaders: ["User-Agent", "user-agent", 3, " Accept "],
		});
		expect(request.disabledSystemHeaders).toEqual(["user-agent", "accept"]);
	});

	it("ignores non-boolean switches rather than coercing them", () => {
		const request = RequestTransformer.toFrontend({
			...base,
			disableCookies: "true",
			disableUrlEncoding: 1,
		});
		expect(request.disableCookies).toBe(false);
		expect(request.disableUrlEncoding).toBe(false);
	});
});

/**
 * `unresolved` on a file reference is the engine's answer for this machine,
 * derived on the read (#2356). The transformer keeps it exactly as read - the
 * editor's warning displays it - and invents none: a reference the engine
 * answered nothing for (an empty path) stays without the key.
 */
describe("RequestTransformer stream settings (#3773, #3774)", () => {
	it("reads a row that states neither as none, which is what the engine serializes", () => {
		const req = RequestTransformer.toFrontend({ ...base });
		expect(req.streamTextPath).toBeNull();
		expect(req.streamFirstContentMarker).toBeNull();
	});

	it("carries a stored first content marker", () => {
		const req = RequestTransformer.toFrontend({
			...base,
			stream: true,
			streamFirstContentMarker: "content_block_delta",
		});
		expect(req.streamFirstContentMarker).toBe("content_block_delta");
	});

	it("reads a non-string marker as none rather than coercing it", () => {
		expect(
			RequestTransformer.toFrontend({ ...base, streamFirstContentMarker: 7 })
				.streamFirstContentMarker
		).toBeNull();
	});
});

describe("RequestTransformer file trust flag", () => {
	it.each([[undefined], [true], [false]])("a binary file read with %s keeps it", (derived) => {
		const file = derived === undefined ? { src: "" } : { src: "/a.bin", unresolved: derived };
		const req = RequestTransformer.toFrontend({ ...base, body: { mode: "binary", file } });
		expect(req.body).toEqual({ mode: "binary", file });
	});

	it.each([[true], [false]])("a form-data file part read with %s keeps it", (derived) => {
		const req = RequestTransformer.toFrontend({
			...base,
			body: {
				mode: "form-data",
				fields: [
					{ key: "t", value: "x", enabled: true },
					{
						key: "f",
						value: "",
						enabled: true,
						type: "file",
						src: "/a",
						unresolved: derived,
					},
				],
			},
		});
		const body = req.body as unknown as { fields: Record<string, unknown>[] };
		expect(body.fields[0]).not.toHaveProperty("unresolved");
		expect(body.fields[1]).toHaveProperty("unresolved", derived);
	});

	it("leaves a body with no file alone", () => {
		const body = { mode: "json", content: "{}" };
		expect(RequestTransformer.toFrontend({ ...base, body }).body).toEqual(body);
	});
});
