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
 * run shows it. The info notice under it (`anyReplayedPostScript`) appears only for a step whose
 * post-request script is replayed on a sample, own or inherited.
 *
 * Mutation checks: restore the dialog's own Scripts block (the hint without the sentence) and the
 * first case fails; drop the `hasReplayedPostScript` gate in `anyReplayedPostScript` and the "marked
 * inline" case fails; make `hasReplayedPostScript` ignore its override and the "marked inline" case
 * (All deferred) and the "All inline" case fail.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent, within } from "@testing-library/react";
import { render } from "@/test/render-with-tooltips";
import RunCollectionDialog from "./RunCollectionDialog";
import { useSessionStore, useTabsStore } from "@/stores";
import type { Collection, ElementDef, Request } from "@/types";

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

const collection = (id: string, parentId: string | null, elements: ElementDef[] = []) =>
	({ id, name: id, parentId, elements }) as unknown as Collection;

const COLLECTION = collection("col_1", null);

const postScript = (config: Record<string, unknown> = {}, enabled = true): ElementDef => ({
	id: "post_1",
	kind: "script.post",
	enabled,
	config: { script: "pm.test('ok', () => {});", ...config },
});

const stored = (collectionId: string, elements: ElementDef[]) =>
	({
		id: `req_${collectionId}`,
		collectionId,
		stream: false,
		url: "https://api.test/orders",
		params: [],
		headers: [],
		body: { mode: "json" },
		elements,
		auth: { mode: "none" },
	}) as unknown as Request;

const seedRequest = (collectionId: string, ...elements: ElementDef[]) =>
	requestsByCollection.set(collectionId, [stored(collectionId, elements)]);

const SAMPLE_SENTENCE = /Tests in a post-request script run on a sample/i;
const NOTICE = /Tests run afterwards, on a sample/i;

const open = (root: Collection = COLLECTION) =>
	render(<RunCollectionDialog collection={root} onOpenChange={vi.fn()} />);
const toggleLoadTest = () => fireEvent.click(screen.getByRole("switch", { name: /load test/i }));
const chooseScripts = (name: RegExp) =>
	fireEvent.click(
		within(screen.getByRole("radiogroup", { name: "Scripts" })).getByRole("radio", { name })
	);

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

describe("the sampling notice of the Run collection dialog (#4184)", () => {
	it("shows for a step with an unmarked post-request script, naming the per-step sample", () => {
		seedRequest("col_1", postScript());
		open();
		toggleLoadTest();

		expect(screen.getByText(NOTICE)).toBeInTheDocument();
		expect(screen.getByText(/about 1 in 100 of that step's responses/)).toBeInTheDocument();
	});

	it("is absent for a collection without a post-request script", () => {
		seedRequest("col_1");
		open();
		toggleLoadTest();

		expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
	});

	it("is absent for a script marked inline, until Scripts is All deferred", () => {
		seedRequest("col_1", postScript({ inline: true }));
		open();
		toggleLoadTest();
		expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();

		chooseScripts(/all deferred/i);
		expect(screen.getByText(NOTICE)).toBeInTheDocument();
		chooseScripts(/as marked/i);
		expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
		chooseScripts(/all inline/i);
		expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
	});

	it.each([
		["disabled", postScript({}, false)],
		["blank", postScript({ script: "  " })],
	])("is absent when the script is %s", (_label, element) => {
		seedRequest("col_1", element);
		open();
		toggleLoadTest();

		expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
	});

	it("is hidden at All inline and back at As marked and All deferred", () => {
		seedRequest("col_1", postScript());
		open();
		toggleLoadTest();

		chooseScripts(/all inline/i);
		expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
		chooseScripts(/all deferred/i);
		expect(screen.getByText(NOTICE)).toBeInTheDocument();
		chooseScripts(/as marked/i);
		expect(screen.getByText(NOTICE)).toBeInTheDocument();
	});

	it("is absent while Load test is off", () => {
		seedRequest("col_1", postScript());
		open();

		expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
	});

	it("shows for a script inherited from the run's own collection", () => {
		const root = collection("col_1", null, [postScript()]);
		collections.splice(0, collections.length, root);
		seedRequest("col_1");
		open(root);
		toggleLoadTest();

		expect(screen.getByText(NOTICE)).toBeInTheDocument();
	});

	it("shows for a script inherited from an ancestor above the run's collection", () => {
		const parent = collection("col_parent", null, [postScript()]);
		const child = collection("col_child", "col_parent");
		collections.splice(0, collections.length, parent, child);
		seedRequest("col_child");
		open(child);
		toggleLoadTest();

		expect(screen.getByText(NOTICE)).toBeInTheDocument();
	});

	it("shows for a nested collection's script only while Include nested collections is on", () => {
		const child = collection("col_child", "col_1");
		collections.splice(0, collections.length, COLLECTION, child);
		seedRequest("col_1");
		seedRequest("col_child", postScript());
		open();
		toggleLoadTest();
		const nested = screen.getByRole("switch", { name: /include nested collections/i });

		fireEvent.click(nested);
		expect(screen.getByText(NOTICE)).toBeInTheDocument();
		fireEvent.click(nested);
		expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
	});
});
