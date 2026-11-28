/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * An `assert.snapshot` row's action that records the baseline (#3807), "use what the server just
 * answered": it hands the list at the element's method, from the builder's current response, to
 * `onRecord`, which writes it through a typed edit's path, so the summary and baseline field
 * follow. A paged list is recorded whole, as the engine read it for the Send, or not at all
 * (`baselineFromResponse`, #3824). Here, not in `components/shared/ElementList`, because the
 * response is the builder's: the list renders it through `renderAboveForm` and knows nothing of it
 * (the collection's tab has no response).
 */

import { Button, DisabledHint } from "@/components/ui";
import type { ElementDef } from "@/types";
import type { ResponseState } from "../../../types";
import { baselineFromResponse, snapshotMethodOf } from "../../../utils/list-snapshot-baseline";

interface SnapshotBaselineActionProps {
	element: ElementDef;
	/** The builder's current response; `null` or `undefined` before anything was sent. */
	response: ResponseState | null | undefined;
	onRecord: (baseline: unknown[]) => void;
}

export default function SnapshotBaselineAction({
	element,
	response,
	onRecord,
}: SnapshotBaselineActionProps) {
	const recording = baselineFromResponse(response, snapshotMethodOf(element.config));
	const baseline = "baseline" in recording ? recording.baseline : null;

	return (
		<DisabledHint reason={"reason" in recording ? recording.reason : undefined}>
			<Button
				variant="outline"
				size="sm"
				disabled={!baseline}
				onClick={() => baseline && onRecord(baseline)}
			>
				Use the current reply as the baseline
			</Button>
		</DisabledHint>
	);
}
