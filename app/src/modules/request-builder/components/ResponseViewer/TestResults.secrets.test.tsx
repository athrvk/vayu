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
 * The Tests tab hides a secret variable's value in a test's name and error (#4170): both are the
 * script's own strings, and an assertion's error quotes both sides of the comparison, the expected
 * side often a resolved variable. Drawn through the scope's masker; under no scope as stored.
 *
 * Mutation check (run, failed, restored): draw `test.name` and `test.error` without
 * `maskDrawnText` in `TestResults` and the masking case fails.
 */

import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { SECRET_UI_MASK } from "@/services/codegen";
import {
	NOT_SECRET,
	SECRET,
	scopeOf,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import type { TestResult } from "@/types";
import TestResults from "./TestResults";

const FAILED: TestResult = {
	name: `key is ${SECRET}`,
	passed: false,
	error: `expected '${SECRET}' to equal '${NOT_SECRET}'`,
	source: "test",
};

function drawn(wrapper?: ReturnType<typeof scopeOf>) {
	return render(<TestResults results={[FAILED]} />, { wrapper }).container.textContent ?? "";
}

describe("a failed test under a scope", () => {
	it("hides a secret variable in its name and its error", () => {
		const text = drawn(scopeOf());

		expect(text).toContain(`key is ${SECRET_UI_MASK}`);
		expect(text).toContain(`expected '${SECRET_UI_MASK}' to equal '${NOT_SECRET}'`);
		expect(text).not.toContain(SECRET);
	});

	it("draws a variable that is not marked secret as stored", () => {
		const text = drawn(scopeOf({ apiKey: { value: SECRET } }));

		expect(text).toContain(`key is ${SECRET}`);
		expect(text).not.toContain(SECRET_UI_MASK);
	});

	it("draws the test as stored under no scope", () => {
		expect(drawn()).toContain(`expected '${SECRET}'`);
	});
});
