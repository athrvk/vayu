/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { app } from "electron";
import path from "path";
import { isDevelopmentBuild } from "./dev-mode.js";

/**
 * The directory the engine keeps its state in: logs, database and lock file.
 *
 * Production:
 *   - macOS: ~/Library/Application Support/Vayu
 *   - Windows: %APPDATA%/Vayu
 *   - Linux: ~/.config/Vayu Development: <repo>/engine/data
 *
 * A module of its own rather than a sidecar method because callers outside the sidecar need it when
 * there is no sidecar instance to ask: `app:getPaths` answers Settings whether or not the engine
 * came up, and `app-log.ts` names the log directory with it, which the sidecar itself logs through.
 */
export function engineDataDirectory(): string {
	if (isDevelopmentBuild()) {
		return path.join(app.getAppPath(), "..", "engine", "data");
	}
	return app.getPath("userData");
}
