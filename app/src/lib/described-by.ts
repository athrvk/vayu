/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/** The ids a control's `aria-describedby` names, space-joined; undefined when there are none. */
export function joinDescribedBy(...ids: (string | undefined)[]): string | undefined {
	const named = ids.filter(Boolean);
	return named.length > 0 ? named.join(" ") : undefined;
}
