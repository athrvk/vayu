/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The variables the panes that draw a sent request mask against, when they are not the builder's
 * own (#4016). History's run copy mounts its provider with no collection: the provider's
 * `collectionId` also scopes the previews, the data contract, the inherited chain and the copy's
 * own state, which the copy must not take on. The run's collection reaches the masker through
 * here instead, and nothing else reads it. A host with no collection (a single-request load run, the
 * inbox tab) declares it with `collectionId` undefined: the globals and the active environment.
 */

import type { ReactNode } from "react";
import { useVariableResolver } from "@/hooks/useVariableResolver";
import { SentRequestScopeContext } from "./sent-request-scope";

/** Masks the sent request below it against @p collectionId's chain, the environment and globals. */
export function SentRequestScope({
	collectionId,
	children,
}: {
	collectionId: string | undefined;
	children: ReactNode;
}) {
	const { getAllVariables } = useVariableResolver({ collectionId });
	return (
		<SentRequestScopeContext.Provider value={getAllVariables}>
			{children}
		</SentRequestScopeContext.Provider>
	);
}
