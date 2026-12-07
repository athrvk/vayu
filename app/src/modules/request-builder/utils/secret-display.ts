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
 * ({@link maskResponseBodyFields}): a server that echoes a token in its reply has disclosed it. So
 * do a stream's event rows and joined reply (#4166, {@link maskStreamEvents}), by the MCP server's
 * rule for a secret split across events, and a stored stream's body by the same rule (#4174), so a
 * secret its frames spell out is hidden there as in the rows.
 *
 * Display only. Callers mask what they draw and keep the true text in state, so a replay, a save
 * as example and a baseline still hold the value that was sent. A value rotated since a stored
 * exchange was recorded is not in scope and is drawn as stored.
 */

import type { ResponseHeadersPanelProps } from "@/components/shared/response-viewer";
import { SECRET_UI_MASK, collectSecrets, createSecretMasker } from "@/services/codegen";
import {
	maskSplitSecrets,
	maskStreamBody,
	type MaskedStreamEvents,
	type StreamEnds,
} from "@/lib/split-secret-mask";
import type { HeaderLine, RedirectHop, StreamEndReason, StreamEvent } from "@/types/domain";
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
 * masked too. With @p stream, the body is a stored stream's and its events as stored and as the
 * Events tab masks them, so the text takes the split rule the rows do (`maskStreamBody`, #4174) and
 * the bytes its runs. A field nothing matched comes back as the same value, `rawBytes` as the same
 * object, so a memo keyed on it downstream holds.
 */
export function maskResponseBodyFields(
	masker: SecretMasker | undefined,
	fields: ResponseBodyFields,
	cut: boolean | undefined,
	stream?: MaskedStreamEvents
): ResponseBodyFields {
	const { body, bodyRaw, rawBytes } = fields;
	if (!masker) return { body, bodyRaw, rawBytes };
	const maskText = (text: string) =>
		stream
			? maskStreamBody(text, stream, masker.splitRule, cut === true)
			: maskStoredText(masker, text, cut);
	const maskedBody = maskText(body);
	return {
		body: maskedBody,
		bodyRaw: bodyRaw === body ? maskedBody : bodyRaw && maskText(bodyRaw),
		rawBytes: rawBytes && maskResponseBytes(masker, rawBytes, cut, stream !== undefined),
	};
}

/**
 * The @p stream of {@link maskResponseBodyFields} for a `text/event-stream` body stored with no
 * events beside it, a saved example's (#4174): no row maps a frame, so `maskStreamBody` masks every
 * form and every run of four or more characters of a secret value through the whole body. One
 * shared list, so a memo keyed on it holds.
 */
export const STREAM_WITHOUT_EVENTS: MaskedStreamEvents = { raw: [], masked: [] };

function maskResponseBytes(
	masker: SecretMasker,
	rawBytes: ResponseBytes,
	cut: boolean | undefined,
	streamed: boolean
): ResponseBytes {
	const data = streamed
		? masker.applyStreamBytes(rawBytes.data, cut === true)
		: maskStoredBytes(masker, rawBytes.data, cut);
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

/** A stream's events as the Events tab draws them: the rows, and the reply a stream text path read. */
export interface StreamEventsShown {
	events: StreamEvent[];
	streamText: string | undefined;
}

/**
 * Where a stored `events` list stops (#4166), the MCP server's rule for a stored node: it did not
 * end whole when the list is a prefix (`eventsTruncated`), a cap cut the body it is parsed from
 * (@p bodyCut), or the stream ended for a reason other than `completed`. A load sample and a step
 * store no reason, so an absent one cuts nothing by itself. A cut list's last item is the frame the
 * cut ended.
 */
export function storedStreamEnds(stored: {
	eventsTruncated?: boolean;
	bodyCut?: boolean;
	endReason?: StreamEndReason;
}): StreamEnds {
	const { eventsTruncated, bodyCut, endReason } = stored;
	const cut =
		!!eventsTruncated || !!bodyCut || (endReason !== undefined && endReason !== "completed");
	return { lastCut: cut, endedWhole: !cut };
}

/**
 * A stored stream's events as stored and as the Events tab masks them, which the body they are
 * parsed from reads with (#4174, {@link maskResponseBodyFields}); undefined for a response that did
 * not stream. For a surface that masks a stored response once, with no Events tab beside it to
 * share the list's masking.
 */
export function storedStreamMasking(
	masker: SecretMasker,
	stored: {
		events?: StreamEvent[];
		eventsTruncated?: boolean;
		bodyCapped?: boolean;
		bodyTruncated?: boolean;
		streamEndReason?: StreamEndReason;
	}
): MaskedStreamEvents | undefined {
	const { events, eventsTruncated, bodyCapped, bodyTruncated, streamEndReason } = stored;
	if (!events) return undefined;
	const bodyCut = bodyCapped || bodyTruncated;
	const ends = storedStreamEnds({ eventsTruncated, bodyCut, endReason: streamEndReason });
	const masked = maskStreamEvents(masker, { events, streamText: undefined }, ends).events;
	return { raw: events, masked };
}

/**
 * Where a live list stops, the MCP server's rule for a streamed read: whole only once the server
 * closed it (`completed`), so while it is open a secret's prefix at the end of the reply is masked.
 * Its last event carries no cut marker of its own.
 */
export function liveStreamEnds(endReason: StreamEndReason | null | undefined): StreamEnds {
	return { lastCut: false, endedWhole: endReason === "completed" };
}

/** @p text masked as cut text when @p cut, an absent one left absent. */
function maskOptional(masker: SecretMasker, text: string | undefined, cut: boolean | undefined) {
	return text === undefined ? undefined : maskStoredText(masker, text, cut);
}

/**
 * One event with each secret value masked in its `data`, `event`, `sourceId` and `text`, each as
 * cut text when @p cut (the frame a cut stream body ended) and `data` also under `dataTruncated`.
 * The event itself when nothing matched, so a row memoized on it does not draw again.
 */
function maskEventMembers(masker: SecretMasker, event: StreamEvent, cut: boolean): StreamEvent {
	const data = maskStoredText(masker, event.data, cut || event.dataTruncated);
	const name = maskStoredText(masker, event.event, cut);
	const text = maskOptional(masker, event.text, cut);
	const sourceId = maskOptional(masker, event.sourceId, cut);
	const unchanged =
		data === event.data &&
		name === event.event &&
		text === event.text &&
		sourceId === event.sourceId;
	if (unchanged) return event;
	return {
		...event,
		data,
		event: name,
		...(text !== undefined && { text }),
		...(sourceId !== undefined && { sourceId }),
	};
}

/**
 * @p shown with each secret value masked (#4166): every event by whole values, then by the split
 * rule the MCP server reads with (`maskSplitSecrets`), and the joined `streamText` as cut text
 * unless the stream ended whole. A row nothing reached keeps its object. Under no masker, or one
 * with no secret, @p shown comes back as given. Display only: the caller keeps the true events.
 */
export function maskStreamEvents(
	masker: SecretMasker | undefined,
	shown: StreamEventsShown,
	ends: StreamEnds
): StreamEventsShown {
	if (!masker || masker.splitRule.forms.length === 0) return shown;
	const { events, streamText } = shown;
	const last = events.length - 1;
	const oneByOne = events.map((event, at) =>
		maskEventMembers(masker, event, ends.lastCut && at === last)
	);
	return {
		events: maskSplitSecrets(events, oneByOne, masker.splitRule, ends),
		streamText: maskOptional(masker, streamText, !ends.endedWhole),
	};
}

/**
 * A list's masking ({@link maskStreamEvents}), kept so the next list, the same one grown at its end,
 * masks only what its new events can reach ({@link extendStreamEventsMask}).
 */
export interface StreamEventsMasking {
	from: StreamEventsShown;
	ends: StreamEnds;
	shown: StreamEventsShown;
}

/** Whether @p next is @p previous with events appended, as a live list grows. */
function growsAtEnd(previous: readonly StreamEvent[], next: readonly StreamEvent[]): boolean {
	const last = previous.length - 1;
	return (
		next.length >= previous.length && next[0] === previous[0] && next[last] === previous[last]
	);
}

/**
 * Walking back from @p end, the first index whose events hold the last @p reach code units of both
 * the joined `text` and the joined `data` before @p end; 0 when the list holds fewer.
 */
function reachStart(events: readonly StreamEvent[], end: number, reach: number): number {
	let at = end;
	let text = 0;
	let data = 0;
	while (at > 0 && (text < reach || data < reach)) {
		at--;
		text += events[at].text?.length ?? 0;
		data += events[at].data.length;
	}
	return at;
}

/**
 * @p from masked as {@link maskStreamEvents} masks it, reusing @p previous when @p from is its list
 * grown at the end: a live stream lands a batch every few hundred milliseconds, and masking its
 * whole list per batch costs time in its length. No match is longer than the longest spelling, so
 * an appended event, and a tail that moved, reach back at most that many code units of the joined
 * `text` and `data`. The events before that keep their previous masking; the rest are masked again
 * with that many units before them for context, which every span reaching them starts within. The
 * result equals masking the whole list. A list whose last event is cut is masked whole.
 */
export function extendStreamEventsMask(
	previous: StreamEventsMasking | undefined,
	masker: SecretMasker,
	from: StreamEventsShown,
	ends: StreamEnds
): StreamEventsMasking {
	const reusable =
		previous !== undefined &&
		!ends.lastCut &&
		!previous.ends.lastCut &&
		growsAtEnd(previous.from.events, from.events);
	if (!reusable) return { from, ends, shown: maskStreamEvents(masker, from, ends) };
	const reach = masker.splitRule.forms[0]?.length ?? 0;
	const stable = reachStart(previous.from.events, previous.from.events.length, reach);
	const context = reachStart(from.events, stable, reach);
	const redone = maskStreamEvents(
		masker,
		{ events: from.events.slice(context), streamText: from.streamText },
		ends
	);
	const events = [
		...previous.shown.events.slice(0, stable),
		...redone.events.slice(stable - context),
	];
	return { from, ends, shown: { events, streamText: redone.streamText } };
}
