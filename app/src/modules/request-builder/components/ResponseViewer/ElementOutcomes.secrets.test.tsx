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
 * An element row hides a secret variable's value in its message (#4170), inline and in the card's
 * `title`: an assertion's message quotes the expected side, a resolved variable, and the actual
 * side, the server's text. Drawn through the scope's masker; under no scope as stored.
 *
 * Mutation check (run, failed, restored): draw `outcome.message` unmasked in `ElementOutcomes`, in
 * the span and the `title`, and the masking case fails.
 */

import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { SECRET_UI_MASK } from "@/services/codegen";
import {
	NOT_SECRET,
	SECRET,
	scopeOf,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import type { ElementOutcome } from "@/types";
import ElementOutcomes from "./ElementOutcomes";

const MESSAGE = `expected '$.key' to equal "${SECRET}", got "${NOT_SECRET}"`;
const FAILED: ElementOutcome = {
	id: "el_1",
	kind: "assert.json",
	outcome: "failed",
	message: MESSAGE,
};

function card(wrapper?: ReturnType<typeof scopeOf>) {
	const { container } = render(<ElementOutcomes outcomes={[FAILED]} />, { wrapper });
	const row = container.querySelector("[title]") as HTMLElement;
	return { text: container.textContent ?? "", title: row.title };
}

describe("an element's message under a scope", () => {
	it("hides a secret variable inline and in the tooltip", () => {
		const masked = MESSAGE.replace(SECRET, SECRET_UI_MASK);
		const { text, title } = card(scopeOf());

		expect(text).toContain(masked);
		expect(title).toBe(masked);
		expect(text + title).not.toContain(SECRET);
	});

	it("draws a variable that is not marked secret as stored", () => {
		const { text, title } = card(scopeOf({ apiKey: { value: SECRET } }));

		expect(text).toContain(MESSAGE);
		expect(title).toBe(MESSAGE);
	});

	it("draws the message as stored under no scope", () => {
		expect(card().title).toBe(MESSAGE);
	});
});
