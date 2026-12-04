/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { formatBytes } from "@/lib/format-number";
import { decodeResponseBody } from "@/modules/request-builder/utils/response-bytes";
import {
	maskStoredBase64,
	maskStoredBytes,
	maskStoredText,
	type SecretMasker,
} from "@/modules/request-builder/utils/secret-display";
import type { InboxCannedResponse, InboxCapture } from "@/types";

/**
 * The absolute URL a capture arrived at. The engine records the raw path and the raw query
 * separately (that is what the capture *is*), so the URL the viewer and the raw HTTP text need is
 * rebuilt here rather than stored twice.
 */
export function captureUrl(capture: InboxCapture, inboxUrl: string): string {
	const base = inboxUrl.endsWith("/") ? inboxUrl.slice(0, -1) : inboxUrl;
	return `${base}${capture.path}${capture.query ? `?${capture.query}` : ""}`;
}

/**
 * A React key that changes exactly when the served canned response does: `CannedResponseControls`
 * holds every field as a draft and is re-seeded by remount, which works only if the key covers all
 * four fields; otherwise a body or header set changed by an MCP tool or a curl leaves the panel
 * showing the values it was mounted with.
 */
export function cannedResponseKey(inboxId: string, response: InboxCannedResponse): string {
	const headers = Object.entries(response.headers)
		.map(([name, value]) => `${name}=${value}`)
		.join("|");
	return [inboxId, response.status, response.delayMs, response.body, headers].join("\u0000");
}

/**
 * The exact bytes a base64 capture stored, or `null` for a body that is text or whose base64 does
 * not decode. Never throws: the capture is read in render, and a body the engine mislabelled must
 * leave the rest of the pane readable. No headers, on purpose: `decodeResponseBody` would read a
 * `text/*` type as a body to decode through a charset, and a capture whose bytes the engine found
 * are not UTF-8 is shown as bytes whatever it claims.
 */
export function captureBinaryBytes(
	capture: Pick<InboxCapture, "body" | "bodyEncoding">
): Uint8Array<ArrayBuffer> | null {
	if (capture.bodyEncoding !== "base64") return null;
	try {
		return (
			decodeResponseBody({ bodyRaw: capture.body, bodyEncoding: "base64" }).bytes?.data ??
			null
		);
	} catch {
		return null;
	}
}

/**
 * The line that stands where a base64 body would print in the Raw view. The
 * size is `bodyBytes`, what arrived, and `held` is how much of it the engine
 * kept: they differ exactly when the body was truncated.
 */
export function binaryBodyPlaceholder(
	capture: Pick<InboxCapture, "bodyBytes" | "bodyTruncated">,
	held: number | undefined
): string {
	const received = formatBytes(capture.bodyBytes);
	if (capture.bodyTruncated && held !== undefined) {
		return `[Binary data, not shown as text: the first ${formatBytes(held)} of ${received} was kept.]`;
	}
	return `[${received} of binary data, not shown as text.]`;
}

/**
 * A capture's text, bytes or base64 body with each secret variable's value hidden, or as stored
 * under no masker (#4016). @p cut is the capture's `bodyTruncated`: storage shortened the body, so a
 * value's prefix at its end is hidden too. The stored capture is never changed; the pane that draws
 * it, its Copy and its Download all go through these, so the file follows what is drawn.
 */
export function maskCaptureText(
	masker: SecretMasker | undefined,
	text: string,
	cut = false
): string {
	return masker ? maskStoredText(masker, text, cut) : text;
}

export function maskCaptureBytes(
	masker: SecretMasker | undefined,
	bytes: Uint8Array<ArrayBuffer>,
	cut = false
): Uint8Array<ArrayBuffer> {
	return masker ? maskStoredBytes(masker, bytes, cut) : bytes;
}

export function maskCaptureBase64(
	masker: SecretMasker | undefined,
	base64: string,
	cut = false
): string {
	return masker ? maskStoredBase64(masker, base64, cut) : base64;
}
