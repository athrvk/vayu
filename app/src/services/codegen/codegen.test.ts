/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The snippet generators, against the inputs that break generators.
 *
 * Quoting is the whole risk surface here, so the body matrix is hostile on
 * purpose: single quotes (the one character POSIX single-quoting cannot hold),
 * double quotes and backslashes (the ones a JS literal cannot), newlines,
 * `$`/backtick shell expansions, and unicode. Each case asserts the *decoded*
 * value rather than a literal expected string, so a rule that escapes correctly
 * in a different-but-valid way still passes and a rule that loses a byte does
 * not.
 */

import { describe, it, expect } from "vitest";
import {
	CODE_TARGETS,
	SECRET_PLACEHOLDER,
	authSecrets,
	collectSecrets,
	generateCurl,
	generateFetch,
	generateHttpie,
	generatePowerShell,
	generatePython,
	generateSnippet,
	type CodeTargetId,
	type SnippetRequest,
} from "./index";
import { prepareRequest } from "./prepare";
import { parseCommand } from "@/services/curl/parseCurl";
import { encodeHost, encodeUrlAsPostman } from "@/modules/request-builder/utils/query-encoding";

const GET: SnippetRequest = { method: "get", url: "https://api.example.com/v1/users" };

/**
 * Undo POSIX single-quoting, so a test can assert the value curl will actually
 * receive instead of the exact bytes we chose to write it as.
 */
function unquoteShell(quoted: string): string {
	const match = /^'([\s\S]*)'$/.exec(quoted);
	if (!match) throw new Error(`not single-quoted: ${quoted}`);
	return match[1].split(`'\\''`).join("'");
}

/** The `--data-raw` argument of a generated curl command, decoded. */
function curlBody(code: string): string {
	const marker = "--data-raw ";
	const start = code.indexOf(marker);
	expect(start).toBeGreaterThan(-1);
	return unquoteShell(code.slice(start + marker.length).trim());
}

/** The `body:` string literal of a generated fetch snippet, decoded. */
function fetchBody(code: string): string {
	const line = code.split("\n").find((l) => l.trimStart().startsWith("body: "));
	expect(line).toBeDefined();
	return JSON.parse(line!.trim().slice("body: ".length).replace(/,$/, "")) as string;
}

const HOSTILE: Array<[string, string]> = [
	["single quotes", `{"note":"it's fine, isn't it"}`],
	["double quotes and backslashes", `{"path":"C:\\\\tmp","q":"say \\"hi\\""}`],
	["newlines", "line one\nline two\r\nline three"],
	["shell expansions", "$HOME `whoami` ${PATH} $(id)"],
	["unicode", '{"greeting":"नमस्ते 🌍 café"}'],
	["a lone quote", "'"],
];

describe("curl - the body survives quoting", () => {
	for (const [name, content] of HOSTILE) {
		it(`round-trips ${name}`, () => {
			const { code } = generateCurl({
				...GET,
				method: "POST",
				body: { mode: "json", content },
			});
			expect(curlBody(code)).toBe(content);
		});
	}

	it("never leaves a shell expansion unquoted", () => {
		const { code } = generateCurl({
			...GET,
			method: "POST",
			body: { mode: "text", content: "$(rm -rf /)" },
		});
		// Inside single quotes a POSIX shell expands nothing at all - the whole
		// reason every value is wrapped in them.
		expect(code).toContain(`'$(rm -rf /)'`);
	});

	it("omits a body entirely when there is none", () => {
		expect(generateCurl(GET).code).not.toContain("--data");
		expect(generateCurl({ ...GET, body: { mode: "none" } }).code).not.toContain("--data");
		expect(generateCurl({ ...GET, body: { mode: "json", content: "" } }).code).not.toContain(
			"--data"
		);
	});

	it("uppercases the method and quotes the URL", () => {
		expect(generateCurl(GET).code).toContain(`curl 'https://api.example.com/v1/users'`);
	});
});

describe("fetch - the body survives escaping", () => {
	for (const [name, content] of HOSTILE) {
		it(`round-trips ${name}`, () => {
			const { code } = generateFetch({
				...GET,
				method: "POST",
				body: { mode: "json", content },
			});
			expect(fetchBody(code)).toBe(content);
		});
	}

	it("puts no raw newline inside a string literal", () => {
		const { code } = generateFetch({
			...GET,
			method: "POST",
			body: { mode: "text", content: "a\nb" },
		});
		// A literal newline inside `"` is a syntax error, which is what a
		// hand-rolled escape table forgets.
		expect(code).toContain(String.raw`"a\nb"`);
	});
});

describe("an mcp body", () => {
	const mcp: SnippetRequest = {
		...GET,
		method: "POST",
		body: {
			mode: "mcp",
			content: '{"method":"tools/call","params":{"name":"t"}}',
		},
	};

	// The engine derives every MCP header and stamps `_meta` into a bare call
	// (#3762); copying either here would be a second, drifting copy. The snippet
	// sends the content as stored and says so.
	it.each(CODE_TARGETS.map((target) => [target.id] as const))(
		"%s sends the content as stored, with no derived header, and says why",
		(id) => {
			const { code, notes } = generateSnippet(id, mcp);
			expect(code).toContain("tools/call");
			expect(code).not.toContain("_meta");
			expect(code.toLowerCase()).not.toContain("mcp-method");
			expect(code.toLowerCase()).not.toContain("content-type");
			expect(notes.join(" ")).toContain("Mcp-Method");
			expect(notes.join(" ")).toContain("params._meta");
		}
	);

	it("adds no note to a json body", () => {
		const { notes } = generateCurl({ ...mcp, body: { mode: "json", content: "{}" } });
		expect(notes.join(" ")).not.toContain("MCP");
	});

	it("adds no note to an mcp body that sends nothing", () => {
		const { notes } = generateCurl({ ...mcp, body: { mode: "mcp", content: "" } });
		expect(notes.join(" ")).not.toContain("Mcp-Method");
	});
});

describe("form bodies", () => {
	const formData: SnippetRequest = {
		...GET,
		method: "POST",
		headers: { "Content-Type": "multipart/form-data" },
		body: {
			mode: "form-data",
			fields: [
				{ key: "name", value: "it's me" },
				{ key: "skip", value: "no", enabled: false },
			],
		},
	};

	it("emits one --form-string per enabled field and drops the boundary-less Content-Type", () => {
		const { code } = generateCurl(formData);
		expect(code).toContain(`--form-string 'name=it'\\''s me'`);
		// curl picks the boundary; a Content-Type naming one it did not choose
		// makes the server read the whole body as a single part.
		expect(code).not.toContain("multipart/form-data");
		expect(code).not.toContain("skip");
	});

	it("builds a FormData and says why Content-Type is gone", () => {
		const { code, notes } = generateFetch(formData);
		expect(code).toContain("const body = new FormData();");
		expect(code).toContain(`body.append("name", "it's me");`);
		expect(code).toContain("body,");
		expect(code).not.toContain("multipart/form-data");
		expect(notes.join(" ")).toContain("boundary");
	});

	/**
	 * A file part is a path the engine opens at send time (issue #393), so every
	 * generator has to say something about it: four of these clients can express
	 * one, and `fetch` cannot open a local path at all. Before this, a file part
	 * arrived here as a field with an empty value and each snippet posted a part
	 * that was silently not the file.
	 */
	describe("a file part", () => {
		const withFile: SnippetRequest = {
			...GET,
			method: "POST",
			body: {
				mode: "form-data",
				fields: [
					{ key: "caption", value: "hi" },
					{
						key: "avatar",
						value: "",
						type: "file",
						src: "/tmp/a.png",
						fileName: "profile.png",
						contentType: "image/png",
					},
				],
			},
		};

		it("curl uploads it with -F, the inverse of what parseCurl reads", () => {
			const { code } = generateCurl(withFile);
			expect(code).toContain(`-F 'avatar=@/tmp/a.png;type=image/png;filename=profile.png'`);
			// The text part still goes through --form-string, where a leading `@`
			// is not a file reference.
			expect(code).toContain(`--form-string 'caption=hi'`);
		});

		it("httpie uploads it with the file item and names what it cannot carry", () => {
			const { code, notes } = generateHttpie(withFile);
			expect(code).toContain("'avatar@/tmp/a.png'");
			// HTTPie names the part after the file on disk, so a declared name that
			// differs from the basename is stated rather than silently changed.
			expect(notes.join(" ")).toContain("is sent as a.png");
		});

		it("python opens the file in the files list", () => {
			const { code } = generatePython(withFile);
			expect(code).toContain(
				`("avatar", ("profile.png", open("/tmp/a.png", "rb"), "image/png")),`
			);
			expect(code).toContain("files=files,");
		});

		describe("python's files= tuples (#3196)", () => {
			const mixed: SnippetRequest = {
				...GET,
				method: "POST",
				body: {
					mode: "form-data",
					fields: [
						{ key: "caption", value: "hi" },
						{ key: "report", value: "", type: "file", src: "/tmp/a/report.pdf" },
					],
				},
			};

			it("sends a text part as a field and names a file part after its path", () => {
				const { code } = generatePython(mixed);
				// A bare string would be sent as filename=<key>, a file upload.
				expect(code).toContain(`("caption", (None, "hi")),`);
				expect(code).toContain(
					`("report", ("report.pdf", open("/tmp/a/report.pdf", "rb"))),`
				);
			});

			it("names a Windows path's file part after its basename", () => {
				const { code } = generatePython({
					...mixed,
					body: {
						mode: "form-data",
						fields: [
							{
								key: "report",
								value: "",
								type: "file",
								src: String.raw`C:\docs\report.pdf`,
							},
						],
					},
				});
				expect(code).toContain(`("report", ("report.pdf", open(`);
			});

			it("writes a declared file name and type, and no type otherwise", () => {
				const { code } = generatePython({
					...mixed,
					body: {
						mode: "form-data",
						fields: [
							{
								key: "report",
								value: "",
								type: "file",
								src: "/tmp/a/report.pdf",
								fileName: "q3.pdf",
								contentType: "application/pdf",
							},
							{ key: "note", value: "", type: "file", src: "/tmp/a/note.txt" },
						],
					},
				});
				expect(code).toContain(
					`("report", ("q3.pdf", open("/tmp/a/report.pdf", "rb"), "application/pdf")),`
				);
				expect(code).toContain(`("note", ("note.txt", open("/tmp/a/note.txt", "rb"))),`);
			});
		});

		/** A dict holds one value per key, so these would collapse to the last (#3206). */
		describe("parts that share a key (#3206)", () => {
			const repeated: SnippetRequest = {
				...GET,
				method: "POST",
				body: {
					mode: "form-data",
					fields: [
						{ key: "tag", value: "red" },
						{ key: "tag", value: "", type: "file", src: "/tmp/a/one.png" },
						{ key: "tag", value: "blue" },
					],
				},
			};

			it("python writes every part, in row order", () => {
				const { code } = generatePython(repeated);
				expect(code).toContain(
					[
						"files = [",
						`    ("tag", (None, "red")),`,
						`    ("tag", ("one.png", open("/tmp/a/one.png", "rb"))),`,
						`    ("tag", (None, "blue")),`,
						"]",
					].join("\n")
				);
			});

			it("python sends a repeated urlencoded field as a pair of its own", () => {
				const { code } = generatePython({
					...GET,
					method: "POST",
					body: {
						mode: "x-www-form-urlencoded",
						fields: [
							{ key: "tag", value: "red" },
							{ key: "tag", value: "blue" },
						],
					},
				});
				expect(code).toContain(
					["data = [", `    ("tag", "red"),`, `    ("tag", "blue"),`, "]"].join("\n")
				);
				expect(code).toContain("data=data,");
			});
		});

		it("powershell hands -Form a FileInfo", () => {
			const { code } = generatePowerShell(withFile);
			expect(code).toContain("'avatar' = Get-Item -LiteralPath '/tmp/a.png'");
			expect(code).toContain("-Form $body");
		});

		describe("powershell, parts that share a name (#3206)", () => {
			const repeated: SnippetRequest = {
				...GET,
				method: "POST",
				body: {
					mode: "form-data",
					fields: [
						{ key: "tag", value: "red" },
						{
							key: "tag",
							value: "",
							type: "file",
							src: "/tmp/a/one.png",
							contentType: "image/png",
						},
						{ key: "Tag", value: "it's blue", contentType: "text/plain" },
					],
				},
			};

			it("builds a MultipartFormDataContent with every part, in row order", () => {
				const { code } = generatePowerShell(repeated);
				// A `-Form` hashtable cannot hold a name twice, in any case, and a
				// literal that repeats one does not parse.
				expect(code).not.toContain("-Form");
				expect(code).not.toContain("[ordered]@{");
				expect(code).toContain("-Body $body");
				expect(code).toContain(
					[
						"$body = [System.Net.Http.MultipartFormDataContent]::new()",
						"$part = [System.Net.Http.ByteArrayContent]::new([Text.Encoding]::UTF8.GetBytes('red'))",
						"$body.Add($part, 'tag')",
						"$part = [System.Net.Http.StreamContent]::new((Get-Item -LiteralPath '/tmp/a/one.png').OpenRead())",
						"$part.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse('image/png')",
						"$body.Add($part, 'tag', 'one.png')",
						"$part = [System.Net.Http.ByteArrayContent]::new([Text.Encoding]::UTF8.GetBytes('it''s blue'))",
						"$part.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse('text/plain')",
						"$body.Add($part, 'Tag')",
					].join("\n")
				);
			});

			it("states the floor and why the hashtable was left", () => {
				const { code, notes } = generatePowerShell(repeated);
				expect(code.startsWith("# requires PowerShell 6.1+")).toBe(true);
				expect(notes.join(" ")).toContain("Parts named tag repeat");
				expect(notes.join(" ")).toContain("File streams are opened inline");
				// Every part declares its type here, so nothing is said about a missing one,
				// and a text part's type is written rather than dropped.
				expect(notes.join(" ")).not.toContain("without");
			});

			it("names a file part after its path when it declares no name, and says it is untyped", () => {
				const { code, notes } = generatePowerShell({
					...repeated,
					body: {
						mode: "form-data",
						fields: [
							{ key: "f", value: "", type: "file", src: String.raw`C:\docs\a.pdf` },
							{
								key: "f",
								value: "",
								type: "file",
								src: "/tmp/b.pdf",
								fileName: "q3.pdf",
							},
						],
					},
				});
				expect(code).toContain("$body.Add($part, 'f', 'a.pdf')");
				expect(code).toContain("$body.Add($part, 'f', 'q3.pdf')");
				expect(code).not.toContain("Headers.ContentType");
				expect(notes.join(" ")).toContain(
					"with no declared Content-Type is sent without one"
				);
			});

			it("keeps -Form and the hashtable when no name repeats", () => {
				const { code } = generatePowerShell({
					...repeated,
					body: {
						mode: "form-data",
						fields: [
							{ key: "a", value: "1" },
							{ key: "b", value: "2" },
						],
					},
				});
				expect(code).toContain("-Form $body");
				expect(code).not.toContain("MultipartFormDataContent");
			});
		});

		it("fetch says it cannot read a path rather than dropping the part", () => {
			const { code, notes } = generateFetch(withFile);
			expect(code).toContain("/tmp/a.png");
			expect(notes.join(" ")).toContain("avatar");
			expect(notes.join(" ")).toContain("File or Blob");
		});

		it("hides a secret that appears inside the path", () => {
			const { code, masked } = generateCurl(
				{
					...withFile,
					body: {
						mode: "form-data",
						fields: [
							{ key: "avatar", value: "", type: "file", src: "/home/s3cr3t/a.png" },
						],
					},
				},
				{ mask: true, secrets: ["s3cr3t"] }
			);
			expect(code).not.toContain("s3cr3t");
			expect(masked).toBe(true);
		});
	});

	/**
	 * The engine adds the parts to the multipart tree in row order (`attach_multipart`
	 * in `curl_utils.cpp`), so a snippet that groups text before files sends a
	 * different body than the editor shows (#3198).
	 */
	describe("part order", () => {
		const interleaved: SnippetRequest = {
			...GET,
			method: "POST",
			body: {
				mode: "form-data",
				fields: [
					{ key: "first", value: "", type: "file", src: "/tmp/one.png" },
					{ key: "middle", value: "text-value" },
					{ key: "last", value: "", type: "file", src: "/tmp/two.png" },
				],
			},
		};

		/** The `first`, `middle`, `last` keys ordered by where each is written. */
		function keyOrder(code: string): string[] {
			return ["first", "middle", "last"]
				.map((key) => ({ key, at: code.search(new RegExp(`\\b${key}\\b`)) }))
				.sort((a, b) => a.at - b.at)
				.map(({ key }) => key);
		}

		const generators = {
			curl: generateCurl,
			httpie: generateHttpie,
			python: generatePython,
			fetch: generateFetch,
			powershell: generatePowerShell,
		};

		it.each(Object.entries(generators))(
			"%s writes the parts in row order",
			(_name, generate) => {
				// Mutation check: emit the text parts before the files and `middle`
				// moves to the front.
				expect(keyOrder(generate(interleaved).code)).toEqual(["first", "middle", "last"]);
			}
		);

		it("keeps the order when a file row is disabled between two text rows", () => {
			const { code } = generateCurl({
				...GET,
				body: {
					mode: "form-data",
					fields: [
						{ key: "first", value: "1" },
						{ key: "skipped", value: "", type: "file", src: "/tmp/x", enabled: false },
						{ key: "middle", value: "", type: "file", src: "/tmp/m" },
						{ key: "last", value: "3" },
					],
				},
			});
			expect(keyOrder(code)).toEqual(["first", "middle", "last"]);
			expect(code).not.toContain("skipped");
		});
	});

	/**
	 * A text part that declares its own Content-Type (a Postman import keeps
	 * one, #2539) is sent with it, so a snippet that dropped the type would
	 * preview a request the wire does not send.
	 */
	describe("a text part that declares its own type", () => {
		const typed: SnippetRequest = {
			...GET,
			method: "POST",
			body: {
				mode: "form-data",
				fields: [
					{ key: "payload", value: '{"a":1}', contentType: "application/json" },
					{ key: "plain", value: "hi" },
					{ key: "blank", value: "x", contentType: "  " },
				],
			},
		};

		it("curl sends it with -F, quoted so the value stays text", () => {
			const { code } = generateCurl(typed);
			expect(code).toContain(`-F 'payload="{\\"a\\":1}";type=application/json'`);
			// An untyped part, and one whose type is only whitespace, keep the
			// literal flag.
			expect(code).toContain(`--form-string 'plain=hi'`);
			expect(code).toContain(`--form-string 'blank=x'`);
		});

		it("curl does not let a typed value be read as a file reference", () => {
			const value = '@/etc/passwd;type=x "\\';
			const { code } = generateCurl({
				...typed,
				body: {
					mode: "form-data",
					fields: [{ key: "field", value, contentType: "text/plain; charset=utf-8" }],
				},
			});
			const [row] = parseCommand(code)!.formData;
			expect(row).toMatchObject({
				key: "field",
				value,
				contentType: "text/plain; charset=utf-8",
			});
			expect(row.type).toBeUndefined();
			expect(row.src).toBeUndefined();
		});

		it("curl's command imports back as the same typed part", () => {
			const [row] = parseCommand(generateCurl(typed).code)!.formData;
			expect(row).toMatchObject({
				key: "payload",
				value: '{"a":1}',
				contentType: "application/json",
			});
		});

		it("python gives it a filename-less tuple, the one spelling that sets the type", () => {
			const { code } = generatePython(typed);
			expect(code).toContain(`("payload", (None, "{\\"a\\":1}", "application/json")),`);
			expect(code).toContain(`("plain", (None, "hi")),`);
		});

		it.each([
			["HTTPie", generateHttpie],
			["fetch", generateFetch],
			["powershell", generatePowerShell],
		])("%s names the part it sends untyped instead of dropping the type quietly", (_n, gen) => {
			const { notes } = gen(typed);
			expect(notes.join(" ")).toContain("payload is sent without the type");
			// The untyped parts are not blamed.
			expect(notes.join(" ")).not.toContain("plain");
		});

		it("says nothing when no part declares a type", () => {
			const untyped: SnippetRequest = {
				...typed,
				body: { mode: "form-data", fields: [{ key: "plain", value: "hi" }] },
			};
			expect(generateHttpie(untyped).notes).toEqual([]);
		});

		it("urlencoded has no per-field type, so a stray one changes nothing", () => {
			const { code } = generateCurl({
				...typed,
				body: {
					mode: "x-www-form-urlencoded",
					fields: [{ key: "q", value: "a", contentType: "application/json" }],
				},
			});
			expect(code).toContain(`--data-urlencode 'q=a'`);
			expect(code).not.toContain("application/json");
		});

		it("masks the value and keeps the type", () => {
			const { code, masked } = generateCurl(
				{
					...typed,
					body: {
						mode: "form-data",
						fields: [{ key: "t", value: "s3cr3t", contentType: "text/plain" }],
					},
				},
				{ mask: true, secrets: ["s3cr3t"] }
			);
			expect(code).not.toContain("s3cr3t");
			expect(code).toContain("type=text/plain");
			expect(masked).toBe(true);
		});
	});

	it("urlencodes rather than raw-posting the x-www-form-urlencoded mode", () => {
		const urlencoded: SnippetRequest = {
			...GET,
			method: "POST",
			body: { mode: "x-www-form-urlencoded", fields: [{ key: "q", value: "a b&c" }] },
		};
		expect(generateCurl(urlencoded).code).toContain(`--data-urlencode 'q=a b&c'`);
		expect(generateFetch(urlencoded).code).toContain("new URLSearchParams()");
	});
});

