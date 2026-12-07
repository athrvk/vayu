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
 * A recursive collection load run's sample masks against the collection of the request its step
 * sent (#4178). The engine stamps that request on each retained result as `trace.requestId`; the
 * view's own scope (the run's chain, which walks up and never down) cannot reach a nested
 * collection's secret, so each card naming a request adds a scope for it, as a collection run's
 * step card does.
 *
 * The resolver answers by the `collectionId` it is asked for, over a chain that runs up from the
 * collection to the root. The secret is defined on exactly one collection per case, so a wrong
 * scope draws the value.
 *
 * Mutation checks (each run, each failed, each restored): render every card under the view's scope
 * alone (no `StepScope` in `SampleRequestCard`) and the nested cases draw the value; scope every
 * card whole, not the exchange of an error-free one, and the "no error" case asks for a request;
 * hand the cards no `runCollectionId` in `SamplesTab` and the deleted-request case draws the value.
 *
 * The Steps tab sits under no run scope, so each step whose rows draw a script's words (an element's
 * messages or console, the replay's console) masks them against its own request's chain (#4170).
 * Mutation checks: drop the `StepScope` in `ScenarioStepsTab`'s `StepRows` and the Steps cases draw
 * the value; pass no `runCollectionId` to `ScenarioStepsTab` and the deleted-request case does;
 * mount the scope for every step and the quiet-step case asks for a request.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { RunReport, RunSample, RunScenarioStepStat } from "@/types";
import {
	NOT_SECRET,
	SECRET,
	type TestVariables,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import LoadTestDetail from "./LoadTestDetail";

vi.mock("@/services/api", () => ({ apiService: { listCollections: vi.fn(async () => []) } }));

const world = vi.hoisted(() => ({
	/** Each collection's own variables, and the parent its chain continues into. */
	variables: {} as Record<string, TestVariables>,
	parents: {} as Record<string, string | undefined>,
	/** The collection each request lives in; a request absent here is one the lookup cannot answer. */
	requestCollections: {} as Record<string, string | undefined>,
	resolvedFor: [] as (string | undefined)[],
	requestedIds: [] as string[],
	captured: new Map<number, unknown>(),
}));

/** The variables of @p collectionId's chain: its own over each ancestor's, never a descendant's. */
function chainOf(collectionId: string | undefined): TestVariables {
	if (!collectionId) return {};
	return { ...chainOf(world.parents[collectionId]), ...world.variables[collectionId] };
}

vi.mock("@/hooks/useVariableResolver", () => ({
	useVariableResolver: (options?: { collectionId?: string }) => {
		world.resolvedFor.push(options?.collectionId);
		return { getAllVariables: () => chainOf(options?.collectionId) };
	},
}));
vi.mock("@/queries/collections", async () => ({
	...(await vi.importActual<typeof import("@/queries/collections")>("@/queries/collections")),
	useRequestQuery: (requestId: string | null) => {
		if (requestId) world.requestedIds.push(requestId);
		const collectionId = requestId ? world.requestCollections[requestId] : undefined;
		return { data: collectionId ? { id: requestId, collectionId } : undefined, error: null };
	},
}));
vi.mock("@/queries/runs", () => ({
	useRunSamplesQuery: () => ({ data: world.captured }),
	useRunTimeSeriesQuery: () => ({ data: undefined, isLoading: false }),
	useRunMonitorSeriesQuery: () => ({ data: undefined }),
	useRunQuery: () => ({ data: undefined }),
	useBaselineRunQuery: () => ({ data: undefined }),
	useRunReportQuery: () => ({ data: undefined }),
}));

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));

const SECRET_ON_NESTED: TestVariables = { apiKey: { value: SECRET, secret: true } };
const ERROR_TEXT = (value: string) => `Could not resolve host: h.test/${value}/items`;

/** One stored sample of the step that sent @p requestId; no `requestId` is an older run's row. */
function sample(options: { requestId?: string; error?: string } = {}) {
	const { requestId = "req_nested", error } = options;
	return {
		id: 7,
		timestamp: 1_700_000_000_000,
		statusCode: error ? 0 : 200,
		latencyMs: 5,
		...(error ? { error } : {}),
		trace: { totalMs: 5, ...(requestId ? { requestId } : {}) },
	};
}

