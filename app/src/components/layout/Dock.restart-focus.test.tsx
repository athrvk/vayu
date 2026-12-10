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
 * Where focus goes when the Dock's restart button is removed by its own press (#4226).
 *
 * The button is `aria-disabled` while the restart runs (`Dock.restart-status.test.tsx`), so the
 * press keeps focus; then the restart clears what put the button there (the pending flag, the start
 * failure, the crash) and the button is removed. A removal is something jsdom models, so these cases
 * read `document.activeElement`, which falls to `<body>` without the hand-off
 * (`useEngineStatusFocusHandOff`): it must be the engine status indicator beside the button.
 *
 * Mutation-check: drop the `ref={watchFocus}` from the button (or the hook's layout effect) and each
 * hand-off case fails with focus on `<body>`. The two status-walk cases hold the focused node and
 * follow it through `starting` and `connected`: a second element type for the indicator (a bare
 * span while starting) fails both with focus on `<body>`, one step after the hand-off.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

const getHealth = vi.fn();
vi.mock("@/services/api", () => ({ apiService: { getHealth: () => getHealth() } }));

// The restart's settle wait is a real timer the hand-off does not depend on.
vi.mock("@/config/timing", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/config/timing")>();
	return { ...actual, TIMING: { ...actual.TIMING, ENGINE_RESTART_WAIT_MS: 0 } };
});