describe("auth is applied, because the engine applies it at send time", () => {
	it("turns bearer into an Authorization header", () => {
		const request: SnippetRequest = { ...GET, auth: { mode: "bearer", token: "t0ken" } };
		expect(generateCurl(request).code).toContain(`-H 'Authorization: Bearer t0ken'`);
		expect(generateFetch(request).code).toContain(`"Authorization": "Bearer t0ken"`);
	});

	it("trims the bearer token, as the engine does (#3438)", () => {
		const request: SnippetRequest = { ...GET, auth: { mode: "bearer", token: " \t tok \t" } };
		expect(generateCurl(request).code).toContain(`-H 'Authorization: Bearer tok'`);
		expect(generateFetch(request).code).toContain(`"Authorization": "Bearer tok"`);
	});

	it.each(["", "   ", " \t "])(
		"sends no Authorization header for an empty bearer token %j (#3438)",
		(token) => {
			const request: SnippetRequest = { ...GET, auth: { mode: "bearer", token } };
			expect(generateCurl(request).code).not.toContain("Authorization");
			expect(generateFetch(request).code).not.toContain("Authorization");
		}
	);

	it("keeps a typed Authorization when the bearer token is empty", () => {
		const request: SnippetRequest = {
			...GET,
			headers: { Authorization: "Custom x" },
			auth: { mode: "bearer", token: " " },
		};
		const { code } = generateCurl(request);
		expect(code).toContain(`-H 'Authorization: Custom x'`);
		expect(code).not.toContain("Bearer");
	});

	it("uses -u for basic, and btoa for fetch", () => {
		const request: SnippetRequest = {
			...GET,
			auth: { mode: "basic", username: "ada", password: "p'ass" },
		};
		expect(generateCurl(request).code).toContain(`-u 'ada:p'\\''ass'`);
		expect(generateFetch(request).code).toContain(`"Basic " + btoa("ada:p'ass")`);
	});

	it("puts an api key in the header or the query, as configured", () => {
		const header = generateCurl({
			...GET,
			auth: { mode: "apikey", key: "X-Key", value: "abc", in: "header" },
		});
		expect(header.code).toContain(`-H 'X-Key: abc'`);

		const query = generateCurl({
			...GET,
			url: "https://api.example.com/v1/users?page=2#frag",
			auth: { mode: "apikey", key: "api key", value: "a b", in: "query" },
		});
		// Appended before the fragment - after it, the parameter never reaches
		// the server - and percent-encoded.
		expect(query.code).toContain("?page=2&api%20key=a%20b#frag");
	});

	it("encodes a query api key with Postman's query rule, as the engine sends it (#1771)", () => {
		// `|` and `+` go out raw, `=` only in the key is `%3D`, space and `&`
		// are encoded. Mutation check: `encodeURIComponent` in `appendQueryParam`
		// writes `k%3D1=a%7Cb%2Bc%3Dd%20%26` here.
		const { code } = generateCurl({
			...GET,
			url: "https://x/y",
			auth: { mode: "apikey", key: "k=1", value: "a|b+c=d &", in: "query" },
		});
		expect(code).toContain("'https://x/y?k%3D1=a|b+c=d%20%26'");
	});

	it("trims an api key's name and value as the engine does, in the query and the header", () => {
		const query = generateCurl({
			...GET,
			url: "https://x/y",
			auth: { mode: "apikey", key: " k ", value: "\tv ", in: "query" },
		});
		expect(query.code).toContain("'https://x/y?k=v'");

		const header = generateCurl({
			...GET,
			auth: { mode: "apikey", key: " X-Key ", value: " abc ", in: "header" },
		});
		expect(header.code).toContain("-H 'X-Key: abc'");

		const blank = generateCurl({
			...GET,
			url: "https://x/y",
			auth: { mode: "apikey", key: "  ", value: "v", in: "query" },
		});
		expect(blank.code).toContain("'https://x/y'");
		expect(authSecrets({ mode: "apikey", key: "K", value: " v " })).toEqual(["v"]);
	});

	it("appends a query api key before the fragment, reading a # inside a token as text (#3425)", () => {
		const { code } = generateCurl({
			...GET,
			url: "https://x/{{a#b}}?p=1#frag",
			auth: { mode: "apikey", key: "k", value: "v", in: "query" },
		});
		expect(code).toContain("'https://x/{{a#b}}?p=1&k=v#frag'");
		const tokenOnly = generateCurl({
			...GET,
			url: "https://x/{{a#b}}",
			auth: { mode: "apikey", key: "k", value: "v", in: "query" },
		});
		expect(tokenOnly.code).toContain("'https://x/{{a#b}}?k=v'");
	});

	it("says so when the mode cannot be reproduced statically", () => {
		const { code, notes } = generateCurl({
			...GET,
			auth: { mode: "oauth2", config: { clientId: "id" } },
		});
		expect(notes).toHaveLength(1);
		expect(notes[0]).toContain("OAuth 2.0");
		// The note is the whole point: nothing pretends a token was attached.
		expect(code).not.toContain("Authorization");
	});

	it("sends nothing for none/noauth", () => {
		expect(generateCurl({ ...GET, auth: { mode: "noauth" } }).notes).toEqual([]);
		expect(generateCurl({ ...GET, auth: { mode: "noauth" } }).code).not.toContain(
			"Authorization"
		);
	});

	it("builds the one secrets list from the secret variables and the auth", () => {
		expect(
			collectSecrets(
				{
					token: { value: "v-secret", secret: true },
					host: { value: "api.example.com", secret: false },
					plain: { value: "p" },
				},
				{ mode: "bearer", token: "t" }
			)
		).toEqual(["v-secret", "t"]);
		expect(collectSecrets({}, undefined)).toEqual([]);
	});

	it("names the credential values a caller should mask", () => {
		expect(authSecrets({ mode: "bearer", token: "t" })).toEqual(["t"]);
		expect(authSecrets({ mode: "bearer", token: " t \t" })).toEqual(["t"]);
		expect(authSecrets({ mode: "basic", username: "ada", password: "p" })).toEqual(["p"]);
		expect(authSecrets({ mode: "apikey", key: "K", value: "v" })).toEqual(["v"]);
		expect(authSecrets(undefined)).toEqual([]);
		expect(authSecrets({ mode: "oauth2" })).toEqual([]);
	});
});

