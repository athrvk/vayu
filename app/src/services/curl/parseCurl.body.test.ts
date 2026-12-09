/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * What a pasted command's body imports as (#4225): the same bytes curl sends, or a ledger entry
 * for the part a paste cannot carry. One case per way a body can go wrong, asserting the rows,
 * mode, URL, headers and `dropped` the issue's tables name.
 */

import { describe, expect, test } from "vitest";
import {
	chromeFormPostCopy,
	chromeMultipartBody,
	chromeMultipartCopy,
} from "./chrome-copy.testkit";
import { generateCurl } from "@/services/codegen";
import { importCommand } from "./parseCurl";

const FORM = "application/x-www-form-urlencoded";

const kv = (items: Array<{ key: string; value: string }>) =>
	items.map((i) => expect.objectContaining({ ...i, enabled: true }));

const imported = (command: string) => {
	const result = importCommand(command);
	if (!result) throw new Error(`not imported: ${command}`);
	return result;
};

describe("a form body is read as the form media type", () => {
	test("a + is a space and %2B is the plus", () => {
		const { request, dropped } = imported(`curl https://x.test -d 'a=1&scope=read+write'`);
		expect(request.bodyMode).toBe("x-www-form-urlencoded");
		expect(request.urlEncoded).toEqual(
			kv([
				{ key: "a", value: "1" },
				{ key: "scope", value: "read write" },
			])
		);
		expect(dropped).toEqual([]);
		const plus = imported(`curl https://x.test -d 'sum=1%2B1'`).request;
		expect(plus.urlEncoded).toEqual(kv([{ key: "sum", value: "1+1" }]));
	});

	test("a + in a key is a space too", () => {
		const { request } = imported(`curl https://x.test -d 'first+name=Ada'`);
		expect(request.urlEncoded).toEqual(kv([{ key: "first name", value: "Ada" }]));
	});

	test("a Chrome form post with spaces imports the fields it sent", () => {
		const { request, dropped } = imported(chromeFormPostCopy);
		expect(request.bodyMode).toBe("x-www-form-urlencoded");
		expect(request.urlEncoded).toEqual(
			kv([
				{ key: "name", value: "John Doe" },
				{ key: "email", value: "a@b.com" },
				{ key: "sum", value: "1+1" },
			])
		);
		expect(request.headers).toEqual(kv([{ key: "content-type", value: FORM }]));
		expect(dropped).toEqual([]);
	});

	test("wget --post-data reads the same rule", () => {
		const { request } = imported(`wget --post-data 'q=a+b' https://x.test`);
		expect(request.urlEncoded).toEqual(kv([{ key: "q", value: "a b" }]));
	});

	test("a {{variable}} piece and a malformed escape stay as written", () => {
		const { request } = imported(`curl https://x.test -d 'a={{x}}+y&b=100%&c=ok+%41'`);
		expect(request.urlEncoded).toEqual(
			kv([
				{ key: "a", value: "{{x}}+y" },
				{ key: "b", value: "100%" },
				{ key: "c", value: "ok A" },
			])
		);
	});
});

describe("a declared Content-Type outranks the form guess", () => {
	test("application/xml keeps its text in xml mode", () => {
		const { request, dropped } = imported(
			`curl https://x.test -H 'Content-Type: application/xml' -d '<a>x=1</a>'`
		);
		expect(request.bodyMode).toBe("xml");
		expect(request.body).toBe("<a>x=1</a>");
		expect(request.urlEncoded).toEqual([]);
		expect(request.headers).toEqual(kv([{ key: "Content-Type", value: "application/xml" }]));
		expect(dropped).toEqual([]);
	});

	test.each([
		["text/xml; charset=utf-8", "xml"],
		["application/soap+xml", "xml"],
		["image/svg+xml", "xml"],
		["TEXT/XML", "xml"],
		["application/vnd.api+json", "json"],
		["application/yaml", "text"],
	])("%s is read as %s mode", (type, mode) => {
		const { request } = imported(`curl https://x.test -H 'Content-Type: ${type}' -d 'k=v'`);
		expect(request.bodyMode).toBe(mode);
		expect(request.body).toBe("k=v");
		expect(request.headers).toEqual(kv([{ key: "Content-Type", value: type }]));
	});

	test("text/plain keeps its text, spaces and all", () => {
		const { request } = imported(
			`curl https://x.test -H 'Content-Type: text/plain' -d 'msg=hello world'`
		);
		expect(request.bodyMode).toBe("text");
		expect(request.body).toBe("msg=hello world");
		expect(request.urlEncoded).toEqual([]);
		expect(request.headers).toEqual(kv([{ key: "Content-Type", value: "text/plain" }]));
	});

	test("a Chrome multipart post keeps its text under the multipart type", () => {
		const { request, dropped } = imported(chromeMultipartCopy);
		expect(request.bodyMode).toBe("text");
		expect(request.body).toBe(chromeMultipartBody);
		expect(request.urlEncoded).toEqual([]);
		expect(request.headers).toEqual(
			kv([
				{
					key: "content-type",
					value: "multipart/form-data; boundary=----WebKitFormBoundaryABC",
				},
			])
		);
		expect(dropped).toEqual([]);
	});
});

