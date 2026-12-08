/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { describe, expect, test } from "vitest";
import { MAX_REQUEST_TIMEOUT_MS, MIN_REQUEST_TIMEOUT_MS } from "@/constants/request";
import { chromeBashCopy, chromeCmdCopy } from "./chrome-copy.testkit";
import {
	DROPPED_FLAG_INFO,
	detectCommand,
	importCommand,
	parseCommand,
	readCommand,
} from "./parseCurl";

const kv = (items: Array<{ key: string; value: string }>) =>
	items.map((i) => expect.objectContaining({ ...i, enabled: true }));

describe("detectCommand", () => {
	test.each([
		["curl https://x.com", "curl"],
		["wget https://x.com", "wget"],
		["  curl https://x.com", "curl"],
		["$ curl https://x.com", "curl"],
		["CURL https://x.com", "curl"],
		["curl.exe https://x.com", "curl"],
		["CURL.EXE https://x.com", "curl"],
		[String.raw`.\curl.exe https://x.com`, "curl"],
		[String.raw`C:\Windows\System32\curl.exe https://x.com`, "curl"],
		[String.raw`"C:\Program Files\curl\bin\curl.exe" https://x.com`, "curl"],
		[`'/mnt/c/Windows/System32/curl.exe' https://x.com`, "curl"],
		[`"curl.exe" https://x.com`, "curl"],
		["> curl.exe https://x.com", "curl"],
	])("detects %s", (input, expected) => {
		expect(detectCommand(input)).toBe(expected);
	});

	test.each([
		"https://x.com",
		"https://x.com?a={{b}}",
		"",
		"curlsomething https://x.com",
		"echo hi",
		"curl.exefoo https://x.com",
		"mycurl.exe https://x.com",
		"/tmp/curl https://x.com",
		`"curl.exe https://x.com`,
		"echo curl.exe",
	])("rejects %s", (input) => {
		expect(detectCommand(input)).toBeNull();
	});
});