import { render, screen, cleanup, fireEvent, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui";
import { Dock } from "./Dock";
import { useEngineLifecycle } from "@/hooks/useEngineLifecycle";
import { useEngineStore } from "@/stores";
import type { EngineLifecyclePayload } from "@/types/electron";

vi.stubGlobal("__VAYU_VERSION__", "0.0.0-test");

const restartEngine = vi.fn();
let lifecycleListener: ((lifecycle: EngineLifecyclePayload) => void) | null = null;

/** The sidecar's lifecycle push, as `App` mounts it. */
function Lifecycle() {
	useEngineLifecycle();
	return null;
}

function renderDock() {
	return render(
		<QueryClientProvider client={new QueryClient()}>
			<TooltipProvider>
				<Lifecycle />
				<Dock />
			</TooltipProvider>
		</QueryClientProvider>
	);
}

/** The status indicator, by the three words it can say. */
const STATUS_WORDS = /^(Starting…|Engine connected|Engine disconnected)$/;

function expectFocusOnStatusIndicator(): Element | null {
	const focused = document.activeElement;
	expect(focused).not.toBe(document.body);
	expect(focused).toHaveTextContent(STATUS_WORDS);
	return focused;
}

/** The poll's verdict, which the store takes from `queries/health.ts`. */
function pollSays(status: "starting" | "connected") {
	act(() => useEngineStore.getState().setEngineStatus(status));
}

/** Focus the button the way Tab does, then press it. */
function focusAndPress(button: HTMLElement) {
	button.focus();
	expect(document.activeElement).toBe(button);
	fireEvent.click(button);
}

beforeEach(() => {
	cleanup();
	vi.clearAllMocks();
	getHealth.mockResolvedValue({ status: "ok", version: "1.0.0", workers: 8 });
	useEngineStore.setState({
		engineStatus: "connected",
		engineError: null,
		engineStartWindow: null,
		engineCrash: null,
		engineStartFailure: null,
		pendingRestart: false,
		engineRestarting: false,
		restartRequiredKeys: [],
	});
	lifecycleListener = null;
	(window as unknown as { electronAPI: unknown }).electronAPI = {
		restartEngine,
		getEngineLifecycle: () => Promise.resolve({ kind: "ready" }),
		onEngineLifecycle: (listener: (lifecycle: EngineLifecyclePayload) => void) => {
			lifecycleListener = listener;
			return () => undefined;
		},
	};
});

describe("the Dock's restart button leaving the strip with focus on it (#4226)", () => {
	it("hands focus to the engine status when Restart pending clears", async () => {
		restartEngine.mockResolvedValue({ success: true });
		useEngineStore.getState().addRestartRequiredKey("dbCacheSize");
		renderDock();

		focusAndPress(screen.getByRole("button", { name: /Restart pending/i }));

		await waitFor(() => expect(screen.queryByRole("button", { name: /Restart/i })).toBeNull());
		expectFocusOnStatusIndicator();
	});

	it("hands focus to the engine status when Retry's start failure clears", async () => {
		// Held: the start failure clears before the restart is asked for, so the button is gone
		// while the restart still runs.
		restartEngine.mockReturnValue(new Promise(() => {}));
		useEngineStore.getState().setEngineStartFailure("Every engine port is in use.");
		renderDock();

		focusAndPress(screen.getByRole("button", { name: "Retry" }));

		await waitFor(() => expect(screen.queryByRole("button", { name: /Retry/i })).toBeNull());
		expect(restartEngine).toHaveBeenCalledTimes(1);
		expectFocusOnStatusIndicator();
	});

	it("hands focus to the engine status when the crash Restart answers clears", async () => {
		restartEngine.mockReturnValue(new Promise(() => {}));
		renderDock();
		await waitFor(() => expect(lifecycleListener).not.toBeNull());
		act(() =>
			lifecycleListener?.({
				kind: "crashed",
				code: null,
				signal: "SIGKILL",
				stderrTail: [],
				error: null,
			})
		);

		focusAndPress(await screen.findByRole("button", { name: "Restart" }));
		await waitFor(() => expect(restartEngine).toHaveBeenCalledTimes(1));
		act(() => lifecycleListener?.({ kind: "ready" }));

		await waitFor(() => expect(screen.queryByRole("button", { name: /Restart/i })).toBeNull());
		expectFocusOnStatusIndicator();
	});

	it("keeps focus on one status node through every status the restart walks (#4226)", async () => {
		restartEngine.mockReturnValue(new Promise(() => {}));
		// The state the app draws: `adoptEngineStartFailure` forces `unreachable` beside a failure.
		useEngineStore.setState({ engineStatus: "unreachable", engineError: "Connection refused" });
		useEngineStore.getState().setEngineStartFailure("Every engine port is in use.");
		renderDock();

		focusAndPress(screen.getByRole("button", { name: "Retry" }));
		await waitFor(() => expect(screen.queryByRole("button", { name: /Retry/i })).toBeNull());
		const indicator = expectFocusOnStatusIndicator();

		pollSays("starting");
		expect(document.activeElement).toBe(indicator);
		pollSays("connected");
		expect(document.activeElement).toBe(indicator);
		expect(indicator).toHaveTextContent("Engine connected");
	});

	it("keeps focus on one status node when the crash Restart's ready beats the poll (#4226)", async () => {
		restartEngine.mockReturnValue(new Promise(() => {}));
		renderDock();
		await waitFor(() => expect(lifecycleListener).not.toBeNull());
		act(() =>
			lifecycleListener?.({
				kind: "crashed",
				code: null,
				signal: "SIGKILL",
				stderrTail: [],
				error: null,
			})
		);

		focusAndPress(await screen.findByRole("button", { name: "Restart" }));
		await waitFor(() => expect(restartEngine).toHaveBeenCalledTimes(1));
		pollSays("starting");
		act(() => lifecycleListener?.({ kind: "ready" }));
		await waitFor(() => expect(screen.queryByRole("button", { name: /Restart/i })).toBeNull());
		const indicator = expectFocusOnStatusIndicator();
		expect(indicator).toHaveTextContent("Starting…");

		pollSays("connected");
		expect(document.activeElement).toBe(indicator);
		expect(indicator).toHaveTextContent("Engine connected");
	});

	it("names the status in every state and offers a tab stop only with something to read", () => {
		renderDock();
		const status = screen.getByRole("status", { name: "Engine connected" });
		expect(status).toHaveAttribute("tabindex", "0");

		pollSays("starting");
		const starting = screen.getByRole("status", { name: "Starting…" });
		expect(starting).toBe(status);
		expect(starting).toHaveAttribute("tabindex", "-1");
	});

	it("leaves focus alone when the removed button did not hold it", async () => {
		restartEngine.mockResolvedValue({ success: true });
		useEngineStore.getState().addRestartRequiredKey("dbCacheSize");
		renderDock();
		const pending = screen.getByRole("button", { name: /Restart pending/i });
		fireEvent.click(pending);

		await waitFor(() => expect(screen.queryByRole("button", { name: /Restart/i })).toBeNull());
		expect(document.activeElement).toBe(document.body);
	});
});
