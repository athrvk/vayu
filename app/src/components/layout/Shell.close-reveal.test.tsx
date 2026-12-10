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
 * the list the user was deleting from (#4278).
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Shell from "./Shell";
import { useTabsStore, useLayoutStore } from "@/stores";

// Every surface Shell can mount, stubbed - the strip is the one real thing
// here. Same list as Shell.chords.test.tsx, minus the TabStrip stub.
vi.mock("./Drawer", () => ({ Drawer: () => <div data-testid="drawer" /> }));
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
			<Shell />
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
});
