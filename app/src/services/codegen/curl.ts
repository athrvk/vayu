/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * curl, POSIX shells.
 *
 * Quoting is the whole job. Every value goes inside single quotes, where a shell expands nothing,
 * and the one character that cannot appear there, the single quote itself, is closed, escaped and
 * reopened (`'\''`). That one rule covers the cases generators usually get wrong: `$HOME` and
 * backticks in a body stay literal, a newline inside the quotes is a newline, and unicode passes
 * through untouched.
 *
 * A cmd.exe/PowerShell variant is deliberately a separate target, not a flag on this one: its
 * quoting rules share nothing with these.
 */

import {
	foldRepeatedCookies,
	isBlankHeaderValue,
	prepareRequest,
	timeoutSeconds,
	type PreparedFilePart,
	type PreparedRequest,
	type PreparedTextPart,
} from "./prepare";
import { autoHeaderToAdd } from "@/modules/request-builder/utils/auto-header";
import { ACCEPT_HEADER, SSE_ACCEPT } from "@/constants/request";
import type { CodegenOptions, GeneratedSnippet, SnippetRequest } from "./types";

/** Wrap a value so a POSIX shell passes it through byte for byte. */
export function shellQuote(value: string): string {
	return `'${value.split("'").join(`'\\''`)}'`;
}

/**
 * A multipart text part. `--form-string`, not `-F`: `-F` reads a value
 * beginning with `@` or `<` as a file reference and `;type=` as a per-part
 * override, so a generated command would upload a local file the request never
 * contained. `--form-string` takes the value literally, always.
 */
function textFormFlag({ key, value, contentType }: PreparedTextPart): string {
	if (!contentType) return `--form-string ${shellQuote(`${key}=${value}`)}`;
	// `--form-string` has no modifiers, so a typed text part is the one text case
	// that needs `-F`. A double-quoted value is text to curl whatever it starts
	// with (`"@x"` is the literal `@x`), with `\` and `\"` the only escapes;
	// `;type=` is last so a type carrying `;` parameters is taken whole.
	const quoted = `"${value.replace(/[\\"]/g, "\\$&")}"`;
	return `-F ${shellQuote(`${key}=${quoted};type=${contentType}`)}`;
}

/**
 * A multipart file part - the one case where `-F` is right: `@path` is exactly
 * what it means here, and the two modifiers carry the part's declared name and
 * type. This is the inverse of what `parseCurl` reads back.
 */
function fileFormFlag(file: PreparedFilePart): string {
	const modifiers = [
		file.contentType ? `;type=${file.contentType}` : "",
		file.fileName ? `;filename=${file.fileName}` : "",
	].join("");
	return `-F ${shellQuote(`${file.key}=@${file.path}${modifiers}`)}`;
}

/**
 * One `-H` word. A blank value is `Name;`, curl's spelling for a header sent
 * empty, because `Name: ` asks curl to leave the header out and Vayu sends it.
 * A blank Content-Type is the exception: the engine sends none, which is what
 * the removal spelling also means.
 */
function headerArgument(name: string, value: string): string {
	if (!isBlankHeaderValue(value) || name.toLowerCase() === "content-type") {
		return `${name}: ${value}`;
	}
	return `${name};`;
}

/**
 * The method flag, written the way curl reads it (#4231). `-X` overrides the method *string* on
 * every request curl makes, so after a 301, 302 or 303 it repeats the verb where the engine
 * (and curl, with the method inferred from the data flag) sends GET; and `-X HEAD` waits for a
 * body the response announces and never gets. Where curl infers the method, or has a flag that
 * means it, the generator writes that instead. Any other verb keeps `-X`: the engine keeps those
 * across a redirect too.
 */
function curlMethodFlag({ method, body }: PreparedRequest): string {
	const hasBody = body !== undefined;
	if (method === "GET" && !hasBody) return "";
	if (method === "POST" && hasBody) return "";
	if (method === "HEAD" && !hasBody) return "-I ";
	return `-X ${method} `;
}

/**
 * A POST with no body has no spelling that makes curl switch to GET after a redirect, so it keeps
 * `-X POST` and the divergence is stated instead.
 */
const BODILESS_POST_REDIRECT_NOTE =
	"After a 301, 302 or 303 curl repeats POST where Vayu sends GET: curl has no flag for a POST without a body that switches method.";

function curlNotes(prepared: PreparedRequest): string[] {
	const repeatsPost =
		prepared.method === "POST" && prepared.body === undefined && prepared.followRedirects;
	return repeatsPost ? [...prepared.notes, BODILESS_POST_REDIRECT_NOTE] : prepared.notes;
}

