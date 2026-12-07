/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The rule for a secret split across a stream's events (#4162, #4163, #4166), applied after each
 * event is masked on its own by whole values: a server that sends a secret token by token (`glob-`,
 * `sec`, `ret-1`) leaves no whole spelling of it in any one event.
 *
 * - With text offsets (an event's `text`, what a stream text path read), the joined `text` is
 *   searched, and an event a span crosses into or out of reads the marker whole, its `text` and
 *   its `data` ({@link maskSpannedEvents}).
 * - Outside every `text` no offset says which event carries a piece, so every run of
 *   {@link MIN_FRAGMENT_CHARS} or more characters of a secret value in an event's `data`, `event`
 *   and `sourceId` is masked in place, and so is every spelling found in the joined `data`
 *   ({@link maskEventFragments}).
 * - A stream's stored body (#4174) reads each frame's `data` as its event's masked `data` where the
 *   events map to spans of it, and the runs and forms everywhere else ({@link maskStreamBody}).
 *
 * One rule for the MCP server's reads (`electron/mcp/withhold.ts`) and the app's Events, Body and
 * Raw tabs (`src/modules/request-builder/utils/secret-display.ts`), held as two byte-identical
 * files, `electron/mcp/split-secret-mask.ts` and `src/lib/split-secret-mask.ts`: the main process
 * and the renderer import nothing from each other (`docs/app/architecture.md#import-layering`), and
 * the main process's `rootDir` admits no file outside `electron/`. `split-secret-mask.twin.test.ts`
 * fails when the two differ. The file imports nothing, so one text compiles in both trees.
 */

/** What masks a stream's events: each secret in every spelling it is matched in, and as written. */
export interface SplitSecretRule {
	/** Every spelling of every secret, longest first: what the whole-value pass matched. */
	forms: readonly string[];
	/** The secret values as written, which the runs of {@link MIN_FRAGMENT_CHARS} come from. */
	values: readonly string[];
	/** What stands in for a masked stretch: `<redacted>` for an agent, `••••` on screen. */
	marker: string;
}

/** Where a stream's events stop, which decides whether a prefix of a secret at the end is masked. */
export interface StreamEnds {
	/** The last event is the frame a cut stream body ended, so its members end where the cut fell. */
	lastCut: boolean;
	/**
	 * The stream ended whole (the server closed it and no cap cut it). False masks the tail of the
	 * joined `text` that is a prefix of a spelling, down to one character.
	 */
	endedWhole: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An event's string `text`, or empty for an event with none (or an item that is no record). */
function eventText(event: unknown): string {
	return isRecord(event) && typeof event.text === "string" ? event.text : "";
}

/** The reply a stream text path read: each event's string `text`, in order, joined with nothing between. */
export function joinedEventText(events: readonly unknown[]): string {
	return events.map(eventText).join("");
}

/**
 * The engine's `escape_json_string_content`: only what JSON forbids raw is rewritten, so `pa"ss`
 * reads `pa\"ss` inside a JSON body's text. A JSON string literal without its quotes is the same
 * bytes, lowercase `\u00xx` included.
 */
export function escapeJsonStringContent(text: string): string {
	return JSON.stringify(text).slice(1, -1);
}

/** Length of the longest tail of @p text that is a non-empty prefix of a form; 0 if none. */
export function secretPrefixTailLength(text: string, forms: readonly string[]): number {
	const longestForm = forms.reduce((longest, form) => Math.max(longest, form.length), 0);
	for (let length = Math.min(text.length, longestForm); length > 0; length--) {
		const tail = text.slice(text.length - length);
		if (forms.some((form) => form.startsWith(tail))) return length;
	}
	return 0;
}

/**
 * A half-open `[start, end)` range of joined event text that shows part of a secret. `whole` marks a
 * form matched whole, which the per-event pass also finds when the range sits inside one event. The
 * cut tail is not marked whole even when it spells a whole form (a form is a prefix of itself), so
 * every row it reaches is masked whole.
 */
interface SecretSpan {
	start: number;
	end: number;
	whole: boolean;
}

/** Every occurrence of every form in @p text, overlapping ones included: a superset of what a whole-value pass replaces. */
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
 * Stream events already masked (@p masked, index for index with @p raw), masked further where the
 * joined text of @p raw shows a secret no single event holds whole: a form spanning an event
 * boundary, or where the events did not end whole (@p endedWhole false), the tail a form's prefix
 * is left in. Spans and offsets come from the raw `text`, never the masked one, whose marker would
 * move them. Such an event's `text` and `data` read the marker whole, since `data` is the raw
 * payload and has no offsets into the joined text. An event with no text of its own is never
 * masked this way: it holds no character of the joined text, so it is returned as @p masked has it,
 * as is an event whose text no span reaches.
 */
function maskSpannedEvents(
	raw: readonly unknown[],
	masked: readonly unknown[],
	endedWhole: boolean,
	rule: SplitSecretRule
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
			text: rule.marker,
			...("data" in event && { data: rule.marker }),
		};
	});
}

