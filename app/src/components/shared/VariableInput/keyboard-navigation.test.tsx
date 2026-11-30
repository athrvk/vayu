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
 * The field steers its own list, and says so (issue #1215).
 *
 * Two defects met here. The arrows were forwarded by building a synthetic
 * keydown and dispatching it at `document.querySelector("[cmdk-root]")`, and
 * Enter clicked `document.querySelector('[cmdk-item][data-selected="true"]')` -
 * the *document's* first cmdk list and its highlighted row, of which the app
 * mounts four. And the input carried no combobox semantics at all, so the
 * highlight those arrows moved was announced to nobody.
 *
 * The decoy below is the mutation check for the first: it is a real `Command`
 * root rendered ahead of the field, so a document-wide query finds it instead.
 * Restore either `document.querySelector` and "moves the highlight in its own
 * list" reds; drop the aria wiring and the semantics block does.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { useState } from "react";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { Command, CommandList, CommandGroup, CommandItem, TooltipProvider } from "@/components/ui";
import { variableSupportStub } from "@/test/variable-support";
import type { ResolvedVariable } from "@/types";
import VariableInput from "./index";

const SCOPED: Record<string, ResolvedVariable> = {
	alpha: { value: "a", scope: "global" },
	beta: { value: "b", scope: "global" },
	gamma: { value: "c", scope: "global" },
};

/**
 * A second cmdk list, mounted *before* the field.
 *
 * Not a stub: `Command` is the same primitive `VariableAutocomplete` renders,
 * so `[cmdk-root]` and `[cmdk-item][data-selected="true"]` match it exactly as
 * they matched the real one. This is the arrangement the old code got wrong.
 */
function DecoyList() {
	return (
		<Command shouldFilter={false}>
			<CommandList>
				<CommandGroup heading="Decoy">
					<CommandItem value="decoy-one">decoy one</CommandItem>
					<CommandItem value="decoy-two">decoy two</CommandItem>
				</CommandGroup>
			</CommandList>
		</Command>
	);
}

interface HarnessProps {
	initial?: string;
	decoy?: boolean;
	scoped?: boolean;
	suggestions?: string[];
}

function Harness({ initial = "", decoy = false, scoped = true, suggestions }: HarnessProps) {
	const [value, setValue] = useState(initial);
	return (
		<TooltipProvider delayDuration={0}>
			{decoy && <DecoyList />}
			<VariableInput
				value={value}
				onChange={setValue}
				aria-label="URL"
				suggestions={suggestions}
				variables={scoped ? variableSupportStub(SCOPED) : undefined}
			/>
		</TooltipProvider>
	);
}

function renderHarness(props: HarnessProps = {}) {
	const utils = render(<Harness {...props} />);
	const input = screen.getByLabelText("URL") as HTMLInputElement;
	return { ...utils, input };
}

/** Type into the field the way the component's own handler sees it. */
function type(input: HTMLInputElement, text: string) {
	fireEvent.change(input, { target: { value: text } });
}

/** The rows of the field's own list - never the document's first one. */
function ownList(container: HTMLElement): HTMLElement {
	const lists = container.querySelectorAll<HTMLElement>("[cmdk-list]");
	// The decoy, when present, is first; the field's list is the last one.
	expect(lists.length).toBeGreaterThan(0);
	return lists[lists.length - 1];
}

function highlighted(list: HTMLElement): HTMLElement | null {
	return list.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]');
}

