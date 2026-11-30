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
 * The mixed state (#4101): `indeterminate` is a DOM property with no attribute, so what is held is
 * that the property follows the prop in both directions, that the caller's own ref still reaches the
 * input, and that the mixed mark replaces the check rather than overlapping it.
 */

import { createRef, useState } from "react";
import { describe, it, expect } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Checkbox } from "./checkbox";

const box = () => screen.getByRole("checkbox") as HTMLInputElement;
const marks = () => Array.from(box().parentElement!.querySelectorAll("svg"));

describe("Checkbox indeterminate", () => {
	it("sets the input's property when the prop is true and clears it when it is false", () => {
		const { rerender } = render(<Checkbox aria-label="all" indeterminate />);
		expect(box().indeterminate).toBe(true);
		rerender(<Checkbox aria-label="all" indeterminate={false} />);
		expect(box().indeterminate).toBe(false);
	});

	it("is not mixed unless asked", () => {
		render(<Checkbox aria-label="all" />);
		expect(box().indeterminate).toBe(false);
	});

	it("keeps reading mixed after a click the parent answers while still saying mixed", () => {
		function Parent() {
			const [, setClicks] = useState(0);
			return (
				<Checkbox
					aria-label="all"
					checked={false}
					indeterminate
					onChange={() => setClicks((n) => n + 1)}
				/>
			);
		}
		render(<Parent />);
		fireEvent.click(box());
		expect(box().indeterminate).toBe(true);
	});

	it("still hands the caller's ref the input", () => {
		const ref = createRef<HTMLInputElement>();
		render(<Checkbox aria-label="all" ref={ref} indeterminate />);
		expect(ref.current).toBe(box());
	});

	it("draws one mark for the state it is in: the check when checked, the minus when mixed", () => {
		const { rerender } = render(<Checkbox aria-label="all" checked onChange={() => {}} />);
		const [check, minus] = marks();
		expect(check.getAttribute("class")).toContain("peer-checked:opacity-100");
		expect(minus.getAttribute("class")).toContain("peer-indeterminate:opacity-100");
		rerender(<Checkbox aria-label="all" checked onChange={() => {}} indeterminate />);
		expect(marks()[0].getAttribute("class")).not.toContain("peer-checked:opacity-100");
	});

	it("fills the box in the mixed state as it does in the checked one", () => {
		render(<Checkbox aria-label="all" indeterminate />);
		const classes = box().className.split(/\s+/);
		expect(classes).toContain("indeterminate:bg-primary-fill");
		expect(classes).toContain("indeterminate:border-primary-fill");
	});
});
