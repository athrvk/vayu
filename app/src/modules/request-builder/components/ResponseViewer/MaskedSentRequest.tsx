/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The tabs that draw an exchange with a secret variable's value hidden (#4016): the Headers tab's
 * request list and the Raw tab's `>` half, whose `rawRequest` holds the request line's URL, the
 * header lines and the body, and every header value the server sent back (the Headers tab's
 * response list, the Raw tab's `<` header lines, the Cookies tab's final cookies). The Cookies tab
 * also draws the redirect hops the send followed, whose URL a redirect may have echoed.
 *
 * Masked at render, from the secrets in scope now (the builder's, or a `SentRequestScope` above
 * it): `ResponseState` keeps the true text, so save as example, the baseline actions and a replay
 * send what was sent. A frame the engine cut (`rawRequestTruncated`, #4060) is masked at its tail
 * too, a prefix of a secret included. A response header is masked by its value alone, never its
 * name, whatever the server meant by it; the status line is not masked here, and a hop is drawn
 * masked in full, as the Console's hop list is. The response body is masked once by the pane
 * (`useMaskedResponseBody`, #4147) and arrives in `response` already hidden, so the Raw tab prints
 * the same text the Body tab draws.
 *
 * The Body tab of a send that never got a response draws `ClientErrorView` through
 * {@link MaskedClientErrorView} (#4154): a transport error quotes the URL it failed on, and the
 * Console masks the same message. `ClientErrorView` draws no URL of its own (only a host variable's
 * name, read from the template), so only the message is masked.
 *
 * One tab each, so a pane that never opens them builds no masker.
 */

import { useMemo } from "react";
import {
	ResponseHeadersPanel,
	type ResponseHeadersPanelProps,
} from "@/components/shared/response-viewer";
import { useRequestBuilderContext } from "../../context";
import { useSentRequestVariables } from "../../context/sent-request-scope";
import {
	maskReceivedHeaders,
	maskSentHeaders,
	maskStoredText,
	uiSecretMasker,
} from "../../utils/secret-display";
import ClientErrorView, { type ClientErrorViewProps } from "./ClientErrorView";
import RawRequestResponse, { type RawRequestResponseProps } from "./RawRequestResponse";
import ResponseCookies, { type ResponseCookiesProps } from "./ResponseCookies";

/** The variables the sent request is masked against. */
function useMaskingVariables() {
	return useSentRequestVariables(useRequestBuilderContext().getAllVariables);
}

export function MaskedHeadersPanel(props: ResponseHeadersPanelProps) {
	const getAllVariables = useMaskingVariables();
	const {
		requestHeaders,
		requestHeaderLines,
		wireRequestHeaders,
		responseHeaders,
		responseHeaderLines,
	} = props;
	const masked = useMemo(() => {
		const masker = uiSecretMasker(getAllVariables());
		const received = maskReceivedHeaders(masker, {
			headers: responseHeaders ?? {},
			headerLines: responseHeaderLines,
		});
		return {
			...maskSentHeaders(masker, { requestHeaders, requestHeaderLines, wireRequestHeaders }),
			responseHeaders: received.headers,
			responseHeaderLines: received.headerLines,
		};
	}, [
		getAllVariables,
		requestHeaders,
		requestHeaderLines,
		wireRequestHeaders,
		responseHeaders,
		responseHeaderLines,
	]);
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
	const { headers, headerLines } = response;
	// `getAllVariables` changes with any variable, so a secret marked or rotated redraws the tab.
	// The headers are memoised on their own identities: the exchange the tab builds is keyed on them.
	const shown = useMemo(() => {
		const masker = uiSecretMasker(getAllVariables());
		return {
			rawRequest: maskStoredText(masker, rawRequest, rawRequestTruncated),
			...maskReceivedHeaders(masker, { headers, headerLines }),
		};
	}, [getAllVariables, rawRequest, rawRequestTruncated, headers, headerLines]);
	return (
		<RawRequestResponse
			rawRequest={shown.rawRequest}
			response={{ ...response, headers: shown.headers, headerLines: shown.headerLines }}
		/>
	);
}

export function MaskedResponseCookies(props: Omit<ResponseCookiesProps, "masker">) {
	const getAllVariables = useMaskingVariables();
	const masker = useMemo(() => uiSecretMasker(getAllVariables()), [getAllVariables]);
	return <ResponseCookies {...props} masker={masker} />;
}

export function MaskedClientErrorView({ errorMessage, ...rest }: ClientErrorViewProps) {
	const getAllVariables = useMaskingVariables();
	const shown = useMemo(
		() =>
			errorMessage &&
			maskStoredText(uiSecretMasker(getAllVariables()), errorMessage, undefined),
		[getAllVariables, errorMessage]
	);
	return <ClientErrorView {...rest} errorMessage={shown} />;
}
