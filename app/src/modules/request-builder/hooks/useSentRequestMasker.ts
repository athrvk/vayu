/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The masker for a pane that draws a script's `pm.sendRequest` records, which carry the request as
 * the script wrote it, not as the engine masked it by header name (#4057). The variables are the
 * `SentRequestScope` above, else the builder's own, so the Console tab and a History step agree
 * with the Raw and Headers tabs (`MaskedSentRequest.tsx`).
 *
 * Reads the two contexts and nothing else: a pane under neither (a bare render of a shared
 * component) gets `undefined` and draws the records as stored, rather than throwing or reaching for
 * a query client. Every host in the app declares a scope, the inbox tab's capture list and detail
 * pane included (#4016).
 *
 * @p needed is false for a host that has nothing to draw yet (a step card with no error, one of up
 * to 200 mounted at once): no masker is built, and the hook order is unchanged.
 */

import { useContext, useMemo } from "react";
import { RequestBuilderContext } from "../context/RequestBuilderContext";
import { useSentRequestScope } from "../context/sent-request-scope";
import { uiSecretMasker, type SecretMasker } from "../utils/secret-display";

export function useSentRequestMasker(needed = true): SecretMasker | undefined {
	const scope = useSentRequestScope();
	const builder = useContext(RequestBuilderContext);
	const getAllVariables = scope ?? builder?.getAllVariables;
	// `getAllVariables` changes with any variable, so a secret marked or rotated rebuilds the masker.
	return useMemo(
		() => (needed && getAllVariables ? uiSecretMasker(getAllVariables()) : undefined),
		[needed, getAllVariables]
	);
}
