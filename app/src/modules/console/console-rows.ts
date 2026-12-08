/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * What the session Console's ring (`stores/console-store.ts`) is handed (#3634).
 *
 * {@link sendConsoleRows} is the one builder both Send completions call (the buffered one in
 * `request-builder/index.tsx`, the streamed one in `stream-finalization.ts`): two builders would be
 * a field one path writes and the other does not. A Send contributes its rows in execution order:
 * the pre-request script's lines and requests, the Send itself, then the post-response script's,
 * placed by the response pane's own `consoleRows`. A script that threw adds its error as an `error`
 * line after its phase's rows (#3673), where the response pane draws it as a callout above the
 * lines.
 *
 * The Send row is built from the live response, so it is masked here before it enters the ring:
 * header values by the engine's logger name set (less the challenge headers) plus the `authHeaders`
 * the response carries, the URL by `maskUrlCredentials` plus `authQueryParam`, in the
 * `user:<redacted>@host` form the engine writes on a script request's row (#3672). Script requests
 * arrive masked by name by the engine (#3633), hops included, and keep that. No body is judged by
 * name. A Send's followed hops are masked as its row is: each URL as the row's, each header line's
 * value as a response header's. A `Location` or `Content-Location` value, a hop's or the response's
 * own, is masked as a URL is (#4052).
 *
 * On top of that, every secret variable's value in the Send's scope is {@link WITHHELD_MARKER}
 * wherever a row holds it (#4016), by value and whatever the header's name: the URL, the request
 * headers and the request body of the Send and of its script requests, the script request's summary
 * line, every header value the server sent back (the Send's final response and a script request's),
 * each followed hop's URL and header line values, a script request's hops included, since a redirect
 * to a URL that carries it has echoed it, and the text a script wrote, a `console` line or the error
 * it threw, which has no exception for being the script's own. Masked here, before the ring cuts a
 * body, so a secret straddling the cut leaves no prefix, and Copy as cURL, which reads the row,
 * copies none of it. The marker is the row's own, so the copy stays text. The same holds for a
 * response body (#4147): a Send's, a step's read back from its stored trace, and a script request's,
 * a base64 one by its bytes, each cut by the flag that says storage or the engine's cap shortened it,
 * so a secret's prefix at its end is hidden as well. A binary body the ring never holds stays a
 * marker.
 */

import type { RedirectHop, ScriptRequestRecord, ScriptSource } from "@/types";
import {
	useConsoleStore,
	type ConsoleBody,
	type ConsoleExchange,
	type ConsoleRowInput,
	type ConsoleScriptRequestRow,
	type ConsoleSendRow,
} from "@/stores/console-store";
import { wholeMcpResponse } from "@/components/shared/response-viewer/mcp-result";
import { rawRequestBody } from "@/components/shared/response-viewer/wire-headers";
import { receivedRedirects } from "@/lib/header-lines";
import { isSecretHeaderName } from "@/lib/secret-header-name";
import { maskSensitiveHeaderValue } from "@/lib/sensitive-headers";
import { maskUrlCredentials } from "@/lib/url-credentials";
import { WITHHELD_MARKER } from "@/lib/withheld-value";
import { createSecretMasker } from "@/services/codegen";
import type { ResponseState } from "@/modules/request-builder/types";
import {
	maskRedirectHops,
	maskResponseBodyFields,
	maskStoredBase64,
	maskStoredText,
	storedStreamMasking,
	type SecretMasker,
} from "@/modules/request-builder/utils/secret-display";
import { timingFromTrace } from "@/modules/request-builder/utils/restore-response";
import {
	consoleRows,
	isScriptRequestRow,
	type ConsoleRow as ResponseConsoleRow,
} from "@/modules/request-builder/components/ResponseViewer/console/console-rows";
import { parseConsoleLogs } from "@/modules/request-builder/components/ResponseViewer/console/parse-logs";

/** A Send that finished, with what each completion knows about what it sent. */
export interface CompletedSend {
	/** As dialled: the answer's on the buffered path (the composed request's for an older engine), the stored trace's on a stream. */
	method: string;
	url: string;
	response: ResponseState;
	requestId?: string;
	/** The request's saved name now: copied onto each row as a record, never looked up again (#4008). */
	requestName?: string;
	runId?: string;
	/** The secret variables' values in the Send's scope (`secretValues`), masked on every row. */
	secrets: readonly string[];
}

/** A masker over @p secrets that writes the row's marker, the one Copy as cURL's tooltip names. */
export function consoleSecretMasker(secrets: readonly string[]): SecretMasker {
	return createSecretMasker([...secrets], true, undefined, WITHHELD_MARKER);
}

/** @p headers with each secret value masked, by value alone; the by-name rules run apart. */
function secretMaskedValues(
	headers: Readonly<Record<string, string>>,
	masker: SecretMasker
): Record<string, string> {
	return Object.fromEntries(
		Object.entries(headers).map(([name, value]) => [name, masker.apply(value)])
	);
}

/**
 * @p body with each secret value masked, a base64 one by its bytes; @p cut is `maskStoredText`'s:
 * storage shortened the text.
 */
function secretMaskedBody(
	body: ConsoleBody | undefined,
	masker: SecretMasker,
	cut?: boolean
): ConsoleBody | undefined {
	if (!body) return undefined;
	const mask = body.base64 ? maskStoredBase64 : maskStoredText;
	return { ...body, text: mask(masker, body.text, cut) };
}

/** A body as a row keeps it, or nothing for an absent or empty one. */
function bodyOf(body: unknown, encoding?: string): ConsoleBody | undefined {
	if (body === undefined || body === null || body === "") return undefined;
	const text = typeof body === "string" ? body : JSON.stringify(body);
	return encoding === "base64" ? { text, base64: true } : { text };
}

/**
 * The response body a Send row keeps: the received text. A binary body is kept as a marker with
 * its size and no text (the ring's budget is text; History's trace holds the bytes), so the row
 * can say it was not kept rather than read as an empty body. A failure that received no header
 * block keeps none, since the pane's body is then the error message. The text is masked here, cut
 * when the engine capped the read or storage truncated it, before the ring's own cut. A stored
 * stream's body takes its events' split rule as the pane's Body tab does (#4174).
 */
function sendResponseBody(response: ResponseState, masker: SecretMasker): ConsoleBody | undefined {
	const answered = !response.errorCode || Object.keys(response.headers).length > 0;
	if (!answered) return undefined;
	if (response.rawBytes && !response.rawBytes.isText) {
		return { text: "", omitted: { reason: "binary", bytes: response.size } };
	}
	const body = bodyOf(response.bodyRaw ?? response.body);
	const cut = response.bodyCapped || response.bodyTruncated;
	const stream = storedStreamMasking(masker, response);
	if (!body || !stream) return secretMaskedBody(body, masker, cut);
	return { ...body, text: maskResponseBodyFields(masker, { body: body.text }, cut, stream).body };
}

/**
 * The row's `mcp`, present for an MCP reply: the engine's final response when it wrote one whole,
 * masked as the body is, so the row draws the answer the engine matched (#4234).
 */
function mcpOf(response: ResponseState, masker: SecretMasker): Pick<ConsoleExchange, "mcp"> {
	if (response.mcp === undefined) return {};
	const text = wholeMcpResponse(response.mcp);
	if (text === undefined) return { mcp: {} };
	return { mcp: { response: { text: maskStoredText(masker, text, undefined) } } };
}

/** The header names whose value is a URL the server named (the engine's `is_url_valued_header`, #4052). */
const URL_VALUED_HEADERS: ReadonlySet<string> = new Set(["location", "content-location"]);

/**
 * @p value as a header named @p name is masked: by the engine's logger name set
 * ({@link isSecretHeaderName}, the rule a script request's row arrives under, #3672), the snippet
 * list, or one of @p authHeaders. A `Location` or `Content-Location` value is a URL, so a redirect
 * that echoes the query shows no credential its hop's `url` withholds: it goes through
 * {@link maskUrlCredentials} with @p authQueryParam, and a value with none, a relative path
 * included, is as received (#4052). A value sent empty stays empty.
 */
function maskedHeaderValue(
	name: string,
	value: string,
	authHeaders: readonly string[],
	authQueryParam?: string
): string {
	if (value !== "" && isSecretHeaderName(name)) return WITHHELD_MARKER;
	const byName = maskSensitiveHeaderValue(name, value, authHeaders);
	if (byName !== value || !URL_VALUED_HEADERS.has(name.trim().toLowerCase())) return byName;
	return maskUrlCredentials(value, authQueryParam ? [authQueryParam] : []);
}

function maskedHeaders(
	headers: Readonly<Record<string, string>>,
	authHeaders: readonly string[],
	authQueryParam?: string
): Record<string, string> {
	const masked: Record<string, string> = {};
	for (const [name, value] of Object.entries(headers)) {
		masked[name] = maskedHeaderValue(name, value, authHeaders, authQueryParam);
	}
	return masked;
}

/**
 * The hops a row keeps: each URL through {@link maskUrlCredentials} as the row's own is, each
 * header line's value as {@link maskedHeaders} masks a header (a hop's `Set-Cookie` is what a
 * redirect most often carries, its `Location` what echoes a query), then both by @p masker, a
 * secret variable's value, which a server that redirects to it has echoed (#4016). The engine's hop
 * URL is already marked; a second pass leaves a marked value as it is.
 */
function maskedRedirects(
	hops: readonly RedirectHop[] | undefined,
	masker: SecretMasker,
	authHeaders: readonly string[],
	authQueryParam?: string
): RedirectHop[] | undefined {
	if (!hops?.length) return undefined;
	const byName = hops.map((hop) => ({
		...hop,
		...(hop.url !== undefined && {
			url: maskUrlCredentials(hop.url, authQueryParam ? [authQueryParam] : []),
		}),
		headerLines: hop.headerLines.map((line) => ({
			name: line.name,
			value: maskedHeaderValue(line.name, line.value, authHeaders, authQueryParam),
		})),
	}));
	return maskRedirectHops(masker, byName);
}

/**
 * A response's exchange as a row keeps it, its header values masked by name and
 * by the `authHeaders` it carries, its request half and its body by @p masker:
 * a Send's, and a collection-run step's when its stored row is read back for
 * the Console's expansion.
 */
export function maskedExchange(response: ResponseState, masker: SecretMasker): ConsoleExchange {
	const { authQueryParam } = response;
	const authHeaders = response.authHeaders ?? [];
	return {
		requestHeaders: secretMaskedValues(
			maskedHeaders(response.requestHeaders ?? {}, authHeaders, authQueryParam),
			masker
		),
		requestBody: secretMaskedBody(
			bodyOf(rawRequestBody(response.rawRequest)),
			masker,
			response.rawRequestTruncated
		),
		responseHeaders: secretMaskedValues(
			maskedHeaders(response.headers, authHeaders, authQueryParam),
			masker
		),
		responseBody: sendResponseBody(response, masker),
		timing: response.timing,
		redirects: maskedRedirects(response.redirects, masker, authHeaders, authQueryParam),
		...mcpOf(response, masker),
		...(response.rawRequestTruncated && { requestBodyPartial: true as const }),
		...((response.bodyCapped || response.bodyTruncated) && {
			responseBodyPartial: true as const,
		}),
	};
}

/** The two fields that say which request a row came from; each is left off when empty. */
type RequestOrigin = Pick<ConsoleSendRow, "requestId" | "requestName">;

function requestOrigin({ requestId, requestName }: RequestOrigin): RequestOrigin {
	return { ...(requestId && { requestId }), ...(requestName && { requestName }) };
}

function sendRow(send: CompletedSend, masker: SecretMasker): ConsoleSendRow {
	const { response } = send;
	const authParams = response.authQueryParam ? [response.authQueryParam] : [];
	return {
		kind: "send",
		method: send.method,
		url: masker.apply(maskUrlCredentials(send.url, authParams)),
		status: response.status,
		statusText: response.statusText,
		timeMs: response.time,
		sizeBytes: response.size,
		...(response.errorCode && { errorCode: response.errorCode }),
		...(response.errorMessage && { errorMessage: masker.apply(response.errorMessage) }),
		...requestOrigin(send),
		...(send.runId && { runId: send.runId }),
		exchange: maskedExchange(response, masker),
	};
}

/** The size of a script request's response, by the engine's count when it kept one. */
function recordSize(record: ScriptRequestRecord): number {
	const response = record.response;
	if (!response) return 0;
	if (typeof response.bodyBytes === "number") return response.bodyBytes;
	return typeof response.body === "string" ? response.body.length : 0;
}

function scriptRequestRow(
	row: Extract<ResponseConsoleRow, { record: ScriptRequestRecord }>,
	origin: RequestOrigin,
	masker: SecretMasker
): ConsoleScriptRequestRow {
	const { record } = row;
	return {
		kind: "scriptRequest",
		// The call's start, not the Send's finish (#3680).
		...(typeof record.startedAt === "number" &&
			Number.isFinite(record.startedAt) && { at: record.startedAt }),
		source: row.source,
		...(row.scope && { scope: row.scope }),
		...origin,
		...(row.line && { line: masker.apply(row.line.message) }),
		method: record.request.method ?? "",
		url: masker.apply(record.request.url ?? ""),
		status: record.status,
		...(record.statusText && { statusText: record.statusText }),
		timeMs: record.totalMs ?? 0,
		sizeBytes: recordSize(record),
		...(record.error_type && { errorCode: record.error_type }),
		...(record.error_message && { errorMessage: masker.apply(record.error_message) }),
		exchange: {
			requestHeaders: secretMaskedValues(
				record.request.sentHeaders ?? record.request.headers ?? {},
				masker
			),
			requestBody: secretMaskedBody(
				bodyOf(record.request.body),
				masker,
				record.request.bodyTruncated
			),
			responseHeaders: secretMaskedValues(record.response?.headers ?? {}, masker),
			responseBody: secretMaskedBody(
				bodyOf(record.response?.body, record.response?.bodyEncoding),
				masker,
				record.response?.bodyCapped || record.response?.bodyTruncated
			),
			timing: timingFromTrace(record, record.totalMs),
			redirects: maskRedirectHops(masker, receivedRedirects(record.response?.redirects)),
		},
	};
}

function scriptRow(
	row: ResponseConsoleRow,
	origin: RequestOrigin,
	masker: SecretMasker
): ConsoleRowInput {
	if (isScriptRequestRow(row)) return scriptRequestRow(row, origin, masker);
	return {
		kind: "line",
		source: row.source,
		...(row.scope && { scope: row.scope }),
		level: row.level,
		message: masker.apply(row.message),
		...origin,
	};
}

/**
 * A script's thrown error as the error line it is (#3673), so the Level filter
 * and the text search find it as they find a `console.error`. The engine's
 * message already names an inherited level ("Collection pre-request script
 * failed - ..."), so no scope is attached: the row's source says which side.
 */
function scriptErrorRow(
	source: ScriptSource,
	message: string | undefined,
	origin: RequestOrigin,
	masker: SecretMasker
): ConsoleRowInput[] {
	if (!message) return [];
	return [{ kind: "line", source, level: "error", message: masker.apply(message), ...origin }];
}

/** A completed Send as Console rows, in the order it ran. */
export function sendConsoleRows(send: CompletedSend): ConsoleRowInput[] {
	const { response } = send;
	const origin = requestOrigin(send);
	const masker = consoleSecretMasker(send.secrets);
	const scripted = consoleRows(
		parseConsoleLogs(response.consoleLogs ?? []),
		response.scriptRequests
	).map((row) => ({ source: row.source, row: scriptRow(row, origin, masker) }));
	return [
		...scripted.filter((entry) => entry.source === "pre").map((entry) => entry.row),
		...scriptErrorRow("pre", response.preScriptError, origin, masker),
		sendRow(send, masker),
		...scripted.filter((entry) => entry.source !== "pre").map((entry) => entry.row),
		...scriptErrorRow("test", response.postScriptError, origin, masker),
	];
}

/** Append a completed Send's rows to the session Console. */
export function appendSendToConsole(send: CompletedSend): void {
	useConsoleStore.getState().append(sendConsoleRows(send));
}
