/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The batch layer (issue #666).
 *
 * The property every one of these holds down is the same: **a document the user
 * handed over produces a row**. The flow this replaced kept `files[0]` and said
 * nothing about the rest, so "unrecognised", "unreadable" and "already part of
 * another spec" all have to be visible answers - the only unacceptable answer is
 * no row at all.
 */

import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	applicableEntries,
	detectBatch,
	entryLabel,
	isImportableFileName,
	mcpBatchEntry,
	reparseBatch,
	type BatchIntake,
} from "./batch";
import { apiService } from "@/services/api";
import type { ImportResult } from "./types";
import { collection, result } from "@/modules/collections/import-preview.testkit";
import type { OAuth2Config } from "@/types";
import type { ImportMcpRequest } from "@/types/api";

/**
 * The parse is the engine's now (issue #877), so it is stubbed here - and that
 * is the right shape for this file, which is about the *ledger*: which picked
 * file becomes which row, what is bundled into what, what is applied. What each
 * format parses to is pinned by the engine's own conformance corpus
 * (`engine/tests/fixtures/import-conformance.json`), against the very parsers
 * this stub replaces.
 *
 * It answers only what these cases read: the format that claimed the bytes, the
 * environments an option gates, and the external-ref count the caller passes in.
 */
vi.mock("@/services/api", async () => {
	const { ApiError } = await import("@/services/http-client");
	return {
		apiService: {
			readDocument: async (text: string) => JSON.parse(text),
			parseImport: async (payload: {
				content: string;
				importEnvironments?: boolean;
				unresolvedRefs?: number;
			}) => {
				const document = JSON.parse(payload.content) as Record<string, unknown>;
				const format = formatOf(document);
				if (!format) throw new ApiError(400, "BAD_REQUEST", "Unrecognised format");
				const environments =
					format === "Postman Environment" && payload.importEnvironments !== false
						? [{ name: "Imported Environment", description: "", variables: {} }]
						: [];
				const collections =
					format === "Postman Environment"
						? []
						: [
								{
									name: format,
									description: "",
									variables: {},
									auth: { mode: "none" as const },
									elements: [],
									children: [],
									requests: [],
								},
							];
				return {
					collections,
					environments,
					globals: {},
					meta: {
						format,
						requestCount: 0,
						folderCount: 0,
						environmentCount: environments.length,
						globalCount: 0,
						exampleCount: 0,
						skipped: payload.unresolvedRefs
							? [{ kind: "external_ref", count: payload.unresolvedRefs }]
							: [],
						nonExecutableAuth: 0,
						unattachedFileParts: 0,
					},
				};
			},
		},
	};
});

/** The engine's detection order, only as far as these fixtures need it. */
function formatOf(document: Record<string, unknown>): string | null {
	const info = document.info as { schema?: string } | undefined;
	if (info?.schema?.includes("v2.1.0")) return "Postman Collection v2.1";
	if (document._postman_variable_scope === "environment") return "Postman Environment";
	if (document._type === "export" && document.__export_format === 4) return "Insomnia Export v4";
	if (typeof document.openapi === "string") return "OpenAPI 3.0";
	return null;
}

const OPTS = { importEnvironments: true, importScripts: true };

function fixture(...parts: string[]): string {
	return readFileSync(join(__dirname, "__fixtures__", ...parts), "utf8");
}

const postman = fixture("postman-v21.json");
const insomnia = fixture("insomnia-v4.json");
const environment = fixture("postman-environment.json");

/** No intake at all: nothing to fetch, nothing on disk. */
function intake(over: Partial<BatchIntake> = {}): BatchIntake {
	return {
		maxBytes: 5_000_000,
		fetchUrl: async () => {
			throw new Error("no network in this test");
		},
		...over,
	};
}

