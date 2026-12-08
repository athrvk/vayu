/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { formatRate } from "@/lib/format-number";
import { formatStreamCaps } from "@/lib/stream-caps";
import type { RunReport } from "@/types";
import { InfoChip } from "../shared";
import { TOOLTIPS } from "../tooltips";
import { formatCount, pluralize } from "../../utils/format";
import { DurationValue } from "./PhasePercentiles";
import { StreamStat } from "./StreamStat";

/**
 * The column template every row of the card shares. Each row is its own grid, so a
 * `max-content` label column would size per row and the p50..max columns would stop lining up;
 * the label column is fixed instead, at the width of the longest label ("first match" plus its
 * `InfoChip`, which measures 81px), and the labels are `whitespace-nowrap` so none wraps into it.
 */
const ROW_TEMPLATE = "grid-cols-[84px_repeat(4,1fr)]";

/**
 * What a streaming run's transfers delivered, from `report.stream` (issue #576), drawn inside
 * `StreamEventsCard` on the load detail's Performance tab and on a collection run's tab.
 * Renders nothing when the section is absent, which is every run that did not stream: the engine
 * omits it rather than writing zeros, as a card reading "0 events/s" would claim it measured one
 * and found none.
 *
 * On a sequential collection run `eventsPerSecond` divides by the whole run, think time and scripts
 * included, so the lead tile reads low; it is the figure the Events per second budget judges.
 *
 * Two rates on purpose: `eventsPerSecond` is the run's throughput and the per-completion
 * distribution its shape, and one long stream and 250 short ones can share a rate while being
 * completely different runs. The first-event row is its own figure, not Phase percentiles' First
 * byte row, which ends at the response headers, where a gateway that answers 200 at once and then
 * thinks reads fast (issue #3234). The row is absent when the report carries no `timeToFirstEvent`:
 * streams that delivered no timed event, not a first event that took 0ms.
 *
 * The first-match row (issue #3774) is the same clock stopped at the request's first content
 * marker, where a preamble API's first token shows; drawn only when the report carries
 * `timeToFirstMatch`, so a request declaring no marker looks as it did. Report-only: a live frame
 * carries no match.
 *
 * The max-gap and events/s rows (issue #3776) are each stream's own pacing, which the run's blended
 * rate cannot show: the largest pause between two events, and the stream's own rate. Each is drawn
 * only when the report carries it, independently of the others, since a stream whose events arrived
 * in one write measures neither. Report-only: the live panel has no such figure.
 *
 * The errored-streams line (issue #4077) says how many streams carried an in-band error event: a
 * gateway that answers 200 and fails mid-reply leaves the error rate at 0%, so the card is where
 * it shows. Drawn only when the report carries a positive `erroredStreams` (the engine omits it
 * on a run with none), and as a sentence, so the figure is not carried by its colour. Report-only.
 *
 * The cap sentences (issue #4235) name the caps, `(20 s or 250 events)`, when the report's
 * `metadata.configuration` states them, so "raise them" says from what. Report-only.
 */
