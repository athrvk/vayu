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
 * A stored sample's failed tests hide a secret variable's value (#4170): a failure is
 * `name: message`, and an assertion's message quotes what it compared. Drawn through the scope's
 * masker; under no scope as stored.
 *
 * Mutation check (run, failed, restored): draw `failure` without `maskDrawnText` in
 * `SampleTraceDetails` and the masking case fails.
 */

import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { SECRET_UI_MASK } from "@/services/codegen";
import {
	NOT_SECRET,
	SECRET,
	scopeOf,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import type { RunResultTrace } from "@/types";
import { SampleTraceDetails } from "./SampleTraceDetails";

const FAILURE = `key matches: expected '${SECRET}' to equal '${NOT_SECRET}'`;
const TRACE = { failures: [FAILURE], totalFailed: 1 } as RunResultTrace;

function drawn(wrapper?: ReturnType<typeof scopeOf>) {
	return render(<SampleTraceDetails trace={TRACE} />, { wrapper }).container.textContent ?? "";
}

describe("a sample's failed tests under a scope", () => {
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
