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
 * A script request row hides a secret variable's value in the request it draws (#4057): the URL in
 * the summary line and again in the expansion, a header value in both shapes the expansion reads
 * (the sent lines and the folded map), and the body. The engine masks the record by header name
 * only, so a variable spliced into the text is still there. The row holds no provider; the host
 * hands it the masker. The response half is the server's text and is drawn as received, a variable
 * not marked secret is drawn as sent, and a row given no masker draws the record as stored.
 *
 * Mutation checks (each run, each failed, each restored): draw `record.request.url` unmasked in the
 * summary row and the summary case fails; draw the unmasked URL in the expansion and the expansion
 * and folded-map cases fail; read `request.sentHeaderLines` unmasked and the expansion case fails;
 * read the unmasked `request.sentHeaders` and the folded-map case fails; hand `BodySection` the
 * unmasked `request.body` and both of those cases fail; collect every variable's value in
 * `uiSecretMasker` and the not-marked case fails.
 */

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import { uiSecretMasker } from "@/modules/request-builder/utils/secret-display";
import { ScriptRequestRow } from "./ScriptRequestRow";
import {
	NOT_SECRET,
	SECRET,
	SECRET_VARIABLES,
	occurrences,
	secretRecord,
	type TestVariables,
} from "./script-request-secrets.testkit";

// Monaco does not run under jsdom; the body's text is the assertion.
vi.mock("@/components/ui/code-editor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));

function renderRow(record = secretRecord(), variables: TestVariables | null = SECRET_VARIABLES) {
	const masker = variables ? uiSecretMasker(variables) : undefined;
	return render(
		<TooltipProvider>
			<ScriptRequestRow record={record} masker={masker} />
		</TooltipProvider>
	);
}

const summary = () => screen.getByRole("button", { name: /POST/ });
const open = () => fireEvent.click(summary());
/** A header row's text, name and value, from the compact list. */
const headerRow = (name: string) => screen.getByText(`${name}:`).parentElement?.textContent;
const bodies = () => screen.getAllByTestId("code-editor").map((el) => el.textContent);

/** The one place the value may stay: the server's own header, echoed back. */
function expectOnlyTheServerEchoKeepsIt(container: HTMLElement) {
	expect(occurrences(container.textContent ?? "", SECRET)).toBe(1);
	expect(headerRow("x-echo")).toContain(SECRET);
}

describe("a script request row's request half", () => {
	it("hides a secret variable in the summary line's URL", () => {
		renderRow();

		expect(summary().textContent).not.toContain(SECRET);
		expect(summary().textContent).toContain(
			`https://h.example.test/${SECRET_UI_MASK}/x?r=${NOT_SECRET}`
		);
	});

	it("hides it in the expansion's URL, header values and body", () => {
		const { container } = renderRow();
		open();

		// The summary line's copy and the expansion's own.
		expect(
			screen.getAllByText(`https://h.example.test/${SECRET_UI_MASK}/x?r=${NOT_SECRET}`)
		).toHaveLength(2);
		expect(headerRow("X-Key")).toBe(`X-Key:${SECRET_UI_MASK}`);
		// The body viewer pretty-prints JSON; the parsed value is what it was handed.
		expect(JSON.parse(bodies()[0] ?? "")).toEqual({ key: SECRET_UI_MASK, region: NOT_SECRET });
		expectOnlyTheServerEchoKeepsIt(container);
	});

	it("hides it in the folded header map when the engine sent no lines", () => {
		const { container } = renderRow(secretRecord({ sentHeaderLines: undefined }));
		open();

		expect(headerRow("X-Key")).toBe(`X-Key:${SECRET_UI_MASK}`);
		expect(headerRow("X-Region")).toBe(`X-Region:${NOT_SECRET}`);
		expectOnlyTheServerEchoKeepsIt(container);
	});

	it("draws a variable that is not marked secret as sent", () => {
		const { container } = renderRow(secretRecord(), {
			apiKey: { value: SECRET },
			region: { value: NOT_SECRET },
		});
		open();

		expect(container.textContent).not.toContain(SECRET_UI_MASK);
		expect(summary().textContent).toContain(SECRET);
		expect(bodies()[0]).toContain(SECRET);
	});

	it("draws the record as stored when the host gives it no masker", () => {
		const { container } = renderRow(secretRecord(), null);
		open();

		expect(container.textContent).not.toContain(SECRET_UI_MASK);
		expect(summary().textContent).toContain(SECRET);
	});
});
