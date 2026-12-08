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
 * The row that Params, Headers, Form Data and URL Encoded are all built from -
 * so it is the densest, most-repeated surface in the app, and the one where an
 * unstyled control is most visible.
 *
 * Two things were wrong with it, both invisible to a source scan of the kind
 * that has already passed over a live bug twice on this branch:
 *
 *   - The enable checkbox carried `rounded-md border-input`, neither of which a
 *     native checkbox honours without `appearance-none`. What it did *not*
 *     carry was `accent-color`, so it painted in the browser's fixed blue -
 *     ignoring both the theme and the user's accent scheme - while the
 *     variables table next door has always set `accent-scope-*`.
 *   - The resolved-value preview had no radius class at all, pinning it square
 *     at every Roundedness setting, and paired `truncate` with `overflow-x-auto`,
 *     which contradict: `truncate` sets `overflow: hidden`.
 *
 * That preview has since been replaced - it was a column taking an equal third
 * of the table to echo the two cells beside it - so those two guards are gone
 * with the element. What replaced them is below: *when* the resolved marker
 * appears, and the row's height.
 */

import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { variableSupportStub } from "@/test/variable-support";
import { expectTooltipOnFocus } from "@/test/tooltip-focus.testkit";
import KeyValueRow from "./KeyValueRow";

/*
 * The scope arrives as a prop. This file used to `vi.mock` the request-builder
 * context, which is precisely why nobody noticed the row could not render
 * without one (#564) - the mock stood in for a provider that every real caller
 * outside the builder was missing.
 */
const scope = variableSupportStub();

type RowProps = Parameters<typeof KeyValueRow>[0];

function rowProps(overrides: Partial<RowProps> = {}): RowProps {
	return {
		item: { id: "r1", key: "Accept", value: "{{format}}", enabled: true },
		keyPlaceholder: "Header",
		valuePlaceholder: "Value",
		showResolved: true,
		allowDisable: true,
		readOnly: false,
		variables: scope,
		onUpdate: () => {},
		onPickFile: () => {},
		onToggleKind: () => {},
		onRemove: () => {},
		...overrides,
	};
}

function row(overrides: Partial<RowProps> = {}) {
	const { container } = render(
		// The `{{format}}` token renders a variable chip, which hovers to a
		// tooltip - Radix requires the provider the app mounts at its root.
		<TooltipProvider>
			<KeyValueRow {...rowProps(overrides)} />
		</TooltipProvider>
	);
	return container;
}

describe("the enable checkbox", () => {
	it("paints in the app's accent, not the browser default", () => {
		// `Checkbox` (`ui/checkbox.tsx`) paints its checked state itself,
		// `checked:bg-primary-fill`/`checked:border-primary-fill` - not `accent-color`,
		// which does nothing once `appearance-none` removes native rendering.
		const box = row().querySelector<HTMLInputElement>('input[type="checkbox"]');
		expect(box).toBeTruthy();
		expect(box!.className).toMatch(/\bchecked:bg-primary-fill\b/);
	});

	it("is appearance-none, so its rounded border actually paints", () => {
		// The inverse of this file's old guard: the radius/`border-input`
		// classes need `appearance-none` to mean anything on a checkbox - a
		// native one ignores both silently, which is what a 24-28px
		// (`size-target`, issue #1679) unstyled checkbox rendered as: a flat,
		// barely-rounded square. Asserting `appearance-none` is present is what
		// makes the neighbouring radius/border classes meaningful rather than
		// dead weight again.
		const box = row().querySelector<HTMLInputElement>('input[type="checkbox"]');
		expect(box!.className).toMatch(/\bappearance-none\b/);
		// `rounded-[min(var(--radius-md),25%)]`, not a bare `rounded-md` - the
		// radius is capped by box size, see `ui/checkbox.tsx`.
		expect(box!.className).toMatch(/\brounded-\[min\(var\(--radius-md\),25%\)\]/);
	});

	it("still names the row it governs", () => {
		const box = row().querySelector<HTMLInputElement>('input[type="checkbox"]');
		expect(box!.getAttribute("aria-label")).toBe("Enable Accept");
	});
});

