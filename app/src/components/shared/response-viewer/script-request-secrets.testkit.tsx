/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A `pm.sendRequest` record whose request half spliced a secret variable into its URL, a header
 * value and its body (#4057), and the scope that makes `useSentRequestMasker` mask it. Shared by
 * every suite that renders a script request row, so each asserts against the same fixture.
 */

import type { ReactNode } from "react";
import { SentRequestScopeContext } from "@/modules/request-builder/context/sent-request-scope";
import type { ResolvedVariable, ScriptRequestRecord } from "@/types";

export const SECRET = "s3cr3t-key-9f2";
export const NOT_SECRET = "eu-1";

export type TestVariables = Record<string, { value: string; secret?: boolean }>;

export const SECRET_VARIABLES: TestVariables = {
	apiKey: { value: SECRET, secret: true },
	region: { value: NOT_SECRET },
};

/** A `SentRequestScope` over @p variables, as a Testing Library `wrapper`. */
export function scopeOf(variables: TestVariables = SECRET_VARIABLES) {
	const resolved: Record<string, ResolvedVariable> = Object.fromEntries(
		Object.entries(variables).map(([name, v]) => [name, { ...v, scope: "global" as const }])
	);
	// One getter per scope: the masker is keyed on its identity, so a new one each render would
	// rebuild it and hide what a mask-count assertion counts.
	const getVariables = () => resolved;
	return function Scope({ children }: { children: ReactNode }) {
		return (
			<SentRequestScopeContext.Provider value={getVariables}>
				{children}
			</SentRequestScopeContext.Provider>
		);
	};
}

/** The URL as the script wrote it, the secret in its path. */
export const STORED_URL = `https://h.example.test/${SECRET}/x?r=${NOT_SECRET}`;

/**
 * The record a script made. The response header echoes the secret, as a server may: a surface that
 * hides the value hides that copy too (#4016). The body echoes nothing; a case about a body that
 * does replaces `response` (`ScriptRequestRow.response-body.test.tsx`).
 */
export function secretRecord(overrides: Partial<ScriptRequestRecord["request"]> = {}) {
	const record: ScriptRequestRecord = {
		source: "pre",
		status: 200,
		statusText: "OK",
		request: {
			method: "POST",
			url: STORED_URL,
			sentHeaders: { "X-Key": SECRET, "X-Region": NOT_SECRET },
			sentHeaderLines: [
				{ name: "X-Key", value: SECRET },
				{ name: "X-Region", value: NOT_SECRET },
			],
			body: `{"key":"${SECRET}","region":"${NOT_SECRET}"}`,
			...overrides,
		},
		response: { headers: { "x-echo": SECRET }, body: "ok", bodyBytes: 2 },
		totalMs: 5,
	};
	return record;
}

/** How many times @p text appears in @p haystack. */
export function occurrences(haystack: string, text: string): number {
	return haystack.split(text).length - 1;
}
