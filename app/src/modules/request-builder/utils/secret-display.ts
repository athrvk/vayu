/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * What a surface that draws a sent request hides: the secret variables in scope now, as `••••`
 * (#1806, #1813, #4016). One masker over `collectSecrets`, so the Params SENDS line, the Body
 * Resolved view and the Response pane agree on what is secret and on the encoded spellings of it.
 * The session Console masks the same {@link secretValues} with its own marker (`console-rows.ts`).
 * A followed redirect hop is drawn through the same masker, its URL and every header line's value
 * ({@link maskRedirectHops}): a server that redirects to a URL carrying the value has echoed it, and
 * the hop list and the Cookies tab's hop labels would otherwise undo the masked request line. The
 * final response's own header values go through it too ({@link maskReceivedHeaders}), by value and
 * never by name: a header that merely holds the value verbatim is the same disclosure. The response
 * body goes through it as well (#4147), each text field and a base64 body's bytes
 * ({@link maskResponseBodyFields}): a server that echoes a token in its reply has disclosed it.
 *
 * Display only. Callers mask what they draw and keep the true text in state, so a replay, a save
 * as example and a baseline still hold the value that was sent. A value rotated since a stored
 * exchange was recorded is not in scope and is drawn as stored.
 */

import type { ResponseHeadersPanelProps } from "@/components/shared/response-viewer";
import { SECRET_UI_MASK, collectSecrets, createSecretMasker } from "@/services/codegen";
import type { HeaderLine, RedirectHop } from "@/types/domain";
import { base64FromBytes, bytesFromBase64, type ResponseBytes } from "./response-bytes";

type Variables = Parameters<typeof collectSecrets>[0];

export type SecretMasker = ReturnType<typeof createSecretMasker>;

/** The values of the secret variables in `variables`: what every display masker hides. */
export function secretValues(variables: Variables): string[] {
	return collectSecrets(variables, undefined);
}

/** The masker for the secret variables in `variables`, drawing `SECRET_UI_MASK` for each hit. */
export function uiSecretMasker(variables: Variables): SecretMasker {
	return createSecretMasker(secretValues(variables), true, undefined, SECRET_UI_MASK);
}

/**
 * @p text with each secret value masked; when @p cut, storage shortened it (#4060), so a prefix of
 * a value at its end is masked too (`applyCut`). An uncut text keeps a last character that merely
 * equals a secret's first.
 */
export function maskStoredText(masker: SecretMasker, text: string, cut: boolean | undefined) {
	return cut ? masker.applyCut(text) : masker.apply(text);
}

/** What the engine appends to a script's message or console line it cut at 500 bytes (`bounded_text`). */
export const SCRIPT_TEXT_CUT_MARKER = "...[truncated]";

/** What the engine appends to a schema failure message it cut at 500 bytes. */
export const SCHEMA_MESSAGE_CUT_MARKER = "...";

/**
 * @p text as a surface under a scope draws it (#4170): each secret value masked, or as stored when
 * there is no @p masker. With @p cutMarker, a text ending with it was cut in band by the engine, and
 * its tail is the marker, so `applyCut` over the whole text would find no prefix of a secret there:
 * the stem is masked as cut text and the marker put back. A text not ending with it is masked whole,
 * as uncut.
 */
export function maskDrawnText(
	masker: SecretMasker | undefined,
	text: string,
	cutMarker?: string
): string {
	if (!masker) return text;
	if (!cutMarker || !text.endsWith(cutMarker)) return masker.apply(text);
	return masker.applyCut(text.slice(0, text.length - cutMarker.length)) + cutMarker;
}

/** @p bytes with each secret value masked as {@link maskStoredText} masks text, the same instance when none matched. */
export function maskStoredBytes(
	masker: SecretMasker,
	bytes: Uint8Array<ArrayBuffer>,
	cut: boolean | undefined
): Uint8Array<ArrayBuffer> {
	return masker.applyBytes(bytes, cut === true);
}

/**
 * A base64 body @p base64 with each secret value masked in its bytes ({@link maskStoredBytes}), the
 * same string when none matched. Masking the base64 text would find nothing: a value is spelled in
 * base64 differently at each of three alignments. Text that does not decode is masked as text, so a
 * malformed body never throws where a row is built.
 */
export function maskStoredBase64(
	masker: SecretMasker,
	base64: string,
	cut: boolean | undefined
): string {
	let bytes: Uint8Array<ArrayBuffer>;
	try {
		bytes = bytesFromBase64(base64);
	} catch {
		return maskStoredText(masker, base64, cut);
	}
	const masked = maskStoredBytes(masker, bytes, cut);
	return masked === bytes ? base64 : base64FromBytes(masked);
}

/** A response body as a surface draws it: the text, the text as received, a base64 body's bytes. */
export interface ResponseBodyFields {
	body: string;
	bodyRaw?: string;
	rawBytes?: ResponseBytes;
}

/**
 * @p fields with each secret value masked: `body` and `bodyRaw` as text (the Pretty `body` is a
 * different string from the received `bodyRaw`, so each is searched, and once when they are one
 * string), and `rawBytes.data` by bytes, its `isText` and `notice` kept. @p cut is
 * `bodyCapped || bodyTruncated`: a cap went through the body, so a secret's prefix at its end is
 * masked too. A field nothing matched comes back as the same value, `rawBytes` as the same object,
 * so a memo keyed on it downstream holds.
 */
export function maskResponseBodyFields(
	masker: SecretMasker | undefined,
	fields: ResponseBodyFields,
	cut: boolean | undefined
): ResponseBodyFields {
	const { body, bodyRaw, rawBytes } = fields;
	if (!masker) return { body, bodyRaw, rawBytes };
	const maskedBody = maskStoredText(masker, body, cut);
	return {
		body: maskedBody,
		bodyRaw: bodyRaw === body ? maskedBody : bodyRaw && maskStoredText(masker, bodyRaw, cut),
		rawBytes: rawBytes && maskResponseBytes(masker, rawBytes, cut),
	};
}

function maskResponseBytes(
	masker: SecretMasker,
	rawBytes: ResponseBytes,
	cut: boolean | undefined
): ResponseBytes {
	const data = maskStoredBytes(masker, rawBytes.data, cut);
	return data === rawBytes.data ? rawBytes : { ...rawBytes, data };
}

const maskHeaderMap = (masker: SecretMasker, headers: Record<string, string>) =>
	Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, masker.apply(value)]));

