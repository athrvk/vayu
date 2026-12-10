/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * `UnifiedResponseViewer` for a stored exchange of a run, with a secret variable's value hidden in
 * the header values it lists, request and response alike (#4016), in an MCP reply's final
 * response (#4234), and in the response body (#4147): `body` and `bodyRaw` as text, `rawBytes` by
 * bytes, cut by `bodyIncomplete` (the caller's "this body is a prefix": the engine's read cap or
 * storage's cut) so a secret's prefix at its end is hidden too. A streamed exchange's event rows and joined reply are masked too (#4166,
 * `maskStreamEvents`), by the split rule the MCP server reads with, the list cut when it is a prefix
 * (`eventsTruncated`) or the body it is parsed from is, and that body by the same rule with the
 * rows' masking (#4174). The values come from the `SentRequestScope` above
 * (`useSentRequestMasker`); under none everything is drawn as stored. The caller keeps the true
 * text: only the viewer's copy is masked.
 *
 * A component of its own, not a hook in the cards: a step list mounts up to 200 cards and only the
 * open ones draw a viewer, so the masker is built, and a body searched, where a viewer is. The body
 * is searched once per body and the events once per list: each memo is keyed on the fields, never
 * on the `response` or `events` node a caller builds inline.
 */

import { useMemo } from "react";
import { UnifiedResponseViewer } from "@/components/shared/response-viewer";
import type { UnifiedResponseViewerProps } from "@/components/shared/response-viewer";
import { useSentRequestMasker } from "@/modules/request-builder/hooks/useSentRequestMasker";
import {
	maskReceivedHeaders,
	maskResponseBodyFields,
	maskSentHeaders,
	maskStreamEvents,
	storedStreamEnds,
} from "@/modules/request-builder/utils/secret-display";

export default function MaskedExchangeViewer({
	response,
	request,
	events,
	...rest
}: UnifiedResponseViewerProps) {
	const masker = useSentRequestMasker();
	const responseHeaders = response?.headers;
	const responseHeaderLines = response?.headerLines;
	const requestHeaders = request?.headers;
	const { body, bodyRaw, rawBytes, bodyIncomplete } = response ?? {};

	const mcp = response?.mcp;
	const mcpResponse = mcp?.response;
	const maskedMcpResponse = useMemo(
		() => (masker && mcpResponse !== undefined ? masker.apply(mcpResponse) : mcpResponse),
		[masker, mcpResponse]
	);

	// Keyed on the headers, not the props: a caller builds `response` and `request` inline.
	const masked = useMemo(() => {
		if (!masker) return null;
		return {
			received:
				responseHeaders &&
				maskReceivedHeaders(masker, {
					headers: responseHeaders,
					headerLines: responseHeaderLines,
				}),
			requestHeaders:
				requestHeaders && maskSentHeaders(masker, { requestHeaders }).requestHeaders,
		};
	}, [masker, responseHeaders, responseHeaderLines, requestHeaders]);

	const { items, streamText, eventsTruncated } = events ?? {};
	const maskedEvents = useMemo(() => {
		if (!items) return null;
		const ends = storedStreamEnds({ eventsTruncated, bodyCut: bodyIncomplete });
		return maskStreamEvents(masker, { events: items, streamText }, ends);
	}, [masker, items, streamText, eventsTruncated, bodyIncomplete]);

	// A streamed exchange's body is the text its events are parsed from (#4174).
	const maskedItems = maskedEvents?.events;
	const maskedBody = useMemo(() => {
		if (!masker || body === undefined) return null;
		const stream = items && maskedItems && { raw: items, masked: maskedItems };
		return maskResponseBodyFields(masker, { body, bodyRaw, rawBytes }, bodyIncomplete, stream);
	}, [masker, body, bodyRaw, rawBytes, bodyIncomplete, items, maskedItems]);

	return (
		<UnifiedResponseViewer
			{...rest}
			events={
				events && maskedEvents
					? { ...events, items: maskedEvents.events, streamText: maskedEvents.streamText }
					: events
			}
			response={
				response && {
					...response,
					...masked?.received,
					...maskedBody,
					...(mcp && { mcp: { ...mcp, response: maskedMcpResponse } }),
				}
			}
			request={
				request && masked?.requestHeaders
					? { ...request, headers: masked.requestHeaders }
					: request
			}
		/>
	);
}
