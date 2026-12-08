/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * What one Send hands the session Console (#3634): its rows in execution order,
 * masked before they are stored, a response body's secret values included (#4147; the cases
 * for it are in `console-rows.response-body.test.ts`).
 *
 * Mutation check: mask with `maskSensitiveHeaderValue` alone in `maskedExchange`
 * and "masks a header the engine's logger names" and every fixture-name case
 * but the seven snippet names store the value in clear; pass `[]` for
 * `authHeaders` in `sendRow` and "a custom
 * API-key header named by authHeaders" stores the key in clear; drop the
 * `authQueryParam` extra name and "masks a query name only the send's auth
 * claims" fails; drop the password instead of marking it in
 * `maskUserinfoPassword` and "copies the same cURL as a script request the
 * engine masked" fails; build
 * the rows in `consoleRows` order without the pre/post split and "lists a Send's
 * rows in execution order" fails; drop either `scriptErrorRow` call in
 * `sendConsoleRows` and the matching "a script that threw" case fails; drop
 * the `at` spread in `scriptRequestRow` and "is the time the call began" fails. For the hops
 * (#4009): drop `redirects:` from `maskedExchange` and every Send hop case fails; return the
 * hop's `url` unmasked and the two URL cases fail; return the line's `value` unmasked and "masks a
 * Set-Cookie line" fails; drop `redirects:` from `scriptRequestRow` and "copies the hops the
 * engine masked" fails.
 *
 * Mutation check for a `Location` that echoes the query (#4052): drop the `URL_VALUED_HEADERS`
 * branch in `maskedHeaderValue` and every case in "a Location that echoes the query" holding a
 * credential fails, the final response's one included; pass no `authQueryParam` to `maskedHeaders`
 * for `responseHeaders` and "masks the final response's own Location" fails, to `maskedRedirects`
 * or `maskedHeaderValue` and "masks the query name only the send's auth claims" fails.
 *
 * Mutation check for secret variables (#4016): drop the masker from the Send row's URL in
 * `sendRow` and "a query parameter" fails; from `maskedExchange`'s request headers or request body
 * and the matching case fails, the body one beside "leaves no prefix of a secret"; from
 * `scriptRequestRow`'s URL, headers, body or line and "a script request" fails; build the masker
 * with `SECRET_UI_MASK` in `consoleSecretMasker` and every case reads `••••`, not the marker. Drop
 * the `maskRedirectHops` call from `maskedRedirects` and the Send's two hop cases fail; from
 * `scriptRequestRow` and the script request's hop case fails; make `maskRedirectHops` leave the
 * header lines alone and the Location and Set-Cookie case fails. Drop the `secretMaskedValues` from
 * `maskedExchange`'s `responseHeaders` and "a Send's Location and custom headers" fails;
 * from `scriptRequestRow`'s and "a script request's final response headers" fails; the `masker.apply`
 * from `scriptRow`'s message and "a console line" fails, from either `scriptErrorRow` argument or
 * its apply and "the error a pre-request or post-response script threw" fails, from either
 * `errorMessage` and "a failed Send's error message" fails.
 *
 * Mutation check for a secret a storage cap cut (#4060): drop `response.rawRequestTruncated` from
 * `maskedExchange`'s `secretMaskedBody` call and the three frame cut cases and "masks that same last
 * character" fail; drop `record.request.bodyTruncated` from `scriptRequestRow` and "is the marker
 * when the engine cut the body" fails; mask every body's tail (`applyCut` for all) and both "left as
 * stored" cases fail.
 *
 * Mutation check for a binary response body (#4011): return `undefined` for a `rawBytes` response
 * in `sendResponseBody` and "marks a binary body as not kept" fails; drop the `bytes` from the
 * marker and its size assertion fails; mark a response with no `rawBytes` and "keeps a text body"
 * and "keeps no marker for an empty body" fail.
 *
 * Mutation check for the request name (#4008): drop `...requestOrigin(send)` from `sendRow` and the
 * Send row of "carries the request's name" fails; pass `{}` for the origin of `scriptRow`, the
 * pre or post `scriptErrorRow` call, and the line, script-request or error-line expectation of
 * that case fails; return the name for an empty string in `requestOrigin` and "draws nothing for
 * an unnamed request" fails.
 *
 * Mutation check for an MCP reply (#4129): drop the `mcp` spread from `maskedExchange` and "keeps
 * the fact for a response with an mcp node" fails; drop the `responseBodyPartial` spread and "marks
 * a capped or truncated body as partial" fails; set either for a response without the fact and the
 * "leaves ... off" cases fail.
 */

import { beforeEach, describe, expect, it } from "vitest";
import type { ConsoleLogEntry, RedirectHop, ScenarioStepEvent, ScriptRequestRecord } from "@/types";
import type { ResponseState } from "@/modules/request-builder/types";
import {
	CONSOLE_BODY_MAX_CHARS,
	useConsoleStore,
	type ConsoleScriptRequestRow,
	type ConsoleSendRow,
} from "@/stores/console-store";
import { appendSendToConsole, sendConsoleRows, type CompletedSend } from "./console-rows";
import { stepConsoleRow } from "./step-row";
import { consoleRowCurl } from "./console-curl";
import { ENGINE_READING_GUARDS, fromRepoRoot } from "@/lib/routed-inputs.testkit";
import { readFileSync } from "node:fs";

const RAW_REQUEST =
	"POST /token HTTP/1.1\r\nHost: api.test\r\nAuthorization: Bearer T\r\n\r\n" +
	'{"grant":"password","password":"hunter2"}';

const response = (overrides: Partial<ResponseState> = {}): ResponseState => ({
	status: 200,
	statusText: "OK",
	headers: { "content-type": "application/json", "set-cookie": "sid=abc" },
	requestHeaders: {
		Authorization: "Bearer T",
		"X-Tenant-Key": "tenant-secret",
		Accept: "application/json",
	},
	rawRequest: RAW_REQUEST,
	body: '{\n  "token": "issued"\n}',
	bodyRaw: '{"token":"issued"}',
	size: 18,
	time: 42,
	timing: { totalMs: 42, dnsMs: 1, connectMs: 2, tlsMs: 3, firstByteMs: 30, downloadMs: 6 },
	authHeaders: ["X-Tenant-Key"],
	...overrides,
});

const send = (overrides: Partial<CompletedSend> = {}): CompletedSend => ({
	method: "POST",
	url: "https://alice:pw@api.test/token?access_token=AT&page=2",
	response: response({ authQueryParam: "access_token" }),
	requestId: "req_1",
	secrets: [],
	...overrides,
});

const record = (source: "pre" | "test", url: string): ScriptRequestRecord => ({
	source,
	status: 201,
	statusText: "Created",
	totalMs: 9,
	dnsMs: 1,
	request: {
		method: "POST",
		url,
		headers: { Authorization: "<redacted>" },
		body: "client_id=x",
	},
	response: { headers: { "content-type": "text/plain" }, body: "ok", bodyBytes: 2 },
});

const logs: ConsoleLogEntry[] = [
	{ source: "pre", level: "log", message: "fetching a token" },
	{ source: "pre", level: "info", message: "POST http://localhost:4000/t 201", scriptRequest: 0 },
	{ source: "test", level: "warn", message: "slow" },
	{ source: "test", level: "log", message: "GET http://localhost:4000/c 201", scriptRequest: 1 },
];

describe("sendConsoleRows", () => {
	it("lists a Send's rows in execution order: pre-request, the Send, post-response", () => {
		const rows = sendConsoleRows(
			send({
				response: response({
					consoleLogs: logs,
					scriptRequests: [
						record("pre", "http://localhost:4000/t"),
						record("test", "http://localhost:4000/c"),
					],
				}),
			})
		);

		expect(rows.map((row) => `${row.kind}${"source" in row ? `:${row.source}` : ""}`)).toEqual([
			"line:pre",
			"scriptRequest:pre",
			"send",
			"line:test",
			"scriptRequest:test",
		]);
		// The script request stands in for its summary line, which it carries.
		const pre = rows[1] as ConsoleScriptRequestRow;
		expect(pre).toMatchObject({
			url: "http://localhost:4000/t",
			status: 201,
			timeMs: 9,
			sizeBytes: 2,
			line: "POST http://localhost:4000/t 201",
			requestId: "req_1",
		});
		// Kept as the engine wrote it: already masked, and not judged again.
		expect(pre.exchange.requestHeaders).toEqual({ Authorization: "<redacted>" });
		expect(pre.exchange.requestBody).toEqual({ text: "client_id=x" });
		expect(pre.exchange.timing).toMatchObject({ totalMs: 9, dnsMs: 1 });
	});

	describe("the request's name (#4008)", () => {
		const scripted = (overrides: Partial<ResponseState> = {}) =>
			response({
				consoleLogs: logs,
				scriptRequests: [
					record("pre", "http://localhost:4000/t"),
					record("test", "http://localhost:4000/c"),
				],
				preScriptError: "pre boom",
				postScriptError: "post boom",
				...overrides,
			});

		it("is carried by every row a Send contributes", () => {
			const rows = sendConsoleRows(
				send({ requestName: "Create order", response: scripted() })
			);

			// Two script requests, two console lines, two error lines and the Send itself.
			expect(rows.map((row) => row.kind).sort()).toEqual([
				"line",
				"line",
				"line",
				"line",
				"scriptRequest",
				"scriptRequest",
				"send",
			]);
			for (const row of rows) {
				expect(row).toMatchObject({ requestId: "req_1", requestName: "Create order" });
			}
		});

		it.each([undefined, ""])("draws nothing for an unnamed request (%j)", (requestName) => {
			const rows = sendConsoleRows(send({ requestName, response: scripted() }));

			expect(rows).toHaveLength(7);
			for (const row of rows) expect(row).not.toHaveProperty("requestName");
		});
	});

	describe("a script request's time (#3680)", () => {
		const timeOf = (startedAt: number | undefined) => {
			const rows = sendConsoleRows(
				send({
					response: response({
						scriptRequests: [
							{ ...record("pre", "http://localhost:4000/t"), startedAt },
						],
					}),
				})
			);
			return rows.find((row) => row.kind === "scriptRequest")?.at;
		};

		it("is the time the call began", () => {
			expect(timeOf(1_700_000_000_000)).toBe(1_700_000_000_000);
		});

		it.each([undefined, Number.NaN, Number.POSITIVE_INFINITY])(
			"is left to the ring when startedAt is %s",
			(startedAt) => {
				expect(timeOf(startedAt)).toBeUndefined();
			}
		);

		it("leaves the Send to the ring's append time", () => {
			const rows = sendConsoleRows(send());
			expect(rows.map((row) => row.at)).toEqual([undefined]);
		});
	});

	describe("a script that threw (#3673)", () => {
		const shape = (rows: ReturnType<typeof sendConsoleRows>) =>
			rows.map((row) => `${row.kind}${"level" in row ? `:${row.level}` : ""}`);

		it("lists a pre-request error as an error line after the pre rows, before the Send", () => {
			const rows = sendConsoleRows(
				send({
					response: response({
						consoleLogs: [{ source: "pre", level: "log", message: "before the throw" }],
						preScriptError:
							"Collection pre-request script failed - boom is not defined",
					}),
				})
			);

			expect(shape(rows)).toEqual(["line:log", "line:error", "send"]);
			expect(rows[1]).toEqual({
				kind: "line",
				source: "pre",
				level: "error",
				message: "Collection pre-request script failed - boom is not defined",
				requestId: "req_1",
			});
		});

		it("lists a post-response error as an error line after the post rows", () => {
			const rows = sendConsoleRows(
				send({
					response: response({
						consoleLogs: [{ source: "test", level: "warn", message: "after the send" }],
						scriptRequests: [record("test", "http://localhost:4000/c")],
						postScriptError: "ReferenceError: nope is not defined",
					}),
				})
			);

			expect(shape(rows)).toEqual(["send", "line:warn", "scriptRequest", "line:error"]);
			expect(rows[3]).toMatchObject({
				kind: "line",
				source: "test",
				level: "error",
				message: "ReferenceError: nope is not defined",
			});
		});

		it("lists both errors, each on its own side of the Send", () => {
			const rows = sendConsoleRows(
				send({
					response: response({
						preScriptError: "pre boom",
						postScriptError: "post boom",
					}),
				})
			);

			expect(shape(rows)).toEqual(["line:error", "send", "line:error"]);
			expect(rows.map((row) => ("message" in row ? row.message : ""))).toEqual([
				"pre boom",
				"",
				"post boom",
			]);
		});

		it("adds no row for an empty error", () => {
			const rows = sendConsoleRows(
				send({ response: response({ preScriptError: "", postScriptError: undefined }) })
			);
			expect(shape(rows)).toEqual(["send"]);
		});
	});

	it("draws a Send with no script output as its one row", () => {
		const rows = sendConsoleRows(send());
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			kind: "send",
			method: "POST",
			status: 200,
			statusText: "OK",
			timeMs: 42,
			sizeBytes: 18,
			requestId: "req_1",
		});
	});

	describe("masking before the ring", () => {
		const row = () => sendConsoleRows(send())[0] as ConsoleSendRow;

		it("masks an Authorization header", () => {
			expect(row().exchange.requestHeaders.Authorization).toBe("<redacted>");
		});

		it("masks a custom API-key header named by authHeaders", () => {
			expect(row().exchange.requestHeaders["X-Tenant-Key"]).toBe("<redacted>");
			expect(row().exchange.requestHeaders.Accept).toBe("application/json");
		});

		it("masks a credential the response set", () => {
			expect(row().exchange.responseHeaders["set-cookie"]).toBe("<redacted>");
		});

		it("masks an auth-written access_token and a user:pass@ password in the URL", () => {
			expect(row().url).toBe(
				"https://alice:<redacted>@api.test/token?access_token=<redacted>&page=2"
			);
		});

		// The engine writes a script request's URL as `user:<redacted>@host`
		// (#3672), so a Send row in the old `user@host` form copied as
		// `-u 'alice:'` beside `-u 'alice:<redacted>'` for the same request.
		it("copies the same cURL as a script request the engine masked", () => {
			const engineMasked: ConsoleScriptRequestRow = {
				kind: "scriptRequest",
				source: "pre",
				method: "POST",
				url: "https://alice:<redacted>@api.test/token?access_token=<redacted>&page=2",
				status: 200,
				timeMs: 1,
				sizeBytes: 0,
				exchange: { requestHeaders: {}, responseHeaders: {} },
			};
			const sendCurl = consoleRowCurl({
				...row(),
				exchange: { requestHeaders: {}, responseHeaders: {} },
			});
			expect(sendCurl).toContain("-u 'alice:<redacted>'");
			expect(sendCurl).toBe(consoleRowCurl(engineMasked));
		});

		it("masks a query name only the send's auth claims", () => {
			const masked = sendConsoleRows(
				send({
					url: "https://api.test/p?tenant=S",
					response: response({ authQueryParam: "tenant" }),
				})
			)[0] as ConsoleSendRow;
			expect(masked.url).toBe("https://api.test/p?tenant=<redacted>");
		});

		it("masks a header the engine's logger names and the snippet list does not", () => {
			const masked = sendConsoleRows(
				send({
					response: response({
						requestHeaders: {
							apikey: "K-1",
							Token: "T-1",
							"X-Plain": "visible",
							Cookie: "",
						},
					}),
				})
			)[0] as ConsoleSendRow;
			expect(masked.exchange.requestHeaders).toEqual({
				apikey: "<redacted>",
				Token: "<redacted>",
				"X-Plain": "visible",
				Cookie: "",
			});
		});

		it("keeps the copied cURL free of those values", () => {
			const masked = sendConsoleRows(
				send({
					response: response({
						requestHeaders: { apikey: "K-1", token: "T-1", "X-Plain": "visible" },
					}),
				})
			)[0] as ConsoleSendRow;
			const code = consoleRowCurl(masked);
			expect(code).not.toContain("K-1");
			expect(code).not.toContain("T-1");
			expect(code).toContain("visible");
		});

		it("keeps a challenge header the server sent", () => {
			const masked = sendConsoleRows(
				send({
					response: response({
						status: 401,
						headers: {
							"WWW-Authenticate": 'Bearer realm="api"',
							"Proxy-Authenticate": "Basic",
							"Authentication-Info": "nextnonce=1",
						},
					}),
				})
			)[0] as ConsoleSendRow;
			expect(masked.exchange.responseHeaders).toEqual({
				"WWW-Authenticate": 'Bearer realm="api"',
				"Proxy-Authenticate": "Basic",
				"Authentication-Info": "nextnonce=1",
			});
		});

		describe("every name the engine fixture lists", () => {
			const [fixturePath] =
				ENGINE_READING_GUARDS.consoleHeaderMasking.paths.map(fromRepoRoot);
			const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as {
				secretFieldNames: string[];
				challengeHeaderNames: string[];
			};
			const isChallenge = (name: string) =>
				fixture.challengeHeaderNames.includes(name.toLowerCase());
			const sentWith = (name: string) =>
				(
					sendConsoleRows(
						send({
							response: response({
								requestHeaders: { [name]: "V-1" },
								authHeaders: [],
							}),
						})
					)[0] as ConsoleSendRow
				).exchange.requestHeaders[name];

			it("read a non-empty fixture", () => {
				expect(fixture.secretFieldNames.length).toBeGreaterThan(0);
				expect(fixture.challengeHeaderNames.length).toBeGreaterThan(0);
			});

			it.each(fixture.secretFieldNames.filter((name) => !isChallenge(name)))(
				"masks %s",
				(name) => {
					expect(sentWith(name)).toBe("<redacted>");
				}
			);

			it.each(fixture.challengeHeaderNames)("keeps %s", (name) => {
				expect(sentWith(name)).toBe("V-1");
			});
		});

		it("keeps both bodies intact", () => {
			expect(row().exchange.requestBody).toEqual({
				text: '{"grant":"password","password":"hunter2"}',
			});
			expect(row().exchange.responseBody).toEqual({ text: '{"token":"issued"}' });
		});
	});

	describe("the hops a Send followed (#4009)", () => {
		const hop = (overrides: Partial<RedirectHop> = {}): RedirectHop => ({
			status: 302,
			statusText: "Found",
			url: "https://bob:hop-pass@api.test/start?access_token=AT&page=1",
			headerLines: [
				{ name: "Location", value: "https://api.test/next" },
				{ name: "Set-Cookie", value: "sid=hop-cookie; Path=/" },
				{ name: "Set-Cookie", value: "theme=dark" },
				{ name: "X-Tenant-Key", value: "hop-tenant" },
				{ name: "WWW-Authenticate", value: 'Bearer realm="api"' },
			],
			...overrides,
		});
		const hopsOf = (overrides: Partial<ResponseState>) => {
			const sent = send({
				response: response({ authQueryParam: "access_token", ...overrides }),
			});
			return (sendConsoleRows(sent)[0] as ConsoleSendRow).exchange.redirects;
		};

		it("keeps the hops, in order", () => {
			const second = hop({ status: 301, statusText: "Moved", url: "https://api.test/b" });
			const hops = hopsOf({ redirects: [hop(), second] });
			expect(hops?.map((kept) => kept.status)).toEqual([302, 301]);
			expect(hops?.[1].url).toBe("https://api.test/b");
		});

		it("masks a userinfo password and a credential query value in a hop's URL", () => {
			expect(hopsOf({ redirects: [hop()] })?.[0].url).toBe(
				"https://bob:<redacted>@api.test/start?access_token=<redacted>&page=1"
			);
		});

		it("masks the query name only the send's auth claims, in a hop's URL as in the row's", () => {
			const hops = hopsOf({
				authQueryParam: "tenant",
				redirects: [hop({ url: "https://api.test/s?tenant=T&page=1" })],
			});
			expect(hops?.[0].url).toBe("https://api.test/s?tenant=<redacted>&page=1");
		});

		it("masks a Set-Cookie line, each repeat on its own, and a name the send's auth wrote", () => {
			const lines = hopsOf({ redirects: [hop()] })?.[0].headerLines;
			expect(lines).toEqual([
				{ name: "Location", value: "https://api.test/next" },
				{ name: "Set-Cookie", value: "<redacted>" },
				{ name: "Set-Cookie", value: "<redacted>" },
				{ name: "X-Tenant-Key", value: "<redacted>" },
				{ name: "WWW-Authenticate", value: 'Bearer realm="api"' },
			]);
		});

		describe("a Location that echoes the query (#4052)", () => {
			const locationOf = (
				name: string,
				value: string,
				overrides: Partial<ResponseState> = {}
			) =>
				hopsOf({
					redirects: [hop({ headerLines: [{ name, value }] })],
					...overrides,
				})?.[0].headerLines[0].value;

			it.each([
				[
					"Location",
					"https://api.test/x?api_key=SECRET",
					"https://api.test/x?api_key=<redacted>",
				],
				[
					"location",
					"https://api.test/x?access_token=AT&page=2",
					"https://api.test/x?access_token=<redacted>&page=2",
				],
				[
					"Content-Location",
					"https://api.test/x?token=T",
					"https://api.test/x?token=<redacted>",
				],
				[
					" LOCATION ",
					"https://api.test/x?api_key=SECRET",
					"https://api.test/x?api_key=<redacted>",
				],
				["Location", "https://u:pw@api.test/x", "https://u:<redacted>@api.test/x"],
			])("masks a hop's %s value, %s", (name, value, expected) => {
				expect(locationOf(name, value)).toBe(expected);
			});

			it("masks the query name only the send's auth claims", () => {
				expect(
					locationOf("Location", "https://api.test/x?tenant=T&page=1", {
						authQueryParam: "tenant",
					})
				).toBe("https://api.test/x?tenant=<redacted>&page=1");
				expect(
					locationOf("Location", "https://api.test/x?tenant=T&page=1", {
						authQueryParam: undefined,
					})
				).toBe("https://api.test/x?tenant=T&page=1");
			});

			it.each([
				["a credential-free URL", "https://api.test/x?page=2&sort=asc"],
				["a relative path", "/next?page=2#top"],
				["an empty value", ""],
				["a value already marked", "https://api.test/x?api_key=<redacted>"],
				["a lone {{variable}}", "https://api.test/x?api_key={{key}}"],
			])("keeps %s as received", (_label, value) => {
				expect(locationOf("Location", value)).toBe(value);
			});

			it("leaves a header that merely carries a URL in its value to the by-name rules", () => {
				expect(locationOf("Referer", "https://api.test/x?api_key=SECRET")).toBe(
					"https://api.test/x?api_key=SECRET"
				);
			});

			it("masks the final response's own Location and Content-Location as a hop's", () => {
				const sent = send({
					response: response({
						authQueryParam: "tenant",
						headers: {
							Location: "https://api.test/x?api_key=SECRET&page=2",
							"content-location": "https://api.test/y?tenant=T",
							Link: "https://api.test/z?api_key=SECRET",
						},
					}),
				});
				const headers = (sendConsoleRows(sent)[0] as ConsoleSendRow).exchange
					.responseHeaders;
				expect(headers.Location).toBe("https://api.test/x?api_key=<redacted>&page=2");
				expect(headers["content-location"]).toBe("https://api.test/y?tenant=<redacted>");
				expect(headers.Link).toBe("https://api.test/z?api_key=SECRET");
			});
		});

		it("keeps a hop with no URL without inventing one", () => {
			const bare = hop();
			delete bare.url;
			expect(hopsOf({ redirects: [bare] })?.[0]).not.toHaveProperty("url");
		});

		it("keeps no list for a Send that followed nothing", () => {
			expect(hopsOf({ redirects: undefined })).toBeUndefined();
			expect(hopsOf({ redirects: [] })).toBeUndefined();
		});
	});

	describe("a script request's hops (#4009)", () => {
		const masked: RedirectHop = {
			status: 302,
			statusText: "Found",
			url: "https://bob:<redacted>@api.test/start?access_token=<redacted>",
			headerLines: [{ name: "Set-Cookie", value: "<redacted>" }],
		};

		const exchangeOf = (redirects: RedirectHop[] | undefined) => {
			const base = record("pre", "http://localhost:4000/t");
			const called = { ...base, response: { ...base.response, redirects } };
			const rows = sendConsoleRows(
				send({ response: response({ scriptRequests: [called] }) })
			);
			return (rows[0] as ConsoleScriptRequestRow).exchange;
		};

		it("copies the hops the engine masked, as written", () => {
			expect(exchangeOf([masked]).redirects).toEqual([masked]);
		});

		it("keeps no list for a call that followed nothing", () => {
			expect(exchangeOf(undefined).redirects).toBeUndefined();
			expect(exchangeOf([]).redirects).toBeUndefined();
		});
	});

	it("keeps no response body for a send that failed before an answer", () => {
		const rows = sendConsoleRows(
			send({
				response: response({
					status: 0,
					headers: {},
					body: "connection refused",
					bodyRaw: undefined,
					errorCode: "CONNECTION_FAILED",
					errorMessage: "connection refused",
				}),
			})
		);
		const failed = rows[0] as ConsoleSendRow;
		expect(failed).toMatchObject({ status: 0, errorCode: "CONNECTION_FAILED" });
		expect(failed.exchange.responseBody).toBeUndefined();
	});
});

describe("a binary response body (#4011)", () => {
	const png = (): ResponseState =>
		response({
			headers: { "content-type": "image/png" },
			body: "",
			bodyRaw: undefined,
			size: 70,
			rawBytes: { data: new Uint8Array(70), isText: false },
		});
	const bodyOfSend = (overrides: Partial<ResponseState>) =>
		(sendConsoleRows(send({ response: { ...png(), ...overrides } }))[0] as ConsoleSendRow)
			.exchange.responseBody;

	it("marks a binary body as not kept, with its size and no text", () => {
		expect(bodyOfSend({})).toEqual({ text: "", omitted: { reason: "binary", bytes: 70 } });
	});

	it("keeps a text body whole, with no marker", () => {
		expect(
			bodyOfSend({ rawBytes: undefined, body: "hello", bodyRaw: "hello", size: 5 })
		).toEqual({ text: "hello" });
	});

	it("keeps a text body in a non-UTF-8 charset, whose bytes are decoded text", () => {
		expect(
			bodyOfSend({
				rawBytes: { data: new Uint8Array(5), isText: true },
				body: "caf\u00e9",
				bodyRaw: "caf\u00e9",
				size: 5,
			})
		).toEqual({ text: "caf\u00e9" });
	});

	it("keeps no marker for an empty body", () => {
		expect(bodyOfSend({ rawBytes: undefined, body: "", size: 0 })).toBeUndefined();
	});

	it("stays unmarked on a failure that received no header block", () => {
		expect(
			bodyOfSend({ headers: {}, status: 0, errorCode: "CONNECTION_FAILED" })
		).toBeUndefined();
	});
});

/**
 * Mutation checks: drop `maskStoredText` from `mcpOf` and the masked-response case fails; read
 * `mcp.response` whatever `responseTruncated` says and the cut case fails.
 */
describe("an MCP reply (#4129)", () => {
	const exchangeOf = (overrides: Partial<ResponseState>) =>
		(sendConsoleRows(send({ response: response(overrides) }))[0] as ConsoleSendRow).exchange;

	it("keeps the fact for a response with an mcp node, the healthy empty one included", () => {
		expect(exchangeOf({ mcp: {} }).mcp).toEqual({});
	});

	it("keeps an event stream's final response, masked as a body is (#4234)", () => {
		const reply = '{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"k1"}]}}';
		const rows = sendConsoleRows(
			send({ response: response({ mcp: { response: reply } }), secrets: ["k1"] })
		);

		expect((rows[0] as ConsoleSendRow).exchange.mcp).toEqual({
			response: { text: reply.replace("k1", "<redacted>") },
		});
	});

	it("keeps no final response that storage cut, the fact alone", () => {
		expect(exchangeOf({ mcp: { response: '{"id"', responseTruncated: true } }).mcp).toEqual({});
	});

	it("marks a request body whose frame storage cut as partial, and no other", () => {
		expect(exchangeOf({ mcp: {}, rawRequestTruncated: true }).requestBodyPartial).toBe(true);
		expect("requestBodyPartial" in exchangeOf({ mcp: {} })).toBe(false);
	});

	it("leaves the fact off for a response without the node", () => {
		expect(exchangeOf({}).mcp).toBeUndefined();
		expect("mcp" in exchangeOf({})).toBe(false);
	});

	it.each([
		["the engine capped", { bodyCapped: true }],
		["storage truncated", { bodyTruncated: true }],
	])("marks a body %s as partial", (_reason, partial) => {
		expect(exchangeOf({ mcp: {}, ...partial }).responseBodyPartial).toBe(true);
	});

	it("leaves a whole body unmarked, whatever the cap flags say", () => {
		expect("responseBodyPartial" in exchangeOf({ mcp: {} })).toBe(false);
		expect("responseBodyPartial" in exchangeOf({ mcp: {}, bodyCapped: false })).toBe(false);
	});
});

describe("a secret variable's value (#4016)", () => {
	const SECRET = "s3cr3t/key";
	// The query-component spelling of it, as a URL the engine dialled carries it.
	const ENCODED = "s3cr3t%2Fkey";
	const withSecret = (overrides: Partial<CompletedSend> = {}) =>
		send({
			url: `https://api.test/v1/acct?tenant=${ENCODED}&page=2`,
			response: response({
				requestHeaders: { "X-Trace": `id-${SECRET}`, Accept: "application/json" },
				rawRequest: `POST /v1/acct HTTP/1.1\r\nHost: api.test\r\n\r\n{"key":"${SECRET}"}`,
				bodyRaw: `{"echo":"${SECRET}"}`,
				authHeaders: [],
			}),
			secrets: [SECRET],
			...overrides,
		});
	const sendOf = (rows: ReturnType<typeof sendConsoleRows>) =>
		rows.find((row) => row.kind === "send") as ConsoleSendRow;

	it("is the marker in a query parameter auth did not write", () => {
		expect(sendOf(sendConsoleRows(withSecret())).url).toBe(
			"https://api.test/v1/acct?tenant=<redacted>&page=2"
		);
	});

	it("is the marker inside a header no name rule masks", () => {
		const { requestHeaders } = sendOf(sendConsoleRows(withSecret())).exchange;
		expect(requestHeaders).toEqual({ "X-Trace": "id-<redacted>", Accept: "application/json" });
	});

	it("is the marker in the request body and in the server's response body (#4147)", () => {
		const { exchange } = sendOf(sendConsoleRows(withSecret()));
		expect(exchange.requestBody).toEqual({ text: '{"key":"<redacted>"}' });
		expect(exchange.responseBody).toEqual({ text: '{"echo":"<redacted>"}' });
	});

	it("is the marker on a script request of that Send: URL, headers, body and line", () => {
		const scripted: ScriptRequestRecord = {
			...record("pre", `http://localhost:4000/t?k=${ENCODED}`),
			request: {
				method: "POST",
				url: `http://localhost:4000/t?k=${ENCODED}`,
				sentHeaders: { "X-Key": SECRET },
				body: `client_secret=${SECRET}`,
			},
		};
		const rows = sendConsoleRows(
			withSecret({
				response: response({
					consoleLogs: [
						{
							source: "pre",
							level: "info",
							message: `POST http://localhost:4000/t?k=${ENCODED} 201`,
							scriptRequest: 0,
						},
					],
					scriptRequests: [scripted],
				}),
			})
		);
		const row = rows.find((r) => r.kind === "scriptRequest") as ConsoleScriptRequestRow;
		expect(row.url).toBe("http://localhost:4000/t?k=<redacted>");
		expect(row.line).toBe("POST http://localhost:4000/t?k=<redacted> 201");
		expect(row.exchange.requestHeaders).toEqual({ "X-Key": "<redacted>" });
		expect(row.exchange.requestBody).toEqual({ text: "client_secret=<redacted>" });
	});

	describe("in a followed hop", () => {
		const hopUrl = `https://api.test/${SECRET}/start?tenant=${ENCODED}&page=1`;
		const hop = (): RedirectHop => ({
			status: 302,
			statusText: "Found",
			url: hopUrl,
			headerLines: [
				{ name: "Location", value: `https://api.test/next?tenant=${ENCODED}` },
				{ name: "Set-Cookie", value: `sid=${SECRET}; Path=/` },
				{ name: "X-Request-Id", value: "req-1" },
			],
		});
		const sendHops = (overrides: Partial<CompletedSend> = {}) =>
			sendOf(
				sendConsoleRows(
					withSecret({
						...overrides,
						response: response({ redirects: [hop()], authHeaders: [] }),
					})
				)
			).exchange.redirects;
		const scriptHops = (secrets: string[]) => {
			const base = record("pre", "http://localhost:4000/t");
			const called = { ...base, response: { ...base.response, redirects: [hop()] } };
			const rows = sendConsoleRows(
				withSecret({ secrets, response: response({ scriptRequests: [called] }) })
			);
			return (rows.find((r) => r.kind === "scriptRequest") as ConsoleScriptRequestRow)
				.exchange.redirects;
		};

		it("is the marker in a Send's hop URL, in a path segment and in a query parameter", () => {
			expect(sendHops()?.[0].url).toBe(
				"https://api.test/<redacted>/start?tenant=<redacted>&page=1"
			);
		});

		it("is the marker in a hop's Location and in any other line that holds it verbatim", () => {
			expect(sendHops()?.[0].headerLines).toEqual([
				{ name: "Location", value: "https://api.test/next?tenant=<redacted>" },
				{ name: "Set-Cookie", value: "<redacted>" },
				{ name: "X-Request-Id", value: "req-1" },
			]);
		});

		it("is the marker in a script request's hop, which the engine masked by name alone", () => {
			const [first] = scriptHops([SECRET]) ?? [];
			expect(first.url).toBe("https://api.test/<redacted>/start?tenant=<redacted>&page=1");
			expect(first.headerLines[0].value).toBe("https://api.test/next?tenant=<redacted>");
			expect(first.headerLines[2].value).toBe("req-1");
		});

		it("keeps a hop as received when the variable is not secret", () => {
			const [first] = sendHops({ secrets: [] }) ?? [];
			expect(first.url).toBe(hopUrl);
			expect(first.headerLines[0].value).toBe(`https://api.test/next?tenant=${ENCODED}`);
			expect(scriptHops([])?.[0].url).toBe(hopUrl);
		});

		it("masks the Send's hop and leaves the stored response untouched", () => {
			const sent = withSecret({ response: response({ redirects: [hop()] }) });
			sendConsoleRows(sent);
			expect(sent.response.redirects?.[0].url).toBe(hopUrl);
		});
	});

	describe("in the final response's own headers", () => {
		const echoed = {
			Location: `https://api.test/next?tenant=${ENCODED}`,
			"X-Session": `sid=${SECRET}; Path=/`,
			"X-Echo": `id-${SECRET}`,
			"X-Request-Id": "req-1",
		};
		const sendHeaders = (secrets: string[]) =>
			sendOf(
				sendConsoleRows(
					withSecret({
						secrets,
						response: response({ headers: echoed, authHeaders: [] }),
					})
				)
			).exchange.responseHeaders;
		const scriptHeaders = (secrets: string[]) => {
			const base = record("pre", "http://localhost:4000/t");
			const called = { ...base, response: { ...base.response, headers: echoed } };
			const rows = sendConsoleRows(
				withSecret({ secrets, response: response({ scriptRequests: [called] }) })
			);
			return (rows.find((r) => r.kind === "scriptRequest") as ConsoleScriptRequestRow)
				.exchange.responseHeaders;
		};

		it("is the marker in a Send's Location and custom headers", () => {
			expect(sendHeaders([SECRET])).toEqual({
				Location: "https://api.test/next?tenant=<redacted>",
				"X-Session": "sid=<redacted>; Path=/",
				"X-Echo": "id-<redacted>",
				"X-Request-Id": "req-1",
			});
		});

		it("is the marker in a script request's final response headers", () => {
			expect(scriptHeaders([SECRET])).toEqual({
				Location: "https://api.test/next?tenant=<redacted>",
				"X-Session": "sid=<redacted>; Path=/",
				"X-Echo": "id-<redacted>",
				"X-Request-Id": "req-1",
			});
		});

		it("keeps them as received when the variable is not secret", () => {
			expect(sendHeaders([])).toEqual(echoed);
			expect(scriptHeaders([])).toEqual(echoed);
		});
	});

	describe("in the text a script printed", () => {
		const scripted = (overrides: Partial<ResponseState>) =>
			sendConsoleRows(
				withSecret({
					response: response({
						consoleLogs: [
							{ source: "pre", level: "log", message: `token is ${SECRET}` },
							{ source: "test", level: "warn", message: `kept ${ENCODED} out` },
						],
						...overrides,
					}),
				})
			);

		it("is the marker in a console line, whichever side of the Send it ran on", () => {
			const lines = scripted({}).filter((row) => row.kind === "line");
			expect(lines.map((row) => row.message)).toEqual([
				"token is <redacted>",
				"kept <redacted> out",
			]);
		});

		it("is the marker in the error a pre-request or post-response script threw", () => {
			const errors = scripted({
				preScriptError: `ReferenceError: ${SECRET} is not defined`,
				postScriptError: `Boom ${SECRET}`,
			})
				.filter((row) => row.kind === "line" && row.level === "error")
				.map((row) => (row.kind === "line" ? row.message : ""));
			expect(errors).toEqual([
				"ReferenceError: <redacted> is not defined",
				"Boom <redacted>",
			]);
		});

		it("is the marker in a failed Send's error message and a failed script request's", () => {
			const failed = record("pre", "http://localhost:4000/t");
			failed.error_message = `refused ${SECRET}`;
			const rows = sendConsoleRows(
				withSecret({
					response: response({
						errorCode: "CONNECTION_FAILED",
						errorMessage: `could not reach ${ENCODED}`,
						scriptRequests: [failed],
					}),
				})
			);
			expect(sendOf(rows).errorMessage).toBe("could not reach <redacted>");
			expect(
				(rows.find((r) => r.kind === "scriptRequest") as ConsoleScriptRequestRow)
					.errorMessage
			).toBe("refused <redacted>");
		});

		it("is kept as written when the variable is not secret", () => {
			const rows = sendConsoleRows(
				withSecret({
					secrets: [],
					response: response({
						consoleLogs: [
							{ source: "pre", level: "log", message: `token is ${SECRET}` },
						],
						preScriptError: `Boom ${SECRET}`,
					}),
				})
			).filter((row) => row.kind === "line");
			expect(rows.map((row) => row.message)).toEqual([
				`token is ${SECRET}`,
				`Boom ${SECRET}`,
			]);
		});
	});

	it("is drawn as sent when the variable is not secret", () => {
		const { url, exchange } = sendOf(sendConsoleRows(withSecret({ secrets: [] })));
		expect(url).toBe(`https://api.test/v1/acct?tenant=${ENCODED}&page=2`);
		expect(exchange.requestHeaders["X-Trace"]).toBe(`id-${SECRET}`);
		expect(exchange.requestBody).toEqual({ text: `{"key":"${SECRET}"}` });
	});

	describe("at the ring's body cut", () => {
		beforeEach(() => useConsoleStore.getState().clear());

		it("leaves no prefix of a secret the cut would split", () => {
			// The secret starts three characters before the cut, so a mask applied after the cut
			// would find only `s3c` and keep it.
			const head = "x".repeat(CONSOLE_BODY_MAX_CHARS - 3);
			appendSendToConsole(
				withSecret({
					response: response({
						rawRequest: `POST / HTTP/1.1\r\n\r\n${head}${SECRET}tail`,
						authHeaders: [],
					}),
				})
			);
			const [row] = useConsoleStore.getState().rows as readonly ConsoleSendRow[];
			const body = row.exchange.requestBody;
			expect(body?.cut).toBe(true);
			expect(body?.text.startsWith(head)).toBe(true);
			expect(body?.text.slice(head.length)).toBe("<re");
		});
	});
});

describe("a secret a storage cap cut (#4060)", () => {
	const SECRET = "s3cr3t/key";
	const FRAME_HEAD = "POST /v1/acct HTTP/1.1\r\nHost: api.test\r\n\r\n";
	const cutSend = (bodyText: string, rawRequestTruncated?: boolean) =>
		send({
			response: response({
				rawRequest: FRAME_HEAD + bodyText,
				...(rawRequestTruncated && { rawRequestTruncated }),
				authHeaders: [],
			}),
			secrets: [SECRET],
		});
	const requestBodyText = (sent: CompletedSend) =>
		(sendConsoleRows(sent).find((row) => row.kind === "send") as ConsoleSendRow).exchange
			.requestBody?.text;

	it.each([
		["its first character", "s"],
		["mid-value", "s3cr3t/"],
		["one character short of whole", "s3cr3t/ke"],
	])("is the marker when the stored frame is cut at %s", (_name, prefix) => {
		expect(requestBodyText(cutSend(`{"key":"${prefix}`, true))).toBe('{"key":"<redacted>');
	});

	it("leaves a cut that ends in ordinary text as stored", () => {
		expect(requestBodyText(cutSend('{"region":"eu-1","n":"pla', true))).toBe(
			'{"region":"eu-1","n":"pla'
		);
	});

	it("leaves an uncut frame alone, though it ends in the secret's first character", () => {
		expect(requestBodyText(cutSend('{"note":"mess', false))).toBe('{"note":"mess');
	});

	it("masks that same last character once the frame is marked cut", () => {
		expect(requestBodyText(cutSend('{"note":"mess', true))).toBe('{"note":"mes<redacted>');
	});

	describe("on a script request's stored body", () => {
		const scripted = (bodyTruncated?: boolean): ScriptRequestRecord => ({
			...record("pre", "http://localhost:4000/t"),
			request: {
				method: "POST",
				url: "http://localhost:4000/t",
				body: "client_secret=s3cr3t/k",
				...(bodyTruncated && { bodyTruncated }),
			},
		});
		const bodyOfScriptRequest = (bodyTruncated?: boolean) => {
			const rows = sendConsoleRows(
				send({
					response: response({
						consoleLogs: [
							{
								source: "pre",
								level: "info",
								message: "POST /t 201",
								scriptRequest: 0,
							},
						],
						scriptRequests: [scripted(bodyTruncated)],
					}),
					secrets: [SECRET],
				})
			);
			const row = rows.find((r) => r.kind === "scriptRequest") as ConsoleScriptRequestRow;
			return row.exchange.requestBody?.text;
		};

		it("is the marker when the engine cut the body", () => {
			expect(bodyOfScriptRequest(true)).toBe("client_secret=<redacted>");
		});

		it("is left as stored when the body is whole", () => {
			expect(bodyOfScriptRequest()).toBe("client_secret=s3cr3t/k");
		});
	});
});

describe("stepConsoleRow", () => {
	const frame: ScenarioStepEvent = {
		iteration: 1,
		stepIndex: 2,
		name: "Get token",
		outcome: "passed",
		statusCode: 200,
		latencyMs: 15,
		method: "POST",
		url: "https://api.test/token?access_token=<redacted>",
		bodyBytes: 120,
		requestId: "req_7",
	};

	it("carries the frame's identity and summary", () => {
		expect(stepConsoleRow("run_3", frame)).toEqual({
			kind: "step",
			runId: "run_3",
			iteration: 1,
			stepIndex: 2,
			name: "Get token",
			outcome: "passed",
			method: "POST",
			url: "https://api.test/token?access_token=<redacted>",
			status: 200,
			timeMs: 15,
			sizeBytes: 120,
			requestId: "req_7",
		});
	});

	it("leaves out what a step that sent nothing has none of", () => {
		const row = stepConsoleRow("run_3", {
			iteration: 0,
			stepIndex: 0,
			name: "Skipped",
			outcome: "skipped",
			statusCode: 0,
			latencyMs: 0,
		});
		expect(row).not.toHaveProperty("method");
		expect(row).not.toHaveProperty("url");
		expect(row).not.toHaveProperty("sizeBytes");
	});
});
