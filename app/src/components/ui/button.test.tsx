/**
 * @vitest-environment jsdom
 */
/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Button } from "./button";
import { TooltipProvider } from "./tooltip";
import { TooltipIconButton } from "./tooltip-icon-button";

/*
 * `unavailable` is the state of a control that goes quiet because it was just pressed (#4226).
 * jsdom keeps focus on a button that sets `disabled` on itself where Chromium drops it to
 * `<body>`, so a focus assertion cannot tell the two apart; these cases read the attribute,
 * which is the mechanism, and the tab stop.
 *
 * jsdom also does not turn Enter or Space on a button into a click, as a browser does. The
 * keyboard cases therefore dispatch the key and then the click the browser would synthesize.
 */

function pressWithKey(button: HTMLElement, key: string) {
	fireEvent.keyDown(button, { key });
	fireEvent.keyUp(button, { key });
	return fireEvent.click(button);
}

describe("Button unavailable", () => {
	it("is aria-disabled and not disabled, so it stays a tab stop", () => {
		render(
			<Button unavailable onClick={vi.fn()}>
				Search older
			</Button>
		);
		const button = screen.getByRole("button", { name: "Search older" });
		expect(button).toHaveAttribute("aria-disabled", "true");
		expect(button).not.toBeDisabled();
		expect(button).not.toHaveAttribute("disabled");
		expect(button.tabIndex).toBe(0);
		button.focus();
		expect(button).toHaveFocus();
	});

	it("does not call onClick for a click, Enter or Space", () => {
		const onClick = vi.fn();
		render(
			<Button unavailable onClick={onClick}>
				Search older
			</Button>
		);
		const button = screen.getByRole("button", { name: "Search older" });
		fireEvent.click(button);
		pressWithKey(button, "Enter");
		pressWithKey(button, " ");
		expect(onClick).not.toHaveBeenCalled();
	});

	it("refuses the click's default action and keeps it from reaching an ancestor", () => {
		const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
		const onAncestorClick = vi.fn();
		render(
			<div role="presentation" onClick={onAncestorClick}>
				<form onSubmit={onSubmit}>
					<Button type="submit" unavailable>
						Save
					</Button>
				</form>
			</div>
		);
		const notCancelled = fireEvent.click(screen.getByRole("button", { name: "Save" }));
		expect(notCancelled).toBe(false);
		expect(onSubmit).not.toHaveBeenCalled();
		expect(onAncestorClick).not.toHaveBeenCalled();
	});

	it("is a plain button again once the state lifts", () => {
		const onClick = vi.fn();
		const { rerender } = render(
			<Button unavailable onClick={onClick}>
				Check
			</Button>
		);
		rerender(<Button onClick={onClick}>Check</Button>);
		const button = screen.getByRole("button", { name: "Check" });
		expect(button).not.toHaveAttribute("aria-disabled");
		fireEvent.click(button);
		expect(onClick).toHaveBeenCalledOnce();
	});

	it("carries the dimmed, pointer-inert look of a disabled button", () => {
		render(<Button unavailable>Check</Button>);
		const { className } = screen.getByRole("button", { name: "Check" });
		expect(className).toContain("aria-disabled:opacity-50");
		expect(className).toContain("aria-disabled:pointer-events-none");
	});

	it("leaves a plain disabled button as it was", () => {
		const onClick = vi.fn();
		render(
			<Button disabled onClick={onClick}>
				Export
			</Button>
		);
		const button = screen.getByRole("button", { name: "Export" });
		expect(button).toBeDisabled();
		expect(button).not.toHaveAttribute("aria-disabled");
	});

	it("applies to an asChild element", () => {
		render(
			<Button asChild unavailable>
				<a href="#next">Next</a>
			</Button>
		);
		const link = screen.getByRole("link", { name: "Next" });
		expect(link).toHaveAttribute("aria-disabled", "true");
		expect(fireEvent.click(link)).toBe(false);
	});

	it("reaches the button through TooltipIconButton", () => {
		const onClick = vi.fn();
		render(
			<TooltipProvider>
				<TooltipIconButton label="Back" icon={<svg />} unavailable onClick={onClick} />
			</TooltipProvider>
		);
		const button = screen.getByRole("button", { name: "Back" });
		expect(button).toHaveAttribute("aria-disabled", "true");
		expect(button).not.toBeDisabled();
		fireEvent.click(button);
		expect(onClick).not.toHaveBeenCalled();
	});
});
