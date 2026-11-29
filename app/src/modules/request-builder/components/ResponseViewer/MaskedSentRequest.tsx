/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The two tabs that draw the request as it was sent, with a secret variable's value hidden (#4016):
 * the Headers tab's request list and the Raw tab's `>` half. The request line's URL, the header
 * lines and the body all sit inside `rawRequest`, so masking that text covers the three.
 *
 * Masked at render, from the secrets in scope now (the builder's, or a `SentRequestScope` above
 * it): `ResponseState` keeps the true text, so save as example, the baseline actions and a replay
 * send what was sent. The response half and the Body tab are the server's text and are not masked.
 * One tab each, so a pane that never opens them builds no masker.
 */

import { useMemo } from "react";
import {
	ResponseHeadersPanel,
	type ResponseHeadersPanelProps,
} from "@/components/shared/response-viewer";
import { useRequestBuilderContext } from "../../context";
import { useSentRequestScope } from "../../context/sent-request-scope";
import { maskSentHeaders, uiSecretMasker } from "../../utils/secret-display";
import RawRequestResponse, { type RawRequestResponseProps } from "./RawRequestResponse";

/** The variables the sent request is masked against. */
function useSentRequestVariables() {
	const { getAllVariables } = useRequestBuilderContext();
	return useSentRequestScope() ?? getAllVariables;
}

export function MaskedHeadersPanel(props: ResponseHeadersPanelProps) {
	const getAllVariables = useSentRequestVariables();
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

export function MaskedRawRequestResponse({ rawRequest, response }: RawRequestResponseProps) {
	const getAllVariables = useSentRequestVariables();
	// `getAllVariables` changes with any variable, so a secret marked or rotated redraws the tab.
	const shownRequest = useMemo(
		() => uiSecretMasker(getAllVariables()).apply(rawRequest),
		[getAllVariables, rawRequest]
	);
	return <RawRequestResponse rawRequest={shownRequest} response={response} />;
}
