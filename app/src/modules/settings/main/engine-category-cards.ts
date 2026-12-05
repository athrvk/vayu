/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The cards an engine settings category renders above its config entries: the other half of
 * `engine-categories.ts`, split off for the reason `app-panel-components.ts` is (#1146). That
 * registry is read by the Drawer's category tree, the palette and the settings index, alive on every
 * tab, so a component listed there arrives at startup whatever `Shell` does with `SettingsMain`.
 * Only `SettingsMain` and its tests import this file.
 *
 * A card is an engine surface `GET /config` does not describe: a registry with its own CRUD routes
 * (#707), a diagnostic that sends rather than stores (#708), so the generic entry renderer cannot
 * draw it. Looked up by category here rather than branched on in `SettingsMain`, so the view
 * carries no list of categories it treats specially. A card saves on its own (the Save bar belongs
 * to the config entries), the split `CookiesCard` has inside the General panel.
 */

import type { ComponentType } from "react";
import type { EngineSettingsCategory } from "@/types";
import { ClientCertificatesCard } from "./panels/ClientCertificatesCard";
import { ConnectionTestCard } from "./panels/ConnectionTestCard";

export const ENGINE_CATEGORY_CARDS: Partial<
	Record<EngineSettingsCategory, readonly ComponentType[]>
> = {
	// Here, not in a category of their own: they are how a request leaves this machine, beside the
	// proxy and trust settings. The test is the last of the two, and above the entries, as it is
	// used *after* changing one of them.
	network_performance: [ClientCertificatesCard, ConnectionTestCard],
};
