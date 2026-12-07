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
 * A step card masks against the collection of the request it shows (#4175). A recursive run sends
 * the requests of nested collections, whose secret variables sit below the run's collection: the
 * view's own scope (the run's chain, which walks up and never down) cannot reach them, so each card
 * adds a scope for its step's request, as the session Console's row does.
 *
 * The resolver answers by the `collectionId` it is asked for, over a chain that runs up from the
 * collection to the root. The secret is defined on exactly one collection per case, so a wrong
 * scope draws the value.
 *
 * Mutation checks (each run, each failed, each restored): render the card under the view's scope
 * alone (`runCollectionId` not passed in `ScenarioRunView`) and the nested cases draw the value;
 * scope every card whole, not the expansion of an error-free one, and the "no error" case asks for
 * a request; scope the card whole only while it is open and the toggle case fails, its button
 * remounted.
 *
 * The expansion's test, element and schema messages read the same scope (#4170): draw any of them
 * without `maskDrawnText` and the "assertions" case draws the value.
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
vi.mock("@/queries", () => ({ useRunReportQuery: () => reportQuery }));
vi.mock("@/services/api", () => ({ apiService: { stopRun: vi.fn() } }));

const world = vi.hoisted(() => ({
	/** Each collection's own variables, and the parent its chain continues into. */
	variables: {} as Record<string, TestVariables>,
	parents: {} as Record<string, string | undefined>,
	/** The collection each request lives in; a request absent here is one the lookup cannot answer. */
	requestCollections: {} as Record<string, string | undefined>,
	resolvedFor: [] as (string | undefined)[],
	requestedIds: [] as (string | null)[],
}));

/** The variables of @p collectionId's chain: its own over each ancestor's, never a descendant's. */
function chainOf(collectionId: string | undefined): TestVariables {
	if (!collectionId) return {};
	return {
		...chainOf(world.parents[collectionId]),
		...world.variables[collectionId],
	};
}

