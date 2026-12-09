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
 * A panel boundary shows the failure where it happened, leaves what is outside it mounted, and
 * clears on its own reset action or a changed `resetKey`. The window-level fallback of the root
 * mount (no `region`) is unchanged.
 */

import { createRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { resetSaveStoreForTests, useSaveStore } from "@/stores/save-store";
import { ErrorBoundary } from "./ErrorBoundary";

/** Throws until `armed.current` is false, so a reset can be shown to re-render the child. */
const armed = { current: true };

function Bomb({ message = "tool fields exploded" }: { message?: string }) {
	if (armed.current) throw new Error(message);
	return <p>child healthy</p>;
}

function Counter() {
	const [count, setCount] = useState(0);
	return (
		<button type="button" onClick={() => setCount((n) => n + 1)}>
			count {count}
		</button>
	);
}

let log: ReturnType<typeof vi.fn>;

beforeEach(() => {
	armed.current = true;
	resetSaveStoreForTests();
	log = vi.fn();
	vi.stubGlobal("electronAPI", { log });
	// React reports the thrown render to the console; the case asserts on the boundary instead.
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	resetSaveStoreForTests();
	vi.useRealTimers();
	Reflect.deleteProperty(navigator, "clipboard");
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/**
 * A dirty collection draft in the save registry, and a `location.reload` that records its order
 * against that draft's save (#4221). Returns the record.
 */
function stubReloadWithDirtyContext(save?: () => Promise<void>): string[] {
	const order: string[] = [];
	vi.stubGlobal("location", { ...window.location, reload: () => order.push("reload") });
	useSaveStore.getState().registerContext({
		id: "collection-1",
		name: "Collection",
		hasPendingChanges: true,
		save: async () => {
			order.push("save");
			await save?.();
		},
	});
	return order;
}

describe("ErrorBoundary as a panel boundary", () => {
	it("shows the message in place and keeps a sibling outside it mounted with its state", () => {
		function Harness() {
			return (
				<>
					<Counter />
					<ErrorBoundary region="console">
						<Bomb />
					</ErrorBoundary>
				</>
			);
		}
		render(<Harness />);
		expect(screen.getByText("Couldn't render the console")).toBeInTheDocument();
		expect(screen.getByText("tool fields exploded")).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "count 0" }));
		expect(screen.getByRole("button", { name: "count 1" })).toBeInTheDocument();
	});

	it("does not show the window-sized screen", () => {
		render(
			<ErrorBoundary region="console">
				<Bomb />
			</ErrorBoundary>
		);
		expect(screen.queryByRole("button", { name: "Reload app" })).not.toBeInTheDocument();
	});

	it("remounts the child from the reset action, and only the child", () => {
		render(
			<>
				<Counter />
				<ErrorBoundary region="console">
					<Bomb />
				</ErrorBoundary>
			</>
		);
		fireEvent.click(screen.getByRole("button", { name: "count 0" }));
		armed.current = false;

		fireEvent.click(screen.getByRole("button", { name: "Try again" }));

		expect(screen.getByText("child healthy")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "count 1" })).toBeInTheDocument();
	});

	it("clears a held error when resetKey changes, with no button press", () => {
		const { rerender } = render(
			<ErrorBoundary region="console" resetKey="a">
				<Bomb />
			</ErrorBoundary>
		);
		expect(screen.getByText("tool fields exploded")).toBeInTheDocument();
		armed.current = false;

		rerender(
			<ErrorBoundary region="console" resetKey="b">
				<Bomb />
			</ErrorBoundary>
		);

		expect(screen.getByText("child healthy")).toBeInTheDocument();
	});

	it("keeps the error while resetKey is unchanged", () => {
		const { rerender } = render(
			<ErrorBoundary region="console" resetKey="a">
				<Bomb />
			</ErrorBoundary>
		);
		armed.current = false;

		rerender(
			<ErrorBoundary region="console" resetKey="a">
				<Bomb />
			</ErrorBoundary>
		);

		expect(screen.getByText("Couldn't render the console")).toBeInTheDocument();
	});

	it("does not retry when the key changes in the same render that throws", () => {
		const { rerender } = render(
			<ErrorBoundary region="console" resetKey="a">
				<p>fine</p>
			</ErrorBoundary>
		);

		rerender(
			<ErrorBoundary region="console" resetKey="b">
				<Bomb />
			</ErrorBoundary>
		);

		expect(log).toHaveBeenCalledTimes(1);
		expect(screen.getByText("Couldn't render the console")).toBeInTheDocument();
	});

	it("copies the report from the action slot", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		render(
			<ErrorBoundary region="console">
				<Bomb />
			</ErrorBoundary>
		);

		fireEvent.click(screen.getByRole("button", { name: "Copy error info" }));

		const copied = await screen.findByRole("button", { name: "Copied" });
		expect(copied).toHaveAttribute("aria-disabled", "true");
		expect(writeText).toHaveBeenCalledWith(expect.stringContaining("tool fields exploded"));
	});

	// Copy error info sits on every fallback, in three places: the panel's action slot, the inline
	// strip's link and the window's card. Each keeps focus while "Copied" shows (#4226), and a
	// second press while it shows copies nothing.
	describe.each([
		["panel", { region: "console" }],
		["inline strip", { region: "context bar section", variant: "inline" as const }],
		["window", {}],
	])("the %s fallback's copy button while Copied shows", (_name, props) => {
		it("is aria-disabled, not disabled, and a second press copies nothing", async () => {
			vi.useFakeTimers();
			const writeText = vi.fn().mockResolvedValue(undefined);
			Object.defineProperty(navigator, "clipboard", {
				value: { writeText },
				configurable: true,
			});
			render(
				<ErrorBoundary {...props}>
					<Bomb />
				</ErrorBoundary>
			);

			await act(async () => {
				fireEvent.click(screen.getByRole("button", { name: "Copy error info" }));
			});
			const copied = screen.getByRole("button", { name: "Copied" });
			expect(copied).toHaveAttribute("aria-disabled", "true");
			expect(copied).not.toBeDisabled();
			expect(copied.tabIndex).toBe(0);

			await act(async () => {
				fireEvent.click(copied);
			});
			expect(writeText).toHaveBeenCalledTimes(1);

			await act(async () => {
				await vi.runAllTimersAsync();
			});
			const idle = screen.getByRole("button", { name: "Copy error info" });
			expect(idle).not.toHaveAttribute("aria-disabled");
		});
	});

	it("copies nothing on a second call while Copied shows, whatever drove it (#4226)", async () => {
		vi.useFakeTimers();
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		const boundary = createRef<ErrorBoundary>();
		render(
			<ErrorBoundary region="console" ref={boundary}>
				<Bomb />
			</ErrorBoundary>
		);

		await act(async () => {
			await boundary.current!.handleCopyError();
		});
		await act(async () => {
			await boundary.current!.handleCopyError();
		});

		expect(writeText).toHaveBeenCalledTimes(1);
	});

	it("leaves no timer behind when it unmounts while the copied label shows", async () => {
		vi.useFakeTimers();
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText: vi.fn().mockResolvedValue(undefined) },
			configurable: true,
		});
		const { unmount } = render(
			<ErrorBoundary region="console">
				<Bomb />
			</ErrorBoundary>
		);
		const before = vi.getTimerCount();

		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Copy error info" }));
		});
		expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
		expect(vi.getTimerCount()).toBe(before + 1);

		unmount();
		expect(vi.getTimerCount()).toBe(before);
	});

	it("renders the inline variant as a strip with the same actions", () => {
		render(
			<ErrorBoundary region="context bar section" variant="inline">
				<Bomb />
			</ErrorBoundary>
		);
		expect(screen.getByText("Couldn't render the context bar section")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Copy error info" })).toBeInTheDocument();
	});

	it("puts the inline message on a line of its own, broken and clamped so it cannot widen the strip", () => {
		render(
			<ErrorBoundary region="context bar section" variant="inline">
				<Bomb />
			</ErrorBoundary>
		);
		const message = screen.getByText("tool fields exploded");
		expect(message).toHaveClass("break-words", "line-clamp-4", "text-muted-foreground");
		expect(message).not.toContainElement(screen.getByRole("button", { name: "Try again" }));
		// The title and the buttons are one wrapping row, beside which the message never sits.
		const row = screen.getByText("Couldn't render the context bar section").parentElement;
		expect(row).toHaveClass("flex-wrap");
		expect(row).toContainElement(screen.getByRole("button", { name: "Copy error info" }));
		expect(row).not.toContainElement(message);
	});

	it("shows the message once in the pane variant", () => {
		render(
			<ErrorBoundary region="console" variant="pane">
				<Bomb />
			</ErrorBoundary>
		);
		expect(screen.getAllByText("tool fields exploded")).toHaveLength(1);
	});

	it("offers Reload app on a reloadable pane, and reloads the window", async () => {
		const reload = vi.fn();
		vi.stubGlobal("location", { ...window.location, reload });
		render(
			<ErrorBoundary region="tab" reloadable>
				<Bomb />
			</ErrorBoundary>
		);

		fireEvent.click(screen.getByRole("button", { name: "Reload app" }));

		await waitFor(() => expect(reload).toHaveBeenCalledOnce());
	});

	it("saves a dirty context before Reload app reloads the pane's window", async () => {
		const order = stubReloadWithDirtyContext();
		render(
			<ErrorBoundary region="tab" reloadable>
				<Bomb />
			</ErrorBoundary>
		);

		fireEvent.click(screen.getByRole("button", { name: "Reload app" }));

		await waitFor(() => expect(order).toEqual(["save", "reload"]));
	});

	it("shows Reload app working while the question is open, and gives it back on Keep working", async () => {
		let answer!: (proceed: boolean) => void;
		const confirmReload = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
		vi.stubGlobal("electronAPI", { log, confirmReload });
		stubReloadWithDirtyContext(() => Promise.reject(new Error("engine down")));
		render(
			<ErrorBoundary region="tab" reloadable>
				<Bomb />
			</ErrorBoundary>
		);
		const button = screen.getByRole("button", { name: "Reload app" });

		fireEvent.click(button);
		await waitFor(() => expect(confirmReload).toHaveBeenCalledOnce());
		expect(button).toHaveAttribute("aria-disabled", "true");

		fireEvent.click(button);
		expect(confirmReload).toHaveBeenCalledOnce();

		await act(async () => answer(false));
		await waitFor(() => expect(button).not.toHaveAttribute("aria-disabled"));
	});

	it("offers no Reload app on a pane that is not reloadable", () => {
		render(
			<ErrorBoundary region="console">
				<Bomb />
			</ErrorBoundary>
		);
		expect(screen.queryByRole("button", { name: "Reload app" })).not.toBeInTheDocument();
	});

	it("adds no element around healthy children", () => {
		const { container } = render(
			<ErrorBoundary region="console">
				<p>child healthy</p>
			</ErrorBoundary>
		);
		expect(container.innerHTML).toBe("<p>child healthy</p>");
	});
});

