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
 * A load run's Overview hides a secret variable's value in the script requests its setup / teardown
 * card lists (#4057), and its Samples tab in a sampled response's header values (#4016). The pane
 * mounts no request builder, so it declares the run's collection as the scope the card masks
 * against. A run with no collection (a single-request load test) still gets a scope: the globals
 * and the environment.
 *
 * Mutation checks (each run, each failed, each restored): drop the `SentRequestScope` around
 * `OverviewTab` in `LoadTestDetail` and both masking cases draw the value; pass no `collectionId`
 * to it and "scoped to the run's collection" fails; drop the one around `SamplesTab` and the
 * sampled-response case draws the value.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { RunReport, RunSample } from "@/types";
import {
	NOT_SECRET,
	SECRET,
	secretRecord,
	type TestVariables,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import LoadTestDetail from "./LoadTestDetail";

vi.mock("@/services/api", () => ({ apiService: { listCollections: vi.fn(async () => []) } }));
const samples = vi.hoisted(() => ({ captured: new Map<number, unknown>() }));
vi.mock("@/queries/runs", () => ({
	useRunSamplesQuery: () => ({ data: samples.captured }),
	useRunTimeSeriesQuery: () => ({ data: undefined, isLoading: false }),
	useRunMonitorSeriesQuery: () => ({ data: undefined }),
	useRunQuery: () => ({ data: undefined }),
	useBaselineRunQuery: () => ({ data: undefined }),
	useRunReportQuery: () => ({ data: undefined }),
}));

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

vi.mock("@/components/ui/code-editor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));
vi.mock("@/components/shared/response-viewer/ResponseBody", () => ({
	default: ({ body }: { body: string }) => <div data-testid="response-body">{body}</div>,
}));

function report(scenario: boolean): RunReport {
	return {
		metadata: {
			runId: "run_1",
			runType: "load",
			status: "completed",
			startTime: 0,
			endTime: 1000,
			requestUrl: "https://api.test/ping",
			requestMethod: "GET",
			...(scenario && { scenario: { collectionId: "col_run", stepCount: 1 } }),
		},
		summary: { totalRequests: 10, failedRequests: 0, requestsPerSecond: 10, testDuration: 1 },
		latency: { min: 1, max: 9, avg: 4, p50: 4, p95: 8, p99: 9 },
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
	} as unknown as RunReport;
}

function renderDetail(shown: RunReport) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<QueryClientProvider client={client}>
			<TooltipProvider>
				<LoadTestDetail report={shown} runId="run_1" />
			</TooltipProvider>
		</QueryClientProvider>
	);
}

const scriptRequestRow = () => screen.getByRole("button", { name: /POST/ });

beforeEach(() => {
	samples.captured = new Map();
	scope.variables = { apiKey: { value: SECRET, secret: true }, region: { value: NOT_SECRET } };
	scope.resolvedFor = [];
});

describe("the script requests in a load run's Overview", () => {
	it("hides the value, scoped to the run's collection", () => {
		renderDetail(report(true));

		expect(scriptRequestRow().textContent).toContain(`/${SECRET_UI_MASK}/x`);
		expect(scriptRequestRow().textContent).not.toContain(SECRET);
		expect(scope.resolvedFor).toContain("col_run");
	});

	it("hides it in a run with no collection too", () => {
		renderDetail(report(false));

		expect(scriptRequestRow().textContent).not.toContain(SECRET);
		expect(scope.resolvedFor).toContain(undefined);
	});

	it("draws a variable that is not marked secret as sent", () => {
		scope.variables = { apiKey: { value: SECRET }, region: { value: NOT_SECRET } };
		renderDetail(report(true));

		expect(scriptRequestRow().textContent).toContain(SECRET);
	});
});

describe("the sampled responses in a load run's Samples tab", () => {
	const sampled = (): RunReport =>
		({
			...report(true),
			results: [{ id: 7, timestamp: 1_700_000_000_000, statusCode: 200, latencyMs: 5 }],
		}) as unknown as RunReport;

	function openSampleHeaders() {
		renderDetail(sampled());
		fireEvent.mouseDown(screen.getByRole("tab", { name: /sampled requests/i }));
		fireEvent.click(screen.getByText("#1").closest("button")!);
		fireEvent.mouseDown(screen.getByRole("tab", { name: /^headers$/i }));
		return document.body.textContent ?? "";
	}

	beforeEach(() => {
		const captured: RunSample = {
			resultId: 7,
			response: { headers: { "x-echo": SECRET }, body: "ok", bodyBytes: 2 },
		};
		samples.captured = new Map([[7, captured]]);
	});

	it("hides the value in a response header, scoped to the run's collection", () => {
		const shown = openSampleHeaders();

		expect(shown).toContain(SECRET_UI_MASK);
		expect(shown).not.toContain(SECRET);
		expect(scope.resolvedFor).toContain("col_run");
	});

	it("draws a variable that is not marked secret as stored", () => {
		scope.variables = { apiKey: { value: SECRET } };

		expect(openSampleHeaders()).toContain(SECRET);
	});
});
