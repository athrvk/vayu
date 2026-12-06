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
 * The response pane's Console hides a secret variable's value in a script's `pm.sendRequest` rows
 * (#4057): the summary line's URL, the expansion's URL, header values and body, and the filter,
 * which searches what the row draws and so cannot find the value by typing it. The same component
 * is a History step card's console, so this is that card's mask too. A variable not marked secret
 * is drawn as sent and found by the filter; the server's text is not masked.
 *
 * Mutation checks (each run, each failed, each restored): drop `masker` from the
 * `ScriptRequestRow` in `ScriptRequestLine` and the draw cases fail; drop `masker` from the
 * `rowMatches` call in `ConsoleOutput` and the filter cases that type the secret fail; search the
 * unmasked `line.message` in `rowMatches` and the summary-line filter case fails; search the
 * unmasked `record.request.url` and the URL filter case fails.
 */

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render as rtlRender, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { ConsoleLogEntry } from "@/types";
import {
	NOT_SECRET,
	SECRET,
	STORED_URL,
	occurrences,
	scopeOf,
	secretRecord,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import ConsoleOutput from "./ConsoleOutput";

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));

const SUMMARY: ConsoleLogEntry = {
	source: "pre",
	level: "info",
	message: `pm.sendRequest POST ${STORED_URL} -> 200 (5 ms)`,
	scriptRequest: 0,
};

function render(ui: ReactNode, variables = undefined as Parameters<typeof scopeOf>[0]) {
	return rtlRender(<TooltipProvider>{ui}</TooltipProvider>, { wrapper: scopeOf(variables) });
}

const row = () => screen.getByRole("button", { name: /POST/ });
const filter = (value: string) =>
	fireEvent.change(screen.getByLabelText("Filter console output"), { target: { value } });

describe("a script request row in the Console, with a secret variable in scope", () => {
	it("hides the value in the summary line and in the expansion's URL, header and body", () => {
		const { container } = render(
			<ConsoleOutput logs={[SUMMARY]} scriptRequests={[secretRecord()]} errors={{}} />
		);
		fireEvent.click(row());

		expect(row().textContent).toContain(`/${SECRET_UI_MASK}/x?r=${NOT_SECRET}`);
		expect(screen.getByText("X-Key:").parentElement?.textContent).toBe(
			`X-Key:${SECRET_UI_MASK}`
		);
		const body = screen.getAllByTestId("code-editor")[0]?.textContent ?? "";
		expect(JSON.parse(body)).toEqual({ key: SECRET_UI_MASK, region: NOT_SECRET });
		// The server's echo in the response headers is masked too (#4016).
		expect(occurrences(container.textContent ?? "", SECRET)).toBe(0);
	});

	it("does not find the value by filtering for it, by its summary line or its URL", () => {
		render(<ConsoleOutput logs={[SUMMARY]} scriptRequests={[secretRecord()]} errors={{}} />);

		filter(SECRET);
		expect(screen.getByText("No log matches that filter")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /POST/ })).toBeNull();
	});

	it("does not find the value in a record no line names", () => {
		render(<ConsoleOutput logs={[]} scriptRequests={[secretRecord()]} errors={{}} />);

		filter(SECRET);
		expect(screen.getByText("No log matches that filter")).toBeInTheDocument();
	});

	it("still finds the row by the rest of its URL", () => {
		render(<ConsoleOutput logs={[SUMMARY]} scriptRequests={[secretRecord()]} errors={{}} />);

		filter("h.example.test");
		expect(row()).toBeInTheDocument();
	});
});

describe("a script request row in the Console, with the variable not marked secret", () => {
	const plain = { apiKey: { value: SECRET }, region: { value: NOT_SECRET } };

	it("draws the URL as sent and finds it by the filter", () => {
		const { container } = render(
			<ConsoleOutput logs={[SUMMARY]} scriptRequests={[secretRecord()]} errors={{}} />,
			plain
		);

		expect(row().textContent).toContain(SECRET);
		filter(SECRET);
		expect(row()).toBeInTheDocument();
		expect(container.textContent).not.toContain(SECRET_UI_MASK);
	});
});
