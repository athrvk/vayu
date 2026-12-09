/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Settings > General > Reset to defaults. `resetAll` waits on the save flush and, if an edit did
 * not land, on the user's answer, so `resetting` is true for that whole wait and the pressed
 * button shows it (#4265). `onStart` closes the confirm dialog before the wait begins.
 */

import { useState } from "react";
import { useClientSettingsStore } from "@/stores";

export function useResetSettings(
	onStart: () => void
): [resetting: boolean, reset: () => Promise<void>] {
	const resetAll = useClientSettingsStore((s) => s.resetAll);
	const [resetting, setResetting] = useState(false);
	const reset = async () => {
		onStart();
		setResetting(true);
		try {
			await resetAll();
		} finally {
			setResetting(false);
		}
	};
	return [resetting, reset];
}