describe("the resolved value", () => {
	/*
	 * It used to be a column holding an equal third of the table, printing
	 * `key=value` on every row whether or not anything resolved. Most rows have
	 * no variable, so most of that third echoed the two cells beside it.
	 *
	 * It is a marker now, on the rows that have something to show. The two
	 * guards that block replaced - a missing radius class and `truncate` paired
	 * with a contradicting `overflow-x-auto` - died with the element they were
	 * about; what matters here is *when* the marker appears, because a marker
	 * that shows on every row is the old column with extra steps, and one that
	 * never shows is the feature silently gone.
	 */
	const peek = (container: HTMLElement) =>
		container.querySelector<HTMLElement>('[aria-label^="Resolved value of"]');

	it("appears on a row that contains a variable", () => {
		expect(peek(row())).not.toBeNull();
	});

	it("stays away from a row with nothing to resolve", () => {
		const container = row({
			item: { id: "r1", key: "Accept", value: "application/json", enabled: true },
		});
		expect(peek(container)).toBeNull();
	});

	it("is a real control, so the resolved value is reachable without a mouse", () => {
		// Row-hover was the alternative and would have had nothing on screen to
		// say it existed - and would have fired underneath the variable token's
		// own tooltip.
		expect(peek(row())!.tagName).toBe("BUTTON");
	});

	it("names the row it belongs to", () => {
		expect(peek(row())!.getAttribute("aria-label")).toBe("Resolved value of Accept");
	});

	it("says nothing once the row is disabled", () => {
		// A disabled row is not sent, so there is no resolved value to report.
		const container = row({
			item: { id: "r1", key: "Accept", value: "{{format}}", enabled: false },
		});
		expect(peek(container)).toBeNull();
	});

	it("is withheld entirely when the caller turns resolution off", () => {
		const container = row({ showResolved: false });
		expect(peek(container)).toBeNull();
	});

	/*
	 * The mutation check for the prop thread (#564). Drop `variables` at any
	 * mount site and this row goes from "resolves `{{format}}`" to "shows the
	 * literal" - which is correct for a surface with no variable scope and
	 * wrong for the request builder, so the two cases have to be told apart.
	 */
	it("stays away entirely on a surface with no variable scope", () => {
		// Not a degraded request builder - an inbox's canned reply headers have
		// no variables to resolve, so a marker would point at nothing.
		expect(peek(row({ variables: undefined }))).toBeNull();
	});
});

describe("a row with no variable scope at all", () => {
	/*
	 * The whole of #564: `KeyValueRow` called `useRequestBuilderContext()` in
	 * its body and that hook *throws* with no `RequestBuilderProvider` above it,
	 * so the app's densest table was structurally unavailable to every surface
	 * that is not the request builder. Restore the hook and this test throws.
	 */
	it("renders outside RequestBuilderProvider", () => {
		const container = row({ variables: undefined });
		const fields = container.querySelectorAll<HTMLInputElement>('input[type="text"]');
		expect(fields).toHaveLength(2);
		expect(fields[0].value).toBe("Accept");
	});

	it("shows the literal text rather than painting an undefined-variable token", () => {
		// A `{{format}}` token here would colour as "not defined" and open an
		// editor with nowhere to write. There is no scope; it is just text.
		const container = row({ variables: undefined });
		expect(container.querySelector("[data-variable-token]")).toBeNull();
		const value = container.querySelectorAll<HTMLInputElement>('input[type="text"]')[1];
		expect(value.value).toBe("{{format}}");
	});
});

describe("row density", () => {
	/*
	 * 48px per row in the densest table in the app: `h-9` fields, `p-1` on the
	 * row, `space-y-1` between. Eight headers cost 384px beside a 24px tab band.
	 */
	it("sizes both fields on the app's own step", () => {
		// `size="sm"` on `VariableInput`, which puts `control-sm` on its box.
		const fields = row().querySelectorAll<HTMLElement>('[class~="h-control-sm"]');
		expect(fields.length).toBeGreaterThanOrEqual(2);
	});

	it("does not put the old h-9 back", () => {
		/*
		 * `String.raw`, deliberately - the same trap `no-dead-handlers.test.ts`
		 * records. Written as a plain regex literal through a generating
		 * script, the word-boundary escape collapsed to a backspace character
		 * and the pattern matched nothing - so the guard passed against its own
		 * mutation, which is the one failure a guard cannot have.
		 */
		expect(row().innerHTML).not.toMatch(new RegExp(String.raw`\bh-9\b`));
	});
});

