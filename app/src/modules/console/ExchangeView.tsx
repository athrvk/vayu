/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A Console row's exchange (#3634): request and response headers and bodies in the shared
 * `UnifiedResponseViewer`, as History's step card draws a stored one; every value is the row's,
 * masked before it reached the ring. A body the ring cut at `CONSOLE_BODY_MAX_CHARS` says so above
 * the viewer, and a row with a run points at History, whose stored trace keeps more. A binary
 * response body the ring never held says so in the viewer's body tab (`UnkeptBody`, #4011), where
 * "No response body" would be false, and a row with a run points at Open run. The hops a
 * redirected exchange followed list above the viewer (`RedirectHops`), and {@link SummedPhasesNote}
 * is what the row's timing tiles carry for it, since each phase sums the hops and the final request.
 */

import { useMemo } from "react";
import { EmptyState } from "@/components/shared/EmptyState";
import { UnifiedResponseViewer } from "@/components/shared/response-viewer";
import { RedirectHops } from "@/components/shared/response-viewer/RedirectHops";
import { summedPhasesNote } from "@/components/shared/response-viewer/summed-phases-note";
import type { RedirectHop } from "@/types";
import {
	CONSOLE_BODY_MAX_CHARS,
	type ConsoleBody,
	type ConsoleExchange,
} from "@/stores/console-store";
import { formatBytes } from "@/lib/format-number";
import { decodeResponseBody } from "@/modules/request-builder/utils/response-bytes";

/** The response body as the viewer takes it: text, or the bytes of a base64 one. */
function viewedResponse(exchange: ConsoleExchange) {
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

/** What the viewer's body tab says for a body the ring did not keep, in place of "No response body". */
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
	return (
		<div className="space-y-2">
			<CutNotice exchange={exchange} />
			<RedirectHops hops={exchange.redirects} />
			<UnifiedResponseViewer
				response={response}
				request={{
					headers: exchange.requestHeaders,
					body: exchange.requestBody?.text,
				}}
				emptyBody={
					exchange.responseBody?.omitted && (
						<UnkeptBody omitted={exchange.responseBody.omitted} runId={runId} />
					)
				}
				className="max-h-[400px]"
			/>
		</div>
	);
}
