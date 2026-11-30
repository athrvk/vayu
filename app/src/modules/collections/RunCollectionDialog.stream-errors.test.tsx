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
 * The collection runner offers "Stream errors at most" (#4077) only when a step it sends streams,
 * and sends a typed 0 under the engine's key. Mutation check: render `budgetFieldsFor(true)` and
 * the hidden case reds; read the draft through a truthiness test and the 0 case reds.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import RunCollectionDialog from "./RunCollectionDialog";
import { useSessionStore, useTabsStore } from "@/stores";
import type { Collection, Request } from "@/types";

const mutate = vi.fn();
const startRunState = { mutate, isPending: false, error: null as Error | null };
const requestsByCollection = new Map<string, Request[]>();

vi.mock("@/queries", () => ({
	useStartScenarioRunMutation: () => startRunState,
	useGlobalsQuery: () => ({ data: undefined }),
	useEnvironmentsQuery: () => ({ data: [] }),
	useConfigQuery: () => ({ data: { entries: [] as { key: string; value: string }[] } }),
	useCollectionsQuery: () => ({ data: [] as Collection[] }),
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

const COLLECTION = {
	id: "col_1",
	name: "Checkout flow",
	parentId: null,
	elements: [],
} as unknown as Collection;

const stored = (stream: boolean) =>
	({
		id: `req_${stream}`,
		collectionId: "col_1",
		stream,
		url: "https://api.test/events",
		params: [],
		headers: [],
		body: { mode: "none" },
		elements: [],
		auth: { mode: "none" },
	}) as unknown as Request;

const open = () => {
	render(<RunCollectionDialog collection={COLLECTION} onOpenChange={vi.fn()} />);
	fireEvent.click(screen.getByRole("button", { name: /pass\/fail budgets/i }));
};
const streamErrors = () => screen.queryByRole("spinbutton", { name: /^stream errors at most/i });

beforeEach(() => {
	cleanup();
	mutate.mockClear();
	requestsByCollection.clear();
	useTabsStore.setState({ openTabs: [], activeTabId: null });
	useSessionStore.setState({ activeEnvironmentId: null });
});

describe("the stream errors budget in the collection runner", () => {
	it("is offered when a step streams", () => {
		requestsByCollection.set("col_1", [stored(false), stored(true)]);
		open();
		expect(streamErrors()).toBeInTheDocument();
	});

	it("is not offered when no step streams", () => {
		requestsByCollection.set("col_1", [stored(false)]);
		open();
		expect(
			screen.getByRole("spinbutton", { name: /^error rate at most/i })
		).toBeInTheDocument();
		expect(streamErrors()).not.toBeInTheDocument();
	});

	it("sends a typed 0 under the engine's key", () => {
		requestsByCollection.set("col_1", [stored(true)]);
		open();
		fireEvent.change(streamErrors()!, { target: { value: "0" } });
		fireEvent.click(screen.getByRole("button", { name: /^run$/i }));

		expect(mutate.mock.calls[0][0].thresholds).toEqual({ streamErroredStreamsMax: 0 });
	});
});
