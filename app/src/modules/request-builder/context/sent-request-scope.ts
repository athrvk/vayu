/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/** What a `SentRequestScope` declares; `SentRequestScope.tsx` has the why. */

import { createContext, useContext } from "react";
import type { ResolvedVariable } from "@/types";

type GetVariables = () => Record<string, ResolvedVariable>;

export const SentRequestScopeContext = createContext<GetVariables | null>(null);

/** The scope a `SentRequestScope` above declares, or null for the builder's own. */
export function useSentRequestScope(): GetVariables | null {
	return useContext(SentRequestScopeContext);
}

/**
 * The variables a surface that draws the sent request masks against (#4016, #4059): the scope a
 * `SentRequestScope` above declares, else @p own, the builder's `getAllVariables`. Every such
 * surface reads it here, so none keeps a copy of the fallback. The caller passes `own` because it
 * already holds the context, and this file stays free of it.
 */
export function useSentRequestVariables(own: GetVariables): GetVariables {
	return useSentRequestScope() ?? own;
}