describe("secret masking", () => {
	describe("a secret in the URL host (#2591)", () => {
		for (const secret of ["ACME", "bücher"]) {
			it(`masks ${secret} in every target once the host is lowercased and punycoded`, () => {
				const url = encodeUrlAsPostman(`https://${secret}.api.example/v1`);
				expect(url).not.toContain(secret);
				const scanned = CODE_TARGETS.map((target) => {
					const { code } = generateSnippet(
						target.id,
						{ ...GET, url },
						{ secrets: [secret], mask: true }
					);
					return code;
				});
				expect(scanned.length).toBeGreaterThan(0);
				for (const code of scanned) {
					expect(code).toContain(SECRET_PLACEHOLDER);
					expect(code).not.toContain(encodeHost(secret));
				}
			});
		}
	});

	const request: SnippetRequest = {
		method: "POST",
		url: "https://api.example.com/v1/users?token=s3cret",
		headers: { "X-Auth": "s3cret", "X-Other": "public" },
		body: { mode: "json", content: `{"key":"s3cret"}` },
		auth: { mode: "bearer", token: "s3cret" },
	};

	it("hides the value everywhere it landed, not just in the auth field", () => {
		const { code, masked } = generateCurl(request, { secrets: ["s3cret"], mask: true });
		expect(code).not.toContain("s3cret");
		// URL, header, body and the Authorization line all substituted.
		expect(code.split(SECRET_PLACEHOLDER)).toHaveLength(5);
		expect(code).toContain("public");
		expect(masked).toBe(true);
	});

	it("masks a padded bearer token by its trimmed value where it also landed (#3438)", () => {
		const padded: SnippetRequest = {
			...GET,
			url: "https://x/y?t=s3cret",
			auth: { mode: "bearer", token: " s3cret " },
		};
		const { code } = generateCurl(padded, {
			secrets: authSecrets(padded.auth),
			mask: true,
		});
		expect(code).not.toContain("s3cret");
	});

	it("leaves the value alone when masking is off", () => {
		const { code, masked } = generateCurl(request, { secrets: ["s3cret"], mask: false });
		expect(code).toContain("s3cret");
		expect(masked).toBe(false);
	});

	it("reports masked=false when no secret was actually present", () => {
		expect(generateCurl(GET, { secrets: ["absent"], mask: true }).masked).toBe(false);
	});

	it("ignores an empty or whitespace secret instead of shredding the output", () => {
		// A variable set to "" is `includes("")` everywhere - masking on it would
		// replace between every character of the command.
		// No auth: a bearer's Authorization header is masked by name regardless.
		const { code } = generateCurl(
			{ ...request, auth: undefined },
			{ secrets: ["", "   "], mask: true }
		);
		expect(code).toContain("s3cret");
		expect(code).not.toContain(SECRET_PLACEHOLDER);
	});

	it("masks the longer of two overlapping secrets whole", () => {
		const { code } = generateCurl(
			{ ...GET, headers: { "X-A": "abcdef" } },
			{ secrets: ["abc", "abcdef"], mask: true }
		);
		// Shortest-first would mask "abc" and leave "def" in the clear.
		expect(code).toContain(`'X-A: ${SECRET_PLACEHOLDER}'`);
		expect(code).not.toContain("def");
	});

	it("masks a value that itself contains a quote, which quoting would hide", () => {
		// Masking after quoting would search for `it's` in a string where it has
		// become `it'\''s` and find nothing.
		const { code } = generateCurl(
			{ ...GET, method: "POST", body: { mode: "text", content: "it's secret" } },
			{ secrets: ["it's secret"], mask: true }
		);
		expect(code).toContain(`--data-raw '${SECRET_PLACEHOLDER}'`);
	});

	describe("by header name (issue #1806)", () => {
		it("masks a typed Authorization header no secret variable holds", () => {
			const { code, masked } = generateCurl(
				{ ...GET, headers: { authorization: "Basic dXNlcjpwYXNz", "X-Other": "public" } },
				{ secrets: [], mask: true }
			);
			expect(code).toContain(`-H 'authorization: ${SECRET_PLACEHOLDER}'`);
			expect(code).not.toContain("dXNlcjpwYXNz");
			expect(code).toContain("X-Other: public");
			expect(masked).toBe(true);
		});

		it("masks the header the API-key auth names, whatever it is called", () => {
			const request: SnippetRequest = {
				...GET,
				headers: { "x-tenant-key": "k-123" },
				auth: { mode: "apikey", key: "X-Tenant-Key", value: "", in: "header" },
			};
			const { code } = generateCurl(request, { secrets: [], mask: true });
			expect(code).toContain(`-H 'x-tenant-key: ${SECRET_PLACEHOLDER}'`);
			expect(code).not.toContain("k-123");
		});

		it("masks the header a padded API-key name points at", () => {
			const { code } = generateCurl(
				{
					...GET,
					headers: { "x-tenant-key": "k-123" },
					auth: { mode: "apikey", key: " \tX-Tenant-Key ", value: "", in: "header" },
				},
				{ secrets: [], mask: true }
			);
			expect(code).toContain(`-H 'x-tenant-key: ${SECRET_PLACEHOLDER}'`);
			expect(code).not.toContain("k-123");
		});

		it("does not treat a query-located API key's name as a header", () => {
			const { code } = generateCurl(
				{
					...GET,
					headers: { "X-Tenant-Key": "public" },
					auth: { mode: "apikey", key: "X-Tenant-Key", value: "", in: "query" },
				},
				{ secrets: [], mask: true }
			);
			expect(code).toContain("X-Tenant-Key: public");
		});

		it("leaves every header alone when masking is off", () => {
			const { code, masked } = generateCurl(
				{ ...GET, headers: { Authorization: "Bearer t0ken" } },
				{ secrets: [], mask: false }
			);
			expect(code).toContain("Authorization: Bearer t0ken");
			expect(masked).toBe(false);
		});

		it("leaves a sensitive header with nothing in it, and says nothing was masked", () => {
			const { code, masked } = generateCurl(
				{ ...GET, headers: { Cookie: "" } },
				{ secrets: [], mask: true }
			);
			expect(code).not.toContain(SECRET_PLACEHOLDER);
			expect(masked).toBe(false);
		});
	});

	describe("encoded forms", () => {
		const secret = "a b&c/d";

		it.each([
			["the query encoding", "https://h/p?k=a%20b%26c/d"],
			["URL text substituted into the query", "https://h/p?k=a%20b&c/d"],
			["encodeURIComponent", "https://h/p?k=a%20b%26c%2Fd"],
		])("masks a secret substituted as %s", (_name, url) => {
			const { code, masked } = generateCurl(
				{ ...GET, url },
				{ secrets: [secret], mask: true }
			);
			expect(code).toContain(`https://h/p?k=${SECRET_PLACEHOLDER}`);
			expect(code).not.toMatch(/a%20b/);
			expect(masked).toBe(true);
		});

		// Each spelling is one no other form produces: the path set encodes
		// `{` `}` and the backtick but leaves `/` where encodeURIComponent writes
		// `%2F`, and the fragment set encodes the backtick alone.
		it.each([
			["the path", "p{q}/r", "https://h/p%7Bq%7D/r/x", "https://h/<secret>/x"],
			["the fragment", "p{q}`r", "https://h/p#p{q}%60r", "https://h/p#<secret>"],
		])("masks a secret substituted into %s", (_name, secret, url, masked) => {
			const { code } = generateCurl({ ...GET, url }, { secrets: [secret], mask: true });
			expect(code).toContain(masked.replace("<secret>", SECRET_PLACEHOLDER));
			expect(code).not.toMatch(/%7B|%60/);
		});

		it("masks the longer secret's encoded form whole", () => {
			// "a%20b" is a prefix of "a%20bc": shortest-first would leave the "c".
			const { code } = generateCurl(
				{ ...GET, url: "https://h/p?k=a%20bc" },
				{ secrets: ["a b", "a bc"], mask: true }
			);
			expect(code).toContain(`?k=${SECRET_PLACEHOLDER}`);
			expect(code).not.toContain("c'");
		});

		it("does not expand a whitespace-only secret into its encoded form", () => {
			const { code } = generateCurl(
				{ ...GET, url: "https://h/p?k=%20" },
				{ secrets: [" "], mask: true }
			);
			expect(code).toContain("%20");
		});
	});
});

/**
 * The three targets added after curl and fetch, each with its own quoting rule.
 *
 * The shared half - auth flattening, secret masking, which body mode is which -
 * is `prepare.ts` and is already covered above, so these cases are about the
 * part that cannot be shared: how each language spells a string, and which
 * argument makes it send multipart rather than urlencoded. Every body case
 * decodes the emitted literal rather than comparing to one, so a different but
 * correct escaping still passes.
 */

/** Undo PowerShell single-quoting: the only escape is a doubled quote. */
function unquotePowerShell(quoted: string): string {
	const match = /^'([\s\S]*)'$/.exec(quoted);
	if (!match) throw new Error(`not single-quoted: ${quoted}`);
	return match[1].split("''").join("'");
}

describe("HTTPie", () => {
	for (const [name, content] of HOSTILE) {
		it(`round-trips ${name} through --raw`, () => {
			const { code } = generateHttpie({
				...GET,
				method: "POST",
				body: { mode: "json", content },
			});
			const marker = "--raw ";
			const raw = code.slice(code.indexOf(marker) + marker.length).trim();
			expect(unquoteShell(raw)).toBe(content);
		});
	}

	it("writes headers as bare Name:value words, not -H pairs", () => {
		const { code } = generateHttpie({ ...GET, headers: { Accept: "application/json" } });
		expect(code).toContain("http GET 'https://api.example.com/v1/users'");
		expect(code).toContain(`'Accept:application/json'`);
		expect(code).not.toContain("-H ");
	});

	it("uses -a for basic auth", () => {
		const { code } = generateHttpie({
			...GET,
			auth: { mode: "basic", username: "ada", password: "p'ass" },
		});
		expect(code).toContain(`-a 'ada:p'\\''ass'`);
	});

	it("asks for multipart explicitly, since --form alone is urlencoded", () => {
		const { code } = generateHttpie({
			...GET,
			method: "POST",
			headers: { "Content-Type": "multipart/form-data" },
			body: { mode: "form-data", fields: [{ key: "name", value: "ada" }] },
		});
		// Without `--multipart`, HTTPie sends a urlencoded body for a request Vayu
		// sends as multipart - silently, which is the whole risk.
		expect(code).toContain("--multipart");
		expect(code).toContain(`'name=ada'`);
		expect(code).not.toContain("multipart/form-data");
	});

	it("uses --form for the urlencoded mode", () => {
		const { code } = generateHttpie({
			...GET,
			method: "POST",
			body: { mode: "x-www-form-urlencoded", fields: [{ key: "q", value: "a b" }] },
		});
		expect(code).toContain("--form");
		expect(code).not.toContain("--multipart");
		expect(code).toContain(`'q=a b'`);
	});
});

describe("PowerShell", () => {
	for (const [name, content] of HOSTILE) {
		it(`round-trips ${name}`, () => {
			const { code } = generatePowerShell({
				...GET,
				method: "POST",
				body: { mode: "json", content },
			});
			// Sliced to the blank line, not to the end of a line: a PowerShell
			// single-quoted string may span lines, and a newline body is exactly
			// the case where splitting on "\n" would read back a truncated value
			// and pass anyway.
			const start = code.indexOf("$body = ") + "$body = ".length;
			const end = code.indexOf("\n\n", start);
			expect(unquotePowerShell(code.slice(start, end))).toBe(content);
		});
	}

	it("escapes a quote by doubling it, never the POSIX way", () => {
		const { code } = generatePowerShell({
			...GET,
			method: "POST",
			body: { mode: "text", content: "it's here" },
		});
		expect(code).toContain(`'it''s here'`);
		// A POSIX `'\''` here puts a literal backslash in the data and leaves the
		// string unterminated.
		expect(code).not.toContain(String.raw`'\''`);
	});

	it("leaves a PowerShell expansion literal inside single quotes", () => {
		const { code } = generatePowerShell({
			...GET,
			method: "POST",
			body: { mode: "text", content: "$env:PATH `whoami`" },
		});
		expect(code).toContain("'$env:PATH `whoami`'");
	});

	it("calls Invoke-RestMethod rather than curl, which is an alias for it", () => {
		const { code } = generatePowerShell(GET);
		expect(code).toContain("Invoke-RestMethod");
		expect(code).toContain("-Method GET");
		expect(code).not.toContain("curl");
	});

	it("builds the basic header inline rather than a PSCredential", () => {
		const { code } = generatePowerShell({
			...GET,
			auth: { mode: "basic", username: "ada", password: "pass" },
		});
		expect(code).toContain("[Convert]::ToBase64String");
		expect(code).toContain("'ada:pass'");
		expect(code).not.toContain("-Credential");
	});

	it("uses -Form for multipart and -Body for urlencoded", () => {
		const multipart = generatePowerShell({
			...GET,
			method: "POST",
			body: { mode: "form-data", fields: [{ key: "a", value: "b" }] },
		});
		expect(multipart.code).toContain("-Form $body");

		const urlencoded = generatePowerShell({
			...GET,
			method: "POST",
			body: { mode: "x-www-form-urlencoded", fields: [{ key: "a", value: "b" }] },
		});
		expect(urlencoded.code).toContain("-Body $body");
		expect(urlencoded.code).not.toContain("-Form");
	});

	describe("urlencoded fields that share a name (#3216)", () => {
		const urlencoded = (fields: Array<{ key: string; value: string }>): SnippetRequest => ({
			...GET,
			method: "POST",
			body: { mode: "x-www-form-urlencoded", fields },
		});

		it("sends one pre-encoded string with every pair, in row order, instead of a hashtable", () => {
			const { code, notes } = generatePowerShell(
				urlencoded([
					{ key: "a", value: "1" },
					{ key: "b", value: "x" },
					{ key: "A", value: "2" },
				])
			);
			// A hashtable literal repeating a name, in any case, does not parse.
			expect(code).not.toContain("@{");
			expect(code).toContain("$body = 'a=1&b=x&A=2'");
			expect(code).toContain("-Body $body");
			expect(code).toContain("-ContentType 'application/x-www-form-urlencoded'");
			expect(notes.join(" ")).toContain("Fields named A repeat");
		});

		it("encodes names and values as the engine does, quote and reserved characters included", () => {
			const { code } = generatePowerShell(
				urlencoded([
					{ key: "q k", value: "it's a&b=c" },
					{ key: "q k", value: "(!*)~é" },
				])
			);
			expect(code).toContain("$body = 'q%20k=it%27s%20a%26b%3Dc&q%20k=%28%21%2A%29~%C3%A9'");
		});

		it("leaves the type to a declared Content-Type header", () => {
			const { code } = generatePowerShell({
				...urlencoded([
					{ key: "a", value: "1" },
					{ key: "a", value: "2" },
				]),
				headers: [{ name: "content-type", value: "application/x-www-form-urlencoded" }],
			});
			expect(code).toContain("'content-type' = 'application/x-www-form-urlencoded'");
			expect(code).not.toContain("-ContentType");
		});

		it("keeps the hashtable when no name repeats", () => {
			const { code } = generatePowerShell(
				urlencoded([
					{ key: "a", value: "1" },
					{ key: "b", value: "2" },
				])
			);
			expect(code).toContain("$body = @{");
			expect(code).not.toContain("-ContentType");
		});
	});

	it("builds the multipart hashtable [ordered], so -Form sends the parts in row order", () => {
		// Mutation check: a plain `@{` hashtable enumerates in no promised order.
		const multipart = generatePowerShell({
			...GET,
			method: "POST",
			body: { mode: "form-data", fields: [{ key: "a", value: "b" }] },
		});
		expect(multipart.code).toContain("$body = [ordered]@{");

		const urlencoded = generatePowerShell({
			...GET,
			method: "POST",
			body: { mode: "x-www-form-urlencoded", fields: [{ key: "a", value: "b" }] },
		});
		expect(urlencoded.code).toContain("$body = @{");
		expect(urlencoded.code).not.toContain("[ordered]");
	});
});