describe("the trailing spare row", () => {
	/*
	 * The row that exists only as somewhere to type used to paint a *checked*
	 * accent checkbox, so a request sending one param showed three
	 * enabled-looking ones (#1691). Unchecked would have been no better: the box
	 * reads `item.enabled`, which is true, so a click on it would have done
	 * nothing visible - hence no control at all until there is something to
	 * disable.
	 *
	 * Mutation check: restore the unconditional `allowDisable ?` and the first
	 * case fails.
	 */
	it("offers no enable checkbox until something is typed", () => {
		const blank = row({ item: { id: "r0", key: "", value: "", enabled: true } });
		expect(blank.querySelector('input[type="checkbox"]')).toBeNull();

		// The column keeps its width, so the real control arriving shifts nothing.
		const leading = blank.firstElementChild!.firstElementChild!;
		expect(leading.className).toContain("size-target");
	});

	it("offers it as soon as the row holds a key", () => {
		const typed = row({ item: { id: "r0", key: "page", value: "", enabled: true } });
		expect(typed.querySelector('input[type="checkbox"]')).toBeTruthy();
	});
});

describe("a value that is a time (#1786)", () => {
	/*
	 * The value is an `<input>`, so the card hangs off a marker in the same
	 * column the resolved peek uses rather than off the field, which would open
	 * on every focus while the user types. Assertions read labels and the value
	 * as typed, never the local row, so no case depends on the host zone.
	 *
	 * Mutation checks: hand `<TimeMarker>` an empty value and the first case
	 * fails; decide in `TimeMarker` with `new Date()` instead of
	 * `parseTimeValue` and the "2026" case fails.
	 */
	const DATE = "Sun, 05 Oct 2026 07:23:00 GMT";
	const marker = (container: HTMLElement) =>
		container.querySelector<HTMLElement>('[aria-label$="in your time zone and UTC"]');

	it("carries the card on an If-Modified-Since value", async () => {
		const container = row({
			item: { id: "r1", key: "If-Modified-Since", value: DATE, enabled: true },
		});
		const button = marker(container);
		expect(button?.getAttribute("aria-label")).toBe(
			"If-Modified-Since in your time zone and UTC"
		);
		fireEvent.focus(button!);
		const card = await screen.findByTestId("time-hover-card");
		expect(card.textContent).toContain("UTC");
		expect(card.textContent).not.toContain("Original");
		// The field itself is untouched: still the editable input, as typed.
		const value = container.querySelectorAll<HTMLInputElement>('input[type="text"]')[1];
		expect(value.value).toBe(DATE);
		expect(value.disabled).toBe(false);
	});

	it("leaves a Content-Type value without one", () => {
		const container = row({
			item: { id: "r1", key: "Content-Type", value: "application/json", enabled: true },
		});
		expect(marker(container)).toBeNull();
	});

	it("leaves a number the parser does not call a time without one", () => {
		// `new Date("2026")` is a valid date; `parseTimeValue` decides, and says no.
		const container = row({ item: { id: "r1", key: "page", value: "2026", enabled: true } });
		expect(marker(container)).toBeNull();
	});

	it("keeps the column for the resolved peek on a row with a variable", () => {
		const container = row();
		expect(marker(container)).toBeNull();
		expect(container.querySelector('[aria-label^="Resolved value of"]')).not.toBeNull();
	});
});

describe("the remove button", () => {
	it("says what it does on keyboard focus (#3498)", async () => {
		row();

		await expectTooltipOnFocus(
			screen.getByRole("button", { name: "Remove row" }),
			"Remove row"
		);
	});
});

