/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * curl / wget command parser.
 *
 * Detects a pasted curl or wget command and maps it onto the request-builder state. The result
 * replaces the request's shape: every request field is set (explicit defaults before flag
 * overrides), so no stale body, auth or header survives from the previous request. Identity and
 * scripts (`id`, `name`, `collectionId`, `elements`) are deliberately never included: curl cannot
 * express them, so the caller keeps its own.
 *
 * A file the command reads is never read here: the engine opens it at send time, so only its path
 * has to survive. A **form file part** (`-F field=@file`) imports as a file row (#393), and a
 * **whole-body file** (`--data-binary @file`, `-d @file`, `-T file`) as a `binary` body. Neither
 * was picked on this machine: the path names a file on whoever's machine the command came from, and
 * the engine sends it only once it is picked again in the editor or lives under a folder allowed in
 * Settings > Files.
 */

import type { HttpMethod, SettingsCategory } from "@/types";
import type { BodyMode, KeyValueItem } from "@/types";
import type { RequestState } from "@/modules/request-builder/types";
import { generateId } from "@/lib/id";
import { fileBaseName } from "@/lib/file-path";
import { noFile } from "@/lib/file-trust";
import { paramsFromUrl } from "@/modules/request-builder/utils/url";
import { mapOutsideTokens } from "@/modules/request-builder/utils/path-variables";
import { mediaTypeOf } from "@/modules/request-builder/utils/response-bytes";
import { autoHeaderToAdd } from "@/modules/request-builder/utils/auto-header";
import {
	ACCEPT_HEADER,
	DEFAULT_MAX_REDIRECTS,
	MAX_REQUEST_TIMEOUT_MS,
	MIN_REQUEST_TIMEOUT_MS,
	SSE_ACCEPT,
} from "@/constants/request";
import { containsVariableToken } from "@/constants/variables";
import { bindableStrings } from "@/lib/request-references";
import { toBodyPayload } from "@/modules/request-builder/utils/execute-mapping";
import { tokenizeCommand, UnterminatedQuoteError } from "./tokenize";
// Re-exported rather than defined here: the main process asks the same question
// of the clipboard, and a leaf module is what its test can import (#1359).
import { detectCommand } from "./detect-command";

export { detectCommand };

/**
 * The subset of RequestState a curl/wget command can populate.
 *
 * `timeout` is the one optional field: a command with no `-m` / `-T` states no
 * timeout, and an absent key lets the caller keep the request's own (or the
 * `defaultTimeout` setting) where a `null` would clear it.
 */
export type ParsedRequest = Pick<
	RequestState,
	| "method"
	| "url"
	| "params"
	| "headers"
	| "disabledSystemHeaders"
	| "bodyMode"
	| "body"
	| "formData"
	| "urlEncoded"
	| "binaryFile"
	| "auth"
	| "stream"
	| "verifySSL"
	| "followRedirects"
	| "maxRedirects"
> &
	Partial<Pick<RequestState, "timeout">>;

// ============================================================================
// The disclosure ledger (issue #708)
// ============================================================================

/**
 * Where a dropped flag's intent lives in Vayu, if anywhere: a settings category and the anchor
 * inside it, the pair the settings search and the command palette reveal a row with, so a pointer
 * here opens exactly what those two open and "go to this setting" has one definition in the app.
 */
export interface DisclosurePointer {
	category: SettingsCategory;
	/** `data-setting-anchor` of the row or card to highlight. */
	anchor: string;
	/** What the destination is called, for the notice's own words. */
	label: string;
}

/**
 * What one pasted command becomes: the request, plus what could not be carried. The two travel
 * together because the paste succeeds either way (a flag with no home here never blocks the
 * import), and a caller that takes the request without ever looking at `dropped` is exactly the
 * silent eating this ledger exists to end, the discipline the structured importers keep (#666).
 */
export interface CommandImport {
	request: ParsedRequest;
	/** Empty when everything the command asked for was carried over. */
	dropped: DroppedFlag[];
	/**
	 * Shell variables the command wrote (`$API_KEY`, `${HOST}`), now `{{API_KEY}}`
	 * in the request, each once in the order first seen (#3777). Empty when the
	 * command used none. The user has to give each a value in their environment.
	 */
	variables: string[];
}

/** What a parser reads out of the arguments; the tokenizer supplies `variables`. */
type ParsedArguments = Omit<CommandImport, "variables">;

/** One thing a pasted command asked for that the import could not carry. */
export interface DroppedFlag {
	/** The flag as the command wrote it, e.g. `-x` or `--cert`. */
	flag: string;
	/** What it asked for, in the app's words rather than curl's. */
	what: string;
	/** Where to go to ask for the same thing here, when there is somewhere. */
	pointer?: DisclosurePointer;
}

/** The network settings, which is where three of the four homes are. */
const NETWORK: SettingsCategory = "network_performance";

/**
 * What each skipped flag asked for, and where that lives here.
 *
 * Keyed by flag and consulted only once the parser has *already* decided to skip one, which keeps
 * it from becoming a second source of truth: a flag that gets mapped leaves the skip set, and an
 * entry left behind here is unreachable rather than wrong. `parseCurl.test.ts` asserts that every
 * key here is still in a skip set, so "unreachable" fails the suite too.
 *
 * Only value-carrying flags with a known home (or a known absence of one) are listed: a `-s` or a
 * `--compressed` asked for nothing about the request, and a notice that fired on every pasted
 * command would go unread by the third time. A flag this parser has never seen is still ledgered
 * (#1445), through the generic fallback rather than an entry here: it may or may not carry a value,
 * and disclosing the gap costs less than guessing wrong about which.
 */
export const DROPPED_FLAG_INFO: Record<string, { what: string; pointer?: DisclosurePointer }> = {
	"-x": {
		what: "routed the request through a proxy",
		pointer: { category: NETWORK, anchor: "proxyUrl", label: "Proxy settings" },
	},
	"--proxy": {
		what: "routed the request through a proxy",
		pointer: { category: NETWORK, anchor: "proxyUrl", label: "Proxy settings" },
	},
	"--cacert": {
		what: "trusted a certificate authority of its own",
		pointer: {
			category: NETWORK,
			anchor: "customCaCertificates",
			label: "Custom CA certificates",
		},
	},
	"--cert": {
		what: "presented a client certificate",
		pointer: {
			category: NETWORK,
			anchor: "clientCertificates",
			label: "the client-certificate registry",
		},
	},
	"--key": {
		what: "named a client certificate's private key",
		pointer: {
			category: NETWORK,
			anchor: "clientCertificates",
			label: "the client-certificate registry",
		},
	},
	// `-E` is curl's short alias for `--cert` - same flag, same home.
	"-E": {
		what: "presented a client certificate",
		pointer: {
			category: NETWORK,
			anchor: "clientCertificates",
			label: "the client-certificate registry",
		},
	},
	"-c": { what: "saved cookies to a file" },
	"--cookie-jar": { what: "saved cookies to a file" },
	"-D": { what: "wrote the response headers to a file" },
	"--dump-header": { what: "wrote the response headers to a file" },
	"--limit-rate": { what: "limited its own transfer rate" },
	"--aws-sigv4": { what: "signed the request with AWS Signature V4" },
	"--proxy-user": {
		what: "authenticated to a proxy",
		pointer: { category: NETWORK, anchor: "proxyUrl", label: "Proxy settings" },
	},
	"--connect-timeout": { what: "set a connection timeout" },
	"--retry": { what: "retried on failure" },
	"--resolve": { what: "pinned a hostname to an address" },
	// Deliberately vaguer than the others: `-o` is curl's response file and
	// wget's log file, and one line has to be true of both.
	"-o": { what: "wrote its output to a file" },
	"--output": { what: "wrote the response to a file" },
	"-w": { what: "formatted its own output" },
	"--write-out": { what: "formatted its own output" },
	"-O": { what: "wrote the response to a file" },
	"--output-file": { what: "wrote its log to a file" },
	"--output-document": { what: "wrote the response to a file" },
	"-t": { what: "retried on failure" },
	"--tries": { what: "retried on failure" },
	"-P": { what: "chose a download directory" },
	"--directory-prefix": { what: "chose a download directory" },
};

/** Why a pasted command could not be imported (#3685). */
export type CommandFailure = "not-a-command" | "unterminated-quote" | "missing-url" | "unreadable";

export type CommandReading =
	{ ok: true; command: CommandImport } | { ok: false; reason: CommandFailure };

/**
 * Parse a pasted curl/wget command into a request-shape partial and the ledger of what it could not
 * carry, or say why it cannot be imported. Never throws to the caller: an unterminated quote and a
 * missing URL are named, and any other throw from the parser (a lone surrogate reaching
 * `encodeURIComponent`, say) is `unreadable`, so a caller that does not guard the call
 * (`ImportModal`) is as safe as one that does.
 */
export function readCommand(text: string): CommandReading {
	const kind = detectCommand(text);
	if (!kind) return { ok: false, reason: "not-a-command" };

	try {
		// Drop the leading program name (curl / wget).
		const { tokens, variables } = tokenizeCommand(text);
		const parsed = kind === "curl" ? parseCurl(tokens.slice(1)) : parseWget(tokens.slice(1));
		if (!parsed.request.url) return { ok: false, reason: "missing-url" };
		return {
			ok: true,
			command: { ...parsed, variables: variablesInRequest(parsed.request, variables) },
		};
	} catch (error) {
		if (error instanceof UnterminatedQuoteError)
			return { ok: false, reason: "unterminated-quote" };
		return { ok: false, reason: "unreadable" };
	}
}

/**
 * The tokenizer rewrites every shell variable it meets, including one a skipped flag read
 * (`-o $OUT`), which never reaches the request. Only a name whose `{{NAME}}` sits in a string the
 * request carries is one the user has to define. `bindableStrings` is the app's enumeration of
 * those strings; a digest or NTLM login keeps its credentials in `config`, which it leaves to the
 * binder, so those are added here.
 */
function variablesInRequest(request: ParsedRequest, names: string[]): string[] {
	if (names.length === 0) return names;
	const strings = bindableStrings(
		{
			url: request.url,
			params: request.params,
			headers: request.headers,
			body: toBodyPayload(request),
			elements: [],
			resolvedAuth: request.auth,
		},
		{ includeFileFields: true }
	);
	const { auth } = request;
	if (auth.mode === "digest" || auth.mode === "ntlm") {
		strings.push(...Object.values(auth.config).filter((v) => typeof v === "string"));
	}
	return names.filter((name) => strings.some((text) => text.includes(`{{${name}}}`)));
}

/**
 * `readCommand` for a caller that only needs to know whether there is an
 * import: null for every failure, whatever the reason.
 */
export function importCommand(text: string): CommandImport | null {
	const reading = readCommand(text);
	return reading.ok ? reading.command : null;
}

/**
 * The request half of `importCommand`, for callers with nothing to disclose to, such as the codegen
 * round-trip test: it asks whether a generated command parses back into the request it came from,
 * and a ledger has no bearing on that.
 */
export function parseCommand(text: string): ParsedRequest | null {
	return importCommand(text)?.request ?? null;
}

// ============================================================================
// Builder - accumulates state and resolves it into a ParsedRequest
// ============================================================================

interface Builder {
	url: string;
	method: HttpMethod | null;
	headers: Array<{ key: string; value: string }>;
	/**
	 * Lowercased names of the headers the command asked curl to leave out
	 * (`-H 'Name:'`), which is the stored `disabledSystemHeaders` list - see
	 * `removeHeader`.
	 */
	removedHeaders: string[];
	/** `-d` / `--data*`, `--data-urlencode` and `--json` text, in the order the command wrote it. */
	dataPieces: DataPiece[];
	formParts: FormPart[]; // -F
	/**
	 * `-d @path` and its kin, in order: a body the command reads from a file.
	 * Only a lone one becomes a `binary` body - see `resolve`.
	 */
	dataFiles: Array<{ flag: string; src: string }>;
	/**
	 * curl `-T <path>`: the file uploaded as the whole body. Empty for an
	 * upload from standard input, which still makes the request a PUT.
	 */
	uploadPath: string | null;
	forceGet: boolean; // -G
	jsonShortcut: boolean; // curl --json
	basic: { username: string; password: string } | null;
	/** `--digest` / `--ntlm` beside `-u` - which scheme the credentials are for. */
	authScheme: "digest" | "ntlm" | null;
	bearer: string | null; // curl --oauth2-bearer
	stream: boolean; // -N / --no-buffer
	insecure: boolean; // curl -k / --insecure, wget --no-check-certificate
	followRedirects: boolean; // curl -L / --location
	maxRedirects: number; // curl --max-redirs
	/** curl `-m` / wget `-T`, in ms; null when the command stated none we can carry. */
	timeoutMs: number | null;
	/**
	 * Bare tokens the command line carried, in order - the URL is one of
	 * these, but which one is not known until every token has been read
	 * (issue #1445): an unknown flag's swallowed value is a bare token too.
	 */
	positionals: string[];
	/** Flags carrying a value that this parser skipped - see `DroppedFlag`. */
	dropped: DroppedFlag[];
}

/** Which flag a piece of body text came from: each is read, joined and encoded by its own rule. */
interface DataPiece {
	kind: "data" | "urlencode" | "json";
	text: string;
}

function newBuilder(): Builder {
	return {
		url: "",
		positionals: [],
		method: null,
		headers: [],
		removedHeaders: [],
		dataPieces: [],
		formParts: [],
		dataFiles: [],
		uploadPath: null,
		forceGet: false,
		jsonShortcut: false,
		basic: null,
		authScheme: null,
		bearer: null,
		stream: false,
		insecure: false,
		// curl's own default: a command with no `-L` does not follow redirects, unlike Vayu
		// (#1445); `parseWget` overrides this to match wget's opposite default.
		followRedirects: false,
		maxRedirects: DEFAULT_MAX_REDIRECTS,
		timeoutMs: null,
		dropped: [],
	};
}

/**
 * Record a flag whose value was read off the command line and thrown away. Called from the one
 * place a value-carrying flag is skipped, so the ledger is a *consequence* of the skip sets, not a
 * second list beside them: a flag that gets mapped leaves the set, stops reaching here and drops
 * out of the ledger with no edit here. Deduplicated by flag, because a command may name the same
 * one twice and one notice per flag is the point.
 */
function recordDropped(
	b: Builder,
	flag: string,
	override?: { what: string; pointer?: DisclosurePointer }
): void {
	if (b.dropped.some((entry) => entry.flag === flag)) return;
	// `-T` is the one flag curl and wget disagree about (an upload vs. a
	// timeout), so neither is in the shared table: a call that knows its own
	// wording passes it in.
	const info = override ?? DROPPED_FLAG_INFO[flag];
	b.dropped.push({
		flag,
		what: info?.what ?? "was not carried over",
		...(info?.pointer ? { pointer: info.pointer } : {}),
	});
}

/**
 * `-X` / `--request` / `--method`. The method is the one field with a closed
 * set of values, so a name the shell would fill in (`-X "$VERB"`) is not
 * uppercased into a method that does not exist: the flag is disclosed and the
 * method comes from the rest of the command.
 */
function setMethod(b: Builder, flag: string, raw: string): void {
	if (containsVariableToken(raw)) {
		recordDropped(b, flag, {
			what: "set the method from a variable, which an imported request cannot carry",
		});
		return;
	}
	b.method = raw.toUpperCase() as HttpMethod;
}

/** Is the value a file reference whose *contents* we cannot read (`@path`)? */
function isFileRef(value: string): boolean {
	return value.startsWith("@");
}

/** An explicit scheme, e.g. `https://` - curl's own URL syntax, not just ours. */
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
/**
 * A bare `host[:port][/path]` with no scheme: curl accepts one (it assumes `http://`), so a
 * hostname shape counts too. Requires a dotted, letter-ending label (`example.com`) or `localhost`:
 * a lone digit or word is a valid `new URL()` host once a scheme is assumed, which would make an
 * unrelated flag value such as `5` or `bar` look like a URL too.
 */
const BARE_HOST_RE =
	/^(localhost|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(:\d+)?(\/\S*)?$/i;

function looksLikeUrl(token: string): boolean {
	return URL_SCHEME_RE.test(token) || BARE_HOST_RE.test(token);
}

/**
 * Choose the URL among the command's bare positional tokens, and ledger every other one as an
 * ignored argument. The first URL-shaped token wins, not the first bare one: an unknown flag whose
 * value this parser has no case for consuming (`--retry-delay 5`) leaves that value as a bare
 * token, which would otherwise beat the real URL into the slot (#1445). A swallowed value loses
 * wherever it lands and is disclosed instead of imported. With no URL-shaped token the first token
 * is used, for a command with no recognizable URL at all.
 */
function pickUrl(b: Builder): string {
	const urlIndex = b.positionals.findIndex(looksLikeUrl);
	const chosenIndex = urlIndex === -1 ? 0 : urlIndex;
	b.positionals.forEach((token, i) => {
		if (i !== chosenIndex) recordDropped(b, token, { what: "was ignored as an argument" });
	});
	return b.positionals[chosenIndex] ?? "";
}

/**
 * Add a header row the command writes out. curl sends the last thing a command
 * says about a name, so a row also lifts an earlier `-H 'Name:'` removal.
 */
function pushHeader(b: Builder, key: string, value: string): void {
	const lower = key.toLowerCase();
	b.removedHeaders = b.removedHeaders.filter((name) => name !== lower);
	b.headers.push({ key, value });
}

/**
 * `-H 'Name:'`: leave out a header curl would add itself. In Vayu that is a
 * stored `disabledSystemHeaders` entry, which the engine honours on every send
 * (#3220). The same last-one-wins rule as `pushHeader`: rows already written
 * for the name go, because the command ends by removing it.
 */
function removeHeader(b: Builder, name: string, flag: string): void {
	const lower = name.toLowerCase();
	const hadRows = hasHeaderRow(b, lower);
	b.headers = b.headers.filter((row) => row.key.toLowerCase() !== lower);
	// The engine reads a stored opt-out for the headers it adds itself. Any
	// other name with no row of ours to drop would import as an opt-out that
	// changes nothing, so the paste says so (the engine also refuses a name
	// that is not an RFC 9110 token).
	if (!HEADER_TOKEN.test(name) || (!hadRows && !ENGINE_DEFAULT_HEADERS.has(lower))) {
		recordDropped(b, flag, {
			what: `asked curl to leave out its ${name} header, which an imported request cannot say`,
		});
		return;
	}
	if (!b.removedHeaders.includes(lower)) b.removedHeaders.push(lower);
}

/** The headers the engine adds itself and `suppressed_default_headers` can refuse (`default_headers.cpp`, `curl_utils.cpp`). */
const ENGINE_DEFAULT_HEADERS = new Set([
	"accept",
	"accept-encoding",
	"content-type",
	"expect",
	"user-agent",
	"x-vayu-request-id",
]);

/** RFC 9110 token. */
const HEADER_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

function isRemoved(b: Builder, name: string): boolean {
	return b.removedHeaders.includes(name.toLowerCase());
}

function addHeader(b: Builder, raw: string): void {
	const idx = raw.indexOf(":");
	if (idx === -1) return;
	const key = raw.slice(0, idx).trim();
	const value = raw.slice(idx + 1).trim();
	if (key) pushHeader(b, key, value);
}

/**
 * curl's `-H`, which gives two more spellings than `Name: value` a meaning: `Name;` sends the
 * header with no value (an enabled row with an empty value, which the engine sends as such), and
 * `Name:` with nothing after the colon asks curl to leave out a header it would add itself, which
 * imports as a stored opt-out rather than an empty row (#3220, #3194).
 */
function addCurlHeader(b: Builder, flag: string, raw: string): void {
	// `-H @file` reads whole header lines from a file, which a paste cannot see.
	if (raw.startsWith("@")) {
		recordDropped(b, flag, { what: "read its headers from a file" });
		return;
	}
	const idx = raw.indexOf(":");
	if (idx === -1) {
		const name = raw.endsWith(";") ? raw.slice(0, -1).trim() : "";
		if (name) pushHeader(b, name, "");
		return;
	}
	const name = raw.slice(0, idx).trim();
	if (name && !raw.slice(idx + 1).trim()) {
		removeHeader(b, name, `-H '${raw.trim()}'`);
		return;
	}
	addHeader(b, raw);
}

/**
 * curl `-m` / `--max-time` and wget `-T` / `--timeout`: the whole-request limit, in seconds with
 * decimals allowed (what the generated `--max-time` writes), stored as the request's `timeout` in
 * ms inside the engine's range, which refuses anything outside with a 400. Zero is curl's "no
 * limit" and the engine refuses 0, so it and any non-number import no timeout and are disclosed.
 */
function setTimeoutSeconds(b: Builder, flag: string, raw: string): void {
	const seconds = Number.parseFloat(raw);
	if (!(seconds > 0)) {
		recordDropped(b, flag, {
			what: "set a total timeout that is not a positive number of seconds",
		});
		return;
	}
	const ms = Math.round(seconds * 1000);
	b.timeoutMs = Math.min(MAX_REQUEST_TIMEOUT_MS, Math.max(MIN_REQUEST_TIMEOUT_MS, ms));
}

function setBasicAuth(b: Builder, raw: string): void {
	const idx = raw.indexOf(":");
	if (idx === -1) {
		b.basic = { username: raw, password: "" };
	} else {
		b.basic = { username: raw.slice(0, idx), password: raw.slice(idx + 1) };
	}
}

function toItems(pairs: Array<{ key: string; value: string }>): KeyValueItem[] {
	return pairs.map(({ key, value }) => ({ id: generateId(), key, value, enabled: true }));
}

/**
 * One `-F` part. A file part is `name=@path`, optionally with curl's per-part
 * `;type=` and `;filename=` modifiers - the same three things Vayu's own file
 * row carries, which is why the command round-trips.
 */
interface FormPart {
	key: string;
	value: string;
	src?: string;
	fileName?: string;
	contentType?: string;
}

/**
 * `-F name=@path;type=image/png;filename=avatar.png` → a file part (#393), so a command that
 * uploads a file does not import as one that posts the literal text `@path`. The path is kept as
 * written (it names a file on whoever's machine the command came from) and carries no trust flag,
 * so the editor marks it until the engine answers for it (`lib/file-trust.ts`).
 *
 * `<path` (curl's "read the file as the value" form) is deliberately NOT a file part: the file's
 * *contents* become the field value, a text part whose text this parser cannot read.
 * `addFormPart` skips it and says so.
 */
function formPart(key: string, raw: string): FormPart | null {
	if (!raw.startsWith("@")) return textPart(key, raw);
	// Modifiers are `;name=value` after the path. A `;` inside a quoted path is
	// not something curl supports either, so splitting on it is faithful.
	const [pathPart, ...modifiers] = raw.slice(1).split(";");
	const src = pathPart.trim();
	if (!src) return null;
	const part: FormPart = { key, value: "", src };
	for (const modifier of modifiers) {
		const eq = modifier.indexOf("=");
		if (eq === -1) continue;
		const name = modifier.slice(0, eq).trim().toLowerCase();
		const setting = modifier.slice(eq + 1).trim();
		if (name === "type") part.contentType = setting;
		if (name === "filename") part.fileName = setting;
	}
	part.fileName ??= fileBaseName(src);
	return part;
}

/** One `-F name=value`: a part for the form, or a ledger entry for a value read from a file. */
function addFormPart(b: Builder, flag: string, key: string, raw: string): void {
	if (raw.startsWith("<")) {
		recordDropped(b, flag, { what: "read a field's value from a file" });
		return;
	}
	const part = formPart(key, raw);
	if (part) b.formParts.push(part);
}

/**
 * A text `-F` value: `v`, or a typed one, `v;type=application/json` or `"v";type=...`, the
 * double-quoted form curl reads as text whatever it starts with (`\` and `\"` the only escapes,
 * #2539). A bare value runs to the first `;` and may hold quotes itself, as in
 * `meta={"x":1};type=...` (#3194). The type takes the rest of the word, as curl does, so
 * `;charset=` parameters stay inside it. Anything else is literal text.
 */
function textPart(key: string, raw: string): FormPart {
	const typed = /^(?:"((?:[^"\\]|\\.)*)"|([^;]*));type=(.+)$/is.exec(raw);
	if (!typed) return { key, value: raw };
	const [, quoted, bare, contentType] = typed;
	const value = quoted === undefined ? bare : quoted.replace(/\\(.)/gs, "$1");
	return { key, value, contentType: contentType.trim() };
}

