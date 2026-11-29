/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { pluralize } from "@/modules/dashboard/utils/format";

/**
 * What a timing breakdown's phases are summed over once a redirect was followed: the engine adds
 * each hop's libcurl timers into the phase fields, so there is one request per followed redirect
 * plus the one that answered finally. The one sentence for the request builder's Timing tab and the
 * session Console's rows.
 */
export function summedPhasesNote(redirectCount: number): string {
	return `Phases are summed over ${redirectCount + 1} requests: ${redirectCount} ${pluralize(redirectCount, "redirect")} and the final response.`;
}
