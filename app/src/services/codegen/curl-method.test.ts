/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The curl method flag (#4231). `-X` overrides curl's method string on every hop of a redirect
 * chain, so a POST that follows a 303 would be repeated as POST where the engine sends GET, and
 * `-X HEAD` waits for a body that never comes. The generator writes the method curl infers, or
 * `-I`, and keeps `-X` only where nothing else says it.
 */

import { describe, it, expect } from "vitest";
import { generateCurl, type SnippetRequest } from "./index";
import { parseCommand } from "@/services/curl/parseCurl";

const URL = "https://api.example.com/login";
const JSON_BODY: SnippetRequest["body"] = { mode: "json", content: '{"a":1}' };

/** The command as a shell sees it, continuation lines joined, for the parser. */
function roundTrip(request: SnippetRequest) {
	return parseCommand(generateCurl(request).code.split("\\\n").join(" "));
}

describe("curl - the method flag", () => {
	it("leaves a POST with a body to curl's inference, redirects followed", () => {
		const { code } = generateCurl({ method: "POST", url: URL, body: JSON_BODY });
		expect(code).toContain("-L");
		expect(code).not.toContain("-X");
		expect(code.startsWith(`curl '${URL}'`)).toBe(true);
	});

	it("leaves a bodiless GET to curl's default", () => {
		expect(generateCurl({ method: "GET", url: URL }).code).not.toContain("-X");
	});

	it("writes HEAD as -I, in the first line, never -X HEAD", () => {
		const { code } = generateCurl({ method: "HEAD", url: URL });
		expect(code).not.toContain("-X");
		expect(code.split("\\\n")[0]).toBe(`curl -I '${URL}' `);
	});

	it.each(["PUT", "PATCH", "DELETE", "OPTIONS", "PROPFIND"])("keeps -X for %s", (method) => {
		const { code } = generateCurl({ method, url: URL, body: JSON_BODY });
		expect(code).toContain(`curl -X ${method} '${URL}'`);
	});

	it("keeps -X for a bodiless DELETE", () => {
		expect(generateCurl({ method: "DELETE", url: URL }).code).toContain(
			`curl -X DELETE '${URL}'`
		);
	});

	it.each(["GET", "HEAD"])("keeps -X for a %s that carries a body", (method) => {
		const { code } = generateCurl({ method, url: URL, body: JSON_BODY });
		expect(code).toContain(`curl -X ${method} '${URL}'`);
		expect(code).not.toContain("-I");
	});

	it("reads the method from the case-insensitive input", () => {
		expect(generateCurl({ method: "head", url: URL }).code).toContain("curl -I ");
	});
});

describe("curl - a POST without a body", () => {
	it("keeps -X POST and says curl repeats POST after a 301, 302 or 303", () => {
		const { code, notes } = generateCurl({ method: "POST", url: URL });
		expect(code).toContain(`curl -X POST '${URL}'`);
		expect(notes).toHaveLength(1);
		expect(notes[0]).toContain("301, 302 or 303");
		expect(notes[0]).toContain("repeats POST");
	});

	it("carries no note when redirects are not followed", () => {
		const { code, notes } = generateCurl({ method: "POST", url: URL, followRedirects: false });
		expect(code).toContain(`curl -X POST '${URL}'`);
		expect(notes).toEqual([]);
	});

	it("carries no note when the POST has a body, or is another verb", () => {
		expect(generateCurl({ method: "POST", url: URL, body: JSON_BODY }).notes).toEqual([]);
		expect(generateCurl({ method: "PUT", url: URL }).notes).toEqual([]);
	});

	it("does not mutate the prepared notes it extends", () => {
		const first = generateCurl({ method: "POST", url: URL }).notes;
		const second = generateCurl({ method: "POST", url: URL }).notes;
		expect(second).toEqual(first);
		expect(second).toHaveLength(1);
	});
});

describe("curl - the method survives the generate and parse round trip", () => {
	const cases: Array<[string, SnippetRequest, string]> = [
		["a POST with a body", { method: "POST", url: URL, body: JSON_BODY }, "POST"],
		["a bodiless GET", { method: "GET", url: URL }, "GET"],
		["a HEAD", { method: "HEAD", url: URL }, "HEAD"],
		["a bodiless POST", { method: "POST", url: URL }, "POST"],
		["a PUT with a body", { method: "PUT", url: URL, body: JSON_BODY }, "PUT"],
		["a PATCH", { method: "PATCH", url: URL }, "PATCH"],
		["a DELETE", { method: "DELETE", url: URL }, "DELETE"],
		["a GET with a body", { method: "GET", url: URL, body: JSON_BODY }, "GET"],
	];

	it.each(cases)("%s", (_name, request, method) => {
		expect(roundTrip(request)?.method).toBe(method);
	});
});