vi.mock("@/hooks/useVariableResolver", () => ({
	useVariableResolver: (options?: { collectionId?: string }) => {
		world.resolvedFor.push(options?.collectionId);
		return { getAllVariables: () => chainOf(options?.collectionId) };
	},
}));
vi.mock("@/queries/collections", () => ({
	useRequestQuery: (requestId: string | null) => {
		world.requestedIds.push(requestId);
		const collectionId = requestId ? world.requestCollections[requestId] : undefined;
		return { data: collectionId ? { id: requestId, collectionId } : undefined };
	},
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
const SECRET_ON_NESTED: TestVariables = { apiKey: { value: SECRET, secret: true } };

/** A stored step whose request header, error text and script request all carry the secret. */
function leakyStep(options: { requestId?: string; error?: string | null } = {}) {
	const { requestId = "req_nested", error = `Could not resolve host: h.test/${SECRET}/items` } =
		options;
	return {
		timestamp: 1_700_000_000_000,
		statusCode: 200,
		statusText: "OK",
		latencyMs: 12,
		...(error ? { error } : {}),
		trace: {
			iteration: 0,
			stepIndex: 0,
			stepName: STEP_NAME,
			...(requestId ? { requestId } : {}),
			outcome: (error ? "failed" : "passed") as StepOutcome,
			request: {
				method: "GET",
				url: "https://example.test/",
				headers: { "X-Key": SECRET, "X-Region": NOT_SECRET },
			},
			response: { headers: {}, body: "{}" },
			scripts: {
				scriptRequests: [secretRecord({ url: `https://h.example.test/${SECRET}/x` })],
			},
		},
	};
}

function reportOf(...results: ReturnType<typeof leakyStep>[]): RunReport {
	return {
		summary: { totalRequests: 1, successfulRequests: 1, failedRequests: 0 },
		latency: {},
		statusCodes: {},
		errors: { total: 0, withDetails: 0, types: {} },
		results,
	} as unknown as RunReport;
}

function renderView(...results: ReturnType<typeof leakyStep>[]) {
	reportQuery.data = reportOf(...results);
	return render(
		<TooltipProvider>
			<ScenarioRunView run={RUN} />
		</TooltipProvider>
	);
}

const openCard = () => fireEvent.click(screen.getByText(STEP_NAME).closest("button")!);

function openHeadersTab() {
	const tab = screen.getByRole("tab", { name: /headers/i });
	tab.focus();
	fireEvent.mouseDown(tab);
}

/** The text of the whole view, with the card open and its Headers tab showing. */
function openedText(container: HTMLElement) {
	openCard();
	openHeadersTab();
	return container.textContent ?? "";
}

beforeEach(() => {
	world.variables = { col_run: {}, col_nested: SECRET_ON_NESTED };
	world.parents = { col_nested: "col_run" };
	world.requestCollections = { req_nested: "col_nested", req_run: "col_run" };
	world.resolvedFor = [];
	world.requestedIds = [];
	reportQuery.data = undefined;
});

describe("a step card in a recursive run", () => {
	it("hides a secret defined on the step's nested collection, in each surface it draws", () => {
		const { container } = renderView(leakyStep());
		const shown = openedText(container);

		expect(shown).not.toContain(SECRET);
		expect(shown).toContain(`Could not resolve host: h.test/${SECRET_UI_MASK}/items`);
		expect(shown).toContain(`/${SECRET_UI_MASK}/x`);
		expect(shown).toContain(NOT_SECRET);
		expect(world.resolvedFor).toContain("col_nested");
	});

	it("hides it in the collapsed row's error preview, against the step's collection", () => {
		const { container } = renderView(leakyStep({ error: `${SECRET} refused: detail` }));

		expect(container.textContent).not.toContain(SECRET);
		expect(container.textContent).toContain(`${SECRET_UI_MASK} refused`);
	});

	it("draws the value as stored once the variable is not marked secret", () => {
		world.variables.col_nested = { apiKey: { value: SECRET } };
		const { container } = renderView(leakyStep());

		expect(openedText(container)).toContain(SECRET);
		expect(container.textContent).not.toContain(SECRET_UI_MASK);
	});

	it("masks a step of the run's own collection against the run's chain", () => {
		world.variables = { col_run: SECRET_ON_NESTED, col_nested: {} };
		const { container } = renderView(leakyStep({ requestId: "req_run" }));

		expect(openedText(container)).not.toContain(SECRET);
		expect(world.resolvedFor).toContain("col_run");
	});

	it.each([
		["names no request", undefined],
		["names a request the lookup cannot answer", "req_deleted"],
	])("masks against the run's collection when the step %s", (_case, requestId) => {
		world.variables = { col_run: SECRET_ON_NESTED, col_nested: {} };
		const { container } = renderView(leakyStep({ requestId }));

		expect(openedText(container)).not.toContain(SECRET);
	});
});

describe("a collapsed step card with no error", () => {
	it("asks for no request and builds no resolver beyond the view's", () => {
		renderView(leakyStep({ error: null }));

		expect(world.requestedIds).toEqual([]);
		expect(new Set(world.resolvedFor)).toEqual(new Set(["col_run"]));
	});

	it("scopes to the step's collection once opened, keeping the row's toggle in place", () => {
		const { container } = renderView(leakyStep({ error: null }));
		const toggle = screen.getByText(STEP_NAME).closest("button")!;
		toggle.focus();
		openCard();

		expect(world.requestedIds).toContain("req_nested");
		expect(world.resolvedFor).toContain("col_nested");
		expect(container.contains(toggle)).toBe(true);
		expect(document.activeElement).toBe(toggle);
	});
});

describe("a step card's assertions in a recursive run", () => {
	/** A passing step whose test, element and schema messages quote the nested secret. */
	function assertingStep() {
		const step = leakyStep({ error: null });
		return {
			...step,
			trace: {
				...step.trace,
				scripts: {
					...step.trace.scripts,
					testResults: [
						{ name: `key is ${SECRET}`, passed: false, error: `expected '${SECRET}'` },
					],
				},
				elements: [
					{
						id: "el_1",
						kind: "assert.json",
						outcome: "failed",
						message: `got ${SECRET}`,
					},
				],
				validation: {
					checked: true,
					valid: false,
					failures: [{ path: `/k/${SECRET}`, message: `"${SECRET}" is not allowed` }],
					failuresTotal: 1,
				},
			},
		};
	}

	it("hides a secret of the step's nested collection in each message, once opened", () => {
		const { container } = renderView(assertingStep());
		openCard();
		const shown = container.textContent ?? "";

		expect(shown).toContain(`key is ${SECRET_UI_MASK}`);
		expect(shown).toContain(`got ${SECRET_UI_MASK}`);
		expect(shown).toContain(`/k/${SECRET_UI_MASK}`);
		expect(shown).not.toContain(SECRET);
		expect(container.querySelector(`[title*="${SECRET}"]`)).toBeNull();
	});

	it("draws them as stored once the variable is not marked secret", () => {
		world.variables.col_nested = { apiKey: { value: SECRET } };
		const { container } = renderView(assertingStep());
		openCard();

		expect(container.textContent).toContain(`key is ${SECRET}`);
		expect(container.textContent).toContain(`got ${SECRET}`);
	});
});