describe("parseCommand - curl", () => {
	test("simple GET", () => {
		const r = parseCommand("curl https://api.example.com/users")!;
		expect(r.method).toBe("GET");
		expect(r.url).toBe("https://api.example.com/users");
		expect(r.bodyMode).toBe("none");
		expect(r.auth).toEqual({ mode: "none" });
		expect(r.headers).toEqual([]);
	});

	test("headers", () => {
		const r = parseCommand(
			`curl https://x.com -H 'Accept: application/json' -H 'X-Token: abc'`
		)!;
		expect(r.headers).toEqual(
			kv([
				{ key: "Accept", value: "application/json" },
				{ key: "X-Token", value: "abc" },
			])
		);
	});

	test("POST with JSON data + content-type → json body", () => {
		const r = parseCommand(
			`curl -X POST https://x.com -H 'Content-Type: application/json' -d '{"a":1}'`
		)!;
		expect(r.method).toBe("POST");
		expect(r.bodyMode).toBe("json");
		expect(r.body).toBe('{"a":1}');
	});

	test("data without explicit method implies POST", () => {
		const r = parseCommand(`curl https://x.com -d 'hello'`)!;
		expect(r.method).toBe("POST");
		// A raw, non-form blob with no Content-Type stays a text body.
		expect(r.bodyMode).toBe("text");
		expect(r.body).toBe("hello");
	});

	test("form-shaped -d without Content-Type → urlencoded rows (curl default)", () => {
		const r = parseCommand(`curl https://x.com -d 'a=1' -d 'b=2'`)!;
		expect(r.method).toBe("POST");
		expect(r.bodyMode).toBe("x-www-form-urlencoded");
		expect(r.urlEncoded).toEqual(
			kv([
				{ key: "a", value: "1" },
				{ key: "b", value: "2" },
			])
		);
	});

	test("JSON blob via -d without Content-Type stays text (not mangled into rows)", () => {
		const r = parseCommand(`curl https://x.com -d '{"a":1}'`)!;
		expect(r.bodyMode).toBe("text");
		expect(r.body).toBe('{"a":1}');
	});

	test("OAuth2 token-endpoint curl imports as urlencoded form fields", () => {
		const r = parseCommand(
			`curl -s http://localhost:9099/default/token -d grant_type=password ` +
				`-d client_id=my-client -d client_secret=my-secret -d username=alice ` +
				`-d password=whatever -d scope=openid`
		)!;
		expect(r.method).toBe("POST");
		expect(r.url).toBe("http://localhost:9099/default/token");
		expect(r.bodyMode).toBe("x-www-form-urlencoded");
		expect(r.urlEncoded).toEqual(
			kv([
				{ key: "grant_type", value: "password" },
				{ key: "client_id", value: "my-client" },
				{ key: "client_secret", value: "my-secret" },
				{ key: "username", value: "alice" },
				{ key: "password", value: "whatever" },
				{ key: "scope", value: "openid" },
			])
		);
	});

	test("--json shortcut sets headers + json mode", () => {
		const r = parseCommand(`curl https://x.com --json '{"a":1}'`)!;
		expect(r.method).toBe("POST");
		expect(r.bodyMode).toBe("json");
		expect(r.body).toBe('{"a":1}');
		expect(r.headers).toEqual(
			kv([
				{ key: "Content-Type", value: "application/json" },
				{ key: "Accept", value: "application/json" },
			])
		);
	});

	test("urlencoded content-type → urlEncoded rows", () => {
		const r = parseCommand(
			`curl -X POST https://x.com -H 'Content-Type: application/x-www-form-urlencoded' -d 'a=1&b=2'`
		)!;
		expect(r.bodyMode).toBe("x-www-form-urlencoded");
		expect(r.urlEncoded).toEqual(
			kv([
				{ key: "a", value: "1" },
				{ key: "b", value: "2" },
			])
		);
	});

	test("--data-urlencode", () => {
		const r = parseCommand(`curl https://x.com --data-urlencode 'q=hello world'`)!;
		expect(r.bodyMode).toBe("x-www-form-urlencoded");
		expect(r.urlEncoded).toEqual(kv([{ key: "q", value: "hello world" }]));
	});

	test("--data-urlencode is one pair per occurrence, not split on & (issue #1445)", () => {
		// curl treats the whole value after the first `=` as the field's content
		// and encodes it as a unit - splitting on `&` first (as `-d` legitimately
		// does) turned one field into two.
		const r = parseCommand(`curl https://x.com --data-urlencode 'q=café au lait & more'`)!;
		expect(r.urlEncoded).toEqual(kv([{ key: "q", value: "café au lait & more" }]));
	});

	test("two --data-urlencode occurrences are two fields", () => {
		const r = parseCommand(`curl https://x.com --data-urlencode 'a=1' --data-urlencode 'b=2'`)!;
		expect(r.urlEncoded).toEqual(
			kv([
				{ key: "a", value: "1" },
				{ key: "b", value: "2" },
			])
		);
	});

	test("a pre-encoded -d value is decoded on the way in, so it is not re-encoded on the way out (issue #1445)", () => {
		// curl sends `-d`'s bytes on the wire exactly as written, so `%20` here is
		// already the wire's own percent-escape - stored undecoded, a later
		// `--data-urlencode 'b=x%20y'` would have curl encode the literal `%`
		// again, landing as `x%2520y` on a real send.
		const r = parseCommand(
			`curl -X POST https://x.com -H 'Content-Type: application/x-www-form-urlencoded' -d 'a=1&b=x%20y'`
		)!;
		expect(r.urlEncoded).toEqual(
			kv([
				{ key: "a", value: "1" },
				{ key: "b", value: "x y" },
			])
		);
	});

	test("-G moves data to query params and forces GET", () => {
		const r = parseCommand(`curl -G https://x.com -d 'a=1' -d 'b=2'`)!;
		expect(r.method).toBe("GET");
		expect(r.url).toBe("https://x.com?a=1&b=2");
		expect(r.bodyMode).toBe("none");
		expect(r.params).toEqual(
			kv([
				{ key: "a", value: "1" },
				{ key: "b", value: "2" },
			])
		);
	});

	test("-F form data, with a file part", () => {
		const r = parseCommand(`curl https://x.com -F 'name=joe' -F 'avatar=@/tmp/pic.png'`)!;
		expect(r.method).toBe("POST");
		expect(r.bodyMode).toBe("form-data");
		// The file row is the half issue #393 added: before it, `avatar` imported
		// as a text field whose value was the literal "@/tmp/pic.png".
		expect(r.formData.map(({ id: _id, ...row }) => row)).toEqual([
			{ key: "name", value: "joe", enabled: true },
			{
				key: "avatar",
				value: "",
				enabled: true,
				type: "file",
				src: "/tmp/pic.png",
				fileName: "pic.png",
			},
		]);
		// A pasted path is not a pick: the engine answers for it on the next
		// read, and nothing here claims it was chosen (#2356).
		expect(r.formData[1]).not.toHaveProperty("unresolved");
	});

	test("-F reads curl's per-part type and filename modifiers", () => {
		const r = parseCommand(
			`curl https://x.com -F 'dataset=@/tmp/a.bin;type=text/csv;filename=people.csv'`
		)!;
		expect(r.formData.map(({ id: _id, ...row }) => row)).toEqual([
			{
				key: "dataset",
				value: "",
				enabled: true,
				type: "file",
				src: "/tmp/a.bin",
				fileName: "people.csv",
				contentType: "text/csv",
			},
		]);
	});

	test("-F reads a text part's type, quoted or bare", () => {
		const r = parseCommand(
			`curl https://x.com -F 'a=plain;type=application/json' -F 'b="@q;x";type=text/plain; charset=utf-8' -F 'c=no;type='`
		)!;
		expect(r.formData.map(({ id: _id, ...row }) => row)).toEqual([
			{ key: "a", value: "plain", enabled: true, contentType: "application/json" },
			{
				key: "b",
				value: "@q;x",
				enabled: true,
				contentType: "text/plain; charset=utf-8",
			},
			// No type to read: the word stays the literal text it always was.
			{ key: "c", value: "no;type=", enabled: true },
		]);
	});

	test("--form-string keeps a leading @ as text", () => {
		// The flag exists precisely so `@` is not a file reference, and Vayu's own
		// curl snippet emits it for every text part - so this is the round trip.
		const r = parseCommand(`curl https://x.com --form-string 'handle=@ada'`)!;
		expect(r.bodyMode).toBe("form-data");
		expect(r.formData.map(({ id: _id, ...row }) => row)).toEqual([
			{ key: "handle", value: "@ada", enabled: true },
		]);
	});

	test("-u basic auth", () => {
		const r = parseCommand(`curl https://x.com -u 'admin:secret'`)!;
		expect(r.auth).toEqual({ mode: "basic", username: "admin", password: "secret" });
	});

	test("--oauth2-bearer → bearer auth", () => {
		const r = parseCommand(`curl https://x.com --oauth2-bearer 'tok-123'`)!;
		expect(r.auth).toEqual({ mode: "bearer", token: "tok-123" });
		// The flag maps to typed auth, not a raw header.
		expect(r.headers).toEqual([]);
	});

	test("--oauth2-bearer=token inline form, preserves {{variables}}", () => {
		const r = parseCommand(`curl https://x.com --oauth2-bearer={{token}}`)!;
		expect(r.auth).toEqual({ mode: "bearer", token: "{{token}}" });
	});

	test("--oauth2-bearer wins over -u", () => {
		const r = parseCommand(`curl https://x.com -u 'a:b' --oauth2-bearer 'tok'`)!;
		expect(r.auth).toEqual({ mode: "bearer", token: "tok" });
	});

	test("-I → HEAD", () => {
		const r = parseCommand(`curl -I https://x.com`)!;
		expect(r.method).toBe("HEAD");
	});

	test("-T uploads the file as a binary body, sent as a PUT", () => {
		const imported = importCommand(`curl -T /data/upload.bin https://x.com/files/a`)!;
		const r = imported.request;
		expect(r.method).toBe("PUT");
		expect(r.url).toBe("https://x.com/files/a");
		expect(r.bodyMode).toBe("binary");
		expect(r.binaryFile).toEqual({
			src: "/data/upload.bin",
			fileName: "upload.bin",
		});
		// Carried, so nothing to disclose.
		expect(imported.dropped).toEqual([]);
	});

	test("--upload-file is -T's long spelling", () => {
		const r = parseCommand(`curl --upload-file=/data/a.bin https://x.com/a`)!;
		expect(r.bodyMode).toBe("binary");
		expect(r.binaryFile.src).toBe("/data/a.bin");
	});

	test("-T appends the file name to a URL that names no file, as curl does", () => {
		expect(parseCommand(`curl -T '/d/a b.bin' https://x.com/dir/`)?.url).toBe(
			"https://x.com/dir/a%20b.bin"
		);
		expect(parseCommand(`curl -T /d/a.bin https://x.com:8443`)?.url).toBe(
			"https://x.com:8443/a.bin"
		);
		expect(parseCommand(`curl -T /d/a.bin 'https://x.com/dir/?v=1'`)?.url).toBe(
			"https://x.com/dir/a.bin?v=1"
		);
	});

	test("-T takes its Content-Type from -H as a header row, never the file", () => {
		const r = parseCommand(`curl -T /d/a.png -H 'Content-Type: image/png' https://x.com/a`)!;
		expect(r.headers).toEqual(kv([{ key: "Content-Type", value: "image/png" }]));
		expect(r.binaryFile.contentType).toBeUndefined();
	});

	test("explicit -X overrides -T's PUT inference", () => {
		const r = parseCommand(`curl -T upload.bin -X PATCH https://x.com`)!;
		expect(r.method).toBe("PATCH");
	});

	test("-T from standard input is a PUT with no body, disclosed (issue #1445)", () => {
		const imported = importCommand(`curl -T - https://x.com`)!;
		expect(imported.request.method).toBe("PUT");
		expect(imported.request.bodyMode).toBe("none");
		expect(imported.dropped).toEqual([
			expect.objectContaining({ flag: "-T", what: expect.stringContaining("uploaded") }),
		]);
	});

	test("-L sets followRedirects; its absence means false, not Vayu's own default", () => {
		expect(parseCommand(`curl -L https://x.com`)?.followRedirects).toBe(true);
		expect(parseCommand(`curl https://x.com`)?.followRedirects).toBe(false);
	});

	test("--max-redirs sets maxRedirects", () => {
		const r = parseCommand(`curl -L --max-redirs 3 https://x.com`)!;
		expect(r.followRedirects).toBe(true);
		expect(r.maxRedirects).toBe(3);
	});

	test("--digest and --ntlm beside -u are their own auth mode, not silently basic (issue #1445)", () => {
		expect(parseCommand(`curl --digest -u a:b https://x.com`)?.auth).toEqual({
			mode: "digest",
			config: { username: "a", password: "b" },
		});
		expect(parseCommand(`curl --ntlm -u a:b https://x.com`)?.auth).toEqual({
			mode: "ntlm",
			config: { username: "a", password: "b" },
		});
	});

	test("--negotiate has no auth mode here, and says so instead of guessing", () => {
		const imported = importCommand(`curl --negotiate -u a:b https://x.com`)!;
		expect(imported.dropped.map((d) => d.flag)).toContain("--negotiate");
	});

	test("--data-binary @file is a binary body, POST by default", () => {
		const imported = importCommand(`curl https://x.com --data-binary @/data/body.bin`)!;
		const r = imported.request;
		expect(r.method).toBe("POST");
		expect(r.bodyMode).toBe("binary");
		expect(r.body).toBe("");
		expect(r.binaryFile).toEqual({
			src: "/data/body.bin",
			fileName: "body.bin",
		});
		expect(r.binaryFile).not.toHaveProperty("unresolved");
		expect(imported.dropped).toEqual([]);
	});

	test("-d @file is a binary body too, and says curl would strip its newlines", () => {
		const imported = importCommand(`curl -X POST https://x.com -d @body.json`)!;
		expect(imported.request.bodyMode).toBe("binary");
		expect(imported.request.binaryFile.src).toBe("body.json");
		expect(imported.dropped).toEqual([
			expect.objectContaining({ flag: "-d", what: expect.stringContaining("newlines") }),
		]);
	});

	test("--data-raw never reads a file: a leading @ is body text", () => {
		const r = parseCommand(`curl https://x.com --data-raw @handle`)!;
		expect(r.bodyMode).toBe("text");
		expect(r.body).toBe("@handle");
	});

	test("a file body beside other data is disclosed, not spliced", () => {
		const imported = importCommand(`curl https://x.com -d '{"a":1}' --data-binary @extra.bin`)!;
		expect(imported.request.bodyMode).toBe("text");
		expect(imported.request.body).toBe('{"a":1}');
		expect(imported.dropped.map((d) => d.flag)).toEqual(["--data-binary"]);
	});

	test("a body read from standard input is disclosed", () => {
		const imported = importCommand(`curl https://x.com --data-binary @-`)!;
		expect(imported.request.bodyMode).toBe("none");
		expect(imported.dropped.map((d) => d.flag)).toEqual(["--data-binary"]);
	});

	test("every paste resets the binary file, so no stale one survives", () => {
		expect(parseCommand(`curl https://x.com`)?.binaryFile).toEqual({ src: "" });
	});

	test("query string in URL is mirrored to params", () => {
		const r = parseCommand(`curl 'https://x.com/s?a=1&b=2'`)!;
		expect(r.params).toEqual(
			kv([
				{ key: "a", value: "1" },
				{ key: "b", value: "2" },
			])
		);
	});

	test("a `:name` path segment becomes an empty path row, after the query (#1764)", () => {
		const r = parseCommand(`curl 'https://x.com:8443/users/:id?a=1'`)!;
		expect(r.url).toBe("https://x.com:8443/users/:id?a=1");
		expect(r.params).toEqual([
			expect.objectContaining({ key: "a", value: "1", enabled: true }),
			expect.objectContaining({ key: "id", value: "", enabled: true, in: "path" }),
		]);
	});

	test("a URL with no `:name` segment makes no path row", () => {
		const r = parseCommand(`curl 'http://localhost:8080/users?next=/:id'`)!;
		expect(r.params.some((p) => p.in === "path")).toBe(false);
	});

	test("ignored flags don't swallow the URL", () => {
		const r = parseCommand(`curl -sL --compressed -o out.txt https://x.com`)!;
		expect(r.url).toBe("https://x.com");
	});

	test("a known value-carrying flag this parser has no other case for imports the right URL (issue #1445)", () => {
		// Before the fix, the value token (`1M`) fell through to the "first
		// positional wins" rule on the next loop turn and became the URL.
		const imported = importCommand(`curl --limit-rate 1M https://x.com`)!;
		expect(imported.request.url).toBe("https://x.com");
		expect(imported.dropped.map((d) => d.flag)).toContain("--limit-rate");
	});

	test("a genuinely unknown flag is disclosed rather than silently eaten (issue #1445)", () => {
		const imported = importCommand(`curl --some-future-flag https://x.com`)!;
		expect(imported.dropped.map((d) => d.flag)).toContain("--some-future-flag");
		// Not consumed as a value, since we do not know it takes one - the next
		// positional (the URL) is still the URL.
		expect(imported.request.url).toBe("https://x.com");
	});

	test("an unknown flag's swallowed value never outraces the URL (issue #1445)", () => {
		// `--retry-delay` is not in CURL_SKIP_WITH_ARG, so its value (`5`) falls
		// through as a bare token exactly like the URL does. Before the fix, the
		// first bare token won regardless of shape, so this imported URL `5`.
		const imported = importCommand(`curl --retry-delay 5 https://x.com`)!;
		expect(imported.request.url).toBe("https://x.com");
		expect(imported.dropped.map((d) => d.flag)).toEqual(
			expect.arrayContaining(["--retry-delay", "5"])
		);
	});

	test("an unknown value-carrying flag anywhere on the line imports the right URL (issue #1445)", () => {
		const imported = importCommand(`curl --unknown-value-flag bar https://x.com`)!;
		expect(imported.request.url).toBe("https://x.com");
		expect(imported.dropped.map((d) => d.flag)).toEqual(
			expect.arrayContaining(["--unknown-value-flag", "bar"])
		);
	});

	test("a command with no recognizable URL falls back to the first bare token", () => {
		// No positional here looks URL-shaped; the parser cannot know which one,
		// if any, was meant as the target, so it keeps the previous behaviour
		// rather than refusing the import outright.
		const r = parseCommand(`curl foo bar`)!;
		expect(r.url).toBe("foo");
	});

	test("--header=value inline form", () => {
		const r = parseCommand(`curl https://x.com --header='X-A: 1'`)!;
		expect(r.headers).toEqual(kv([{ key: "X-A", value: "1" }]));
	});

	test("real multi-line Chrome copy-as-cURL (bash)", () => {
		const cmd = `curl 'https://api.example.com/v1/items?page=2' \\
  -H 'authority: api.example.com' \\
  -H 'accept: application/json' \\
  --data-raw '{"name":"widget"}' \\
  --compressed`;
		const r = parseCommand(cmd)!;
		expect(r.method).toBe("POST");
		expect(r.url).toBe("https://api.example.com/v1/items?page=2");
		expect(r.params).toEqual(kv([{ key: "page", value: "2" }]));
		expect(r.body).toBe('{"name":"widget"}');
	});

	test("cmd ^ continuation variant", () => {
		const cmd = `curl ^\n  "https://x.com" ^\n  -H "Accept: application/json"`;
		const r = parseCommand(cmd)!;
		expect(r.url).toBe("https://x.com");
		expect(r.headers).toEqual(kv([{ key: "Accept", value: "application/json" }]));
	});

	test("preserves {{variables}}", () => {
		const r = parseCommand(`curl 'https://x.com/{{id}}' -H 'Authorization: Bearer {{token}}'`)!;
		expect(r.url).toBe("https://x.com/{{id}}");
		expect(r.headers).toEqual(kv([{ key: "Authorization", value: "Bearer {{token}}" }]));
	});
});

