/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A single stored sampled request, expandable. The row, the expansion chrome, the error block and
 * the timing tiles are the shared `SampledExchange` (#76), as a flat `divide-y` strip, not a boxed
 * card per row; what is history's alone is a stored run's date formatting and the response section.
 *
 * The response comes from `GET /runs/:id/samples` (#174), not the trace. There is no per-sample
 * request: a load run's request is constant across iterations and lives once in
 * `runs.config_snapshot`, and a collection load run's step requests in its plan.
 */

import { useMemo, type ReactNode } from "react";
import {
	SampledExchange,
	CapturedResponseNotice,
	phasesFromTrace,
	recordedRequestId,
} from "@/components/shared/response-viewer";
import { TimeValue } from "@/components/shared/TimeValue";
import { CopyForAgentButton } from "@/components/shared/CopyForAgentButton";
import { Callout } from "@/components/shared";
import { runSampleReference } from "@/lib/agent-reference";
import { formatLatency } from "@/lib/format-number";
import { useSentRequestMasker } from "@/modules/request-builder/hooks/useSentRequestMasker";
import { maskStoredText } from "@/modules/request-builder/utils/secret-display";
import { StepScope } from "@/modules/request-builder/context";
import { isSlowSample } from "../sample-filter";
import { capturedBody } from "../sample-body";
import type { SampleResult } from "../../types";
import type { RunSample } from "@/types/domain";
import MaskedExchangeViewer from "./MaskedExchangeViewer";
import { SampleTraceDetails } from "./SampleTraceDetails";

interface SampleRequestCardProps {
	sample: SampleResult;
	index: number;
	isExpanded: boolean;
	onToggle: () => void;
	/** The captured exchange for this row, once the samples query has it. */
	captured?: RunSample;
	/** The run this sample belongs to; "Copy for agent" is absent without it. */
	runId?: string;
	/**
	 * The run's collection, the scope a sample masks against while its step's request is unknown
	 * (#4178). Read only for a sample whose trace names the request its step sent.
	 */
	runCollectionId?: string;
}

interface StepScopeTarget {
	requestId: string;
	runCollectionId: string | undefined;
}

/**
 * Where the card's scope sits. A collection load run's sample names the request its step sent, and
 * a nested step's secret variables sit below the run's collection, so such a card masks against
 * that request's collection chain (`StepScope`); a sample naming none (a single-request run, a run
 * stored before the stamp) keeps the enclosing run scope. A sample with an error draws masked text
 * in its collapsed row, so the whole card is under the scope; any other draws it only in the
 * captured exchange, so a collapsed card asks for no request.
 */
export default function SampleRequestCard({
	runCollectionId,
	...cardProps
}: SampleRequestCardProps) {
	const requestId = cardProps.sample.trace?.requestId;
	if (requestId === undefined) return <SampleRequestCardBody {...cardProps} />;
	if (!cardProps.sample.error) {
		return (
			<SampleRequestCardBody {...cardProps} exchangeScope={{ requestId, runCollectionId }} />
		);
	}
	return (
		<StepScope requestId={requestId} runCollectionId={runCollectionId}>
			<SampleRequestCardBody {...cardProps} />
		</StepScope>
	);
}

/** @p content under @p target's scope, or under the enclosing one when there is none. */
function scoped(content: ReactNode, target: StepScopeTarget | undefined) {
	if (!target || !content) return content;
	return (
		<StepScope requestId={target.requestId} runCollectionId={target.runCollectionId}>
			{content}
		</StepScope>
	);
}

function SampleRequestCardBody({
	sample,
	index,
	isExpanded,
	onToggle,
	captured,
	runId,
	exchangeScope,
}: Omit<SampleRequestCardProps, "runCollectionId"> & {
	/** Set when the captured exchange alone is scoped; the card above is not. */
	exchangeScope?: StepScopeTarget;
}) {
	// `sample.id` is absent on a report from an engine older than 0.15.0, and
	// the line is keyed by it.
	const reference =
		runId !== undefined && sample.id !== undefined
			? runSampleReference({ resultId: sample.id }, { id: runId })
			: null;

	// A stored sample is dating a run, not placing a moment inside one, so it wants the day rather
	// than milliseconds. Gated on the phases themselves, not on `sample.trace`, as
	// `SampledExchange` gates on the list: a trace carrying only TTFB and download must not print a
	// "Timing Breakdown" heading with nothing under it.
	const trace = sample.trace;
	const phases = phasesFromTrace(trace);
	const isSlow = isSlowSample(sample);

	// A transport error quotes the URL it failed on, and a secret variable's value may be in it
	// (#4158). Masked at render; the stored sample keeps the text. No masker is built for a sample
	// with no error, which is nearly all of a run's rows.
	const errorMasker = useSentRequestMasker(!!sample.error);
	const error =
		errorMasker && sample.error
			? maskStoredText(errorMasker, sample.error, undefined)
			: sample.error;

	// Decoded once per stored response: a base64 body decodes to fresh bytes each call, which
	// `MaskedExchangeViewer` would search again on every render.
	const capturedResponse = captured?.response;
	const response = useMemo(
		() => (capturedResponse ? capturedBody(capturedResponse) : undefined),
		[capturedResponse]
	);

	return (
		<SampledExchange
			label={index + 1}
			statusCode={sample.statusCode}
			statusText={sample.statusText}
			latencyMs={sample.latencyMs}
			timestamp={<TimeValue value={sample.timestamp} />}
			error={error}
			isSlow={isSlow}
			phases={phases}
			isExpanded={isExpanded}
			onToggle={onToggle}
			details={<SampleTraceDetails trace={trace} />}
			actions={
				reference !== null && (
					<CopyForAgentButton
						reference={reference}
						label={`Copy sample ${index + 1} for agent`}
					/>
				)
			}
			// A flat divide-y strip, not a boxed card per row, so no per-row radius (the "square on
			// purpose" exception for a full-bleed divider strip). Status rides the `StatusIcon`
			// tint alone, not a second colour on the border. `border-rule` reads the `surface-card`
			// the enclosing `Card` declares (#1650).
			className="border-b border-rule last:border-b-0"
		>
			{isSlow && (
				<Callout severity="warning" title="Slow request">
					{trace?.totalMs !== undefined && formatLatency(trace.totalMs)}
					{trace?.thresholdMs !== undefined && (
						<span className="text-muted-foreground ml-1">
							(threshold: {formatLatency(trace.thresholdMs)})
						</span>
					)}
				</Callout>
			)}

			{/* The captured exchange, when this run stored one for this row.
			    Rendering nothing (not an empty heading) when it did not is
			    deliberate: most samples in a healthy run carry no body, and a
			    "Response" heading over nothing reads as a bug in the engine. */}
			{scoped(
				captured && response && (
					<div className="space-y-2">
						<CapturedResponseNotice response={captured.response} />
						{response.unreadable !== undefined && (
							<Callout severity="warning" title="Couldn't read the body">
								{response.unreadable}
							</Callout>
						)}
						<MaskedExchangeViewer
							response={{
								body: response.body,
								rawBytes: response.rawBytes,
								headers: captured.response.headers,
								status: sample.statusCode,
								// The trace's `mcp` node says the reply is MCP; a cut body is no
								// result, so the raw body stays under the notice (#4129). A load
								// sample keeps no request, so a streamed body is matched against
								// the `id` the engine recorded on the node (#4234).
								mcp: trace?.mcp && { requestId: recordedRequestId(trace.mcp) },
								bodyIncomplete: captured.response.bodyTruncated,
							}}
							// Present only when this sample streamed, which is what
							// gates the Events tab (issue #657).
							events={captured.response.events}
							className="max-h-[400px]"
						/>
					</div>
				),
				exchangeScope
			)}
		</SampledExchange>
	);
}
