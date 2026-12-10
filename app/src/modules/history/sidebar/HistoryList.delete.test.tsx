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
 * Deleting a run that is still in progress (#124).
 *
 * The engine now stops an active run before deleting it, and refuses with a 409
 * when the run's worker has not finished writing - nothing is removed in that
 * case. Both facts have to reach the user: the confirm dialog has to say the
 * delete will stop the run, and the refusal has to say the run is still there.
 *
 * The failure path is the one that was missing entirely - `mutateAsync` was
 * awaited with no catch, so a rejected delete left an unhandled rejection and a
 * row that silently stayed put.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui";
import { ApiError } from "@/services";
import { useLayoutStore, useTabsStore } from "@/stores";
import HistoryList from "./HistoryList";

const showToast = vi.fn();
const mutateAsync = vi.fn();

function infinite(rows: unknown[]) {
	return {
		pages: [
			{
				data: rows,
				pagination: {
					total: rows.length,
					limit: 50,
					offset: 0,
					hasMore: false,
					returned: rows.length,
				},
			},
		],
		pageParams: [0],
	};
}

const queryState = {
	rows: [] as unknown[],
};

vi.mock("@/queries", () => ({
	useRunsQuery: () => ({
		data: infinite(queryState.rows),
		isLoading: false,
		isError: false,
		error: null,
		refetch: vi.fn(),
		fetchNextPage: vi.fn(),
		hasNextPage: false,
		isFetchingNextPage: false,
	}),
	useDeleteRunMutation: () => ({ mutateAsync, isPending: false }),
	// The pin is not what these cases are about; the list only needs the hook
	// to exist, since RunItem is stubbed below.
	useSetRunBaselineMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
	flattenRunPages: (d: { pages?: Array<{ data: unknown[] }> } | undefined) =>
		d?.pages?.flatMap((p) => p.data) ?? [],
	runsTotal: (d: { pages?: Array<{ pagination: { total: number } }> } | undefined) =>
		d?.pages?.[0]?.pagination.total ?? 0,
	// Read only to name the collection on a scenario row; every fixture here is
	// a load or design run, so an empty tree is the honest stub.
	useCollectionsQuery: () => ({ data: [] }),
}));

// The row only has to offer the delete affordance the dialog hangs off, and the activator the
// list moves focus between (`RunItem` renders the same attribute).
vi.mock("./RunItem", () => ({
	default: ({
		run,
		onDelete,
	}: {
		run: { id: string };
		onDelete: (id: string, e: React.MouseEvent) => void;
	}) => (
		<div>
			<button onClick={(e) => onDelete(run.id, e)}>delete-{run.id}</button>
			<button aria-label={`open-${run.id}`} data-history-activate tabIndex={-1} />
		</div>
	),
}));

vi.mock("@/stores", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/stores")>();
	return {
		...actual,
		useToastStore: (selector: (s: { showToast: typeof showToast }) => unknown) =>
			selector({ showToast }),
	};
});

function renderList() {
	const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<QueryClientProvider client={qc}>
			<TooltipProvider>
				<HistoryList />
			</TooltipProvider>
		</QueryClientProvider>
	);
}

function run(over: Record<string, unknown> = {}) {
	return {
		id: "r1",
		type: "load",
		status: "completed",
		startTime: 1,
		summary: { url: "http://x.test/" },
		...over,
	};
}

async function openDeleteDialog() {
	renderList();
	screen.getByRole("button", { name: "delete-r1" }).click();
	await waitFor(() => expect(screen.getByText("Delete run?")).toBeInTheDocument());
}

async function confirmDelete() {
	const confirm = screen
		.getAllByRole("button")
		.find((b) => /^delete run$/i.test(b.textContent?.trim() ?? ""));
	expect(confirm).toBeDefined();
	confirm!.click();
}

beforeEach(() => {
	showToast.mockReset();
	mutateAsync.mockReset();
	mutateAsync.mockResolvedValue(undefined);
	queryState.rows = [run()];
});

describe("HistoryList delete confirmation", () => {
	it("warns that deleting an in-progress run stops it first", async () => {
		queryState.rows = [run({ status: "running" })];
		await openDeleteDialog();

		expect(screen.getByText(/deleting it stops it first/i)).toBeInTheDocument();
	});

	it("says nothing about stopping for a finished run", async () => {
		await openDeleteDialog();

		expect(screen.getByText(/removed permanently/i)).toBeInTheDocument();
		expect(screen.queryByText(/stops it first/i)).not.toBeInTheDocument();
	});
});

/**
 * Clear run history keeps a pinned baseline (#2429), but naming the run deletes
 * it anyway, so the dialog says the pin goes with it.
 */
describe("HistoryList delete confirmation for a pinned run", () => {
	it("says the run is pinned as a baseline, before the undo warning", async () => {
		queryState.rows = [run({ baseline: true })];
		await openDeleteDialog();

		expect(screen.getByRole("dialog")).toHaveTextContent(
			"This run is removed permanently. This run is pinned as a baseline. This can't be undone."
		);
	});

	it("keeps the pin sentence beside the stop warning for a pinned run in progress", async () => {
		queryState.rows = [run({ baseline: true, status: "running" })];
		await openDeleteDialog();

		expect(screen.getByRole("dialog")).toHaveTextContent(
			"deleting it stops it first, then removes it permanently. This run is pinned as a baseline. This can't be undone."
		);
	});

	it("says nothing about a pin for an unpinned run", async () => {
		queryState.rows = [run({ baseline: false })];
		await openDeleteDialog();

		expect(screen.queryByText(/pinned as a baseline/i)).not.toBeInTheDocument();
	});
});

