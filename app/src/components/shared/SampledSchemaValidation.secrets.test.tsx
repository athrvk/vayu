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
 * A run's schema card hides a secret variable's value in a sampled failure's path and message
 * (#4170): both quote a response body. The engine cuts a message at 500 bytes and appends `...`, so
 * a cut through the secret leaves a prefix of it before the marker, and that prefix is masked too.
 *
 * Mutation checks (each run, each failed, each restored): draw `failure.path` and
 * `failure.message` without `maskDrawnText` in `SampledSchemaValidation` and the masking cases
 * fail; mask the message without `SCHEMA_MESSAGE_CUT_MARKER` and the cut case fails.
 */

import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { RunSchemaValidation } from "@/types/domain";
import { SampledSchemaValidation } from "./SampledSchemaValidation";
import { NOT_SECRET, SECRET, scopeOf } from "./response-viewer/script-request-secrets.testkit";

const CUT_PREFIX = SECRET.slice(0, 6);

function failing(path: string, message: string): RunSchemaValidation {
	return {
		sampled: 4,
		checked: 4,
		valid: 3,
		failed: 1,
		unevaluated: 0,
		failures: [{ step: "Get token", status: 200, path, message }],
		failuresTotal: 1,
	};
}

function drawn(validation: RunSchemaValidation, wrapper?: ReturnType<typeof scopeOf>) {
	const { container } = render(<SampledSchemaValidation validation={validation} />, { wrapper });
	return container.textContent ?? "";
}

describe("a sampled schema failure under a scope", () => {
	it("hides a secret variable in its path and message", () => {
		const text = drawn(
			failing(`/keys/${SECRET}`, `value "${SECRET}" is not one of "${NOT_SECRET}"`),
			scopeOf()
		);

		expect(text).toContain(`/keys/${SECRET_UI_MASK}`);
		expect(text).toContain(`value "${SECRET_UI_MASK}" is not one of "${NOT_SECRET}"`);
		expect(text).not.toContain(SECRET);
	});

	it("hides the prefix a cut through the secret left before the `...`", () => {
		const text = drawn(failing("/key", `value "${CUT_PREFIX}...`), scopeOf());

		expect(text).toContain(`value "${SECRET_UI_MASK}...`);
		expect(text).not.toContain(CUT_PREFIX);
	});

	it("draws a variable that is not marked secret as stored", () => {
		const text = drawn(
			failing(`/keys/${SECRET}`, `value "${SECRET}"`),
			scopeOf({ apiKey: { value: SECRET } })
		);

		expect(text).toContain(`/keys/${SECRET}`);
		expect(text).not.toContain(SECRET_UI_MASK);
	});

	it("draws the failure as stored under no scope", () => {
		const text = drawn(failing(`/keys/${SECRET}`, `value "${CUT_PREFIX}...`));

		expect(text).toContain(`/keys/${SECRET}`);
		expect(text).toContain(`value "${CUT_PREFIX}...`);
	});
});
