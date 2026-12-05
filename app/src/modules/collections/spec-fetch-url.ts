/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The `fetchUrl` the spec bundler and re-fetch take: the engine's `/import/fetch`, held to the
 * document's own live cap so the engine refuses where the bytes arrive instead of after buffering a
 * whole file it would never store (#784). A `$ref` target is part of the document being bundled, so
 * it has the bundle's bound too.
 */

import { apiService } from "@/services/api";
import type { ImportFetchOptions } from "@/types/api";

export function specFetchUrl(
	maxBytes: number
): (url: string, options?: ImportFetchOptions) => Promise<string> {
	return async (url, options) =>
		(await apiService.importFetch(url, maxBytes, undefined, undefined, options)).content;
}