describe("a body with no declared Content-Type is curl's form", () => {
	test.each([`{"a":1}`, "hello"])("%s keeps its text and the form type curl sends", (data) => {
		const { request, dropped } = imported(`curl https://x.test -d '${data}'`);
		expect(request.bodyMode).toBe("text");
		expect(request.body).toBe(data);
		expect(request.headers).toEqual(kv([{ key: "Content-Type", value: FORM }]));
		expect(dropped).toEqual([]);
	});

	test("form-shaped data is rows and adds no header row", () => {
		const { request } = imported(`curl https://x.test -d 'a=1'`);
		expect(request.bodyMode).toBe("x-www-form-urlencoded");
		expect(request.headers).toEqual([]);
	});

	test("-H 'Content-Type:' leaves the type out and adds no row", () => {
		const { request } = imported(`curl https://x.test -H 'Content-Type:' -d '{"a":1}'`);
		expect(request.bodyMode).toBe("text");
		expect(request.headers).toEqual([]);
		expect(request.disabledSystemHeaders).toEqual(["content-type"]);
	});

	test("--json is json mode with its own Content-Type, not curl's form default", () => {
		const { request } = imported(`curl https://x.test --json '{"a":1}'`);
		expect(request.bodyMode).toBe("json");
		expect(request.headers).toEqual(
			kv([
				{ key: "Content-Type", value: "application/json" },
				{ key: "Accept", value: "application/json" },
			])
		);
	});
});

describe("-G puts every data piece on the URL", () => {
	test("--data-urlencode is an encoded query, not a body", () => {
		const { request, dropped } = imported(
			`curl -G --data-urlencode 'q=a b&c' https://x.test/p`
		);
		expect(request.method).toBe("GET");
		expect(request.url).toBe("https://x.test/p?q=a%20b%26c");
		expect(request.params).toEqual(kv([{ key: "q", value: "a%20b%26c" }]));
		expect(request.bodyMode).toBe("none");
		expect(request.urlEncoded).toEqual([]);
		expect(dropped).toEqual([]);
	});

	test("-d and --data-urlencode join an existing query in command order", () => {
		const { request } = imported(
			`curl -G -d 'a=1' --data-urlencode 'b=x y' 'https://x.test/p?z=0'`
		);
		expect(request.url).toBe("https://x.test/p?z=0&a=1&b=x%20y");
		expect(request.params).toEqual(
			kv([
				{ key: "z", value: "0" },
				{ key: "a", value: "1" },
				{ key: "b", value: "x%20y" },
			])
		);
		expect(request.bodyMode).toBe("none");
	});

	test("a --data-urlencode piece with no name is the encoded content alone", () => {
		const { request } = imported(
			`curl -G --data-urlencode 'a b' --data-urlencode '=c d' https://x.test`
		);
		expect(request.url).toBe("https://x.test?a%20b&c%20d");
	});

	test.each([
		["q=a+b", "?q=a%2Bb"],
		["q=a%20b", "?q=a%2520b"],
		["q=café &x", "?q=caf%C3%A9%20%26x"],
		["q=~-._ok", "?q=~-._ok"],
		["q={{v}}", "?q={{v}}"],
		["q={{v}}+{{w}}%", "?q={{v}}%2B{{w}}%25"],
	])("--data-urlencode '%s' goes on the URL as curl escapes it", (piece, query) => {
		const { request } = imported(`curl -G --data-urlencode '${piece}' https://x.test`);
		expect(request.url).toBe(`https://x.test${query}`);
	});
});

describe("-d beside --data-urlencode", () => {
	test("both are rows, in command order", () => {
		const { request, dropped } = imported(
			`curl https://x.test -d 'a=1' --data-urlencode 'b=x y' -d 'c=3&d=4+5'`
		);
		expect(request.bodyMode).toBe("x-www-form-urlencoded");
		expect(request.urlEncoded).toEqual(
			kv([
				{ key: "a", value: "1" },
				{ key: "b", value: "x y" },
				{ key: "c", value: "3" },
				{ key: "d", value: "4 5" },
			])
		);
		expect(dropped).toEqual([]);
	});

	test("a --data-urlencode value keeps its own + and %", () => {
		const { request } = imported(`curl https://x.test --data-urlencode 'q=a+b%41'`);
		expect(request.urlEncoded).toEqual(kv([{ key: "q", value: "a+b%41" }]));
	});

	test("under a declared non-form type the text goes out as curl encodes it", () => {
		const { request } = imported(
			`curl https://x.test -H 'Content-Type: text/plain' -d 'a=1' --data-urlencode 'b=x y'`
		);
		expect(request.bodyMode).toBe("text");
		expect(request.body).toBe("a=1&b=x%20y");
	});

	test("under a declared non-form type + and % are escaped, as curl does", () => {
		const { request } = imported(
			`curl https://x.test -H 'Content-Type: text/plain' --data-urlencode 'q=a+b%41'`
		);
		expect(request.bodyMode).toBe("text");
		expect(request.body).toBe("q=a%2Bb%2541");
	});
});