describe("Python requests", () => {
	for (const [name, content] of HOSTILE) {
		it(`round-trips ${name}`, () => {
			const { code } = generatePython({
				...GET,
				method: "POST",
				body: { mode: "json", content },
			});
			const line = code.split("\n").find((l) => l.startsWith("data = "))!;
			// JSON's escape set is a strict subset of Python's and means the same
			// thing in both, so parsing the literal back as JSON is a faithful read.
			expect(JSON.parse(line.slice("data = ".length))).toBe(content);
		});
	}

	it("imports requests and prints the outcome", () => {
		const { code } = generatePython(GET);
		expect(code.startsWith("import requests")).toBe(true);
		expect(code).toContain('requests.request(\n    "GET",');
		expect(code).toContain("print(response.status_code, response.text)");
	});

	it("sends a composed body with data=, not json=, which would re-serialize it", () => {
		const { code } = generatePython({
			...GET,
			method: "POST",
			body: { mode: "json", content: '{"a":1}' },
		});
		expect(code).toContain("data=data,");
		expect(code).not.toContain("json=");
	});

	it("uses files= for multipart and data= for urlencoded", () => {
		const multipart = generatePython({
			...GET,
			method: "POST",
			body: { mode: "form-data", fields: [{ key: "a", value: "b" }] },
		});
		// `files=` is what makes requests send multipart; a multipart body passed
		// as `data=` is silently urlencoded.
		expect(multipart.code).toContain("files=files,");

		const urlencoded = generatePython({
			...GET,
			method: "POST",
			body: { mode: "x-www-form-urlencoded", fields: [{ key: "a", value: "b" }] },
		});
		expect(urlencoded.code).toContain("data=data,");
		expect(urlencoded.code).not.toContain("files=");
	});

	it("passes basic auth as the tuple requests takes", () => {
		const { code } = generatePython({
			...GET,
			auth: { mode: "basic", username: "ada", password: 'p"ass' },
		});
		expect(code).toContain('auth = ("ada", "p\\"ass")');
		expect(code).toContain("auth=auth,");
	});
});

/**
 * The file-reference edges: a value the *shell* hands over byte for byte can
 * still be read by the client as a path.
 *
 * Quoting cannot help here - the bytes arrive intact and the client interprets
 * them. curl's `-F` reads a value starting with `@` or `<` as a file to upload
 * and `;type=` as a per-part override; HTTPie's item grammar reads `=@` the
 * same way, `==` as a query parameter, and a `:`/`@` in the key as a header or
 * a file upload. So the fix is the flag and the escape, and these cases decode
 * what the *client* will parse rather than the bytes we chose to write.
 */

/** The generated curl command's arguments, one per continuation line. */
function curlArgs(code: string): string[] {
	return code.split("\\\n").map((line) => line.trim());
}

/** The decoded `key=value` pairs curl receives for one flag. */
function curlPairs(code: string, flag: string): Array<[string, string]> {
	return curlArgs(code)
		.filter((arg) => arg.startsWith(`${flag} `))
		.map((arg): [string, string] => {
			const decoded = unquoteShell(arg.slice(flag.length + 1));
			const split = decoded.indexOf("=");
			return [decoded.slice(0, split), decoded.slice(split + 1)];
		});
}

/**
 * The request items of a generated HTTPie command, unquoted from the shell.
 *
 * An item is a bare quoted word, which a header is too - so the requests below
 * carry no headers, and the URL sits on the first line beside `http METHOD`.
 */
function httpieItems(code: string): string[] {
	return code
		.split("\\\n")
		.map((line) => line.trim())
		.filter((arg) => arg.startsWith("'"))
		.map(unquoteShell);
}

/**
 * Parse an HTTPie request item the way HTTPie does.
 *
 * Mirrors HTTPie's `KeyValueArgType.tokenize`: the specials are `:`, `=` and
 * `@` only. A backslash before one is consumed as its escape; a backslash
 * before anything else, another backslash included, is kept with that character
 * as two literals, so pairs are consumed left to right. The separator is then
 * the *earliest* unescaped one, longest first at that position. Returning the
 * separator is the point: an item that parses with `=@` instead of `=` is a
 * file read, and one that parses with `==` is a query parameter, both with a
 * perfectly innocent-looking key and value.
 */
function parseHttpieItem(item: string): { key: string; value: string; separator: string } {
	const special = new Set([":", "=", "@"]);
	const characters: Array<{ char: string; escaped: boolean }> = [];
	for (let i = 0; i < item.length; i++) {
		if (item[i] !== "\\") {
			characters.push({ char: item[i], escaped: false });
			continue;
		}
		const next = item[i + 1] ?? "";
		i++;
		if (special.has(next)) {
			characters.push({ char: next, escaped: true });
			continue;
		}
		characters.push({ char: "\\", escaped: false });
		if (next) characters.push({ char: next, escaped: false });
	}
	// An escaped character occupies one position in both strings, so an index
	// found in `visible` addresses `literal` unchanged.
	const visible = characters.map((c) => (c.escaped ? "\u0000" : c.char)).join("");
	const literal = characters.map((c) => c.char).join("");

	let at = -1;
	let separator = "";
	for (const candidate of [":=@", "=@", ":=", "==", "=", ":", "@"]) {
		const index = visible.indexOf(candidate);
		if (index === -1) continue;
		if (at === -1 || index < at || (index === at && candidate.length > separator.length)) {
			at = index;
			separator = candidate;
		}
	}
	if (at === -1) throw new Error(`no separator in item: ${item}`);
	return { key: literal.slice(0, at), value: literal.slice(at + separator.length), separator };
}

describe("a form value is never read as a local file", () => {
	const FILE_REFERENCE_VALUES: Array<[string, string]> = [
		["a leading @", "@/etc/passwd"],
		["a leading <", "</etc/passwd"],
		["a ;type= override", "report;type=text/html"],
		["a leading =", "=not-a-query-parameter"],
	];

	for (const [name, value] of FILE_REFERENCE_VALUES) {
		it(`curl sends ${name} as data`, () => {
			const { code } = generateCurl({
				...GET,
				method: "POST",
				body: { mode: "form-data", fields: [{ key: "field", value }] },
			});
			expect(curlArgs(code).some((arg) => arg.startsWith("-F "))).toBe(false);
			expect(curlPairs(code, "--form-string")).toEqual([["field", value]]);
		});

		it(`HTTPie sends ${name} as data`, () => {
			const { code } = generateHttpie({
				...GET,
				method: "POST",
				body: { mode: "form-data", fields: [{ key: "field", value }] },
			});
			expect(parseHttpieItem(httpieItems(code)[0])).toEqual({
				key: "field",
				value,
				separator: "=",
			});
		});
	}

	const HOSTILE_KEYS: Array<[string, string]> = [
		["a space", "field name"],
		["an ampersand", "a&b"],
		["an equals sign", "a=b"],
		["an at sign", "user@host"],
	];

	for (const [name, key] of HOSTILE_KEYS) {
		it(`curl encodes a urlencoded key containing ${name}`, () => {
			const { code } = generateCurl({
				...GET,
				method: "POST",
				body: { mode: "x-www-form-urlencoded", fields: [{ key, value: "v" }] },
			});
			const [[emittedKey, emittedValue]] = curlPairs(code, "--data-urlencode");
			// curl encodes only what follows the first `=`, so any of these surviving
			// raw in the name is the bug: `&` starts a second field, `@` is curl's
			// `name@file` file read, and a space is simply a different name. `=` needs
			// no case of its own - raw, it *is* the split, so the decode below fails.
			expect(emittedKey).not.toMatch(/[ &@]/);
			expect(decodeURIComponent(emittedKey)).toBe(key);
			expect(emittedValue).toBe("v");
		});

		it(`HTTPie escapes a form key containing ${name}`, () => {
			const { code } = generateHttpie({
				...GET,
				method: "POST",
				body: { mode: "x-www-form-urlencoded", fields: [{ key, value: "v" }] },
			});
			expect(parseHttpieItem(httpieItems(code)[0])).toEqual({
				key,
				value: "v",
				separator: "=",
			});
		});
	}

	// A backslash is not special to HTTPie, so it goes out as written: doubling it
	// would send two (#3197).
	const BACKSLASH_VALUES: Array<[string, string]> = [
		["one backslash", String.raw`C:\temp`],
		["two backslashes", String.raw`C:\\temp`],
		["a trailing backslash", "C:\\temp\\"],
		["an even run before a separator", String.raw`a\\=b`],
	];

	for (const [name, value] of BACKSLASH_VALUES) {
		it(`HTTPie sends a form value with ${name} unchanged`, () => {
			const { code, notes } = generateHttpie({
				...GET,
				method: "POST",
				body: { mode: "form-data", fields: [{ key: "path", value }] },
			});
			const [item] = httpieItems(code);
			expect(item).toBe(`path=${value}`);
			expect(parseHttpieItem(item)).toEqual({ key: "path", value, separator: "=" });
			expect(notes.filter((note) => note.includes("backslash"))).toEqual([]);
		});
	}

	it("HTTPie keeps an even run of backslashes in a key before an escaped separator", () => {
		const key = String.raw`a\\=b`;
		const { code, notes } = generateHttpie({
			...GET,
			method: "POST",
			body: { mode: "x-www-form-urlencoded", fields: [{ key, value: "v" }] },
		});
		expect(parseHttpieItem(httpieItems(code)[0])).toEqual({ key, value: "v", separator: "=" });
		expect(notes).toEqual([]);
	});

	const INEXPRESSIBLE: Array<[string, Array<{ key: string; value: string }>]> = [
		["a value", [{ key: "path", value: String.raw`C:\=temp` }]],
		["a value before a colon", [{ key: "path", value: String.raw`a\:b` }]],
		["a key", [{ key: String.raw`a\=b`, value: "v" }]],
		["a key that ends in one, before the separator HTTPie reads", [{ key: "a\\", value: "v" }]],
		["an odd run of three", [{ key: "path", value: String.raw`a\\\@b` }]],
		[
			"several fields, said once",
			[
				{ key: "one", value: String.raw`a\=b` },
				{ key: "two", value: String.raw`c\@d` },
			],
		],
	];

	for (const [name, fields] of INEXPRESSIBLE) {
		it(`HTTPie says a backslash before a separator in ${name} cannot be expressed`, () => {
			const { notes } = generateHttpie({
				...GET,
				method: "POST",
				body: { mode: "x-www-form-urlencoded", fields },
			});
			expect(
				notes.filter((note) => note.startsWith("HTTPie cannot express a backslash"))
			).toHaveLength(1);
		});
	}

	it("HTTPie says it for a file part's name too", () => {
		const { notes } = generateHttpie({
			...GET,
			method: "POST",
			body: {
				mode: "form-data",
				fields: [
					{ key: String.raw`up\@load`, value: "", type: "file", src: "/data/a.bin" },
				],
			},
		});
		expect(notes.some((note) => note.startsWith("HTTPie cannot express a backslash"))).toBe(
			true
		);
	});

	it("PowerShell says -Form needs 6.1+, and says it only where -Form is used", () => {
		const multipart = generatePowerShell({
			...GET,
			method: "POST",
			body: { mode: "form-data", fields: [{ key: "a", value: "b" }] },
		});
		// Atop the snippet: Windows PowerShell 5.1 has no `-Form` at all, and it is
		// the shell whose `curl` alias is why this target exists.
		expect(multipart.code.startsWith("# requires PowerShell 6.1+ (-Form)")).toBe(true);
		expect(multipart.code).toContain("-Form $body");

		const urlencoded = generatePowerShell({
			...GET,
			method: "POST",
			body: { mode: "x-www-form-urlencoded", fields: [{ key: "a", value: "b" }] },
		});
		expect(urlencoded.code).not.toContain("6.1+");
	});
});

describe("every target, on the shared rules", () => {
	const request: SnippetRequest = {
		method: "POST",
		url: "https://api.example.com/v1/users?token=s3cret",
		headers: { "X-Auth": "s3cret" },
		body: { mode: "json", content: '{"key":"s3cret"}' },
		auth: { mode: "bearer", token: "s3cret" },
	};

	for (const target of CODE_TARGETS) {
		it(`${target.label} masks every secret when asked`, () => {
			const { code, masked } = target.generate(request, { secrets: ["s3cret"], mask: true });
			// Masking lives in `prepare.ts`, so a target that reached around it -
			// reading `request` instead of the prepared shape - leaks here and only
			// here.
			expect(code).not.toContain("s3cret");
			expect(code).toContain(SECRET_PLACEHOLDER);
			expect(masked).toBe(true);
		});

		it(`${target.label} carries the note for an auth mode it cannot reproduce`, () => {
			const { notes } = target.generate({ ...GET, auth: { mode: "aws", config: {} } });
			expect(notes.join(" ")).toContain("AWS signature");
		});

		it(`${target.label} names an unsent mode by its label and says Vayu does not send it`, () => {
			const { notes } = target.generate({ ...GET, auth: { mode: "hawk", config: {} } });
			const note = notes.join(" ");
			expect(note).toContain("Hawk - Vayu does not send this auth type");
			expect(note).toContain("so the snippet carries no credentials");
			expect(note).not.toContain("hawk auth");
		});

		it(`${target.label} applies bearer auth rather than dropping it`, () => {
			const { code } = target.generate({ ...GET, auth: { mode: "bearer", token: "t0ken" } });
			expect(code).toContain("Authorization");
			expect(code).toContain("Bearer t0ken");
		});
	}
});