export function StreamMetrics({ report }: { report: RunReport | null }) {
	const stream = report?.stream;
	if (!stream) {
		return null;
	}

	const {
		timeToFirstEvent: firstEvent,
		timeToFirstMatch: firstMatch,
		maxEventGap,
		eventRate,
	} = stream;

	// Every completion the caps ended rather than the server. All of them is not a failure: it is
	// the honest reading that this run measured its own bounds, and a user comparing two runs'
	// event totals needs to know that before reading them as a property of the target.
	const allCapped = stream.completions > 0 && stream.capped === stream.completions;

	// The caps the run was bounded by, named in the cap sentences when the report states them
	// (#4235); a run stored before the engine stamped them leaves the sentences as they were.
	const configuration = report?.metadata?.configuration;
	const caps = formatStreamCaps(
		configuration?.maxStreamDurationMs,
		configuration?.maxStreamEvents
	);
	const capsNamed = caps.length > 0 ? ` (${caps.join(" or ")})` : "";

	return (
		<div className="space-y-2.5">
			<div className="grid grid-cols-3 gap-2.5">
				<StreamStat label="events/s" value={formatRate(stream.eventsPerSecond)} emphasis />
				<StreamStat label="events" value={formatCount(stream.totalEvents)} />
				<StreamStat label="streams" value={formatCount(stream.completions)} />
			</div>

			<div
				className={`grid ${ROW_TEMPLATE} gap-2.5 pt-2.5 border-t border-dashed border-rule text-label text-muted-foreground`}
			>
				<span />
				<span className="text-right font-medium">p50</span>
				<span className="text-right font-medium">p95</span>
				<span className="text-right font-medium">p99</span>
				<span className="text-right font-medium">max</span>
			</div>
			<div className={`grid ${ROW_TEMPLATE} items-center gap-2.5`}>
				<span className="text-label text-muted-foreground flex items-center whitespace-nowrap">
					per stream
					<InfoChip tip={TOOLTIPS.streamEvents} />
				</span>
				<EventValue value={stream.events.p50} />
				<EventValue value={stream.events.p95} />
				<EventValue value={stream.events.p99} emphasis />
				<EventValue value={stream.events.max} />
			</div>
			{firstEvent && (
				<div className={`grid ${ROW_TEMPLATE} items-center gap-2.5`}>
					<span className="text-label text-muted-foreground flex items-center whitespace-nowrap">
						first event
						<InfoChip tip={TOOLTIPS.streamFirstEvent} />
					</span>
					<DurationValue value={firstEvent.p50} />
					<DurationValue value={firstEvent.p95} />
					<DurationValue value={firstEvent.p99} emphasis />
					<DurationValue value={firstEvent.max} />
				</div>
			)}
			{firstMatch && (
				<div className={`grid ${ROW_TEMPLATE} items-center gap-2.5`}>
					<span className="text-label text-muted-foreground flex items-center whitespace-nowrap">
						first match
						<InfoChip tip={TOOLTIPS.streamFirstMatch} />
					</span>
					<DurationValue value={firstMatch.p50} />
					<DurationValue value={firstMatch.p95} />
					<DurationValue value={firstMatch.p99} emphasis />
					<DurationValue value={firstMatch.max} />
				</div>
			)}
			{maxEventGap && (
				<div className={`grid ${ROW_TEMPLATE} items-center gap-2.5`}>
					<span className="text-label text-muted-foreground flex items-center whitespace-nowrap">
						max gap
						<InfoChip tip={TOOLTIPS.streamMaxEventGap} />
					</span>
					<DurationValue value={maxEventGap.p50} />
					<DurationValue value={maxEventGap.p95} />
					<DurationValue value={maxEventGap.p99} emphasis />
					<DurationValue value={maxEventGap.max} />
				</div>
			)}
			{eventRate && (
				<div className={`grid ${ROW_TEMPLATE} items-center gap-2.5`}>
					<span className="text-label text-muted-foreground flex items-center whitespace-nowrap">
						events/s
						<InfoChip tip={TOOLTIPS.streamEventRate} />
					</span>
					<FigureCell text={formatRate(eventRate.p50)} />
					<FigureCell text={formatRate(eventRate.p95)} />
					<FigureCell text={formatRate(eventRate.p99)} emphasis />
					<FigureCell text={formatRate(eventRate.max)} />
				</div>
			)}

			{stream.erroredStreams !== undefined && stream.erroredStreams > 0 && (
				<p className="text-label text-status-error-text">
					{formatCount(stream.erroredStreams)} of {formatCount(stream.completions)}{" "}
					{pluralize(stream.completions, "stream")} reported an error
				</p>
			)}

			{allCapped ? (
				<p className="text-label text-warning-text">
					Every stream was ended by a cap{capsNamed} rather than by the server, so these
					counts measure the caps, not the target. Raise them to see further.
				</p>
			) : stream.capped > 0 ? (
				<p className="text-label text-muted-foreground">
					{formatCount(stream.capped)} of {formatCount(stream.completions)}{" "}
					{pluralize(stream.completions, "stream")}{" "}
					{pluralize(stream.capped, "was", "were")} ended by a cap{capsNamed}
					{stream.capped < stream.completions
						? "; the rest were closed by the server."
						: "."}
				</p>
			) : (
				<p className="text-label text-muted-foreground">
					Every stream was closed by the server - no cap was reached.
				</p>
			)}
		</div>
	);
}

function EventValue({ value, emphasis }: { value: number; emphasis?: boolean }) {
	return <FigureCell text={formatCount(value)} emphasis={emphasis} />;
}

function FigureCell({ text, emphasis }: { text: string; emphasis?: boolean }) {
	return (
		<span className="text-right font-mono tabular-nums text-label">
			<span className={emphasis ? "text-foreground font-medium" : "text-foreground"}>
				{text}
			</span>
		</span>
	);
}