describe("a row's description (#4237)", () => {
	const described = {
		id: "r1",
		key: "limit",
		value: "10",
		enabled: true,
		description: "Maximum number of items to return, 1 to 100",
	};
	const line = () => screen.getByRole("button", { name: described.description });

	it("is drawn as a clipped, muted line under the row", () => {
		row({ item: described });
		expect(line().className).toMatch(/\btruncate\b/);
		expect(line().className).toMatch(/\btext-muted-foreground\b/);
		expect(line().className).toMatch(/\brounded-md\b/);
		expect(line().getAttribute("aria-expanded")).toBe("false");
		expect(line().getAttribute("type")).toBe("button");
	});

	it("adds nothing to a row without one", () => {
		const bare = row({ item: { id: "r1", key: "limit", value: "10", enabled: true } });
		expect(bare.children).toHaveLength(1);
		expect(bare.querySelector("textarea")).toBeNull();
		expect(screen.queryByRole("button", { name: /Maximum/ })).toBeNull();
		expect(bare.querySelector("button[aria-expanded]")).toBeNull();
	});

	it("is not drawn for an empty description", () => {
		const bare = row({ item: { ...described, description: "" } });
		expect(bare.children).toHaveLength(1);
	});

	it("opens into a textarea named for the row, and edits keep the rest of the row", () => {
		const onUpdate = vi.fn();
		row({ item: described, onUpdate });
		fireEvent.click(line());
		const field = screen.getByRole("textbox", { name: "Description of limit" });
		expect(field.tagName).toBe("TEXTAREA");
		expect(field.className).toMatch(/\brounded-md\b/);
		expect(document.activeElement).toBe(field);
		fireEvent.change(field, { target: { value: "How many" } });
		expect(onUpdate).toHaveBeenCalledWith("r1", "description", "How many");
	});

	it("closes on Escape and hands focus back to the line", () => {
		row({ item: described });
		fireEvent.click(line());
		fireEvent.keyDown(screen.getByRole("textbox", { name: /Description/ }), { key: "Escape" });
		expect(screen.queryByRole("textbox", { name: /Description/ })).toBeNull();
		expect(document.activeElement).toBe(line());
	});

	it("hands focus to the key field on Escape once the text is empty", () => {
		const { rerender } = render(
			<TooltipProvider>
				<KeyValueRow {...rowProps({ item: described })} />
			</TooltipProvider>
		);
		fireEvent.click(line());
		rerender(
			<TooltipProvider>
				<KeyValueRow {...rowProps({ item: { ...described, description: undefined } })} />
			</TooltipProvider>
		);
		fireEvent.keyDown(screen.getByRole("textbox", { name: /Description/ }), { key: "Escape" });
		expect(screen.queryByRole("textbox", { name: /Description/ })).toBeNull();
		expect(document.activeElement).toBe(screen.getByPlaceholderText("Header"));
	});

	it("closes on blur without taking focus", () => {
		row({ item: described });
		fireEvent.click(line());
		fireEvent.blur(screen.getByRole("textbox", { name: /Description/ }));
		expect(screen.queryByRole("textbox", { name: /Description/ })).toBeNull();
		expect(document.activeElement).not.toBe(line());
	});

	it("stays open while the text is empty", () => {
		const { rerender } = render(
			<TooltipProvider>
				<KeyValueRow {...rowProps({ item: described })} />
			</TooltipProvider>
		);
		fireEvent.click(line());
		rerender(
			<TooltipProvider>
				<KeyValueRow {...rowProps({ item: { ...described, description: undefined } })} />
			</TooltipProvider>
		);
		expect(screen.getByRole("textbox", { name: "Description of limit" })).toBeTruthy();
	});

	it.each([
		["a read-only table", { readOnly: true }],
		["a row whose description the table locks", { canEditDescription: false }],
	])("reads but does not edit in %s", (_name, locked) => {
		row({ item: described, ...locked });
		fireEvent.click(line());
		expect(screen.queryByRole("textbox", { name: /Description/ })).toBeNull();
		expect(line().getAttribute("aria-expanded")).toBe("true");
		expect(line().className).not.toMatch(/\btruncate\b/);
		fireEvent.click(line());
		expect(line().getAttribute("aria-expanded")).toBe("false");
	});

	it("dims with a disabled row", () => {
		row({ item: { ...described, enabled: false } });
		expect(line().parentElement!.className).toMatch(/\bopacity-50\b/);
	});
});
