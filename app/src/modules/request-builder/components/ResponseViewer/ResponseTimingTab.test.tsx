/**
 * @vitest-environment jsdom
 */
/**
 * Tests for ResponseTimingTab - the per-request timing breakdown.
 */

import { describe, it, expect } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { PHASE_TIPS } from "@/components/shared/response-viewer/phase-tips";
import { SCRIPT_TIME_TIP, TOTAL_TIME_TIP } from "@/components/shared/response-viewer/utils";
import type { RedirectHop } from "@/types/domain";
import ResponseTimingTab from "./ResponseTimingTab";
import type { ResponseTiming } from "../../types";

const hop = (status: number): RedirectHop => ({ status, statusText: "Found", headerLines: [] });

/** The text of the tooltip the named phase's info dot opens. */
async function tipFor(label: string): Promise<string | null> {
	const dot = within(screen.getByText(label)).getByRole("button", { name: "More information" });
	fireEvent.focus(dot);
	return (await screen.findByRole("tooltip")).textContent;
}

const sample: ResponseTiming = {
	totalMs: 1011,
	wireMs: 1008,
	queueWaitMs: 0.2,
	dnsMs: 64,
	connectMs: 214,
	tlsMs: 517,
	firstByteMs: 213,
	downloadMs: 0,
};

/**
 * The tab no longer mounts its own `TooltipProvider` - the delay is set once at
 * the app root (`main.tsx`). So the harness supplies one, as the app does.
 */
const renderTab = (props: React.ComponentProps<typeof ResponseTimingTab>) =>
	render(
		<TooltipProvider>
			<ResponseTimingTab {...props} />
		</TooltipProvider>
	);

