/**
 * @vitest-environment jsdom
 */

/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A custom budget judges a stat only on a metric of a type that carries it (#4227), and the
 * default stat, `p50`, is one a counter lacks: a row left on it never evaluates. The select and the
 * hint are where the person declaring the budget learns which stat reads which type.
 */

import { describe, it, expect } from "vitest";
import { screen, fireEvent, within } from "@testing-library/react";
import { render } from "@/test/render-with-tooltips";
import { CUSTOM_BUDGET_STATS, type CustomBudgetDraft } from "./budgets";
import { CustomBudgetHint, CustomBudgetRows } from "./CustomBudgetRows";

const ROW: CustomBudgetDraft = { id: "row_1", name: "failed_logins", stat: "p50", value: "0" };

/** The trigger and its listbox, the trigger read before the open listbox hides the rest. */
function openStatSelect() {
	render(<CustomBudgetRows rows={[ROW]} onChange={() => {}} idPrefix="t" />);
	const trigger = screen.getByRole("combobox", { name: "Custom budget 1 stat" });
	// Radix opens its listbox on a pointer-down, which jsdom has no pointer events for.
	fireEvent.keyDown(trigger, { key: "Enter" });
	return { trigger, listbox: within(screen.getByRole("listbox")) };
}

/**
 * Mutation checks: drop the `CUSTOM_BUDGET_STAT_READS` description from the `SelectItem` and every
 * per-stat case fails (the option is the bare stat); drop the `SelectValue` child and the trigger
 * reads the full option text, so "the trigger stays the bare stat" fails; point a stat at the wrong
 * type in `CUSTOM_BUDGET_STAT_READS` (`value: "trend total"`) and the type-word cases fail, which a
 * test that only repeats the constant would not catch.
 */
describe("CustomBudgetRows stat options", () => {
	it.each([
		["p50", "trend", "median"],
		["p95", "trend", "95th percentile"],
		["p99", "trend", "99th percentile"],
		["max", "trend", "maximum"],
		["value", "counter", "total"],
		["rate", "rate", "percentage"],
	] as const)("says %s reads a %s (%s)", (stat, type, reads) => {
		const { listbox } = openStatSelect();
		const option = listbox.getByRole("option", { name: new RegExp(`^${stat} ${type} `) });
		expect(option).toHaveTextContent(reads);
	});

	it("lists every stat once, and the trigger stays the bare stat", () => {
		const { trigger, listbox } = openStatSelect();
		expect(listbox.getAllByRole("option")).toHaveLength(CUSTOM_BUDGET_STATS.length);
		expect(trigger).toHaveTextContent(/^p50$/);
	});
});

describe("CustomBudgetHint", () => {
	it("pairs the stats with the metric types and says a mismatch is unevaluated", () => {
		render(<CustomBudgetHint />);
		const hint = screen.getByText(/A trend takes p50, p95, p99 or max/);
		expect(hint).toHaveTextContent(/a counter or a rate takes value or rate/);
		expect(hint).toHaveTextContent(
			/a stat its metric does not have, is reported as unevaluated/
		);
	});
});