describe("the suggestion list the arrows steer", () => {
	it("moves the highlight in its own list, with another cmdk root mounted first", () => {
		const { container, input } = renderHarness({ decoy: true });

		type(input, "{{");
		const list = ownList(container);
		expect(highlighted(list)).toHaveTextContent("alpha");

		fireEvent.keyDown(input, { key: "ArrowDown" });

		expect(highlighted(list)).toHaveTextContent("beta");
		// And the decoy was left alone: it kept whatever cmdk gave it, which is
		// its own first row, never the second.
		const decoy = container.querySelectorAll<HTMLElement>("[cmdk-list]")[0];
		expect(highlighted(decoy)).not.toHaveTextContent("decoy two");
	});

	it("clamps at the ends rather than wrapping, as cmdk's own default does", () => {
		const { container, input } = renderHarness();

		type(input, "{{");
		const list = ownList(container);
		fireEvent.keyDown(input, { key: "ArrowUp" });

		expect(highlighted(list)).toHaveTextContent("alpha");
	});

	it("inserts the highlighted row on Enter, not whatever the document highlighted", () => {
		const { input } = renderHarness({ decoy: true });

		type(input, "{{");
		fireEvent.keyDown(input, { key: "ArrowDown" });
		fireEvent.keyDown(input, { key: "Enter" });

		expect(input.value).toBe("{{beta}}");
	});

	it("leaves Enter alone when it carries the Send chord's modifier", () => {
		const { input } = renderHarness();

		type(input, "{{");
		fireEvent.keyDown(input, { key: "Enter", metaKey: true });

		// ⌘Enter sends the request; a field acting on it too is two actions from
		// one press (app/CLAUDE.md, #935).
		expect(input.value).toBe("{{");
	});

	/*
	 * Closing is this component's state rather than the list's, so Escape is
	 * answered even where there is nothing to navigate - and nothing mounted
	 * inside the list, the scroll probe included, has a say in it. Untested
	 * until issue #1333 went looking for it.
	 */
	it("closes the list on Escape", () => {
		const { container, input } = renderHarness();

		type(input, "{{");
		expect(container.querySelectorAll("[cmdk-list]")).toHaveLength(1);

		fireEvent.keyDown(input, { key: "Escape" });

		expect(container.querySelectorAll("[cmdk-list]")).toHaveLength(0);
	});

	// A host that cancels an edit on Escape (`JwtBearerFields`) reads `defaultPrevented` to tell
	// the Escape that only closed a list from the one that is meant for it.
	it("marks an Escape that closed a list as handled, and one with no list open as not", () => {
		const { input } = renderHarness();

		type(input, "{{");
		expect(fireEvent.keyDown(input, { key: "Escape", cancelable: true })).toBe(false);

		expect(fireEvent.keyDown(input, { key: "Escape", cancelable: true })).toBe(true);
	});

	it("navigates the plain suggestion list the same way", () => {
		const { input } = renderHarness({
			scoped: false,
			suggestions: ["Accept", "Accept-Encoding"],
		});

		fireEvent.focus(input);
		// The first arrow lands on the first row (nothing is lit before it).
		fireEvent.keyDown(input, { key: "ArrowDown" });
		fireEvent.keyDown(input, { key: "ArrowDown" });
		fireEvent.keyDown(input, { key: "Enter" });

		expect(input.value).toBe("Accept-Encoding");
	});
});

/**
 * The plain list opens with nothing highlighted (#3667); the `{{` list keeps
 * its first row because there the user asked for a variable.
 */
describe("the plain suggestion list's highlight", () => {
	const HEADERS = ["Accept", "Accept-Charset", "Accept-Encoding", "Host", "X-Forwarded-Host"];

	/** A keydown a test can read `defaultPrevented` back from. */
	function press(input: HTMLInputElement, key: string): boolean {
		// `fireEvent` returns false when a handler called `preventDefault`.
		return !fireEvent.keyDown(input, { key });
	}

	it("keeps what was typed on Tab, and leaves the Tab alone", () => {
		const { container, input } = renderHarness({ scoped: false, suggestions: HEADERS });

		type(input, "Accept");
		const list = ownList(container);
		expect(list.querySelectorAll("[cmdk-item]").length).toBeGreaterThan(0);
		expect(highlighted(list)).toBeNull();
		expect(input).not.toHaveAttribute("aria-activedescendant");

		const prevented = press(input, "Tab");

		expect(input.value).toBe("Accept");
		expect(prevented).toBe(false);
	});

	it("leaves Enter alone too while nothing is highlighted", () => {
		const { input } = renderHarness({ scoped: false, suggestions: HEADERS });

		type(input, "Host");

		expect(press(input, "Enter")).toBe(false);
		expect(input.value).toBe("Host");
	});

	it("commits a row the arrow keys highlighted on Tab", () => {
		const { container, input } = renderHarness({ scoped: false, suggestions: HEADERS });

		type(input, "Acc");
		fireEvent.keyDown(input, { key: "ArrowDown" });
		const list = ownList(container);
		expect(highlighted(list)).toHaveTextContent("Accept");
		expect(input.getAttribute("aria-activedescendant")).toBe(highlighted(list)?.id);

		fireEvent.keyDown(input, { key: "ArrowDown" });
		expect(press(input, "Tab")).toBe(true);

		expect(input.value).toBe("Accept-Charset");
	});

	it("does not light a row picked in an earlier opening when the list reopens", () => {
		const { container, input } = renderHarness({ scoped: false, suggestions: HEADERS });

		type(input, "Acc");
		fireEvent.keyDown(input, { key: "ArrowDown" });
		fireEvent.keyDown(input, { key: "ArrowDown" });
		fireEvent.keyDown(input, { key: "Escape" });
		type(input, "Accept");

		expect(highlighted(ownList(container))).toBeNull();
		expect(press(input, "Tab")).toBe(false);
		expect(input.value).toBe("Accept");
	});

	it("lands on the first row from ArrowUp too, rather than wrapping", () => {
		const { container, input } = renderHarness({ scoped: false, suggestions: HEADERS });

		type(input, "Acc");
		fireEvent.keyDown(input, { key: "ArrowUp" });

		expect(highlighted(ownList(container))).toHaveTextContent("Accept");
	});

	it("commits a row the pointer highlighted", () => {
		const { container, input } = renderHarness({ scoped: false, suggestions: HEADERS });

		type(input, "Acc");
		const rows = ownList(container).querySelectorAll<HTMLElement>("[cmdk-item]");
		fireEvent.pointerMove(rows[1]);

		expect(press(input, "Tab")).toBe(true);
		expect(input.value).toBe("Accept-Charset");
	});

	it("still commits the first row of the `{{` list on Enter", () => {
		const { input } = renderHarness({ suggestions: HEADERS });

		type(input, "{{");

		expect(press(input, "Enter")).toBe(true);
		expect(input.value).toBe("{{alpha}}");
	});
});