function renderSamples(result: ReturnType<typeof sample>) {
	const report = {
		metadata: {
			runId: "run_1",
			runType: "load",
			status: "completed",
			startTime: 0,
			endTime: 1000,
			scenario: { collectionId: "col_run", stepCount: 2 },
		},
		summary: { totalRequests: 10, failedRequests: 0, requestsPerSecond: 10, testDuration: 1 },
		latency: { min: 1, max: 9, avg: 4, p50: 4, p95: 8, p99: 9 },
		results: [result],
	} as unknown as RunReport;
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const view = render(
		<QueryClientProvider client={client}>
			<TooltipProvider>
				<LoadTestDetail report={report} runId="run_1" />
			</TooltipProvider>
		</QueryClientProvider>
	);
	fireEvent.mouseDown(screen.getByRole("tab", { name: /sampled requests/i }));
	return view;
}

const sampleToggle = () => screen.getByText("#1").closest("button")!;

/** The whole view's text with the sample open, on its Headers tab when it has a response. */
function openedText(container: HTMLElement, tab?: RegExp) {
	fireEvent.click(sampleToggle());
	if (tab) fireEvent.mouseDown(screen.getByRole("tab", { name: tab }));
	return container.textContent ?? "";
}

function captureEchoing(value: string) {
	const captured: RunSample = {
		resultId: 7,
		response: {
			headers: { "x-echo": value, "x-region": NOT_SECRET },
			body: `token=${value}`,
			bodyBytes: 20,
		},
	};
	world.captured = new Map([[7, captured]]);
}

beforeEach(() => {
	world.variables = { col_run: {}, col_nested: SECRET_ON_NESTED };
	world.parents = { col_nested: "col_run" };
	world.requestCollections = { req_nested: "col_nested", req_run: "col_run" };
	world.resolvedFor = [];
	world.requestedIds = [];
	world.captured = new Map();
});

describe("a sample of a nested step in a recursive collection load run", () => {
	it("hides a secret of the step's collection in its error text, collapsed and open", () => {
		const { container } = renderSamples(sample({ error: ERROR_TEXT(SECRET) }));

		expect(container.textContent).not.toContain(SECRET);
		expect(openedText(container)).toContain(ERROR_TEXT(SECRET_UI_MASK));
		expect(container.textContent).not.toContain(SECRET);
		expect(world.resolvedFor).toContain("col_nested");
	});

	it("hides it in the response headers", () => {
		captureEchoing(SECRET);
		const { container } = renderSamples(sample());
		const shown = openedText(container, /^headers$/i);

		expect(shown).not.toContain(SECRET);
		expect(shown).toContain(SECRET_UI_MASK);
		expect(shown).toContain(NOT_SECRET);
	});

	it("hides it in the response body", () => {
		captureEchoing(SECRET);
		const { container } = renderSamples(sample());
		openedText(container);

		expect(screen.getAllByTestId("code-editor").pop()?.textContent).toBe(
			`token=${SECRET_UI_MASK}`
		);
	});

	it("draws the value as stored once the variable is not marked secret", () => {
		world.variables.col_nested = { apiKey: { value: SECRET } };
		const { container } = renderSamples(sample({ error: ERROR_TEXT(SECRET) }));

		expect(openedText(container)).toContain(ERROR_TEXT(SECRET));
		expect(container.textContent).not.toContain(SECRET_UI_MASK);
	});
});

describe("a sample's fallback to the run's collection", () => {
	beforeEach(() => {
		world.variables = { col_run: SECRET_ON_NESTED, col_nested: {} };
	});

	it.each([
		["names no request (a run stored before the stamp)", ""],
		["names a request the lookup cannot answer", "req_deleted"],
	])("masks against the run's collection when the sample %s", (_case, requestId) => {
		const { container } = renderSamples(sample({ requestId, error: ERROR_TEXT(SECRET) }));

		expect(openedText(container)).toContain(ERROR_TEXT(SECRET_UI_MASK));
		expect(container.textContent).not.toContain(SECRET);
	});

	it("asks for no request for a sample that names none", () => {
		renderSamples(sample({ requestId: "", error: ERROR_TEXT(SECRET) }));

		expect(world.requestedIds).toEqual([]);
	});
});

