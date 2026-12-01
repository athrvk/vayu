/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A Console row's exchange (#3634): request headers and body, the hops a redirected exchange
 * followed, response headers and body, as one short stack (#4115) built from the response viewer's
 * per-concern pieces, as `ScriptRequestRow` builds a script request. A tabbed viewer's panels need
 * a height of their own, and the row's expansion has the panel's 240px to share with the list, so
 * the stack's height is the row's and the list is the only scroller around it (a long body scrolls in its own editor). Every value is the
 * row's, masked before it reached the ring. A body the ring cut at `CONSOLE_BODY_MAX_CHARS` says so
 * above the stack, and a row with a run points at History, whose stored trace keeps more. A binary
 * response body the ring never held says so in the response body's place (`UnkeptBody`, #4011),
 * where "No response body" would be false, and a row with a run points at Open run.
 * {@link SummedPhasesNote} is what the row's timing tiles carry for a redirected exchange, since
 * each phase sums the hops and the final request; the tiles themselves are `SampledExchange`'s.
 */

import { useMemo } from "react";
import { EmptyState } from "@/components/shared/EmptyState";
import { BodyBand, BodyBandFrame } from "@/components/shared/response-viewer/BodyBand";
import { CompactHeadersViewer } from "@/components/shared/response-viewer/HeadersViewer";
import { RedirectHops } from "@/components/shared/response-viewer/RedirectHops";
import { summedPhasesNote } from "@/components/shared/response-viewer/summed-phases-note";
import type { ResponseData } from "@/components/shared/response-viewer/types";
import { Card } from "@/components/ui";
import type { RedirectHop } from "@/types";
import {
	CONSOLE_BODY_MAX_CHARS,
	type ConsoleBody,
	type ConsoleExchange,
} from "@/stores/console-store";
import { formatBytes } from "@/lib/format-number";
import { decodeResponseBody } from "@/modules/request-builder/utils/response-bytes";

type ViewedResponse = Pick<ResponseData, "body" | "bodyRaw" | "rawBytes" | "headers">;

/** The response body as the band takes it: text, or the bytes of a base64 one. */
function viewedResponse(exchange: ConsoleExchange): ViewedResponse {
	const body = exchange.responseBody;
	const headers = exchange.responseHeaders;
	if (!body) return { body: "", headers };
	const decoded = decodeResponseBody({
		bodyRaw: body.text,
		bodyEncoding: body.base64 ? "base64" : undefined,
		headers,
	});
	return {
		body: decoded.text,
		bodyRaw: decoded.text,
		...(decoded.bytes && { rawBytes: decoded.bytes }),
		headers,
	};
}

function CutNotice({ exchange }: { exchange: ConsoleExchange }) {
	const which = [
		exchange.requestBody?.cut && "request",
		exchange.responseBody?.cut && "response",
	].filter(Boolean);
	if (which.length === 0) return null;
	return (
		<p className="text-xs text-muted-foreground">
			The console kept the first {formatBytes(CONSOLE_BODY_MAX_CHARS)} of the{" "}
			{which.join(" and ")} {which.length > 1 ? "bodies" : "body"}.
		</p>
	);
}

/** What the response body's place says for a body the ring did not keep. */
function UnkeptBody({
	omitted,
	runId,
}: {
	omitted: NonNullable<ConsoleBody["omitted"]>;
	runId?: string;
}) {
	return (
		<EmptyState
			variant="inline"
			title={`The console does not keep a ${omitted.reason} body (${formatBytes(omitted.bytes)}).${
				runId ? " Open the run to see it." : ""
			}`}
		/>
	);
}

/** The response body's place when the band has nothing to draw: a body never kept, or none. */
function AbsentResponseBody({ exchange, runId }: { exchange: ConsoleExchange; runId?: string }) {
	const omitted = exchange.responseBody?.omitted;
	return (
		<BodyBandFrame title="Response body">
			{omitted ? (
				<UnkeptBody omitted={omitted} runId={runId} />
			) : (
				<EmptyState variant="inline" title="No response body" />
			)}
		</BodyBandFrame>
	);
}

/** What the timing tiles of a redirected exchange sum over; nothing for one that followed no hop. */
export function SummedPhasesNote({ redirects }: { redirects?: readonly RedirectHop[] }) {
	const hops = redirects?.length ?? 0;
	if (hops === 0) return null;
	return <p className="text-xs text-muted-foreground">{summedPhasesNote(hops)}</p>;
}

/** @p runId is the stored run the exchange belongs to, which the row's Open run opens. */
export function ExchangeView({ exchange, runId }: { exchange: ConsoleExchange; runId?: string }) {
	// Memoized: a base64 body decodes to fresh bytes on every call, and an image
	// preview keyed on them would make a new object URL per render.
	const response = useMemo(() => viewedResponse(exchange), [exchange]);
	const requestBody = exchange.requestBody?.text;
	const hasResponseBody = Boolean(response.body || response.rawBytes);

	return (
		<Card pad="sm" className="space-y-3 shadow-none">
			<CutNotice exchange={exchange} />
			<CompactHeadersViewer headers={exchange.requestHeaders} title="Request headers" />
			{requestBody && (
				<BodyBand
					title="Request body"
					body={requestBody}
					headers={exchange.requestHeaders}
				/>
			)}
			<RedirectHops hops={exchange.redirects} />
			<CompactHeadersViewer headers={response.headers} title="Response headers" />
			{hasResponseBody ? (
				<BodyBand title="Response body" {...response} />
			) : (
				<AbsentResponseBody exchange={exchange} runId={runId} />
			)}
		</Card>
	);
}
