/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { useCallback, useState } from "react";

export interface Announcement {
	text: string;
	/** Bumped per `announce`, so the same words twice are still a change for `LiveRegion`. */
	seq: number;
}

/**
 * State for a `LiveRegion` fed from an event handler. `announce` is stable, so an effect can
 * depend on it.
 */
export function useAnnouncement() {
	const [announcement, setAnnouncement] = useState<Announcement>({ text: "", seq: 0 });
	const announce = useCallback(
		(text: string) => setAnnouncement((prev) => ({ text, seq: prev.seq + 1 })),
		[]
	);
	return { announcement, announce };
}