describe("detectBatch - a $ref fetch", () => {
	it("hands the bundler's reference marking to the intake's fetch, naming the document's URL", async () => {
		const spec = JSON.stringify({
			openapi: "3.0.0",
			info: { title: "t", version: "1" },
			paths: { "/p": { get: { responses: { "200": { $ref: "./ok.json#/Ok" } } } } },
		});
		const fetchUrl = vi.fn(async () => JSON.stringify({ Ok: { description: "ok" } }));

		await detectBatch(
			[
				{
					fileName: "spec.json",
					relativePath: "spec.json",
					text: spec,
					sourceUrl: "https://api.example.com/spec.json",
				},
			],
			OPTS,
			intake({ fetchUrl })
		);

		expect(fetchUrl).toHaveBeenCalledExactlyOnceWith("https://api.example.com/ok.json", {
			reference: true,
			sourceUrl: "https://api.example.com/spec.json",
		});
	});
});

describe("detectBatch - every picked file gets a row", () => {
	it("parses each file independently, mixed formats and all", async () => {
		const entries = await detectBatch(
			[
				{ fileName: "a.json", relativePath: "a.json", text: postman },
				{ fileName: "b.json", relativePath: "b.json", text: insomnia },
				{ fileName: "c.json", relativePath: "c.json", text: environment },
			],
			OPTS,
			intake()
		);

		expect(entries).toHaveLength(3);
		expect(entries.map((e) => e.result?.meta.format)).toEqual([
			"Postman Collection v2.1",
			"Insomnia Export v4",
			"Postman Environment",
		]);
		expect(entries.every((e) => e.included)).toBe(true);
	});

	it("reports an unrecognised file as its own row and leaves the batch alone", async () => {
		const entries = await detectBatch(
			[
				{ fileName: "good.json", relativePath: "good.json", text: postman },
				{ fileName: "junk.json", relativePath: "junk.json", text: '{"x":1}' },
			],
			OPTS,
			intake()
		);

		expect(entries[1]?.error).toBe(
			"Unrecognized format - Vayu reads OpenAPI, Postman, Insomnia and JMeter."
		);
		// Errors are visible but never selected: an import the user did not ask for
		// is the other half of the honest-refusal rule.
		expect(entries[1]?.included).toBe(false);
		expect(entries[0]?.result).toBeTruthy();
		expect(applicableEntries(entries).map((e) => e.fileName)).toEqual(["good.json"]);
	});

	it("gives a file that could not be read a row carrying that reason", async () => {
		const entries = await detectBatch(
			[
				{ fileName: "gone.json", relativePath: "gone.json", text: "", readError: "Poof" },
				{ fileName: "good.json", relativePath: "good.json", text: postman },
			],
			OPTS,
			intake()
		);

		expect(entries[0]?.error).toBe("Poof");
		expect(entries[1]?.result).toBeTruthy();
	});

	it("keeps a file with nothing in it out of the apply, without calling it an error", async () => {
		const entries = await detectBatch(
			[{ fileName: "env.json", relativePath: "env.json", text: environment }],
			{ importEnvironments: false, importScripts: true },
			intake()
		);

		expect(entries[0]?.error).toBeNull();
		expect(applicableEntries(entries)).toEqual([]);
	});
});

/**
 * The rider the issue names: a folder pick supplies the sibling files, which is
 * exactly what the external-`$ref` bundler needs - so it must never go back to
 * disk for a document the user already handed over.
 */