describe("the target registry", () => {
	it("dispatches by id", () => {
		expect(generateSnippet("curl", GET).code).toBe(generateCurl(GET).code);
		expect(generateSnippet("fetch", GET).code).toBe(generateFetch(GET).code);
		expect(generateSnippet("httpie", GET).code).toBe(generateHttpie(GET).code);
		expect(generateSnippet("python", GET).code).toBe(generatePython(GET).code);
		expect(generateSnippet("powershell", GET).code).toBe(generatePowerShell(GET).code);
	});

	it("throws on an unknown target rather than guessing a language", () => {
		expect(() => generateSnippet("ruby" as (typeof CODE_TARGETS)[number]["id"], GET)).toThrow(
			/Unknown code target/
		);
	});

	it("every registered target generates something for a bare GET", () => {
		expect(CODE_TARGETS.length).toBeGreaterThan(0);
		for (const target of CODE_TARGETS) {
			expect(target.generate(GET).code.length).toBeGreaterThan(0);
		}
	});

	it("gives every target a unique id and a label", () => {
		const ids = CODE_TARGETS.map((t) => t.id);
		// The id is what the section's Select persists in component state and
		// what `generateSnippet` dispatches on; a duplicate would silently
		// shadow one target with another.
		expect(new Set(ids).size).toBe(ids.length);
		for (const target of CODE_TARGETS) {
			expect(target.label.length).toBeGreaterThan(0);
		}
	});
});

/**
 * A request that skips certificate verification (issue #706). curl has the
 * flag and emits it; the round trip through `parseCommand` is what keeps the
 * paste and the snippet describing one request.
 */
describe("a request with TLS verification off", () => {
	const INSECURE: SnippetRequest = {
		method: "GET",
		url: "https://internal.example.com/health",
		verifySSL: false,
	};

	it("curl emits -k, and parseCurl reads it back as the same setting", () => {
		const { code } = generateCurl(INSECURE);
		expect(code).toContain(" -k");
		const reparsed = parseCommand(code.split("\\\n").join(" "));
		expect(reparsed?.verifySSL).toBe(false);
	});

	it("says nothing when the request verifies, which is curl's own default", () => {
		const { code } = generateCurl({ ...INSECURE, verifySSL: true });
		expect(code).not.toContain(" -k");
	});

	it("treats an unstated verifySSL as verifying", () => {
		// Every caller that predates the field, and the codegen preview's own
		// fixtures: absent must not read as "do not verify".
		const { code } = generateCurl({ method: "GET", url: "https://api.example.com/" });
		expect(code).not.toContain(" -k");
	});
});

/**
 * A header row with no value (issue #3220). The engine sends it empty, and
 * curl's `Name: ` means "remove this header", so the snippet writes `Name;`;
 * read back, it is the same empty row rather than a removal.
 */
describe("a header row with no value", () => {
	const BLANK: SnippetRequest = {
		method: "GET",
		url: "https://api.example.com/",
		headers: [
			{ name: "X-Empty", value: "" },
			{ name: "X-Spaces", value: "  " },
			{ name: "Content-Type", value: "" },
			{ name: "X-Key", value: "v" },
		],
	};

	it("curl writes Name; for a blank value, and the removal spelling for a blank Content-Type", () => {
		const { code } = generateCurl(BLANK);
		expect(code).toContain("-H 'X-Empty;'");
		expect(code).toContain("-H 'X-Spaces;'");
		expect(code).toContain("-H 'Content-Type: '");
		expect(code).toContain("-H 'X-Key: v'");
	});

	it("round-trips through parseCurl as an empty row, never a removal", () => {
		const reparsed = parseCommand(generateCurl(BLANK).code.split("\\\n").join(" "))!;
		expect(reparsed.headers.map((h) => [h.key, h.value])).toEqual([
			["X-Empty", ""],
			["X-Spaces", ""],
			["X-Key", "v"],
		]);
		expect(reparsed.disabledSystemHeaders).toEqual(["content-type"]);
	});
});

/**
 * A request that follows redirects (issue #1445). The split is the opposite
 * of `-k` above: curl does NOT follow unless told to, while the engine (and
 * this field's own default) does, so it is the common case that needs the
 * flag rather than the departure from it.
 */
describe("a request that follows redirects", () => {
	const FOLLOWING: SnippetRequest = {
		method: "GET",
		url: "https://api.example.com/",
		followRedirects: true,
	};

	it("curl emits -L, and parseCurl reads it back as the same setting", () => {
		const { code } = generateCurl(FOLLOWING);
		expect(code).toContain(" -L");
		const reparsed = parseCommand(code.split("\\\n").join(" "));
		expect(reparsed?.followRedirects).toBe(true);
	});

	it("says nothing when the request does not follow, which is curl's own default", () => {
		const { code } = generateCurl({ ...FOLLOWING, followRedirects: false });
		expect(code).not.toContain(" -L");
	});

	it("treats an unstated followRedirects as following, the engine's own default", () => {
		const { code } = generateCurl({ method: "GET", url: "https://api.example.com/" });
		expect(code).toContain(" -L");
	});
});

/**
 * The transfer settings every target reads (issue #3195): redirects, TLS
 * verification, the request's own timeout and, for curl, the protocol. A target
 * with a native spelling emits it; one without says so in a note, so no snippet
 * silently describes a different request than Vayu sends. Nothing is asserted
 * about a default a client already has in common with Vayu.
 */
describe("transfer settings across the targets", () => {
	const BASE: SnippetRequest = { method: "GET", url: "https://api.example.com/" };
	const OFF: SnippetRequest = { ...BASE, followRedirects: false };
	const FOLLOWING_CAPPED: SnippetRequest = { ...BASE, followRedirects: true, maxRedirects: 3 };
	const INSECURE: SnippetRequest = { ...BASE, verifySSL: false };
	const TIMED: SnippetRequest = { ...BASE, timeout: 2500 };
	const joined = (notes: string[]) => notes.join("\n");

	describe("curl", () => {
		it("caps the hops beside -L, and parseCurl reads the cap back", () => {
			const { code } = generateCurl(FOLLOWING_CAPPED);
			expect(code).toContain(" -L");
			expect(code).toContain("--max-redirs 3");
			const reparsed = parseCommand(code.split("\\\n").join(" "));
			expect(reparsed?.followRedirects).toBe(true);
			expect(reparsed?.maxRedirects).toBe(3);
		});

		it("states no cap when the request does not follow, or names none", () => {
			expect(generateCurl({ ...OFF, maxRedirects: 3 }).code).not.toContain("--max-redirs");
			expect(generateCurl(BASE).code).not.toContain("--max-redirs");
		});

		it("keeps a cap of zero, which is a number and not an absent one", () => {
			expect(generateCurl({ ...BASE, maxRedirects: 0 }).code).toContain("--max-redirs 0");
		});

		it("emits the timeout in seconds, decimals kept", () => {
			expect(generateCurl(TIMED).code).toContain("--max-time 2.5");
			expect(generateCurl({ ...BASE, timeout: 30000 }).code).toContain("--max-time 30");
		});

		it("parseCurl reads the written timeout back as the same milliseconds (#3426)", () => {
			for (const timeout of [2500, 30_000, 1]) {
				const { code } = generateCurl({ ...BASE, timeout });
				expect(parseCommand(code.split("\\\n").join(" "))?.timeout).toBe(timeout);
			}
		});

		it("says nothing about a timeout the request does not state", () => {
			expect(generateCurl(BASE).code).not.toContain("--max-time");
			expect(generateCurl({ ...BASE, timeout: null }).code).not.toContain("--max-time");
		});

		it("asks for the protocol the request names, and nothing for auto", () => {
			expect(generateCurl({ ...BASE, httpVersion: "http1.1" }).code).toContain("--http1.1");
			expect(generateCurl({ ...BASE, httpVersion: "http2" }).code).toContain("--http2");
			const auto = generateCurl({ ...BASE, httpVersion: "auto" }).code;
			expect(auto).not.toContain("--http");
			expect(generateCurl(BASE).code).not.toContain("--http");
		});

		it("adds no note for any of them", () => {
			const all = {
				...FOLLOWING_CAPPED,
				...INSECURE,
				...TIMED,
				httpVersion: "http2" as const,
			};
			expect(generateCurl(all).notes).toEqual([]);
		});
	});

	describe("HTTPie", () => {
		it("follows by default, because HTTPie does not unless told to", () => {
			expect(generateHttpie(BASE).code).toContain("--follow");
		});

		it("caps the hops beside --follow", () => {
			const { code } = generateHttpie(FOLLOWING_CAPPED);
			expect(code).toContain("--follow");
			expect(code).toContain("--max-redirects=3");
		});

		it("emits neither flag when the request does not follow", () => {
			const { code } = generateHttpie({ ...OFF, maxRedirects: 3 });
			expect(code).not.toContain("--follow");
			expect(code).not.toContain("--max-redirects");
		});

		it("turns verification off with --verify=no, and only then", () => {
			expect(generateHttpie(INSECURE).code).toContain("--verify=no");
			expect(generateHttpie({ ...BASE, verifySSL: true }).code).not.toContain("--verify");
			expect(generateHttpie(BASE).code).not.toContain("--verify");
		});

		it("emits the timeout in seconds, and nothing when none is stated", () => {
			expect(generateHttpie(TIMED).code).toContain("--timeout=2.5");
			expect(generateHttpie(BASE).code).not.toContain("--timeout");
		});

		it("adds no note for any of them", () => {
			expect(generateHttpie({ ...FOLLOWING_CAPPED, ...INSECURE, ...TIMED }).notes).toEqual(
				[]
			);
		});
	});

	describe("Python requests", () => {
		it("writes allow_redirects=False only when the request does not follow", () => {
			expect(generatePython(OFF).code).toContain("allow_redirects=False,");
			expect(generatePython(BASE).code).not.toContain("allow_redirects");
		});

		it("writes verify=False only when verification is off", () => {
			expect(generatePython(INSECURE).code).toContain("verify=False,");
			expect(generatePython(BASE).code).not.toContain("verify=");
		});

		it("writes the timeout in seconds, and nothing when none is stated", () => {
			expect(generatePython(TIMED).code).toContain("timeout=2.5,");
			expect(generatePython(BASE).code).not.toContain("timeout=");
		});

		it("has no spelling for a hop cap, so a following request with one gets a note", () => {
			const { code, notes } = generatePython(FOLLOWING_CAPPED);
			expect(code).not.toContain("redirects=3");
			expect(joined(notes)).toContain("max_redirects");
			expect(joined(notes)).toContain("allows 3");
		});

		it("says nothing about a cap the request does not state, or cannot use", () => {
			expect(generatePython(BASE).notes).toEqual([]);
			expect(generatePython({ ...OFF, maxRedirects: 3 }).notes).toEqual([]);
		});

		it("keeps the call arguments inside the request( ... ) call", () => {
			const { code } = generatePython({ ...OFF, ...INSECURE, ...TIMED });
			expect(code).toMatch(
				/requests\.request\(\n {4}"GET",\n {4}"[^"]+",\n {4}allow_redirects=False,\n {4}verify=False,\n {4}timeout=2\.5,\n\)/
			);
		});
	});

	describe("PowerShell", () => {
		it("turns following off with -MaximumRedirection 0", () => {
			expect(generatePowerShell(OFF).code).toContain("-MaximumRedirection 0");
		});

		it("caps a following request's hops, and states nothing when it names none", () => {
			expect(generatePowerShell(FOLLOWING_CAPPED).code).toContain("-MaximumRedirection 3");
			expect(generatePowerShell(BASE).code).not.toContain("-MaximumRedirection");
		});

		it("does not let a cap on an off request undo the off", () => {
			const { code } = generatePowerShell({ ...OFF, maxRedirects: 3 });
			expect(code).toContain("-MaximumRedirection 0");
			expect(code).not.toContain("-MaximumRedirection 3");
		});

		it("skips the certificate check when verification is off, and says which shells lack it", () => {
			const { code, notes } = generatePowerShell(INSECURE);
			expect(code).toContain("-SkipCertificateCheck");
			expect(joined(notes)).toContain("PowerShell 6 or later");
			expect(joined(notes)).toContain("5.1");
		});

		it("says nothing when the request verifies", () => {
			const { code, notes } = generatePowerShell(BASE);
			expect(code).not.toContain("-SkipCertificateCheck");
			expect(notes).toEqual([]);
		});

		it.each([
			[2500, 3],
			[1000, 1],
			[1, 1],
			[30000, 30],
			[30001, 31],
		])("rounds a %i ms timeout up to %i whole seconds", (timeout, seconds) => {
			expect(generatePowerShell({ ...BASE, timeout }).code).toContain(
				`-TimeoutSec ${seconds}`
			);
		});

		it("says nothing about a timeout the request does not state", () => {
			expect(generatePowerShell(BASE).code).not.toContain("-TimeoutSec");
		});
	});

	describe("fetch", () => {
		it("writes redirect: manual only when the request does not follow", () => {
			expect(generateFetch(OFF).code).toContain('redirect: "manual",');
			expect(generateFetch(BASE).code).not.toContain("redirect:");
		});

		it("notes a verification it cannot turn off, instead of emitting a verifying request silently", () => {
			const { code, notes } = generateFetch(INSECURE);
			expect(code).not.toContain("rejectUnauthorized");
			expect(joined(notes)).toContain("certificate");
			expect(joined(notes)).toContain("rejectUnauthorized");
		});

		it("notes a timeout, suggesting AbortSignal.timeout in milliseconds", () => {
			const { code, notes } = generateFetch(TIMED);
			expect(code).not.toContain("signal");
			expect(joined(notes)).toContain("AbortSignal.timeout(2500)");
		});

		it("notes a hop cap on a following request", () => {
			expect(joined(generateFetch(FOLLOWING_CAPPED).notes)).toContain("allows 3");
			expect(generateFetch({ ...OFF, maxRedirects: 3 }).notes).toEqual([]);
		});

		it("says nothing for a request that states none of them", () => {
			expect(generateFetch(BASE).notes).toEqual([]);
		});
	});

	describe("a request stating none of them", () => {
		it("adds no note, on any target", () => {
			for (const target of CODE_TARGETS) {
				expect(target.generate(BASE).notes).toEqual([]);
			}
		});

		it("never writes a NaN or an undefined, whatever the payload carries", () => {
			// A composed payload is cast to SnippetRequest, so a malformed value
			// reaches the generators as-is.
			const odd = {
				...BASE,
				maxRedirects: Number.NaN,
				timeout: Number.NaN,
				httpVersion: "spdy",
			} as unknown as SnippetRequest;
			for (const target of CODE_TARGETS) {
				const { code, notes } = target.generate(odd);
				expect(`${code}\n${notes.join("\n")}`).not.toMatch(/NaN|undefined/);
			}
			expect(generateCurl(odd).code).not.toMatch(/--max-time|--max-redirs|--http/);
		});
	});
});

