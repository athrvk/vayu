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
 * What the Run collection dialog tells the user about post-request scripts under load (#4184): the
 * Scripts control is `ScriptsOverrideToggle`, so it carries the sampling sentence, and only a load
 * run shows it. Mutation check: restore the dialog's own Scripts block (the hint without the
 * sentence) and the first case fails.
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

const COLLECTION = {
	id: "col_1",
	name: "Checkout flow",
	parentId: null,
	elements: [],
} as unknown as Collection;

const SAMPLE_SENTENCE = /Tests in a post-request script run on a sample/i;

const open = () => render(<RunCollectionDialog collection={COLLECTION} onOpenChange={vi.fn()} />);
const toggleLoadTest = () => fireEvent.click(screen.getByRole("switch", { name: /load test/i }));

beforeEach(() => {
	collections.length = 0;
	collections.push(COLLECTION);
	requestsByCollection.clear();
	mutate.mockClear();
	useTabsStore.setState({ openTabs: [], activeTabId: null });
	useSessionStore.setState({ activeEnvironmentId: null });
});

describe("the Scripts control of the Run collection dialog (#4184)", () => {
	it("says post-request tests run on a sample when Load test is on", () => {
		open();
		toggleLoadTest();

		expect(screen.getByRole("radiogroup", { name: "Scripts" })).toBeInTheDocument();
		expect(screen.getByText(SAMPLE_SENTENCE)).toBeInTheDocument();
	});

	it("shows neither the control nor the sentence while Load test is off", () => {
		open();

		expect(screen.queryByRole("radiogroup", { name: "Scripts" })).not.toBeInTheDocument();
		expect(screen.queryByText(SAMPLE_SENTENCE)).not.toBeInTheDocument();
	});
});