describe("parseCommand - wget", () => {
	test("simple GET", () => {
		const r = parseCommand("wget https://x.com")!;
		expect(r.method).toBe("GET");
		expect(r.url).toBe("https://x.com");
	});

	test("--method + --header + --post-data", () => {
		const r = parseCommand(
			`wget --method=PUT --header='Content-Type: application/json' --body-data='{"a":1}' https://x.com`
		)!;
		expect(r.method).toBe("PUT");
		expect(r.bodyMode).toBe("json");
		expect(r.body).toBe('{"a":1}');
		expect(r.headers).toEqual(kv([{ key: "Content-Type", value: "application/json" }]));
	});

	test("--post-data implies POST", () => {
		const r = parseCommand(`wget --post-data='a=1&b=2' https://x.com`)!;
		expect(r.method).toBe("POST");
	});

	test.each([
		`wget --user=admin --password=secret https://x.com`,
		`wget --password=secret --user=admin https://x.com`,
	])("user/password order-independent: %s", (cmd) => {
		const r = parseCommand(cmd)!;
		expect(r.auth).toEqual({ mode: "basic", username: "admin", password: "secret" });
	});

	test("--post-file is a binary body, POST", () => {
		const imported = importCommand(`wget --post-file=/d/body.txt https://x.com`)!;
		expect(imported.request.bodyMode).toBe("binary");
		expect(imported.request.method).toBe("POST");
		expect(imported.request.url).toBe("https://x.com");
		expect(imported.request.binaryFile).toEqual({
			src: "/d/body.txt",
			fileName: "body.txt",
		});
		// wget sends the file as is, so there is no newline caveat to say.
		expect(imported.dropped).toEqual([]);
	});

	test("an unknown flag's swallowed value never outraces the URL (issue #1445)", () => {
		const imported = importCommand(`wget --retry-delay 5 https://x.com`)!;
		expect(imported.request.url).toBe("https://x.com");
		expect(imported.dropped.map((d) => d.flag)).toEqual(
			expect.arrayContaining(["--retry-delay", "5"])
		);
	});
});

