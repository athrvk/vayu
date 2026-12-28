/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/** What the Response pane's `SecretRevealScope` declares; `SecretReveal.tsx` has the why. */

import { createContext, useContext } from "react";
import type { useSentRequestScope } from "../../context/sent-request-scope";

export interface SecretReveal {
	revealed: boolean;
	/** Whether a secret variable in scope holds a value, so whether there is anything to reveal. */
	hasSecrets: boolean;
	toggle: () => void;
	/** The scope above the pane, which {@link StillHidden} puts back while the pane is revealed. */
	hiddenScope: ReturnType<typeof useSentRequestScope>;
}

const NOTHING_TO_REVEAL: SecretReveal = {
	revealed: false,
	hasSecrets: false,
	toggle: () => {},
	hiddenScope: null,
};

export const SecretRevealContext = createContext<SecretReveal>(NOTHING_TO_REVEAL);

export function useSecretReveal(): SecretReveal {
	return useContext(SecretRevealContext);
}