/**
 * The other half of steering a list from outside it (issue #1333).
 *
 * `cmdk` schedules its scroll inside `setState("value", …)`, the path its own
 * `Command.Input` arrow handling takes. A highlight arriving through the
 * controlled `value` *prop* lands in a layout effect that assigns and emits
 * instead, so `[data-selected]` moved to the right row and the scroll container
 * never followed - past the eighth entry the highlight was below the fold of
 * `CommandList`'s `max-h-[300px]`, and the only way to see what Enter would
 * insert was the mouse.
 *
 * jsdom has no layout and so no scrolling: the observable fact is *which*
 * element `scrollIntoView` was called on, which is exactly the thing that was
 * wrong. Drop `CommandScrollIntoView` from either list and every case below
 * reds; the decoy keeps a document-wide query from passing them.
 */
describe("the list scrolls to the highlight the field moves", () => {
	/** In call order, the elements `scrollIntoView` was invoked on. */
	const scrolled: Element[] = [];

	beforeEach(() => {
		scrolled.length = 0;
		Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
			scrolled.push(this);
		});
	});

	it("scrolls every row the arrows reach, past the fold and back", () => {
		const { container, input } = renderHarness({ decoy: true });

		type(input, "{{");
		const list = ownList(container);
		// The stored variables, the iteration identities and the generators: more
		// rows than the list can show, which is what the report needed.
		const rows = list.querySelectorAll<HTMLElement>("[cmdk-item]");
		expect(rows.length).toBeGreaterThan(8);

		for (const key of ["ArrowDown", "ArrowUp"]) {
			for (let step = 0; step < 10; step++) {
				scrolled.length = 0;
				fireEvent.keyDown(input, { key });
				expect(scrolled).toContain(highlighted(list));
			}
		}

		// And never a row of the list that merely happens to be first in the
		// document - the defect this whole file exists for.
		expect(scrolled.every((el) => list.contains(el))).toBe(true);
	});

	it("scrolls a row the pointer highlighted the same way", () => {
		/*
		 * cmdk opts its own pointer handler out of scrolling - it passes the flag
		 * that skips the scheduled scroll - so this is the probe's doing, not
		 * cmdk's. Reading the highlight from cmdk's store rather than from the
		 * props coming down is what makes the two one code path, and
		 * `block: "nearest"` is why it costs nothing: a row under the pointer is
		 * on screen already and does not move.
		 */
		const { container, input } = renderHarness();

		type(input, "{{");
		const list = ownList(container);
		const rows = list.querySelectorAll<HTMLElement>("[cmdk-item]");
		scrolled.length = 0;
		fireEvent.pointerMove(rows[2]);

		expect(highlighted(list)).toBe(rows[2]);
		expect(scrolled).toContain(rows[2]);
	});

	it("scrolls the plain suggestion list too, which is the same defect twice", () => {
		// Both lists are steered through the controlled `value`, so both need the
		// probe; mounting it in one only leaves the header list exactly as it was.
		const { container, input } = renderHarness({
			scoped: false,
			suggestions: ["Accept", "Accept-Encoding", "Accept-Language"],
		});

		fireEvent.focus(input);
		const list = ownList(container);
		fireEvent.keyDown(input, { key: "ArrowDown" });
		scrolled.length = 0;
		fireEvent.keyDown(input, { key: "ArrowDown" });

		expect(highlighted(list)).toHaveTextContent("Accept-Encoding");
		expect(scrolled).toContain(highlighted(list));
	});

	it("brings a group's heading in with the first row of that group", () => {
		const { container, input } = renderHarness();

		type(input, "{{");
		const list = ownList(container);
		const groups = list.querySelectorAll<HTMLElement>("[cmdk-group]");
		// The headings are what tells a generator from a stored variable, so the
		// first row of a group arriving without its heading says less than it
		// should. Needs a second group to be a test at all.
		expect(groups.length).toBeGreaterThan(1);

		const firstOfSecond = groups[1].querySelector<HTMLElement>("[cmdk-item]")!;
		const heading = groups[1].querySelector<HTMLElement>("[cmdk-group-heading]")!;
		for (let step = 0; step < rowsBefore(list, firstOfSecond); step++) {
			scrolled.length = 0;
			fireEvent.keyDown(input, { key: "ArrowDown" });
		}

		expect(highlighted(list)).toBe(firstOfSecond);
		expect(scrolled.indexOf(heading)).toBeGreaterThanOrEqual(0);
		expect(scrolled.indexOf(heading)).toBeLessThan(scrolled.indexOf(firstOfSecond));
	});
});

