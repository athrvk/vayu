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
 * "Reset to defaults" confirms through the app's own dialog.
 *
 * It was the last `window.confirm` in the app. The native box ignores the theme,
 * the accent and the roundedness that this panel exists to configure, and blocks
 * the renderer thread while it is open - visibly wrong sitting on top of the
 * settings screen whose whole job is those three things.
 *
 * It could not use `DeleteConfirmDialog` before, because that hardcoded a red
 * "Delete" button. A reset is irreversible but destroys nothing, so it takes the
 * new `confirmLabel` and a non-destructive variant. The red button belongs to
 * Clear run history, which sits a few centimetres above it.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render as renderBare, screen, fireEvent, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { TooltipProvider } from "@/components/ui";
import { STORAGE_KEYS } from "@/constants/storage-keys";
import { resetSaveStoreForTests, useSaveStore } from "@/stores/save-store";
import GeneralPanel from "./GeneralPanel";

/**
 * The app mounts one `TooltipProvider` at its root (`main.tsx`), so a panel
 * rendered bare is in a state the app is never in - and since #1690 a gated
 * control inside one carries a real tooltip, which throws without it. Every
 * render in this file goes through the provider, the way the app does.
 */
function render(ui: ReactElement, options?: Parameters<typeof renderBare>[1]) {
	return renderBare(ui, { wrapper: TooltipProvider, ...options });
}

vi.mock("@/queries/runs", () => ({
	useRunsCountQuery: () => ({ data: 0 }),
	useInvalidateRuns: () => vi.fn(),
}));

vi.mock("@/services", () => ({
	apiService: { deleteRun: vi.fn() },
}));

// UpdatesCard and CookiesCard each talk to something outside this panel - the
// Electron updater bridge and the engine's cookie jar - and neither is the
// subject here. CookiesCard has its own tests.
vi.mock("./UpdatesCard", () => ({ UpdatesCard: () => null }));
vi.mock("./CookiesCard", () => ({ CookiesCard: () => null }));

let confirmSpy: ReturnType<typeof vi.spyOn>;

let order: string[];

beforeEach(() => {
	confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
	resetSaveStoreForTests();
	// Confirming Reset reloads the window; the stub records it against the draft's save (#4221).
	order = [];
	vi.stubGlobal("location", { ...window.location, reload: () => order.push("reload") });
});
afterEach(() => {
	confirmSpy.mockRestore();
	vi.unstubAllGlobals();
	resetSaveStoreForTests();
});

const openReset = () => fireEvent.click(screen.getByRole("button", { name: /reset to defaults/i }));

