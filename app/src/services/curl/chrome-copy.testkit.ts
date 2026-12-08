/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * One request as Chrome's "Copy as cURL" writes it, in both flavours.
 *
 * Shared by `tokenize.test.ts` (both copies tokenize to the same argv) and
 * `parseCurl.test.ts` (both import as the same request), so the two layers are
 * held to one fixture rather than two that could drift.
 */

/** "Copy as cURL (cmd)": every argument `^"..."` quoted, `^` guarding metacharacters. */
export const chromeCmdCopy = [
	String.raw`curl ^"https://api.example.com/v1/users?x=1^&y=2^" ^`,
	String.raw`  -H ^"accept: application/json^" ^`,
	String.raw`  -H ^"content-type: application/json^" ^`,
	String.raw`  -b ^"session=abc^%^3D^" ^`,
	String.raw`  --data-raw ^"^{^\^"name^\^":^\^"Ada Lovelace^\^",^\^"tags^\^":^[^\^"a^\^",^\^"b^\^"^],^\^"path^\^":^\^"C:^\^\^\^\tmp^\^",^\^"rate^\^":^\^"5^%^\^"^}^" ^`,
	String.raw`  --compressed`,
].join("\n");

/** "Copy as cURL (bash)": the same request, POSIX single-quoted. */
export const chromeBashCopy = [
	`curl 'https://api.example.com/v1/users?x=1&y=2' \\`,
	`  -H 'accept: application/json' \\`,
	`  -H 'content-type: application/json' \\`,
	`  -b 'session=abc%3D' \\`,
	`  --data-raw '{"name":"Ada Lovelace","tags":["a","b"],"path":"C:\\\\tmp","rate":"5%"}' \\`,
	`  --compressed`,
].join("\n");

/** What both copies tokenize to. */
export const chromeCopyArgv = [
	"curl",
	"https://api.example.com/v1/users?x=1&y=2",
	"-H",
	"accept: application/json",
	"-H",
	"content-type: application/json",
	"-b",
	"session=abc%3D",
	"--data-raw",
	String.raw`{"name":"Ada Lovelace","tags":["a","b"],"path":"C:\\tmp","rate":"5%"}`,
	"--compressed",
];

/**
 * "Copy as cURL (bash)" of an HTML form post: a browser writes every space in a field as `+`,
 * and Chrome carries the body through `--data-raw` with the form type declared.
 */
export const chromeFormPostCopy = [
	`curl 'https://api.example.com/login' \\`,
	`  -H 'content-type: application/x-www-form-urlencoded' \\`,
	`  --data-raw 'name=John+Doe&email=a%40b.com&sum=1%2B1' \\`,
	`  --compressed`,
].join("\n");

/** The text Chrome sends for a multipart post, as it writes it into `$'...'`. */
export const chromeMultipartBody =
	"------WebKitFormBoundaryABC\r\n" +
	'Content-Disposition: form-data; name="title"\r\n\r\n' +
	"hello\r\n" +
	"------WebKitFormBoundaryABC--\r\n";

/**
 * "Copy as cURL (bash)" of a multipart post. Chrome has no `-F` to write, so the body is
 * the raw multipart text under the boundary the header names.
 */
export const chromeMultipartCopy = [
	`curl 'https://api.example.com/upload' \\`,
	`  -H 'content-type: multipart/form-data; boundary=----WebKitFormBoundaryABC' \\`,
	`  --data-raw $'------WebKitFormBoundaryABC\\r\\nContent-Disposition: form-data; name="title"\\r\\n\\r\\nhello\\r\\n------WebKitFormBoundaryABC--\\r\\n' \\`,
	`  --compressed`,
].join("\n");
