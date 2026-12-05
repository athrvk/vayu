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
 * against: a collection run's, else the collection of the request a single-request load test ran
 * (#4177), or for a deleted request the one the run composed against. The resolver here answers a
 * collection's own variables for the collection it is given, so a secret that lives on one
 * collection is hidden only by a scope that names it.
 *
 * Mutation checks (each run, each failed, each restored): drop the `SentRequestScope` around
 * `OverviewTab` in `LoadTestDetail` and both masking cases draw the value; pass no `collectionId`
 * to it and "scoped to the run's collection" fails; drop the one around `SamplesTab` and the
 * sampled-response case draws the value; pass `scenarioIdentity?.collectionId` alone to the
 * scopes and the live-request and deleted-request cases fail.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { Run, RunReport, RunSample } from "@/types";
import {
	NOT_SECRET,
	SECRET,
	secretRecord,
	type TestVariables,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import { RequestNotFoundError } from "@/queries/collections";
import LoadTestDetail from "./LoadTestDetail";

vi.mock("@/services/api", () => ({ apiService: { listCollections: vi.fn(async () => []) } }));
const samples = vi.hoisted(() => ({ captured: new Map<number, unknown>() }));
const runRow = vi.hoisted(() => ({ current: undefined as unknown }));
const requestLookup = vi.hoisted(() => ({
	data: undefined as { collectionId?: string } | undefined,
	error: null as Error | null,
}));
vi.mock("@/queries/collections", async () => ({
	...(await vi.importActual<typeof import("@/queries/collections")>("@/queries/collections")),
	useRequestQuery: () => ({ ...requestLookup }),
}));
vi.mock("@/queries/runs", () => ({
	useRunSamplesQuery: () => ({ data: samples.captured }),
	useRunTimeSeriesQuery: () => ({ data: undefined, isLoading: false }),
	useRunMonitorSeriesQuery: () => ({ data: undefined }),
	useRunQuery: () => ({ data: runRow.current }),
	useBaselineRunQuery: () => ({ data: undefined }),
	useRunReportQuery: () => ({ data: undefined }),
}));

// `variables` is what the environment and the globals answer; `collections` is what each
// collection adds when the resolver is given its id.
const scope = vi.hoisted(() => ({
	variables: {} as TestVariables,
	collections: {} as Record<string, TestVariables>,
	resolvedFor: [] as (string | undefined)[],
}));
vi.mock("@/hooks/useVariableResolver", () => ({
	useVariableResolver: (options?: { collectionId?: string }) => {
		scope.resolvedFor.push(options?.collectionId);
		const own = options?.collectionId ? scope.collections[options.collectionId] : undefined;
		return { getAllVariables: () => ({ ...scope.variables, ...own }) };
	},
}));

vi.mock("@/components/shared/CodeEditor", () => ({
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
	scope.collections = {};
	scope.resolvedFor = [];
	runRow.current = undefined;
	requestLookup.data = undefined;
	requestLookup.error = null;
});

describe("the script requests in a load run's Overview", () => {
	it("hides the value, scoped to the run's collection", () => {
		renderDetail(report(true));

		expect(scriptRequestRow().textContent).toContain(`/${SECRET_UI_MASK}/x`);
		expect(scriptRequestRow().textContent).not.toContain(SECRET);
		expect(scope.resolvedFor).toContain("col_run");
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

describe("a single-request load run", () => {
	const SNAPSHOT_SECRET = "snap-s3cr3t-77c";
	const ERROR_TEXT = (secret: string) => `connect ECONNREFUSED https://api.test/?k=${secret}`;

	const sampledWithError = (secret: string): RunReport =>
		({
			...report(false),
			results: [
				{
					id: 7,
					timestamp: 1_700_000_000_000,
					statusCode: 0,
					latencyMs: 5,
					error: ERROR_TEXT(secret),
				},
			],
		}) as unknown as RunReport;

	function runOf(configSnapshot: object): Run {
		return { id: "run_1", requestId: "req_1", configSnapshot } as unknown as Run;
	}

	function openSample(shown: RunReport) {
		renderDetail(shown);
		fireEvent.mouseDown(screen.getByRole("tab", { name: /sampled requests/i }));
		fireEvent.click(screen.getByText("#1").closest("button")!);
		return document.body.textContent ?? "";
	}

	function openSampleHeaders(secret: string) {
		samples.captured = new Map([
			[
				7,
				{
					resultId: 7,
					response: { headers: { "x-echo": secret }, body: "ok", bodyBytes: 2 },
				},
			],
		]);
		openSample({
			...report(false),
			results: [{ id: 7, timestamp: 1_700_000_000_000, statusCode: 200, latencyMs: 5 }],
		} as unknown as RunReport);
		fireEvent.mouseDown(screen.getByRole("tab", { name: /^headers$/i }));
		return document.body.textContent ?? "";
	}

	beforeEach(() => {
		scope.variables = { region: { value: NOT_SECRET } };
		scope.collections = {
			col_req: { apiKey: { value: SECRET, secret: true } },
			col_snap: { snapKey: { value: SNAPSHOT_SECRET, secret: true } },
		};
		runRow.current = runOf({ collectionId: "col_snap" });
	});

	describe("whose request is live in a collection", () => {
		beforeEach(() => {
			requestLookup.data = { collectionId: "col_req" };
		});

		it("masks a sample's error text against the request's collection", () => {
			const shown = openSample(sampledWithError(SECRET));

			expect(shown).toContain(ERROR_TEXT(SECRET_UI_MASK));
			expect(shown).not.toContain(SECRET);
			expect(scope.resolvedFor).toContain("col_req");
		});

		it("masks a sampled response header against the request's collection", () => {
			const shown = openSampleHeaders(SECRET);

			expect(shown).toContain(SECRET_UI_MASK);
			expect(shown).not.toContain(SECRET);
		});

		it("masks the Overview's script request rows against it too", () => {
			renderDetail(report(false));

			expect(scriptRequestRow().textContent).toContain(`/${SECRET_UI_MASK}/x`);
			expect(scriptRequestRow().textContent).not.toContain(SECRET);
		});

		it("leaves a variable that is not marked secret as stored", () => {
			scope.collections = { col_req: { apiKey: { value: SECRET } } };

			expect(openSample(sampledWithError(SECRET))).toContain(ERROR_TEXT(SECRET));
		});
	});

	describe("whose request is deleted", () => {
		beforeEach(() => {
			requestLookup.error = new RequestNotFoundError("req_1");
		});

		it("masks against the collection the run composed against", () => {
			const shown = openSample(sampledWithError(SNAPSHOT_SECRET));

			expect(shown).toContain(ERROR_TEXT(SECRET_UI_MASK));
			expect(shown).not.toContain(SNAPSHOT_SECRET);
			expect(scope.resolvedFor).toContain("col_snap");
		});

		it("masks a sampled response header against it", () => {
			const shown = openSampleHeaders(SNAPSHOT_SECRET);

			expect(shown).toContain(SECRET_UI_MASK);
			expect(shown).not.toContain(SNAPSHOT_SECRET);
		});
	});

	describe("that names no collection", () => {
		beforeEach(() => {
			runRow.current = runOf({});
			scope.variables = { token: { value: SECRET, secret: true } };
		});

		it("still masks a secret of the environment or the globals", () => {
			const shown = openSample(sampledWithError(SECRET));

			expect(shown).toContain(ERROR_TEXT(SECRET_UI_MASK));
			expect(shown).not.toContain(SECRET);
			expect(scope.resolvedFor).toContain(undefined);
		});
	});

	it("masks a collection run against its own collection, never a request's", () => {
		requestLookup.data = { collectionId: "col_req" };
		renderDetail(report(true));

		expect(scope.resolvedFor).toContain("col_run");
		expect(scope.resolvedFor).not.toContain("col_req");
	});
});
