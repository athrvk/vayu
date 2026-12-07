/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The Response pane's stream, as its Events tab and header draw it: two sources, one list (#574).
 * The stored list wins once there is one, a finished trace being the record; until then this
 * request's live feed, or nothing. The reply (`streamText`) follows the list it belongs to, `""`
 * being no text in both.
 *
 * Each secret value is masked (#4166, `maskStreamEvents`) with the masker of
 * {@link useSentRequestMasker}, once per list: the memo is keyed on the list, the reply and where
 * the stream stops, so a render between batches masks nothing. A live batch masks only what it can
 * reach (`extendStreamEventsMask`), from the masking of the list before it, kept per masker in
 * {@link lastMasking}; a stream of thousands of events would otherwise be masked whole every few
 * hundred milliseconds. A row nothing matched keeps its object, so the Events tab's memoized rows
 * hold. Display only: `ResponseState` and the store keep the true events.
 *
 * @p shown is null for a pane with nothing to draw yet; no masker is built.
 */

import { useMemo } from "react";
import { useExecutionEventsStore } from "@/stores/execution-events-store";
import type { StreamEvent } from "@/types/domain";
import type { ResponseState } from "../types";
import {
	extendStreamEventsMask,
	liveStreamEnds,
	storedStreamEnds,
	type SecretMasker,
	type StreamEventsMasking,
	type StreamEventsShown,
} from "../utils/secret-display";
import { useSentRequestMasker } from "./useSentRequestMasker";

/** One empty list, so a pane with neither source keeps the memo's key. */
const NO_EVENTS: StreamEvent[] = [];

/**
 * The last masking each masker made. A cache only: the extension equals masking the list whole, so
 * a pane sharing a masker, a remount or a StrictMode second call costs a whole pass at most. Weak, so
 * a masker a variable change replaced is collected with its masking.
 */
const lastMasking = new WeakMap<SecretMasker, StreamEventsMasking>();

export function useShownStreamEvents(
	shown: ResponseState | null,
	streamIsMine: boolean
): StreamEventsShown {
	const liveEvents = useExecutionEventsStore((s) => s.events);
	const liveStreamText = useExecutionEventsStore((s) => s.streamText);
	const liveEndReason = useExecutionEventsStore((s) => s.endReason);
	const masker = useSentRequestMasker(shown !== null);

	const stored = shown?.events;
	const events = stored ?? (streamIsMine ? liveEvents : NO_EVENTS);
	const streamText = stored ? shown?.streamText : liveStreamText;
	const { lastCut, endedWhole } = stored
		? storedStreamEnds({
				eventsTruncated: shown?.eventsTruncated,
				bodyCut: shown?.bodyCapped || shown?.bodyTruncated,
				endReason: shown?.streamEndReason,
			})
		: liveStreamEnds(liveEndReason);

	return useMemo(() => {
		const from = { events, streamText };
		if (!masker) return from;
		const ends = { lastCut, endedWhole };
		const masking = extendStreamEventsMask(lastMasking.get(masker), masker, from, ends);
		lastMasking.set(masker, masking);
		return masking.shown;
	}, [masker, events, streamText, lastCut, endedWhole]);
}