const maskHeaderLines = (masker: SecretMasker, lines: readonly HeaderLine[]): HeaderLine[] =>
	lines.map((line) => ({ ...line, value: masker.apply(line.value) }));

type SentHeaderProps = Pick<
	ResponseHeadersPanelProps,
	"requestHeaders" | "requestHeaderLines" | "wireRequestHeaders"
>;

/**
 * The three shapes the Headers tab lists a request's headers in, each value masked. The panel
 * lists the wire lines when there are any, else the lines, else the folded map, so all three are
 * masked rather than the one that happens to win. By value only (`apply`), never by header name: a
 * credential typed into a header is not a secret variable and is drawn as sent, as the Raw tab
 * draws it, so `applyHeader`'s hide-the-whole-value rule is the code snippet's, not this tab's.
 */
export function maskSentHeaders(masker: SecretMasker, headers: SentHeaderProps): SentHeaderProps {
	const { requestHeaders, requestHeaderLines, wireRequestHeaders } = headers;
	return {
		requestHeaders: requestHeaders && maskHeaderMap(masker, requestHeaders),
		requestHeaderLines: requestHeaderLines && maskHeaderLines(masker, requestHeaderLines),
		wireRequestHeaders: wireRequestHeaders?.map(
			([name, value]) => [name, masker.apply(value)] as const
		),
	};
}

/**
 * A received response's headers, the folded map and the lines as received, each value masked by
 * value alone. Both shapes are masked rather than the one a surface happens to read, so a host that
 * parses cookies from the lines and another that lists the map agree. An absent `headerLines` stays
 * absent, which is what keeps a surface on its folded-map fallback.
 */
export function maskReceivedHeaders(
	masker: SecretMasker,
	response: { headers: Record<string, string>; headerLines?: HeaderLine[] }
): { headers: Record<string, string>; headerLines: HeaderLine[] | undefined } {
	return {
		headers: maskHeaderMap(masker, response.headers),
		headerLines: response.headerLines && maskHeaderLines(masker, response.headerLines),
	};
}

/**
 * @p hops with each secret value masked, by value alone, in the URL and in every header line: a
 * `Location` echoes the URL, and a `Set-Cookie` or any other line holding the value verbatim is the
 * same disclosure. A hop with no `url` keeps none, a marked value stays as it is, and `undefined`
 * stays `undefined`, so a caller passes an optional list straight through.
 */
export function maskRedirectHops(
	masker: SecretMasker,
	hops: readonly RedirectHop[] | undefined
): RedirectHop[] | undefined {
	return hops?.map((hop) => ({
		...hop,
		...(hop.url !== undefined && { url: masker.apply(hop.url) }),
		headerLines: hop.headerLines.map((line) => ({ ...line, value: masker.apply(line.value) })),
	}));
}
