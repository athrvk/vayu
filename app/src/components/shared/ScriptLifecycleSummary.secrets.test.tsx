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
 * row (#4057), in the summary line's URL and in the expansion, for setup and teardown alike. A row
 * with no collection origin reads the scope above the card; without one the records are drawn
 * as stored.
 *
 * A recursive run's nested collection runs its own setup and teardown, so a row naming a collection
 * masks against that collection's chain, not the scope the card sits in (#4176). The resolver is
 * mocked to answer by `collectionId`: the secret lives on exactly one collection.
 *
 * A failed row's reason is the script's own words (#4170), a thrown error or a failing `pm.test`
 * that quoted the value, and is masked by the same scope.
 *
 * Mutation checks (each run, each failed, each restored): drop `masker` from the
 * `ScriptRequestRow` in `LifecycleRowBody` and the masking cases fail; render the row without
 * its `SentRequestScope` and the nested-collection cases fail; draw `reason` unmasked and the
 * reason case fails.
 */

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render as rtlRender, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { LifecycleElementOutcome, RunReport } from "@/types/domain";
import {
	NOT_SECRET,
	SECRET,
	SECRET_VARIABLES,
	occurrences,
	scopeOf,
	secretRecord,
	type TestVariables,
} from "./response-viewer/script-request-secrets.testkit";
import { ScriptLifecycleSummary } from "./ScriptLifecycleSummary";

const NESTED = "col_nested";
const nestedScope = vi.hoisted(() => ({
	variables: {} as Record<string, { value: string; secret?: boolean }>,
}));
vi.mock("@/hooks/useVariableResolver", () => ({
	useVariableResolver: (options?: { collectionId?: string }) => ({
		getAllVariables: () =>
			options?.collectionId === "col_nested"
				? Object.fromEntries(
						Object.entries(nestedScope.variables).map(([name, v]) => [
							name,
							{ ...v, scope: "collection" },
						])
					)
				: {},
	}),
}));

vi.mock("@/queries", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/queries")>()),
	useCollectionsQuery: () => ({ data: [{ id: NESTED }, { id: "col_other" }] }),
}));

vi.mock("@/components/shared/CodeEditor", () => ({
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

describe("a failed row's reason", () => {
	const failed: LifecycleElementOutcome = {
		id: "el_3",
		kind: "script.setup",
		outcome: "failed",
		message: `Error: setup refused key ${SECRET} in ${NOT_SECRET}`,
	};

	it("hides a secret variable the script's message quoted", () => {
		const { container } = render(
			<ScriptLifecycleSummary lifecycle={{ setup: [failed] }} />,
			scopeOf()
		);

		expect(screen.getByText(/setup refused key/).textContent).toBe(
			`Error: setup refused key ${SECRET_UI_MASK} in ${NOT_SECRET}`
		);
		expect(container.textContent).not.toContain(SECRET);
	});

	it("draws a variable that is not marked secret as stored", () => {
		render(
			<ScriptLifecycleSummary lifecycle={{ setup: [failed] }} />,
			scopeOf({ apiKey: { value: SECRET }, region: { value: NOT_SECRET } })
		);

		expect(screen.getByText(/setup refused key/).textContent).toBe(failed.message);
	});

	it("draws the reason as stored under no scope", () => {
		render(<ScriptLifecycleSummary lifecycle={{ setup: [failed] }} />);

		expect(screen.getByText(/setup refused key/).textContent).toBe(failed.message);
	});
});

describe("a row that names a collection", () => {
	const nestedSetup: LifecycleElementOutcome = {
		...setup,
		origin: { kind: "collection", scope: "folder", id: NESTED },
	};
	const nestedTeardown: LifecycleElementOutcome = {
		...teardown,
		origin: { kind: "collection", scope: "folder", id: NESTED },
	};

	function withNestedVariables(variables: TestVariables) {
		nestedScope.variables = variables;
	}

	it.each<[string, RunReport["lifecycle"]]>([
		["setup", { setup: [nestedSetup] }],
		["teardown", { teardown: [nestedTeardown] }],
	])(
		"masks a %s secret held only by that collection, though the scope above has none",
		(_phase, lifecycle) => {
			withNestedVariables(SECRET_VARIABLES);
			const { container } = render(
				<ScriptLifecycleSummary lifecycle={lifecycle} />,
				scopeOf({})
			);
			const row = screen.getByRole("button", { name: /POST/ });

			expect(row.textContent).toContain(`/${SECRET_UI_MASK}/x?r=${NOT_SECRET}`);
			fireEvent.click(row);
			expect(occurrences(container.textContent ?? "", SECRET)).toBe(0);
		}
	);

	it("draws the value as stored once the variable is not marked secret", () => {
		withNestedVariables({ apiKey: { value: SECRET }, region: { value: NOT_SECRET } });
		const { container } = render(
			<ScriptLifecycleSummary lifecycle={{ setup: [nestedSetup] }} />,
			scopeOf({})
		);

		expect(screen.getByRole("button", { name: /POST/ }).textContent).toContain(SECRET);
		expect(container.textContent).not.toContain(SECRET_UI_MASK);
	});

	it("masks each row against its own collection, not its neighbour's", () => {
		withNestedVariables(SECRET_VARIABLES);
		const other: LifecycleElementOutcome = {
			...setup,
			id: "el_other",
			origin: { kind: "collection", scope: "folder", id: "col_other" },
		};
		render(<ScriptLifecycleSummary lifecycle={{ setup: [nestedSetup, other] }} />, scopeOf({}));

		const [masked, drawn] = screen.getAllByRole("button", { name: /POST/ });
		expect(masked?.textContent).toContain(SECRET_UI_MASK);
		expect(drawn?.textContent).toContain(SECRET);
	});

	it.each<[string, LifecycleElementOutcome["origin"]]>([
		["a collection origin with no id", { kind: "collection", scope: "folder" }],
		["a collection no longer loaded", { kind: "collection", scope: "folder", id: "col_gone" }],
	])("keeps the scope above for %s", (_label, origin) => {
		withNestedVariables(SECRET_VARIABLES);
		render(
			<ScriptLifecycleSummary lifecycle={{ setup: [{ ...setup, origin }] }} />,
			scopeOf(SECRET_VARIABLES)
		);

		expect(screen.getByRole("button", { name: /POST/ }).textContent).toContain(
			`/${SECRET_UI_MASK}/x`
		);
	});

	it("keeps the scope above for a row with no origin or a request origin", () => {
		withNestedVariables({});
		const requestRow: LifecycleElementOutcome = {
			...setup,
			id: "el_req",
			origin: { kind: "request", id: NESTED },
		};
		render(<ScriptLifecycleSummary lifecycle={{ setup: [setup, requestRow] }} />, scopeOf());

		const rows = screen.getAllByRole("button", { name: /POST/ });
		expect(rows).toHaveLength(2);
		for (const row of rows) expect(row.textContent).toContain(`/${SECRET_UI_MASK}/x`);
	});
});
