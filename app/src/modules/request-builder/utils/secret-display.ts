/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * What a surface that draws a sent request hides: the secret variables in scope now, as `••••`
 * (#1806, #1813, #4016). One masker over `collectSecrets`, so the Params SENDS line, the Body
 * Resolved view and the Response pane agree on what is secret and on the encoded spellings of it.
 * The session Console masks the same {@link secretValues} with its own marker (`console-rows.ts`).
 *
 * Display only. Callers mask what they draw and keep the true text in state, so a replay, a save
 * as example and a baseline still hold the value that was sent. A value rotated since a stored
 * exchange was recorded is not in scope and is drawn as stored.
 */

import type { ResponseHeadersPanelProps } from "@/components/shared/response-viewer";
import { SECRET_UI_MASK, collectSecrets, createSecretMasker } from "@/services/codegen";

type Variables = Parameters<typeof collectSecrets>[0];

export type SecretMasker = ReturnType<typeof createSecretMasker>;

/** The values of the secret variables in `variables`: what every display masker hides. */
export function secretValues(variables: Variables): string[] {
	return collectSecrets(variables, undefined);
}

/** The masker for the secret variables in `variables`, drawing `SECRET_UI_MASK` for each hit. */
export function uiSecretMasker(variables: Variables): SecretMasker {
	return createSecretMasker(secretValues(variables), true, undefined, SECRET_UI_MASK);
}

type SentHeaderProps = Pick<
	ResponseHeadersPanelProps,
	"requestHeaders" | "requestHeaderLines" | "wireRequestHeaders"
>;

/**
 * The three shapes the Headers tab lists a request's headers in, each value masked. The panel
 * lists the wire lines when there are any, else the lines, else the folded map, so all three are
 * masked rather than the one that happens to win. By value only (`apply`), never by header name: a
 * credential typed into a header is not a secret variable and is drawn as sent, as the Raw tab
 * draws it, so `applyHeader`'s hide-the-whole-value rule is the code snippet's, not this tab's.
 */
export function maskSentHeaders(masker: SecretMasker, headers: SentHeaderProps): SentHeaderProps {
	const { requestHeaders, requestHeaderLines, wireRequestHeaders } = headers;
	return {
		requestHeaders:
			requestHeaders &&
			Object.fromEntries(
				Object.entries(requestHeaders).map(([name, value]) => [name, masker.apply(value)])
			),
		requestHeaderLines: requestHeaderLines?.map((line) => ({
			...line,
			value: masker.apply(line.value),
		})),
		wireRequestHeaders: wireRequestHeaders?.map(
			([name, value]) => [name, masker.apply(value)] as const
		),
	};
}
