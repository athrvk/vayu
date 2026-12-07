/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A stream's events and joined reply masked for display (#4166), by the MCP server's rule for a
 * secret split across events (`maskSplitSecrets`, #4162): each event by whole values, a row a
 * secret's span in the joined `text` reaches masked whole, and outside every `text` each run of
 * four or more characters of a secret masked in place. The reply is cut text until the stream ended
 * whole. A list grown at its end is masked from the masking before it, and equals masking it whole.
 *
 * Mutation checks (each run, each failed, each restored): return the events masked one by one only
 * (no `maskSplitSecrets`) and every split case fails while the whole-value ones pass; pass `false`
 * for the reply's cut and the open-stream reply case fails; drop `dataTruncated` from the data's cut
 * and the per-event cap case fails; mask every member as cut whatever `lastCut` says and the uncut
 * last-event case fails; read `endReason` as cutting nothing in `storedStreamEnds` and its stopped
 * case fails; keep `stable` at the previous list's length in `extendStreamEventsMask` and the
 * batch-equality case without text and the ended-whole case fail; reuse a masking whose list did
 * not grow at its end and the new-list case fails.
 */

import { describe, expect, it } from "vitest";
import { SECRET_UI_MASK as M } from "@/services/codegen";
import type { StreamEvent } from "@/types/domain";
import {
	extendStreamEventsMask,
	liveStreamEnds,
	maskStreamEvents,
	storedStreamEnds,
	uiSecretMasker,
	type StreamEventsMasking,
} from "./secret-display";

const SECRET = "s3cr3t-key-9f2";
const NOT_SECRET = "eu-west-1a";
const masker = uiSecretMasker({
	token: { value: SECRET, secret: true },
	region: { value: NOT_SECRET },
});

const WHOLE = { lastCut: false, endedWhole: true };
const OPEN = { lastCut: false, endedWhole: false };

/** A token event as a stream text path reads one: the token in `data`, and as `text`. */
const token = (text: string): StreamEvent => ({
	event: "message",
	data: `{"delta":"${text}"}`,
	text,
});
const bare = (data: string): StreamEvent => ({ event: "message", data });

const rows = (events: StreamEvent[], ends = WHOLE) =>
	maskStreamEvents(masker, { events, streamText: undefined }, ends).events;

describe("maskStreamEvents, a value inside one event", () => {
	it("masks it in the data, the text, the event name and the id, and keeps the rest", () => {
		const event: StreamEvent = {
			event: `n-${SECRET}`,
			data: `{"token":"${SECRET}","region":"${NOT_SECRET}"}`,
			text: `t ${SECRET}`,
			sourceId: `id-${SECRET}`,
			receivedAt: 5,
		};

		expect(rows([event])).toEqual([
			{
				event: `n-${M}`,
				data: `{"token":"${M}","region":"${NOT_SECRET}"}`,
				text: `t ${M}`,
				sourceId: `id-${M}`,
				receivedAt: 5,
			},
		]);
	});

	it("keeps an event nothing matched as the same object, so its row does not draw again", () => {
		const plain = bare(`{"region":"${NOT_SECRET}"}`);
		const [kept] = rows([plain, bare(SECRET)]);

		expect(kept).toBe(plain);
	});

	it("masks the reply a stream text path read", () => {
		const shown = maskStreamEvents(
			masker,
			{ events: [], streamText: `Your key is ${SECRET}.` },
			WHOLE
		);

		expect(shown.streamText).toBe(`Your key is ${M}.`);
	});
});

describe("maskStreamEvents drawn as stored", () => {
	const shown = { events: [bare(SECRET)], streamText: SECRET };

	it("hands the list back as given under no masker", () => {
		expect(maskStreamEvents(undefined, shown, WHOLE)).toBe(shown);
	});

	it("hands it back as given when no variable in scope is secret", () => {
		const plain = uiSecretMasker({ token: { value: SECRET } });

		expect(maskStreamEvents(plain, shown, WHOLE)).toBe(shown);
	});
});

describe("maskStreamEvents, a secret split across events", () => {
	it("masks each row a split reaches, by the joined text, when the events carry text", () => {
		const events = [token("Key: s3cr"), token("3t-ke"), token("y-9f2 ok"), token(" done")];

		expect(rows(events)).toEqual([
			{ event: "message", data: M, text: M },
			{ event: "message", data: M, text: M },
			{ event: "message", data: M, text: M },
			events[3],
		]);
	});

	it("draws a split of a value that is not secret as stored", () => {
		const events = [token("eu-we"), token("st-1a")];

		expect(rows(events)).toEqual(events);
	});

	it("masks each run of four or more characters of a secret, when the events carry no text", () => {
		const events = [bare('{"d":"s3cr3t"}'), bare('{"d":"-key-9f2"}'), bare('{"d":"s3c"}')];

		expect(rows(events)).toEqual([bare(`{"d":"${M}"}`), bare(`{"d":"${M}"}`), events[2]]);
	});

	it("masks a bare token stream whose pieces are each shorter than four, by the joined data", () => {
		const events = ["s3c", "r3t", "-ke", "y-9", "f2"].map(bare);

		expect(rows(events)).toEqual(events.map(() => bare(M)));
	});
});

describe("maskStreamEvents where a stream stops", () => {
	it("masks the prefix of a secret the reply ends in while the stream is open", () => {
		const shown = { events: [token("Key: s3c")], streamText: "Key: s3c" };

		expect(maskStreamEvents(masker, shown, OPEN)).toEqual({
			events: [{ event: "message", data: M, text: M }],
			streamText: `Key: ${M}`,
		});
		expect(maskStreamEvents(masker, shown, WHOLE)).toEqual(shown);
	});

	it("masks the tail of an event's data the per-event cap cut", () => {
		const cut: StreamEvent = { event: "message", data: '{"d":"s3', dataTruncated: true };

		expect(rows([cut])).toEqual([{ ...cut, data: `{"d":"${M}` }]);
	});

	it("masks the tail of the last event's members when a cut body ended it, and only then", () => {
		const last = bare('{"d":"s3');

		expect(rows([last], { lastCut: true, endedWhole: false })).toEqual([bare(`{"d":"${M}`)]);
		expect(rows([last])).toEqual([last]);
	});
});

describe("where a stored list stops", () => {
	it.each([
		["ended whole with no cut", {}, true],
		["closed by the server", { endReason: "completed" as const }, true],
		["a prefix of what arrived", { eventsTruncated: true }, false],
		["parsed from a body a cap cut", { bodyCut: true }, false],
		["stopped", { endReason: "stopped" as const }, false],
	])("reads a list %s", (_name, stored, whole) => {
		expect(storedStreamEnds(stored)).toEqual({ lastCut: !whole, endedWhole: whole });
	});
});

describe("where a live list stops", () => {
	it.each([
		["open", null, false],
		["stopped", "stopped" as const, false],
		["closed by the server", "completed" as const, true],
	])("reads a list %s, its last event never cut", (_name, reason, whole) => {
		expect(liveStreamEnds(reason)).toEqual({ lastCut: false, endedWhole: whole });
	});
});

describe("extendStreamEventsMask, a list grown at its end", () => {
	/** The list masked batch by batch, each from the masking before it, as a live pane does. */
	function inBatches(events: StreamEvent[], size: number, ends = OPEN) {
		let masking: StreamEventsMasking | undefined;
		for (let end = size; end < events.length + size; end += size) {
			const from = { events: events.slice(0, end), streamText: undefined };
			masking = extendStreamEventsMask(masking, masker, from, ends);
		}
		return masking!;
	}

	const padding = Array.from({ length: 12 }, (_, at) => token(`word${at} `));
	const withText = [...padding, token("s3cr"), token("3t-ke"), token("y-9f2"), ...padding];
	const withoutText = [...padding.map((e) => bare(e.data)), bare("s3c"), bare("r3t-key-9f2")];

	it.each([
		["split across events with text", withText],
		["split across events without text", withoutText],
	])("equals masking the whole list for a secret %s", (_name, events) => {
		for (const size of [1, 2, 3, 5]) {
			expect(inBatches(events, size).shown.events).toEqual(rows(events, OPEN));
		}
	});

	it("equals masking the whole list once the open stream ends whole", () => {
		const open = inBatches(withText.slice(0, 14), 2);
		const from = { events: open.from.events, streamText: undefined };

		expect(extendStreamEventsMask(open, masker, from, WHOLE).shown.events).toEqual(
			rows(from.events, WHOLE)
		);
	});

	it("keeps the rows before the reach of the new events as they were", () => {
		const before = inBatches(withText, withText.length);
		const grown = { events: [...withText, token("more")], streamText: undefined };
		const after = extendStreamEventsMask(before, masker, grown, OPEN);

		expect(after.shown.events[0]).toBe(before.shown.events[0]);
	});

	it("masks a new list whole rather than reuse the masking of another", () => {
		const other = inBatches(withText, 4);
		const fresh = { events: [token("s3cr3t-k")], streamText: undefined };

		expect(extendStreamEventsMask(other, masker, fresh, OPEN).shown.events).toEqual([
			{ event: "message", data: M, text: M },
		]);
	});
});
