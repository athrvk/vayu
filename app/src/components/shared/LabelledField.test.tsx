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
 * A field's hint is the control's description, not a caption beside it (#4090).
 */

import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { joinDescribedBy } from "@/lib/described-by";
import { LabelledField } from "./LabelledField";

const HINT = "One variable that holds the PEM.";

describe("LabelledField", () => {
	it("hands the control the hint's id, so the hint is announced with the field", () => {
		render(
			<LabelledField label="Private key" hint={HINT}>
				{({ id, describedBy }) => <input id={id} aria-describedby={describedBy} />}
			</LabelledField>
		);

		expect(screen.getByLabelText("Private key")).toHaveAccessibleDescription(HINT);
	});

	it("hands the control no description when the field has no hint", () => {
		let seen: string | undefined = "unset";
		render(
			<LabelledField label="Subject">
				{({ id, describedBy }) => {
					seen = describedBy;
					return <input id={id} aria-describedby={describedBy} />;
				}}
			</LabelledField>
		);

		expect(seen).toBeUndefined();
		expect(screen.getByLabelText("Subject")).not.toHaveAttribute("aria-describedby");
	});

	it("gives two fields two different hint ids", () => {
		render(
			<>
				<LabelledField label="First" hint="one">
					{({ id, describedBy }) => <input id={id} aria-describedby={describedBy} />}
				</LabelledField>
				<LabelledField label="Second" hint="two">
					{({ id, describedBy }) => <input id={id} aria-describedby={describedBy} />}
				</LabelledField>
			</>
		);

		expect(screen.getByLabelText("First")).toHaveAccessibleDescription("one");
		expect(screen.getByLabelText("Second")).toHaveAccessibleDescription("two");
	});

	it("renders an ordinary hint muted and with no glyph", () => {
		render(
			<LabelledField label="Private key" hint={HINT}>
				{({ id }) => <input id={id} />}
			</LabelledField>
		);

		const hint = screen.getByText(HINT);
		expect(hint).toHaveClass("text-muted-foreground");
		expect(hint).not.toHaveClass("text-status-warning-text");
		expect(hint.querySelector("svg")).toBeNull();
	});

	it("renders a warning hint in the warning text colour with the warning glyph, still described", () => {
		render(
			<LabelledField label="Private key" hint={HINT} hintTone="warning">
				{({ id, describedBy }) => <input id={id} aria-describedby={describedBy} />}
			</LabelledField>
		);

		const hint = screen.getByText(HINT).closest("p");
		expect(hint).toHaveClass("text-status-warning-text");
		expect(hint).not.toHaveClass("text-muted-foreground");
		expect(hint?.querySelector("svg")).not.toBeNull();
		expect(screen.getByLabelText("Private key")).toHaveAccessibleDescription(HINT);
	});
});

describe("joinDescribedBy", () => {
	it("names every id given, in order", () => {
		expect(joinDescribedBy("hint", "error")).toBe("hint error");
	});

	it("skips the ids a field does not have", () => {
		expect(joinDescribedBy("hint", undefined)).toBe("hint");
		expect(joinDescribedBy(undefined, "error")).toBe("error");
	});

	it("is undefined when there is nothing to describe, so no empty attribute is written", () => {
		expect(joinDescribedBy(undefined, undefined)).toBeUndefined();
		expect(joinDescribedBy()).toBeUndefined();
	});
});
