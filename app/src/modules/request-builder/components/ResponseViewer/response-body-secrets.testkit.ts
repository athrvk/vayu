/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The fixtures of the suites that hold the response pane's body masking (#4147): a response whose
 * body echoes the secret, in the three shapes the engine delivers one (text, base64 of a text type,
 * base64 of bytes), and the scope that makes the pane mask it. The `vi.mock` calls stay in each
 * suite, as they hoist per file.
 */

import {
	NOT_SECRET,
	SECRET,
	SECRET_VARIABLES,
	scopeOf,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import { decodeResponseBody } from "../../utils/response-bytes";
import type { ResponseState } from "../../types";

export { NOT_SECRET, SECRET, SECRET_VARIABLES, scopeOf };

/** A body that echoes the secret between text a reader should still see. */
export const ECHO = `token=${SECRET};end`;

/** A JSON reply echoing the secret, as a token endpoint or a debug echo does. */
export const ECHO_JSON = `{"echo":"${SECRET}","keep":"yes"}`;

export function textResponse(overrides: Partial<ResponseState> = {}): ResponseState {
	return {
		status: 200,
		statusText: "OK",
		headers: { "content-type": "text/plain" },
		body: ECHO,
		bodyRaw: ECHO,
		size: ECHO.length,
		time: 1,
		...overrides,
	};
}

export function jsonResponse(text = ECHO_JSON, overrides: Partial<ResponseState> = {}) {
	return textResponse({
		headers: { "content-type": "application/json" },
		body: JSON.stringify(JSON.parse(text), null, 2),
		bodyRaw: text,
		size: text.length,
		...overrides,
	});
}

/**
 * A reply the engine sent as base64, read as both response funnels read it: a text type keeps its
 * decoding as the text and its bytes as `rawBytes`, any other type keeps only the bytes.
 */
export function base64Response(
	text: string,
	contentType: string,
	overrides: Partial<ResponseState> = {}
): ResponseState {
	const bytes = new TextEncoder().encode(text);
	const decoded = decodeResponseBody({
		bodyRaw: btoa(String.fromCharCode(...bytes)),
		bodyEncoding: "base64",
		headers: { "content-type": contentType },
	});
	return textResponse({
		headers: { "content-type": contentType },
		body: decoded.text,
		bodyRaw: decoded.text,
		rawBytes: decoded.bytes,
		size: bytes.length,
		...overrides,
	});
}

/**
 * The scope the pane masks against, over the shared secret and its not-secret region. One for the
 * file: its getter is the masker's key, so a mask-count assertion reads one masker across renders.
 */
export const SecretScope = scopeOf(SECRET_VARIABLES);
