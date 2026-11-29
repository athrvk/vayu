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
