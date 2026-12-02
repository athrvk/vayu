/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The tabs that draw the request as it was sent, with a secret variable's value hidden (#4016):
 * the Headers tab's request list and the Raw tab's `>` half. The request line's URL, the header
 * lines and the body all sit inside `rawRequest`, so masking that text covers the three. The
 * Cookies tab draws the redirect hops the send followed, whose URL a redirect may have echoed.
 *
 * Masked at render, from the secrets in scope now (the builder's, or a `SentRequestScope` above
 * it): `ResponseState` keeps the true text, so save as example, the baseline actions and a replay
 * send what was sent. A frame the engine cut (`rawRequestTruncated`, #4060) is masked at its tail
 * too, a prefix of a secret included. The response half and the Body tab are the server's text and
 * are not masked; a hop is drawn masked in full, as the Console's hop list is.
 * One tab each, so a pane that never opens them builds no masker.
 */

import { useMemo } from "react";
import {
	ResponseHeadersPanel,
	type ResponseHeadersPanelProps,
} from "@/components/shared/response-viewer";
import { useRequestBuilderContext } from "../../context";
import { useSentRequestVariables } from "../../context/sent-request-scope";
import { maskSentHeaders, maskStoredText, uiSecretMasker } from "../../utils/secret-display";
import RawRequestResponse, { type RawRequestResponseProps } from "./RawRequestResponse";
import ResponseCookies, { type ResponseCookiesProps } from "./ResponseCookies";

/** The variables the sent request is masked against. */
function useMaskingVariables() {
	return useSentRequestVariables(useRequestBuilderContext().getAllVariables);
}

export function MaskedHeadersPanel(props: ResponseHeadersPanelProps) {
	const getAllVariables = useMaskingVariables();
	const { requestHeaders, requestHeaderLines, wireRequestHeaders } = props;
	const masked = useMemo(
		() =>
			maskSentHeaders(uiSecretMasker(getAllVariables()), {
				requestHeaders,
				requestHeaderLines,
				wireRequestHeaders,
			}),
		[getAllVariables, requestHeaders, requestHeaderLines, wireRequestHeaders]
	);
	return <ResponseHeadersPanel {...props} {...masked} />;
}

export function MaskedRawRequestResponse({
	rawRequest,
	rawRequestTruncated,
	response,
}: RawRequestResponseProps & {
	/** `ResponseState.rawRequestTruncated`: the frame's tail is masked as a possible start of a secret. */
	rawRequestTruncated?: boolean;
}) {
	const getAllVariables = useMaskingVariables();
	// `getAllVariables` changes with any variable, so a secret marked or rotated redraws the tab.
	const shownRequest = useMemo(
		() => maskStoredText(uiSecretMasker(getAllVariables()), rawRequest, rawRequestTruncated),
		[getAllVariables, rawRequest, rawRequestTruncated]
	);
	return <RawRequestResponse rawRequest={shownRequest} response={response} />;
}

export function MaskedResponseCookies(props: Omit<ResponseCookiesProps, "masker">) {
	const getAllVariables = useMaskingVariables();
	const masker = useMemo(() => uiSecretMasker(getAllVariables()), [getAllVariables]);
	return <ResponseCookies {...props} masker={masker} />;
}
