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
 * the stack's height is the row's and the list is the only scroller around it. Every value is the
 * row's, masked before it reached the ring. A body the ring cut at `CONSOLE_BODY_MAX_CHARS` says so
 * above the stack, and a row with a run points at History, whose stored trace keeps more. A binary
 * response body the ring never held says so in the response body's place (`UnkeptBody`, #4011),
 * where "No response body" would be false, and a row with a run points at Open run. An MCP reply
 * draws the tool result above the response body (`McpResult`, #4129).
 * {@link SummedPhasesNote} is what the row's timing tiles carry for a redirected exchange, since
 * each phase sums the hops and the final request; the tiles themselves are `SampledExchange`'s.
 */

import { useMemo } from "react";
import { EmptyState } from "@/components/shared/EmptyState";
import { BodyBand, BodyBandFrame } from "@/components/shared/response-viewer/BodyBand";
import { CompactHeadersViewer } from "@/components/shared/response-viewer/HeadersViewer";
import McpResultView from "@/components/shared/response-viewer/McpResultView";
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

/**
 * The MCP tool result above the response body band, for an exchange whose reply is MCP (#4129). The
 * view's own `max-h-[50%]` resolves against nothing in this height-less stack, so the box around
 * it bounds the height and scrolls, as `BodyBand`'s editor does; `empty:hidden` drops the box,
 * border and gap included, when the view steps aside. The engine's final response is drawn when the
 * row kept it whole (#4234); a body or a request body that is a prefix (the engine's read cap, a
 * storage cut, or the ring's own) is never read, the request's for the `id` a stream must answer.
 */
function McpResult({
	exchange,
	response,
}: {
	exchange: ConsoleExchange;
	response: ViewedResponse;
}) {
	const incomplete = Boolean(exchange.responseBodyPartial || exchange.responseBody?.cut);
	const final = exchange.mcp?.response;
	const sent = exchange.requestBody;
	return (
		<div className="max-h-64 overflow-auto rounded-md border border-rule empty:hidden [&>section]:border-b-0">
			<McpResultView
				body={response.body}
				bodyRaw={response.bodyRaw}
				rawBytes={response.rawBytes}
				incomplete={incomplete}
				response={final?.cut ? undefined : final?.text}
				requestBody={exchange.requestBodyPartial || sent?.cut ? undefined : sent?.text}
			/>
		</div>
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
			{exchange.mcp && hasResponseBody && (
				<McpResult exchange={exchange} response={response} />
			)}
			{hasResponseBody ? (
				<BodyBand title="Response body" {...response} />
			) : (
				<AbsentResponseBody exchange={exchange} runId={runId} />
			)}
		</Card>
	);
}
