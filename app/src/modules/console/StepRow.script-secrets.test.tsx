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
 * A collection-run step's expansion hides a secret variable's value in the text its scripts printed
 * and in the final response's own header values (#4016), as the Send row does. The script lines and
 * errors are drawn by the response pane's own sections, so they read the step's scope (`StepScope`)
 * and its marker, the `••••` the step's script requests already carry (#4057); the exchange is the
 * Console's, `<redacted>`. A variable not marked secret is drawn as sent.
 *
 * Mutation checks (each run, each failed, each restored): drop `masker.apply` from the line in
 * `ScriptLogs` and the line cases fail, from `ScriptError` and the error cases fail; leave either
 * `StepScope` out of `StepRow` and that half's case fails; drop `secretMaskedValues` from
 * `maskedExchange`'s `responseHeaders` and the header cases fail. The step's transport error
 * (#4158): draw `result.error` unmasked in `StepRow` (`masker.apply` dropped) and the error cases
 * that hide the value fail.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { render } from "@/test/render-with-tooltips";
import type { RunReport } from "@/types";
import { consoleSecretMasker } from "./console-rows";
import { section } from "./exchange-bands.testkit";
import { StepRow } from "./StepRow";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { ConsoleRow, ConsoleStepRow } from "@/stores/console-store";

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <pre data-testid="code-editor">{value}</pre>,
}));

const SECRET = "tenant-s3cr3t";

const state = vi.hoisted(() => ({
	report: undefined as RunReport | undefined,
	variables: {} as Record<string, { value: string; secret?: boolean }>,
}));

vi.mock("@/queries/runs", () => ({
	useRunReportQuery: (runId: string | null) => ({
		data: runId ? state.report : undefined,
		isLoading: false,
		error: null,
		refetch: vi.fn(),
	}),
}));

vi.mock("@/queries/collections", () => ({
	useRequestQuery: () => ({ data: undefined }),
}));

vi.mock("@/hooks/useVariableResolver", () => ({
	useVariableResolver: () => ({ getAllVariables: () => ({ ...state.variables }) }),
}));

const row = {
	id: 1,
	kind: "step",
	runId: "run_7",
	iteration: 0,
	stepIndex: 1,
	name: "Get token",
	outcome: "passed",
	method: "GET",
	url: "https://api.test/token",
	status: 200,
	timeMs: 9,
	sizeBytes: 15,
} as ConsoleRow & ConsoleStepRow;

/** One stored step: its scripts printed and threw the secret, and the server echoed it. */
const reportWithScripts = (): RunReport =>
	({
		metadata: { scenario: { collectionId: "col_run" } },
		results: [
			{
				timestamp: 1_700_000_000_000,
				statusCode: 200,
				latencyMs: 9,
				trace: {
					iteration: 0,
					stepIndex: 1,
					stepName: "Get token",
					outcome: "passed",
					request: { method: "GET", url: "https://api.test/token" },
					response: {
						headers: {
							Location: `https://api.test/next?k=${SECRET}`,
							"X-Request-Id": "r-1",
						},
						body: "{}",
					},
					scripts: {
						consoleLogs: [
							{ source: "pre", level: "log", message: `pre saw ${SECRET}` },
							{ source: "test", level: "log", message: `test saw ${SECRET}` },
						],
						preScriptError: `pre threw ${SECRET}`,
						postScriptError: `post threw ${SECRET}`,
					},
				},
			},
		],
	}) as unknown as RunReport;

function open() {
	state.report = reportWithScripts();
	return render(
		<StepRow row={row} isExpanded onToggle={() => {}} masker={consoleSecretMasker([SECRET])} />
	);
}

beforeEach(() => {
	state.variables = {};
});
afterEach(cleanup);

describe("a step's expansion, with a secret variable in scope", () => {
	beforeEach(() => {
		state.variables = { tenant: { value: SECRET, secret: true } };
	});

	it("hides the value in the pre-request script's line and error", () => {
		open();

		expect(screen.getByText(`pre saw ${SECRET_UI_MASK}`)).toBeInTheDocument();
		expect(screen.getByText(`pre threw ${SECRET_UI_MASK}`)).toBeInTheDocument();
	});

	it("hides the value in the post-response script's line and error", () => {
		open();

		expect(screen.getByText(`test saw ${SECRET_UI_MASK}`)).toBeInTheDocument();
		expect(screen.getByText(`post threw ${SECRET_UI_MASK}`)).toBeInTheDocument();
	});

	it("hides the value in the final response's header values and keeps the others", () => {
		open();

		const headers = section("Response headers").textContent;
		expect(headers).toContain("https://api.test/next?k=<redacted>");
		expect(headers).toContain("r-1");
		expect(headers).not.toContain(SECRET);
	});
});

describe("a step's expansion, with the variable not marked secret", () => {
	it("draws the lines, the errors and the headers as written", () => {
		state.variables = { tenant: { value: SECRET } };
		open();

		for (const text of ["pre saw", "test saw", "pre threw", "post threw"]) {
			expect(screen.getByText(`${text} ${SECRET}`)).toBeInTheDocument();
		}
		expect(section("Response headers").textContent).toContain(
			`https://api.test/next?k=${SECRET}`
		);
	});
});

const quoted = (value: string) => `Could not resolve host: h.test/v1/${value}/items`;

/** One failed step whose stored transport error quotes the URL it failed on. */
function openFailed(error: string, masker = consoleSecretMasker([SECRET])) {
	state.report = {
		metadata: { scenario: { collectionId: "col_run" } },
		results: [
			{
				timestamp: 1_700_000_000_000,
				statusCode: 0,
				latencyMs: 9,
				error,
				trace: {
					iteration: 0,
					stepIndex: 1,
					stepName: "Get token",
					outcome: "failed",
					request: { method: "GET", url: "https://api.test/token" },
				},
			},
		],
	} as unknown as RunReport;
	const failed = { ...row, outcome: "failed", status: 0 } as typeof row;
	render(<StepRow row={failed} isExpanded onToggle={() => {}} masker={masker} />);
	return screen.getByText("Error").nextElementSibling?.textContent ?? "";
}

describe("a failed step's error text", () => {
	it("hides a secret variable's value, in the Console's marker", () => {
		const shown = openFailed(quoted(SECRET));

		expect(shown).not.toContain(SECRET);
		expect(shown).toBe(quoted("<redacted>"));
	});

	it("draws a variable that is not marked secret as stored", () => {
		expect(openFailed(quoted(SECRET), consoleSecretMasker([]))).toBe(quoted(SECRET));
	});

	it("leaves a non-secret value in the message", () => {
		expect(openFailed(quoted("eu-1"))).toBe(quoted("eu-1"));
	});
});