/**
 * A stream-flagged request (issue #575). Two targets have a first-class
 * unbuffered mode and emit it; the three whose stock idiom buffers the whole
 * body say so, because a snippet that looked like the request would hang on an
 * endless stream and a reader would blame the endpoint.
 */
describe("a streaming request", () => {
	const STREAM: SnippetRequest = {
		method: "GET",
		url: "https://api.example.com/events",
		headers: { Accept: "text/event-stream" },
		stream: true,
	};

	it("curl emits -N, and parseCurl reads it back as the same setting", () => {
		const { code } = generateCurl(STREAM);
		expect(code).toContain(" -N");
		// The round trip issue #575 asks for, asserted through the real parser
		// rather than by eye: a flag the generator emits and the importer skips
		// would pass a one-sided test.
		const reparsed = parseCommand(code.split("\\\n").join(" "));
		expect(reparsed?.stream).toBe(true);
	});

	it("curl does not duplicate an Accept the request already declares", () => {
		const { code } = generateCurl(STREAM);
		expect(code.match(/Accept: text\/event-stream/g)).toHaveLength(1);
	});

	it("curl adds the implied Accept when the request declares none", () => {
		const { code } = generateCurl({ ...STREAM, headers: {} });
		expect(code).toContain("Accept: text/event-stream");
	});

	it("curl leaves a differently-declared Accept alone", () => {
		const { code } = generateCurl({
			...STREAM,
			headers: { Accept: "application/stream+json" },
		});
		expect(code).toContain("application/stream+json");
		expect(code).not.toContain("Accept: text/event-stream");
	});

	it("HTTPie emits its own --stream", () => {
		expect(generateHttpie(STREAM).code).toContain("--stream");
	});

	it("the buffering targets say they buffer, rather than emitting a command that hangs", () => {
		for (const generate of [generateFetch, generatePython, generatePowerShell]) {
			const { notes } = generate(STREAM);
			expect(notes.some((n) => n.includes("event stream"))).toBe(true);
		}
	});

	it("nothing changes for a request that is not a stream", () => {
		const plain: SnippetRequest = { ...STREAM, stream: false };
		expect(generateCurl(plain).code).not.toContain(" -N");
		expect(generateHttpie(plain).code).not.toContain("--stream");
		for (const generate of [generateFetch, generatePython, generatePowerShell]) {
			expect(generate(plain).notes.some((n) => n.includes("event stream"))).toBe(false);
		}
	});
});

/**
 * The Content-Type a body mode implies (issue #580, the rider #585 deferred here).
 *
 * Every content mode fell through `normalizeBody` as raw content with **no**
 * header, so a copied curl of a GraphQL or JSON-RPC request went out under
 * libcurl's `x-www-form-urlencoded` default and most servers answered 400 - the
 * snippet not doing what the app had just done, which is the one thing it is
 * for. The table mirrors the engine's `implied_content_type` (`text` included,
 * issue #2464) and `implied-content-type.conformance.test.ts` pins it to the
 * shared fixture.
 *
 * Asserted across every target rather than on curl alone: the rule lives in
 * `prepare.ts`, so a target that stopped emitting prepared headers would be the
 * failure this catches.
 */
describe("the Content-Type a body mode implies", () => {
	const withBody = (mode: string, content: string): SnippetRequest => ({
		...GET,
		method: "POST",
		body: { mode, content },
	});

	const CASES = [
		["json", '{"a":1}', "application/json"],
		["graphql", '{"query":"{ hero { name } }"}', "application/json"],
		["jsonrpc", '{"method":"eth_blockNumber","params":[]}', "application/json"],
		["xml", "<soap:Envelope><soap:Body/></soap:Envelope>", "application/xml"],
		["text", "plain words", "text/plain"],
	] as const;

	for (const [mode, content, expected] of CASES) {
		it(`sends a ${mode} body as ${expected} in every target`, () => {
			for (const target of CODE_TARGETS) {
				const { code } = target.generate(withBody(mode, content));
				expect(code, `${target.id} lost the header`).toContain(expected);
			}
		});
	}

	// The user-wins rule, the same one the engine (`body_content_type_header`)
	// and the request builder (`body/content-type.ts`) apply. SOAP 1.2 requires
	// `application/soap+xml`, so overwriting it would break the audience the xml
	// mode exists for.
	it("keeps a declared Content-Type instead of replacing it", () => {
		const { code } = generateCurl({
			...withBody("xml", "<a/>"),
			headers: { "Content-Type": "application/soap+xml" },
		});
		expect(code).toContain("application/soap+xml");
		expect(code).not.toContain("application/xml");
	});

	it("recognises a declared header whatever its casing", () => {
		const { code } = generateCurl({
			...withBody("xml", "<a/>"),
			headers: { "content-type": "text/xml" },
		});
		expect(code).toContain("text/xml");
		expect(code).not.toContain("application/xml");
	});

	// A text body that is really a CSV or a JWT declares its own header, and that
	// one wins like any other (issue #2464).
	it("keeps a declared Content-Type on a text body", () => {
		for (const target of CODE_TARGETS) {
			const { code } = target.generate({
				...withBody("text", "a,b"),
				headers: { "Content-Type": "text/csv" },
			});
			expect(code, target.id).toContain("text/csv");
			expect(code, target.id).not.toContain("text/plain");
		}
	});

	// A bodyless POST sends no Content-Type under the engine (#2464), so a
	// snippet that wrote one would describe another request.
	it("adds nothing to a POST that has no body", () => {
		for (const target of CODE_TARGETS) {
			const { code } = target.generate({ ...GET, method: "POST", body: { mode: "none" } });
			expect(code, target.id).not.toMatch(/content-type/i);
		}
	});

	it("a json-mode snippet's Content-Type parses back as json (issue #1445)", () => {
		const { code } = generateCurl(withBody("json", '{"a":1}'));
		const reparsed = parseCommand(code.split("\\\n").join(" "));
		expect(reparsed?.bodyMode).toBe("json");
		expect(reparsed?.body).toBe('{"a":1}');
	});

	// An empty body is not a body: `has_wire_body` is false engine-side, so no
	// header is sent, and a snippet that declared one would describe a request
	// nothing makes.
	it("adds nothing when the mode carries no content", () => {
		const { code } = generateCurl(withBody("xml", ""));
		expect(code).not.toContain("application/xml");
	});
});

/**
 * The body a GraphQL or JSON-RPC snippet carries is the engine's wire body, not
 * the stored content (#3198): a bare document is wrapped, a bare call gets its
 * version and id. Without it a copied snippet is a request the server rejects
 * where Vayu's succeeds. The rules themselves are held in `wire-body.test.ts`;
 * this holds that `prepareRequest` applies them, in front of the masker, and
 * that every target carries the result.
 */
describe("the envelope a graphql or jsonrpc snippet sends", () => {
	const withBody = (mode: string, content: string): SnippetRequest => ({
		...GET,
		method: "POST",
		body: { mode, content },
	});
	const BARE_GRAPHQL = "{ hero { name } }";
	const WRAPPED_GRAPHQL = '{"query":"{ hero { name } }"}';
	const BARE_CALL = '{"method":"eth_blockNumber","params":[]}';
	const COMPLETED_CALL = '{"method":"eth_blockNumber","params":[],"jsonrpc":"2.0","id":1}';
	const FULL_ENVELOPE = '{"jsonrpc":"2.0","id":7,"method":"m","params":[]}';

	it("wraps a bare GraphQL document and completes a bare JSON-RPC call", () => {
		expect(prepareRequest(withBody("graphql", BARE_GRAPHQL)).body).toEqual({
			kind: "raw",
			content: WRAPPED_GRAPHQL,
		});
		expect(prepareRequest(withBody("jsonrpc", BARE_CALL)).body).toEqual({
			kind: "raw",
			content: COMPLETED_CALL,
		});
	});

	it("completes a JSON-RPC call whose params are unquoted template tokens", () => {
		expect(
			prepareRequest(withBody("jsonrpc", '{"method":"sum","params":[{{a}},{{b}}]}')).body
		).toEqual({
			kind: "raw",
			content: '{"method":"sum","params":[{{a}},{{b}}],"jsonrpc":"2.0","id":1}',
		});
	});

	it("leaves an envelope the author wrote, and every other mode, as typed", () => {
		const envelope = '{ "query": "{ hero }", "variables": {} }';
		const cases: Array<[string, string]> = [
			["graphql", envelope],
			["jsonrpc", FULL_ENVELOPE],
			["jsonrpc", '[{"method":"a"},{"method":"b"}]'],
			["json", BARE_CALL],
			["text", BARE_GRAPHQL],
		];
		for (const [mode, content] of cases) {
			expect(prepareRequest(withBody(mode, content)).body, `${mode} ${content}`).toEqual({
				kind: "raw",
				content,
			});
		}
	});

	it("sends the wrapped body in every target", () => {
		// Each word is one only the envelope supplies: neither bare input has it.
		for (const [mode, content, word] of [
			["graphql", BARE_GRAPHQL, "query"],
			["jsonrpc", BARE_CALL, "jsonrpc"],
		] as const) {
			expect(content).not.toContain(word);
			for (const target of CODE_TARGETS) {
				expect(
					target.generate(withBody(mode, content)).code,
					`${target.id} ${mode}`
				).toContain(word);
			}
			expect(curlBody(generateCurl(withBody(mode, content)).code), mode).toBe(
				mode === "graphql" ? WRAPPED_GRAPHQL : COMPLETED_CALL
			);
		}
	});

	// The envelope is built before the masker runs, so the quote in this secret
	// reaches it as `\"` and is found only by the masker's JSON-escaped form.
	it("masks a secret whose JSON spelling the wrapping changed", () => {
		const secret = 's3"cr\\x';
		const { code } = generateCurl(withBody("graphql", `{ me(token: "${secret}") { id } }`), {
			mask: true,
			secrets: [secret],
		});
		expect(code).not.toContain("s3");
		expect(curlBody(code)).toBe(
			`{"query":"{ me(token: \\"${SECRET_PLACEHOLDER}\\") { id } }"}`
		);
	});
});

/**
 * A GraphQL GET sends its document as query parameters and no body, so its
 * snippet carries the same URL and no `Content-Type` (#3211). The member rules
 * are held in `wire-body.test.ts`; this holds that `prepareRequest` applies them
 * to the URL after auth, drops the body, and that every target carries the URL.
 */
describe("a GraphQL GET travels in the URL", () => {
	const graphqlGet = (content: string, extra: Partial<SnippetRequest> = {}): SnippetRequest => ({
		...GET,
		body: { mode: "graphql", content },
		...extra,
	});
	// Every byte class the escaper treats differently from `encodeURIComponent`:
	// `!'()*` it leaves raw, and a non-ASCII character is its UTF-8 bytes.
	const DOCUMENT = '{ hero(name: "it\'s!") { name* } } cafe\u0301 \u00e9';
	const ENCODED =
		"%7B%20hero%28name%3A%20%22it%27s%21%22%29%20%7B%20name%2A%20%7D%20%7D%20cafe%CC%81%20%C3%A9";

	it("appends the encoded document to the URL and sends no body in every target", () => {
		const request = graphqlGet(DOCUMENT);
		expect(prepareRequest(request).url).toBe(
			`https://api.example.com/v1/users?query=${ENCODED}`
		);
		for (const target of CODE_TARGETS) {
			const { code } = target.generate(request);
			expect(code, `${target.id} lost the URL`).toContain(`/v1/users?query=${ENCODED}`);
			expect(code, `${target.id} sent a Content-Type`).not.toMatch(/content-type/i);
			expect(code, `${target.id} sent the document`).not.toContain("hero(");
			expect(code, `${target.id} sent a body`).not.toMatch(
				/--data|body:|\bdata=|-Body|\bjson=/
			);
		}
	});

	it("writes an envelope's members in the author's order, variables as the compact dump", () => {
		const envelope =
			'{ "variables": { "b": 1, "a": [1, 2.50] }, "query": "{ me }", "operationName": "Me" }';
		expect(prepareRequest(graphqlGet(envelope)).url).toBe(
			"https://api.example.com/v1/users" +
				"?variables=%7B%22b%22%3A1%2C%22a%22%3A%5B1%2C2.5%5D%7D&query=%7B%20me%20%7D&operationName=Me"
		);
	});

	it("skips a null operationName, variables and extensions", () => {
		const envelope =
			'{"query":"{ me }","operationName":null,"variables":null,"extensions":null}';
		expect(prepareRequest(graphqlGet(envelope)).url).toBe(
			"https://api.example.com/v1/users?query=%7B%20me%20%7D"
		);
	});

	it("joins onto an existing query and ahead of a fragment", () => {
		const get = (url: string) => prepareRequest(graphqlGet("{ me }", { url })).url;
		expect(get("https://x/g?a=1")).toBe("https://x/g?a=1&query=%7B%20me%20%7D");
		expect(get("https://x/g#top")).toBe("https://x/g?query=%7B%20me%20%7D#top");
		expect(get("https://x/g?a=1#top")).toBe("https://x/g?a=1&query=%7B%20me%20%7D#top");
	});

	it("comes after a query-located API key", () => {
		const { url } = prepareRequest(
			graphqlGet("{ me }", { auth: { mode: "apikey", key: "k", value: "v", in: "query" } })
		);
		expect(url).toBe("https://api.example.com/v1/users?k=v&query=%7B%20me%20%7D");
	});

	it("keeps the body and its Content-Type where the engine does", () => {
		const keeps: Array<[string, string]> = [
			["an unsupported member", '{"query":"{ me }","extra":1}'],
			["a non-string operationName", '{"query":"{ me }","operationName":1}'],
			["a non-object variables", '{"query":"{ me }","variables":[1]}'],
			["an envelope that does not parse", '{"query":"{ me }", "variables": {{vars}}}'],
		];
		for (const [name, content] of keeps) {
			const prepared = prepareRequest(graphqlGet(content));
			expect(prepared.url, name).toBe("https://api.example.com/v1/users");
			expect(prepared.body, name).toEqual({ kind: "raw", content });
			expect(prepared.headers, name).toContainEqual(["Content-Type", "application/json"]);
		}
	});

	it("leaves a POST, and a GET with no document, as they were", () => {
		const post = prepareRequest(graphqlGet("{ me }", { method: "POST" }));
		expect(post.url).toBe("https://api.example.com/v1/users");
		expect(post.body).toEqual({ kind: "raw", content: '{"query":"{ me }"}' });
		expect(post.headers).toContainEqual(["Content-Type", "application/json"]);

		const empty = prepareRequest(graphqlGet(""));
		expect(empty.url).toBe("https://api.example.com/v1/users");
		expect(empty.body).toBeUndefined();
		expect(empty.headers).toEqual([]);
	});

	it("reads the method as the engine does: any case, and empty is GET", () => {
		for (const method of ["get", "GET", "Get", ""]) {
			const prepared = prepareRequest(graphqlGet("{ me }", { method }));
			expect(prepared.url, method).toBe(
				"https://api.example.com/v1/users?query=%7B%20me%20%7D"
			);
			expect(prepared.body, method).toBeUndefined();
		}
	});

	it("masks a secret in the document through the spelling the URL carries", () => {
		const secret = "s3!(cr)*t";
		const request = graphqlGet(`{ me(token: "${secret}") }`);
		for (const target of CODE_TARGETS) {
			const { code } = target.generate(request, { mask: true, secrets: [secret] });
			expect(code, target.id).not.toContain("s3");
			expect(code, target.id).toContain(SECRET_PLACEHOLDER);
		}
	});

	it("masks a secret in the variables through its JSON escape", () => {
		const secret = 'pa"ss!';
		const request = graphqlGet(
			`{"query":"{ me }","variables":{"p":${JSON.stringify(secret)}}}`
		);
		const { code } = generateCurl(request, { mask: true, secrets: [secret] });
		expect(code).not.toContain("pa%");
		expect(code).toContain(SECRET_PLACEHOLDER);
	});
});