/** How many ArrowDowns from the top of the list it takes to reach `row`. */
function rowsBefore(list: HTMLElement, row: HTMLElement): number {
	return Array.from(list.querySelectorAll<HTMLElement>("[cmdk-item]")).indexOf(row);
}

describe("the field's combobox semantics", () => {
	it("names the open list and the row the arrows are on", () => {
		const { container, input } = renderHarness();

		expect(input).toHaveAttribute("role", "combobox");
		expect(input).toHaveAttribute("aria-autocomplete", "list");
		expect(input).toHaveAttribute("aria-expanded", "false");
		expect(input).not.toHaveAttribute("aria-activedescendant");

		type(input, "{{");
		const list = ownList(container);

		expect(input).toHaveAttribute("aria-expanded", "true");
		expect(input).toHaveAttribute("aria-controls", list.id);
		expect(list).toHaveAttribute("role", "listbox");
		expect(input.getAttribute("aria-activedescendant")).toBe(highlighted(list)?.id);

		fireEvent.keyDown(input, { key: "ArrowDown" });

		const moved = highlighted(list);
		expect(moved).toHaveTextContent("beta");
		expect(input.getAttribute("aria-activedescendant")).toBe(moved?.id);
	});

	it("tracks a highlight the pointer moved, not only one the arrows did", () => {
		/*
		 * cmdk moves its own highlight on `onPointerMove`, which re-renders the
		 * list and nothing above it. The probe is subscribed to cmdk's store
		 * rather than to this field's state for exactly that reason - read the
		 * highlight from the props going down and a hover would announce nothing.
		 */
		const { container, input } = renderHarness();

		type(input, "{{");
		const list = ownList(container);
		const rows = list.querySelectorAll<HTMLElement>("[cmdk-item]");
		fireEvent.pointerMove(rows[2]);

		expect(highlighted(list)).toHaveTextContent("gamma");
		expect(input.getAttribute("aria-activedescendant")).toBe(rows[2].id);
	});

	it("stays an ordinary text box where no list can ever open", () => {
		const { input } = renderHarness({ scoped: false });

		// No scope and no plain suggestions: promising a list a screen-reader
		// user then cannot find is worse than promising nothing.
		expect(input).not.toHaveAttribute("role");
		expect(input).not.toHaveAttribute("aria-expanded");
	});
});

/**
 * Everything a keyboard can land on, by the rules a browser uses.
 *
 * `[tabindex]` including `-1`, not only the Tab stops: in a roving strip every
 * token but one *is* `-1`, and the arrow keys focus them (`handleOverlayKeyDown`
 * calls `.focus()` on the destination). Reading the strip as one focusable
 * element let this guard pass while four run-time tokens sat focusable inside
 * `aria-hidden` wrappers - which is the state issue #1238 found and the reason
 * the rule is `aria-hidden-focus`, not `aria-hidden-tabstop`.
 */
function focusable(root: HTMLElement): HTMLElement[] {
	return Array.from(
		root.querySelectorAll<HTMLElement>(
			"a[href], button, input:not([disabled]), select, textarea, [tabindex]"
		)
	);
}

