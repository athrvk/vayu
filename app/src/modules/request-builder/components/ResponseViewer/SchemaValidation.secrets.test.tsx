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
 * A schema failure hides a secret variable's value in its path and message (#4170): both quote the
 * response body. The engine cuts a message at 500 bytes and appends `...`, so a cut through the
 * secret leaves a prefix of it before the marker, and that prefix is masked too.
 *
 * Mutation checks (each run, each failed, each restored): draw `failure.path` and
 * `failure.message` without `maskDrawnText` in `SchemaValidation` and the masking cases fail; mask
 * the message without `SCHEMA_MESSAGE_CUT_MARKER` and the cut case fails.
 */

import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { SECRET_UI_MASK } from "@/services/codegen";
import {
	NOT_SECRET,
	SECRET,
	scopeOf,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import type { ResponseValidation } from "@/types";
import SchemaValidation from "./SchemaValidation";

const CUT_PREFIX = SECRET.slice(0, 6);

function failing(path: string, message: string): ResponseValidation {
	return { checked: true, valid: false, failures: [{ path, message }], failuresTotal: 1 };
}

function drawn(validation: ResponseValidation, wrapper?: ReturnType<typeof scopeOf>) {
	return (
		render(<SchemaValidation validation={validation} />, { wrapper }).container.textContent ??
		""
	);
}

describe("a schema failure under a scope", () => {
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
