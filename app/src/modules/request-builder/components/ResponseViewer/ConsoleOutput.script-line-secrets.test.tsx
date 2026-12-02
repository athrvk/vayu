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
 * The response pane's Console hides a secret variable's value in the text a script printed (#4016):
 * a `console` line, the error a pre-request or post-response script threw, and the filter, which
 * searches what the line draws and so cannot find the value by typing it. The same component is a
 * History step card's console. A variable not marked secret is drawn as sent and found by the
 * filter; a pane under no scope draws the text as written.
 *
 * Mutation checks (each run, each failed, each restored): drop the `masker.apply` from the line's
 * `<pre>` in `ScriptLogs` and the line case fails; from `ScriptError` and both error cases fail;
 * search the unmasked `row.message` in `rowMatches` and the filter case fails.
 */

import { describe, expect, it } from "vitest";
import { fireEvent, render as rtlRender, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { ConsoleLogEntry } from "@/types";
import {
	NOT_SECRET,
	SECRET,
	occurrences,
	scopeOf,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import ConsoleOutput from "./ConsoleOutput";

const LOGS: ConsoleLogEntry[] = [
	{ source: "pre", level: "log", message: `token is ${SECRET} in ${NOT_SECRET}` },
	{ source: "test", level: "warn", message: "nothing to hide" },
];
const ERRORS = { pre: `ReferenceError: ${SECRET}`, post: `Boom ${SECRET}` };

const plain = { apiKey: { value: SECRET }, region: { value: NOT_SECRET } };

function render(ui: ReactNode, variables = undefined as Parameters<typeof scopeOf>[0]) {
	return rtlRender(ui, { wrapper: scopeOf(variables) });
}

const filter = (value: string) =>
	fireEvent.change(screen.getByLabelText("Filter console output"), { target: { value } });

describe("a script's text in the Console, with a secret variable in scope", () => {
	it("hides the value in a console line and keeps the rest of it", () => {
		const { container } = render(<ConsoleOutput logs={LOGS} errors={{}} />);

		expect(screen.getByText(`token is ${SECRET_UI_MASK} in ${NOT_SECRET}`)).toBeInTheDocument();
		expect(occurrences(container.textContent ?? "", SECRET)).toBe(0);
	});

	it("hides the value in the error either script threw", () => {
		const { container } = render(<ConsoleOutput logs={[]} errors={ERRORS} />);

		expect(screen.getByText(`ReferenceError: ${SECRET_UI_MASK}`)).toBeInTheDocument();
		expect(screen.getByText(`Boom ${SECRET_UI_MASK}`)).toBeInTheDocument();
		expect(occurrences(container.textContent ?? "", SECRET)).toBe(0);
	});

	it("does not find the value by filtering for it", () => {
		render(<ConsoleOutput logs={LOGS} errors={{}} />);

		filter(SECRET);
		expect(screen.getByText("No log matches that filter")).toBeInTheDocument();
	});

	it("still finds the line by the rest of its text", () => {
		render(<ConsoleOutput logs={LOGS} errors={{}} />);

		filter("token is");
		expect(screen.getByText(`token is ${SECRET_UI_MASK} in ${NOT_SECRET}`)).toBeInTheDocument();
	});
});

describe("a script's text in the Console, with the variable not marked secret", () => {
	it("draws the line and the error as written and finds the value by the filter", () => {
		const { container } = render(<ConsoleOutput logs={LOGS} errors={ERRORS} />, plain);

		expect(screen.getByText(`token is ${SECRET} in ${NOT_SECRET}`)).toBeInTheDocument();
		expect(screen.getByText(`Boom ${SECRET}`)).toBeInTheDocument();
		filter(SECRET);
		expect(screen.getByText(`token is ${SECRET} in ${NOT_SECRET}`)).toBeInTheDocument();
		expect(container.textContent).not.toContain(SECRET_UI_MASK);
	});
});

describe("a script's text in the Console, under no scope", () => {
	it("draws the line and the error as written", () => {
		rtlRender(<ConsoleOutput logs={LOGS} errors={ERRORS} />);

		expect(screen.getByText(`token is ${SECRET} in ${NOT_SECRET}`)).toBeInTheDocument();
		expect(screen.getByText(`Boom ${SECRET}`)).toBeInTheDocument();
	});
});
