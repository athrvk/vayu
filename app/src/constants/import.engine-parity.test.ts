/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The streamed-fetch event names and the stall bound, held on both sides
 * (issues #882, #2836).
 *
 * This drift is silent by construction, which is why it needs a guard: an SSE
 * event whose name the reader does not recognize is an event the reader
 * *skips*. Rename `EVENT_PROGRESS` engine-side and nothing throws - the download
 * runs, the frames arrive, and the bar sits at zero for the whole of it, because
 * every one of them falls through a chain of `===` that no longer matches.
 *
 * Read out of the engine's own header rather than restated here, which is what
 * makes this a drift guard instead of a second copy of the same list: move
 * either side and it fails. The stall bound is the same kind of mirror: the
 * renderer's budget for the call is derived from it, so a changed engine figure
 * must move the renderer's.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ENGINE_READING_GUARDS, fromRepoRoot } from "@/lib/routed-inputs.testkit";
import {
	IMPORT_FETCH_EVENTS,
	IMPORT_FETCH_STALL_TIMEOUT_MS,
	IMPORT_MCP_AUTH_REQUIRED_CODE,
	IMPORT_MCP_FORMAT,
	IMPORT_MCP_TOKEN_VARIABLE,
	IMPORT_MCP_TOTAL_TIMEOUT_MS,
} from "./import";

/** Held in the testkit, so CI routes an edit to the header back to this suite. */
const [CONSTANTS_HPP, MCP_IMPORT_HPP] = ENGINE_READING_GUARDS.importEvents.paths.map(fromRepoRoot);
const constantsHpp = readFileSync(CONSTANTS_HPP, "utf8");
const mcpImportHpp = readFileSync(MCP_IMPORT_HPP, "utf8");

/** One `constexpr const char* NAME = "value";` from the engine header. */
function engineString(name: string): string {
	const match = constantsHpp.match(
		new RegExp(`constexpr\\s+const\\s+char\\*\\s+${name}\\s*=\\s*"([^"]*)"\\s*;`)
	);
	if (!match) throw new Error(`constants.hpp declares no const char* ${name}`);
	return match[1];
}

describe("streamed import-fetch events match the engine", () => {
	it("reads the engine's own names, so the scan is not vacuous", () => {
		// The regex above returns nothing for a header that moved, and "nothing"
		// would make every assertion below pass against an empty string.
		expect(engineString("EVENT_PROGRESS")).not.toBe("");
	});

	it.each([
		["EVENT_PROGRESS", IMPORT_FETCH_EVENTS.PROGRESS],
		["EVENT_RESULT", IMPORT_FETCH_EVENTS.RESULT],
		["EVENT_ERROR", IMPORT_FETCH_EVENTS.ERROR],
	])("%s", (engineName, rendererValue) => {
		expect(engineString(engineName)).toBe(rendererValue);
	});
});

describe("the import-fetch stall bound matches the engine", () => {
	it("mirrors constants::import_fetch::STALL_TIMEOUT_MS", () => {
		const match = constantsHpp.match(/constexpr\s+long\s+STALL_TIMEOUT_MS\s*=\s*(\d+)\s*;/);
		if (!match) throw new Error("constants.hpp declares no long STALL_TIMEOUT_MS");
		expect(IMPORT_FETCH_STALL_TIMEOUT_MS).toBe(Number(match[1]));
	});
});

describe("the import-mcp total bound matches the engine", () => {
	it("mirrors constants::import_mcp::TOTAL_TIMEOUT_MS", () => {
		const match = constantsHpp.match(
			/constexpr\s+long\s+long\s+TOTAL_TIMEOUT_MS\s*=\s*(\d+)\s*;/
		);
		if (!match) throw new Error("constants.hpp declares no long long TOTAL_TIMEOUT_MS");
		expect(IMPORT_MCP_TOTAL_TIMEOUT_MS).toBe(Number(match[1]));
	});
});

describe("the import-mcp names match the engine", () => {
	/** One `inline constexpr std::string_view NAME = "value";` from `mcp_import.hpp`. */
	function engineView(name: string): string {
		const match = mcpImportHpp.match(
			new RegExp(`constexpr\\s+std::string_view\\s+${name}\\s*=\\s*"([^"]*)"\\s*;`)
		);
		if (!match) throw new Error(`mcp_import.hpp declares no string_view ${name}`);
		return match[1];
	}

	it.each([
		["MCP_IMPORT_FORMAT", IMPORT_MCP_FORMAT],
		["MCP_TOKEN_VARIABLE", IMPORT_MCP_TOKEN_VARIABLE],
		["MCP_AUTH_REQUIRED_CODE", IMPORT_MCP_AUTH_REQUIRED_CODE],
	])("%s", (engineName, rendererValue) => {
		expect(rendererValue).not.toBe("");
		expect(engineView(engineName)).toBe(rendererValue);
	});
});