/** `-F` parts as editor rows, files included. */
function toFormItems(parts: FormPart[]): KeyValueItem[] {
	return parts.map((part) => ({
		id: generateId(),
		key: part.key,
		value: part.value,
		enabled: true,
		...(part.src
			? {
					type: "file" as const,
					src: part.src,
					fileName: part.fileName,
					...(part.contentType ? { contentType: part.contentType } : {}),
				}
			: part.contentType
				? { contentType: part.contentType }
				: {}),
	}));
}

function findHeader(b: Builder, name: string): string | undefined {
	const lower = name.toLowerCase();
	return b.headers.find((h) => h.key.toLowerCase() === lower)?.value;
}

/** A row exists for the name, a blank one included (`findHeader` reads `""` as absent). */
function hasHeaderRow(b: Builder, name: string): boolean {
	const lower = name.toLowerCase();
	return b.headers.some((h) => h.key.toLowerCase() === lower);
}

/** The data flags whose `@file` curl reads with newlines stripped. */
const STRIPS_NEWLINES = new Set(["-d", "--data", "--data-ascii"]);

/**
 * The file a command sends as its whole body, or null. `-T` wins outright: curl sends the upload
 * and nothing else. Otherwise a body read from a file is one only when it is the command's *only*
 * data: curl joins every `-d` with `&`, and one file reference cannot say a file's bytes spliced
 * between text parts. Anything else keeps the text parts and discloses each file part, as `-G` does
 * (its data becomes the query, and a file's contents cannot).
 */
