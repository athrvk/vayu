/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Name given to a freshly-created request until the user renames it. The tab
 * strip treats this placeholder as "unnamed" and falls back to the request
 * path, so keep the creation sites and that check pointing at this constant.
 */
export const DEFAULT_REQUEST_NAME = "New Request";

/**
 * Redirect policy defaults, mirroring the engine's own (`vayu::Request::follow_redirects` /
 * `max_redirects` in `engine/include/vayu/types.hpp`) and the `requests` table column defaults, so
 * a request saved before the Settings tab existed behaves identically to a new one. The Settings
 * tab badges only when the request differs from these.
 */
export const DEFAULT_FOLLOW_REDIRECTS = true;
export const DEFAULT_MAX_REDIRECTS = 10;

/**
 * TLS verification default (#706), mirroring `vayu::Request::verify_ssl` and the
 * `requests.verify_ssl` column default. `true` is the only safe seed: a request that reached the
 * app without the field must verify, never trust whatever answers.
 */
export const DEFAULT_VERIFY_SSL = true;

/**
 * Postman's per-request protocol switches (#1765), mirroring the `requests.disable_cookies` /
 * `requests.disable_url_encoding` column defaults, so a request stored before the columns existed
 * reads back using the jar and encoding its URL, which is what it did.
 */
export const DEFAULT_DISABLE_COOKIES = false;
export const DEFAULT_DISABLE_URL_ENCODING = false;

/** Bounds offered by the Settings tab; the engine clamps to the same range. */
export const MIN_MAX_REDIRECTS = 0;
export const MAX_MAX_REDIRECTS = 100;

/**
 * A request's own timeout in milliseconds (#2937). The engine refuses a value outside this range
 * with a 400 (`REQUEST_TIMEOUT_FIELD`, the same bound `POST /execute` holds), so the Settings tab
 * and the transformer both stay inside it. There is no default constant: a request with no timeout
 * of its own is `null`, and the engine reads the `defaultTimeout` setting at each send.
 */
export const MIN_REQUEST_TIMEOUT_MS = 1;
export const MAX_REQUEST_TIMEOUT_MS = 86_400_000;

/**
 * Event-stream defaults (#574). `requests.stream` defaults to 0, so a request saved before the
 * column existed reads back as not a stream, which is what it was.
 */
export const DEFAULT_STREAM = false;

/**
 * The stream text path (#3773): the JSONPath each event's JSON `data` is read through for the
 * reply's text. Empty is none, which is what a request reads as before it declares one.
 */
export const DEFAULT_STREAM_TEXT_PATH = "";

/**
 * The Settings tab's labels for the two stream fields. The field rows draw them, and Send's and
 * the load dialog's refusals name the field to fix by the same words (#4021).
 */
export const STREAM_TEXT_PATH_LABEL = "Stream text path";
export const STREAM_FIRST_CONTENT_MARKER_LABEL = "First content marker";

/**
 * The two shapes worth a button: an OpenAI-compatible chat completion's delta
 * and an Anthropic-style `content_block_delta`. They are offers, not detection
 * - the engine sniffs no provider, the path is whatever the field holds.
 */
export const STREAM_TEXT_PATH_PRESETS = [
	{ label: "OpenAI-compatible", path: "$.choices[0].delta.content" },
	{ label: "Anthropic", path: "$.delta.text" },
] as const;

/**
 * The first content marker (issue #3774): the literal a load run's stream is
 * timed to, so `stream.timeToFirstMatch` is the wait for the first token and
 * not for a preamble event. Empty is none.
 */
export const DEFAULT_STREAM_FIRST_CONTENT_MARKER = "";

/**
 * The longest first content marker the engine accepts, in UTF-8 bytes
 * (`MAX_FIRST_CONTENT_MARKER_BYTES`, `engine/include/vayu/core/constants.hpp`). Restated by hand:
 * the field reads it to refuse a longer marker before the engine does.
 */
export const MAX_STREAM_FIRST_CONTENT_MARKER_BYTES = 256;

/**
 * Offers, like the text path's: an Anthropic-style `content_block_delta` event
 * name and the opening of an OpenAI-compatible chunk's content. The marker is
 * matched against the stream's raw bytes, so a server whose JSON spacing
 * differs needs its own spelling; each button is labelled with its literal.
 */
export const STREAM_FIRST_CONTENT_MARKER_PRESETS = [
	"content_block_delta",
	'"delta":{"content":"',
] as const;

/**
 * What an event-stream request declares it accepts. Added to the headers as a reversible side
 * effect when the toggle goes on (`utils/auto-header.ts`), and never overriding an `Accept` the
 * user declared, because a server offering several representations is exactly the case where a
 * hand-written `Accept` was meant. The engine does not add it: a stream is declared by the
 * payload's `stream` flag, and the header is what the origin needs in order to answer with one.
 */
export const SSE_ACCEPT = "text/event-stream";
export const ACCEPT_HEADER = "Accept";

/**
 * HTTP protocol a request asks the engine to negotiate. Wire values and labels are the engine's own
 * (`to_string` / `http_version_label` in `engine/include/vayu/types.hpp`, and the
 * `defaultHttpVersion` config entry); `GET /config` reports this same list, so the two must not
 * drift apart. The union type derives from this array, so adding a protocol is a one-line edit and
 * every consumer (request payloads, the Settings tab picker, the coercion below) follows without a
 * second place to update.
 *
 * Distinct from `ResponseState.httpVersion` (`app/src/modules/request-builder/types.ts`), the
 * negotiated protocol a response came back on: a display string like `"HTTP/2"`, not a member of
 * this union.
 */
export const HTTP_VERSIONS = [
	{ value: "auto", label: "Auto" },
	{ value: "http1.1", label: "HTTP/1.x" },
	{ value: "http2", label: "HTTP/2" },
] as const;

export type HttpVersion = (typeof HTTP_VERSIONS)[number]["value"];

export const DEFAULT_HTTP_VERSION: HttpVersion = "auto";

const HTTP_VERSION_VALUES: ReadonlySet<string> = new Set(HTTP_VERSIONS.map((v) => v.value));

/**
 * Narrow an unknown value to a {@link HttpVersion}. Here beside the const, not in a consumer,
 * matching `isColorScheme` / `isUiFont` / `isLiveWindow`: one derivation of the value set, so a
 * caller never rebuilds the list and never needs an `as` assertion to get the type.
 */
export function isHttpVersion(value: unknown): value is HttpVersion {
	return typeof value === "string" && HTTP_VERSION_VALUES.has(value);
}