describe("ResponseTimingTab", () => {
	it("renders all five phases with their millisecond values", () => {
		renderTab({ timing: sample });
		for (const label of ["DNS", "Connect", "TLS", "TTFB", "Download"]) {
			expect(screen.getByText(label)).toBeInTheDocument();
		}
		// Phase values (>=100 render with no decimals).
		expect(screen.getByText("64.0")).toBeInTheDocument(); // dns (10..100 → 1 dp)
		expect(screen.getByText("214")).toBeInTheDocument(); // connect
		expect(screen.getByText("517")).toBeInTheDocument(); // tls
	});

	it("computes each phase as a percentage of the summed network phases", () => {
		renderTab({ timing: sample });
		// phaseSum = 64+214+517+213+0 = 1008. TLS = 517/1008 ≈ 51%.
		expect(screen.getByText("51%")).toBeInTheDocument();
		// Download = 0 → 0%.
		expect(screen.getByText("0%")).toBeInTheDocument();
	});

	it("shows Wire, Queue and Total in the summary", () => {
		renderTab({ timing: sample });
		expect(screen.getByText("Wire time")).toBeInTheDocument();
		expect(screen.getByText("Queue")).toBeInTheDocument();
		expect(screen.getByText("Total")).toBeInTheDocument();
		// Past a second these read as seconds; the queue wait stays in ms, which
		// is the point - "0.00 s" would erase it.
		// Wire 1008ms and Total 1011ms both read "1.01 s" - 3ms apart is noise at
		// this scale, so two matches is right, not a bug.
		expect(screen.getAllByText("1.01")).toHaveLength(2);
		expect(screen.getAllByText("s").length).toBeGreaterThan(0);
		// The queue wait stays in ms. Converting it would print "0.00 s".
		expect(screen.getByText("0.2")).toBeInTheDocument();
		expect(screen.getAllByText("ms").length).toBeGreaterThan(0);
	});

	it("omits Wire and Queue when those fields are absent (restored responses)", () => {
		const minimal: ResponseTiming = {
			totalMs: 42,
			dnsMs: 5,
			connectMs: 10,
			tlsMs: 20,
			firstByteMs: 7,
			downloadMs: 0,
		};
		renderTab({ timing: minimal });
		expect(screen.queryByText("Wire time")).not.toBeInTheDocument();
		expect(screen.queryByText("Queue")).not.toBeInTheDocument();
		expect(screen.getByText("Total")).toBeInTheDocument();
	});

	it("shows Vayu's own cost between Queue and Total when the engine reported it (#2132)", () => {
		renderTab({ timing: { ...sample, engineMs: 0.4 } });

		const labels = ["Wire time", "Queue", "Vayu", "Total"].map((l) => screen.getByText(l));
		labels.slice(1).forEach((el, i) => {
			expect(
				labels[i].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING
			).toBeTruthy();
		});
		expect(screen.getByText("0.4")).toBeInTheDocument();
	});

	it("omits the Vayu stat when none was reported, and never relabels Queue as it", () => {
		renderTab({ timing: sample });

		expect(screen.queryByText("Vayu")).not.toBeInTheDocument();
		// Queue keeps its own label and its own number.
		expect(screen.getByText("Queue")).toBeInTheDocument();
		expect(screen.getByText("0.2")).toBeInTheDocument();
	});

	it("keeps Queue and Vayu as two stats with two values", () => {
		renderTab({ timing: { ...sample, engineMs: 0.4 } });

		expect(screen.getByText("Queue")).toBeInTheDocument();
		expect(screen.getByText("0.2")).toBeInTheDocument();
		expect(screen.getByText("Vayu")).toBeInTheDocument();
		expect(screen.getByText("0.4")).toBeInTheDocument();
	});

	describe("the Scripts stat (#3676)", () => {
		it("shows scripts between Vayu and Total, even when they are shorter than the wire", () => {
			renderTab({ timing: { ...sample, engineMs: 0.4, scriptMs: 118.6 } });

			const labels = ["Vayu", "Scripts", "Total"].map((l) => screen.getByText(l));
			labels.slice(1).forEach((el, i) => {
				expect(
					labels[i].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING
				).toBeTruthy();
			});
			expect(screen.getByText("119")).toBeInTheDocument();
		});

		it("shows a zero, which is a send with no script", () => {
			renderTab({ timing: { ...sample, scriptMs: 0 } });

			expect(screen.getByText("Scripts")).toBeInTheDocument();
			expect(screen.getByText("0")).toBeInTheDocument();
		});

		it("is absent when the engine reported none", () => {
			renderTab({ timing: sample });

			expect(screen.queryByText("Scripts")).not.toBeInTheDocument();
		});

		it("leaves the phase shares alone", () => {
			renderTab({ timing: { ...sample, scriptMs: 5000 } });

			// Same 51% as the sample without scripts: they are not a network phase.
			expect(screen.getByText("51%")).toBeInTheDocument();
		});

		it("explains itself on hover", async () => {
			renderTab({ timing: { ...sample, scriptMs: 12 } });

			expect(await tipFor("Scripts")).toBe(SCRIPT_TIME_TIP);
		});
	});

	describe("Total", () => {
		it("says what it covers and that scripts are counted apart, not that it starts at a submit", async () => {
			renderTab({ timing: { ...sample, scriptMs: 12 } });

			const tip = await tipFor("Total");
			expect(tip).toBe(TOTAL_TIME_TIP);
			expect(tip).not.toMatch(/submit/i);
			expect(tip).toMatch(/scripts are counted apart/);
		});
	});

	it("handles all-zero phases without dividing by zero", () => {
		const zero: ResponseTiming = {
			totalMs: 0,
			wireMs: 0,
			queueWaitMs: 0,
			dnsMs: 0,
			connectMs: 0,
			tlsMs: 0,
			firstByteMs: 0,
			downloadMs: 0,
		};
		renderTab({ timing: zero });
		// Every phase share is 0% - at least the five legend rows render it.
		expect(screen.getAllByText("0%").length).toBeGreaterThanOrEqual(5);
	});

	describe("after redirects", () => {
		it("says the phases are summed over every request made", () => {
			renderTab({ timing: sample, redirects: [hop(301), hop(302)] });
			// Two redirects followed, then the answering request: three requests.
			expect(
				screen.getByText(
					"Phases are summed over 3 requests: 2 redirects and the final response."
				)
			).toBeInTheDocument();
		});

		it("counts a single redirect as two requests", () => {
			renderTab({ timing: sample, redirects: [hop(302)] });
			expect(
				screen.getByText(
					"Phases are summed over 2 requests: 1 redirect and the final response."
				)
			).toBeInTheDocument();
		});

		it("shows no note without redirects, empty or absent", () => {
			const { unmount } = renderTab({ timing: sample });
			expect(screen.queryByText(/Phases are summed/)).not.toBeInTheDocument();
			unmount();
			renderTab({ timing: sample, redirects: [] });
			expect(screen.queryByText(/Phases are summed/)).not.toBeInTheDocument();
		});

		it("explains TTFB as a sum over the chain, not one server's wait", async () => {
			renderTab({ timing: sample, redirects: [hop(302)] });
			const tip = await tipFor("TTFB");
			expect(tip).toMatch(/summed over every request/);
			expect(tip).not.toBe(PHASE_TIPS.ttfb);
		});

		it("keeps the shared TTFB tip for a single request", async () => {
			renderTab({ timing: sample });
			expect(await tipFor("TTFB")).toBe(PHASE_TIPS.ttfb);
		});
	});

	describe("first event of a stream (#3775)", () => {
		it("states the time to the first event beside the total", async () => {
			renderTab({ timing: sample, firstEventMs: 1500 });

			// Mutation check: drop the `firstEventMs` row and the figure a stream's
			// reader wants (TTFB reads the headers, not the first token) is gone.
			const label = screen.getByText("First event");
			expect(label.parentElement?.textContent).toBe("First event1.50s");
			expect(await tipFor("First event")).toMatch(/first event of the stream arrived/);
		});

		it("is absent for a response that is not a stream, or has no first event yet", () => {
			renderTab({ timing: sample });
			expect(screen.queryByText("First event")).not.toBeInTheDocument();
		});

		it("keeps a first event that arrived in the same instant as the send", () => {
			renderTab({ timing: sample, firstEventMs: 0 });
			expect(screen.getByText("First event").parentElement?.textContent).toBe(
				"First event0ms"
			);
		});
	});
});