describe("HistoryList when the delete is refused", () => {
	it("explains a 409 as the run still stopping", async () => {
		mutateAsync.mockRejectedValue(new ApiError(409, "UNKNOWN_ERROR", "HTTP 409: Conflict", {}));
		await openDeleteDialog();
		await confirmDelete();

		await waitFor(() =>
			expect(showToast).toHaveBeenCalledWith(
				"Couldn't delete this run yet - it's still stopping. Try again in a moment.",
				"error"
			)
		);
	});

	it("surfaces any other failure rather than swallowing it", async () => {
		mutateAsync.mockRejectedValue(new Error("Network error: engine unreachable"));
		await openDeleteDialog();
		await confirmDelete();

		await waitFor(() =>
			expect(showToast).toHaveBeenCalledWith(
				"Couldn't delete run: Network error: engine unreachable",
				"error"
			)
		);
	});

	it("stays quiet when the delete succeeds", async () => {
		await openDeleteDialog();
		await confirmDelete();

		await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith("r1"));
		expect(showToast).not.toHaveBeenCalled();
	});
});

/**
 * Tabs are persisted, so a run tab left open after its run is deleted is not
 * merely stale - it rehydrates into a pane that can never load, on every
 * restart, forever. Deleting a request already closes its tabs; a run did not.
 */
describe("HistoryList closing the deleted run's tab", () => {
	beforeEach(() => {
		useTabsStore.setState({ openTabs: [], activeTabId: null });
		useTabsStore.getState().openTab({ type: "run", entityId: "r1" });
	});

	it("closes the run's tab once the engine has deleted it", async () => {
		await openDeleteDialog();
		await confirmDelete();

		await waitFor(() => expect(useTabsStore.getState().openTabs).toHaveLength(0));
	});

	it("keeps the tab when the delete was refused - the run is still there", async () => {
		mutateAsync.mockRejectedValue(new ApiError(409, "UNKNOWN_ERROR", "HTTP 409: Conflict", {}));
		await openDeleteDialog();
		await confirmDelete();

		await waitFor(() => expect(showToast).toHaveBeenCalled());
		expect(useTabsStore.getState().openTabs.map((t) => t.entityId)).toEqual(["r1"]);
	});
});

/**
 * The list is mounted only while the drawer is open on History, so a delete that toggled the
 * drawer (`activateDrawerView`) would close the list it was run from and drop focus on `<body>`
 * (#4278). Deleting a run removes its row, as the mutation's cache patch does in the app.
 */
describe("HistoryList deleting the open run", () => {
	const listEl = () => screen.getByRole("group", { name: "Run history" });

	beforeEach(() => {
		useTabsStore.setState({ openTabs: [], activeTabId: null });
		useTabsStore.getState().openTab({ type: "run", entityId: "r1" });
		useLayoutStore.setState({ drawerOpen: true, drawerView: "history" });
		mutateAsync.mockImplementation(async (id: string) => {
			queryState.rows = queryState.rows.filter((r) => (r as { id: string }).id !== id);
		});
	});

	it("keeps the sidebar open on History", async () => {
		await openDeleteDialog();
		await confirmDelete();

		await waitFor(() => expect(useTabsStore.getState().openTabs).toHaveLength(0));
		expect(useLayoutStore.getState().drawerOpen).toBe(true);
		expect(useLayoutStore.getState().drawerView).toBe("history");
	});

	it("moves focus to the next row", async () => {
		queryState.rows = [run({ id: "r1" }), run({ id: "r2" }), run({ id: "r3" })];
		await openDeleteDialog();
		await confirmDelete();

		await waitFor(() => expect(screen.getByRole("button", { name: "open-r2" })).toHaveFocus());
		expect(screen.queryByRole("button", { name: "delete-r1" })).not.toBeInTheDocument();
	});

	it("moves focus to the row before when the deleted one was last", async () => {
		queryState.rows = [run({ id: "r0" }), run({ id: "r1" })];
		await openDeleteDialog();
		await confirmDelete();

		await waitFor(() => expect(screen.getByRole("button", { name: "open-r0" })).toHaveFocus());
	});

	it("moves focus to the list itself when no row is left", async () => {
		await openDeleteDialog();
		await confirmDelete();

		await waitFor(() => expect(listEl()).toHaveFocus());
		expect(document.body).not.toHaveFocus();
	});

	it("leaves focus on the row when the delete is refused, as it is still there", async () => {
		mutateAsync.mockRejectedValue(new ApiError(409, "UNKNOWN_ERROR", "HTTP 409: Conflict", {}));
		queryState.rows = [run({ id: "r1" }), run({ id: "r2" })];
		await openDeleteDialog();
		await confirmDelete();

		await waitFor(() => expect(showToast).toHaveBeenCalled());
		expect(screen.getByRole("button", { name: "open-r1" })).toHaveFocus();
		expect(useLayoutStore.getState().drawerOpen).toBe(true);
	});
});
