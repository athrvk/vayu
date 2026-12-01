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
 * The mixed state a list's header box shows (#4101): a DOM-only flag the primitive has to write,
 * and the one thing that has to survive a click, which clears it in the browser.
 */

import { createRef } from "react";
import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import { Checkbox } from "./checkbox";

const box = () => screen.getByRole("checkbox") as HTMLInputElement;

describe("Checkbox indeterminate", () => {
	it("is a plain box until asked, and mixed and unticked when asked", () => {
		const { rerender } = render(
			<Checkbox aria-label="all" checked={false} onChange={() => {}} />
		);
		expect(box().indeterminate).toBe(false);

		rerender(<Checkbox aria-label="all" checked={false} indeterminate onChange={() => {}} />);
		expect(box()).toBePartiallyChecked();

		rerender(<Checkbox aria-label="all" checked={false} onChange={() => {}} />);
		expect(box().indeterminate).toBe(false);
	});

	it("is written again by the next render after a click cleared it", () => {
		const onChange = () => {};
		const { rerender } = render(
			<Checkbox aria-label="all" checked={false} indeterminate onChange={onChange} />
		);

		fireEvent.click(box());
		expect(box().indeterminate).toBe(false);

		rerender(<Checkbox aria-label="all" checked={false} indeterminate onChange={onChange} />);
		expect(box()).toBePartiallyChecked();
	});

	it("still hands the input to a caller's ref", () => {
		const ref = createRef<HTMLInputElement>();
		render(<Checkbox aria-label="all" ref={ref} indeterminate onChange={() => {}} />);

		expect(ref.current).toBe(box());
	});

	it("draws a dash for mixed and hides the check beside it", () => {
		const { container } = render(
			<Checkbox aria-label="all" checked={false} indeterminate onChange={() => {}} />
		);

		const [check, dash] = Array.from(container.querySelectorAll("svg")).map(
			(el) => el.getAttribute("class") ?? ""
		);
		expect(check).toContain("peer-indeterminate:opacity-0");
		expect(dash).toContain("peer-indeterminate:opacity-100");
	});
});
