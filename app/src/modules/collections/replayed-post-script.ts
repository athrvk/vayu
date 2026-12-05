/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import type { ScriptsOverride } from "@/modules/request-builder/components/LoadTestConfigDialog/buildLoadTestConfig";
import type { Collection, Request } from "@/types";
import {
	elementsParts,
	hasReplayedPostScript,
} from "@/modules/request-builder/utils/elements-parts";
import { walkAncestors } from "./tree-utils";

/**
 * Whether any request in `collectionIds` would have a post-request script replayed on sampled
 * responses at `scriptsOverride`: the single-request dialog's `hasReplayedPostScript` over each
 * request's resolved elements, the collection chain's included. `requestsByCollection` is the
 * run's stored rows, so a request still loading counts as none.
 */
export function anyReplayedPostScript(
	collectionIds: readonly string[],
	collections: readonly Collection[],
	requestsByCollection: ReadonlyMap<string, readonly Request[]>,
	scriptsOverride: ScriptsOverride
): boolean {
	return collectionIds.some((collectionId) => {
		const requests = requestsByCollection.get(collectionId);
		if (!requests?.length) return false;
		const chain = walkAncestors(collectionId, collections);
		return requests.some((request) =>
			hasReplayedPostScript(
				elementsParts(chain, request.id, request.elements ?? []),
				scriptsOverride
			)
		);
	});
}