describe("parseCommand - failure modes", () => {
	test.each(["https://x.com", "", "not a command", `curl -d 'unterminated`])(
		"returns null for %s",
		(input) => {
			expect(parseCommand(input)).toBeNull();
		}
	);

	test("curl with no URL returns null", () => {
		expect(parseCommand("curl -X POST -H 'A: 1'")).toBeNull();
	});

	test.each([
		["text that is not a command", "https://x.com", "not-a-command"],
		["an empty paste", "", "not-a-command"],
		["an open single quote", "curl -H 'A: b", "unterminated-quote"],
		["an open double quote", `curl -d "{\\"a\\":1}`, "unterminated-quote"],
		["an open ANSI-C quote", "curl -d $'a\\n", "unterminated-quote"],
		["a quote left open before the URL", "curl -H 'A: b https://x.com", "unterminated-quote"],
		["a curl command with no URL", "curl -H 'A: b'", "missing-url"],
		["a bare curl", "curl", "missing-url"],
		// encodeURIComponent throws a URIError on a lone surrogate (withUploadName).
		["a lone surrogate the parser throws on", "curl -T $'\\ud800' https://x.com", "unreadable"],
		["a wget command with no URL", "wget --tries=3", "missing-url"],
	])("readCommand names why %s is refused", (_name, input, reason) => {
		expect(readCommand(input)).toEqual({ ok: false, reason });
		expect(importCommand(input)).toBeNull();
	});

	test("readCommand carries the import of a readable command", () => {
		const reading = readCommand("curl -x http://corp:8080 https://x.com");

		expect(reading).toEqual({
			ok: true,
			command: importCommand("curl -x http://corp:8080 https://x.com"),
		});
		expect(reading.ok && reading.command.request.url).toBe("https://x.com");
	});

	test("complete-shape reset: every request field is present", () => {
		const r = parseCommand("curl https://x.com")!;
		expect(r).toMatchObject({
			method: "GET",
			url: "https://x.com",
			params: [],
			headers: [],
			bodyMode: "none",
			body: "",
			formData: [],
			urlEncoded: [],
			auth: { mode: "none" },
		});
	});
});

/**
 * `-k` / `--insecure` says the host's certificate does not verify, which is a
 * property of the request rather than an output nicety - so it maps onto the
 * stored `verifySSL` instead of being skipped (issue #706). A command that
 * turned verification off, imported as a verifying request, fails on its first
 * send for the reason the command already named. `codegen.test.ts` holds the
 * other half of the round trip.
 */
describe("parseCommand - curl -k is the verifySSL setting", () => {
	test.each([["-k"], ["--insecure"]])("%s turns verification off", (flag) => {
		const parsed = parseCommand(`curl ${flag} https://internal.example.com/health`);
		expect(parsed?.verifySSL).toBe(false);
	});

	test("a command without it verifies, which is curl's own default", () => {
		const parsed = parseCommand("curl https://api.example.com/health");
		expect(parsed?.verifySSL).toBe(true);
	});

	test("wget's spelling of the same intent is honoured too", () => {
		const parsed = parseCommand(
			"wget --no-check-certificate https://internal.example.com/health"
		);
		expect(parsed?.verifySSL).toBe(false);
	});

	test("the flag is not mistaken for a value-taking one", () => {
		// `-k` used to sit in the no-argument skip set; a mapping that consumed
		// the next token instead would eat the URL and the parse would return
		// null.
		const parsed = parseCommand("curl -k -X POST https://internal.example.com/orders");
		expect(parsed?.url).toBe("https://internal.example.com/orders");
		expect(parsed?.method).toBe("POST");
	});
});

/**
 * `-m` / `--max-time` and wget's `-T` / `--timeout` bound the whole request,
 * which is the stored `timeout` (#3426). Seconds on the command line, ms
 * stored, and the engine's range is enforced here because it refuses a value
 * outside it with a 400.
 */