describe("detectBatch - siblings come from the batch", () => {
	const multifile = [
		{
			fileName: "openapi.json",
			relativePath: "spec/openapi.json",
			text: fixture("openapi-v3-multifile", "spec", "openapi.json"),
		},
		{
			fileName: "pet.json",
			relativePath: "spec/schemas/pet.json",
			text: fixture("openapi-v3-multifile", "spec", "schemas", "pet.json"),
		},
		{
			fileName: "error.json",
			relativePath: "shared/error.json",
			text: fixture("openapi-v3-multifile", "shared", "error.json"),
		},
	];

	it("resolves both refs with no disk access at all", async () => {
		const readSibling = vi.fn(async () => {
			throw new Error("the batch should have answered this");
		});

		const entries = await detectBatch(multifile, OPTS, intake({ readSibling }));

		// The mutation check: drop the in-batch lookup and this call happens - or,
		// with no `readSibling` supplied at all, the refs land in the skip tally.
		expect(readSibling).not.toHaveBeenCalled();
		expect(entries[0]?.unresolvedRefs).toBe(0);
		expect(entries[0]?.raw).toContain("x-vayu-bundled");
	});

	it("resolves them even with no IPC available - the text never left the picker", async () => {
		const entries = await detectBatch(multifile, OPTS, intake());

		expect(entries[0]?.unresolvedRefs).toBe(0);
		expect(entries[0]?.result?.meta.skipped).toEqual([]);
	});

	it("lists a referenced file as part of the spec that named it, and never imports it twice", async () => {
		const entries = await detectBatch(multifile, OPTS, intake());

		expect(entries[1]?.bundledInto).toBe("openapi.json");
		expect(entries[2]?.bundledInto).toBe("openapi.json");
		// A bare schema map is not a spec: without the mark it would have been an
		// "Unrecognized format" row, which is a false accusation against a file
		// that imported perfectly - as part of the document that referenced it.
		expect(entries[1]?.error).toBeNull();
		expect(applicableEntries(entries).map((e) => e.fileName)).toEqual(["openapi.json"]);
	});

	it("still reports a ref to a file that is in neither the batch nor on disk", async () => {
		const entries = await detectBatch(
			[
				{
					fileName: "openapi.json",
					relativePath: "spec/openapi.json",
					text: multifile[0]!.text,
				},
			],
			OPTS,
			intake()
		);

		// Per ref, not per file: the document names `pet.json` twice and
		// `error.json` once, and each is an operation that imported short.
		expect(entries[0]?.unresolvedRefs).toBe(3);
		expect(entries[0]?.result?.meta.skipped).toContainEqual({
			kind: "external_ref",
			count: 3,
		});
	});
});

describe("detectBatch - a ref that leaves the picked folder (#1782)", () => {
	const topLevel = [
		{
			fileName: "openapi.json",
			relativePath: "openapi.json",
			specPath: "/home/u/api/openapi.json",
			text: fixture("openapi-v3-multifile", "spec", "openapi.json"),
		},
	];

	it("refuses it before the disk is asked, and names it on the entry's meta", async () => {
		const readSibling = vi.fn(async () => JSON.stringify({ Error: { type: "object" } }));
		const entries = await detectBatch(topLevel, OPTS, intake({ readSibling }));

		const asked = readSibling.mock.calls.map((call) => (call as unknown[])[1]);
		expect(asked).not.toContain("../shared/error.json");
		expect(entries[0]?.refReport?.refused).toEqual([
			{ target: "../shared/error.json", reason: "outside the folder that was picked" },
		]);
		expect(entries[0]?.result?.meta.refReport?.refused).toHaveLength(1);
	});

	it("restates the named refusal on a re-parse", async () => {
		const entries = await detectBatch(topLevel, OPTS, intake());
		const again = await reparseBatch(entries, OPTS);
		expect(again[0]?.result?.meta.refReport?.refused).toHaveLength(1);
	});
});

describe("reparseBatch", () => {
	it("re-applies the options to every entry from the text already bundled", async () => {
		const entries = await detectBatch(
			[
				{ fileName: "a.json", relativePath: "a.json", text: postman },
				{ fileName: "env.json", relativePath: "env.json", text: environment },
			],
			OPTS,
			intake()
		);

		const off = await reparseBatch(entries, { importEnvironments: false, importScripts: true });

		expect(off[1]?.result?.environments).toEqual([]);
		expect(applicableEntries(off).map((e) => e.fileName)).toEqual(["a.json"]);
		// And back, because a toggle is not a re-detect.
		expect(applicableEntries(await reparseBatch(off, OPTS)).map((e) => e.fileName)).toEqual([
			"a.json",
			"env.json",
		]);
	});

	it("keeps a file the user unchecked unchecked", async () => {
		const entries = await detectBatch(
			[{ fileName: "a.json", relativePath: "a.json", text: postman }],
			OPTS,
			intake()
		);
		const unchecked = entries.map((e) => ({ ...e, included: false }));

		expect((await reparseBatch(unchecked, OPTS))[0]?.included).toBe(false);
	});

	it("drops the certificates the user ticked, which index a parse that was replaced (#2363)", async () => {
		const entries = await detectBatch(
			[{ fileName: "a.json", relativePath: "a.json", text: postman }],
			OPTS,
			intake()
		);
		const ticked = entries.map((e) => ({ ...e, selectedCertificates: [0, 1] }));

		expect((await reparseBatch(ticked, OPTS))[0]?.selectedCertificates).toEqual([]);
	});

	it("restates the unresolved refs a re-parse cannot rediscover", async () => {
		const entries = await detectBatch(
			[
				{
					fileName: "openapi.json",
					relativePath: "spec/openapi.json",
					text: fixture("openapi-v3-multifile", "spec", "openapi.json"),
				},
			],
			OPTS,
			intake()
		);

		// The count belongs to the document, not to the parse: nothing in the
		// bundled text says a ref went unresolved, so a re-parse that did not
		// restate it would quietly un-report a loss the user was already told about.
		expect((await reparseBatch(entries, OPTS))[0]?.result?.meta.skipped).toContainEqual({
			kind: "external_ref",
			count: 3,
		});
	});
});

