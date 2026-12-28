/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Monaco's widgets read sizes from custom properties that only VS Code's workbench declares. An
 * undefined one voids the whole declaration it sits in, so a widget silently loses its border,
 * corners or shadow; jsdom has no cascade and no other test would notice. This reads Monaco's own
 * stylesheets for every property used with no fallback, and holds `index.css` to declaring the ones
 * Monaco does not.
 *
 * Mutation checks (each run, failed, restored): drop `--vscode-strokeThickness` from `index.css`
 * and the declares case fails; add a property Monaco does not read and the stale case fails; move
 * the block into an `@layer` and the unlayered case fails.
 */

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { indexCss } from "./css-tokens.testkit";

const MONACO = fileURLToPath(new URL("../../node_modules/monaco-editor/esm/vs/", import.meta.url));

/** The one widget whose stylesheet is a template string, as it is injected into a shadow root. */
const MENU = /[\\/]ui[\\/]menu[\\/]menu\.js$/;

/** A colour of a workbench part (a side bar, a banner) that no standalone editor draws. */
const WORKBENCH_COLOR = /(?:ground|[bB]order|icon-x-[a-z-]+)$/;

function undeclaredSizes() {
	const read = new Set<string>();
	const declared = new Set<string>();
	const files = readdirSync(MONACO, { recursive: true, encoding: "utf8" }).filter((file) =>
		/\.(css|js)$/.test(file)
	);
	for (const file of files) {
		const source = readFileSync(MONACO + file, "utf8");
		for (const [, id] of source.matchAll(/registerColor\(\s*['"`]([^'"`]+)/g))
			declared.add(`--vscode-${id.replace(/\./g, "-")}`);
		for (const [, name] of source.matchAll(/(--vscode-[\w-]+)['"]?\s*:/g)) declared.add(name);
		for (const [, name] of source.matchAll(/setProperty\(\s*['"`](--vscode-[\w-]+)/g))
			declared.add(name);
		if (file.endsWith(".css") || MENU.test(file))
			for (const [, name] of source.matchAll(/var\((--vscode-[\w-]+)\)/g)) read.add(name);
	}
	return {
		read,
		missing: [...read]
			.filter((name) => !declared.has(name) && !WORKBENCH_COLOR.test(name))
			.sort(),
	};
}

const css = indexCss.replace(/\/\*[\s\S]*?\*\//g, "");
const block = /^\.monaco-component \{([^}]*)\}/m.exec(css)?.[1] ?? "";
const ours = [...block.matchAll(/(--vscode-[\w-]+):/g)].map(([, name]) => name).sort();

describe("the sizes Monaco's widgets read and its package never declares", () => {
	const { read, missing } = undeclaredSizes();

	it("finds the properties it is meant to be guarding", () => {
		expect(read.size).toBeGreaterThan(100);
		expect(missing).toContain("--vscode-strokeThickness");
		expect(missing).toContain("--vscode-shadow-lg");
	});

	it("declares every one of them, unlayered, on the editor's container", () => {
		// `^` in the match above is what holds it out of `@layer`, whose rules are indented.
		expect(block).not.toBe("");
		expect(missing.filter((name) => !ours.includes(name))).toEqual([]);
	});

	it("declares none Monaco has stopped reading", () => {
		expect(ours.filter((name) => !missing.includes(name))).toEqual([]);
	});
});
