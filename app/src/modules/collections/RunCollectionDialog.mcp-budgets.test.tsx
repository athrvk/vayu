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
 * The MCP error-class budgets of a collection run (#4034): offered, checked, counted and sent only
 * while a request in the run's scope has an `mcp` body, read from the same stored rows as the stream
 * caps (`anyStreams`). The budget table is `budgets.test.ts`'s. Mutation check: drop `mcpOnly` from
 * `mcpErrorClassFields`, or build the scope without `anyMcp`, and the cases with no mcp step red.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent } from "@testing-library/react";
import { render } from "@/test/render-with-tooltips";
import RunCollectionDialog from "./RunCollectionDialog";
import { useSessionStore, useTabsStore } from "@/stores";
import type { Collection, Request } from "@/types";

const mutate = vi.fn();
const startRunState = { mutate, isPending: false, error: null as Error | null };
const collections: Collection[] = [];
const requestsByCollection = new Map<string, Request[]>();

vi.mock("@/queries", () => ({
	useStartScenarioRunMutation: () => startRunState,
	useGlobalsQuery: () => ({ data: undefined }),
	useEnvironmentsQuery: () => ({ data: [] }),
	useConfigQuery: () => ({ data: { entries: [] as { key: string; value: string }[] } }),
	useCollectionsQuery: () => ({ data: collections }),
	useFullCollectionRequests: () => ({ requestsByCollection, isLoading: false }),
}));

vi.mock("@/queries/collections", () => ({
	useUpdateCollectionMutation: () => ({
		mutate: vi.fn(),
		isPending: false,
		isError: false,
		error: null,
	}),
	useDataFileReadingMutation: () => ({
		mutate: vi.fn(),
		isPending: false,
		isError: false,
		error: null,
	}),
}));

vi.mock("@/services", () => ({
	scenarioRunService: { startMonitoring: vi.fn() },
	loadTestService: { startMonitoring: vi.fn() },
}));

const COLLECTION = { id: "col_1", name: "Checkout flow", parentId: null } as unknown as Collection;
const CHILD = {
	id: "col_child",
	name: "Child",
	parentId: "col_1",
	elements: [],
} as unknown as Collection;

const stored = (collectionId: string, mode: "json" | "mcp") =>
	({
		id: `req_${collectionId}_${mode}`,
		collectionId,
		stream: false,
		url: "https://api.test/mcp",
		params: [],
		headers: [],
		body: { mode },
		elements: [],
		auth: { mode: "none" },
	}) as unknown as Request;

const seed = (collectionId: string, ...modes: ("json" | "mcp")[]) =>
	requestsByCollection.set(
		collectionId,
		modes.map((mode) => stored(collectionId, mode))
	);

const open = () => render(<RunCollectionDialog collection={COLLECTION} onOpenChange={vi.fn()} />);
const openBudgets = () =>
	fireEvent.click(screen.getByRole("button", { name: /pass\/fail budgets/i }));
const budgetField = (name: RegExp) => screen.queryByRole("spinbutton", { name });
const run = () => fireEvent.click(screen.getByRole("button", { name: /^run$/i }));

const SIX_LABELS = [
	/^MCP tool errors at most/i,
	/^MCP protocol errors at most/i,
	/^MCP transport errors at most/i,
	/^MCP tool error rate at most/i,
	/^MCP protocol error rate at most/i,
	/^MCP transport error rate at most/i,
];

beforeEach(() => {
	collections.length = 0;
	requestsByCollection.clear();
	mutate.mockClear();
	useTabsStore.setState({ openTabs: [], activeTabId: null });
	useSessionStore.setState({ activeEnvironmentId: null });
});

describe("the MCP error-class budgets of a collection run (#4034)", () => {
	it("offers all six when one request in the collection is an mcp request", () => {
		seed("col_1", "json", "mcp");
		open();
		openBudgets();

		for (const label of SIX_LABELS)
			expect(budgetField(label), String(label)).toBeInTheDocument();
	});

	it("offers none of them when no request in it is", () => {
		seed("col_1", "json", "json");
		open();
		openBudgets();

		expect(budgetField(/^MCP /i)).not.toBeInTheDocument();
		expect(budgetField(/tool errors/i)).not.toBeInTheDocument();
		expect(budgetField(/^error rate/i)).toBeInTheDocument();
	});

	it("sends a typed one under the engine's key", () => {
		seed("col_1", "mcp");
		open();
		openBudgets();
		fireEvent.change(budgetField(SIX_LABELS[2])!, { target: { value: "0" } });
		run();

		expect(mutate.mock.calls[0][0].thresholds).toEqual({ maxTransportErrors: 0 });
	});

	// The typed value outlives the field: turning Include nested collections off removes the only
	// mcp step, and a budget sent then could only pass.
	it("neither sends, counts nor checks one typed while an mcp step was in scope once none is", () => {
		collections.push(CHILD);
		seed("col_child", "mcp");
		open();
		const nested = screen.getByRole("switch", { name: /include nested collections/i });
		fireEvent.click(nested);
		openBudgets();
		fireEvent.change(budgetField(SIX_LABELS[0])!, { target: { value: "-1" } });
		expect(screen.getByRole("button", { name: /^run$/i })).toBeDisabled();
		fireEvent.change(budgetField(SIX_LABELS[0])!, { target: { value: "4" } });
		fireEvent.change(budgetField(/^error rate/i)!, { target: { value: "1" } });

		fireEvent.click(nested);
		expect(budgetField(SIX_LABELS[0])).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: /pass\/fail budgets/i })).toHaveTextContent(
			"1 budget active - Error rate at most 1%"
		);
		run();

		expect(mutate.mock.calls[0][0].thresholds).toEqual({ maxErrorRatePct: 1 });
	});
});
