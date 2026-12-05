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
 * A collection run's view hides a secret variable's value in the script requests it draws (#4057):
 * the setup / teardown card and an opened step's console. The view mounts no request builder, so it
 * declares the run's collection as the scope the two mask against; the cards below only read it.
 *
 * Mutation checks (each run, each failed, each restored): drop the `SentRequestScope` around
 * `ScenarioRunBody` and both cases draw the value; pass no `collectionId` to it and "scoped to the
 * run's collection" fails; draw a variable's value whether or not it is secret in
 * `uiSecretMasker` and the not-secret case fails.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { Run, RunReport, StepOutcome } from "@/types";
import {
	NOT_SECRET,
	SECRET,
	secretRecord,
	type TestVariables,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import ScenarioRunView from "./ScenarioRunView";

const reportQuery = { data: undefined as RunReport | undefined, isLoading: false };
vi.mock("@/queries", () => ({
	useRunReportQuery: () => reportQuery,
	useCollectionsQuery: () => ({ data: [] }),
}));
vi.mock("@/services/api", () => ({ apiService: { stopRun: vi.fn() } }));
// Each step card reads its request's collection (#4175); none is known here, so every card masks
// against the run's collection. `ScenarioRunView.step-scope.test.tsx` answers the lookup.
vi.mock("@/queries/collections", () => ({ useRequestQuery: () => ({ data: undefined }) }));

const scope = vi.hoisted(() => ({
	variables: {} as TestVariables,
	resolvedFor: [] as (string | undefined)[],
}));
vi.mock("@/hooks/useVariableResolver", () => ({
	useVariableResolver: (options?: { collectionId?: string }) => {
		scope.resolvedFor.push(options?.collectionId);
		return { getAllVariables: () => ({ ...scope.variables }) };
	},
}));

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));
vi.mock("@/components/shared/response-viewer/ResponseBody", () => ({
	default: ({ body }: { body: string }) => <div data-testid="response-body">{body}</div>,
}));

const RUN: Run = {
	id: "run-1",
	type: "scenario",
	status: "completed",
	startTime: 1,
	endTime: 2,
	configSnapshot: { scenario: { collectionId: "col_run" } },
};

const STEP_NAME = "Get token";

function reportWith(extra: Partial<RunReport>): RunReport {
	return {
		summary: { totalRequests: 1, successfulRequests: 1, failedRequests: 0 },
		latency: {},
		statusCodes: {},
		errors: { total: 0, withDetails: 0, types: {} },
		...extra,
	} as unknown as RunReport;
}

const stepWithScriptRequest = {
	timestamp: 1_700_000_000_000,
	statusCode: 200,
	statusText: "OK",
	latencyMs: 12,
	trace: {
		iteration: 0,
		stepIndex: 0,
		stepName: STEP_NAME,
		requestId: "req_0",
		outcome: "passed" as StepOutcome,
		request: { method: "GET", url: "https://example.test/", headers: {} },
		response: { headers: {}, body: "{}" },
		scripts: { scriptRequests: [secretRecord()] },
	},
};

function renderView() {
	return render(
		<TooltipProvider>
			<ScenarioRunView run={RUN} />
		</TooltipProvider>
	);
}

const scriptRequestRow = () => screen.getByRole("button", { name: /POST/ });

beforeEach(() => {
	scope.variables = { apiKey: { value: SECRET, secret: true }, region: { value: NOT_SECRET } };
	scope.resolvedFor = [];
	reportQuery.data = undefined;
});

describe("the script requests in a collection run's view", () => {
	it("hides the value in the setup card, scoped to the run's collection", () => {
		reportQuery.data = reportWith({
			results: [],
			lifecycle: {
				setup: [
					{
						id: "el_1",
						kind: "script.setup",
						outcome: "ok",
						scriptRequests: [secretRecord()],
					},
				],
			},
		});
		renderView();

		expect(scriptRequestRow().textContent).toContain(`/${SECRET_UI_MASK}/x`);
		expect(scriptRequestRow().textContent).not.toContain(SECRET);
		expect(scope.resolvedFor).toContain("col_run");
	});

	it("hides the value in an opened step's console", () => {
		reportQuery.data = reportWith({ results: [stepWithScriptRequest] });
		renderView();
		fireEvent.click(screen.getByText(STEP_NAME).closest("button")!);

		expect(scriptRequestRow().textContent).toContain(`/${SECRET_UI_MASK}/x`);
		expect(scriptRequestRow().textContent).not.toContain(SECRET);
	});

	it("draws a variable that is not marked secret as sent", () => {
		scope.variables = { apiKey: { value: SECRET }, region: { value: NOT_SECRET } };
		reportQuery.data = reportWith({ results: [stepWithScriptRequest] });
		renderView();
		fireEvent.click(screen.getByText(STEP_NAME).closest("button")!);

		expect(scriptRequestRow().textContent).toContain(SECRET);
	});
});
