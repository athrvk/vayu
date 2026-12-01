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
 * The level gutter is one width (#4110): the primitive's, which the Logs header's "Level" cell
 * takes from the same constant, so a label that fits the rows sits over a header that is as wide.
 * That width is sized from the label, not the spacing scale: the label is `text-micro` and does not
 * move with the density setting, while a `w-<n>` class is a multiple of `--spacing`, which does.
 *
 * Rendered rather than source-scanned: the header's class is composed with `cn`, and a scan for a
 * literal would pass on a header that spelled its own width another way.
 *
 * Mutation check (revert, confirm red, restore): give the header's Level cell its own `w-9` in
 * `LogList.tsx` and "the header's Level cell" fails; spell the width literally in `LogGutter.tsx` instead of
 * `LOG_GUTTER_WIDTH` and the two row cases fail; set `LOG_GUTTER_WIDTH` back to a `w-<n>` class and
 * both not-the-spacing-scale cases fail.
 */

import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { render } from "@/test/render-with-tooltips";
import { LogGutter, LOG_GUTTER_WIDTH } from "@/components/shared/LogGutter";
import { ColumnHeader } from "./LogList";
import { LogRow } from "./LogRow";
import { logRecord } from "./logs-bridge.testkit";

const widthClasses = LOG_GUTTER_WIDTH.split(" ");

/** A Tailwind width on the spacing scale: `w-10`, `w-2.5`. Arbitrary values (`w-[2.5rem]`) are not. */
const SPACING_SCALE_WIDTH = /^w-\d+(\.\d+)?$/;

function spacingScaleWidths(element: HTMLElement): string[] {
	return Array.from(element.classList).filter((cls) => SPACING_SCALE_WIDTH.test(cls));
}

describe("the level gutter's width", () => {
	it("is the primitive's own class, rendered", () => {
		render(<LogGutter label="debug" labelClassName="" />);

		const gutter = screen.getByText("debug");
		for (const cls of widthClasses) expect(gutter.classList).toContain(cls);
	});

	it("is what a Logs row's gutter carries at the widest label", () => {
		render(
			<ul>
				<LogRow
					entry={logRecord(1, { level: "debug" })}
					expanded={false}
					onToggle={() => {}}
				/>
			</ul>
		);

		const gutter = screen.getByText("debug");
		for (const cls of widthClasses) expect(gutter.classList).toContain(cls);
	});

	it("is what the header's Level cell carries", () => {
		render(<ColumnHeader />);

		const level = screen.getByText("Level");
		for (const cls of widthClasses) expect(level.classList).toContain(cls);
		expect(level.className).not.toMatch(/\bw-9\b/);
	});

	it("is not a spacing-scale class, on the primitive", () => {
		render(<LogGutter label="debug" labelClassName="" />);

		expect(spacingScaleWidths(screen.getByText("debug"))).toEqual([]);
	});

	it("is not a spacing-scale class, on the header's Level cell", () => {
		render(<ColumnHeader />);

		expect(spacingScaleWidths(screen.getByText("Level"))).toEqual([]);
	});

	it("tells a spacing-scale width from a rem one", () => {
		const probe = document.createElement("span");
		probe.className = "w-10 w-[2.5rem] w-2.5 min-w-10";

		expect(spacingScaleWidths(probe)).toEqual(["w-10", "w-2.5"]);
	});
});