/**
 * A `:name` segment is filled from the request's path rows (issue #1764), the
 * way `POST /compose` fills it, so the templated snippet sends what Vayu does.
 * The substitution is `prepare.ts`'s, so a target that read `request.url`
 * rather than the prepared one would still print `:id` here.
 */
describe("path variables", () => {
	const request: SnippetRequest = {
		...GET,
		url: "https://api.example.com/v1/users/:id/posts/:postId",
		params: [
			{ key: "id", value: "a b", enabled: true, in: "path" },
			{ key: "postId", value: "", enabled: true, in: "path" },
			{ key: "id", value: "query", enabled: true },
		],
	};

	for (const target of CODE_TARGETS) {
		it(`${target.label} substitutes an enabled, valued path row, encoded`, () => {
			const { code } = target.generate(request);
			expect(code).toContain("/v1/users/a%20b/posts/:postId");
			expect(code).not.toContain("/users/:id");
			// The query row is already in the URL, and only there.
			expect(code).not.toContain("query");
		});
	}

	it("substitutes before a query-located API key is appended", () => {
		const { code } = generateCurl({
			...request,
			auth: { mode: "apikey", key: "k", value: "v", in: "query" },
		});
		expect(code).toContain("'https://api.example.com/v1/users/a%20b/posts/:postId?k=v'");
	});

	it("leaves the URL alone with no params at all", () => {
		const { code } = generateCurl({ ...GET, url: "https://x/:id" });
		expect(code).toContain("'https://x/:id'");
	});
	it("substitutes raw, and appends an API key raw, under disableUrlEncoding (#1765)", () => {
		// The engine's own substitution and `append_query_param` skip encoding
		// for such a request, so a snippet that encoded would send another URL.
		const { code } = generateCurl({
			...GET,
			url: "https://x/u/:id",
			params: [{ key: "id", value: 'a"b/c', enabled: true, in: "path" }],
			auth: { mode: "apikey", key: "k", value: "p|q", in: "query" },
			disableUrlEncoding: true,
		});
		expect(code).toContain(`'https://x/u/a"b/c?k=p|q'`);
	});
});

// Issue #2465: Send writes the URL as Postman does, so a snippet carries that
// line and not the one typed.
describe("the URL is the line Vayu sends", () => {
	const typed: SnippetRequest = {
		...GET,
		url: "HTTPS://API.Example.com\\a b/{{id}}?q=x y&p='#f g",
	};

	for (const target of CODE_TARGETS) {
		it(`${target.label} writes the typed URL as Send does, keeping the {{token}}`, () => {
			const { code } = target.generate(typed);
			expect(code).toContain("HTTPS://api.example.com/a%20b/{{id}}?q=x%20y&p=%27#f%20g");
			expect(code).not.toContain("API.Example.com");
		});

		it(`${target.label} writes the typed URL as typed under disableUrlEncoding`, () => {
			const { code } = target.generate({ ...typed, disableUrlEncoding: true });
			expect(code).toContain("API.Example.com");
			expect(code).not.toContain("%20");
		});
	}
});

/**
 * A `binary` body: the whole body is one file, named by path. Every target
 * has a form for it, and every one of them sends a Content-Type, because the
 * clients' own defaults for a file body are wrong - curl's `--data-binary`
 * sends `application/x-www-form-urlencoded`.
 */
describe("a binary body", () => {
	const withFile = (file: Record<string, string>): SnippetRequest => ({
		...GET,
		method: "PUT",
		body: { mode: "binary", file },
	});
	const upload = withFile({ src: "/data/it's a.bin", fileName: "a.bin" });

	it("curl sends the file with --data-binary and an explicit octet-stream type", () => {
		const { code } = generateCurl(upload);
		const arg = code.split(" \\\n  ").find((a) => a.startsWith("--data-binary @"));
		expect(arg).toBeDefined();
		expect(unquoteShell(arg!.slice("--data-binary @".length))).toBe("/data/it's a.bin");
		expect(code).toContain(`-H 'Content-Type: application/octet-stream'`);
		expect(code).not.toContain("--data-raw");
	});

	it("uses the file's declared Content-Type over the octet-stream fallback", () => {
		const { code } = generateCurl(withFile({ src: "/data/a.png", contentType: "image/png" }));
		expect(code).toContain(`-H 'Content-Type: image/png'`);
		expect(code).not.toContain("octet-stream");
	});

	it("keeps a declared Content-Type header instead of adding one", () => {
		const { code } = generateCurl({
			...withFile({ src: "/data/a.png", contentType: "image/png" }),
			headers: { "content-type": "image/webp" },
		});
		expect(code).toContain("image/webp");
		expect(code).not.toContain("image/png");
		expect(code.match(/content-type/gi)).toHaveLength(1);
	});

	it("every target names the path and sends a Content-Type", () => {
		for (const target of CODE_TARGETS) {
			const { code } = target.generate(upload);
			expect(code, `${target.id} lost the type`).toContain("application/octet-stream");
			expect(code, `${target.id} lost the path`).toContain("a.bin");
		}
	});

	it("python streams an open file as data=", () => {
		const { code, notes } = generatePython(withFile({ src: "/data/a.bin" }));
		expect(code).toContain(`data=open("/data/a.bin", "rb"),`);
		expect(notes.join(" ")).toContain("left for the interpreter to close");
	});

	it("httpie uploads it as a bare @path item", () => {
		const { code } = generateHttpie(withFile({ src: "/data/a.bin" }));
		expect(code).toContain("'@/data/a.bin'");
	});

	it("powershell sends it with -InFile, not -Body", () => {
		const { code } = generatePowerShell(withFile({ src: "/data/a.bin" }));
		expect(code).toContain("-InFile '/data/a.bin'");
		expect(code).not.toContain("-Body");
	});

	it("fetch reads it with Node's fs and says so", () => {
		const { code, notes } = generateFetch(withFile({ src: "/data/a.bin" }));
		expect(code).toContain(`import { readFile } from "node:fs/promises";`);
		expect(code).toContain(`const body = await readFile("/data/a.bin");`);
		expect(code).toContain("body: body,");
		expect(notes.join(" ")).toContain("File or Blob");
	});

	it("hides a secret that appears inside the path, in every target", () => {
		for (const target of CODE_TARGETS) {
			const { code, masked } = target.generate(withFile({ src: "/home/s3cr3t/a.bin" }), {
				mask: true,
				secrets: ["s3cr3t"],
			});
			expect(code, target.id).not.toContain("s3cr3t");
			expect(masked).toBe(true);
		}
	});

	it("curl's command parses back into the same file body", () => {
		const { code } = generateCurl(upload);
		const reparsed = parseCommand(code.split("\\\n").join(" "));
		expect(reparsed?.method).toBe("PUT");
		expect(reparsed?.bodyMode).toBe("binary");
		expect(reparsed?.binaryFile.src).toBe("/data/it's a.bin");
	});

	it("emits no body and no Content-Type when no file is chosen", () => {
		const { code } = generateCurl(withFile({ src: "" }));
		expect(code).not.toContain("--data-binary");
		expect(code).not.toContain("Content-Type");
	});
});

/**
 * A header the request already carries wins over the one its auth would write
 * (issue #2475), as in the engine's `apply_auth`. Counted over the whole
 * snippet, because the defect is a second line rather than a wrong one, and
 * asserted per target since each writes headers and basic credentials its own
 * way.
 */
describe("a typed header is not duplicated by auth", () => {
	const count = (code: string, name: string) => (code.match(new RegExp(name, "gi")) ?? []).length;

	for (const target of CODE_TARGETS) {
		describe(target.label, () => {
			it("keeps a typed Authorization over bearer", () => {
				const { code } = target.generate({
					...GET,
					headers: { Authorization: "Bearer typed" },
					auth: { mode: "bearer", token: "from-auth" },
				});
				expect(count(code, "authorization")).toBe(1);
				expect(code).toContain("Bearer typed");
				expect(code).not.toContain("from-auth");
			});

			it("keeps a typed lower-case authorization over basic, with no credentials path", () => {
				const { code } = target.generate({
					...GET,
					headers: { authorization: "Token typed" },
					auth: { mode: "basic", username: "ada", password: "s3cret" },
				});
				expect(count(code, "authorization")).toBe(1);
				expect(code).toContain("authorization");
				expect(code).toContain("Token typed");
				// `-u`, `-a`, `auth=`, `btoa` and `ToBase64String` are the places basic
				// credentials would surface.
				expect(code).not.toContain("ada");
				expect(code).not.toContain("s3cret");
			});

			it("keeps a typed header named like the API key, in another case", () => {
				const { code } = target.generate({
					...GET,
					headers: { "x-key": "typed" },
					auth: { mode: "apikey", key: "X-Key", value: "from-auth", in: "header" },
				});
				expect(count(code, "x-key")).toBe(1);
				expect(code).toContain("x-key");
				expect(code).toContain("typed");
				expect(code).not.toContain("from-auth");
			});

			it("still writes an API key no typed header carries", () => {
				const { code } = target.generate({
					...GET,
					headers: { Accept: "application/json" },
					auth: { mode: "apikey", key: "X-Key", value: "from-auth", in: "header" },
				});
				expect(count(code, "x-key")).toBe(1);
				expect(code).toContain("from-auth");
				expect(code).toContain("application/json");
			});
		});
	}
});

/**
 * fetch and requests take a header as Latin-1 where Vayu sends UTF-8, and say
 * so rather than transcode. curl writes the bytes it was given and has nothing
 * to warn about.
 */
describe("a header value fetch and requests cannot send as Vayu does", () => {
	const withHeader = (value: string): SnippetRequest => ({
		...GET,
		headers: { "X-Name": value },
	});
	const CLIENTS = [
		["fetch", generateFetch, "fetch"],
		["python", generatePython, "requests"],
	] as const;

	for (const [id, generate, client] of CLIENTS) {
		it(`${id} says a character above U+00FF is not representable`, () => {
			const { notes } = generate(withHeader("नमस्ते"));
			expect(notes).toHaveLength(1);
			expect(notes[0]).toContain("X-Name");
			expect(notes[0]).toContain("above U+00FF");
			expect(notes[0]).toContain(`not representable in a ${client} header`);
		});

		it(`${id} says a Latin-1 character is sent as one byte, not UTF-8`, () => {
			const { notes } = generate(withHeader("café"));
			expect(notes).toHaveLength(1);
			expect(notes[0]).toContain("U+0080 to U+00FF");
			expect(notes[0]).toContain("Latin-1");
			expect(notes[0]).toContain("UTF-8");
		});

		it(`${id} says nothing about ASCII, and keeps the value as written`, () => {
			expect(generate(withHeader("plain")).notes).toEqual([]);
			expect(generate(withHeader("café")).code).toContain("café");
		});

		it(`${id} covers an auth-derived value it emits, and not one that is typed over`, () => {
			const bearer: SnippetRequest = { ...GET, auth: { mode: "bearer", token: "tökén" } };
			expect(generate(bearer).notes).toHaveLength(1);
			const basic: SnippetRequest = {
				...GET,
				auth: { mode: "basic", username: "ada", password: "pässword" },
			};
			expect(generate(basic).notes).toHaveLength(1);
			const typedOver: SnippetRequest = {
				...bearer,
				headers: { Authorization: "Bearer ok" },
			};
			expect(generate(typedOver).notes).toEqual([]);
		});

		it(`${id} judges the masked value, which is what the snippet carries`, () => {
			const { notes } = generate(
				{ ...GET, auth: { mode: "bearer", token: "tökén" } },
				{ mask: true, secrets: ["tökén"] }
			);
			expect(notes).toEqual([]);
		});
	}

	it("curl, HTTPie and PowerShell carry no such note", () => {
		for (const generate of [generateCurl, generateHttpie, generatePowerShell]) {
			expect(generate(withHeader("नमस्ते")).notes).toEqual([]);
			expect(generate(withHeader("café")).notes).toEqual([]);
		}
	});
});

/**
 * Credentials typed into the URL (#3197). libcurl percent-decodes `user:pass@`
 * and sends it as Basic unless an `Authorization` header is set, so every
 * target carries it as the Basic credentials it already knows, keeps it out of
 * its URL (Node's fetch throws on one) and masks the password.
 */