describe("the token overlay", () => {
	it("holds no focusable element inside an aria-hidden subtree", () => {
		const { container } = renderHarness({ initial: "{{alpha}}/{{$guid}}/{{nope}}" });

		const overlay = container.querySelector<HTMLElement>("[data-variable-overlay]");
		expect(overlay).toBeTruthy();
		expect(overlay).not.toHaveAttribute("aria-hidden");

		// The guard has to have scanned something, or it passes on an empty tree.
		const stops = focusable(overlay!);
		expect(stops.length).toBeGreaterThan(0);
		for (const el of stops) {
			expect(el.closest('[aria-hidden="true"]')).toBeNull();
		}
	});

	it("still hides the parts that only restate the input's own value", () => {
		const { container } = renderHarness({ initial: "a/{{$guid}}" });

		const overlay = container.querySelector<HTMLElement>("[data-variable-overlay]")!;
		// The literal text either side of a token - and only that. A run-time
		// token was hidden here too until issue #1238, on the grounds that it was
		// not focusable; it now is, and its tooltip is the only statement of where
		// the value comes from.
		expect(within(overlay).getByText("a/")).toHaveAttribute("aria-hidden", "true");
		expect(overlay.querySelector("[data-runtime-token]")).not.toHaveAttribute("aria-hidden");
	});
});

/**
 * The tokens the strip walks, in painted order - both kinds.
 *
 * By the stop rather than by a role, matching the component's own selector: the
 * editable token's trigger is a `role="button"`, a run-time token's deliberately
 * is not, and what makes either one of these is that it carries a `tabindex`.
 */
function tokens(container: HTMLElement): HTMLElement[] {
	return Array.from(container.querySelectorAll<HTMLElement>("[data-variable-token] [tabindex]"));
}

