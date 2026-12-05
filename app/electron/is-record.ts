/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A parsed-JSON object: not `null`, not an array. Its own module because the MCP tool kit
 * imports `collection-shape.ts`, so the kit cannot be where `collection-shape.ts` gets it from.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
