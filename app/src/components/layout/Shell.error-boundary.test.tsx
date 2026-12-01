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
 * A render error in the active tab's surface is caught at the main panel: the chrome around it
 * (tab strip, drawer) stays mounted, and focusing another tab shows that tab, not the crash.
 *
 * Mutation check: drop the `ErrorBoundary` around `renderTabContent` and the first case fails with
 * the uncaught render error; drop its `resetKey` and the second keeps showing the fallback; key it by the tab's id alone and
 * the third (the inbox tab retargeted in place) does.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Shell from "./Shell";
import { useTabsStore, useLayoutStore } from "@/stores";

vi.mock("./Drawer", () => ({ Drawer: () => <div data-testid="drawer" /> }));
vi.mock("./Dock", () => ({ Dock: () => null }));
vi.mock("./BottomPanel", () => ({ BottomPanel: () => null }));
vi.mock("./ActivityRail", () => ({ ActivityRail: () => null }));
vi.mock("./ContextBar", () => ({ ContextBar: () => null }));
vi.mock("./ContextRail", () => ({ ContextRail: () => null }));
vi.mock("@/modules/collections/ImportModal", () => ({ ImportModal: () => null }));
vi.mock("@/modules/request-builder", () => ({
	default: () => {
		throw new Error("tool fields exploded");
	},
}));
/** Whether the inbox surface throws; cleared by a case to show the recovery. */
const inbox = { armed: true };

vi.mock("@/modules/inbox", () => ({
	default: () => {
		if (inbox.armed) throw new Error("inbox exploded");
		return <p>inbox body</p>;
	},
}));
vi.mock("@/modules/variables/main/VariablesMain", () => ({
	default: () => <p>variables body</p>,
}));

function renderShell() {
	const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<QueryClientProvider client={qc}>
			<Shell />
		</QueryClientProvider>
	);
}

beforeEach(() => {
	inbox.armed = true;
	// React reports the thrown render to the console; the cases assert on the boundary instead.
	vi.spyOn(console, "error").mockImplementation(() => {});
	useTabsStore.setState({
		openTabs: [
			{ id: "t1", type: "request", entityId: "r1" },
			{ id: "t2", type: "variables", entityId: null },
			{ id: "t3", type: "inbox", entityId: "inbox_a" },
		],
		activeTabId: "t1",
	});
	useLayoutStore.setState({ drawerOpen: true, drawerWidth: 260 });
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("the main panel's error boundary", () => {
	it("shows the crash in the panel and leaves the tab strip and drawer mounted", () => {
		renderShell();

		const panel = screen.getByRole("tabpanel");
		expect(within(panel).getByText("Couldn't render the tab")).toBeInTheDocument();
		expect(within(panel).getByText("tool fields exploded")).toBeInTheDocument();
		expect(screen.getAllByRole("tab")).toHaveLength(3);
		expect(screen.getByTestId("drawer")).toBeInTheDocument();
	});

	it("shows the other tab's content after focusing it", async () => {
		renderShell();

		act(() => useTabsStore.getState().focusTab("t2"));

		expect(await screen.findByText("variables body")).toBeInTheDocument();
		expect(screen.queryByText("Couldn't render the tab")).not.toBeInTheDocument();
	});

	it("clears the crash when the singleton inbox tab is retargeted in place", async () => {
		useTabsStore.setState({ activeTabId: "t3" });
		renderShell();
		expect(await screen.findByText("inbox exploded")).toBeInTheDocument();
		inbox.armed = false;

		// The Services drawer opens the one inbox tab on another inbox: same tab id, new entity.
		act(() => useTabsStore.getState().openTab({ type: "inbox", entityId: "inbox_b" }));

		expect(await screen.findByText("inbox body")).toBeInTheDocument();
		expect(useTabsStore.getState().activeTabId).toBe("t3");
	});

	it("offers Reload app, as a lazy chunk that failed to load rejects again on every retry", () => {
		renderShell();

		const panel = screen.getByRole("tabpanel");
		expect(within(panel).getByRole("button", { name: "Reload app" })).toBeInTheDocument();
	});
});
