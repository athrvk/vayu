/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import type { ReactNode } from "react";
import { useRequestQuery } from "@/queries/collections";
import { SentRequestScope } from "./SentRequestScope";

/**
 * What a collection-run step's drawn text is masked against (#4057, #4175): the step's request's
 * own collection, else the run's. A recursive run sends the requests of nested collections, whose
 * secret variables sit below the run's collection and so are not in its chain.
 *
 * It reads the request (one cached `GET /requests/:id` per distinct request), so a host mounts it
 * only around content that draws masked text: a collapsed row with nothing to show builds no
 * resolver and asks for no request. While the request is loading or gone the run's collection is
 * the scope.
 */
export function StepScope({
	requestId,
	runCollectionId,
	children,
}: {
	requestId: string | undefined;
	runCollectionId: string | undefined;
	children: ReactNode;
}) {
	const { data: request } = useRequestQuery(requestId ?? null);
	return (
		<SentRequestScope collectionId={request?.collectionId ?? runCollectionId}>
			{children}
		</SentRequestScope>
	);
}
