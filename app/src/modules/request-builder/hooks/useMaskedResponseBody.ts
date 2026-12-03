/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A response body as a pane draws it, each secret value masked (#4147): the masker of
 * {@link useSentRequestMasker} over {@link maskResponseBodyFields}. Display only; the caller keeps
 * the true body for what it persists.
 *
 * Masked once per body: the memo is keyed on the three fields and @p cut themselves, never on the
 * object a caller builds inline each render, so a 2 MB body is searched again only when it, the cut
 * flag or the secrets change. Under no masker the fields come back as given.
 *
 * @p needed is false for a host with no body to draw yet; no masker is built.
 */

import { useMemo } from "react";
import { maskResponseBodyFields, type ResponseBodyFields } from "../utils/secret-display";
import { useSentRequestMasker } from "./useSentRequestMasker";

export function useMaskedResponseBody(
	fields: ResponseBodyFields,
	cut: boolean | undefined,
	needed = true
): ResponseBodyFields {
	const masker = useSentRequestMasker(needed);
	const { body, bodyRaw, rawBytes } = fields;
	return useMemo(
		() => maskResponseBodyFields(masker, { body, bodyRaw, rawBytes }, cut),
		[masker, body, bodyRaw, rawBytes, cut]
	);
}
