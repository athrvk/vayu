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
 * `LiveRegion` speaks a repeat and never remounts (#4186). A screen reader announces a region
 * when its content changes and ignores one inserted with its content, so both halves are
 * asserted: the region element is the same node across announcements, and the second of two
 * identical messages still mutates it.
 *
 * Mutation checks: drop `key={seq}` from the span and the mutation test fails (no second
 * mutation); move the key to the outer `div` and the identity assertion fails.
 */

import { useState } from "react";
import { describe, it, expect, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useAnnouncement } from "@/hooks/useAnnouncement";
import { LiveRegion } from "./live-region";

afterEach(cleanup);

function Speaker({ words = "Event stream on." }: { words?: string }) {
	const { announcement, announce } = useAnnouncement();
	return (
		<>
			<button onClick={() => announce(words)}>say</button>
			<LiveRegion {...announcement} />
		</>
	);
}

function recordMutations(target: Node) {
	const records: MutationRecord[] = [];
	const observer = new MutationObserver((batch) => records.push(...batch));
	observer.observe(target, { childList: true, subtree: true });
	return {
		/** Takes the records still queued, since jsdom delivers them as a microtask. */
		drain() {
			records.push(...observer.takeRecords());
			return records.splice(0).length;
		},
		stop: () => observer.disconnect(),
	};
}

describe("LiveRegion", () => {
	it("is a visually hidden, atomic, polite status region", () => {
		render(<LiveRegion text="" seq={0} />);

		const region = screen.getByRole("status");
		expect(region).toHaveAttribute("aria-live", "polite");
		expect(region).toHaveAttribute("aria-atomic", "true");
		expect(region).toHaveClass("sr-only");
	});

	it("is in the document, empty, before it has anything to say", () => {
		render(<Speaker />);

		expect(screen.getByRole("status").textContent).toBe("");
	});

	it("keeps the same region element and replaces only its child on a repeat", () => {
		render(<Speaker />);
		const region = screen.getByRole("status");

		fireEvent.click(screen.getByText("say"));
		const first = region.firstElementChild;
		fireEvent.click(screen.getByText("say"));

		expect(screen.getByRole("status")).toBe(region);
		expect(region).toHaveTextContent("Event stream on.");
		expect(region.firstElementChild).not.toBe(first);
	});

	it("mutates the region for the second of two identical announcements", () => {
		render(<Speaker />);
		const region = screen.getByRole("status");
		const mutations = recordMutations(region);

		fireEvent.click(screen.getByText("say"));
		expect(mutations.drain()).toBeGreaterThan(0);
		fireEvent.click(screen.getByText("say"));
		expect(mutations.drain()).toBeGreaterThan(0);
		mutations.stop();
	});

	it("does not mutate when nothing is announced", () => {
		function Rerenders() {
			const [n, setN] = useState(0);
			const { announcement } = useAnnouncement();
			return (
				<>
					<button onClick={() => setN(n + 1)}>rerender</button>
					<LiveRegion {...announcement} />
				</>
			);
		}
		render(<Rerenders />);
		const mutations = recordMutations(screen.getByRole("status"));

		act(() => fireEvent.click(screen.getByText("rerender")));

		expect(mutations.drain()).toBe(0);
		mutations.stop();
	});
});