describe("Reset app settings", () => {
	it("never calls window.confirm", () => {
		render(<GeneralPanel />);
		openReset();
		expect(confirmSpy).not.toHaveBeenCalled();
	});

	it("opens the in-app dialog instead", () => {
		render(<GeneralPanel />);
		openReset();
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		expect(screen.getByText(/Reset app settings\?/i)).toBeInTheDocument();
	});

	it("labels the action Reset, not Delete", () => {
		// The whole reason `confirmLabel` exists. "Delete" would name the wrong
		// operation, on a panel that also offers a real deletion.
		render(<GeneralPanel />);
		openReset();
		expect(screen.getByRole("button", { name: "Reset" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
	});

	it("focuses Cancel, so a reflexive Enter does not reset", () => {
		render(<GeneralPanel />);
		openReset();
		expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
	});

	it("closes on Cancel without resetting", () => {
		render(<GeneralPanel />);
		openReset();
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});
});

/**
 * Reset reloads the window, which would drop a collection's unsaved draft; it saves first and asks
 * when the save did not land (#4221).
 */
describe("Reset app settings and a pending edit", () => {
	const registerDraft = (save: () => Promise<void>) =>
		useSaveStore.getState().registerContext({
			id: "collection-1",
			name: "Collection",
			hasPendingChanges: true,
			save: async () => {
				order.push("save");
				await save();
			},
		});

	it("saves the draft before the window reloads", async () => {
		registerDraft(() => Promise.resolve());
		render(<GeneralPanel />);
		openReset();

		fireEvent.click(screen.getByRole("button", { name: "Reset" }));

		await waitFor(() => expect(order).toEqual(["save", "reload"]));
	});

	it("asks before reloading over a save that failed, and keeps the settings on Keep working", async () => {
		const confirmReload = vi.fn(() => Promise.resolve(false));
		vi.stubGlobal("electronAPI", {
			confirmReload,
			getAppPaths: () => new Promise(() => {}),
			getLoginItem: () => new Promise(() => {}),
			setLoginItem: () => Promise.resolve(),
		});
		vi.spyOn(console, "error").mockImplementation(() => {});
		localStorage.setItem(STORAGE_KEYS.CLIENT_SETTINGS, "{}");
		registerDraft(() => Promise.reject(new Error("engine down")));
		render(<GeneralPanel />);
		openReset();

		fireEvent.click(screen.getByRole("button", { name: "Reset" }));

		await waitFor(() => expect(confirmReload).toHaveBeenCalledOnce());
		// The refusal is the promise `confirmReload` returned; let what waits on it run.
		await act(async () => {
			await confirmReload.mock.results[0].value;
		});
		expect(order).toEqual(["save"]);
		expect(localStorage.getItem(STORAGE_KEYS.CLIENT_SETTINGS)).toBe("{}");
	});

	it("shows Reset to defaults working while the question is open, and gives it back on Keep working", async () => {
		let answer!: (proceed: boolean) => void;
		const confirmReload = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
		vi.stubGlobal("electronAPI", {
			confirmReload,
			getAppPaths: () => new Promise(() => {}),
			getLoginItem: () => new Promise(() => {}),
			setLoginItem: () => Promise.resolve(),
		});
		vi.spyOn(console, "error").mockImplementation(() => {});
		registerDraft(() => Promise.reject(new Error("engine down")));
		render(<GeneralPanel />);
		const resetButton = screen.getByRole("button", { name: /reset to defaults/i });
		openReset();

		fireEvent.click(screen.getByRole("button", { name: "Reset" }));
		await waitFor(() => expect(confirmReload).toHaveBeenCalledOnce());
		expect(resetButton).toHaveAttribute("aria-disabled", "true");

		await act(async () => answer(false));
		await waitFor(() => expect(resetButton).not.toHaveAttribute("aria-disabled"));
	});
});

/**
 * The copy has to name everything `resetAll` clears.
 *
 * It used to say "appearance, editor and dashboard preferences", but the reset
 * removes `STORAGE_KEYS.CLIENT_SETTINGS` wholesale - so notification
 * preferences, the auto-save setting and the load-test ceilings went with it,
 * unannounced. Undersold scope on an irreversible action is the defect; a
 * partial reset would be its own surprise, so the text is what moved.
 *
 * Each term below is checked against both the card and the confirm dialog,
 * because a user can read either one before committing.
 */
describe("Reset app settings copy", () => {
	const CLEARED = [
		"appearance",
		"editor",
		"dashboard",
		"notifications",
		"auto-save",
		"start at login",
		"load-test limits",
	];

	const text = (el: Element | null) => el?.textContent?.toLowerCase() ?? "";

	it("the card names every category the reset clears", () => {
		render(<GeneralPanel />);
		const card = screen.getByText(/^Reset app settings$/).closest("div[data-slot='card']");
		const copy = text(card);
		expect(copy.length).toBeGreaterThan(0);
		for (const term of CLEARED) expect(copy).toContain(term);
	});

	it("the confirm dialog names them too, and says the app reloads", () => {
		render(<GeneralPanel />);
		openReset();
		const copy = text(screen.getByRole("dialog"));
		expect(copy.length).toBeGreaterThan(0);
		for (const term of CLEARED) expect(copy).toContain(term);
		// `resetAll` ends in window.location.reload(); losing the tab you are on
		// is worth stating before the click, not after.
		expect(copy).toContain("reloads");
	});

	it("still promises what the reset does not touch", () => {
		render(<GeneralPanel />);
		openReset();
		const copy = text(screen.getByRole("dialog"));
		// SETTINGS_STORAGE_KEYS holds no workspace or engine-side key, so these
		// three survive - the reassurance is load-bearing, not filler.
		for (const kept of ["collections", "requests", "run history"]) {
			expect(copy).toContain(kept);
		}
	});
});
