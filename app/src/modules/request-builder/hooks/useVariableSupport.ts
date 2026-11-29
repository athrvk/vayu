/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The builder's variable scope in the shape variable-aware inputs take as a prop. `VariableInput`
 * and `KeyValueEditor` take a `VariableSupport` rather than call `useRequestBuilderContext()`,
 * which throws without a provider (#564); this is the one adapter, not a `useMemo` copied into each
 * builder call site. Memoised on its members: it is a prop on a `memo` row, and a fresh identity
 * would re-render every row of the densest table per keystroke. `maskSecrets` reads secrets when
 * called, so the memo never holds secret text, and is rebuilt only with the variables it masks
 * against, which change with any variable (#1810). Those are the `SentRequestScope`'s above, else
 * the builder's own `getAllVariables` (#4059): a reopened run's copy masks against its collection.
 * Every other member comes off the context, `dataColumns` (#600)
 * and `deferredVariables` (#2741) included: the provider resolves them from data it holds, as a
 * token painter querying the cache would need a `QueryClientProvider` above every `VariableInput`.
 */

import { useMemo } from "react";
import type { VariableSupport } from "@/types";
import { useRequestBuilderContext } from "../context/RequestBuilderContext";
import { useSentRequestVariables } from "../context/sent-request-scope";
import { uiSecretMasker } from "../utils/secret-display";

export function useVariableSupport(): VariableSupport {
	const {
		resolveField,
		getAllVariables,
		getVariableOrigins,
		updateVariable,
		writableScopes,
		dataColumns,
		deferredVariables,
	} = useRequestBuilderContext();
	const sentVariables = useSentRequestVariables(getAllVariables);
	return useMemo(
		() => ({
			resolveField,
			getAllVariables,
			getVariableOrigins,
			updateVariable,
			writableScopes,
			dataColumns,
			deferredVariables,
			maskSecrets: (text: string) => uiSecretMasker(sentVariables()).apply(text),
		}),
		[
			resolveField,
			getAllVariables,
			getVariableOrigins,
			updateVariable,
			writableScopes,
			dataColumns,
			deferredVariables,
			sentVariables,
		]
	);
}