function wholeBodyFile(b: Builder): string | null {
	if (b.uploadPath !== null) return b.uploadPath || null;
	const lone =
		b.dataFiles.length === 1 &&
		b.dataPieces.length === 0 &&
		!b.jsonShortcut &&
		!b.forceGet &&
		b.formParts.length === 0;
	if (lone) {
		const [only] = b.dataFiles;
		if (STRIPS_NEWLINES.has(only.flag)) {
			// curl's `-d @file` strips carriage returns and newlines from the
			// file; only `--data-binary` sends it as is. Vayu always sends the
			// bytes unchanged, so the difference is said rather than imitated.
			recordDropped(b, only.flag, {
				what: "strips newlines from its body file; Vayu sends the file unchanged",
			});
		}
		return only.src;
	}
	for (const file of b.dataFiles) {
		recordDropped(b, file.flag, {
			what: "read part of the body from a file, which cannot be combined with other body data",
		});
	}
	return null;
}

/**
 * curl `-T`'s URL rule: a URL with no file name in its path (none at all, or
 * one ending in `/`) gets the local file's name appended, so the command
 * uploads to `…/dir/a.bin`, not `…/dir/`.
 */
function withUploadName(url: string, path: string): string {
	const name = encodeURIComponent(fileBaseName(path));
	const cut = url.search(/[?#]/);
	const base = cut === -1 ? url : url.slice(0, cut);
	const rest = cut === -1 ? "" : url.slice(cut);
	if (base.endsWith("/")) return `${base}${name}${rest}`;
	// Scheme and authority with no path at all: `https://host[:port]`.
	if (/^[a-z][a-z0-9+.-]*:\/\/[^/]*$/i.test(base)) return `${base}/${name}${rest}`;
	return url;
}

function resolve(b: Builder): ParsedArguments {
	// --- URL + params -------------------------------------------------------
	let url = b.url || pickUrl(b);
	if (b.uploadPath) url = withUploadName(url, b.uploadPath);

	// -G moves every data piece onto the query string as params.
	const query = b.forceGet ? joinPieces(b.dataPieces) : "";
	if (query) url += (url.includes("?") ? "&" : "?") + query;
	// The query, then a path row per `:name` segment (issue #1764) - a URL with
	// none gets none.
	const params = paramsFromUrl(url);

	// --- method -------------------------------------------------------------
	const bodyFile = wholeBodyFile(b);
	const hasBody = b.dataPieces.length > 0 || b.jsonShortcut || bodyFile !== null;
	const hasForm = b.formParts.length > 0;
	let method: HttpMethod;
	if (b.method) {
		method = b.method;
	} else if (b.forceGet) {
		method = "GET";
	} else if (b.uploadPath !== null) {
		method = "PUT";
	} else if (hasBody || hasForm) {
		method = "POST";
	} else {
		method = "GET";
	}

	// --- headers + auth -----------------------------------------------------
	const headers = b.headers.slice();
	if (b.jsonShortcut) {
		if (!hasHeaderRow(b, "content-type") && !isRemoved(b, "content-type"))
			headers.push({ key: "Content-Type", value: "application/json" });
		if (!hasHeaderRow(b, "accept") && !isRemoved(b, "accept"))
			headers.push({ key: "Accept", value: "application/json" });
	}
	// The header the Event stream toggle arms, through the same rule: a command that already
	// declares an Accept keeps what it wrote, because a silent override would send a request the
	// pasted command never described. `autoHeaderToAdd` rather than a fourth copy of that check: a
	// hand-rolled copy of a primitive does not receive the primitive's fixes.
	if (b.stream) {
		const accept = autoHeaderToAdd(
			ACCEPT_HEADER,
			SSE_ACCEPT,
			headers.map((h) => ({ ...h, enabled: true }))
		);
		if (accept && !isRemoved(b, ACCEPT_HEADER))
			headers.push({ key: ACCEPT_HEADER, value: accept });
	}

	// Bearer (curl --oauth2-bearer) wins over basic if both are somehow present,
	// mirroring curl sending the last-set Authorization scheme.
	let auth: ParsedRequest["auth"] = { mode: "none" };
	if (b.bearer !== null) {
		auth = { mode: "bearer", token: b.bearer };
	} else if (b.basic && b.authScheme) {
		// `--digest` / `--ntlm` beside `-u` name a different scheme for the same credentials
		// (#1445). As `basic` they would send an Authorization header the challenge never asked
		// for, not the stored-but-unresolved mode the auth editor warns about
		// (`isUneditableAuthMode`).
		auth = {
			mode: b.authScheme,
			config: { username: b.basic.username, password: b.basic.password },
		};
	} else if (b.basic) {
		auth = { mode: "basic", username: b.basic.username, password: b.basic.password };
	}

	// --- body ---------------------------------------------------------------
	const { fields, curlDefaultType } = resolveBody(b, bodyFile);
	if (curlDefaultType) headers.push({ key: "Content-Type", value: FORM_MEDIA_TYPE });

	return {
		request: {
			method,
			url,
			params,
			headers: toItems(headers),
			disabledSystemHeaders: b.removedHeaders,
			...fields,
			auth,
			stream: b.stream,
			// `-k` says "do not verify", so the stored field is its inverse. Mapped, not skipped
			// (#706): a pasted command that turns verification off described a host whose
			// certificate does not verify, and importing it as a verifying request fails the first
			// send for a reason the command already named.
			verifySSL: !b.insecure,
			followRedirects: b.followRedirects,
			maxRedirects: b.maxRedirects,
			...(b.timeoutMs === null ? {} : { timeout: b.timeoutMs }),
		},
		dropped: b.dropped,
	};
}

const FORM_MEDIA_TYPE = "application/x-www-form-urlencoded";

type BodyFields = Pick<
	ParsedRequest,
	"bodyMode" | "body" | "formData" | "urlEncoded" | "binaryFile"
>;

interface ResolvedBody {
	fields: BodyFields;
	/**
	 * curl labels `-d` data it was given no Content-Type for as a form
	 * (`FORM_MEDIA_TYPE`), whatever the data is. True when the body imports as
	 * something other than rows and the command declared nothing, so the
	 * request carries the row curl would have sent.
	 */
	curlDefaultType: boolean;
}

function bodyFields(partial: Partial<BodyFields>): BodyFields {
	return {
		bodyMode: "none",
		body: "",
		formData: [],
		urlEncoded: [],
		binaryFile: noFile(),
		...partial,
	};
}

/** A body held verbatim as one text blob (`json`, `xml` or `text` mode). */
function verbatimBody(b: Builder, bodyMode: BodyMode, curlDefaultType = false): ResolvedBody {
	return {
		fields: bodyFields({ bodyMode, body: joinPieces(b.dataPieces) }),
		curlDefaultType,
	};
}

function formRows(b: Builder): ResolvedBody {
	const pairs = b.dataPieces.flatMap((piece) =>
		piece.kind === "urlencode" ? [splitUrlEncodePiece(piece.text)] : parseFormPairs(piece.text)
	);
	return {
		fields: bodyFields({ bodyMode: "x-www-form-urlencoded", urlEncoded: toItems(pairs) }),
		curlDefaultType: false,
	};
}

/** What the command sends as its body: a file, `-F` parts, or the data pieces, in that order of precedence. */
function resolveBody(b: Builder, bodyFile: string | null): ResolvedBody {
	if (bodyFile !== null) {
		// The Content-Type a `-H` declared stays a header row, which outranks
		// anything the file itself could declare, so the file carries none.
		const binaryFile = { src: bodyFile, fileName: fileBaseName(bodyFile) };
		return { fields: bodyFields({ bodyMode: "binary", binaryFile }), curlDefaultType: false };
	}
	if (b.formParts.length > 0) {
		const formData = toFormItems(b.formParts);
		return { fields: bodyFields({ bodyMode: "form-data", formData }), curlDefaultType: false };
	}
	// -G put every piece on the URL, so there is nothing left to send.
	const noData = b.dataPieces.length === 0 && !b.jsonShortcut;
	if (b.forceGet || noData) return { fields: bodyFields({}), curlDefaultType: false };
	return resolveDataBody(b);
}

/**
 * The data pieces as a body. curl applies its form default only to a command that declares no
 * Content-Type, so a declared type decides the mode and the form-shape guess is for the rest.
 */
function resolveDataBody(b: Builder): ResolvedBody {
	const declared = hasHeaderRow(b, "content-type");
	const media = mediaTypeOf(findHeader(b, "content-type") ?? "");
	if (b.jsonShortcut || (declared && isJsonType(media))) return verbatimBody(b, "json");
	if (declared && `${media.type}/${media.subtype}` === FORM_MEDIA_TYPE) {
		// The header row stays either way; only form-shaped data has rows to offer, and a JSON blob
		// under the form type would otherwise become one mangled row.
		return isFormShaped(b) ? formRows(b) : verbatimBody(b, "text");
	}
	if (declared) return verbatimBody(b, isXmlType(media) ? "xml" : "text");
	// A command that declares nothing sends the data as a form (curl.1). Form-shaped data lands
	// as editable rows, like Postman and Bruno do, rather than one opaque blob; anything else
	// stays text under the form type curl would have labelled it with.
	if (isFormShaped(b)) return formRows(b);
	return verbatimBody(b, "text", !isRemoved(b, "content-type"));
}

/** Data that reads as form fields: any `--data-urlencode` piece, or `key=value` pairs. */
function isFormShaped(b: Builder): boolean {
	return (
		b.dataPieces.some((piece) => piece.kind === "urlencode") ||
		looksLikeFormData(joinPieces(b.dataPieces))
	);
}

type MediaType = ReturnType<typeof mediaTypeOf>;

function isJsonType({ type, subtype, suffix }: MediaType): boolean {
	return type === "application" && (subtype === "json" || suffix === "json");
}

function isXmlType({ name, suffix }: MediaType): boolean {
	return name === "xml" || suffix === "xml";
}

/**
 * Does the joined `-d` data look like x-www-form-urlencoded content
 * (`key=value` pairs joined by `&`), as opposed to a raw JSON/text blob?
 * Every `&`-segment must carry a non-empty key before its `=`. A leading
 * `{`/`[` (JSON) short-circuits to false.
 */
function looksLikeFormData(data: string): boolean {
	const trimmed = data.trim();
	if (!trimmed || trimmed.startsWith("{") || trimmed.startsWith("[")) return false;
	return trimmed
		.split("&")
		.filter(Boolean)
		.every((pair) => pair.indexOf("=") > 0);
}

/**
 * The pieces as the wire writes them, in command order: `&` between them, as curl joins `-d`
 * data, except that two `--json` pieces are one document and meet with nothing between. It is
 * what `-G` appends to the URL and what a body with a declared non-form type sends.
 */
function joinPieces(pieces: DataPiece[]): string {
	return pieces.reduce((joined, piece, i) => {
		const glued = i > 0 && piece.kind === "json" && pieces[i - 1].kind === "json";
		const text = piece.kind === "urlencode" ? encodeUrlEncodePiece(piece.text) : piece.text;
		return joined + (i === 0 || glued ? "" : "&") + text;
	}, "");
}

/**
 * Decode one component of an `application/x-www-form-urlencoded` body: `+` is a space, then the
 * percent-escapes are decoded (`%2B` is the plus that was meant). The engine reads a form body
 * the same way (`percent_decode`, `form_body.cpp`), and `decodeURIComponent` alone leaves `+`
 * alone, which sent `scope=read+write` back out as `read%2Bwrite`. A piece holding a
 * `{{variable}}` or a malformed escape stays as written.
 */
function decodeFormComponent(piece: string): string {
	if (piece.includes("{{")) return piece;
	try {
		return decodeURIComponent(piece.replace(/\+/g, " "));
	} catch {
		return piece;
	}
}

/**
 * Split `-d`/`--data*` text into pairs, for the urlencoded bodies these are read as (an explicit
 * Content-Type, or the form-shaped heuristic).
 *
 * curl sends `-d`'s bytes on the wire exactly as written, so a `%20` in one is already the wire's
 * own percent-escape of the logical value. It is decoded here, so the stored value matches what
 * every other urlencoded body row in the app holds (decoded; encoded once, at send or codegen
 * time). Query params are the exception: they are kept raw (#1771). Stored undecoded,
 * `-d 'b=x%20y'` would be encoded twice, coming back out through `--data-urlencode` as `x%2520y`
 * (#1445).
 */
function parseFormPairs(text: string): Array<{ key: string; value: string }> {
	return text
		.split("&")
		.filter(Boolean)
		.map((piece) => {
			const idx = piece.indexOf("=");
			if (idx === -1) return { key: decodeFormComponent(piece), value: "" };
			return {
				key: decodeFormComponent(piece.slice(0, idx)),
				value: decodeFormComponent(piece.slice(idx + 1)),
			};
		});
}

/**
 * One `--data-urlencode` occurrence as a pair. It is one whole `name=content` pair: its value is
 * not split on `&` the way `-d`'s form-shaped content is, and curl encodes the value itself when
 * the command runs, so what the user typed is the logical (unencoded) value and is kept verbatim
 * (#1445: `--data-urlencode 'q=café au lait & more'` is one field named `q`, not two).
 */
function splitUrlEncodePiece(text: string): { key: string; value: string } {
	const idx = text.indexOf("=");
	return idx === -1
		? { key: text, value: "" }
		: { key: text.slice(0, idx), value: text.slice(idx + 1) };
}

const CURL_UNRESERVED_BYTE = /[A-Za-z0-9\-._~]/;

const utf8 = new TextEncoder();

function escapeByte(byte: number): string {
	const char = String.fromCharCode(byte);
	if (CURL_UNRESERVED_BYTE.test(char)) return char;
	return `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
}

/**
 * `curl_easy_escape`: every UTF-8 byte outside `A-Z a-z 0-9 - . _ ~` becomes `%XX`, so a `+` is
 * `%2B` and a `%` is `%25`. It is not the query editor's encoder (`encodeQueryComponent`), which
 * keeps the escapes a user typed. A whole `{{variable}}` token stays, to be resolved at send time.
 */
function curlEscape(text: string): string {
	return mapOutsideTokens(text, (plain) => Array.from(utf8.encode(plain), escapeByte).join(""));
}

/**
 * A `--data-urlencode` piece as curl writes it on the wire: `name=content` with the content
 * escaped and the name as written, `=content` and a bare `content` as the escaped content alone.
 */
function encodeUrlEncodePiece(text: string): string {
	const idx = text.indexOf("=");
	if (idx === -1) return curlEscape(text);
	const content = curlEscape(text.slice(idx + 1));
	return idx === 0 ? content : `${text.slice(0, idx)}=${content}`;
}

/**
 * Is a `--data-urlencode` value a file to read? curl looks for `=` first, so `name=@x` is a field
 * holding the text `@x`; with no `=`, `@file` and `name@file` both read the file.
 */
function isUrlEncodeFileRef(value: string): boolean {
	return !value.includes("=") && value.includes("@");
}

// ============================================================================
// curl
// ============================================================================

/** curl flags that take no value (we skip them). */
const CURL_NOARG = new Set([
	"--compressed",
	"-s",
	"--silent",
	"-v",
	"--verbose",
	"-f",
	"--fail",
	"-S",
	"--show-error",
	"-#",
	"--progress-bar",
	"-O",
	"--remote-name",
	"-j",
	"--junk-session-cookies",
]);

/** curl flags that take a value we ignore. */
const CURL_SKIP_WITH_ARG = new Set([
	"-o",
	"--output",
	"-w",
	"--write-out",
	"--connect-timeout",
	"--retry",
	"--cacert",
	"--cert",
	"-E",
	"--key",
	"-x",
	"--proxy",
	"--resolve",
	"-c",
	"--cookie-jar",
	"-D",
	"--dump-header",
	"--limit-rate",
	"--aws-sigv4",
	"--proxy-user",
]);

/**
 * Every short flag letter `parseCurl` maps or skips, by whether it takes a
 * value. A cluster (`-sSL`, `-XPOST`) is only split when each letter before its
 * value is in one of these; `parseCurl.test.ts` checks each letter listed here
 * is handled by the switch below. A letter added to the switch must be added
 * here by hand, or its cluster stays one disclosed unknown flag.
 */
const CURL_SHORT_NOARG = new Set("IGkLNsvfS#Oj");
const CURL_SHORT_WITH_ARG = new Set("XHAebudFTowmExcD");

/**
 * curl's own reading of a short-flag cluster, as the separate arguments it stands for: boolean
 * letters combine (`-sSL` is `-s -S -L`), and a letter that takes a value ends the cluster and
 * takes the rest of the word as that value when there is any (`-XPOST`, `-ualice:pw`), or else the
 * next argument (`-sSX POST`). The pieces go back through the one switch in `parseCurl`.
 *
 * Null for anything that is not a cluster of letters this parser knows: a lone flag, a `--long`
 * one, or a cluster with an unknown letter, which stays one unknown flag and is disclosed rather
 * than guessed at (guessing that `-Z` takes no value could leave its value to be taken for the
 * URL).
 */
function expandShortCluster(arg: string): string[] | null {
	if (arg.length < 3 || arg[0] !== "-" || arg[1] === "-") return null;
	const pieces: string[] = [];
	for (let at = 1; at < arg.length; at++) {
		const letter = arg[at];
		if (CURL_SHORT_WITH_ARG.has(letter)) {
			pieces.push(`-${letter}`);
			const rest = arg.slice(at + 1);
			if (rest) pieces.push(rest);
			return pieces;
		}
		if (!CURL_SHORT_NOARG.has(letter)) return null;
		pieces.push(`-${letter}`);
	}
	return pieces;
}

function parseCurl(argv: string[]): ParsedArguments {
	const b = newBuilder();
	// Spliced as clusters are met, so a value piece is consumed by its flag and
	// never read here as a flag of its own.
	const args = argv.slice();

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		const cluster = expandShortCluster(arg);
		if (cluster) {
			args.splice(i, 1, ...cluster);
			i--;
			continue;
		}
		const next = () => args[++i];

		// Split combined `--flag=value` form.
		let flag = arg;
		let inlineValue: string | undefined;
		if (arg.startsWith("--") && arg.includes("=")) {
			const eq = arg.indexOf("=");
			flag = arg.slice(0, eq);
			inlineValue = arg.slice(eq + 1);
		}
		const value = () => inlineValue ?? next();

		switch (flag) {
			case "-X":
			case "--request":
				setMethod(b, flag, value());
				break;
			case "-I":
			case "--head":
				b.method = "HEAD";
				break;
			case "-H":
			case "--header":
				addCurlHeader(b, flag, value());
				break;
			case "-A":
			case "--user-agent":
				pushHeader(b, "User-Agent", value());
				break;
			case "-e":
			case "--referer":
				pushHeader(b, "Referer", value());
				break;
			case "-b":
			case "--cookie": {
				// curl reads a value with no `=` as the name of a cookie file, not
				// as cookies: `-b cookies.txt` has nothing to send as a header.
				const v = value();
				if (v.includes("=")) pushHeader(b, "Cookie", v);
				else recordDropped(b, flag, { what: "read cookies from a file" });
				break;
			}
			case "-u":
			case "--user":
				setBasicAuth(b, value());
				break;
			case "--digest":
				b.authScheme = "digest";
				break;
			case "--ntlm":
				b.authScheme = "ntlm";
				break;
			case "--negotiate":
				// SPNEGO/Kerberos - Vayu has no auth mode for it, unlike digest and
				// ntlm, so `-u`'s credentials are disclosed rather than silently
				// relabelled to a scheme they were never for.
				recordDropped(b, flag, {
					what: "authenticated with SPNEGO/Negotiate, which has no matching auth mode here",
				});
				break;
			case "--oauth2-bearer":
				// curl's dedicated OAuth 2.0 bearer flag → Vayu bearer auth.
				b.bearer = value();
				break;
			case "--data-raw":
				// The one data flag that never reads a file: a leading `@` is
				// part of the body.
				b.dataPieces.push({ kind: "data", text: value() });
				break;
			case "-d":
			case "--data":
			case "--data-ascii":
			case "--data-binary": {
				const v = value();
				const src = v.slice(1).trim();
				// `@-` is standard input, which a pasted command cannot supply.
				if (!isFileRef(v)) b.dataPieces.push({ kind: "data", text: v });
				else if (src && src !== "-") b.dataFiles.push({ flag, src });
				else recordDropped(b, flag, { what: "read its body from standard input" });
				break;
			}
			case "--data-urlencode": {
				const v = value();
				if (!isUrlEncodeFileRef(v)) b.dataPieces.push({ kind: "urlencode", text: v });
				else recordDropped(b, flag, { what: "read a field's value from a file" });
				break;
			}
			case "--json": {
				const v = value();
				if (!isFileRef(v)) b.dataPieces.push({ kind: "json", text: v });
				else recordDropped(b, flag, { what: "read its body from a file" });
				b.jsonShortcut = true;
				break;
			}
			case "-F":
			case "--form": {
				const v = value();
				const idx = v.indexOf("=");
				if (idx !== -1) addFormPart(b, flag, v.slice(0, idx), v.slice(idx + 1));
				break;
			}
			case "--form-string": {
				// Always literal, `@` included - that is the whole point of the flag.
				const v = value();
				const idx = v.indexOf("=");
				if (idx !== -1) b.formParts.push({ key: v.slice(0, idx), value: v.slice(idx + 1) });
				break;
			}
			case "-G":
			case "--get":
				b.forceGet = true;
				break;
			case "-T":
			case "--upload-file": {
				// The whole body is the file, sent as a PUT unless `-X` says otherwise. Standard
				// input (`-` or `.`) is the one upload a pasted command cannot carry; it is
				// ledgered with its own text, not through the shared table, because curl's `-T`
				// uploads and wget's means a timeout (#1445).
				const src = value().trim();
				const stdin = !src || src === "-" || src === ".";
				b.uploadPath = stdin ? "" : src;
				if (stdin) {
					recordDropped(b, flag, {
						what: "uploaded standard input as the request body",
					});
				}
				break;
			}
			case "-k":
			case "--insecure":
				b.insecure = true;
				break;
			case "-L":
			case "--location":
				// Mapped, not ledgered (issue #1445): curl does not follow
				// redirects unless told to, so a plain command with no `-L`
				// genuinely means `followRedirects: false`, not "unspecified".
				b.followRedirects = true;
				break;
			case "-m":
			case "--max-time":
				setTimeoutSeconds(b, flag, value());
				break;
			case "--max-redirs": {
				const n = Number.parseInt(value(), 10);
				if (Number.isFinite(n)) b.maxRedirects = n;
				break;
			}
			case "-N":
			case "--no-buffer":
				// curl's unbuffered flag is how a terminal consumes a streaming endpoint, so it is
				// the request's stream setting rather than an output nicety to skip (#575).
				// Round-trips: the curl generator emits it back for a stream-flagged request.
				b.stream = true;
				break;
			case "--url":
				b.url = value();
				break;
			default:
				if (CURL_SKIP_WITH_ARG.has(flag)) {
					// Only the separate-token form has a value to consume. The `--flag=value` form
					// already carries it, and eating the next token there would swallow whatever
					// followed, usually the URL: `curl --proxy=http://p:8080 <url>` would import as
					// nothing at all.
					if (inlineValue === undefined) next();
					recordDropped(b, flag);
				} else if (CURL_NOARG.has(flag)) {
					// no value
				} else if (!flag.startsWith("-")) {
					// A bare token - the URL, or a value an unknown flag swallowed.
					// Which one is not decided here; `pickUrl` sorts it out once
					// every token on the line has been read (issue #1445).
					b.positionals.push(arg);
				} else {
					// A flag this parser has never seen. It may take a value the next token would
					// otherwise become the URL for (#1445): disclosing the gap is safer than
					// guessing at consuming a token that might be the URL itself.
					recordDropped(b, flag);
				}
				break;
		}
	}

	return resolve(b);
}

