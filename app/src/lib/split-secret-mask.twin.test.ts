/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The split-secret rule is one text in two files (#4166): `src/lib/split-secret-mask.ts` for the
 * app's Events tab and `electron/mcp/split-secret-mask.ts` for the MCP server's reads, because the
 * renderer and the main process import nothing from each other. A change to one that is not made
 * to the other would let the two surfaces mask a split secret differently, so the files are held
 * equal byte for byte, and each is held to import nothing, which is what lets one text compile in
 * both trees.
 *
 * Mutation check: change a character in either copy and the equality case fails; add an import to
 * both and the import case fails.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const RENDERER_COPY = "src/lib/split-secret-mask.ts";
const MAIN_COPY = "electron/mcp/split-secret-mask.ts";

const read = (relative: string) => readFileSync(path.join(APP, relative), "utf8");

describe("the split-secret rule's two copies", () => {
	it("are the same text", () => {
		const renderer = read(RENDERER_COPY);
		const main = read(MAIN_COPY);
		// An empty or wrong path would compare two equal nothings.
		expect(renderer).toContain("export function maskSplitSecrets");

		expect(main, `${MAIN_COPY} differs from ${RENDERER_COPY}: make the change in both`).toBe(
			renderer
		);
	});

	it("import nothing, so one text compiles in the renderer and the main process", () => {
		expect(read(RENDERER_COPY)).not.toMatch(/^\s*(?:import|export\s.*\sfrom)\s/m);
	});
});
