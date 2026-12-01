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

import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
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
	log = vi.fn();
	vi.stubGlobal("electronAPI", { log });
	// React reports the thrown render to the console; the case asserts on the boundary instead.
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	Reflect.deleteProperty(navigator, "clipboard");
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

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

		expect(await screen.findByRole("button", { name: "Copied" })).toBeDisabled();
		expect(writeText).toHaveBeenCalledWith(expect.stringContaining("tool fields exploded"));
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

	it("shows the message in the inline strip, one truncating line that cannot widen it", () => {
		render(
			<ErrorBoundary region="context bar section" variant="inline">
				<Bomb />
			</ErrorBoundary>
		);
		const message = screen.getByText("tool fields exploded");
		expect(message).toHaveClass("min-w-0", "truncate", "text-muted-foreground");
		expect(message.nextElementSibling).toBe(
			screen.getByRole("button", { name: "Copy error info" })
		);
	});

	it("shows the message once in the pane variant", () => {
		render(
			<ErrorBoundary region="console" variant="pane">
				<Bomb />
			</ErrorBoundary>
		);
		expect(screen.getAllByText("tool fields exploded")).toHaveLength(1);
	});

	it("hands a function fallback the error and a working reset", () => {
		render(
			<ErrorBoundary
				region="console"
				fallback={({ error, reset }) => (
					<button type="button" onClick={reset}>
						custom {error.message}
					</button>
				)}
			>
				<Bomb />
			</ErrorBoundary>
		);
		armed.current = false;

		fireEvent.click(screen.getByRole("button", { name: "custom tool fields exploded" }));

		expect(screen.getByText("child healthy")).toBeInTheDocument();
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
	it("writes cat boundary with the region as a field and the stack bounded", () => {
		render(
			<ErrorBoundary region="console">
				<Bomb />
			</ErrorBoundary>
		);

		expect(log).toHaveBeenCalledOnce();
		const record = log.mock.calls[0][0];
		expect(record).toMatchObject({
			level: "error",
			cat: "boundary",
			msg: "tool fields exploded",
			fields: { region: "console", action: "componentDidCatch" },
		});
		expect(record.fields.metadata.componentStack.length).toBeLessThanOrEqual(2000);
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
});