describe("parseCommand - the total timeout", () => {
	test.each([
		["curl --max-time 5 https://x.com", 5000],
		["curl -m 5 https://x.com", 5000],
		["curl -m5 https://x.com", 5000],
		["curl -m 2.5 https://x.com", 2500],
		["curl --max-time=5 https://x.com", 5000],
		["curl --max-time 0.0001 https://x.com", MIN_REQUEST_TIMEOUT_MS],
		["curl --max-time 999999999 https://x.com", MAX_REQUEST_TIMEOUT_MS],
		["wget -T 10 https://x.com", 10_000],
		["wget --timeout 10 https://x.com", 10_000],
		["wget --timeout=2.5 https://x.com", 2500],
		["wget -T 999999999 https://x.com", MAX_REQUEST_TIMEOUT_MS],
	])("%s becomes %i ms, with nothing disclosed", (command, ms) => {
		const imported = importCommand(command)!;
		expect(imported.request.timeout).toBe(ms);
		expect(imported.request.url).toBe("https://x.com");
		expect(imported.dropped).toEqual([]);
	});

	test.each([
		["curl -m 0 https://x.com", "-m"],
		["curl --max-time 0 https://x.com", "--max-time"],
		["curl --max-time -3 https://x.com", "--max-time"],
		["curl --max-time soon https://x.com", "--max-time"],
		["curl --max-time=soon https://x.com", "--max-time"],
		["wget -T 0 https://x.com", "-T"],
		["wget --timeout=soon https://x.com", "--timeout"],
	])("%s states no timeout and is disclosed", (command, flag) => {
		const imported = importCommand(command)!;
		expect(imported.request).not.toHaveProperty("timeout");
		expect(imported.request.url).toBe("https://x.com");
		expect(imported.dropped.map((entry) => entry.flag)).toEqual([flag]);
	});

	test("a command with no timeout flag leaves the key absent, so a request keeps its own", () => {
		expect(importCommand("curl https://x.com")!.request).not.toHaveProperty("timeout");
		expect(importCommand("wget https://x.com")!.request).not.toHaveProperty("timeout");
	});

	test("--connect-timeout is still a connection timeout this request has no field for", () => {
		const imported = importCommand("curl --connect-timeout 5 https://x.com")!;
		expect(imported.request).not.toHaveProperty("timeout");
		expect(imported.dropped.map((entry) => entry.flag)).toEqual(["--connect-timeout"]);
	});

	test("curl -T stays an upload, and wget -T alone is the timeout", () => {
		const upload = importCommand("curl -T /d/a.bin https://x.com/f")!;
		expect(upload.request.bodyMode).toBe("binary");
		expect(upload.request.method).toBe("PUT");
		expect(upload.request).not.toHaveProperty("timeout");

		const wget = importCommand("wget -T 7 https://x.com/f")!;
		expect(wget.request.bodyMode).toBe("none");
		expect(wget.request.timeout).toBe(7000);
	});
});

/**
 * `-N` / `--no-buffer` is how a stream is consumed from a terminal, so it maps
 * onto the request's Event stream setting rather than being skipped as an
 * output nicety (issue #575). The generator emits it back, and
 * `codegen.test.ts` holds that half of the round trip.
 */
describe("parseCommand - curl -N is the stream setting", () => {
	test.each([["-N"], ["--no-buffer"]])("%s turns the stream on", (flag) => {
		const parsed = parseCommand(`curl ${flag} https://api.example.com/events`);
		expect(parsed?.stream).toBe(true);
	});

	test("a command without it leaves the stream off", () => {
		const parsed = parseCommand("curl https://api.example.com/events");
		expect(parsed?.stream).toBe(false);
	});

	test("the Accept the setting implies is added when the command declares none", () => {
		const parsed = parseCommand("curl -N https://api.example.com/events");
		expect(parsed?.headers).toEqual(kv([{ key: "Accept", value: "text/event-stream" }]));
	});

	test("a declared Accept is the author's and is never overridden", () => {
		const parsed = parseCommand(
			"curl -N -H 'Accept: application/stream+json' https://api.example.com/events"
		);
		expect(parsed?.headers).toEqual(kv([{ key: "Accept", value: "application/stream+json" }]));
	});

	test("an Accept already naming the stream type is not duplicated", () => {
		const parsed = parseCommand(
			"curl --no-buffer -H 'accept: text/event-stream' https://api.example.com/events"
		);
		expect(parsed?.headers).toHaveLength(1);
	});

	test("a POST body still imports beside the flag", () => {
		const parsed = parseCommand(
			`curl -N -X POST -H 'Content-Type: application/json' -d '{"since":1}' https://api.example.com/events`
		);
		expect(parsed?.stream).toBe(true);
		expect(parsed?.method).toBe("POST");
		expect(parsed?.bodyMode).toBe("json");
		expect(parsed?.body).toBe('{"since":1}');
	});
});

/**
 * The disclosure ledger (issue #708).
 *
 * curl paste is the one import path that ate what it could not map and said
 * nothing. What is asserted here is not a list of flags - it is the property
 * that makes the list maintainable: the ledger is derived from the skip sets,
 * so a flag that gets *mapped* leaves the ledger on its own.
 */
describe("what a paste could not carry", () => {
	test("names the flags with no home in the request, and where their intent lives", () => {
		const imported = importCommand(
			"curl -k -x http://corp:8080 --cert c.pem https://api.example.com/"
		);
		const dropped = imported?.dropped ?? [];

		expect(dropped.map((entry) => entry.flag).sort()).toEqual(["--cert", "-x"]);
		expect(dropped.find((entry) => entry.flag === "-x")?.pointer).toEqual({
			category: "network_performance",
			anchor: "proxyUrl",
			label: "Proxy settings",
		});
		expect(dropped.find((entry) => entry.flag === "--cert")?.pointer?.anchor).toBe(
			"clientCertificates"
		);
	});

	test("the import itself is untouched by what it disclosed", () => {
		// The ledger says what was lost; it must never cost anything that was
		// not. `-k` in the same command is *mapped*, and stays mapped.
		const imported = importCommand("curl -k -x http://corp:8080 https://api.example.com/pets");

		expect(imported?.request.url).toBe("https://api.example.com/pets");
		expect(imported?.request.verifySSL).toBe(false);
	});

	test("a mapped flag is absent from the ledger", () => {
		// `-k` is in neither skip set any more (issue #706 mapped it), so it
		// cannot be disclosed - this is the automatic-drop property stated as a
		// test. Reverting #706's mapping would put `-k` back in a skip set and
		// redden this.
		const imported = importCommand("curl -k https://api.example.com/");
		expect(imported?.dropped).toEqual([]);
	});

	test("a command that carried everything discloses nothing", () => {
		// The common paste. A notice on every one of them is how a disclosure
		// surface gets learned as noise.
		const imported = importCommand("curl -H 'X-Key: v' https://api.example.com/");
		expect(imported?.dropped).toEqual([]);
	});

	test("the same flag twice is one entry", () => {
		const imported = importCommand("curl -x http://a:1 -x http://b:2 https://api.example.com/");
		expect(imported?.dropped).toHaveLength(1);
	});

	test("a skipped --flag=value does not swallow the URL after it", () => {
		// The inline form carries its own value, so consuming the next token
		// ate whatever followed - which is the URL on nearly every real command,
		// and the whole paste then imported as nothing. Reverting the guard in
		// the two skip branches reddens both of these.
		expect(
			importCommand("curl --proxy=http://corp:8080 https://api.example.com/pets")?.request.url
		).toBe("https://api.example.com/pets");
		expect(importCommand("wget --tries=3 https://api.example.com/pets")?.request.url).toBe(
			"https://api.example.com/pets"
		);
	});

	test("wget's own skipped flags are disclosed too", () => {
		// Two commands, one request shape - so honouring the discipline on one
		// path and not the other is exactly the drift this parser avoids.
		const imported = importCommand("wget --tries=3 https://api.example.com/");
		expect(imported?.dropped.map((entry) => entry.flag)).toEqual(["--tries"]);
	});
});

