/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { formatNumber, formatTrimmed } from "@/lib/format-number";
import { pluralize } from "@/modules/dashboard/utils/format";

/**
 * The stream caps a run states, in the start dialog's units (`20 s`, `250 events`), duration first.
 * A cap the run does not state (an older run, or one that never streamed) is left out, so the
 * result is empty when neither is stated and the caller draws nothing (#4235).
 *
 * The duration is stored in whole milliseconds and the dialog takes seconds, so it prints in
 * seconds with up to three decimals: `1500` reads `1.5 s`, never a rounded `2 s`.
 */
export function formatStreamCaps(
	maxStreamDurationMs: number | undefined,
	maxStreamEvents: number | undefined
): string[] {
	const caps: string[] = [];
	if (maxStreamDurationMs != null) caps.push(`${formatTrimmed(maxStreamDurationMs / 1000, 3)} s`);
	if (maxStreamEvents != null) {
		caps.push(`${formatNumber(maxStreamEvents)} ${pluralize(maxStreamEvents, "event")}`);
	}
	return caps;
}