describe("ErrorBoundary logging", () => {
	it("writes cat boundary with the region as a field", () => {
		render(
			<ErrorBoundary region="console">
				<Bomb />
			</ErrorBoundary>
		);

		expect(log).toHaveBeenCalledOnce();
		expect(log.mock.calls[0][0]).toMatchObject({
			level: "error",
			cat: "boundary",
			msg: "tool fields exploded",
			fields: { region: "console", action: "componentDidCatch" },
		});
	});

	it("cuts the component stack at 2000 characters, so the record stays under the field cap", () => {
		// A throw this deep carries a component stack of several thousand characters.
		const DEPTH = 200;
		function Nest({ depth }: { depth: number }) {
			return depth === 0 ? <Bomb /> : <Nest depth={depth - 1} />;
		}
		let rawStack = "";
		render(
			<ErrorBoundary
				region="console"
				onError={(_error, info) => {
					rawStack = info.componentStack ?? "";
				}}
			>
				<Nest depth={DEPTH} />
			</ErrorBoundary>
		);

		const logged = log.mock.calls[0][0].fields.metadata.componentStack;
		expect(rawStack.length).toBeGreaterThan(2000);
		expect(logged).toBe(rawStack.slice(0, 2000));
	});

	it("logs the root boundary as cat boundary, with no region field", () => {
		render(
			<ErrorBoundary>
				<Bomb />
			</ErrorBoundary>
		);

		const record = log.mock.calls[0][0];
		expect(record.cat).toBe("boundary");
		expect(record.fields).not.toHaveProperty("region");
	});

	it("calls onError with the error", () => {
		const onError = vi.fn();
		render(
			<ErrorBoundary region="console" onError={onError}>
				<Bomb />
			</ErrorBoundary>
		);
		expect(onError).toHaveBeenCalledWith(
			expect.objectContaining({ message: "tool fields exploded" }),
			expect.objectContaining({ componentStack: expect.any(String) })
		);
	});
});

