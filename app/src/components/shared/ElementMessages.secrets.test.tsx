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
 * A script's message and console line hide a secret variable's value under the scope above
 * (#4170), so a run's Elements card, Test validation card, Steps tab and Setup / teardown card,
 * which all draw through `ElementMessages`, never show it. The engine cuts a line at 500 bytes and
 * appends `...[truncated]`; a cut through the secret leaves a prefix of it before the marker, and
 * that prefix is masked too.
 *
 * Mutation checks (each run, each failed, each restored): draw `message.text` unmasked and the
 * message case fails; draw `line.text` unmasked and the console case fails; mask with
 * `masker.apply` over the whole line in place of `maskDrawnText`'s cut branch and the cut case
 * fails.
 */

import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { RunScenarioStepElementTally } from "@/types/domain";
import { ElementMessages } from "./ElementMessages";
import { NOT_SECRET, SECRET, scopeOf } from "./response-viewer/script-request-secrets.testkit";

type Said = Pick<RunScenarioStepElementTally, "messages" | "console">;

const THROWN: Said = {
	messages: [{ kind: "error", text: `Error: bad key ${SECRET} for ${NOT_SECRET}` }],
};
const LOGGED: Said = {
	console: [{ level: "log", text: `key=${SECRET} region=${NOT_SECRET}` }],
};
const CUT_PREFIX = SECRET.slice(0, 6);
const CUT: Said = {
	console: [{ level: "log", text: `key=${CUT_PREFIX}...[truncated]` }],
};

function drawn(element: Said, wrapper?: ReturnType<typeof scopeOf>) {
	return render(<ElementMessages element={element} />, { wrapper }).container.textContent ?? "";
}

describe("ElementMessages under a scope", () => {
	it.each([
		["a thrown error or failing test", THROWN],
		["a console line", LOGGED],
	])("hides a secret variable in %s", (_label, element) => {
		const text = drawn(element, scopeOf());

		expect(text).not.toContain(SECRET);
		expect(text).toContain(SECRET_UI_MASK);
		expect(text).toContain(NOT_SECRET);
	});

	it("hides the prefix a cut through the secret left before the marker", () => {
		const text = drawn(CUT, scopeOf());

		expect(text).not.toContain(CUT_PREFIX);
		expect(text).toContain(`key=${SECRET_UI_MASK}...[truncated]`);
	});

	it("draws a variable that is not marked secret as stored", () => {
		const text = drawn(
			{ ...THROWN, ...LOGGED },
			scopeOf({ apiKey: { value: SECRET }, region: { value: NOT_SECRET } })
		);

		expect(text).toContain(`bad key ${SECRET}`);
		expect(text).toContain(`key=${SECRET}`);
		expect(text).not.toContain(SECRET_UI_MASK);
	});

	it("draws the text as stored under no scope", () => {
		const text = drawn({ ...THROWN, ...CUT });

		expect(text).toContain(`bad key ${SECRET}`);
		expect(text).toContain(`key=${CUT_PREFIX}...[truncated]`);
	});
});