describe("the token strip", () => {
	it("is one Tab stop, however many variables the field holds", () => {
		const { container } = renderHarness({ initial: "{{alpha}}/{{beta}}/{{gamma}}" });

		const strip = tokens(container);
		expect(strip).toHaveLength(3);
		expect(strip.filter((t) => t.getAttribute("tabindex") === "0")).toHaveLength(1);
		expect(strip[0]).toHaveAttribute("tabindex", "0");
	});

	it("moves between tokens on the arrow keys, carrying the Tab stop", () => {
		const { container } = renderHarness({ initial: "{{alpha}}/{{beta}}/{{gamma}}" });

		const strip = tokens(container);
		strip[0].focus();
		fireEvent.keyDown(strip[0], { key: "ArrowRight" });

		expect(document.activeElement).toBe(tokens(container)[1]);
		expect(tokens(container)[1]).toHaveAttribute("tabindex", "0");
		expect(tokens(container)[0]).toHaveAttribute("tabindex", "-1");
	});

	it("does not wrap - arrowing off the end leaves Tab as the way out", () => {
		const { container } = renderHarness({ initial: "{{alpha}}/{{beta}}" });

		const strip = tokens(container);
		strip[0].focus();
		fireEvent.keyDown(strip[0], { key: "ArrowLeft" });

		expect(document.activeElement).toBe(strip[0]);
	});

	it("jumps to the last token on End and back on Home", () => {
		const { container } = renderHarness({ initial: "{{alpha}}/{{beta}}/{{gamma}}" });

		tokens(container)[0].focus();
		fireEvent.keyDown(tokens(container)[0], { key: "End" });
		expect(document.activeElement).toBe(tokens(container)[2]);

		fireEvent.keyDown(tokens(container)[2], { key: "Home" });
		expect(document.activeElement).toBe(tokens(container)[0]);
	});

	/*
	 * The stop is an index, and retyping the field can leave it past the end of
	 * the strip that index addressed. It is clamped from the classified tokens,
	 * in the render that paints them - the layout effect that used to heal it
	 * read the rendered strip back to learn how many tokens it had just painted
	 * (issue #1239). Drop the clamp and this reds: the one surviving token keeps
	 * `-1`, so the strip holds no stop at all and its tooltips leave the tab
	 * order with it.
	 */
	it("returns the Tab stop to the first token when the field is retyped shorter", () => {
		const { container, input } = renderHarness({ initial: "{{alpha}}/{{beta}}/{{gamma}}" });

		tokens(container)[0].focus();
		fireEvent.keyDown(tokens(container)[0], { key: "End" });
		expect(tokens(container)[2]).toHaveAttribute("tabindex", "0");

		type(input, "{{alpha}}");

		const strip = tokens(container);
		expect(strip).toHaveLength(1);
		expect(strip[0]).toHaveAttribute("tabindex", "0");
	});

	/*
	 * The other half of that rule, and the one place this differs from the effect
	 * it replaced: the fallback does not overwrite where the reader was. The
	 * effect had nowhere to put a temporary answer, so it reset the stop for good
	 * and a strip that grew back opened at its first token; the derived clamp
	 * hands the stop back to the token the reader had actually chosen, which is
	 * what a roving tabindex does everywhere else in the app.
	 */
	it("hands the stop back to the chosen token when the strip grows again", () => {
		const { container, input } = renderHarness({ initial: "{{alpha}}/{{beta}}/{{gamma}}" });

		tokens(container)[0].focus();
		fireEvent.keyDown(tokens(container)[0], { key: "End" });
		type(input, "{{alpha}}");
		type(input, "{{alpha}}/{{beta}}/{{gamma}}");

		const strip = tokens(container);
		expect(strip.filter((t) => t.getAttribute("tabindex") === "0")).toHaveLength(1);
		expect(strip[2]).toHaveAttribute("tabindex", "0");
	});

	it("leaves the tab order entirely when the field is disabled", () => {
		const { container } = render(
			<TooltipProvider delayDuration={0}>
				<VariableInput
					value="{{alpha}}/{{$guid}}/{{beta}}"
					onChange={() => {}}
					aria-label="URL"
					disabled
					variables={variableSupportStub(SCOPED)}
				/>
			</TooltipProvider>
		);

		// The other half of "no focusable element under aria-hidden": a disabled
		// field paints the same strip, and it must not hold a stop at all - the
		// run-time token in the middle included (issue #1238).
		const strip = tokens(container);
		expect(strip).toHaveLength(3);
		expect(strip.every((t) => t.getAttribute("tabindex") === "-1")).toBe(true);
	});

	/*
	 * Issue #1238. The strip counted only editable tokens, so a run-time one in
	 * the middle of a field was skipped over and its tooltip - the whole of what
	 * it has to say - was mouse-only. Stop counting the run-time tokens and the
	 * three below red: the strip loses its middle stop, and the arrow that should
	 * land on it walks to the far editable token instead.
	 */
	it("walks both kinds of token, in painted order", () => {
		const { container } = renderHarness({ initial: "{{alpha}}/{{$guid}}/{{beta}}" });

		const strip = tokens(container);
		expect(strip).toHaveLength(3);
		expect(strip.map((t) => t.textContent)).toEqual(["{{alpha}}", "{{$guid}}", "{{beta}}"]);
	});

	it("is still one Tab stop with a run-time token among them", () => {
		const { container } = renderHarness({ initial: "{{alpha}}/{{$guid}}/{{beta}}" });

		const strip = tokens(container);
		expect(strip.filter((t) => t.getAttribute("tabindex") === "0")).toHaveLength(1);
		expect(strip[0]).toHaveAttribute("tabindex", "0");
	});

	it("arrows onto a run-time token rather than past it", () => {
		const { container } = renderHarness({ initial: "{{alpha}}/{{$guid}}/{{beta}}" });

		const strip = tokens(container);
		strip[0].focus();
		fireEvent.keyDown(strip[0], { key: "ArrowRight" });

		const runtime = tokens(container)[1];
		expect(runtime).toHaveTextContent("{{$guid}}");
		expect(document.activeElement).toBe(runtime);
		expect(runtime).toHaveAttribute("tabindex", "0");

		// And it hands the stop on rather than swallowing it - it is a stop in a
		// strip, not a trap.
		fireEvent.keyDown(runtime, { key: "ArrowRight" });
		expect(document.activeElement).toBe(tokens(container)[2]);
	});

	it("gives a run-time token no button role - there is nothing to activate", () => {
		const { container } = renderHarness({ initial: "{{$guid}}" });

		// The editable token's other half. A screen reader announcing a button
		// that answers no key is worse than announcing nothing.
		expect(tokens(container)[0]).not.toHaveAttribute("role");
	});

	it("still opens the popover from the token that holds focus", () => {
		const { container } = renderHarness({ initial: "{{alpha}}/{{beta}}" });

		const strip = tokens(container);
		strip[0].focus();
		fireEvent.keyDown(strip[0], { key: "ArrowRight" });
		fireEvent.keyDown(tokens(container)[1], { key: "Enter" });

		expect(screen.getByRole("dialog")).toHaveTextContent("beta");
	});
});