// ============================================================================
// wget
// ============================================================================

const WGET_NOARG = new Set([
	"-q",
	"--quiet",
	"--continue",
	"-c",
	"--no-verbose",
	"-nv",
	"--content-disposition",
]);

const WGET_SKIP_WITH_ARG = new Set([
	"-o",
	"--output-file",
	"-O",
	"--output-document",
	"-t",
	"--tries",
	"-P",
	"--directory-prefix",
]);

function parseWget(args: string[]): ParsedArguments {
	const b = newBuilder();
	// wget's own default is the opposite of curl's - it follows redirects
	// unless told not to - so the shared builder's curl-shaped default is
	// overridden here rather than in `resolve`, which has no protocol to ask.
	b.followRedirects = true;
	let username: string | undefined;
	let password: string | undefined;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		const next = () => args[++i];

		let flag = arg;
		let inlineValue: string | undefined;
		if (arg.startsWith("--") && arg.includes("=")) {
			const eq = arg.indexOf("=");
			flag = arg.slice(0, eq);
			inlineValue = arg.slice(eq + 1);
		}
		const value = () => inlineValue ?? next();

		switch (flag) {
			case "--method":
				setMethod(b, flag, value());
				break;
			case "--header":
				addHeader(b, value());
				break;
			case "-U":
			case "--user-agent":
				pushHeader(b, "User-Agent", value());
				break;
			case "--referer":
				pushHeader(b, "Referer", value());
				break;
			case "--body-data":
			case "--post-data": {
				b.dataPieces.push({ kind: "data", text: value() });
				break;
			}
			case "--user":
				username = value();
				break;
			case "--password":
				password = value();
				break;
			case "--http-user":
				username = value();
				break;
			case "--http-password":
				password = value();
				break;
			// The file is the body, sent as is - the same `binary` body curl's
			// `--data-binary @file` imports as.
			case "--post-file": {
				const src = value().trim();
				if (src) b.dataFiles.push({ flag, src });
				break;
			}
			// wget's spelling of `-k`, mapped for the same reason and through the same builder
			// field: the two commands resolve into one request, so honouring the intent on one path
			// and eating it on the other is the drift this parser exists to avoid.
			case "--no-check-certificate":
				b.insecure = true;
				break;
			case "-T":
			case "--timeout":
				setTimeoutSeconds(b, flag, value());
				break;
			default:
				if (WGET_SKIP_WITH_ARG.has(flag)) {
					// See the curl branch: `--flag=value` carries its own value, and consuming the
					// next token there would eat the URL.
					if (inlineValue === undefined) next();
					recordDropped(b, flag);
				} else if (WGET_NOARG.has(flag)) {
					// no value
				} else if (!flag.startsWith("-")) {
					// See the curl branch: which bare token is the URL is decided
					// once every token has been read (issue #1445).
					b.positionals.push(arg);
				} else {
					// See the curl branch: an option this parser has never seen is
					// disclosed rather than silently eaten (issue #1445).
					recordDropped(b, flag);
				}
				break;
		}
	}

	if (username !== undefined || password !== undefined) {
		b.basic = { username: username ?? "", password: password ?? "" };
	}

	return resolve(b);
}
