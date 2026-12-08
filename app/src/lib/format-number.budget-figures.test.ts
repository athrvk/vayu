/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The budgets card's figures against the export's (#4241): both read
 * `run-export-budget-figures.json`, the export for the digits it prints and the card for the
 * digits it prints, which differ by design where a row carries `appLimit` / `appActual` (the card
 * is ungrouped and keeps a two-decimal tier for a measured value).
 *
 * Mutation check: route the measured value through `formatWholeOrTwoDecimals` alone and the
 * 0.003 row reads `0.00`; add a row to the fixture without its figures and the equality case reds.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ENGINE_READING_GUARDS, fromRepoRoot } from "@/lib/routed-inputs.testkit";
import { formatBudgetFigures } from "./format-number";

interface FixtureRow {
	metric: string;
	limit: number;
	actual: number;
	expectedLimit: string;
	expectedActual: string;
	appLimit?: string;
	appActual?: string;
}

/** Held in the testkit, so CI routes an edit to the fixture back to this suite. */
const [fixturePath] = ENGINE_READING_GUARDS.budgetFigures.paths.map(fromRepoRoot);
const { rows } = JSON.parse(readFileSync(fixturePath, "utf8")) as { rows: FixtureRow[] };

describe("budget figure conformance", () => {
	it("read a non-empty fixture, with rows the card spells its own way and rows it shares", () => {
		expect(rows.length).toBeGreaterThan(10);
		expect(rows.some((row) => row.appLimit !== undefined || row.appActual !== undefined)).toBe(
			true
		);
		expect(rows.some((row) => row.appLimit === undefined && row.appActual === undefined)).toBe(
			true
		);
	});

	it.each(rows.map((row) => [`${row.metric} ${row.limit} against ${row.actual}`, row] as const))(
		"%s",
		(_name, row) => {
			expect(formatBudgetFigures(row.limit, row.actual)).toEqual({
				limit: row.appLimit ?? row.expectedLimit,
				actual: row.appActual ?? row.expectedActual,
			});
		}
	);

	it("lets a row skip an override only where the card's digits are the export's", () => {
		// A comma is the export's grouping; the card is ungrouped, so a row holding one must override.
		for (const row of rows) {
			if (row.appLimit === undefined) expect(row.expectedLimit).not.toContain(",");
			if (row.appActual === undefined) expect(row.expectedActual).not.toContain(",");
		}
	});
});
