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
 * The setup / teardown card hides a secret variable's value in the script requests listed under a
 * row (#4057), in the summary line's URL and in the expansion, for setup and teardown alike. The
 * card holds no provider; the scope above it names the variables. Without a scope the records are
 * drawn as stored.
 *
 * Mutation checks (each run, each failed, each restored): drop `masker` from the
 * `ScriptRequestRow` in `LifecycleRow` and the masking cases fail; stop passing `masker` to the
 * teardown `LifecycleRow` and the teardown case fails.
 */

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render as rtlRender, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { LifecycleElementOutcome } from "@/types/domain";
import {
	NOT_SECRET,
	SECRET,
	occurrences,
	scopeOf,
	secretRecord,
} from "./response-viewer/script-request-secrets.testkit";
import { ScriptLifecycleSummary } from "./ScriptLifecycleSummary";

vi.mock("@/components/ui/code-editor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));

const setup: LifecycleElementOutcome = {
	id: "el_1",
	kind: "script.setup",
	outcome: "ok",
	scriptRequests: [secretRecord()],
};
const teardown: LifecycleElementOutcome = {
	id: "el_2",
	kind: "script.teardown",
	outcome: "ok",
	scriptRequests: [secretRecord()],
};

function render(ui: ReactNode, wrapper?: ReturnType<typeof scopeOf>) {
	return rtlRender(<TooltipProvider>{ui}</TooltipProvider>, { wrapper });
}

describe("the setup / teardown card's script requests", () => {
	it.each([
		["setup", "Setup script requests"],
		["teardown", "Teardown script requests"],
	] as const)("hides a secret variable in a %s request's URL, header and body", (phase, name) => {
		const lifecycle = phase === "setup" ? { setup: [setup] } : { teardown: [teardown] };
		const { container } = render(<ScriptLifecycleSummary lifecycle={lifecycle} />, scopeOf());
		const list = screen.getByRole("list", { name });
		const row = within(list).getByRole("button", { name: /POST/ });

		expect(row.textContent).toContain(`/${SECRET_UI_MASK}/x?r=${NOT_SECRET}`);
		fireEvent.click(row);
		expect(within(list).getByText("X-Key:").parentElement?.textContent).toBe(
			`X-Key:${SECRET_UI_MASK}`
		);
		const body = within(list).getAllByTestId("code-editor")[0]?.textContent ?? "";
		expect(JSON.parse(body)).toEqual({ key: SECRET_UI_MASK, region: NOT_SECRET });
		// The server's echo in the response headers is masked too (#4016).
		expect(occurrences(container.textContent ?? "", SECRET)).toBe(0);
	});

	it("draws a variable that is not marked secret as sent", () => {
		const { container } = render(
			<ScriptLifecycleSummary lifecycle={{ setup: [setup] }} />,
			scopeOf({ apiKey: { value: SECRET }, region: { value: NOT_SECRET } })
		);

		expect(screen.getByRole("button", { name: /POST/ }).textContent).toContain(SECRET);
		expect(container.textContent).not.toContain(SECRET_UI_MASK);
	});

	it("draws the records as stored under no scope", () => {
		render(<ScriptLifecycleSummary lifecycle={{ setup: [setup] }} />);

		expect(screen.getByRole("button", { name: /POST/ }).textContent).toContain(SECRET);
	});
});