describe("a collapsed sample with no error", () => {
	it("asks for no request until it is opened, then scopes to the step's collection", () => {
		captureEchoing(SECRET);
		const { container } = renderSamples(sample());

		expect(world.requestedIds).toEqual([]);
		expect(world.resolvedFor).not.toContain("col_nested");

		const toggle = sampleToggle();
		openedText(container);

		expect(world.requestedIds).toContain("req_nested");
		expect(world.resolvedFor).toContain("col_nested");
		expect(container.contains(toggle)).toBe(true);
	});
});

/** A step of @p requestId whose script element logged @p line, and whose replay logged it too. */
function stepLogging(requestId: string, line: string): RunScenarioStepStat {
	return {
		index: 0,
		name: "Nested step",
		requestId,
		method: "GET",
		executed: 10,
		errors: 0,
		latency: { min: 1, p50: 2, p95: 3, p99: 4, max: 5 },
		elements: [
			{
				id: "el_script",
				kind: "script.pre",
				passed: 10,
				failed: 0,
				skipped: 0,
				console: [{ level: "log", text: `element ${line}` }],
			},
		],
		tests: {
			passed: 1,
			failed: 0,
			sampled: 1,
			console: [{ level: "log", text: `replay ${line}` }],
		},
	};
}

function renderSteps(steps: RunScenarioStepStat[]) {
	const report = {
		metadata: {
			runId: "run_1",
			runType: "load",
			status: "completed",
			startTime: 0,
			endTime: 1000,
			scenario: { collectionId: "col_run", stepCount: steps.length },
		},
		summary: { totalRequests: 10, failedRequests: 0, requestsPerSecond: 10, testDuration: 1 },
		latency: { min: 1, max: 9, avg: 4, p50: 4, p95: 8, p99: 9 },
		scenario: { iterations: 10, iterationsCompleted: 10, steps },
	} as unknown as RunReport;
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const view = render(
		<QueryClientProvider client={client}>
			<TooltipProvider>
				<LoadTestDetail report={report} runId="run_1" />
			</TooltipProvider>
		</QueryClientProvider>
	);
	fireEvent.mouseDown(screen.getByRole("tab", { name: /steps/i }));
	return view.container.textContent ?? "";
}

describe("the Steps tab of a recursive collection load run", () => {
	const line = `key=${SECRET} region=${NOT_SECRET}`;

	it("hides a secret of the step's collection in its element and replay console", () => {
		const text = renderSteps([stepLogging("req_nested", line)]);

		expect(text).toContain(`element key=${SECRET_UI_MASK} region=${NOT_SECRET}`);
		expect(text).toContain(`replay key=${SECRET_UI_MASK} region=${NOT_SECRET}`);
		expect(text).not.toContain(SECRET);
		expect(world.resolvedFor).toContain("col_nested");
	});

	it("draws the value as stored once the variable is not marked secret", () => {
		world.variables.col_nested = { apiKey: { value: SECRET } };
		const text = renderSteps([stepLogging("req_nested", line)]);

		expect(text).toContain(`element ${line}`);
		expect(text).not.toContain(SECRET_UI_MASK);
	});

	it("masks against the run's collection when the step's request is gone", () => {
		world.variables = { col_run: SECRET_ON_NESTED, col_nested: {} };
		const text = renderSteps([stepLogging("req_deleted", line)]);

		expect(text).toContain(`element key=${SECRET_UI_MASK}`);
		expect(text).not.toContain(SECRET);
	});

	it("asks for no request for a step whose rows say nothing", () => {
		const quiet = { ...stepLogging("req_nested", line), elements: [], tests: undefined };
		renderSteps([quiet]);

		expect(world.requestedIds).toEqual([]);
	});
});
