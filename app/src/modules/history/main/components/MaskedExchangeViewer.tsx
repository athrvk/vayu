/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * `UnifiedResponseViewer` for a stored exchange of a run, with a secret variable's value hidden in
 * the header values it lists, request and response alike (#4016), and in the response body
 * (#4147): `body` and `bodyRaw` as text, `rawBytes` by bytes, cut by `bodyIncomplete` (the caller's
 * "this body is a prefix": the engine's read cap or storage's cut) so a secret's prefix at its end
 * is hidden too. The values come from the `SentRequestScope` above (`useSentRequestMasker`); under
 * none everything is drawn as stored. The caller keeps the true text: only the viewer's copy is
 * masked.
 *
 * A component of its own, not a hook in the cards: a step list mounts up to 200 cards and only the
 * open ones draw a viewer, so the masker is built, and a body searched, where a viewer is. The body
 * is searched once per body: its memo is keyed on the fields, never on the `response` a caller
 * builds inline.
 */

import { useMemo } from "react";
import { UnifiedResponseViewer } from "@/components/shared/response-viewer";
import type { UnifiedResponseViewerProps } from "@/components/shared/response-viewer";
import { useSentRequestMasker } from "@/modules/request-builder/hooks/useSentRequestMasker";
import {
	maskReceivedHeaders,
	maskResponseBodyFields,
	maskSentHeaders,
} from "@/modules/request-builder/utils/secret-display";

export default function MaskedExchangeViewer({
	response,
	request,
	...rest
}: UnifiedResponseViewerProps) {
	const masker = useSentRequestMasker();
	const responseHeaders = response?.headers;
	const responseHeaderLines = response?.headerLines;
	const requestHeaders = request?.headers;
	const { body, bodyRaw, rawBytes, bodyIncomplete } = response ?? {};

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

	const maskedBody = useMemo(() => {
		if (!masker || body === undefined) return null;
		return maskResponseBodyFields(masker, { body, bodyRaw, rawBytes }, bodyIncomplete);
	}, [masker, body, bodyRaw, rawBytes, bodyIncomplete]);

	return (
		<UnifiedResponseViewer
			{...rest}
			response={response && { ...response, ...masked?.received, ...maskedBody }}
			request={
				request && masked?.requestHeaders
					? { ...request, headers: masked.requestHeaders }
					: request
			}
		/>
	);
}