describe("credentials in the URL", () => {
	const spellings: Record<CodeTargetId, (user: string, password: string) => string> = {
		curl: (user, password) => `-u '${user}:${password}'`,
		httpie: (user, password) => `-a '${user}:${password}'`,
		python: (user, password) => `auth = ("${user}", "${password}")`,
		fetch: (user, password) => `btoa("${user}:${password}")`,
		powershell: (user, password) => `GetBytes('${user}:${password}')`,
	};
	const at = (userInfo: string, rest: Partial<SnippetRequest> = {}): SnippetRequest => ({
		...GET,
		url: `https://${userInfo}@api.example.com/v1/users`,
		...rest,
	});

	for (const target of CODE_TARGETS) {
		describe(target.label, () => {
			it("sends the decoded user info as Basic and leaves it out of the URL", () => {
				const { code, notes } = target.generate(at("user:p%40ss"));
				expect(code).toContain(spellings[target.id]("user", "p@ss"));
				expect(code).toContain("https://api.example.com/v1/users");
				expect(code).not.toContain("p%40ss");
				expect(code).not.toContain("@api.example");
				expect(notes).toEqual([]);
			});

			it("masks the password, written either way, when hide-secrets is on", () => {
				for (const written of ["p%40ss", "p@ss"]) {
					const { code, masked } = target.generate(at(`user:${written}`), {
						mask: true,
						secrets: [],
					});
					expect(code).toContain(spellings[target.id]("user", SECRET_PLACEHOLDER));
					expect(code).not.toContain("p@ss");
					expect(code).not.toContain("p%40ss");
					expect(masked).toBe(true);
				}
			});

			it("sends a username alone with an empty password", () => {
				const { code } = target.generate(at("user"));
				expect(code).toContain(spellings[target.id]("user", ""));
				expect(code).not.toContain("@api.example");
			});

			it("sends a password alone with an empty username", () => {
				const { code } = target.generate(at(":secret"));
				expect(code).toContain(spellings[target.id]("", "secret"));
			});

			it("leaves a malformed escape literal, as curl does", () => {
				const { code } = target.generate(at("user:50%zz%41"));
				expect(code).toContain(spellings[target.id]("user", "50%zzA"));
			});

			it("leaves a component whose escapes are not UTF-8 as written", () => {
				const { code } = target.generate(at("user:%FF"));
				expect(code).toContain(spellings[target.id]("user", "%FF"));
			});

			it("splits at the last @ of the authority, so an @ in the password is the password's", () => {
				const { code } = target.generate(at("user:p@ss"));
				expect(code).toContain(spellings[target.id]("user", "p@ss"));
				expect(code).toContain("https://api.example.com/v1/users");
			});

			it("keeps the credentials of a templated URL as the templated Basic fields", () => {
				const { code } = target.generate({
					...GET,
					url: "https://{{user}}:{{pass}}@{{host}}/v1/users",
				});
				expect(code).toContain(spellings[target.id]("{{user}}", "{{pass}}"));
				expect(code).toContain("https://{{host}}/v1/users");
			});

			it("masks a secret variable that is the password", () => {
				const { code, masked } = target.generate(at("user:hunter2"), {
					mask: true,
					secrets: ["hunter2"],
				});
				expect(code).not.toContain("hunter2");
				expect(masked).toBe(true);
			});

			it("drops them for a typed Authorization header, and says so", () => {
				const { code, notes } = target.generate(
					at("user:urlpass", { headers: { Authorization: "Token typed" } })
				);
				expect(code).toContain("Token typed");
				expect(code).not.toContain("urlpass");
				expect(code).not.toContain("@api.example");
				expect(notes).toEqual([
					"The URL's credentials were dropped because the request's own authorization wins, as Vayu sends.",
				]);
			});

			it("drops them for bearer auth, which writes the header", () => {
				const { code, notes } = target.generate(
					at("user:urlpass", { auth: { mode: "bearer", token: "t0ken" } })
				);
				expect(code).toContain("Bearer t0ken");
				expect(code).not.toContain("urlpass");
				expect(notes.join(" ")).toContain("URL's credentials were dropped");
			});

			it("drops them for basic auth, which Vayu sends over the URL's", () => {
				const { code, notes } = target.generate(
					at("user:urlpass", {
						auth: { mode: "basic", username: "ada", password: "authpass" },
					})
				);
				expect(code).toContain(spellings[target.id]("ada", "authpass"));
				expect(code).not.toContain("urlpass");
				expect(notes.join(" ")).toContain("URL's credentials were dropped");
			});

			it("drops them for OAuth 2.0, whose token the engine writes as Authorization", () => {
				const { code, notes } = target.generate(
					at("user:urlpass", { auth: { mode: "oauth2", config: {} } })
				);
				expect(code).not.toContain("urlpass");
				expect(notes.join(" ")).toContain("URL's credentials were dropped");
			});

			it("keeps them beside an API key that is not the Authorization header", () => {
				const { code, notes } = target.generate(
					at("user:urlpass", {
						auth: { mode: "apikey", key: "X-Key", value: "k", in: "header" },
					})
				);
				expect(code).toContain(spellings[target.id]("user", "urlpass"));
				expect(code).toContain("X-Key");
				expect(notes).toEqual([]);
			});

			it("drops them for an API key written as the Authorization header", () => {
				const { code, notes } = target.generate(
					at("user:urlpass", {
						auth: { mode: "apikey", key: "Authorization", value: "k", in: "header" },
					})
				);
				expect(code).not.toContain("urlpass");
				expect(notes.join(" ")).toContain("URL's credentials were dropped");
			});

			it("keeps them beside an API key in the query", () => {
				const { code } = target.generate(
					at("user:urlpass", {
						auth: { mode: "apikey", key: "k", value: "v", in: "query" },
					})
				);
				expect(code).toContain(spellings[target.id]("user", "urlpass"));
				expect(code).toContain("https://api.example.com/v1/users?k=v");
			});

			it("keeps them under a mode Vayu does not send, as libcurl does", () => {
				const { code } = target.generate(
					at("user:urlpass", { auth: { mode: "hawk", config: {} } })
				);
				expect(code).toContain(spellings[target.id]("user", "urlpass"));
			});
		});
	}

	it("reads an @ in the path or the query as no user info", () => {
		for (const url of ["https://api.example.com/a@b", "https://api.example.com/?e=a@b"]) {
			const { code, notes } = generateCurl({ ...GET, url });
			expect(code).not.toContain("-u ");
			expect(code).toContain("@b");
			expect(notes).toEqual([]);
		}
	});

	it("ends the authority at ? and #, so an @ after them is not user info", () => {
		for (const url of ["https://api.example.com?e=a@b", "https://api.example.com#a@b"]) {
			expect(generateCurl({ ...GET, url }).code).not.toContain("-u ");
		}
	});

	it("does not split on a token that holds an @ or a colon", () => {
		const { code } = generateCurl({ ...GET, url: "https://{{a:b@c}}/v1" });
		expect(code).not.toContain("-u ");
		expect(code).toContain("https://{{a:b@c}}/v1");
	});

	it("leaves a URL with no scheme alone", () => {
		expect(generateCurl({ ...GET, url: "user:pass@api.example.com/v1" }).code).not.toContain(
			"-u "
		);
	});

	it("does not read a :// inside the query of a scheme-less URL as an authority", () => {
		const url = "example.com/cb?u=https://bob@host/x";
		const { code } = generateCurl({ ...GET, url });
		expect(code).not.toContain("-u ");
		expect(code).toContain("bob@host");
	});

	it("sends no credentials for an empty user info", () => {
		const { code } = generateCurl({ ...GET, url: "https://@api.example.com/v1" });
		expect(code).not.toContain("-u ");
		expect(code).toContain("https://api.example.com/v1");
	});
});

/**
 * A repeated header (issue #2466). Vayu sends every enabled row as its own
 * line, in order, and `POST /compose` hands the generators those lines. curl and
 * HTTPie can repeat a header and do, except `Cookie`, which the engine joins
 * into one line; `fetch`, `requests` and `Invoke-RestMethod` hold one value per
 * name, so they join the lines and say so.
 */
describe("repeated headers", () => {
	const THREE: SnippetRequest = {
		...GET,
		headers: [
			{ name: "X-Dup", value: "one" },
			{ name: "x-dup", value: "two" },
			{ name: "X-Dup", value: "three" },
		],
	};

	it("curl writes one -H per line, in order, each in the spelling typed", () => {
		// Mutation check: read the lines as a record and the repeat is one flag.
		const { code } = generateCurl(THREE);
		const flags = code.split("\n").filter((l) => l.includes("-H "));
		expect(flags.map((l) => l.replace(/ \\$/, "").trim())).toEqual([
			"-H 'X-Dup: one'",
			"-H 'x-dup: two'",
			"-H 'X-Dup: three'",
		]);
	});

	it("HTTPie writes one Name:value word per line", () => {
		const { code, notes } = generateHttpie(THREE);
		expect(code).toContain("'X-Dup:one'");
		expect(code).toContain("'x-dup:two'");
		expect(code).toContain("'X-Dup:three'");
		expect(notes).toEqual([]);
	});

	it("fetch joins them into the first row's entry and says Vayu sends separate lines", () => {
		const { code, notes } = generateFetch(THREE);
		expect(code).toContain('"X-Dup": "one, two, three"');
		expect(code).not.toContain('"x-dup"');
		expect(notes).toEqual([
			'fetch holds one value per header name, so the 3 X-Dup lines are joined into one with ", "; Vayu sends them as separate lines.',
		]);
	});

	it("requests joins them the same way", () => {
		const { code, notes } = generatePython(THREE);
		expect(code).toContain('"X-Dup": "one, two, three"');
		expect(notes.join("\n")).toContain("requests holds one value per header name");
	});

	it("Invoke-RestMethod joins them the same way", () => {
		const { code, notes } = generatePowerShell(THREE);
		expect(code).toContain("'X-Dup' = 'one, two, three'");
		expect(notes.join("\n")).toContain("Invoke-RestMethod holds one value per header name");
	});

	it("joins a repeated Cookie with a semicolon, as the engine's folded record does", () => {
		const { code, notes } = generateFetch({
			...GET,
			headers: [
				{ name: "Cookie", value: "a=1" },
				{ name: "Cookie", value: "b=2" },
			],
		});
		expect(code).toContain('"Cookie": "a=1; b=2"');
		expect(notes[0]).toContain('"; "');
		expect(notes[0]).toContain("Vayu sends them joined the same way");
		expect(notes[0]).not.toContain("separate lines");
	});

	describe("a repeated Cookie in curl and HTTPie", () => {
		// The engine sends the typed Cookie rows as one "; "-joined line
		// (`typed_cookie_value`) and every other repeat as separate lines.
		const MIXED: SnippetRequest = {
			...GET,
			headers: [
				{ name: "Cookie", value: "a=1" },
				{ name: "X-Dup", value: "one" },
				{ name: "cookie", value: "b=2" },
				{ name: "X-Dup", value: "two" },
			],
		};

		it("curl sends one Cookie line, where the first row was, and repeats the rest", () => {
			// Mutation check: iterate `prepared.headers` unfolded and Cookie is two flags.
			const { code, notes } = generateCurl(MIXED);
			const flags = code.split("\n").filter((l) => l.includes("-H "));
			expect(flags.map((l) => l.replace(/ \\$/, "").trim())).toEqual([
				"-H 'Cookie: a=1; b=2'",
				"-H 'X-Dup: one'",
				"-H 'X-Dup: two'",
			]);
			expect(notes).toEqual([]);
		});

		it("HTTPie sends one Cookie word, where the first row was, and repeats the rest", () => {
			const { code, notes } = generateHttpie(MIXED);
			expect(code).toContain("'Cookie:a=1; b=2'");
			expect(code).not.toContain("'cookie:b=2'");
			expect(code.match(/'X-Dup:/g)).toHaveLength(2);
			expect(code.indexOf("'Cookie:")).toBeLessThan(code.indexOf("'X-Dup:one'"));
			expect(notes).toEqual([]);
		});

		// `typed_cookie_value` skips a row that does not reach the wire and trims
		// the edge whitespace of the rest, so none lands inside the joined line.
		// Mutation check: join the raw values and the line is `Cookie: a=1 ; `.
		const PADDED: SnippetRequest = {
			...GET,
			headers: [
				{ name: "Cookie", value: "a=1 " },
				{ name: "Cookie", value: "" },
			],
		};

		it("curl trims a row and skips one that reaches no wire", () => {
			expect(generateCurl(PADDED).code).toContain("-H 'Cookie: a=1'");
		});

		it("HTTPie trims a row and skips one that reaches no wire", () => {
			expect(generateHttpie(PADDED).code).toContain("'Cookie:a=1'");
		});

		it.each([
			["curl", generateCurl],
			["HTTPie", generateHttpie],
			["fetch", generateFetch],
		])("%s writes no Cookie line when no row reaches the wire", (_name, generate) => {
			const { code } = generate({
				...GET,
				headers: [
					{ name: "Cookie", value: " \t" },
					{ name: "cookie", value: "" },
				],
			});
			expect(code.toLowerCase()).not.toContain("cookie");
		});

		it("fetch trims and skips the same rows", () => {
			expect(generateFetch(PADDED).code).toContain('"Cookie": "a=1"');
		});

		it("a single Cookie row is written as it is", () => {
			expect(
				generateCurl({ ...GET, headers: [{ name: "Cookie", value: "a=1" }] }).code
			).toContain("-H 'Cookie: a=1'");
		});
	});

	it("keeps every other header where it was, and notes nothing when no name repeats", () => {
		const { code, notes } = generateFetch({
			...GET,
			headers: [
				{ name: "Zeta", value: "z" },
				{ name: "Alpha", value: "a" },
			],
		});
		expect(code.indexOf('"Zeta"')).toBeLessThan(code.indexOf('"Alpha"'));
		expect(notes).toEqual([]);
	});

	it("still reads the older record, in its key order", () => {
		const { code } = generateCurl({ ...GET, headers: { Zeta: "z", Alpha: "a" } });
		expect(code.indexOf("Zeta: z")).toBeLessThan(code.indexOf("Alpha: a"));
	});

	it("treats a typed Authorization line as the credential, whichever shape carried it", () => {
		const { code } = generateCurl({
			...GET,
			headers: [{ name: "authorization", value: "Token typed" }],
			auth: { mode: "bearer", token: "from-auth" },
		});
		expect(code).toContain("authorization: Token typed");
		expect(code).not.toContain("from-auth");
	});
});