describe("mcpBatchEntry (#3843)", () => {
	const URL = "https://mcp.example.com/mcp";
	/** What the connect sent, which the entry keeps (#3994). */
	const REQUEST: ImportMcpRequest = { url: URL, auth: { mode: "bearer", token: "s3cret" } };

	/** Any parsed result will do: the entry is about the ledger row, not the tree. */
	async function parsedResult() {
		const [entry] = await detectBatch(
			[{ fileName: "a.json", relativePath: "a.json", text: postman }],
			OPTS,
			intake()
		);
		if (!entry?.result) throw new Error("fixture did not parse");
		return entry.result;
	}

	it("is an included, document-less row labelled by the server URL", async () => {
		const result = await parsedResult();
		const entry = mcpBatchEntry(result, REQUEST);

		expect(entry).toMatchObject({
			fileName: "",
			sourceUrl: URL,
			raw: null,
			unresolvedRefs: 0,
			error: null,
			bundledInto: null,
			included: true,
		});
		expect(entry.result).toBe(result);
		expect(entryLabel(entry)).toBe(URL);
		expect(applicableEntries([entry])).toEqual([entry]);
	});

	it("keeps the request the connect sent, whose url labels the row (#3994)", async () => {
		const entry = mcpBatchEntry(await parsedResult(), REQUEST);

		expect(entry.mcpRequest).toBe(REQUEST);
		expect(entry.sourceUrl).toBe(REQUEST.url);
	});

	it("carries the earlier imports of the server, and none by default (#3842)", async () => {
		const result = await parsedResult();
		const match = {
			collectionId: "col_1",
			name: "Acme tools",
			identical: true,
			added: [],
			removed: [],
			changed: [],
			renameCandidates: [],
		};

		expect(mcpBatchEntry(result, REQUEST).existingMcp).toEqual([]);
		expect(mcpBatchEntry(result, REQUEST, [match]).existingMcp).toEqual([match]);
	});

	it("records a comparison that could not be made, and only then (#4100)", async () => {
		const result = await parsedResult();

		expect(mcpBatchEntry(result, REQUEST).existingMcpFailed).toBeUndefined();
		const failed = mcpBatchEntry(result, REQUEST, [], undefined, true);
		expect(failed.existingMcpFailed).toBe(true);
		expect(failed.existingMcp).toEqual([]);
	});

	it("is left untouched by a re-parse, which would have no document to post", async () => {
		const entry = mcpBatchEntry(await parsedResult(), REQUEST);
		const parse = vi.spyOn(apiService, "parseImport");
		parse.mockClear();

		const [again] = await reparseBatch([entry], {
			importEnvironments: false,
			importScripts: false,
		});

		expect(again).toBe(entry);
		expect(parse).not.toHaveBeenCalled();
	});

	it("does not count towards a re-parse's progress", async () => {
		const entry = mcpBatchEntry(await parsedResult(), REQUEST);
		const onProgress = vi.fn();

		await reparseBatch([entry], OPTS, onProgress);

		expect(onProgress).not.toHaveBeenCalled();
	});

	describe("after an OAuth sign-in (#3983)", () => {
		const SIGNED_IN: OAuth2Config = {
			grantType: "authorization_code",
			discoverUrl: URL,
			accessTokenUrl: "https://auth.example.com/token",
			clientId: "registered-client",
			discoveredFields: ["accessTokenUrl", "clientId"],
		};

		/** The root the route builds for a token: bearer over an empty secret variable. */
		function bearerTree(): ImportResult {
			return result({
				collections: [
					collection({
						name: "Acme tools",
						variables: {
							mcpBaseUrl: { value: URL, enabled: true },
							mcpToken: { value: "", enabled: true, secret: true },
						},
						auth: { mode: "bearer", token: "{{mcpToken}}" },
					}),
				],
				meta: { format: "MCP server" },
			});
		}

		it("puts the root on the signed-in config and drops the token variable", () => {
			const entry = mcpBatchEntry(bearerTree(), REQUEST, [], SIGNED_IN);
			const [root] = entry.result?.collections ?? [];

			expect(root.auth).toEqual({ mode: "oauth2", config: SIGNED_IN });
			expect(Object.keys(root.variables)).toEqual(["mcpBaseUrl"]);
		});

		it("keeps the request without its token, and the config to fetch the next one from", () => {
			const entry = mcpBatchEntry(bearerTree(), REQUEST, [], SIGNED_IN);

			expect(entry.mcpRequest).toEqual({ url: URL });
			expect(entry.mcpOAuth).toBe(SIGNED_IN);
			expect(JSON.stringify(entry)).not.toContain("s3cret");
		});

		it("leaves a static token's tree as the engine built it", () => {
			const tree = bearerTree();

			expect(mcpBatchEntry(tree, REQUEST).result).toBe(tree);
		});
	});

	it("is re-parsed alongside a file in the same batch, which is not skipped with it", async () => {
		const mcp = mcpBatchEntry(await parsedResult(), REQUEST);
		const files = await detectBatch(
			[{ fileName: "env.json", relativePath: "env.json", text: environment }],
			OPTS,
			intake()
		);

		const [first, second] = await reparseBatch([mcp, ...files], {
			importEnvironments: false,
			importScripts: true,
		});

		expect(first).toBe(mcp);
		expect(second?.result?.environments).toEqual([]);
	});
});

