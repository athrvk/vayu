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
 * The drawer's reveal follows navigation, not the replacement tab a close picks.
 *
 * Deleting the open run from History closes its tab; `closeTabs` activates the request tab
 * behind it, and a reveal keyed on the active type moved the drawer to Collections, unmounting
 * the list the user was deleting from (#4278). A close's skipped replacement does not consume the
 * type transition: the user's next activation of another type still reveals (#4283).
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, act, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui";
import Shell from "./Shell";
import { useTabsStore, useLayoutStore } from "@/stores";

// Every surface Shell can mount, stubbed - the strip is the one real thing
// here. Same list as Shell.chords.test.tsx, minus the TabStrip stub.
vi.mock("@/queries", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/queries")>();
	const page = {
		data: [
			{
				id: "run-1",
				type: "load",
				status: "completed",
				startTime: 1,
				summary: { url: "http://x.test/" },
			},
		],
		pagination: { total: 1, limit: 50, offset: 0, hasMore: false, returned: 1 },
	};
	return {
		...actual,
		useRunsQuery: () => ({
			data: { pages: [page], pageParams: [0] },
			isLoading: false,
			isError: false,
			error: null,
			refetch: vi.fn(),
			fetchNextPage: vi.fn(),
			hasNextPage: false,
			isFetchingNextPage: false,
		}),
		useDeleteRunMutation: () => ({
			mutateAsync: vi.fn().mockResolvedValue(undefined),
			isPending: false,
		}),
		useSetRunBaselineMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
	};
});
vi.mock("@/modules/history/sidebar/RunItem", () => ({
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
vi.mock("./Dock", () => ({ Dock: () => <div data-testid="dock" /> }));
vi.mock("./ActivityRail", () => ({ ActivityRail: () => <div data-testid="activity-rail" /> }));
vi.mock("./ContextBar", () => ({ ContextBar: () => <div data-testid="context-bar" /> }));
vi.mock("./ContextRail", () => ({ ContextRail: () => <div data-testid="context-rail" /> }));
vi.mock("@/modules/palette", () => ({ CommandPalette: () => <div data-testid="palette" /> }));
vi.mock("@/modules/collections/ImportModal", () => ({
	ImportModal: () => <div data-testid="import-modal" />,
}));
vi.mock("@/modules/request-builder", () => ({
	default: () => <div data-testid="request-builder" />,
}));
vi.mock("@/modules/collections/CollectionDetail", () => ({
	default: () => <div data-testid="collection-detail" />,
}));
vi.mock("@/modules/dashboard", () => ({ default: () => <div data-testid="dashboard" /> }));
vi.mock("@/modules/history/main/HistoryDetail", () => ({
	default: () => <div data-testid="history-detail" />,
}));
vi.mock("@/modules/welcome/WelcomeScreen", () => ({
	default: () => <div data-testid="welcome-screen" />,
}));
vi.mock("@/modules/settings/main/SettingsMain", () => ({
	default: () => <div data-testid="settings-main" />,
}));
vi.mock("@/modules/variables/main/VariablesMain", () => ({
	default: () => <div data-testid="variables-main" />,
}));
vi.mock("@/modules/inbox", () => ({ default: () => <div data-testid="inbox" /> }));

function renderShell() {
	return render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			<TooltipProvider>
				<Shell />
			</TooltipProvider>
		</QueryClientProvider>
	);
}

const view = () => useLayoutStore.getState().drawerView;

beforeEach(() => {
	useLayoutStore.setState({ drawerView: "history", drawerOpen: true });
	useTabsStore.setState({
		openTabs: [
			{ id: "t1", type: "request", entityId: "req-1" },
			{ id: "t2", type: "run", entityId: "run-1" },
		],
		activeTabId: "t2",
		navHistory: [],
		navIndex: -1,
	});
});

describe("the drawer reveal effect", () => {
	it("stays on History when deleting the open run activates a request tab", () => {
		renderShell();
		expect(view()).toBe("history");

		act(() => useTabsStore.getState().closeTabsForEntities(["run-1"], "run"));

		expect(useTabsStore.getState().activeTabId).toBe("t1");
		expect(view()).toBe("history");
	});

	it("stays on Collections when deleting the open request activates a run tab", () => {
		useLayoutStore.setState({ drawerView: "collections", drawerOpen: true });
		useTabsStore.setState({ activeTabId: "t1" });
		renderShell();

		act(() => useTabsStore.getState().closeTabsForEntities(["req-1"], "request"));

		expect(useTabsStore.getState().activeTabId).toBe("t2");
		expect(view()).toBe("collections");
	});

	it("still reveals when the user switches to a request tab", () => {
		renderShell();

		act(() => useTabsStore.getState().focusTab("t1"));

		expect(view()).toBe("collections");
	});

	it("keeps the real History list mounted and focused after deleting the open run", async () => {
		renderShell();
		screen.getByRole("button", { name: "delete-run-1" }).click();
		await waitFor(() => expect(screen.getByText("Delete run?")).toBeInTheDocument());
		const confirm = screen
			.getAllByRole("button")
			.find((b) => /^delete run$/i.test(b.textContent?.trim() ?? ""));
		confirm!.click();

		await waitFor(() => expect(useTabsStore.getState().activeTabId).toBe("t1"));
		expect(view()).toBe("history");
		expect(useLayoutStore.getState().drawerOpen).toBe(true);
		await waitFor(() => expect(document.activeElement).not.toBe(document.body));
	});
});

describe("the reveal after a skipped close", () => {
	// Request A and B, run X active, drawer on History; closing X leaves B active and the
	// drawer where it was.
	function closeRunLeavingRequests() {
		useTabsStore.setState({
			openTabs: [
				{ id: "tA", type: "request", entityId: "req-a" },
				{ id: "tB", type: "request", entityId: "req-b" },
				{ id: "tX", type: "run", entityId: "run-1" },
			],
			activeTabId: "tX",
		});
		renderShell();
		act(() => useTabsStore.getState().closeTabsForEntities(["run-1"], "run"));
		expect(useTabsStore.getState().activeTabId).toBe("tB");
		expect(view()).toBe("history");
	}

	it("reveals Collections when the user switches to a request tab after the close", () => {
		closeRunLeavingRequests();

		act(() => useTabsStore.getState().focusTab("tA"));

		expect(view()).toBe("collections");
	});

	it("reveals Collections when the user opens a new request after the close", () => {
		closeRunLeavingRequests();

		act(() => useTabsStore.getState().openTab({ type: "request", entityId: "req-c" }));

		expect(view()).toBe("collections");
	});

	it("reveals Collections when request tabs are switched after the Settings tab closes", () => {
		useLayoutStore.setState({ drawerView: "settings", drawerOpen: true });
		useTabsStore.setState({
			openTabs: [
				{ id: "tA", type: "request", entityId: "req-a" },
				{ id: "tB", type: "request", entityId: "req-b" },
				{ id: "tS", type: "settings", entityId: null },
			],
			activeTabId: "tS",
		});
		renderShell();
		act(() => useTabsStore.getState().closeTab("tS"));
		expect(useTabsStore.getState().activeTabId).not.toBe("tS");
		expect(view()).toBe("settings");

		const other = useTabsStore.getState().activeTabId === "tA" ? "tB" : "tA";
		act(() => useTabsStore.getState().focusTab(other));

		expect(view()).toBe("collections");
	});

	it("leaves a drawer the user closed alone when two request tabs are switched (#1863)", () => {
		useTabsStore.setState({
			openTabs: [
				{ id: "tA", type: "request", entityId: "req-a" },
				{ id: "tB", type: "request", entityId: "req-b" },
			],
			activeTabId: "tA",
		});
		renderShell();
		// Mounting reveals the first tab's view; the user closes it after that.
		act(() => useLayoutStore.setState({ drawerView: "collections", drawerOpen: false }));

		act(() => useTabsStore.getState().focusTab("tB"));

		expect(useLayoutStore.getState().drawerOpen).toBe(false);
	});

	it("reveals for the first request opened after the last tab closed", () => {
		useLayoutStore.setState({ drawerView: "history", drawerOpen: true });
		useTabsStore.setState({
			openTabs: [{ id: "tA", type: "request", entityId: "req-a" }],
			activeTabId: "tA",
		});
		renderShell();
		act(() => useTabsStore.getState().closeTab("tA"));
		useLayoutStore.setState({ drawerView: "history" });

		act(() => useTabsStore.getState().openTab({ type: "request", entityId: "req-b" }));

		expect(view()).toBe("collections");
	});
});
