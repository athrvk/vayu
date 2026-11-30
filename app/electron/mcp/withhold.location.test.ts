/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The `Location` and `Content-Location` rule of the run-output mask (#4052), in its own file
 * because `withhold.test.ts` is held at its recorded size. The engine's twin is
 * `ARecordMasksACredentialQueryValueInALocationHeader` in `vayu_extensions_test.cpp`.
 *
 * A redirect that echoes the query puts the credential in a `Location`, which is no secret name,
 * so its value is masked as the record's own `url` is, in a line list and in a folded map.
 *
 * A value's fragment is read as a query too (an implicit-grant redirect carries `#access_token=`),
 * with or without a query before it, as the engine's `redact_url_credentials` does.
 *
 * Mutation check: drop the `URL_VALUED_HEADERS` branch from `withholdHeaderValue` in `withhold.ts`
 * and every credential case fails; hand `maskRunUrl` no `here.authQueryNames` and "masks the
 * parameter auth wrote" fails; call `maskRunUrl` in place of `maskLocationUrl` and the fragment
 * cases fail; check the URL rule before the credential rule and "masks a
 * credential header named Location" fails.
 */

import { describe, expect, test } from "vitest";
import { withholdRunOutput, type RunOutputRule } from "./withhold.js";

const rule: RunOutputRule = { forms: [], apiKeyHeaders: [] };

describe("a Location or Content-Location value that echoes the query (#4052)", () => {
	const hopWith = (name: string, value: string) => ({
		status: 302,
		headerLines: [{ name, value }],
	});
	const hopValue = (name: string, value: string, record: object = {}) => {
		const masked = withholdRunOutput(
			{ ...record, redirects: [hopWith(name, value)] },
			rule
		) as {
			redirects: Array<ReturnType<typeof hopWith>>;
		};
		return masked.redirects[0].headerLines[0].value;
	};

	test.each([
		["Location", "https://x.test/p?api_key=SECRET", "https://x.test/p?api_key=<redacted>"],
		[
			"location",
			"https://x.test/p?access_token=AT&page=2",
			"https://x.test/p?access_token=<redacted>&page=2",
		],
		["Content-Location", "https://x.test/p?token=T", "https://x.test/p?token=<redacted>"],
		[" LOCATION ", "https://x.test/p?api_key=SECRET", "https://x.test/p?api_key=<redacted>"],
		["Location", "https://u:pw@x.test/p", "https://u@x.test/p"],
		["Location", "https://h/cb#access_token=S", "https://h/cb#access_token=<redacted>"],
		["Location", "https://h/cb?a=1#access_token=S", "https://h/cb?a=1#access_token=<redacted>"],
		[
			"Location",
			"https://h/cb?token=Q#state=x&id_token=I",
			"https://h/cb?token=<redacted>#state=x&id_token=<redacted>",
		],
	])("masks a hop's %s line value %s", (name, value, expected) => {
		expect(hopValue(name, value)).toBe(expected);
	});

	test("masks the parameter auth wrote, in a hop's line and in the final response's map and lines", () => {
		const echoed = "https://x.test/p?sid=live-session-9&page=2";
		const masked = "https://x.test/p?sid=<redacted>&page=2";
		expect(hopValue("Location", echoed, { authQueryParam: "sid" })).toBe(masked);
		expect(hopValue("Location", echoed)).toBe(echoed);
		expect(
			hopValue("Location", "https://x.test/p#sid=live-session-9", { authQueryParam: "sid" })
		).toBe("https://x.test/p#sid=<redacted>");
		expect(
			withholdRunOutput(
				{
					authQueryParam: "sid",
					headers: { Location: echoed, Link: echoed },
					headerLines: [{ name: "Content-Location", value: echoed }],
				},
				rule
			)
		).toEqual({
			authQueryParam: "sid",
			headers: { Location: masked, Link: echoed },
			headerLines: [{ name: "Content-Location", value: masked }],
		});
	});

	test("masks a request-side Location row, as the engine masks any header set", () => {
		expect(
			withholdRunOutput(
				{
					requestHeaderLines: [
						{ name: "Content-Location", value: "https://x.test/p?token=T" },
					],
				},
				rule
			)
		).toEqual({
			requestHeaderLines: [
				{ name: "Content-Location", value: "https://x.test/p?token=<redacted>" },
			],
		});
	});

	test.each([
		["a credential-free URL", "https://x.test/p?page=2&sort=asc"],
		["a relative path", "/next?page=2#top"],
		["a credential-free fragment", "https://h/cb?a=1#section=2&top"],
		["an empty credential fragment value", "https://h/cb#access_token="],
		["a lone {{variable}} fragment value", "https://h/cb#access_token={{t}}"],
		["an empty value", ""],
		["a value already marked", "https://x.test/p?api_key=<redacted>"],
		["a lone {{variable}}", "https://x.test/p?api_key={{key}}"],
	])("keeps %s as received", (_label, value) => {
		expect(hopValue("Location", value)).toBe(value);
	});

	test("keeps a row with no value and a value that is not a string", () => {
		const lines = [{ name: "Location" }, { name: "Location", value: 7 }];
		expect(withholdRunOutput({ headerLines: lines }, rule)).toEqual({ headerLines: lines });
	});

	test("masks a credential header named Location by the credential rule first", () => {
		expect(
			withholdRunOutput(
				{
					authHeaders: ["Location"],
					headerLines: [{ name: "Location", value: "https://x.test/p" }],
				},
				rule
			)
		).toEqual({
			authHeaders: ["Location"],
			headerLines: [{ name: "Location", value: "<redacted>" }],
		});
	});
});