test("every described flag is still one a parser skips", () => {
	// The other direction of the derivation: an entry left in the description
	// table after its flag was mapped is unreachable, and unreachable text is
	// how a table drifts into describing behaviour that no longer exists.
	// Checked against both commands, because the two disagree about several
	// short flags (`-T` uploads for curl and times out for wget).
	for (const flag of Object.keys(DROPPED_FLAG_INFO)) {
		const seen = [
			...(importCommand(`curl ${flag} value https://api.example.com/`)?.dropped ?? []),
			...(importCommand(`wget ${flag} value https://api.example.com/`)?.dropped ?? []),
		].map((entry) => entry.flag);
		expect(seen, `${flag} is described but no longer skipped`).toContain(flag);
	}
});

describe("parseCommand - curl.exe", () => {
	test.each([
		"curl.exe -X POST https://x.com/a",
		String.raw`C:\Windows\System32\curl.exe -X POST https://x.com/a`,
		String.raw`.\curl.exe -X POST https://x.com/a`,
		String.raw`"C:\Program Files\curl\curl.exe" -X POST https://x.com/a`,
	])("imports %s", (command) => {
		const r = parseCommand(command)!;
		expect(r.method).toBe("POST");
		expect(r.url).toBe("https://x.com/a");
	});
});

describe("parseCommand - Chrome Copy as cURL", () => {
	test("a cmd copy and a bash copy import the same request", () => {
		const fromCmd = importCommand(chromeCmdCopy)!;
		const fromBash = importCommand(chromeBashCopy)!;
		// Row ids are minted per import, so the comparison is over their content.
		const withoutIds = (rows: Array<{ id: string }>) => rows.map(({ id: _id, ...row }) => row);
		const stable = ({ request }: typeof fromCmd) => ({
			...request,
			headers: withoutIds(request.headers),
			params: withoutIds(request.params),
		});
		expect(stable(fromCmd)).toEqual(stable(fromBash));
		expect(fromCmd.dropped).toEqual(fromBash.dropped);

		const r = fromCmd.request;
		expect(r.method).toBe("POST");
		expect(r.url).toBe("https://api.example.com/v1/users?x=1&y=2");
		expect(r.bodyMode).toBe("json");
		expect(JSON.parse(r.body)).toEqual({
			name: "Ada Lovelace",
			tags: ["a", "b"],
			path: String.raw`C:\tmp`,
			rate: "5%",
		});
		expect(r.headers).toEqual(
			kv([
				{ key: "accept", value: "application/json" },
				{ key: "content-type", value: "application/json" },
				{ key: "Cookie", value: "session=abc%3D" },
			])
		);
	});
});

describe("parseCommand - curl short-flag clusters", () => {
	test("booleans combine and a value flag takes the rest of its word", () => {
		const r = parseCommand(`curl -XPOST -sSL -H'X: 1' https://x.com/a`)!;
		expect(r.method).toBe("POST");
		expect(r.headers).toEqual(kv([{ key: "X", value: "1" }]));
		expect(r.followRedirects).toBe(true);
		expect(r.url).toBe("https://x.com/a");
	});

	test("a cluster of booleans is each of its flags", () => {
		const r = importCommand(`curl -kL https://x.com/a`)!;
		expect(r.request.verifySSL).toBe(false);
		expect(r.request.followRedirects).toBe(true);
		expect(r.dropped).toEqual([]);
	});

	test("booleans then a value flag, whose value is the rest or the next word", () => {
		expect(parseCommand(`curl -sSLXPOST https://x.com/a`)!.method).toBe("POST");
		const split = parseCommand(`curl -sSLX PUT https://x.com/a`)!;
		expect(split.method).toBe("PUT");
		expect(split.url).toBe("https://x.com/a");
		expect(split.followRedirects).toBe(true);
	});

	test("-u, -d and -F take the rest of the word", () => {
		const auth = parseCommand(`curl -ualice:pw https://x.com/a`)!;
		expect(auth.auth).toEqual({ mode: "basic", username: "alice", password: "pw" });

		const data = parseCommand(
			`curl -sd'{"a":1}' -H 'Content-Type: application/json' https://x.com/a`
		)!;
		expect(data.method).toBe("POST");
		expect(data.body).toBe('{"a":1}');

		const form = parseCommand(`curl -sFa=b https://x.com/a`)!;
		expect(form.bodyMode).toBe("form-data");
		expect(form.formData).toEqual([expect.objectContaining({ key: "a", value: "b" })]);
	});

	test("a value that starts with a dash is a value, not a cluster", () => {
		const data = parseCommand(`curl -d -sSL https://x.com/a`)!;
		expect(data.body).toBe("-sSL");
		expect(data.followRedirects).toBe(false);

		const joined = parseCommand(`curl -d-sSL https://x.com/a`)!;
		expect(joined.body).toBe("-sSL");
		expect(joined.followRedirects).toBe(false);
	});

	test("a lone short flag and a long flag are left as they were", () => {
		const r = parseCommand(`curl -# -I -O --location https://x.com/a`)!;
		expect(r.method).toBe("HEAD");
		expect(r.followRedirects).toBe(true);
		expect(r.url).toBe("https://x.com/a");
	});

	test("a cluster with a letter the parser does not know is disclosed whole and never eats the URL", () => {
		const imported = importCommand(`curl -sZ https://x.com/a`)!;
		expect(imported.request.url).toBe("https://x.com/a");
		expect(imported.dropped.map((entry) => entry.flag)).toEqual(["-sZ"]);

		const unknownThenValue = importCommand(`curl -sZ value https://x.com/a`)!;
		expect(unknownThenValue.request.url).toBe("https://x.com/a");
		expect(unknownThenValue.dropped.map((entry) => entry.flag)).toContain("-sZ");
	});

	test("the letters a cluster may hold are exactly the ones the parser handles", () => {
		// `-Z` is a letter nothing handles; it shows what an unhandled letter
		// looks like in the ledger, so the checks below can fail.
		const unknownValue = importCommand("curl -Z v https://x.com/a")!;
		expect(unknownValue.dropped.map((entry) => entry.what)).toContain(
			"was ignored as an argument"
		);
		const unknownBare = importCommand("curl -Z https://x.com/a")!;
		expect(unknownBare.dropped.map((entry) => entry.what)).toContain("was not carried over");

		for (const letter of "IGkLNsvfS#Oj") {
			const dropped = importCommand(`curl -${letter} https://x.com/a`)!.dropped;
			expect(
				dropped.map((entry) => entry.what),
				`-${letter}`
			).not.toContain("was not carried over");
		}
		for (const letter of "XHAebudFTowmExcD") {
			const dropped = importCommand(`curl -${letter} v https://x.com/a`)!.dropped;
			expect(
				dropped.map((entry) => entry.what),
				`-${letter}`
			).not.toContain("was ignored as an argument");
		}
	});
});