describe("detectBatch - a document the engine could not store", () => {
	/**
	 * Issue #719: the refusal has to land here, on the entry, because that is what
	 * keeps it out of `applicableEntries` - and so out of `POST /import/apply`,
	 * where it used to arrive as a 400 that rolled back a transaction the user had
	 * already confirmed from a healthy-looking preview.
	 */
	it("refuses an over-cap spec as a row with no result, so nothing is applied", async () => {
		const oversized = fixture("openapi-v3.json").padEnd(4096);
		const entries = await detectBatch(
			[{ fileName: "big.json", relativePath: "big.json", text: oversized }],
			OPTS,
			intake({ maxBytes: 2048 })
		);

		expect(entries).toHaveLength(1);
		expect(entries[0].result).toBeNull();
		expect(entries[0].error).toMatch(/over the 2\.0 KB.*Max OpenAPI document size/s);
		expect(applicableEntries(entries)).toEqual([]);
	});

	it("leaves a smaller spec in the same batch importable", async () => {
		const entries = await detectBatch(
			[
				{ fileName: "big.json", relativePath: "big.json", text: postman.padEnd(4096) },
				{ fileName: "ok.json", relativePath: "ok.json", text: fixture("openapi-v3.json") },
			],
			OPTS,
			intake({ maxBytes: 2048 })
		);

		// The Postman file is over the same number and imports anyway: the cap is
		// the spec-document cap, and a collection is not stored as one.
		expect(entries.map((e) => e.result?.meta.format)).toEqual([
			"Postman Collection v2.1",
			"OpenAPI 3.0",
		]);
	});
});

describe("isImportableFileName", () => {
	it("takes the spec extensions and nothing else", () => {
		expect(["a.json", "b.yaml", "c.yml", "D.JSON"].every(isImportableFileName)).toBe(true);
		expect(["logo.png", "README.md", "openapi", ".json.bak"].some(isImportableFileName)).toBe(
			false
		);
	});
});