export function generateCurl(
	request: SnippetRequest,
	options: CodegenOptions = {}
): GeneratedSnippet {
	const prepared = prepareRequest(request, options);
	const args: string[] = [`curl ${curlMethodFlag(prepared)}${shellQuote(prepared.url)}`];

	const isFormData = prepared.body?.kind === "form-data";
	for (const [name, value] of foldRepeatedCookies(prepared.headers)) {
		// curl builds the multipart boundary, and a Content-Type that names one
		// it did not choose makes the server read the body as a single part.
		if (isFormData && name.toLowerCase() === "content-type") continue;
		args.push(`-H ${shellQuote(headerArgument(name, value))}`);
	}

	if (prepared.stream) {
		// `-N` is curl's unbuffered mode, and it is what `parseCurl` reads back
		// as the stream setting - the round trip issue #575 asks for.
		args.push("-N");
		// The header the setting implies, added only where the request declares none: the rule the
		// app's toggle applies through `autoHeaderToAdd`, so a snippet and its request ask the
		// server for the same thing. A declared Accept, even a different one, is the author's and
		// is emitted above untouched.
		const accept = autoHeaderToAdd(
			ACCEPT_HEADER,
			SSE_ACCEPT,
			prepared.headers.map(([key, value]) => ({ key, value, enabled: true }))
		);
		if (accept) args.push(`-H ${shellQuote(`${ACCEPT_HEADER}: ${accept}`)}`);
	}

	if (!prepared.verifySSL) {
		// Emitted only when verification is off, and `parseCurl` reads it back as the same setting
		// (the round trip #706 asks for). The verifying default needs no flag: curl verifies unless
		// told otherwise.
		args.push("-k");
	}

	if (prepared.followRedirects) {
		// The opposite split from `-k`: curl does NOT follow redirects unless told to, while the
		// engine does by default, so the common case is the one that needs the flag (#1445).
		// `parseCurl` reads `-L` back as the same setting.
		args.push("-L");
		// Only beside `-L`: a cap on hops that are never taken says nothing. curl's
		// own cap is 50 and Vayu's default 10, so the flag is worth its line.
		if (prepared.maxRedirects !== null) args.push(`--max-redirs ${prepared.maxRedirects}`);
	}

	// `--max-time` bounds the whole transfer, which is what the request's
	// timeout means; seconds, decimals allowed. Absent states no timeout, so
	// curl's own (none) applies.
	if (prepared.timeoutMs !== null) args.push(`--max-time ${timeoutSeconds(prepared.timeoutMs)}`);

	// `auto` emits nothing: curl negotiates by itself, which is what it means.
	if (prepared.httpVersion === "http1.1") args.push("--http1.1");
	if (prepared.httpVersion === "http2") args.push("--http2");

	if (prepared.basicAuth) {
		args.push(
			`-u ${shellQuote(`${prepared.basicAuth.username}:${prepared.basicAuth.password}`)}`
		);
	}

	if (prepared.body?.kind === "raw") {
		// `--data-raw`, not `-d`: `-d` reads a body starting with `@` as a file name and silently
		// sends the wrong bytes.
		args.push(`--data-raw ${shellQuote(prepared.body.content)}`);
	} else if (prepared.body?.kind === "binary") {
		// `--data-binary @path` sends the file byte for byte; `-d @path` would strip its newlines.
		// The `@` stays outside the quotes so the path is quoted like any other value. Content-Type
		// is among the headers above: `prepare.ts` always supplies one, because curl's default for
		// `--data-binary` is `application/x-www-form-urlencoded`.
		args.push(`--data-binary @${shellQuote(prepared.body.path)}`);
	} else if (prepared.body?.kind === "form-data") {
		for (const part of prepared.body.parts) {
			args.push(part.kind === "file" ? fileFormFlag(part) : textFormFlag(part));
		}
	} else if (prepared.body?.kind === "urlencoded") {
		for (const [key, value] of prepared.body.fields) {
			// curl encodes only what follows the first `=`, so the field *name* has to arrive
			// encoded: a raw space, `&` or `=` in it sends a different field than the request
			// carries, and a raw `@` hits curl's `name@file` form and reads a local file. Encoding
			// the name here and leaving the value to curl is the split curl documents; the `%20`
			// for a space matches what curl emits for the value.
			args.push(`--data-urlencode ${shellQuote(`${encodeURIComponent(key)}=${value}`)}`);
		}
	}

	return {
		code: args.join(" \\\n  "),
		notes: curlNotes(prepared),
		masked: prepared.masked,
	};
}
