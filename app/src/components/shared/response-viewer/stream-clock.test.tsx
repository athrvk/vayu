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
 * An open stream's status bar counts up (#3775).
 *
 * A stream's `time` is held at 0 until its run settles, so the bar read "0 ms"
 * for as long as tokens were arriving. The clock is the one number on the bar
 * that is true while the stream is open, and it gives way to `time` when the
 * stream ends - both halves are asserted, since a clock that outlived the
 * stream would contradict the figure the finished run stored.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import { render } from "@/test/render-with-tooltips";
import { TIMING } from "@/config/timing";
import { formatBytes } from "@/lib/format-number";
import { ResponseStatusBar } from "./ResponseStatusBar";

const SENT_AT = 1_700_000_000_000;

describe("the status bar's time while a stream is open", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(SENT_AT);
	});
	afterEach(() => vi.useRealTimers());

	it("counts up from the moment the stream started", () => {
		render(
			<ResponseStatusBar
				status={200}
				statusText="OK"
				time={0}
				streaming={{ events: 0, sentAt: SENT_AT - 250 }}
			/>
		);
		// Mutation check: draw `time` while streaming (drop the `ElapsedClock`
		// branch) and the bar reads "0 ms" for the whole stream.
		expect(screen.getByText("250 ms")).toBeTruthy();
		expect(screen.queryByText("0 ms")).toBeNull();

		act(() => {
			vi.advanceTimersByTime(TIMING.STREAM_CLOCK_TICK_MS * 12);
		});
		expect(screen.getByText("1.45 s")).toBeTruthy();
	});

	it("moves on its own, without a new prop", () => {
		render(
			<ResponseStatusBar status={200} time={0} streaming={{ events: 3, sentAt: SENT_AT }} />
		);
		expect(screen.getByText("0 ms")).toBeTruthy();

		// Mutation check: drop the interval in `ElapsedClock` and this stays "0 ms".
		act(() => {
			vi.advanceTimersByTime(TIMING.STREAM_CLOCK_TICK_MS * 3);
		});
		expect(screen.getByText("300 ms")).toBeTruthy();
	});

	it("counts from the press when it is known, not from the transfer's start (#4007)", () => {
		// A script that ran 3 s: the press is 3.25 s back, the transfer 250 ms back.
		render(
			<ResponseStatusBar
				status={200}
				time={0}
				streaming={{ events: 0, sentAt: SENT_AT - 250, pressedAt: SENT_AT - 3250 }}
			/>
		);

		// Mutation check: read `streaming.sentAt` alone (drop `pressedAt` from the
		// clock's zero) and this is "250 ms".
		expect(screen.getByText("3.25 s")).toBeTruthy();
		expect(screen.queryByText("250 ms")).toBeNull();

		act(() => {
			vi.advanceTimersByTime(TIMING.STREAM_CLOCK_TICK_MS * 5);
		});
		expect(screen.getByText("3.75 s")).toBeTruthy();
	});

	it("gives way to the run's own time once the stream has ended", () => {
		const { rerender } = render(
			<ResponseStatusBar
				status={200}
				time={0}
				streaming={{ events: 3, sentAt: SENT_AT - 5000 }}
			/>
		);
		expect(screen.getByText("5.00 s")).toBeTruthy();

		rerender(<ResponseStatusBar status={200} time={4210} />);
		expect(screen.getByText("4.21 s")).toBeTruthy();
		expect(screen.queryByText("5.00 s")).toBeNull();

		// Nothing left ticking once the clock is gone.
		expect(vi.getTimerCount()).toBe(0);
	});

	it("shows `time` for a stream whose start is not known", () => {
		render(<ResponseStatusBar status={200} time={37} streaming={{ events: 1 }} />);

		expect(screen.getByText("37 ms")).toBeTruthy();
	});
});

/**
 * A buffered Send in flight over the exchange (#4230). The dim is a parent's opacity when it sits
 * on the root, and a child cannot lift it, so the bar dims its own groups and leaves the clock out.
 */
describe("the status bar's trailing slot while a Send is in flight", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(SENT_AT);
	});
	afterEach(() => vi.useRealTimers());

	const dimmed = (el: HTMLElement) => el.closest(".opacity-60") !== null;
	const props = {
		status: 200,
		statusText: "OK",
		time: 1200,
		size: 2048,
		receivedAt: new Date(SENT_AT - 60_000).toISOString(),
	};

	it("counts from the press, at full opacity, in place of the age chip", () => {
		const { container } = render(<ResponseStatusBar {...props} sendingFrom={SENT_AT - 3200} />);

		// Mutation check: put the dim back on the root (apply it to the outer div) and the
		// clock sits under it.
		const clock = screen.getByText(/^Sending… /);
		expect(clock.textContent).toBe("Sending… 3.20 s");
		expect(dimmed(clock)).toBe(false);
		expect(container.querySelector("time")).toBeNull();

		act(() => {
			vi.advanceTimersByTime(TIMING.STREAM_CLOCK_TICK_MS * 5);
		});
		expect(clock.textContent).toBe("Sending… 3.70 s");
	});

	it("dims the previous exchange's status, time and size, and nothing else", () => {
		const { container } = render(<ResponseStatusBar {...props} sendingFrom={SENT_AT} />);

		expect(dimmed(screen.getByText(/200/))).toBe(true);
		expect(dimmed(screen.getByText("1.20 s"))).toBe(true);
		expect(dimmed(screen.getByText(formatBytes(2048)))).toBe(true);
		expect((container.firstElementChild as HTMLElement).className).not.toContain("opacity-60");
	});

	it("is not a live region", () => {
		const { container } = render(<ResponseStatusBar {...props} sendingFrom={SENT_AT} />);

		expect(container.querySelector("[aria-live], [role=status], [role=alert]")).toBeNull();
	});

	it("draws one clock when a stream is open as well", () => {
		render(
			<ResponseStatusBar
				{...props}
				streaming={{ events: 0, pressedAt: SENT_AT - 2000 }}
				sendingFrom={SENT_AT - 9000}
			/>
		);

		expect(screen.queryByText(/^Sending… /)).toBeNull();
		expect(screen.getByText("2.00 s")).toBeTruthy();
		expect(screen.queryByText("9.00 s")).toBeNull();
	});

	it("without the press, draws the age chip and leaves the dim to `className`", () => {
		const { container } = render(<ResponseStatusBar {...props} className="opacity-60" />);

		expect(screen.queryByText(/^Sending… /)).toBeNull();
		expect(container.querySelector("time")).not.toBeNull();
		expect((container.firstElementChild as HTMLElement).className).toContain("opacity-60");
	});
});