describe("parseCommand - curl -F with a typed text part holding quotes", () => {
	test("a JSON value keeps its quotes and its type is read", () => {
		const r = parseCommand(`curl https://x.com -F 'meta={"x":1};type=application/json'`)!;
		expect(r.formData.map(({ id: _id, ...row }) => row)).toEqual([
			{ key: "meta", value: '{"x":1}', enabled: true, contentType: "application/json" },
		]);
	});

	test("a bare value with a stray quote still ends at the first semicolon", () => {
		const r = parseCommand(`curl https://x.com -F 'a=say "hi";type=text/plain'`)!;
		expect(r.formData[0]).toEqual(
			expect.objectContaining({ value: 'say "hi"', contentType: "text/plain" })
		);
	});
});

describe("parseCommand - curl -b", () => {
	test("a value with an = is cookies and becomes a Cookie header", () => {
		const imported = importCommand(`curl -b 'a=1; b=2' https://x.com/a`)!;
		expect(imported.request.headers).toEqual(kv([{ key: "Cookie", value: "a=1; b=2" }]));
		expect(imported.dropped).toEqual([]);
	});

	test.each([`-b cookies.txt`, `--cookie cookies.txt`, `--cookie=cookies.txt`])(
		"%s is a cookie file: disclosed, no header",
		(flags) => {
			const imported = importCommand(`curl ${flags} https://x.com/a`)!;
			expect(imported.request.url).toBe("https://x.com/a");
			expect(imported.request.headers).toEqual([]);
			expect(imported.dropped).toEqual([
				{ flag: flags.split(/[ =]/)[0], what: "read cookies from a file" },
			]);
		}
	);
});

describe("parseCommand - curl -H spellings with no value", () => {
	test("Name; is an enabled row with an empty value, which the engine sends (#3220)", () => {
		const imported = importCommand(`curl -H 'X-Empty;' https://x.com/a`)!;
		expect(imported.request.headers).toEqual(kv([{ key: "X-Empty", value: "" }]));
		expect(imported.request.disabledSystemHeaders).toEqual([]);
		expect(imported.dropped).toEqual([]);
	});

	test.each([`'Accept:'`, `'Accept: '`, `'ACCEPT:'`])(
		"%s leaves the default out: a stored opt-out, no row and no dropped entry",
		(header) => {
			const imported = importCommand(`curl -H ${header} -H 'X-Key: v' https://x.com/a`)!;
			expect(imported.request.headers).toEqual(kv([{ key: "X-Key", value: "v" }]));
			expect(imported.request.disabledSystemHeaders).toEqual(["accept"]);
			expect(imported.dropped).toEqual([]);
		}
	);

	test("a blank row stands in for --json's own header: no second value is added (#3220)", () => {
		const r = parseCommand(`curl --json '{}' -H 'Accept;' -H 'Content-Type;' https://x.com/a`)!;
		expect(r.headers).toEqual(
			kv([
				{ key: "Accept", value: "" },
				{ key: "Content-Type", value: "" },
			])
		);
	});

	test("a removal the engine cannot honour is disclosed, not stored as an inert opt-out", () => {
		const imported = importCommand(
			`curl -u a:b -H 'Authorization:' -H 'Bad Name:' https://x.com/a`
		)!;
		expect(imported.request.disabledSystemHeaders).toEqual([]);
		expect(imported.dropped.map((d) => d.flag)).toEqual([
			"-H 'Authorization:'",
			"-H 'Bad Name:'",
		]);
	});

	test("a name removed twice, in any case, is listed once", () => {
		const r = parseCommand(`curl -H 'Accept:' -H 'accept:' -H 'User-Agent:' https://x.com/a`)!;
		expect(r.disabledSystemHeaders).toEqual(["accept", "user-agent"]);
	});

	test("the last word on a name wins, as in curl: a value after a removal brings the header back", () => {
		const r = parseCommand(`curl -H 'Accept:' -H 'accept: text/csv' https://x.com/a`)!;
		expect(r.headers).toEqual(kv([{ key: "accept", value: "text/csv" }]));
		expect(r.disabledSystemHeaders).toEqual([]);
	});

	test("a removal after a value takes the earlier rows of that name with it", () => {
		const r = parseCommand(
			`curl -H 'Accept: text/csv' -H 'X-Key: v' -H 'accept;' -H 'ACCEPT:' https://x.com/a`
		)!;
		expect(r.headers).toEqual(kv([{ key: "X-Key", value: "v" }]));
		expect(r.disabledSystemHeaders).toEqual(["accept"]);
	});

	test("a flag that writes the header lifts an earlier removal too", () => {
		const r = parseCommand(`curl -H 'User-Agent:' -A 'probe/1' https://x.com/a`)!;
		expect(r.headers).toEqual(kv([{ key: "User-Agent", value: "probe/1" }]));
		expect(r.disabledSystemHeaders).toEqual([]);
	});

	test("the headers --json and -N add themselves are not added over a removal", () => {
		const r = parseCommand(
			`curl --json '{"a":1}' -N -H 'Accept:' -H 'Content-Type:' https://x.com/a`
		)!;
		expect(r.headers).toEqual([]);
		expect(r.disabledSystemHeaders).toEqual(["accept", "content-type"]);
	});

	test("a command with no removal carries an empty list", () => {
		expect(parseCommand(`curl https://x.com/a`)!.disabledSystemHeaders).toEqual([]);
	});

	test("a header with a value, or with no name or colon, is as before", () => {
		const r = parseCommand(`curl -H 'A: 1' -H ':' -H 'junk' https://x.com/a`)!;
		expect(r.headers).toEqual(kv([{ key: "A", value: "1" }]));
		expect(r.disabledSystemHeaders).toEqual([]);
	});
});

