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
 * A render error in the drawer's view is caught at the view: the drawer's frame stays mounted, and
 * switching the view shows the other view, not the crash.
 *
 * Mutation check: remove the `ErrorBoundary` around the views and the first case fails with the
 * uncaught render error.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { Drawer } from "./Drawer";
import { useLayoutStore } from "@/stores";

vi.mock("@/modules/collections/CollectionTree", () => ({
	default: () => {
		throw new Error("tree exploded");
	},
}));
vi.mock("@/modules/history/sidebar/HistoryList", () => ({ default: () => <p>history body</p> }));
vi.mock("@/modules/variables/sidebar/VariablesCategoryTree", () => ({ default: () => null }));
vi.mock("@/modules/settings/sidebar/SettingsCategoryTree", () => ({ default: () => null }));
vi.mock("@/modules/services", () => ({ ServicesPanel: () => null }));
vi.mock("@/modules/trash", () => ({ TrashList: () => null }));

beforeEach(() => {
	// React reports the thrown render to the console; the cases assert on the boundary instead.
	vi.spyOn(console, "error").mockImplementation(() => {});
	useLayoutStore.setState({ drawerOpen: true, drawerView: "collections", drawerWidth: 300 });
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("the drawer's view boundary", () => {
	it("shows the crash in the view and keeps the drawer's frame", () => {
		render(<Drawer />);

		const frame = screen.getByRole("complementary", { name: "Collections sidebar" });
		expect(frame).toHaveTextContent("Couldn't render the collections sidebar");
		expect(frame).toHaveTextContent("tree exploded");
		expect(screen.getByRole("separator")).toBeInTheDocument();
	});

	it("shows the other view after the view switches", () => {
		render(<Drawer />);

		act(() => useLayoutStore.getState().setDrawerView("history"));

		expect(screen.getByText("history body")).toBeInTheDocument();
		expect(screen.queryByText(/Couldn't render/)).not.toBeInTheDocument();
	});
});