/**
 * The shortest run of a secret value an event's members outside its `text` have masked (#4162):
 * one to three characters recur in ordinary payloads and say little about the secret, so they stay
 * visible.
 */
export const MIN_FRAGMENT_CHARS = 4;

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

/** Any UTF-16 surrogate, paired or lone: text without one has a code point per code unit. */
const SURROGATE = /[\uD800-\uDFFF]/;

/** Where in @p text each of @p fragments occurs, by code unit, so an astral character is never split. */
function fragmentRanges(text: string, fragments: ReadonlySet<string>): TextRange[] {
	if (fragments.size === 0) return [];
	if (!SURROGATE.test(text)) return codeUnitFragmentRanges(text, fragments);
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

/**
 * {@link fragmentRanges} for text with no surrogate, where a run of code points is a run of code
 * units: the same ranges with no array of characters built, the cost a stream of thousands of
 * events pays per event.
 */
function codeUnitFragmentRanges(text: string, fragments: ReadonlySet<string>): TextRange[] {
	const ranges: TextRange[] = [];
	for (let at = 0; at + MIN_FRAGMENT_CHARS <= text.length; at++) {
		if (fragments.has(text.slice(at, at + MIN_FRAGMENT_CHARS))) {
			ranges.push({ start: at, end: at + MIN_FRAGMENT_CHARS });
		}
	}
	return ranges;
}

/** @p text with each run of overlapping or touching @p ranges replaced by one @p marker. */
function maskRanges(text: string, ranges: readonly TextRange[], marker: string): string {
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
		masked += text.slice(shown, start) + marker;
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
 * The members of an event that {@link maskEventFragments} masks: every text member but `text`,
 * which {@link maskSpannedEvents} judges by the spans of the joined text.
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
	rule: SplitSecretRule;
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
 * One event, each member that holds a fragment or a joined match masked again from @p raw, since the
 * marker in @p masked would move the offsets. The whole forms and a cut member's tail (the longest
 * that is a prefix of a form) are masked with them, so nothing the first pass masked shows again; a
 * member with neither keeps @p masked's text, and an event with no such member is @p masked itself,
 * so a row memoized on its event does not draw again.
 */
function maskEventFragment(
	raw: Record<string, unknown>,
	masked: Record<string, unknown>,
	here: FragmentMasking
): Record<string, unknown> {
	const { forms, marker } = here.rule;
	let out = masked;
	for (const key of FRAGMENT_MEMBERS) {
		const text = raw[key];
		if (typeof text !== "string") continue;
		const found = fragmentsIn(raw, key, text, here);
		if (found.length === 0) continue;
		const cut = here.cut || (key === "data" && raw.dataTruncated === true);
		const tail = cut ? secretPrefixTailLength(text, forms) : 0;
		const tailRange = { start: text.length - tail, end: text.length };
		const spans = [...secretFormSpans(text, forms), ...found, tailRange];
		out = { ...out, [key]: maskRanges(text, spans, marker) };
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
function maskEventFragments(
	raw: readonly unknown[],
	masked: readonly unknown[],
	lastCut: boolean,
	rule: SplitSecretRule
): unknown[] {
	const fragments = secretFragments(rule.values);
	const dataRanges = joinedDataRanges(raw, rule.forms);
	return masked.map((event, at) => {
		const source = raw[at];
		if (!isRecord(source) || !isRecord(event)) return event;
		return maskEventFragment(source, event, {
			rule,
			fragments,
			dataRanges: dataRanges[at],
			cut: lastCut && at === raw.length - 1,
		});
	});
}

/**
 * Stream events already masked one by one by whole values (@p masked, index for index with @p raw),
 * masked further where a secret is split across them: by the runs and the joined `data`
 * ({@link maskEventFragments}), then by the spans of the joined `text` ({@link maskSpannedEvents}).
 * An event nothing reached keeps @p masked's object.
 */
export function maskSplitSecrets<Event>(
	raw: readonly Event[],
	masked: readonly Event[],
	rule: SplitSecretRule,
	ends: StreamEnds
): Event[] {
	const fragmented = maskEventFragments(raw, masked, ends.lastCut, rule);
	return maskSpannedEvents(raw, fragmented, ends.endedWhole, rule) as Event[];
}

/** A stream's events as stored (`raw`) and as its rows are masked (`masked`), index for index. */
export interface MaskedStreamEvents {
	raw: readonly unknown[];
	masked: readonly unknown[];
}

/** The SSE field whose value is an event's `data`, one line of it. */
const DATA_FIELD = "data:";

/** Whether @p at starts a line of @p body: its first character, or one after a line end. */
function startsLine(body: string, at: number): boolean {
	return at === 0 || body[at - 1] === "\n" || body[at - 1] === "\r";
}

/** Whether text at @p at in @p body is a `data:` line's value, after its one optional space. */
function isDataValue(body: string, at: number): boolean {
	const bare = at - DATA_FIELD.length;
	if (bare >= 0 && body.startsWith(DATA_FIELD, bare) && startsLine(body, bare)) return true;
	const spaced = bare - 1;
	return spaced >= 0 && body.startsWith(`${DATA_FIELD} `, spaced) && startsLine(body, spaced);
}

/**
 * Where each event's `data` sits in @p body, in order: the value of one `data:` line after the
 * event before it, or undefined for an event with no `data` to place (a ping, an empty value).
 * Null when an event's `data` is no such value: a payload on several `data:` lines (the parser
 * joins them with a line feed the body spells as a new field) or a body the events were not parsed
 * from. A value need not end its line, so `data` the per-event cap cut still finds its frame.
 */
function frameDataRanges(
	body: string,
	raw: readonly unknown[]
): Array<TextRange | undefined> | null {
	const ranges: Array<TextRange | undefined> = [];
	let cursor = 0;
	for (const event of raw) {
		const data = eventData(event);
		if (data === "") {
			ranges.push(undefined);
			continue;
		}
		let at = body.indexOf(data, cursor);
		while (at !== -1 && !isDataValue(body, at)) at = body.indexOf(data, at + 1);
		if (at === -1) return null;
		ranges.push({ start: at, end: at + data.length });
		cursor = at + data.length;
	}
	return ranges;
}

/**
 * @p text, body that no event's `data` maps, with each form, each run of
 * {@link MIN_FRAGMENT_CHARS} or more characters of a secret value and, when @p cut, the tail a
 * form's prefix ends it in masked, every range found on the raw text and masked once.
 */
function maskUnmappedBody(
	text: string,
	rule: SplitSecretRule,
	fragments: ReadonlySet<string>,
	cut: boolean
): string {
	const tail = cut ? secretPrefixTailLength(text, rule.forms) : 0;
	const ranges = [
		...secretFormSpans(text, rule.forms),
		...fragmentRanges(text, fragments),
		{ start: text.length - tail, end: text.length },
	];
	return maskRanges(text, ranges, rule.marker);
}

/**
 * A stream's stored body (#4174), the `text/event-stream` text its events are parsed from, masked
 * as its rows are. When @p events map to spans of the body ({@link frameDataRanges}), each frame's
 * `data` reads as its row's masked `data` does: a secret split across frames is found by the rows'
 * rule ({@link maskSplitSecrets}), through their joined text and data, and masked in each frame it
 * spans. The text around those spans (field names, `event:` and `id:` lines, comments, the frames
 * after a list that stopped short) and a body whose events do not map, or that has none given (a
 * base64 body read as bytes), take every form and every run of {@link MIN_FRAGMENT_CHARS} or more
 * characters of a secret value. @p cut is the body a cap cut, whose tail a form's prefix ends it in
 * is masked too. A body holding no secret comes back as stored.
 */
export function maskStreamBody(
	body: string,
	events: MaskedStreamEvents | undefined,
	rule: SplitSecretRule,
	cut: boolean
): string {
	if (rule.forms.length === 0) return body;
	const fragments = secretFragments(rule.values);
	const ranges = events ? frameDataRanges(body, events.raw) : null;
	if (!events || !ranges) return maskUnmappedBody(body, rule, fragments, cut);
	let masked = "";
	let shown = 0;
	for (const [at, range] of ranges.entries()) {
		if (range === undefined) continue;
		masked += maskUnmappedBody(body.slice(shown, range.start), rule, fragments, false);
		masked += eventData(events.masked[at]);
		shown = range.end;
	}
	return masked + maskUnmappedBody(body.slice(shown), rule, fragments, cut);
}
