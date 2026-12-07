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
 * A load run's Test validation card hides a secret variable's value in its failed tests (#4170): a
 * failure is `name: message`, and an assertion's message quotes what it compared. Drawn through
 * the scope's masker; under no scope as stored. The replay console under it is `ElementMessages`'
 * (`ElementMessages.secrets.test.tsx`).
 *
 * Mutation check (run, failed, restored): hand `FailureLine` the unmasked `failure` in
 * `TestValidationSummary` and the masking case fails.
 */

import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { SECRET_UI_MASK } from "@/services/codegen";
import { TestValidationSummary } from "./TestValidationSummary";
import { NOT_SECRET, SECRET, scopeOf } from "./response-viewer/script-request-secrets.testkit";

const FAILURE = `key matches: expected '${SECRET}' to equal '${NOT_SECRET}'`;

function drawn(wrapper?: ReturnType<typeof scopeOf>) {
	const card = (
		<TestValidationSummary
			testValidation={undefined}
			sampling={undefined}
			failures={[FAILURE]}
			failuresTotal={1}
		/>
	);
	return render(card, { wrapper }).container.textContent ?? "";
}

describe("a load run's failed tests under a scope", () => {
	it("hides a secret variable the failure quoted", () => {
		const text = drawn(scopeOf());

		expect(text).toContain(FAILURE.replace(SECRET, SECRET_UI_MASK));
		expect(text).not.toContain(SECRET);
	});

	it("draws a variable that is not marked secret as stored", () => {
		expect(drawn(scopeOf({ apiKey: { value: SECRET } }))).toContain(FAILURE);
	});

	it("draws the failure as stored under no scope", () => {
		expect(drawn()).toContain(FAILURE);
	});
});
