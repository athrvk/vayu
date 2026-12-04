/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * @brief What an MCP read hands an agent in place of a secret (#1805): a variable flagged `secret`,
 *        an auth credential, a cookie value, the credentials in a proxy URL, and those a saved
 *        request carries in its URL and Params rows (#1837). Withheld unless the user turns on
 *        `revealSecretsToAgents`.
 *
 * Withheld is stated, never silent (the `projectOAuth2Token` precedent): an agent that finds no
 * value and is not told why concludes the data is empty or broken and acts on that. So a withheld
 * variable or cookie carries `valueWithheld: true`, an auth member `<member>Withheld: true`, a
 * credential row (a Postman attribute, a header, a saved request's Params row)
 * `valueWithheld: true`, and a config or proxy URL `credentialsWithheld: true`. A saved request's
 * own `url` has no room for a marker: its userinfo password is dropped and a credential query or
 * fragment value is emptied in place (`api_key=`), as the engine's `redact_url_credentials` does
 * for an export, and its Params row says which.
 *
 * The row projections cover what is *stored*: environments, globals, collections, requests and
 * saved examples as the read tools and `vayu://` resources answer them, the cookie jars, and the
 * config table (`update_engine_config`'s echo included). A write tool's answer echoes the stored
 * row and goes through the same projection: writing does not grant reading.
 *
 * What a run *recorded* (a trace, a report, a sample, a run row, an inbox capture) goes through
 * {@link runOutputShape} instead (#1809). A request that references a secret still sends it, so the
 * record carries the resolved value in whatever encoding it went out in; that value is masked in
 * place with the engine's `<redacted>` marker, the rule the engine applies to a run's config
 * snapshot (#1803), so the record keeps its shape. A credential no stored row holds (an OAuth 2.0
 * token the engine fetched) is masked by where the record says auth wrote it: the trace's `request`
 * node (#1835) or the live `/execute` answer's top level (#1845).
 */

import type { McpSafetyConfig } from "./config.js";
import type { EngineClient } from "./engine-client.js";
import { ENGINE_DOWN_TOKEN, REVEAL_SETTING_TOKEN } from "./remedy.js";
import { withValue } from "./variable-origins.js";

/** The one setting this module reads off a tool context. */
interface RevealContext {
	config: Pick<McpSafetyConfig, "revealSecretsToAgents">;
}

type Projection = (value: unknown) => unknown;

/** The setting's name, which reads the same on both hosts. */
const REVEAL_SETTING_NAME = "Reveal secrets to agents";

/** What a resource carrying variables says about the secret ones. */
export const WITHHELD_VARIABLE_SENTENCE = `A variable flagged \`secret\` comes back with \`valueWithheld: true\` in place of its value unless the user has chosen to ${REVEAL_SETTING_TOKEN}; a request that references it still sends with it, because the engine resolves it.`;

/** What a resource carrying auth blocks says about the credentials in them. */
export const WITHHELD_AUTH_SENTENCE = `An auth credential (a token, password, client secret or key) comes back as \`<member>Withheld: true\` in place of its value, and a credential row in a Postman import's \`postman\` source as \`valueWithheld: true\` on the row, unless the user has chosen to ${REVEAL_SETTING_TOKEN}; a pure {{variable}} reference is shown as written. A block carrying such a marker is refused as \`auth\` by every tool that takes one, because it holds no credential.`;

/** The marker a masked value reads as in run output: the engine's `kRedactedMarker`. */
export const REDACTED_MARKER = "<redacted>";

/**
 * Whether @p value is exactly {@link REDACTED_MARKER}, what a run's record shows in place of a
 * credential: written back into a credential slot (#3553) it would store, or send, the marker as
 * the credential. Whole value only; text that merely contains it is data.
 */
export function isRedactionMarker(value: unknown): boolean {
	return value === REDACTED_MARKER;
}

/** What the run resources say about the secrets a run sent. */
export const WITHHELD_RUN_OUTPUT_SENTENCE = `Unless the user has chosen to ${REVEAL_SETTING_TOKEN}, every secret variable's value and every literal credential a stored collection's or request's auth holds reads \`${REDACTED_MARKER}\` in this result (4 bytes or longer, raw, percent-encoded, JSON- or XML-escaped), and so does the value of a credential-bearing header (\`Authorization\`, \`Proxy-Authorization\`, \`Cookie\`, \`Set-Cookie\`, \`X-Api-Key\`, \`X-Auth-Token\`, \`X-CSRF-Token\`, or one an API-key auth names), in a header map, a header row list (\`headerLines\`, \`requestHeaderLines\`, \`sentHeaderLines\`, a followed redirect's \`redirects[].headerLines\` included) and on a \`rawRequest\` header line, request and response alike. The query value and the headers a request's auth wrote at send time (an OAuth 2.0 token or an API key placed in the URL, whatever its source) read \`${REDACTED_MARKER}\` in the request's \`url\` and \`rawRequest\` request line, and in its header maps and \`rawRequest\` header block; so does the value of a credential-named query parameter (\`api_key\`, \`token\`, \`signature\` and the like, matched on the whole name) in that \`url\` and request line, and in a followed redirect's \`redirects[].url\`, however it came to be there, and in the value of a \`Location\` or \`Content-Location\` header, a pure {{variable}} reference or an empty value being shown as written. A base64 body (\`bodyEncoding: "base64"\`) is searched as the bytes it decodes to, each of those forms matched as UTF-8 and as Latin-1 bytes, and comes back as base64 that still decodes, with \`${REDACTED_MARKER}\` in place of the bytes it matched; its size fields still count the bytes the engine read. Everything else is kept - the shape, the order and the engine's size fields - and the request itself was sent with the real values. If a lookup the masking reads those values from fails, the call answers an error naming it and none of the result.`;

/** What the engine config resource says about proxy URLs. */
export const WITHHELD_CONFIG_SENTENCE = `A URL entry's credentials (\`proxyUrl\`'s user:password) are stripped, with \`credentialsWithheld: true\` on the entry, unless the user has chosen to ${REVEAL_SETTING_TOKEN}.`;

/**
 * How a tool's result marks what it withholds, as {@link withheldPointer} names
 * it: `stored` rows carry a `...Withheld: true` marker, what a run `recorded`
 * reads `<redacted>`, a load run's `preview` has both, and a `url` echo has its
 * credentials emptied in place.
 */
export type WithheldKind = "stored" | "recorded" | "preview" | "url";

const WITHHELD_POINTER_SUBJECT: Record<WithheldKind, string> = {
	stored: "Secret values read as a `...Withheld: true` marker",
	recorded: `Secret values read \`${REDACTED_MARKER}\``,
	preview: `Secret values read \`${REDACTED_MARKER}\` and auth credentials a \`...Withheld: true\` marker`,
	url: "A url's password and credential query values are emptied",
};

/**
 * The one line a tool's description carries about withholding, with its leading space so a call
 * site appends it after a full stop; "" when the session reveals secrets. The rules are stated
 * once, in the server instructions' reveal sentence (`server.ts`), which a session gets exactly
 * when this line is not empty (#2441).
 */
export function withheldPointer(
	config: Pick<McpSafetyConfig, "revealSecretsToAgents">,
	kind: WithheldKind = "stored"
): string {
	if (config.revealSecretsToAgents) return "";
	return ` ${WITHHELD_POINTER_SUBJECT[kind]} unless ${REVEAL_SETTING_NAME} is on; the server instructions give the rules.`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

/** `withhold` as a `callEngine` shape; the identity when the user reveals secrets to agents. */
export function secretsShape(ctx: RevealContext, withhold: Projection): Projection {
	return (value) => (ctx.config.revealSecretsToAgents ? value : withhold(value));
}

// --- Variables ----------------------------------------------------------------

/** `secret` is `=== true`, as `buildVariableOrigins` reads it: anything else is not a secret. */
function withholdVariable(def: unknown): unknown {
	if (!isRecord(def) || def.secret !== true) return def;
	const { value, ...rest } = def;
	return { ...rest, ...withValue(value, true) };
}

function withholdVariableBag(bag: unknown): unknown {
	if (!isRecord(bag)) return bag;
	return Object.fromEntries(
		Object.entries(bag).map(([name, def]) => [name, withholdVariable(def)])
	);
}

// --- Auth ---------------------------------------------------------------------

/**
 * The auth members that hold a credential rather than describe one, across every mode Vayu stores:
 * the engine's `SECRET_AUTH_KEYS` (`engine/src/core/vayu_extensions.cpp`), which blanks the same
 * set when a collection is exported. The renderer's token cache key holds its own copy
 * (`src/services/oauth/credential-params.ts`), held equal by `withhold.conformance.test.ts`.
 */
export const CREDENTIAL_AUTH_MEMBERS: ReadonlySet<string> = new Set([
	"token",
	"password",
	"value",
	"clientSecret",
	"secretKey",
	"accessKey",
	"sessionToken",
	"accessToken",
	"refreshToken",
	"idToken",
	"secret",
	"authKey",
	"consumerSecret",
	"tokenSecret",
	"clientToken",
	"privateKey",
	"code_verifier",
]);

/**
 * The wire names a credential goes by in an OAuth 2.0 extra request parameter row (a Postman
 * block's `tokenRequestParams`, `authRequestParams`, `refreshRequestParams`; a config's
 * `tokenParams`, `authorizationParams`, `refreshParams`), beside the members above: the engine's
 * `SECRET_PARAM_KEYS`, with the renderer's copy as above.
 */
export const CREDENTIAL_PARAM_KEYS: ReadonlySet<string> = new Set([
	"client_secret",
	"client_assertion",
	"code_verifier",
	"refresh_token",
	"access_token",
	"id_token",
	"password",
	"assertion",
]);

const WITHHELD_SUFFIX = "Withheld";

/** The member an auth block carries in place of @p member once it is withheld. */
function withheldMarker(member: string): string {
	return `${member}${WITHHELD_SUFFIX}`;
}

/**
 * Whether @p text is one `{{variable}}` reference and nothing else (the engine's
 * `is_variable_reference`). It names where the secret lives without being it, so it is shown; the
 * variable it names is withheld on its own terms.
 */
function isVariableReference(text: string): boolean {
	const match = /^ *\{\{([^{}]*)\}\} *$/.exec(text);
	return match !== null && match[1].trim() !== "";
}

function holdsCredential(value: unknown): boolean {
	return typeof value === "string" && value !== "" && !isVariableReference(value);
}

function withholdCredentialMembers(block: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [member, value] of Object.entries(block)) {
		if (CREDENTIAL_AUTH_MEMBERS.has(member) && holdsCredential(value)) {
			out[withheldMarker(member)] = true;
		} else {
			out[member] = value;
		}
	}
	return out;
}

function withholdRowValue(row: Record<string, unknown>): Record<string, unknown> {
	const { value, ...rest } = row;
	return { ...rest, ...withValue(value, true) };
}

/**
 * Whether an OAuth 2.0 extra request parameter named @p key carries a credential (the engine's
 * `names_param_credential` in `engine/src/core/vayu_extensions.cpp`, which the renderer's token
 * cache key, `src/services/oauth/credential-params.ts`, also reads). A row can be sent as a header
 * as well as in a body or query, so a credential header's or query parameter's name counts beside
 * the auth members and {@link CREDENTIAL_PARAM_KEYS}.
 */
export function namesCredentialParam(key: unknown): boolean {
	return (
		typeof key === "string" &&
		(CREDENTIAL_AUTH_MEMBERS.has(key) ||
			CREDENTIAL_PARAM_KEYS.has(key) ||
			isSecretParamName(key, undefined))
	);
}

/** `{key, value}` rows, each whose key names a credential with its value withheld. */
function withholdParamRows(rows: unknown): unknown {
	if (!Array.isArray(rows)) return rows;
	return rows.map((row) =>
		isRecord(row) && namesCredentialParam(row.key) && holdsCredential(row.value)
			? withholdRowValue(row)
			: row
	);
}

/** One v2.1 `{key, value, type}` attribute: a credential, or parameter rows to walk. */
function withholdPostmanAttribute(attribute: unknown): unknown {
	if (!isRecord(attribute) || typeof attribute.key !== "string") return attribute;
	if (CREDENTIAL_AUTH_MEMBERS.has(attribute.key)) {
		return holdsCredential(attribute.value) ? withholdRowValue(attribute) : attribute;
	}
	return Array.isArray(attribute.value)
		? { ...attribute, value: withholdParamRows(attribute.value) }
		: attribute;
}

/** One Postman auth type's detail: v2.1's attribute array, or v2.0's `{name: value}` object. */
function withholdPostmanDetail(detail: unknown): unknown {
	if (Array.isArray(detail)) return detail.map(withholdPostmanAttribute);
	if (!isRecord(detail)) return detail;
	return Object.fromEntries(
		Object.entries(withholdCredentialMembers(detail)).map(([name, value]) => [
			name,
			withholdParamRows(value),
		])
	);
}

/**
 * A Postman import's `postman` source (`{type, <type>: detail}`), which keeps the auth as Postman
 * wrote it, raw credentials included (the engine's `redact_postman_auth`).
 */
function withholdPostmanAuth(source: unknown): unknown {
	if (!isRecord(source)) return source;
	return Object.fromEntries(
		Object.entries(source).map(([member, value]) => [
			member,
			member === "type" ? value : withholdPostmanDetail(value),
		])
	);
}

/** The lists of extra request parameter rows an OAuth 2.0 `config` carries (issue #2536). */
const OAUTH2_PARAM_LISTS: readonly string[] = [
	"authorizationParams",
	"tokenParams",
	"refreshParams",
];

/** The members of an extra parameter row that say how it is sent; its `value` is judged by its key. */
const PARAM_ROW_SHAPE_MEMBERS: ReadonlySet<string> = new Set(["key", "enabled", "sendAs"]);

/** Whether @p value holds a credential anywhere it nests: what the engine's `blank_unlisted_value` blanks. */
function holdsCredentialWithin(value: unknown): boolean {
	if (Array.isArray(value)) return value.some(holdsCredentialWithin);
	if (isRecord(value)) return Object.values(value).some(holdsCredentialWithin);
	return holdsCredential(value);
}

/** An extra parameter row's key, when it has a non-empty one. */
function paramRowKey(row: unknown): string | undefined {
	return isRecord(row) && typeof row.key === "string" && row.key !== "" ? row.key : undefined;
}

/**
 * One row of a config's extra parameter list (the engine's `redact_config_param_rows`): `key`,
 * `enabled` and `sendAs` stay; `value` is withheld when the key names a credential, and any other
 * string member is withheld as `<member>Withheld`. A row with no non-empty string key has nothing
 * to judge it by, so one holding a string anywhere is withheld whole, as `{valueWithheld: true}`.
 */
function withholdConfigParamRow(row: unknown): unknown {
	const key = paramRowKey(row);
	if (key === undefined || !isRecord(row)) {
		return holdsCredentialWithin(row) ? { [withheldMarker("value")]: true } : row;
	}
	const credential = namesCredentialParam(key);
	const out: Record<string, unknown> = {};
	for (const [member, value] of Object.entries(row)) {
		const judged = member === "value" ? credential : !PARAM_ROW_SHAPE_MEMBERS.has(member);
		if (judged && holdsCredentialWithin(value)) out[withheldMarker(member)] = true;
		else out[member] = value;
	}
	return out;
}

/** One member of a config: an extra parameter list withheld row by row, or whole when it is not a list. */
function withholdConfigMember(member: string, value: unknown): [string, unknown] {
	if (!OAUTH2_PARAM_LISTS.includes(member)) return [member, value];
	if (Array.isArray(value)) return [member, value.map(withholdConfigParamRow)];
	return holdsCredentialWithin(value) ? [withheldMarker(member), true] : [member, value];
}

/**
 * An auth `config` bag with credential members withheld and extra request parameter lists withheld
 * row by row (the engine's `redact_config_bag`).
 */
function withholdConfig(config: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(withholdCredentialMembers(config)).map(([member, value]) =>
			withholdConfigMember(member, value)
		)
	);
}

/**
 * An auth block with its credentials withheld: flat modes keep theirs at the top level
 * (`bearer.token`, `basic.password`, `apikey.value`), the rest under `config` (OAuth 2.0's
 * `clientSecret`, AWS's key pair, ...), and a Postman import also under `postman` (the engine's
 * `redact_level`).
 */
function withholdAuth(auth: unknown): unknown {
	if (!isRecord(auth)) return auth;
	const outer = withholdCredentialMembers(auth);
	return {
		...outer,
		...(isRecord(outer.config) ? { config: withholdConfig(outer.config) } : {}),
		...("postman" in outer ? { postman: withholdPostmanAuth(outer.postman) } : {}),
	};
}

/**
 * The values @p withheld - a withholding projection of @p original, which
 * keeps every key and array position - holds a marker in place of: `<member>`
 * beside each new `<member>Withheld: true`, `value` beside a row's
 * `valueWithheld: true`. A marker @p original already carried replaced nothing.
 */
function valuesWithheldBy(original: unknown, withheld: unknown): string[] {
	if (Array.isArray(original) && Array.isArray(withheld)) {
		return original.flatMap((item, at) => valuesWithheldBy(item, withheld[at]));
	}
	if (!isRecord(original) || !isRecord(withheld)) return [];
	return Object.entries(withheld).flatMap(([key, value]) => {
		const isNewMarker =
			value === true && key.endsWith(WITHHELD_SUFFIX) && original[key] === undefined;
		if (!isNewMarker) return valuesWithheldBy(original[key], value);
		const replaced = original[key.slice(0, -WITHHELD_SUFFIX.length)];
		return typeof replaced === "string" ? [replaced] : [];
	});
}

/**
 * The literal credentials an auth block holds: every member {@link withholdAuth}
 * withholds (the same set {@link withheldAuthMembers} names on the way back),
 * so an empty value or a lone `{{variable}}` is not one.
 */
export function authCredentialValues(auth: unknown): string[] {
	return valuesWithheldBy(auth, withholdAuth(auth));
}

function memberMarkers(block: Record<string, unknown>): string[] {
	return [...CREDENTIAL_AUTH_MEMBERS]
		.map(withheldMarker)
		.filter((marker) => block[marker] !== undefined);
}

/** `valueWithheld` rows under @p path, through parameter rows nested in an attribute's value. */
function rowMarkers(rows: unknown, path: string): string[] {
	if (!Array.isArray(rows)) return [];
	return rows.flatMap((row) => {
		if (!isRecord(row)) return [];
		const at = `${path}[${String(row.key)}]`;
		const own = row.valueWithheld === undefined ? [] : [`${at}.valueWithheld`];
		return [...own, ...rowMarkers(row.value, at)];
	});
}

/** Every `...Withheld` member of one extra parameter row, named under @p at. */
function paramRowMarkers(row: unknown, at: string): string[] {
	if (!isRecord(row)) return [];
	return Object.keys(row)
		.filter((member) => member.endsWith(WITHHELD_SUFFIX))
		.map((member) => `${at}.${member}`);
}

/**
 * The withheld markers of an auth `config`'s extra parameter lists (issue #2536): a list withheld
 * whole, and each row's marker, the row named by its key or, with none, its position.
 */
function configParamMarkers(config: Record<string, unknown>): string[] {
	return OAUTH2_PARAM_LISTS.flatMap((list) => {
		const path = `config.${list}`;
		const whole = config[withheldMarker(list)] === undefined ? [] : [withheldMarker(path)];
		const rows = config[list];
		if (!Array.isArray(rows)) return whole;
		return [
			...whole,
			...rows.flatMap((row: unknown, at) =>
				paramRowMarkers(row, `${path}[${paramRowKey(row) ?? at}]`)
			),
		];
	});
}

function postmanMarkers(source: unknown): string[] {
	if (!isRecord(source)) return [];
	return Object.entries(source).flatMap(([type, detail]) => {
		if (type === "type") return [];
		const path = `postman.${type}`;
		if (!isRecord(detail)) return rowMarkers(detail, path);
		return [
			...memberMarkers(detail).map((marker) => `${path}.${marker}`),
			...Object.entries(detail).flatMap(([name, value]) =>
				rowMarkers(value, `${path}.${name}`)
			),
		];
	});
}

/**
 * The withheld markers in an auth block an agent passed back: top level,
 * `config` (its extra parameter rows included), and a Postman import's
 * `postman` source. A block read with its
 * credentials withheld and written back would store, or send, no credential
 * in their place.
 */
export function withheldAuthMembers(auth: Record<string, unknown>): string[] {
	return [
		...memberMarkers(auth),
		...(isRecord(auth.config)
			? [...memberMarkers(auth.config), ...configParamMarkers(auth.config)]
			: []),
		...postmanMarkers(auth.postman),
	];
}

// --- Headers ------------------------------------------------------------------

/**
 * The header names that hold a credential whatever their value: a header typed straight into a
 * request is no variable, so the name is the only signal. `app/src/lib/sensitive-headers.ts`'s
 * list, which `electron/` cannot import from `src/`; both are pinned to the engine's by
 * `sensitiveHeaderNames` in `engine/tests/fixtures/log-redaction-conformance.json`
 * (`withhold.conformance.test.ts`).
 */
export const SENSITIVE_HEADER_NAMES: readonly string[] = [
	"authorization",
	"proxy-authorization",
	"cookie",
	"set-cookie",
	"x-api-key",
	"x-auth-token",
	"x-csrf-token",
];

/**
 * The header name an API-key auth declares, whatever its `in` says: the engine's
 * `api_key_header_names` (`engine/src/utils/json.cpp`) reads the key off any `apikey` block, so the
 * two mask the same header. The one sensitive name no list can hold.
 */
function apiKeyHeaderName(auth: unknown): string | undefined {
	if (!isRecord(auth) || auth.mode !== "apikey") return undefined;
	return typeof auth.key === "string" ? foldHeaderName(auth.key) : undefined;
}

/** A header name as the credential rules compare it: trimmed, lower-cased. */
export function foldHeaderName(name: string): string {
	return name.trim().toLowerCase();
}

/**
 * Whether a header named @p name carries a credential in @p value: a name on the shared list or one
 * of @p apiKeyHeaders (lower-cased), and a value holding one. One rule for a stored row, a recorded
 * header map and a wire line.
 */
function isCredentialHeader(
	name: unknown,
	value: unknown,
	apiKeyHeaders: readonly string[]
): boolean {
	if (typeof name !== "string" || !holdsCredential(value)) return false;
	const folded = foldHeaderName(name);
	if (folded === "") return false;
	return SENSITIVE_HEADER_NAMES.includes(folded) || apiKeyHeaders.includes(folded);
}

function isSensitiveHeaderRow(row: unknown, apiKeyHeader: string | undefined): boolean {
	return (
		isRecord(row) && isCredentialHeader(row.key, row.value, apiKeyHeader ? [apiKeyHeader] : [])
	);
}

/** Whether the read of a stored row whose auth is @p auth withholds header row @p row's value. */
export function withholdsHeaderRow(row: unknown, auth: unknown): boolean {
	return isSensitiveHeaderRow(row, apiKeyHeaderName(auth));
}

/**
 * `{key, value, enabled}` header rows with each credential-bearing row's value
 * withheld, disabled rows included: a row switched off is one click from sent.
 * @p auth is the owning request's, for the API-key header; an example has none.
 */
function withholdHeaderRows(headers: unknown, auth: unknown): unknown {
	if (!Array.isArray(headers)) return headers;
	const apiKeyHeader = apiKeyHeaderName(auth);
	return headers.map((row) =>
		isSensitiveHeaderRow(row, apiKeyHeader) ? withholdRowValue(row) : row
	);
}

// --- Request URL and Params --------------------------------------------------

/**
 * The query-parameter and Params-row names that hold a credential whatever their value: the
 * engine's `is_secret_param_name` (`engine/src/core/vayu_extensions.cpp`), the shared secret-field
 * set (`engine/include/vayu/utils/log_redact.hpp`) less `code`, plus `EXTRA_SECRET_PARAM_NAMES`.
 * `code` (`?code=US`) and `key` (a cache or sort key) are data far more often than credentials, so
 * neither is on it; the key an API-key auth places in the query is added per request. Pinned to
 * `sensitiveParamNames` in `engine/tests/fixtures/log-redaction-conformance.json`
 * (`withhold.conformance.test.ts`).
 */
export const SENSITIVE_PARAM_NAMES: readonly string[] = [
	"authorization",
	"proxy-authorization",
	"cookie",
	"set-cookie",
	"www-authenticate",
	"proxy-authenticate",
	"authentication-info",
	"token",
	"access_token",
	"refresh_token",
	"client_secret",
	"password",
	"apikey",
	"x-api-key",
	"x-auth-token",
	"x-csrf-token",
	"passphrase",
	"api_key",
	"id_token",
	"code_verifier",
	"private_key",
	"secret_access_key",
	"secretaccesskey",
	"session_token",
	"api-key",
	"secret",
	"auth_token",
	"signature",
	"sig",
	"x-amz-signature",
	"x-amz-security-token",
	"client_assertion",
	"assertion",
];

const SENSITIVE_PARAM_NAME_SET: ReadonlySet<string> = new Set(SENSITIVE_PARAM_NAMES);

/** ASCII-only fold, the engine's `ascii_lower`: `toLowerCase` would also fold the Kelvin sign into `k`. */
function asciiLower(text: string): string {
	return text.replace(/[A-Z]/g, (char) => char.toLowerCase());
}

/**
 * The query-parameter name an API-key auth placed `in: "query"` sends its key
 * under: the engine's `apikey_names (auth, true)`. As written, not trimmed, as
 * the engine matches it; the header counterpart is {@link apiKeyHeaderName}.
 */
function apiKeyParamName(auth: unknown): string | undefined {
	if (!isRecord(auth) || auth.mode !== "apikey" || auth.in !== "query") return undefined;
	return typeof auth.key === "string" && auth.key !== "" ? auth.key : undefined;
}

/**
 * Whether a parameter named @p name carries a credential: the request's own
 * API-key name, or one on {@link SENSITIVE_PARAM_NAMES}. Whole name, no
 * trimming and no percent-decoding, as the engine matches it.
 */
function isSecretParamName(name: string, apiKeyParam: string | undefined): boolean {
	const folded = asciiLower(name);
	if (apiKeyParam !== undefined && folded === asciiLower(apiKeyParam)) return true;
	return SENSITIVE_PARAM_NAME_SET.has(folded);
}

/**
 * `{key, value, enabled}` Params rows with each credential's value withheld,
 * disabled rows included. @p auth is the owning request's, for the API-key
 * name placed in the query.
 */
function withholdRequestParamRows(params: unknown, auth: unknown): unknown {
	if (!Array.isArray(params)) return params;
	const apiKeyParam = apiKeyParamName(auth);
	return params.map((row) =>
		isRecord(row) &&
		typeof row.key === "string" &&
		isSecretParamName(row.key, apiKeyParam) &&
		holdsCredential(row.value)
			? withholdRowValue(row)
			: row
	);
}

/** `name=value` with the value emptied, or @p pair as written when there is nothing to hide. */
function withholdQueryPair(pair: string, apiKeyParam: string | undefined): string {
	const equals = pair.indexOf("=");
	if (equals === -1 || equals + 1 === pair.length) return pair;
	if (!isSecretParamName(pair.slice(0, equals), apiKeyParam)) return pair;
	if (isVariableReference(pair.slice(equals + 1))) return pair;
	return pair.slice(0, equals + 1);
}

/** A `&`-separated query, or a fragment written as one, with each credential pair emptied. */
function withholdQuery(query: string, apiKeyParam: string | undefined): string {
	return query
		.split("&")
		.map((pair) => withholdQueryPair(pair, apiKeyParam))
		.join("&");
}

/** Where the `://` of @p head sits when it opens with a scheme: nothing in front of it may be a path or a space. */
function schemeEndOf(head: string): number | undefined {
	const schemeEnd = head.indexOf("://");
	return schemeEnd !== -1 && !/[/ \t]/.test(head.slice(0, schemeEnd)) ? schemeEnd : undefined;
}

/**
 * Where the userinfo of a URL's scheme-and-authority-and-path part sits:
 * @p start is its first character and `userinfo` runs up to the `@`. The
 * engine's `drop_userinfo_password` reading: a first segment holding spaces is
 * a path, not an authority, and the userinfo ends at the *last* `@`, so a
 * password containing one is wholly inside it. Undefined when there is none.
 */
function userinfoSpan(head: string): { start: number; userinfo: string } | undefined {
	const schemeEnd = schemeEndOf(head);
	const hasScheme = schemeEnd !== undefined;
	const start = hasScheme ? schemeEnd + 3 : 0;
	const authorityEnd = head.indexOf("/", start);
	const authority = head.slice(start, authorityEnd === -1 ? undefined : authorityEnd);
	const at = authority.lastIndexOf("@");
	if (at === -1 || (!hasScheme && /[ \t]/.test(authority))) return undefined;
	return { start, userinfo: authority.slice(0, at) };
}

/** The user and the password of @p userinfo when the read drops that password, else undefined. */
function withheldPassword(userinfo: string): { user: string; password: string } | undefined {
	const colon = userinfo.indexOf(":");
	if (colon === -1 || colon + 1 === userinfo.length) return undefined;
	const password = userinfo.slice(colon + 1);
	if (isVariableReference(password)) return undefined;
	return { user: userinfo.slice(0, colon), password };
}

/**
 * The scheme-and-authority-and-path part of a URL with the password of its
 * userinfo dropped (`user:pass@host` becomes `user@host`), as
 * {@link userinfoSpan} finds it. Not {@link stripUserinfo}, which removes the
 * user too and takes any `@` in a path for one.
 */
function dropUserinfoPassword(head: string): string {
	const span = userinfoSpan(head);
	const held = span && withheldPassword(span.userinfo);
	if (!span || !held) return head;
	return head.slice(0, span.start) + held.user + head.slice(span.start + span.userinfo.length);
}

/**
 * A URL cut where {@link withholdRequestUrl} cuts it: the fragment at the first
 * `#`, the query at the first `?` before it. Absent parts are undefined, so an
 * empty `?` stays apart from no query at all.
 */
function urlParts(url: string): { head: string; query?: string; fragment?: string } {
	const fragmentAt = url.indexOf("#");
	const beforeFragment = fragmentAt === -1 ? url : url.slice(0, fragmentAt);
	const queryAt = beforeFragment.indexOf("?");
	return {
		head: queryAt === -1 ? beforeFragment : beforeFragment.slice(0, queryAt),
		query: queryAt === -1 ? undefined : beforeFragment.slice(queryAt + 1),
		fragment: fragmentAt === -1 ? undefined : url.slice(fragmentAt + 1),
	};
}

/**
 * A saved request's `url` with its credentials blanked and every other byte kept (the engine's
 * `redact_url_credentials`, which an export applies to the same field): the password of
 * `user:password@host` is dropped (the user name stays) and the value of a credential query or
 * fragment parameter is emptied (`?api_key=S&page=2` becomes `?api_key=&page=2`); a `{{variable}}`
 * standing alone is kept wherever it is. @p auth is the owning request's, for the API-key name
 * placed in the query. Anything but a string passes through.
 */
export function withholdRequestUrl(url: unknown, auth: unknown): unknown {
	return withholdUrlFor(url, apiKeyParamName(auth));
}

/** {@link withholdRequestUrl} for a caller that already holds the API-key query name. */
function withholdUrlFor(url: unknown, apiKeyParam: string | undefined): unknown {
	if (typeof url !== "string") return url;
	const { head, query, fragment } = urlParts(url);
	let out = dropUserinfoPassword(head);
	if (query !== undefined) out += `?${withholdQuery(query, apiKeyParam)}`;
	if (fragment !== undefined) out += `#${withholdQuery(fragment, apiKeyParam)}`;
	return out;
}

/**
 * A credential slot of a saved request's URL that {@link withholdRequestUrl}
 * empties and {@link restoreWithheldRequestUrl} carried forward: the userinfo
 * password, or a named query or fragment pair.
 */
export type KeptUrlSlot = { part: "userinfo" } | { part: "query" | "fragment"; name: string };

/** @p url as {@link restoreWithheldRequestUrl} answers it, with the slots it filled from the stored URL. */
export interface RestoredUrl {
	url: string;
	kept: KeptUrlSlot[];
	/** The slots {@link kept} would have named, left empty because the origin changed. */
	notCarried: KeptUrlSlot[];
}

/** Default ports an explicit `:port` is dropped for, so `https://h:443` and `https://h` are one origin. */
const DEFAULT_PORTS: Readonly<Record<string, string>> = {
	http: "80",
	https: "443",
	ws: "80",
	wss: "443",
};

/** @p text folded to lower case unless it holds a `{{variable}}`, whose name is case-sensitive. */
function foldOriginPart(text: string): string {
	return text.includes("{{") ? text : asciiLower(text);
}

/**
 * @p scheme and @p authority as one comparable origin: userinfo left out, scheme and host folded,
 * the scheme's default port the same as none. What cannot be read as `host[:port]` (a
 * `{{variable}}` port, stray colons) is compared as written; an authority holding a backslash or
 * whitespace is compared whole, userinfo included, because parsers disagree on where its host is,
 * so it matches only an identical spelling.
 */
function foldOrigin(scheme: string, authority: string): string {
	if (/[\\\s]/.test(authority)) return `${scheme}://${authority}`;
	const at = authority.lastIndexOf("@");
	const hostPort = authority.slice(at + 1);
	// A `{{variable}}` in the user may resolve to a `/`, which moves the real host after it: keep the user.
	const user = authority.slice(0, Math.max(at, 0)).split(":")[0] ?? "";
	if (user.includes("{{")) return `${scheme}://${user}@${hostPort}`;
	const folded = foldOriginPart(scheme);
	const parsed = /^(\[[^\]]*\]|[^:[\]]*)(?::(\d*))?$/.exec(hostPort);
	if (!parsed) return `${folded}://${hostPort}`;
	const [, host = "", written = ""] = parsed;
	const port = written.replace(/^0+(?=\d)/, "");
	const explicit = port === "" || port === DEFAULT_PORTS[folded] ? "" : `:${port}`;
	return `${folded}://${foldOriginPart(host)}${explicit}`;
}

/** The origin @p head, a URL's scheme-and-authority-and-path part, addresses; see {@link foldOrigin}. */
function originOf(head: string): string {
	const schemeEnd = schemeEndOf(head);
	const scheme = schemeEnd === undefined ? "" : head.slice(0, schemeEnd);
	const start = schemeEnd !== undefined ? schemeEnd + 3 : head.startsWith("//") ? 2 : 0;
	const authorityEnd = head.indexOf("/", start);
	return foldOrigin(scheme, head.slice(start, authorityEnd === -1 ? undefined : authorityEnd));
}

/**
 * Whether @p incoming addresses another origin (scheme, host or port) than the
 * @p stored URL. A stored value that is no string has none to differ from.
 */
export function originChanged(stored: unknown, incoming: string): boolean {
	if (typeof stored !== "string") return false;
	return originOf(urlParts(stored).head) !== originOf(urlParts(incoming).head);
}

/**
 * The inverse of {@link withholdRequestUrl} for a URL an agent writes back (#3549): @p incoming
 * with each slot the read emptied carried forward from @p stored, so editing one thing in a read
 * URL does not delete the credential the read hid. A slot is carried only while @p incoming still
 * holds it in the read's form (the same user with no `:`, or the same-named pair, counted by
 * occurrence, written `name=`); a slot the caller filled or removed stays as written, which is why
 * a slot cannot be set to literally empty over a stored value. @p auth is the stored row's, the one
 * the read withheld under.
 *
 * A credential belongs to the address it was stored for (#3564): when @p incoming changes the
 * origin, nothing is carried and the slots that would have been come back as `notCarried`, so an
 * agent cannot move a stored credential to a host of its choosing.
 */
export function restoreWithheldRequestUrl(
	stored: unknown,
	incoming: string,
	auth: unknown
): RestoredUrl {
	if (typeof stored !== "string") {
		return { url: incoming, kept: [], notCarried: [] };
	}
	const carried = carryWithheldSlots(stored, incoming, apiKeyParamName(auth));
	if (!originChanged(stored, incoming)) {
		return { ...carried, notCarried: [] };
	}
	return { url: incoming, kept: [], notCarried: carried.kept };
}

/** @p incoming with every withheld slot of @p stored it still holds in the read's form filled in. */
function carryWithheldSlots(
	stored: string,
	incoming: string,
	apiKeyParam: string | undefined
): { url: string; kept: KeptUrlSlot[] } {
	const from = urlParts(stored);
	const to = urlParts(incoming);
	const kept: KeptUrlSlot[] = [];
	const head = restorePassword(from.head, to.head);
	if (head !== undefined) kept.push({ part: "userinfo" });
	let url = head ?? to.head;
	if (to.query !== undefined) {
		const query = restoreQuery(from.query, to.query, apiKeyParam);
		kept.push(...query.kept.map((name) => ({ part: "query" as const, name })));
		url += `?${query.text}`;
	}
	if (to.fragment !== undefined) {
		const fragment = restoreQuery(from.fragment, to.fragment, apiKeyParam);
		kept.push(...fragment.kept.map((name) => ({ part: "fragment" as const, name })));
		url += `#${fragment.text}`;
	}
	return { url, kept };
}

/** @p head with @p storedHead's withheld password put back after the same user, or undefined when none is. */
function restorePassword(storedHead: string, head: string): string | undefined {
	const storedSpan = userinfoSpan(storedHead);
	const held = storedSpan && withheldPassword(storedSpan.userinfo);
	const span = userinfoSpan(head);
	if (!held || !span || span.userinfo !== held.user) return undefined;
	const at = span.start + span.userinfo.length;
	return `${head.slice(0, at)}:${held.password}${head.slice(at)}`;
}

/** A query pair's name: everything before its first `=`, or the whole pair. */
function pairName(pair: string): string {
	const equals = pair.indexOf("=");
	return equals === -1 ? pair : pair.slice(0, equals);
}

/**
 * The credential slot of @p url that holds {@link isRedactionMarker}, named for
 * an error message, or undefined: the slots {@link withholdRequestUrl} empties
 * (the userinfo password, a credential query or fragment pair), judged under
 * the same @p auth.
 */
export function redactedUrlSlot(url: string, auth: unknown): string | undefined {
	const apiKeyParam = apiKeyParamName(auth);
	const { head, query, fragment } = urlParts(url);
	const span = userinfoSpan(head);
	const held = span && withheldPassword(span.userinfo);
	if (held && isRedactionMarker(held.password)) return "userinfo password";
	const pairs = [query, fragment].flatMap((part) => (part === undefined ? [] : part.split("&")));
	const pair = pairs.find((candidate) => {
		const name = pairName(candidate);
		return (
			isRedactionMarker(candidate.slice(name.length + 1)) &&
			isSecretParamName(name, apiKeyParam)
		);
	});
	return pair === undefined ? undefined : `"${pairName(pair)}" parameter`;
}

/**
 * Per pair name, by occurrence, the value {@link withholdQueryPair} empties
 * from @p query, or undefined for an occurrence it leaves as written.
 */
function withheldPairValues(
	query: string,
	apiKeyParam: string | undefined
): Map<string, (string | undefined)[]> {
	const held = new Map<string, (string | undefined)[]>();
	for (const pair of query.split("&")) {
		const name = pairName(pair);
		const values = held.get(name) ?? [];
		const emptied = withholdQueryPair(pair, apiKeyParam) !== pair;
		values.push(emptied ? pair.slice(name.length + 1) : undefined);
		held.set(name, values);
	}
	return held;
}

/** @p query with each pair still written `name=` given the value @p storedQuery's same occurrence had withheld. */
function restoreQuery(
	storedQuery: string | undefined,
	query: string,
	apiKeyParam: string | undefined
): { text: string; kept: string[] } {
	if (storedQuery === undefined) return { text: query, kept: [] };
	const held = withheldPairValues(storedQuery, apiKeyParam);
	const seen = new Map<string, number>();
	const kept: string[] = [];
	const pairs = query.split("&").map((pair) => {
		const name = pairName(pair);
		const occurrence = seen.get(name) ?? 0;
		seen.set(name, occurrence + 1);
		const value = held.get(name)?.[occurrence];
		if (value === undefined || pair !== `${name}=`) return pair;
		kept.push(name);
		return pair + value;
	});
	return { text: pairs.join("&"), kept };
}

// --- Rows ---------------------------------------------------------------------

/**
 * One stored row (an environment, the globals, a collection, a saved request or an example) with
 * its `variables`, `auth`, credential-bearing `headers`, and a request's credential-bearing `url`
 * and `params` withheld; every other field passes through.
 */
export function withholdRowSecrets(row: unknown): unknown {
	if (!isRecord(row)) return row;
	return {
		...row,
		...("variables" in row ? { variables: withholdVariableBag(row.variables) } : {}),
		...("auth" in row ? { auth: withholdAuth(row.auth) } : {}),
		...("headers" in row ? { headers: withholdHeaderRows(row.headers, row.auth) } : {}),
		...("url" in row ? { url: withholdRequestUrl(row.url, row.auth) } : {}),
		...("params" in row ? { params: withholdRequestParamRows(row.params, row.auth) } : {}),
	};
}

/** {@link withholdRowSecrets} over a list; a non-list answer passes through untouched. */
export function withholdRowListSecrets(list: unknown): unknown {
	return Array.isArray(list) ? list.map(withholdRowSecrets) : list;
}

/**
 * `POST /reorder`'s answer - `{collections, requests}`, the whole rows a move
 * renumbered - with each list withheld as the read of its rows is.
 */
export function withholdReorderRows(answer: unknown): unknown {
	if (!isRecord(answer)) return answer;
	return {
		...answer,
		...("collections" in answer
			? { collections: withholdRowListSecrets(answer.collections) }
			: {}),
		...("requests" in answer ? { requests: withholdRowListSecrets(answer.requests) } : {}),
	};
}

// --- Cookies ------------------------------------------------------------------

/** One cookie, as a paged `GET /cookies` row carries it, with its value withheld. */
export function withholdCookieValue(cookie: unknown): unknown {
	if (!isRecord(cookie) || !("value" in cookie)) return cookie;
	const { value, ...rest } = cookie;
	return { ...rest, ...withValue(value, true) };
}

// --- Engine config ------------------------------------------------------------

/**
 * A config key whose value is a URL - the engine logger's rule for a field
 * named `...url` / `...Url`. Today `proxyUrl` and `proxySystemUrl`, which curl
 * reads as `scheme://user:password@host:port`.
 */
const URL_CONFIG_KEY = /url$/i;

/**
 * Everything after an optional scheme up to the *last* `@`: the userinfo.
 * Greedy, so a password holding an unencoded `@` or `/` leaves nothing behind;
 * a value it over-strips loses part of a host, which is the safe failure.
 */
const URL_USERINFO = /^([a-z][a-z0-9+.-]*:\/\/)?.*@/is;

/** `value` without its userinfo, or null when it carries none. */
function stripUserinfo(value: unknown): string | null {
	if (typeof value !== "string" || !URL_USERINFO.test(value)) return null;
	return value.replace(URL_USERINFO, "$1");
}

function withholdEntryCredentials(entry: unknown): unknown {
	if (!isRecord(entry) || typeof entry.key !== "string" || !URL_CONFIG_KEY.test(entry.key)) {
		return entry;
	}
	const stripped = stripUserinfo(entry.value);
	if (stripped === null) return entry;
	return { ...entry, value: stripped, credentialsWithheld: true };
}

/**
 * The config table (`GET /config`, and `POST /config`'s answer, which is the
 * same `entries` array) with the credentials in a URL entry withheld. The host
 * stays: which proxy is configured is what an agent diagnosing a network
 * failure needs, and the password is not.
 */
export function withholdConfigCredentials(answer: unknown): unknown {
	if (!isRecord(answer) || !Array.isArray(answer.entries)) return answer;
	return { ...answer, entries: answer.entries.map(withholdEntryCredentials) };
}

/** Whether @p key names a config entry whose userinfo {@link withholdConfigCredentials} strips. */
export function isUrlConfigKey(key: string): boolean {
	return URL_CONFIG_KEY.test(key);
}

/**
 * The inverse of {@link withholdConfigCredentials} for a batch an agent writes (#3549): a URL entry
 * written exactly as the read showed it (the stored value without its userinfo) is written as the
 * stored value, so the credentials stay. Any other value is written as given: a different address
 * is a different proxy and the old credentials do not follow it. @p current is the `GET /config`
 * answer; `kept` names the keys carried.
 */
export function restoreConfigCredentials(
	entries: Record<string, string>,
	current: unknown
): { entries: Record<string, string>; kept: string[] } {
	const storedEntries =
		isRecord(current) && Array.isArray(current.entries) ? current.entries : [];
	const kept: string[] = [];
	const restored = { ...entries };
	for (const [key, value] of Object.entries(entries)) {
		if (!isUrlConfigKey(key)) continue;
		const stored: unknown = storedEntries.find((entry) => isRecord(entry) && entry.key === key);
		const storedValue = isRecord(stored) ? stored.value : undefined;
		if (typeof storedValue !== "string" || stripUserinfo(storedValue) !== value) continue;
		restored[key] = storedValue;
		kept.push(key);
	}
	return { entries: restored, kept };
}

/**
 * A connection diagnosis (`POST /diagnostics/connection`) with any credentials in `proxy.url`
 * withheld. The engine strips them first (#3258), so this finds nothing today; it is the backstop
 * against a regression there. Not behind {@link secretsShape}: revealing secrets does not apply to
 * a URL the engine never reports with them.
 */
export function withholdDiagnoseCredentials(answer: unknown): unknown {
	if (!isRecord(answer) || !isRecord(answer.proxy)) return answer;
	const stripped = stripUserinfo(answer.proxy.url);
	if (stripped === null) return answer;
	return { ...answer, proxy: { ...answer.proxy, url: stripped, credentialsWithheld: true } };
}

// --- Spec diff ----------------------------------------------------------------

/**
 * The rows of a `rows_value` display (`engine/src/core/spec_diff.cpp`):
 * `N: key=value, key=value`, each name before its first `=`.
 */
const DISPLAY_ROW = /(?:^\d+: |, )([^=,]+)=([^,]*)/g;

/**
 * Whether a `headers` display holds a credential row: a name on the shared
 * list or @p apiKeyHeader, the one the owning request's API-key auth sends its
 * key under (#1842), with a value.
 */
function displaysCredentialHeader(display: unknown, apiKeyHeader: string | undefined): boolean {
	if (typeof display !== "string") return false;
	const apiKeyHeaders = apiKeyHeader ? [apiKeyHeader] : [];
	return [...display.matchAll(DISPLAY_ROW)].some(([, name, value]) =>
		isCredentialHeader(name, value, apiKeyHeaders)
	);
}

/**
 * Whether a `params` display names a credential parameter with a value:
 * @p apiKeyParam, the name the owning request's API-key auth places in the
 * query, or one on {@link SENSITIVE_PARAM_NAMES}.
 */
function displaysCredentialParam(display: unknown, apiKeyParam: string | undefined): boolean {
	if (typeof display !== "string") return false;
	return [...display.matchAll(DISPLAY_ROW)].some(
		([, name, value]) => isSecretParamName(name, apiKeyParam) && holdsCredential(value)
	);
}

/**
 * Whether a `url` display could carry a credential: one {@link withholdRequestUrl} would change, or
 * one the engine's 120-unit cut ended before the authority did (`https://u:pas...`), where no `@`
 * is left for it to find and what remains is a prefix of the password.
 */
function displaysCredentialUrl(display: unknown, apiKeyParam: string | undefined): boolean {
	if (typeof display !== "string") return false;
	if (withholdUrlFor(display, apiKeyParam) !== display) return true;
	if (!display.endsWith("\u2026")) return false;
	const schemeEnd = display.indexOf("://");
	const afterScheme = schemeEnd === -1 ? display : display.slice(schemeEnd + 3);
	return !/[/?#]/.test(afterScheme);
}

/**
 * The `diff_spec` fields whose current side can show a stored credential, and
 * the test for each. Every test needs the owning request's API-key name, which
 * the engine's display line does not carry.
 */
const CREDENTIAL_DISPLAY_TESTS: ReadonlyMap<
	string,
	(display: unknown, auth: EntryAuth) => boolean
> = new Map([
	["headers", (display, auth) => displaysCredentialHeader(display, auth.apiKeyHeader)],
	["params", (display, auth) => displaysCredentialParam(display, auth.apiKeyParam)],
	["url", (display, auth) => displaysCredentialUrl(display, auth.apiKeyParam)],
]);

/**
 * The stored `auth` of each request a `diff_spec` entry names, by request id.
 * A request absent from it could not be read.
 */
export type StoredAuthByRequest = ReadonlyMap<string, unknown>;

/**
 * The ids of the requests whose stored `auth` {@link withholdSpecDiffChanges}
 * needs: those with a `headers`, `url` or `params` change, whose API-key name
 * the engine's display line does not carry.
 */
export function specDiffRequestsToRead(changed: unknown): string[] {
	if (!Array.isArray(changed)) return [];
	const ids = changed.flatMap((entry) =>
		isRecord(entry) && typeof entry.requestId === "string" && hasJudgedField(entry)
			? [entry.requestId]
			: []
	);
	return [...new Set(ids)];
}

function hasJudgedField(entry: Record<string, unknown>): boolean {
	return (
		Array.isArray(entry.fields) &&
		entry.fields.some(
			(field) =>
				isRecord(field) &&
				typeof field.field === "string" &&
				CREDENTIAL_DISPLAY_TESTS.has(field.field)
		)
	);
}

/** What a changed entry's fields are judged against: its request's API-key names, or that they are unknown. */
interface EntryAuth {
	readable: boolean;
	apiKeyParam: string | undefined;
	apiKeyHeader: string | undefined;
}

function entryAuth(entry: Record<string, unknown>, storedAuth: StoredAuthByRequest): EntryAuth {
	const id = entry.requestId;
	if (typeof id !== "string" || !storedAuth.has(id)) {
		return { readable: false, apiKeyParam: undefined, apiKeyHeader: undefined };
	}
	const stored = storedAuth.get(id);
	return {
		readable: true,
		apiKeyParam: apiKeyParamName(stored),
		apiKeyHeader: apiKeyHeaderName(stored),
	};
}

/**
 * Whether @p field's current side must go. A `headers`, `url` or `params`
 * display of a request whose auth is unknown is withheld whenever it says
 * anything, since a custom API-key name could be in it (#1840, #1842).
 */
function withholdsCurrent(field: Record<string, unknown>, name: string, auth: EntryAuth): boolean {
	const credentialTest = CREDENTIAL_DISPLAY_TESTS.get(name);
	if (!credentialTest) return false;
	if (!auth.readable) return typeof field.current === "string" && field.current !== "";
	return credentialTest(field.current, auth);
}

function withholdChangedField(field: unknown, auth: EntryAuth): unknown {
	if (!isRecord(field) || typeof field.field !== "string") return field;
	if (!withholdsCurrent(field, field.field, auth)) return field;
	const { current: _current, ...rest } = field;
	return { ...rest, currentWithheld: true };
}

function withholdChangedFields(entry: unknown, storedAuth: StoredAuthByRequest): unknown {
	if (!isRecord(entry) || !Array.isArray(entry.fields)) return entry;
	const auth = entryAuth(entry, storedAuth);
	return { ...entry, fields: entry.fields.map((field) => withholdChangedField(field, auth)) };
}

/**
 * `diff_spec`'s changed entries with each `headers`, `url` or `params` change whose current side
 * (the stored request's value, as a display line) could carry a credential withheld whole. The line
 * is the engine's lossy rendering (rows joined with `, `, cut at 120 characters), so a value cannot
 * be masked inside it: a `Digest` header's later parameters would read as rows of their own, and a
 * cut password would pass for a host.
 *
 * @p storedAuth is read by the caller ({@link specDiffRequestsToRead} names what to read) so this
 * stays synchronous. A change of a request it does not hold is withheld, not passed: its API-key
 * name is unknown, and a credential under it would read as an ordinary row.
 */
export function withholdSpecDiffChanges(
	changed: unknown,
	storedAuth: StoredAuthByRequest
): unknown {
	if (!Array.isArray(changed)) return changed;
	return changed.map((entry) => withholdChangedFields(entry, storedAuth));
}

// --- Run output ---------------------------------------------------------------

/**
 * A secret shorter than this many bytes is not masked (the engine's `kMinMaskedSecretLength`): two
 * or three characters recur in ordinary URL and body text, so masking them would shred the record
 * and withhold nothing a guess could not recover.
 */
const MIN_MASKED_SECRET_BYTES = 4;

const utf8 = new TextEncoder();

function percentByte(byte: number): string {
	return `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
}

/** RFC 3986's unreserved set, the one `url_encode` leaves as written. */
function isUnreservedByte(byte: number): boolean {
	return (
		(byte >= 0x41 && byte <= 0x5a) ||
		(byte >= 0x61 && byte <= 0x7a) ||
		(byte >= 0x30 && byte <= 0x39) ||
		byte === 0x2d ||
		byte === 0x5f ||
		byte === 0x2e ||
		byte === 0x7e
	);
}

/** The engine's `vayu::utils::url_encode`: every byte outside the unreserved set as `%XX`. */
function urlEncode(text: string): string {
	let out = "";
	for (const byte of utf8.encode(text)) {
		out += isUnreservedByte(byte) ? String.fromCharCode(byte) : percentByte(byte);
	}
	return out;
}

/** Postman's query value set: the C0 controls, DEL and above, space `"` `#` `'` `<` `>` and `&`. */
const QUERY_VALUE_ASCII: ReadonlySet<number> = new Set(
	[...` "#'<>&`].map((char) => char.charCodeAt(0))
);

/** A key encodes `=` as well; a value cannot split a pair, because a parser splits on the first `=`. */
const QUERY_KEY_ASCII: ReadonlySet<number> = new Set([...QUERY_VALUE_ASCII, "=".charCodeAt(0)]);

const asciiSet = (chars: string): ReadonlySet<number> =>
	new Set([...chars].map((char) => char.charCodeAt(0)));

/** Postman's `FRAGMENT_ENCODE_SET`: the C0 controls, DEL and above, space `"` `<` `>` and a backtick. */
const FRAGMENT_ASCII = asciiSet(' "<>`');

/** `PATH_ENCODE_SET`: the fragment set plus `#`, `?`, `{` and `}`. */
const PATH_ASCII = asciiSet(' "<>`#?{}');

/** `USERINFO_ENCODE_SET`: the path set plus `/ : ; = @ [ \ ] ^ |`. */
const USERINFO_ASCII = asciiSet(' "<>`#?{}/:;=@[\\]^|');

function percentEncode(text: string, ascii: ReadonlySet<number>): string {
	let out = "";
	for (const byte of utf8.encode(text)) {
		out +=
			byte < 0x20 || byte > 0x7e || ascii.has(byte)
				? percentByte(byte)
				: String.fromCharCode(byte);
	}
	return out;
}

/** Where a whole `{{...}}` token starting at @p at ends, or -1: the engine's `template_token_end`. */
function tokenEnd(text: string, at: number): number {
	if (!text.startsWith("{{", at)) return -1;
	for (let scan = at + 2; scan < text.length; scan++) {
		if (text[scan] === "{") return -1;
		if (text[scan] === "}") return text.startsWith("}}", scan) ? scan + 2 : -1;
	}
	return -1;
}

function encodeOutsideTokens(text: string, ascii: ReadonlySet<number>): string {
	let out = "";
	let plain = 0;
	for (let at = 0; at < text.length;) {
		const end = tokenEnd(text, at);
		if (end === -1) {
			at++;
			continue;
		}
		out += percentEncode(text.slice(plain, at), ascii) + text.slice(at, end);
		plain = at = end;
	}
	return out + percentEncode(text.slice(plain), ascii);
}

/**
 * The engine's `encode_query_component (text, QueryPart::Value)`, which a composed query value goes
 * through: Postman's set, a whole `{{...}}` token kept. The renderer holds the same rule
 * (`src/modules/request-builder/utils/query-encoding.ts`), which `electron/` cannot import; both
 * are pinned to `engine/tests/fixtures/query-encoding-conformance.json`.
 */
export function encodeQueryValue(text: string): string {
	return encodeOutsideTokens(text, QUERY_VALUE_ASCII);
}

/** {@link encodeQueryValue} for `QueryPart::Key`, the form of a name auth appended (#1835). */
export function encodeQueryKey(text: string): string {
	return encodeOutsideTokens(text, QUERY_KEY_ASCII);
}

/** The engine's `encode_path_variable_value`: what a value written into a URL's path is. */
export function encodePathValue(text: string): string {
	return encodeOutsideTokens(text, PATH_ASCII);
}

/** The engine's `encode_outside_tokens (text, in_postman_fragment_encode_set)`. */
export function encodeFragmentValue(text: string): string {
	return encodeOutsideTokens(text, FRAGMENT_ASCII);
}

/** The engine's `encode_outside_tokens (text, in_postman_userinfo_encode_set)`: a password, after the user's own colon. */
export function encodeUserinfoValue(text: string): string {
	return encodeOutsideTokens(text, USERINFO_ASCII);
}

/** Where the first `:` outside a whole `{{...}}` token sits in @p text, or -1: the engine's `Scanner::find`. */
function colonOutsideTokens(text: string): number {
	for (let at = 0; at < text.length;) {
		const end = tokenEnd(text, at);
		if (end !== -1) at = end;
		else if (text[at] === ":") return at;
		else at++;
	}
	return -1;
}

/** The engine's `encode_userinfo_as_postman`: split at the first colon, each side encoded, the colon kept. */
export function encodeUserinfo(text: string): string {
	const colon = colonOutsideTokens(text);
	if (colon === -1) return encodeUserinfoValue(text);
	return `${encodeUserinfoValue(text.slice(0, colon))}:${encodeUserinfoValue(text.slice(colon + 1))}`;
}

/**
 * The engine's `escape_json_string_content`: only what JSON forbids raw is
 * rewritten, so `pa"ss` reads `pa\"ss` inside a JSON body's text. A JSON
 * string literal without its quotes is the same bytes, lowercase `\u00xx`
 * included.
 */
function escapeJsonStringContent(text: string): string {
	return JSON.stringify(text).slice(1, -1);
}

/**
 * The engine's `escape_xml_content`: `&`, `<` and `>` always, and a quote only
 * when it is @p quote, the delimiter of the attribute the value sits in (`""`
 * in character data).
 */
function escapeXmlContent(text: string, quote: "" | '"' | "'"): string {
	let out = "";
	for (const char of text) {
		if (char === "&") out += "&amp;";
		else if (char === "<") out += "&lt;";
		else if (char === ">") out += "&gt;";
		else if (char === '"' && quote === '"') out += "&quot;";
		else if (char === "'" && quote === "'") out += "&apos;";
		else out += char;
	}
	return out;
}

/**
 * Each secret value as a run's record can hold it: raw, `url_encode`'d, query-encoded, written as a
 * URL's path, fragment and user info are (the sets `encode_url_as_postman` uses, which leave
 * `/ @ & : + '` raw where the query and strict forms escape them), JSON-escaped, and XML-escaped in
 * character data and in each attribute delimiter. Longest first, so a secret containing another is
 * masked whole rather than around the shorter one. The engine's `masked_secret_forms`, form for
 * form.
 */
export function secretForms(values: readonly string[]): string[] {
	const forms = new Set<string>();
	for (const value of values) {
		if (utf8.encode(value).length < MIN_MASKED_SECRET_BYTES) continue;
		forms.add(value);
		forms.add(urlEncode(value));
		forms.add(encodeQueryValue(value));
		forms.add(encodePathValue(value));
		forms.add(encodeFragmentValue(value));
		forms.add(encodeUserinfo(value));
		forms.add(encodeUserinfoValue(value));
		forms.add(escapeJsonStringContent(value));
		for (const quote of ["", '"', "'"] as const) forms.add(escapeXmlContent(value, quote));
	}
	const bytes = (form: string) => utf8.encode(form).length;
	return [...forms].sort((a, b) => bytes(b) - bytes(a) || (a < b ? -1 : a > b ? 1 : 0));
}

/** What masks one run's output: the secret forms, and the API-key header names beside the list. */
export interface RunOutputRule {
	forms: readonly string[];
	/**
	 * The secret values as written, which {@link withholdEventFragments} takes its fragments from;
	 * left out, a stream row is masked by whole values and spans only.
	 */
	values?: readonly string[];
	apiKeyHeaders: readonly string[];
	/**
	 * Query names auth wrote into the enclosing record, handed to a nested record with no
	 * `authQueryParam` of its own (a redirect hop's `url`, #2949); left out where there is no
	 * enclosing record.
	 */
	authQueryNames?: readonly string[];
}

/** @p text with every occurrence of each form replaced, longest form first - the engine's `mask_secret_values`. */
function maskSecretForms(text: string, forms: readonly string[]): string {
	return forms.reduce((masked, form) => masked.split(form).join(REDACTED_MARKER), text);
}

/** Length of the longest tail of @p text that is a non-empty prefix of a form; 0 if none. */
function secretPrefixTailLength(text: string, forms: readonly string[]): number {
	const longestForm = forms.reduce((longest, form) => Math.max(longest, form.length), 0);
	for (let length = Math.min(text.length, longestForm); length > 0; length--) {
		const tail = text.slice(text.length - length);
		if (forms.some((form) => form.startsWith(tail))) return length;
	}
	return 0;
}

/** What @p text shows once every {@link REDACTED_MARKER} is taken out. */
const unmaskedLength = (text: string): number => text.split(REDACTED_MARKER).join("").length;

/**
 * @p text with every form masked whole, then the tail a form's prefix remains in masked too: the
 * engine's `maxTraceBodyBytes` cut runs before any mask, so a secret it went through leaves a
 * prefix of itself at the end that no whole-value match finds (#4142). One character is enough, so
 * an ordinary character equal to a form's first one is masked as well, the price of never showing
 * part of a secret. Only for text the engine marked cut; an uncut one keeps its last character.
 *
 * The renderer's `createSecretMasker().applyCut` (`src/services/codegen/prepare.ts`) by the same
 * rule, a second copy because `electron/` cannot import `src/`; `withhold.cut.test.ts` holds
 * the two equal. The tail is found after the whole-value pass and on the raw text, and the
 * result showing fewer characters is kept: a form that is a prefix of a longer one hides the
 * longer one's tail from the first, and a form straddling another hides it from the second. A text
 * ending in a whole value always has that value as its raw tail, so the first result's trailing
 * `<redacted>` is never kept with a form's prefix (`>`) masked inside it.
 */
function maskCutSecretForms(text: string, forms: readonly string[]): string {
	const whole = maskSecretForms(text, forms);
	const wholeTail = secretPrefixTailLength(whole, forms);
	const wholeFirst =
		wholeTail > 0 ? whole.slice(0, whole.length - wholeTail) + REDACTED_MARKER : whole;
	const rawTail = secretPrefixTailLength(text, forms);
	if (rawTail === 0) return wholeFirst;
	const tailFirst =
		maskSecretForms(text.slice(0, text.length - rawTail), forms) + REDACTED_MARKER;
	return unmaskedLength(tailFirst) < unmaskedLength(wholeFirst) ? tailFirst : wholeFirst;
}

/** The blank line between a wire frame's header block and its body. */
export const HEADER_BODY_SEPARATOR = "\r\n\r\n";

/** One `name: value` line of a header block, its line ending left outside the match. */
const WIRE_HEADER_LINE = /^([^:\r\n]+):([ \t]*)([^\r\n]*)(?=\r?$)/gm;

/**
 * A `rawRequest` wire frame with each credential header line's value masked. Only the header block
 * (everything before the first blank line, the split `cap_node_raw_request` makes) is read, so a
 * body line reading `Cookie: x` is the body's, and the request line has no name to match.
 */
function withholdWireHeaders(frame: string, apiKeyHeaders: readonly string[]): string {
	const end = frame.indexOf(HEADER_BODY_SEPARATOR);
	const head = end === -1 ? frame : frame.slice(0, end);
	const masked = head.replace(WIRE_HEADER_LINE, (line, name: string, gap: string, value) =>
		isCredentialHeader(name, value, apiKeyHeaders) ? `${name}:${gap}${REDACTED_MARKER}` : line
	);
	return end === -1 ? masked : masked + frame.slice(end);
}

/** The header names whose value is a URL the server named, the engine's `is_url_valued_header` (#4052). */
const URL_VALUED_HEADERS: readonly string[] = ["location", "content-location"];

/**
 * A header's value as a recorded header set shows it: withheld whole when the header carries a
 * credential, and for a `Location` or `Content-Location` (a redirect that echoes the query would
 * otherwise show what the hop's own `url` withholds) the URL masked as {@link maskRunUrl} does.
 * Anything else, and a value that is not a string, is kept.
 */
function withholdHeaderValue(name: unknown, value: unknown, here: RecordMasking): unknown {
	if (isCredentialHeader(name, value, here.apiKeyHeaders)) return REDACTED_MARKER;
	const isUrlValued =
		typeof name === "string" && URL_VALUED_HEADERS.includes(foldHeaderName(name));
	return isUrlValued && typeof value === "string"
		? maskLocationUrl(value, here.authQueryNames)
		: value;
}

/**
 * A recorded header set - the `{name: value}` map every trace, sample and
 * capture carries, or `{key, value}` / `{name, value}` rows - with each
 * header's value masked by {@link withholdHeaderValue}. Anything else passes
 * through.
 */
function withholdHeaderSet(headers: unknown, here: RecordMasking): unknown {
	if (Array.isArray(headers)) {
		return headers.map((row) => {
			if (!isRecord(row)) return row;
			const value = withholdHeaderValue(row.key ?? row.name, row.value, here);
			return value === row.value ? row : { ...row, value };
		});
	}
	if (!isRecord(headers)) return headers;
	return Object.fromEntries(
		Object.entries(headers).map(([name, value]) => [
			name,
			withholdHeaderValue(name, value, here),
		])
	);
}

/**
 * A member holding a header set: `headers`, a trace's `sentHeaders`, a response's `requestHeaders`,
 * or one of the `{name, value}` line lists the folded maps beside them lose a repeat to: a
 * response's `headerLines` (each `Set-Cookie` as received), an exchange's `requestHeaderLines` and
 * a trace's `sentHeaderLines` (issue #2466, a repeated `Authorization` or `Cookie` line as sent).
 * Written `headerLines$`, not `^headerLines$`, so the request-side lists are masked by the same
 * rule and a future `...HeaderLines` member is masked rather than leaked. A redirect hop's
 * `headerLines` (`redirects[]`, #2461) is the same member and masked by recursion, and its `url`
 * (#2949) as the record's own `url` is.
 */
const HEADER_SET_MEMBER = /headers$|headerLines$/i;

/**
 * The name of the credential @p pair carries, or undefined: one of @p authNames
 * as written (a name holding an `=` included) or a name by which
 * {@link isSecretParamName} says it holds a credential.
 */
function credentialNameOf(pair: string, authNames: readonly string[]): string | undefined {
	const written = authNames.find((name) => pair.startsWith(`${name}=`));
	if (written !== undefined) return written;
	const equals = pair.indexOf("=");
	if (equals === -1) return undefined;
	const name = pair.slice(0, equals);
	return isSecretParamName(name, undefined) ? name : undefined;
}

/**
 * @p query with the value of each credential pair masked: the names in
 * @p authNames (the parameter auth wrote) and {@link SENSITIVE_PARAM_NAMES}. An
 * empty value or a lone `{{variable}}` is kept; names are whole, so `api_key`
 * leaves `api_key2` alone.
 */
function maskQueryPairs(query: string, authNames: readonly string[]): string {
	return query
		.split("&")
		.map((pair) => {
			const name = credentialNameOf(pair, authNames);
			if (name === undefined) return pair;
			const value = pair.slice(name.length + 1);
			return value === "" || isVariableReference(value) ? pair : `${name}=${REDACTED_MARKER}`;
		})
		.join("&");
}

/**
 * @p url with the value of each credential query pair masked (the names in @p authNames and
 * {@link SENSITIVE_PARAM_NAMES}), so a credential typed into the saved URL reads as one a stored
 * row withholds. The query is what sits between the first `?` and the first `#`, as the engine's
 * `append_query_param` reads it; a request body is never a URL.
 */
function maskUrlQuery(url: string, authNames: readonly string[]): string {
	const queryAt = url.indexOf("?");
	if (queryAt === -1) return url;
	const fragmentAt = url.indexOf("#");
	if (fragmentAt !== -1 && fragmentAt < queryAt) return url;
	const end = fragmentAt === -1 ? url.length : fragmentAt;
	const query = maskQueryPairs(url.slice(queryAt + 1, end), authNames);
	return `${url.slice(0, queryAt + 1)}${query}${url.slice(end)}`;
}

/**
 * A `Location` or `Content-Location` value masked as {@link maskRunUrl} masks a URL, and its
 * fragment too: an implicit-grant redirect returns `#access_token=...`, and the engine's
 * `redact_url_credentials` reads a fragment as a query. A record's own `url` members keep
 * {@link maskRunUrl}'s query-only reading.
 */
function maskLocationUrl(url: string, authNames: readonly string[]): string {
	const masked = maskRunUrl(url, authNames);
	const fragmentAt = masked.indexOf("#");
	if (fragmentAt === -1) return masked;
	return `${masked.slice(0, fragmentAt + 1)}${maskQueryPairs(masked.slice(fragmentAt + 1), authNames)}`;
}

/**
 * The members of a run record that hold a request URL: a trace's and a row's
 * `url` (a redirect hop's and a monitor's too) and the report metadata's
 * `requestUrl`, which the engine copies from the snapshot's `url`.
 */
const RUN_URL_MEMBERS: ReadonlySet<string> = new Set(["url", "requestUrl"]);

/**
 * A run record's URL with its userinfo password dropped, as a stored request's
 * is ({@link withholdRequestUrl}), and its credential query values masked
 * ({@link maskUrlQuery}).
 */
function maskRunUrl(url: string, authNames: readonly string[]): string {
	const headEnd = url.search(/[?#]/);
	const unlocked =
		headEnd === -1
			? dropUserinfoPassword(url)
			: dropUserinfoPassword(url.slice(0, headEnd)) + url.slice(headEnd);
	return maskUrlQuery(unlocked, authNames);
}

/** The ` HTTP/1.1` a request line ends with, which is not part of its target. */
const REQUEST_LINE_VERSION = / HTTP\/[\d.]+$/;

/** A `rawRequest` frame whose request line (the first line only) has its credential query values masked. */
function maskRequestLine(frame: string, names: readonly string[]): string {
	const end = frame.search(/\r?\n/);
	const line = end === -1 ? frame : frame.slice(0, end);
	const version = REQUEST_LINE_VERSION.exec(line)?.[0] ?? "";
	const target = maskUrlQuery(line.slice(0, line.length - version.length), names);
	return target + version + (end === -1 ? "" : frame.slice(end));
}

interface RecordMasking {
	apiKeyHeaders: readonly string[];
	authQueryNames: readonly string[];
	/**
	 * The record's body is base64 (`bodyEncoding`, #2458), so it is searched in
	 * the bytes it decodes to: a match in the base64 text is coincidence, and
	 * `<redacted>` there would stop it decoding.
	 */
	base64Body: boolean;
	/**
	 * A cap cut the record's `body`, so its tail may hold a secret's prefix (#4142, #4144): the
	 * stored-trace cap (`bodyTruncated`) or the engine's read cap (`bodyCapped`).
	 */
	bodyCut: boolean;
	/** The engine's per-event cap (`sseMaxEventBytes`) cut the event item's `data` (`dataTruncated`). */
	dataCut: boolean;
	/**
	 * The stream the record's `events` list is parsed from did not end whole: a cap cut its body (the
	 * record's own on a load sample's `response`, the sibling `response`'s on a design or step trace),
	 * or the list itself says so ({@link storedStreamCut}).
	 */
	eventsCut: boolean;
	/**
	 * The record's own `events` node says its stream did not end whole, so the body of its sibling
	 * `response` (a design trace's) ends where the stream did and is masked as a cut body.
	 */
	responseStreamCut: boolean;
	/** The engine's cap cut the body half of the record's `rawRequest`; the header block is never cut. */
	rawRequestCut: boolean;
}

/**
 * The members a record's body is spelled in: a trace node's `body`, a live answer's `bodyRaw`
 * (which carries the text when `body` is the parsed value or null, #4146).
 */
const BODY_MEMBERS: ReadonlySet<string> = new Set(["body", "bodyRaw"]);

/**
 * Each form as bytes read one character per byte can hold it, longest first:
 * as written, which is its Latin-1 spelling (a form with a character past
 * U+00FF never matches that way), and as its UTF-8 bytes.
 */
function byteSpellings(forms: readonly string[]): string[] {
	const spellings = new Set<string>();
	for (const form of forms) {
		spellings.add(form);
		spellings.add(Buffer.from(form, "utf8").toString("latin1"));
	}
	return [...spellings].sort((a, b) => b.length - a.length);
}

/**
 * A base64 body with every secret form masked in its bytes, and base64 still:
 * `<redacted>` stands in for the bytes it matched, so the body decodes. One
 * that matched nothing comes back as it was given, character for character. A @p cut body (the
 * engine keeps whole 4-character groups) also has the bytes a form's prefix ends it in masked.
 */
function withholdBase64Body(encoded: string, forms: readonly string[], cut: boolean): string {
	if (forms.length === 0) return encoded;
	const bytes = Buffer.from(encoded, "base64").toString("latin1");
	const spellings = byteSpellings(forms);
	const masked = cut ? maskCutSecretForms(bytes, spellings) : maskSecretForms(bytes, spellings);
	return masked === bytes ? encoded : Buffer.from(masked, "latin1").toString("base64");
}

/** Either cap cut @p node's `body`: the stored-trace cap (`bodyTruncated`) or the read cap (`bodyCapped`). */
function isBodyCut(node: Record<string, unknown>): boolean {
	return node.bodyTruncated === true || node.bodyCapped === true;
}

/**
 * Whether a stored stream's `events` node says the stream did not end whole, the live read's rule
 * (#4162): an `endReason` other than `completed`, or `eventsTruncated` (the list is shorter than
 * `totalEvents`, or its body is a prefix). A load sample's and a scenario step's node carry no
 * `endReason`, since nothing per sample records why a stream ended, so an absent one cuts nothing
 * by itself; `eventsTruncated` and a cut body still do.
 */
function storedStreamCut(events: unknown): boolean {
	if (!isRecord(events)) return false;
	return (
		events.eventsTruncated === true ||
		(events.endReason !== undefined && events.endReason !== "completed")
	);
}

/**
 * What the engine's trace says auth wrote into one request record (#1835): the query parameter's
 * raw name (`authQueryParam`) and the header names (`authHeaders`), which neither the URL nor a
 * header set can show on its own. The stored value is raw but the URL carries the name as
 * `encode_query_component` wrote it unless `disableUrlEncoding` was set, so both spellings are
 * matched. Anything of another type reads as nothing written. @p streamCut is set on a design
 * trace's `response` whose sibling `events` node says the stream did not end whole.
 */
function recordMasking(
	record: Record<string, unknown>,
	rule: RunOutputRule,
	streamCut: boolean
): RecordMasking {
	const param = record.authQueryParam;
	const ownStreamCut = storedStreamCut(record.events);
	const written = Array.isArray(record.authHeaders) ? record.authHeaders : [];
	return {
		apiKeyHeaders: [
			...rule.apiKeyHeaders,
			...written.flatMap((name) =>
				typeof name === "string" && name.trim() !== "" ? [name.trim().toLowerCase()] : []
			),
		],
		authQueryNames: [
			...(rule.authQueryNames ?? []),
			...(typeof param === "string" && param !== ""
				? [...new Set([param, encodeQueryKey(param)])]
				: []),
		],
		base64Body: record.bodyEncoding === "base64",
		// A load sample's `response` holds its `events` beside the body they are parsed from.
		bodyCut: isBodyCut(record) || streamCut || ownStreamCut,
		dataCut: record.dataTruncated === true,
		eventsCut:
			isBodyCut(record) ||
			(isRecord(record.response) && isBodyCut(record.response)) ||
			ownStreamCut,
		responseStreamCut: ownStreamCut,
		rawRequestCut: record.rawRequestTruncated === true,
	};
}

/**
 * A `rawRequest` frame the cap cut, masked as {@link maskCutSecretForms} does in its body half only:
 * the header block ends a form's prefix nowhere, since the cap never cuts it. A frame with no
 * blank line has no body half, so only whole values are masked.
 */
function maskCutWireFrame(frame: string, forms: readonly string[]): string {
	const end = frame.indexOf(HEADER_BODY_SEPARATOR);
	if (end === -1) return maskSecretForms(frame, forms);
	const bodyStart = end + HEADER_BODY_SEPARATOR.length;
	return (
		maskSecretForms(frame.slice(0, bodyStart), forms) +
		maskCutSecretForms(frame.slice(bodyStart), forms)
	);
}

/**
 * A member's text masked for the cap that cut it, or undefined when the record's marker does not
 * name this member: each marker covers its own field, `bodyTruncated` and `bodyCapped` the body
 * (a trace's `body`, a live answer's UTF-8 `bodyRaw`) and `rawRequestTruncated` the `rawRequest`,
 * never the other. A base64 body never reaches here; {@link withholdBase64Body} masks it by bytes.
 */
function maskCutMember(
	key: string,
	value: unknown,
	forms: readonly string[],
	here: RecordMasking
): string | undefined {
	if (typeof value !== "string") return undefined;
	if (BODY_MEMBERS.has(key) && here.bodyCut) return maskCutSecretForms(value, forms);
	if (key === "rawRequest" && here.rawRequestCut) return maskCutWireFrame(value, forms);
	return undefined;
}

/**
 * The members of a parsed event item that hold its frame's text: the `data`, the `text` read from
 * it, and the `event:` and `id:` field values (`event`, `sourceId`), any of which a cut can end in.
 */
const EVENT_TEXT_MEMBERS: readonly string[] = ["data", "text", "event", "sourceId"];

/**
 * A stream's `events` list parsed from a body that did not end whole (#4144, #4162): a cap cut it,
 * or the list says so ({@link storedStreamCut}). Masked as {@link maskCutSecretForms} does where the
 * cut ends: the engine's parser serves the frame the cut ended as the last item,
 * unmarked, so that item's `data` ends in what the body ends in, and so does `streamText`, which
 * joins each item's `text`. The item's own `text` ends there too when the cut data still parses (a
 * bare number). Every other item and member is masked by the whole-value pass.
 *
 * The last item is masked whenever the body was cut, though the list may have stopped at
 * `sseMaxStoredEvents` before the cut frame: nothing in it says which. `items.length ===
 * totalEvents` is no test, since `totalEvents` is the wire count and a cut that dropped the frames
 * after it leaves the list shorter, which is exactly the case to mask. A whole last frame ending in
 * a form's first character is masked too, the price the body's rule already accepts; so is a
 * step's under `bodyTruncated` alone, whose list is parsed from the held body before the storage cut.
 */
function maskCutStreamEvents(
	events: Record<string, unknown>,
	rule: RunOutputRule
): Record<string, unknown> {
	const masked = withholdRunOutput(events, rule) as Record<string, unknown>;
	const { items, streamText } = events;
	if (Array.isArray(items) && items.length > 0 && Array.isArray(masked.items)) {
		const last = items[items.length - 1];
		const lastMasked = masked.items[masked.items.length - 1];
		if (isRecord(last) && isRecord(lastMasked)) {
			const frame = { ...lastMasked };
			for (const key of EVENT_TEXT_MEMBERS) {
				const text = last[key];
				if (typeof text === "string") frame[key] = maskCutSecretForms(text, rule.forms);
			}
			masked.items = [...masked.items.slice(0, -1), frame];
		}
	}
	if (typeof streamText === "string") {
		masked.streamText = maskCutSecretForms(streamText, rule.forms);
	}
	return masked;
}

/**
 * A stored stream's `events` node, its `items` masked as a read's rows are: by
 * {@link withholdEventFragments}, the cut list's last item keeping its tail, then by
 * {@link withholdSpannedEvents} (#4163), since a secret split across whole items matches in none of
 * them and its spans are found in the items' joined `text`. A list that did not end whole
 * ({@link RecordMasking.eventsCut}) takes the cut tail too, after the cut mask of its last item, as
 * a read that did not end whole does.
 */
function withholdStoredStreamEvents(
	events: Record<string, unknown> & { items: unknown[] },
	cut: boolean,
	rule: RunOutputRule
): Record<string, unknown> {
	const masked = cut
		? maskCutStreamEvents(events, rule)
		: (withholdRunOutput(events, rule) as Record<string, unknown>);
	const fragmented = withholdEventFragments(events.items, masked.items as unknown[], cut, rule);
	return { ...masked, items: withholdSpannedEvents(events.items, fragmented, !cut, rule) };
}

/** Whether @p value is a stored stream's `events` node, which holds its parsed frames in `items`. */
function isStreamEventsNode(
	key: string,
	value: unknown
): value is Record<string, unknown> & { items: unknown[] } {
	return key === "events" && isRecord(value) && Array.isArray(value.items);
}

/**
 * An event carrier masked for the cut that ended it, or undefined when no marker names this member:
 * `dataTruncated` covers the item's own `data`, cut at the per-event cap, and a cut stream body
 * ({@link RecordMasking.eventsCut}) covers the `events` list parsed from it. A stream's `events`
 * node is handled here cut or not, since its items' spans are found across them.
 */
function maskCutEvents(
	key: string,
	value: unknown,
	rule: RunOutputRule,
	here: RecordMasking
): unknown {
	if (key === "data" && here.dataCut && typeof value === "string") {
		return maskCutSecretForms(value, rule.forms);
	}
	if (isStreamEventsNode(key, value)) {
		return withholdStoredStreamEvents(value, here.eventsCut, rule);
	}
	if (key === "events" && here.eventsCut && isRecord(value)) {
		return maskCutStreamEvents(value, rule);
	}
	return undefined;
}

/**
 * A live answer's `body` is the parsed value of `bodyRaw`, so a cut text that is still valid JSON
 * keeps a parsed `body` that is not a string (#4149): a number (`123`, cut from `12345`), a boolean
 * (`true`, cut from `trueblue42`), or a container. Each is a prefix of the secret that no whole-value
 * match finds. `bodyRaw` carries the text and is tail-masked, so the parsed value is dropped rather
 * than re-spelled: the JSON text of a parsed value (`1e2` is `100`) need not be the text the cut
 * left, so a tail mask on it could miss a prefix. A string `body` is a cut trace's text and takes
 * {@link maskCutMember}'s tail mask; null has nothing to leak. Kept apart from `maskCutMember`,
 * whose undefined means "not handled" and whose caller falls through on null.
 */
function isCutParsedBody(key: string, value: unknown, here: RecordMasking): boolean {
	return key === "body" && here.bodyCut && value !== null && typeof value !== "string";
}

function withholdRunMember(
	key: string,
	value: unknown,
	rule: RunOutputRule,
	here: RecordMasking
): unknown {
	if (isCutParsedBody(key, value, here)) return null;
	if (key === "response" && here.responseStreamCut && isRecord(value)) {
		return withholdRecord(value, rule, true);
	}
	if (here.base64Body && BODY_MEMBERS.has(key) && typeof value === "string") {
		return withholdBase64Body(value, rule.forms, here.bodyCut);
	}
	// A hop's lines (#2461) and url (#2949) are masked as this record's own
	// `headers` and `url` are, so what its auth wrote (`here`, not the rule's) is
	// carried down.
	const masked =
		maskCutMember(key, value, rule.forms, here) ??
		maskCutEvents(key, value, rule, here) ??
		withholdRunOutput(
			value,
			key === "redirects"
				? {
						...rule,
						apiKeyHeaders: here.apiKeyHeaders,
						authQueryNames: here.authQueryNames,
					}
				: rule
		);
	if (HEADER_SET_MEMBER.test(key)) return withholdHeaderSet(masked, here);
	if (typeof masked !== "string") return masked;
	if (RUN_URL_MEMBERS.has(key)) return maskRunUrl(masked, here.authQueryNames);
	if (key !== "rawRequest") return masked;
	return withholdWireHeaders(maskRequestLine(masked, here.authQueryNames), here.apiKeyHeaders);
}

/**
 * Run output with every secret form in every string masked, and every credential header's value in
 * a header set or a `rawRequest` header block. A record naming what auth wrote into it
 * (`authQueryParam`, `authHeaders`) also has that query value masked in its sibling `url` and
 * `rawRequest` request line, and those headers masked in its siblings; a credential-named query
 * value ({@link SENSITIVE_PARAM_NAMES}) is masked in those two places on every record, auth-written
 * or typed. A URL member ({@link RUN_URL_MEMBERS}) also has its userinfo password dropped, as a
 * stored request's is.
 *
 * Keys are left alone, as the engine leaves them: a header or field *name* is not a value. Numbers
 * are never touched, so a size the engine reported still describes what it measured.
 */
export function withholdRunOutput(value: unknown, rule: RunOutputRule): unknown {
	if (typeof value === "string") return maskSecretForms(value, rule.forms);
	if (Array.isArray(value)) return value.map((item) => withholdRunOutput(item, rule));
	if (!isRecord(value)) return value;
	return withholdRecord(value, rule, false);
}

/** One record of {@link withholdRunOutput}, its body masked as cut when @p streamCut says so. */
function withholdRecord(
	record: Record<string, unknown>,
	rule: RunOutputRule,
	streamCut: boolean
): Record<string, unknown> {
	const here = recordMasking(record, rule, streamCut);
	return Object.fromEntries(
		Object.entries(record).map(([key, member]) => [
			key,
			withholdRunMember(key, member, rule, here),
		])
	);
}

/** An event's string `text`, or empty for an event with none (or an item that is no record). */
function eventText(event: unknown): string {
	return isRecord(event) && typeof event.text === "string" ? event.text : "";
}

/** The reply a stream text path read: each event's string `text`, in order, joined with nothing between. */
export function joinedEventText(events: ReadonlyArray<Record<string, unknown>>): string {
	return events.map(eventText).join("");
}

/**
 * A half-open `[start, end)` range of joined event text that shows part of a secret. `whole` marks a
 * form matched whole, which the per-event pass also finds when the range sits inside one event. The
 * cut tail is not marked whole even when it spells a whole form (a form is a prefix of itself), so
 * every row it reaches is withheld whole.
 */
interface SecretSpan {
	start: number;
	end: number;
	whole: boolean;
}

/** Every occurrence of every form in @p text, overlapping ones included: a superset of what {@link maskSecretForms} replaces. */
function secretFormSpans(text: string, forms: readonly string[]): SecretSpan[] {
	const spans: SecretSpan[] = [];
	for (const form of forms) {
		for (let at = text.indexOf(form); at !== -1; at = text.indexOf(form, at + 1)) {
			spans.push({ start: at, end: at + form.length, whole: true });
		}
	}
	return spans;
}

/**
 * Whether @p span leaves part of a secret in the event whose non-empty text covers `[start, end)`
 * that the per-event pass cannot mask: it overlaps the event and is not a whole form inside it.
 */
function spanEscapesEvent(span: SecretSpan, start: number, end: number): boolean {
	const overlaps = span.start < end && start < span.end;
	const insideOne = span.whole && start <= span.start && span.end <= end;
	return overlaps && !insideOne;
}

/**
 * Stream events already masked one by one (@p masked, index for index with @p raw), withheld further
 * where the joined text of @p raw shows a secret no single event holds whole: a form spanning an
 * event boundary, or where the events did not end whole (@p endedWhole false), the tail a form's
 * prefix is left in, as {@link maskCutSecretForms} finds it. Spans and offsets come from the raw
 * `text`, never the masked one, whose `<redacted>` would move them. Such an event's `text` and
 * `data` read {@link REDACTED_MARKER} whole, since `data` is the raw payload and has no offsets into
 * the joined text. An event with no text of its own is never withheld this way: it holds no
 * character of the joined text, so it is returned as @p masked has it, as is an event whose text no
 * span reaches.
 */
function withholdSpannedEvents(
	raw: readonly unknown[],
	masked: readonly unknown[],
	endedWhole: boolean,
	rule: RunOutputRule
): unknown[] {
	const texts = raw.map(eventText);
	const joined = texts.join("");
	const spans = secretFormSpans(joined, rule.forms);
	const tail = endedWhole ? 0 : secretPrefixTailLength(joined, rule.forms);
	if (tail > 0) spans.push({ start: joined.length - tail, end: joined.length, whole: false });
	let offset = 0;
	return masked.map((event, at) => {
		const start = offset;
		offset += texts[at].length;
		if (start === offset || !isRecord(event)) return event;
		if (!spans.some((span) => spanEscapesEvent(span, start, offset))) return event;
		return {
			...event,
			text: REDACTED_MARKER,
			...("data" in event && { data: REDACTED_MARKER }),
		};
	});
}

/**
 * The shortest run of a secret value a row with no `text` has masked (#4162): one to three
 * characters recur in ordinary payloads and say little about the secret, so they stay visible.
 */
const MIN_FRAGMENT_CHARS = 4;

type TextRange = Pick<SecretSpan, "start" | "end">;

/**
 * Every run of {@link MIN_FRAGMENT_CHARS} characters in each value. A longer run is masked as the
 * union of the runs it holds, so these are all a search needs. Taken from the values as written and
 * never from their encoded forms: an encoded form's runs include escape sequences (`%40`, `&amp`,
 * `\u00`) that recur in unrelated payloads.
 */
function secretFragments(values: readonly string[]): Set<string> {
	const fragments = new Set<string>();
	for (const value of values) {
		const chars = Array.from(value);
		for (let at = 0; at + MIN_FRAGMENT_CHARS <= chars.length; at++) {
			fragments.add(chars.slice(at, at + MIN_FRAGMENT_CHARS).join(""));
		}
	}
	return fragments;
}

/** Where in @p text each of @p fragments occurs, by code unit, so an astral character is never split. */
function fragmentRanges(text: string, fragments: ReadonlySet<string>): TextRange[] {
	if (fragments.size === 0) return [];
	const chars = Array.from(text);
	const offsets = [0];
	for (const char of chars) offsets.push(offsets[offsets.length - 1] + char.length);
	const ranges: TextRange[] = [];
	for (let at = 0; at + MIN_FRAGMENT_CHARS <= chars.length; at++) {
		if (fragments.has(chars.slice(at, at + MIN_FRAGMENT_CHARS).join(""))) {
			ranges.push({ start: offsets[at], end: offsets[at + MIN_FRAGMENT_CHARS] });
		}
	}
	return ranges;
}

/** @p text with each run of overlapping or touching @p ranges replaced by one {@link REDACTED_MARKER}. */
function maskRanges(text: string, ranges: readonly TextRange[]): string {
	const merged: TextRange[] = [];
	const sorted = ranges
		.filter((range) => range.end > range.start)
		.sort((a, b) => a.start - b.start);
	for (const range of sorted) {
		const last = merged[merged.length - 1];
		if (last !== undefined && range.start <= last.end) last.end = Math.max(last.end, range.end);
		else merged.push({ ...range });
	}
	let masked = "";
	let shown = 0;
	for (const { start, end } of merged) {
		masked += text.slice(shown, start) + REDACTED_MARKER;
		shown = end;
	}
	return masked + text.slice(shown);
}

/** An event's string `data`, or empty. */
function eventData(event: unknown): string {
	return isRecord(event) && typeof event.data === "string" ? event.data : "";
}

/**
 * For each event, the ranges of its `data` that a form matched in the joined `data` of every event
 * covers: a bare token stream splits a secret into pieces too short to be fragments.
 */
function joinedDataRanges(raw: readonly unknown[], forms: readonly string[]): TextRange[][] {
	const datas = raw.map(eventData);
	const spans = secretFormSpans(datas.join(""), forms);
	let offset = 0;
	return datas.map((data) => {
		const start = offset;
		offset += data.length;
		return spans.flatMap((span) =>
			span.start < offset && start < span.end
				? [
						{
							start: Math.max(span.start, start) - start,
							end: Math.min(span.end, offset) - start,
						},
					]
				: []
		);
	});
}

/**
 * The members of an event that {@link withholdEventFragments} masks: every text member but `text`,
 * which {@link withholdSpannedEvents} judges by the spans of the joined text.
 */
const FRAGMENT_MEMBERS: readonly string[] = ["data", "event", "sourceId"];

/**
 * The ranges of @p data that spell @p text, the event's own `text`, as JSON string content: the part
 * of the payload its path read, judged with the text by its spans and shown wherever the text is.
 * A spelling the engine wrote otherwise (an escaped character) is not found, and the fragments in
 * it are masked, the safe way to be wrong.
 */
function readTextRanges(data: string, text: string): TextRange[] {
	if (text === "") return [];
	const spelled = escapeJsonStringContent(text);
	const ranges: TextRange[] = [];
	for (let at = data.indexOf(spelled); at !== -1; at = data.indexOf(spelled, at + 1)) {
		ranges.push({ start: at, end: at + spelled.length });
	}
	return ranges;
}

const isWithin = (range: TextRange, outer: readonly TextRange[]): boolean =>
	outer.some((around) => around.start <= range.start && range.end <= around.end);

interface FragmentMasking {
	forms: readonly string[];
	fragments: ReadonlySet<string>;
	/** The ranges {@link joinedDataRanges} found in this event's `data`. */
	dataRanges: readonly TextRange[];
	/** The event is the frame a cut stream body ended, whose members end where the cut fell. */
	cut: boolean;
}

/**
 * The fragments and joined matches in @p value, @p raw's member @p key, less those inside the
 * spelling of the event's own `text` in its `data`.
 */
function fragmentsIn(
	raw: Record<string, unknown>,
	key: string,
	value: string,
	here: FragmentMasking
): TextRange[] {
	const found = fragmentRanges(value, here.fragments);
	if (key !== "data") return found;
	const read = readTextRanges(value, eventText(raw));
	return [...found, ...here.dataRanges].filter((range) => !isWithin(range, read));
}

/**
 * One event, each member that holds a fragment or a joined match masked again from @p raw, since
 * `<redacted>` in @p masked would move the offsets. The whole forms and a cut member's tail
 * ({@link maskCutSecretForms}'s rule) are masked with them, so nothing the first pass masked shows
 * again; a member with neither keeps @p masked's text.
 */
function withholdEventFragment(
	raw: Record<string, unknown>,
	masked: Record<string, unknown>,
	here: FragmentMasking
): Record<string, unknown> {
	const out = { ...masked };
	for (const key of FRAGMENT_MEMBERS) {
		const text = raw[key];
		if (typeof text !== "string") continue;
		const found = fragmentsIn(raw, key, text, here);
		if (found.length === 0) continue;
		const cut = here.cut || (key === "data" && raw.dataTruncated === true);
		const tail = cut ? secretPrefixTailLength(text, here.forms) : 0;
		const tailRange = { start: text.length - tail, end: text.length };
		out[key] = maskRanges(text, [...secretFormSpans(text, here.forms), ...found, tailRange]);
	}
	return out;
}

/**
 * Stream events already masked (@p masked, index for index with @p raw), masked further where a
 * secret's pieces sit outside any `text` (#4162): an event with no text, or a member its path does
 * not read. No offsets say which member carries such a piece, so every run of
 * {@link MIN_FRAGMENT_CHARS} or more characters of a secret value in an event's `data`, `event` and
 * `sourceId` is masked in place, and so is every form matched in the joined `data` of the events.
 * In an event with text, the part of `data` that spells that text is left to the span rule. A run
 * of one to three characters stays visible, and a non-secret run of four that a secret shares is
 * masked too. @p lastCut marks the last event as the frame a cut stream body ended.
 */
function withholdEventFragments(
	raw: readonly unknown[],
	masked: readonly unknown[],
	lastCut: boolean,
	rule: RunOutputRule
): unknown[] {
	const fragments = secretFragments(rule.values ?? []);
	const dataRanges = joinedDataRanges(raw, rule.forms);
	return masked.map((event, at) => {
		const source = raw[at];
		if (!isRecord(source) || !isRecord(event)) return event;
		return withholdEventFragment(source, event, {
			forms: rule.forms,
			fragments,
			dataRanges: dataRanges[at],
			cut: lastCut && at === raw.length - 1,
		});
	});
}

/**
 * A streamed read's event rows (#4157), each masked by the whole-value pass, then by
 * {@link withholdEventFragments} and {@link withholdSpannedEvents}. A live row with no `text` takes
 * a cut tail only under `dataTruncated`: the frame the transfer's own end cut carries no marker, so
 * the run rule is what masks it, leaving at most three characters of a secret's prefix.
 */
function withholdStreamEvents(
	events: ReadonlyArray<Record<string, unknown>>,
	endedWhole: boolean,
	rule: RunOutputRule
): Array<Record<string, unknown>> {
	const masked = events.map((event) => withholdRunOutput(event, rule));
	const fragmented = withholdEventFragments(events, masked, false, rule);
	return withholdSpannedEvents(events, fragmented, endedWhole, rule) as Array<
		Record<string, unknown>
	>;
}

/** The engine reads a run-output projection is built from. */
type RunOutputClient = Pick<
	EngineClient,
	"getGlobals" | "listEnvironments" | "listCollections" | "listAllRequests"
>;

interface RunOutputContext extends RevealContext {
	client: RunOutputClient;
}

/** The secret-flagged values of one `variables` bag: `secret === true` and a non-empty string. */
function secretValuesOf(row: unknown): string[] {
	if (!isRecord(row) || !isRecord(row.variables)) return [];
	return Object.values(row.variables).flatMap((def) =>
		isRecord(def) && def.secret === true && typeof def.value === "string" && def.value !== ""
			? [def.value]
			: []
	);
}

function rowsOf(answer: unknown): unknown[] {
	return Array.isArray(answer) ? answer : [answer];
}

/** The workspace reads a run-output rule is built from, each by the name a failure reports. */
const SCOPE_LOOKUPS = {
	globals: (client: RunOutputClient, signal?: AbortSignal) => client.getGlobals(signal),
	environments: (client: RunOutputClient, signal?: AbortSignal) =>
		client.listEnvironments(signal),
	collections: (client: RunOutputClient, signal?: AbortSignal) => client.listCollections(signal),
	requests: (client: RunOutputClient, signal?: AbortSignal) => client.listAllRequests(signal),
};

type ScopeName = keyof typeof SCOPE_LOOKUPS;

/**
 * A run-output projection that could not be built because a workspace read failed. Masking with the
 * reads that answered would hand an agent every secret the failed one holds, so the read it guards
 * answers this instead: a tool as an error result, a resource or a prompt as a failed request.
 * `cause` is the read's rejection, which the answering surface classes to decide whether the engine
 * being down leads it (#2780, #2854).
 */
export class MaskingIncompleteError extends Error {
	constructor(failed: readonly ScopeName[], reason: unknown) {
		const detail = reason instanceof Error ? reason.message : String(reason);
		super(
			`Nothing is returned: masking this result's secrets could not complete, because the ${failed.join(", ")} lookup${failed.length === 1 ? "" : "s"} it reads the secret values from failed (${detail}). ` +
				`With ${REVEAL_SETTING_NAME} off, a result that could carry a secret is withheld whole rather than returned partly masked. ` +
				`Retry once the engine answers (${ENGINE_DOWN_TOKEN}); a call that sent a request has already sent it, so check list_runs before sending it again.`,
			{ cause: reason }
		);
		this.name = "MaskingIncompleteError";
	}
}

/** Every scope's rows, or {@link MaskingIncompleteError} naming each read that failed. */
async function readScopes(
	client: RunOutputClient,
	signal?: AbortSignal
): Promise<Record<ScopeName, unknown[]>> {
	const names = Object.keys(SCOPE_LOOKUPS) as ScopeName[];
	// `async` so a read that throws before it returns a promise is a rejection too.
	const settled = await Promise.allSettled(
		names.map(async (name) => SCOPE_LOOKUPS[name](client, signal))
	);
	const rejected = settled.flatMap((result) => (result.status === "rejected" ? [result] : []));
	if (rejected.length > 0) {
		const failed = names.filter((_, at) => settled[at].status === "rejected");
		throw new MaskingIncompleteError(failed, rejected[0].reason);
	}
	const rows = settled.map((result) => rowsOf((result as PromiseFulfilledResult<unknown>).value));
	return Object.fromEntries(names.map((name, at) => [name, rows[at]])) as Record<
		ScopeName,
		unknown[]
	>;
}

/**
 * The run-output projection for @p ctx: the identity, with no engine call, when the user chose to
 * reveal secrets to agents; otherwise {@link withholdRunOutput} under the rule read from the
 * workspace now.
 *
 * The values are every secret variable the workspace holds (globals, every environment, every
 * collection) and every literal credential a collection's or request's stored auth holds, which the
 * engine writes into a header or the query on the way out; the API-key header names are every
 * stored block's plus @p auth (a block the caller sent inline). That is a superset of the scopes
 * the engine masks a snapshot against (globals, the run's environment, its collection chain), and
 * it is what a read can know: a run row names its environment but not the chain an inline send
 * resolved through, a list reads many runs at once and an inbox capture belongs to no run. A secret
 * is a secret whichever scope a run read it from.
 *
 * Every read must answer: one that fails throws {@link MaskingIncompleteError} rather than masking
 * with what the others read. Values are read now, not as the run read them: a secret changed since
 * masks under its new value only.
 */
export async function runOutputShape(
	ctx: RunOutputContext,
	signal?: AbortSignal,
	auth: readonly unknown[] = []
): Promise<Projection> {
	return (await streamOutputShape(ctx, signal, auth)).withhold;
}

/**
 * {@link runOutputShape}'s projection (`withhold`) beside the two a stream read needs: `withholdCutText`
 * for its joined text when it did not end whole, and `withholdEvents` for its rows.
 */
export interface StreamOutputShape {
	withhold: Projection;
	/**
	 * Masks joined text as {@link maskCutSecretForms} does, for a read that did not end whole
	 * (#4151): the last character of a secret's prefix is masked too, and the identity when the
	 * user reveals secrets to agents. Only for text known to be cut; an uncut one keeps its last
	 * character.
	 */
	withholdCutText: (text: string) => string;
	/**
	 * A read's event rows as {@link withholdStreamEvents} masks them, @p endedWhole true only for a
	 * stream the engine ended with reason `completed`; the identity when the user reveals secrets
	 * to agents.
	 */
	withholdEvents: (
		events: ReadonlyArray<Record<string, unknown>>,
		endedWhole: boolean
	) => Array<Record<string, unknown>>;
}

/**
 * {@link runOutputShape}, plus the masks for a stream read's joined text and its rows. A secret split
 * across whole token events is matched by neither the whole-value pass nor a per-event tail, so the
 * joined text is where its spans are found.
 */
export async function streamOutputShape(
	ctx: RunOutputContext,
	signal?: AbortSignal,
	auth: readonly unknown[] = []
): Promise<StreamOutputShape> {
	if (ctx.config.revealSecretsToAgents) {
		return {
			withhold: (value) => value,
			withholdCutText: (text) => text,
			withholdEvents: (events) => [...events],
		};
	}
	const { globals, environments, collections, requests } = await readScopes(ctx.client, signal);
	const ownerAuth = [...collections, ...requests].map((row) =>
		isRecord(row) ? row.auth : undefined
	);
	const values = [
		...[...globals, ...environments, ...collections].flatMap(secretValuesOf),
		...ownerAuth.flatMap(authCredentialValues),
	];
	const rule: RunOutputRule = {
		forms: secretForms(values),
		values,
		apiKeyHeaders: [...ownerAuth, ...auth].flatMap((block) => apiKeyHeaderName(block) || []),
	};
	return {
		withhold: (value) => withholdRunOutput(value, rule),
		withholdCutText: (text) => maskCutSecretForms(text, rule.forms),
		withholdEvents: (events, endedWhole) => withholdStreamEvents(events, endedWhole, rule),
	};
}

/**
 * A request about to be sent (`start_load_run`'s planned run, composed with everything resolved) as
 * an agent may read it, which is as the run will record it: its `auth` block withheld as a stored
 * row's is, so a literal token reads as `<member>Withheld`, then every string under
 * {@link runOutputShape}'s rule. @p request itself with reveal on, with no engine call made.
 */
export async function withholdPlannedRequest(
	ctx: RunOutputContext,
	request: Record<string, unknown>,
	signal?: AbortSignal
): Promise<Record<string, unknown>> {
	if (ctx.config.revealSecretsToAgents) return request;
	const mask = await runOutputShape(ctx, signal, [request.auth]);
	const authWithheld = "auth" in request ? { auth: withholdAuth(request.auth) } : {};
	return mask({ ...request, ...authWithheld }) as Record<string, unknown>;
}