describe("parseCommand - shell variables (#3777)", () => {
	// The quick-start command OpenAI, Anthropic and most API docs open with.
	const OPENAI = [
		"curl https://api.openai.com/v1/chat/completions \\",
		"  -H 'Content-Type: application/json' \\",
		'  -H "Authorization: Bearer $OPENAI_API_KEY" \\',
		`  -d '{"model": "gpt-4o", "messages": [{"role": "user", "content": "$PROMPT"}]}'`,
	].join("\n");

	test("a double-quoted $NAME in a header becomes {{NAME}} and is named", () => {
		const imported = importCommand(OPENAI)!;

		expect(imported.request.headers).toEqual(
			kv([
				{ key: "Content-Type", value: "application/json" },
				{ key: "Authorization", value: "Bearer {{OPENAI_API_KEY}}" },
			])
		);
		expect(imported.variables).toEqual(["OPENAI_API_KEY"]);
		expect(imported.dropped).toEqual([]);
	});

	test("a single-quoted body keeps its $NAME literal", () => {
		const imported = importCommand(OPENAI)!;

		expect(imported.request.body).toContain('"content": "$PROMPT"');
		expect(imported.variables).not.toContain("PROMPT");
	});

	test("${NAME} in the URL, the body and a header, listed once each in order", () => {
		const imported = importCommand(
			`curl "https://\${HOST}/v1/$ID" -H "X-Key: $KEY" -H "X-Again: $KEY" -d "hello $ID from \${HOST}"`
		)!;

		expect(imported.request.url).toBe("https://{{HOST}}/v1/{{ID}}");
		expect(imported.request.headers).toEqual(
			kv([
				{ key: "X-Key", value: "{{KEY}}" },
				{ key: "X-Again", value: "{{KEY}}" },
				// The type curl labels a `-d` body with when the command declares none.
				{ key: "Content-Type", value: "application/x-www-form-urlencoded" },
			])
		);
		expect(imported.request.body).toBe("hello {{ID}} from {{HOST}}");
		expect(imported.variables).toEqual(["HOST", "ID", "KEY"]);
	});

	test("an unquoted $NAME in the URL's query becomes a param value", () => {
		const imported = importCommand("curl https://x.test/a?key=$KEY")!;

		expect(imported.request.params).toEqual(kv([{ key: "key", value: "{{KEY}}" }]));
		expect(imported.variables).toEqual(["KEY"]);
	});

	test("a PowerShell $env:NAME in a header becomes {{NAME}} and is named", () => {
		const imported = importCommand(
			'curl.exe https://api.example.test/v1/models -H "Authorization: Bearer $env:OPENAI_API_KEY"'
		)!;

		expect(imported.request.headers).toEqual(
			kv([{ key: "Authorization", value: "Bearer {{OPENAI_API_KEY}}" }])
		);
		expect(imported.variables).toEqual(["OPENAI_API_KEY"]);
	});

	test("a wget command reads its variables the same way", () => {
		const imported = importCommand(
			`wget --header="Authorization: Bearer $TOKEN" https://x.test/$PATH_PART`
		)!;

		expect(imported.request.url).toBe("https://x.test/{{PATH_PART}}");
		expect(imported.request.headers).toEqual(
			kv([{ key: "Authorization", value: "Bearer {{TOKEN}}" }])
		);
		expect(imported.variables).toEqual(["TOKEN", "PATH_PART"]);
	});

	test.each([
		["a command substitution", `curl https://x.test -H "A: $(date)"`, "$(date)"],
		["a positional parameter", `curl https://x.test -H "A: $1"`, "$1"],
		["an escaped dollar", `curl https://x.test -H "A: \\$KEY"`, "$KEY"],
		["a single-quoted name", `curl https://x.test -H 'A: $KEY'`, "$KEY"],
	])("leaves %s in a header as written and names nothing", (_name, command, value) => {
		const imported = importCommand(command)!;

		expect(imported.request.headers).toEqual(kv([{ key: "A", value }]));
		expect(imported.variables).toEqual([]);
	});

	test("a {{$guid}} the command already wrote survives", () => {
		const imported = importCommand(`curl https://x.test -H "X-Id: {{$guid}}"`)!;

		expect(imported.request.headers).toEqual(kv([{ key: "X-Id", value: "{{$guid}}" }]));
		expect(imported.variables).toEqual([]);
	});

	test("a command with no variables names none", () => {
		expect(importCommand("curl https://x.test")!.variables).toEqual([]);
	});

	test("Chrome's cmd copy is read as before", () => {
		const imported = importCommand(chromeCmdCopy)!;
		const bash = importCommand(chromeBashCopy)!;

		expect(imported.variables).toEqual([]);
		expect(imported.request.url).toBe(bash.request.url);
		expect(imported.request.body).toBe(bash.request.body);
	});

	test.each([
		["-o", "curl -o $OUT https://x.test/a", "-o"],
		["--proxy", "curl --proxy $P https://x.test/a", "--proxy"],
		["-w", 'curl -w "$FMT" https://x.test/a', "-w"],
		["wget -O", "wget -O $OUT https://x.test/a", "-O"],
	])("a variable read by the dropped %s is not named", (_name, command, flag) => {
		const imported = importCommand(command)!;

		expect(imported.dropped.map((entry) => entry.flag)).toEqual([flag]);
		expect(JSON.stringify(imported.request)).not.toContain("{{");
		expect(imported.variables).toEqual([]);
	});

	test("only the variables that reached the request are named beside a dropped one", () => {
		const imported = importCommand(`curl -o $OUT https://x.test/a -H "X-Key: $KEY"`)!;

		expect(imported.request.headers).toEqual(kv([{ key: "X-Key", value: "{{KEY}}" }]));
		expect(imported.variables).toEqual(["KEY"]);
	});

	test.each([
		["a form field", `curl https://x.test -F "a=$V"`],
		["a urlencoded field", `curl https://x.test --data-urlencode "a=$V"`],
		["a form file path", `curl https://x.test -F "a=@$V"`],
		["bearer auth", `curl https://x.test --oauth2-bearer $V`],
		["basic auth", `curl https://x.test -u $V:pw`],
		["digest auth", `curl https://x.test --digest -u user:$V`],
		["ntlm auth", `curl https://x.test --ntlm -u $V:pw`],
		["a binary body's path", `curl https://x.test --data-binary @$V`],
	])("a variable in %s still counts as reaching the request", (_name, command) => {
		expect(importCommand(command)!.variables).toEqual(["V"]);
	});

	describe("a method written as a variable", () => {
		test.each([
			["curl -X", `curl -X "$VERB" https://x.test/a`, "-X"],
			["curl --request=", `curl --request="$VERB" https://x.test/a`, "--request"],
			["wget --method=", `wget --method="$VERB" https://x.test/a`, "--method"],
			["a literal {{token}}", `curl -X '{{verb}}' https://x.test/a`, "-X"],
		])("%s is left out and disclosed, not uppercased", (_name, command, flag) => {
			const imported = importCommand(command)!;

			expect(imported.request.method).toBe("GET");
			expect(imported.dropped).toEqual([
				{ flag, what: expect.stringContaining("method from a variable") },
			]);
			expect(imported.variables).toEqual([]);
		});

		test("the method then follows the body, as with no flag", () => {
			const imported = importCommand(`curl -X "$VERB" https://x.test/a -d 'a=1'`)!;

			expect(imported.request.method).toBe("POST");
		});

		test("a method with no variable is still uppercased and applied", () => {
			const imported = importCommand(`curl -X patch https://x.test/$ID`)!;

			expect(imported.request.method).toBe("PATCH");
			expect(imported.dropped).toEqual([]);
			expect(imported.variables).toEqual(["ID"]);
		});
	});

	test("the variables travel with a successful reading", () => {
		const reading = readCommand(`curl https://x.test/$A`);

		expect(reading).toMatchObject({ ok: true, command: { variables: ["A"] } });
	});
});