describe("a declared form Content-Type reads rows only from form-shaped data", () => {
	test("a JSON blob stays one text body, with the header row kept", () => {
		const { request, dropped } = imported(
			`curl https://x.test -H 'Content-Type: application/x-www-form-urlencoded' -d '{"a":1}'`
		);
		expect(request.bodyMode).toBe("text");
		expect(request.body).toBe(`{"a":1}`);
		expect(request.urlEncoded).toEqual([]);
		expect(request.headers).toEqual(kv([{ key: "Content-Type", value: FORM }]));
		expect(dropped).toEqual([]);
	});

	test("key=value pairs are still rows", () => {
		const { request } = imported(
			`curl https://x.test -H 'Content-Type: application/x-www-form-urlencoded' -d 'a=1&b=2'`
		);
		expect(request.bodyMode).toBe("x-www-form-urlencoded");
		expect(request.urlEncoded).toEqual(
			kv([
				{ key: "a", value: "1" },
				{ key: "b", value: "2" },
			])
		);
	});

	test("a --data-urlencode piece is a row whatever else the data holds", () => {
		const { request } = imported(
			`curl https://x.test -H 'Content-Type: application/x-www-form-urlencoded' --data-urlencode 'q=a b'`
		);
		expect(request.bodyMode).toBe("x-www-form-urlencoded");
		expect(request.urlEncoded).toEqual(kv([{ key: "q", value: "a b" }]));
	});
});

describe("a bare -d body survives Copy as cURL and a second paste", () => {
	test('{"a":1} keeps its text, mode and form Content-Type row', () => {
		const first = imported(`curl -d '{"a":1}' https://x.test`).request;
		expect(first.bodyMode).toBe("text");

		const copied = generateCurl({
			method: first.method,
			url: first.url,
			headers: first.headers.map(({ key, value }) => ({ name: key, value })),
			body: { mode: first.bodyMode, content: first.body },
		}).code;
		const again = imported(copied.split("\\\n").join(" ")).request;

		expect(again.bodyMode).toBe("text");
		expect(again.body).toBe(`{"a":1}`);
		expect(again.urlEncoded).toEqual([]);
		expect(again.headers).toEqual(kv([{ key: "Content-Type", value: FORM }]));
	});
});

describe("what a paste cannot read is disclosed", () => {
	test.each([
		["--data-urlencode @file", `--data-urlencode @value.txt`, "--data-urlencode"],
		["--data-urlencode name@file", `--data-urlencode 'name@value.txt'`, "--data-urlencode"],
	])("%s is a field value read from a file", (_label, flags, flag) => {
		const { request, dropped } = imported(`curl https://x.test ${flags}`);
		expect(request.bodyMode).toBe("none");
		expect(request.urlEncoded).toEqual([]);
		expect(dropped).toEqual([{ flag, what: "read a field's value from a file" }]);
	});

	test("--data-urlencode 'name=@x' is a field holding the text", () => {
		const { request, dropped } = imported(`curl https://x.test --data-urlencode 'name=@x'`);
		expect(request.urlEncoded).toEqual(kv([{ key: "name", value: "@x" }]));
		expect(dropped).toEqual([]);
	});

	test("--data-urlencode @file beside a field keeps the field and discloses the file", () => {
		const { request, dropped } = imported(
			`curl https://x.test --data-urlencode 'a=1' --data-urlencode @f.txt`
		);
		expect(request.urlEncoded).toEqual(kv([{ key: "a", value: "1" }]));
		expect(dropped.map((d) => d.flag)).toEqual(["--data-urlencode"]);
	});

	test("--json @file imports no body and says so", () => {
		const { request, dropped } = imported(`curl https://x.test --json @body.json`);
		expect(request.body).toBe("");
		expect(dropped).toEqual([{ flag: "--json", what: "read its body from a file" }]);
	});

	test("two --json pieces are one document", () => {
		const { request, dropped } = imported(
			`curl https://x.test --json '{"a":1}' --json '{"b":2}'`
		);
		expect(request.bodyMode).toBe("json");
		expect(request.body).toBe('{"a":1}{"b":2}');
		expect(dropped).toEqual([]);
	});

	test("-F 'a=<file' is a field value read from a file, not the text <file", () => {
		const { request, dropped } = imported(`curl https://x.test -F 'a=<file.txt' -F 'b=ok'`);
		expect(request.formData).toEqual(kv([{ key: "b", value: "ok" }]));
		expect(dropped).toEqual([{ flag: "-F", what: "read a field's value from a file" }]);
	});

	test("-H @file reads its headers from a file", () => {
		const { request, dropped } = imported(`curl https://x.test -H @headers.txt -H 'X-A: 1'`);
		expect(request.headers).toEqual(kv([{ key: "X-A", value: "1" }]));
		expect(dropped).toEqual([{ flag: "-H", what: "read its headers from a file" }]);
	});
});