describe("ErrorBoundary without a region", () => {
	it("keeps the window-level fallback with its reload action", () => {
		render(
			<ErrorBoundary>
				<Bomb />
			</ErrorBoundary>
		);
		expect(screen.getByRole("heading", { name: "Couldn't render this view" })).toBeVisible();
		expect(screen.getByRole("button", { name: "Reload app" })).toBeInTheDocument();
	});

	it("saves a dirty context before Reload app reloads from the window-sized fallback", async () => {
		const order = stubReloadWithDirtyContext();
		render(
			<ErrorBoundary>
				<Bomb />
			</ErrorBoundary>
		);

		fireEvent.click(screen.getByRole("button", { name: "Reload app" }));

		await waitFor(() => expect(order).toEqual(["save", "reload"]));
	});

	it("keeps the window when the edit did not save and the user keeps working", async () => {
		const order = stubReloadWithDirtyContext(() => Promise.reject(new Error("engine down")));
		const confirmReload = vi.fn(() => Promise.resolve(false));
		vi.stubGlobal("electronAPI", { log, confirmReload });
		render(
			<ErrorBoundary>
				<Bomb />
			</ErrorBoundary>
		);

		fireEvent.click(screen.getByRole("button", { name: "Reload app" }));

		await waitFor(() => expect(confirmReload).toHaveBeenCalledOnce());
		// The refusal is the promise `confirmReload` returned; let what waits on it run.
		await act(async () => {
			await confirmReload.mock.results[0].value;
		});
		expect(order).toEqual(["save"]);
	});
});
