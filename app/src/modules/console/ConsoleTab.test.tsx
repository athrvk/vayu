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
 * The bottom panel's Console tab (#3634), over the session ring.
 *
 * jsdom has no `IntersectionObserver`, and `useTwoEndedWindow` then renders
 * every row; `stubSentinelObserver` stands in, firing only for the sentinel a
 * case names, so the window stays at its first step and a filter case can name
 * a row that is not drawn until the filter finds it. The report query is mocked
 * at its module, the one the step row reads, and so are the request query and
 * the variable resolver its expansion masks secret variables from.
 *
 * Mutation checks: take the window before the filter in `ConsoleList` (filter
 * `shown` instead of the ring) and the three "not yet drawn" cases fail; build
 * the Send row's exchange without `maskedHeaderValue` in
 * `console-rows.ts` and the cURL and expansion cases fail, the token in the
 * copy and in the headers list; do the same to the step's stored exchange in
 * `StepRow` and "opens to the stored exchange" fails; draw `EvictedNotice` whatever
 * `hasAbove` says and "above the oldest row held" fails; drop the `useHoldPlace`
 * hook from `ConsoleList` and the reader's place case reads a `scrollTop` of 0.
 * For the Follow switch (#4114): pass `useStickToEnd` a no-op `onFollowingChange` in
 * `ConsoleList` and "reads off once the reader scrolls up" fails; drop `checked={following}` from the
 * switch in `ConsoleToolbar` and the "reads on" case fails; drop `onCheckedChange` there and the
 * two cases that click it fail.
 * For the window over a full ring (#4012): raise `TWO_ENDED_WINDOW_MAX_ROWS`
 * past the fixture and the newest row stays mounted beside the oldest; drop
 * `canResume` and the end of the window follows with rows still below it; drop
 * the bottom sentinel and the window cannot come back down. Drop the `isExpanded`
 * gate on the report query in `StepRow` and "asks for the report only once the
 * row is open" fails; drop `scriptMs=` from the `SampledExchange` in `StepRow` or
 * `RequestRow` and that row's "script time" cases fail. For the row a reader opens while the
 * list follows (#4006): drop `onFollowingChange(false)` from `toggle` in `ConsoleList` and the three
 * cases that name the follow state (the pin after a resize, a row appended, the reveal's own
 * scroll) fail; drop the `scrollWithin` call in `useRevealOpened` and "scrolls the opened row into
 * view" fails; call `scrollWithin` there without `scrollOwn` and the case where the reveal lands
 * at the end turns Follow back on; reveal the whole row where it is taller than the list (the
 * `isTallerThan` branch of `useRevealOpened`) and the two "taller than the list" cases fail.
 * For a redirected exchange (#4009): drop `redirects:` from `maskedExchange` in `console-rows.ts` and the
 * Send row's and the step's hop cases fail; drop `<RedirectHops>` from `ExchangeView` and all three
 * hop cases fail; drop `timingNote=` from `RequestRow` or `StepRow` and that row's note case
 * fails; print the note whatever the hop count in `SummedPhasesNote` and "a row that followed no
 * redirect" fails.
 * For a step's secret variables (#4016): pass `consoleSecretMasker([])` to `maskedExchange` in
 * `StepExchange` and "masks a secret variable in the stored request" fails; drop the
 * `?? runCollectionId` fallback there and "falls back to the run's collection" fails.
 * For a binary response body (#4011): return `undefined` for a `rawBytes` response in
 * `sendResponseBody` (`console-rows.ts`) and "says the console does not keep it" fails, the row
 * printing "No response body"; drop the `omitted` branch from `AbsentResponseBody` in
 * `ExchangeView` and the same case fails; drop the `runId ?` gate in `UnkeptBody` and "stops at
 * the size" fails; drop the `runId=` from `RequestRow` and "says the console does not keep it"
 * fails.
 * For the title's URL (#4058): draw `row.url` unmasked in `StepTitle` and the "draws the marker"
 * cases fail; match `row.url` unmasked in `searchableText` (`console-filter.ts`) and the "finds
 * nothing when searching" cases fail; leave a scope out of `useStepSecretMasker` and its own
 * case of each fails.
 * For a step's script requests (#4057): drop either `StepScope` in `StepRow` and that half's case
 * fails; drop `masker` from the `ScriptRequestRow` in `ScriptSection` and both fail.
 * For the request's name (#4008): drop the `requestName` line from `RequestTitle` (`RequestRow`)
 * or the span in `LineRow` and "draws the name" and "tells two requests apart" fail; drop
 * `requestName` from `searchableText`'s `send` case and "is found by the search box" fails; drop
 * the `OpenRequestButton` from `RequestRow` or `StepRow` and that row's "opens the request" case
 * fails; draw it whatever the `requestId` says and "offers nothing to open" fails.
 * For the row's number (#4113): pass `label={row.id}` back to the `SampledExchange` in `RequestRow`
 * or `StepRow` and that row's "prints no number" case fails.
 * For the compact expansion (#4115, `ExchangeView.test.tsx` holds its shape): drop the
 * `CompactHeadersViewer` or the `BodyBand` of a half from `ExchangeView` and the masking cases
 * that read that half fail.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { render } from "@/test/render-with-tooltips";
import { TWO_ENDED_WINDOW_MAX_ROWS, TWO_ENDED_WINDOW_STEP } from "@/hooks/useTwoEndedWindow";
import { useScenarioRunStore, useTabsStore, useToastStore } from "@/stores";
import { useConsoleStore, type ConsoleRowInput } from "@/stores/console-store";
import type { RunReport } from "@/types";
import type { ResponseState } from "@/modules/request-builder/types";
import { makeScrollable, stubRowLayout } from "@/test/row-layout.testkit";
import { stubSentinelObserver, type SentinelObserver } from "@/test/sentinel-observer.testkit";
import { modelScroller, placeInViewport, stubResizeObserver } from "@/test/scroller-model.testkit";
import { WITHHELD_MARKER } from "@/lib/withheld-value";
import { sendConsoleRows } from "./console-rows";
import { bodyEditor, bodyJson, section } from "./exchange-bands.testkit";
import { ConsoleTab } from "./ConsoleTab";

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <pre data-testid="code-editor">{value}</pre>,
}));

interface StoredVariable {
	value: unknown;
	secret?: boolean;
	enabled?: boolean;
}

interface ReportAnswer {
	data?: RunReport;
	isLoading?: boolean;
	error?: Error | null;
}

const report = vi.hoisted(() => ({
	answer: {} as ReportAnswer,
	asked: [] as (string | null)[],
	refetch: vi.fn(),
}));

vi.mock("@/queries/runs", () => ({
	useRunReportQuery: (runId: string | null) => {
		report.asked.push(runId);
		return {
			data: runId ? report.answer.data : undefined,
			isLoading: runId ? (report.answer.isLoading ?? false) : false,
			error: runId ? (report.answer.error ?? null) : null,
			refetch: report.refetch,
		};
	},
}));

/** The step's request and the variables in scope; a case seeds them, `beforeEach` empties them. */
const scope = vi.hoisted(() => ({
	request: undefined as { collectionId: string } | undefined,
	variables: {} as Record<string, { value: string; secret?: boolean }>,
	resolvedFor: [] as (string | undefined)[],
	/** What the globals and the active environment define on their own, for the title's masker. */
	globals: {} as Record<string, { value: string; secret?: boolean }>,
	environment: {} as Record<string, { value: string; secret?: boolean }>,
	/** The collection list: every collection's variables reach the title's masker. */
	collections: [] as { id: string; variables: Record<string, StoredVariable> }[],
}));

vi.mock("@/queries/collections", () => ({
	useRequestQuery: (requestId: string | null) => ({
		data: requestId ? scope.request : undefined,
	}),
	useCollectionsQuery: () => ({ data: scope.collections }),
}));

vi.mock("@/hooks/useVariableResolver", () => {
	// One identity across renders, as the real hook's `useCallback` gives.
	const getScopeVariables = (which: "global" | "environment" | "collection") =>
		which === "collection" ? {} : { ...scope[which === "global" ? "globals" : "environment"] };
	return {
		useVariableResolver: (options?: { collectionId?: string }) => {
			scope.resolvedFor.push(options?.collectionId);
			return { getAllVariables: () => ({ ...scope.variables }), getScopeVariables };
		},
	};
});

const line = (message: string, level: "log" | "warn" | "error" = "log"): ConsoleRowInput => ({
	kind: "line",
	source: "pre",
	level,
	message,
});

const send = (url: string, status = 200): ConsoleRowInput => ({
	kind: "send",
	method: "GET",
	url,
	status,
	timeMs: 12,
	sizeBytes: 11,
	exchange: {
		requestHeaders: { Accept: "application/json" },
		responseHeaders: { "content-type": "application/json" },
		responseBody: { text: '{"ok":true}' },
	},
});

const scriptRequest = (url: string): ConsoleRowInput => ({
	kind: "scriptRequest",
	source: "pre",
	method: "POST",
	url,
	status: 201,
	timeMs: 4,
	sizeBytes: 2,
	exchange: { requestHeaders: {}, responseHeaders: {} },
});

const step = (overrides: Partial<Extract<ConsoleRowInput, { kind: "step" }>> = {}) =>
	({
		kind: "step",
		runId: "run_7",
		iteration: 0,
		stepIndex: 1,
		name: "Get token",
		outcome: "passed",
		method: "GET",
		url: "https://api.test/token",
		status: 200,
		timeMs: 9,
		sizeBytes: 15,
		...overrides,
	}) satisfies ConsoleRowInput;

const append = (rows: ConsoleRowInput[]) => act(() => useConsoleStore.getState().append(rows));

/** @p count quiet lines, `quiet 0` the oldest. */
const quiet = (count: number) => Array.from({ length: count }, (_, i) => line(`quiet ${i}`));

/** More quiet lines than the window's first step holds, so the row before them is not drawn. */
const filler = () => quiet(TWO_ENDED_WINDOW_STEP + 1);

const rowList = () => screen.getByRole("list", { name: "Console rows" });
const listedRows = () => within(rowList()).queryAllByRole("listitem");
/** The sentinels sit either side of the list, each only while rows are held past its end. */
const topSentinel = () => rowList().previousElementSibling as Element;
const bottomSentinel = () => rowList().nextElementSibling;

/** Every sentinel waits for a case to reach it, so the window keeps its first step until then. */
let observer: SentinelObserver;

function choose(selectName: string, optionName: string) {
	fireEvent.click(screen.getByRole("combobox", { name: selectName }));
	fireEvent.click(screen.getByRole("option", { name: optionName }));
}

beforeEach(() => {
	observer = stubSentinelObserver();
	useConsoleStore.getState().clear();
	useToastStore.setState({ toasts: [] });
	useScenarioRunStore.setState({ runId: null, isStreaming: false });
	report.answer = {};
	report.asked = [];
	report.refetch.mockReset();
	scope.request = undefined;
	scope.variables = {};
	scope.resolvedFor = [];
	scope.globals = {};
	scope.environment = {};
	scope.collections = [];
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("the Console's list", () => {
	it("says what it will hold while the ring is empty", () => {
		render(<ConsoleTab />);
		expect(screen.getByText(/^Nothing sent yet\./)).toBeInTheDocument();
		const clear = screen.getByRole("button", { name: "Clear" });
		expect(clear).toHaveAttribute("aria-disabled", "true");
		expect(clear).not.toBeDisabled();
	});

	it("lists the rows oldest first, newest last, and draws a row appended while open", () => {
		append([line("first"), send("https://api.test/second")]);
		render(<ConsoleTab />);
		append([line("third")]);

		const rows = listedRows();
		expect(rows).toHaveLength(3);
		expect(rows[0]).toHaveTextContent("first");
		expect(rows[1]).toHaveTextContent("https://api.test/second");
		expect(rows[2]).toHaveTextContent("third");
	});

	it("draws only the newest slice of a long ring", () => {
		append([line("the oldest line"), ...filler()]);
		render(<ConsoleTab />);
		expect(listedRows()).toHaveLength(TWO_ENDED_WINDOW_STEP);
		expect(screen.queryByText("the oldest line")).toBeNull();
	});

	it("follows the newest row while scrolled to the end, and stays put once scrolled up", () => {
		append([line("one")]);
		render(<ConsoleTab />);
		const scroller = screen.getByRole("list", { name: "Console rows" }).parentElement!;
		// jsdom lays nothing out; the scroller's extent is given by hand.
		Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1000 });
		Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 100 });

		append([line("two")]);
		expect(scroller.scrollTop).toBe(1000);

		scroller.scrollTop = 200;
		fireEvent.scroll(scroller);
		append([line("three")]);
		expect(scroller.scrollTop).toBe(200);
	});
});

describe("the Follow switch", () => {
	const follow = () => screen.getByRole("switch", { name: "Follow" });

	/** The list as `follows the newest row` lays it out: 1000 tall in a box of 100, scrolled up. */
	function scrolledUpList() {
		append([line("one")]);
		render(<ConsoleTab />);
		const scroller = rowList().parentElement as HTMLElement;
		Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1000 });
		Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 100 });
		scroller.scrollTop = 200;
		fireEvent.scroll(scroller);
		return scroller;
	}

	it("reads on while the list follows", () => {
		append([line("one")]);
		render(<ConsoleTab />);
		expect(follow()).toBeChecked();
	});

	it("reads off once the reader scrolls up, and a new row leaves the list where it is", () => {
		const scroller = scrolledUpList();
		expect(follow()).not.toBeChecked();

		append([line("two")]);
		expect(scroller.scrollTop).toBe(200);
	});

	it("turns following back on, taking the list to the newest row", () => {
		const scroller = scrolledUpList();

		fireEvent.click(follow());
		expect(follow()).toBeChecked();
		expect(scroller.scrollTop).toBe(1000);

		append([line("two")]);
		expect(scroller.scrollTop).toBe(1000);
	});

	it("stops following when the reader turns it off, so a new row leaves the list where it is", () => {
		append([line("one")]);
		render(<ConsoleTab />);
		const scroller = rowList().parentElement as HTMLElement;
		Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1000 });
		Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 100 });
		scroller.scrollTop = 1000;

		fireEvent.click(follow());
		expect(follow()).not.toBeChecked();
		scroller.scrollTop = 300;
		append([line("two")]);
		expect(scroller.scrollTop).toBe(300);
	});

	it("stays off when it is turned off before the scroll event of the last pin arrives (#4122)", () => {
		stubResizeObserver();
		append([line("one")]);
		render(<ConsoleTab />);
		const scroller = rowList().parentElement as HTMLElement;
		const model = modelScroller(scroller, { height: 1000, viewport: 100 });
		append([line("two")]);
		expect(model.top()).toBe(900);

		fireEvent.click(follow());
		// The pin's event arrives after the switch and reads the end of the list.
		fireEvent.scroll(scroller);

		expect(follow()).not.toBeChecked();
	});
});

describe("growing the window above the reader", () => {
	it("keeps the reader's place, so the next scroll up grows the window again", () => {
		stubRowLayout(20);
		append(quiet(3 * TWO_ENDED_WINDOW_STEP));
		render(<ConsoleTab />);
		const scroller = rowList().parentElement as HTMLElement;
		makeScrollable(scroller, 0);

		act(() => observer.reach(topSentinel()));
		expect(listedRows()).toHaveLength(2 * TWO_ENDED_WINDOW_STEP);
		expect(scroller.scrollTop).toBe(TWO_ENDED_WINDOW_STEP * 20);

		scroller.scrollTop = 0;
		act(() => observer.reach(topSentinel()));
		expect(listedRows()).toHaveLength(3 * TWO_ENDED_WINDOW_STEP);
		expect(scroller.scrollTop).toBe(TWO_ENDED_WINDOW_STEP * 20);
		expect(screen.getByText("quiet 0")).toBeInTheDocument();
	});
});

describe("the window over a ring past its cap (#4012)", () => {
	const ROW_HEIGHT = 20;
	/**
	 * One step past the cap, so reaching the oldest row has the window give up the newest. Fixed
	 * rather than derived from the cap, so a cap raised past it mounts the whole ring and fails.
	 */
	const HELD = 800;
	const NEWEST = `quiet ${HELD - 1}`;

	/** The ring past its cap, mounted at its end and scrolled up off it; the extent is the rows'. */
	function scrolledUpRing() {
		stubRowLayout(ROW_HEIGHT);
		append(quiet(HELD));
		act(() => useConsoleStore.setState({ evictedCount: 3 }));
		render(<ConsoleTab />);
		const scroller = rowList().parentElement as HTMLElement;
		makeScrollable(scroller, 0);
		Object.defineProperty(scroller, "scrollHeight", {
			configurable: true,
			get: () => listedRows().length * ROW_HEIGHT,
		});
		Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 100 });
		// Off the end, and not where the pin at mount left it (jsdom's 0), or it reads as the pin's.
		scroller.scrollTop = 10 * ROW_HEIGHT;
		fireEvent.scroll(scroller);
		return scroller;
	}

	function scrollToEnd(scroller: HTMLElement) {
		scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight;
		fireEvent.scroll(scroller);
	}

	const notice = () => screen.queryByText(/^3 older rows dropped/);

	it("reaches the oldest row by scrolling up, never mounting more than the cap", () => {
		const scroller = scrolledUpRing();
		let most = listedRows().length;

		for (let reach = 0; reach < HELD / TWO_ENDED_WINDOW_STEP && !notice(); reach++) {
			expect(screen.queryByText("quiet 0")).toBeNull();
			scroller.scrollTop = 0;
			act(() => observer.reach(topSentinel()));
			most = Math.max(most, listedRows().length);
		}

		expect(screen.getByText("quiet 0")).toBeInTheDocument();
		expect(notice()).toBeInTheDocument();
		expect(screen.queryByText(NEWEST)).toBeNull();
		expect(most).toBeLessThanOrEqual(TWO_ENDED_WINDOW_MAX_ROWS);
	});

	it("follows again only at the end of the ring, and then mounts one step", () => {
		const scroller = scrolledUpRing();
		for (let reach = 0; reach < HELD / TWO_ENDED_WINDOW_STEP && !notice(); reach++) {
			scroller.scrollTop = 0;
			act(() => observer.reach(topSentinel()));
		}

		// The end of the window, with the newest rows still below it, is not the end.
		scrollToEnd(scroller);
		expect(screen.getByText("quiet 0")).toBeInTheDocument();
		expect(bottomSentinel()).not.toBeNull();

		act(() => observer.reach(bottomSentinel() as Element));
		expect(screen.getByText(NEWEST)).toBeInTheDocument();
		expect(listedRows().length).toBeLessThanOrEqual(TWO_ENDED_WINDOW_MAX_ROWS);
		expect(notice()).toBeNull();
		expect(bottomSentinel()).toBeNull();

		const newestListed = () => listedRows()[listedRows().length - 1];
		scrollToEnd(scroller);
		expect(listedRows()).toHaveLength(TWO_ENDED_WINDOW_STEP);
		expect(newestListed()).toHaveTextContent(NEWEST);

		append([line("after the resume")]);
		expect(listedRows()).toHaveLength(TWO_ENDED_WINDOW_STEP);
		expect(newestListed()).toHaveTextContent("after the resume");
	});
});

describe("the Console's filters, over rows not yet drawn", () => {
	it("narrows by type", () => {
		append([scriptRequest("http://localhost:4000/token"), ...filler()]);
		render(<ConsoleTab />);
		expect(screen.queryByText("http://localhost:4000/token")).toBeNull();

		choose("Type", "Script requests");

		expect(listedRows()).toHaveLength(1);
		expect(screen.getByText("http://localhost:4000/token")).toBeInTheDocument();
	});

	it("counts a collection-run step as a request", () => {
		append([step(), line("a line"), send("https://api.test/send")]);
		render(<ConsoleTab />);

		choose("Type", "Requests");

		expect(listedRows().map((row) => row.textContent)).toEqual([
			expect.stringContaining("Get token"),
			expect.stringContaining("https://api.test/send"),
		]);
	});

	it("narrows by level, to console lines of that level", () => {
		append([line("the token expired", "error"), send("https://api.test/x"), ...filler()]);
		render(<ConsoleTab />);
		expect(screen.queryByText("the token expired")).toBeNull();

		choose("Level", "Error");

		expect(listedRows()).toHaveLength(1);
		expect(screen.getByText("the token expired")).toBeInTheDocument();
	});

	it("narrows by text over the method, URL, status and message", () => {
		append([send("https://needle.test/orders", 503), ...filler()]);
		render(<ConsoleTab />);
		const search = screen.getByRole("textbox", { name: "Search the console" });

		fireEvent.change(search, { target: { value: "NEEDLE" } });
		expect(listedRows()).toHaveLength(1);
		expect(screen.getByText("https://needle.test/orders")).toBeInTheDocument();

		fireEvent.change(search, { target: { value: "503" } });
		expect(listedRows()).toHaveLength(1);

		fireEvent.change(search, { target: { value: "quiet 3" } });
		expect(listedRows().length).toBeGreaterThan(1);
	});

	it("says when nothing matches, and clears the filters from there", () => {
		append([line("hello")]);
		render(<ConsoleTab />);
		fireEvent.change(screen.getByRole("textbox", { name: "Search the console" }), {
			target: { value: "nothing like it" },
		});

		expect(screen.getByText("No rows match these filters.")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Clear the filters" }));
		expect(screen.getByText("hello")).toBeInTheDocument();
		expect(screen.getByRole("textbox", { name: "Search the console" })).toHaveValue("");
	});
});

describe("Clear and the dropped rows", () => {
	it("empties the ring, and the list with it", () => {
		append([line("hello"), send("https://api.test/x")]);
		render(<ConsoleTab />);

		fireEvent.click(screen.getByRole("button", { name: "Clear" }));

		expect(useConsoleStore.getState().rows).toHaveLength(0);
		expect(screen.getByText(/^Nothing sent yet\./)).toBeInTheDocument();
	});

	it("stays focusable on the press that empties the ring, and a second press does nothing (#4226)", () => {
		append([line("hello")]);
		render(<ConsoleTab />);
		const clear = screen.getByRole("button", { name: "Clear" });
		clear.focus();
		expect(clear).not.toHaveAttribute("aria-disabled");

		fireEvent.click(clear);

		expect(useConsoleStore.getState().rows).toHaveLength(0);
		expect(clear).toHaveAttribute("aria-disabled", "true");
		expect(clear).not.toBeDisabled();
		expect(clear.tabIndex).toBe(0);
		const emptied = useConsoleStore.getState();

		fireEvent.click(clear);

		expect(useConsoleStore.getState()).toBe(emptied);
	});

	it("says once, at the top, that older rows were dropped", () => {
		append([line("kept")]);
		act(() => useConsoleStore.setState({ evictedCount: 3 }));
		render(<ConsoleTab />);

		const notice = screen.getByText(/^3 older rows dropped/);
		expect(notice).toHaveTextContent("History keeps each run, up to its own retention limit.");
		expect(screen.getAllByText(/older rows? dropped/)).toHaveLength(1);
		expect(
			notice.compareDocumentPosition(screen.getByText("kept")) &
				Node.DOCUMENT_POSITION_FOLLOWING
		).toBeTruthy();
	});

	it("says it above the oldest row held, not above the window", () => {
		append([line("the oldest line"), ...filler()]);
		act(() => useConsoleStore.setState({ evictedCount: 3 }));
		render(<ConsoleTab />);
		expect(screen.queryByText(/older rows? dropped/)).toBeNull();

		act(() => observer.reach(topSentinel()));

		expect(screen.getByText("the oldest line")).toBeInTheDocument();
		expect(screen.getByText(/^3 older rows dropped/)).toBeInTheDocument();
	});

	it("says nothing about dropped rows when none were", () => {
		append([line("kept")]);
		render(<ConsoleTab />);
		expect(screen.queryByText(/older rows? dropped/)).toBeNull();
	});
});

/** A live Send's response, carrying a credential its masking must withhold. */
const liveResponse = (): ResponseState => ({
	status: 200,
	statusText: "OK",
	headers: { "content-type": "application/json" },
	requestHeaders: {
		Authorization: "Bearer live-secret",
		"X-Tenant-Key": "tenant-secret",
		"Content-Type": "application/json",
	},
	rawRequest:
		"POST /orders HTTP/1.1\r\nAuthorization: Bearer live-secret\r\n\r\n" + '{"sku":"a-1"}',
	body: '{"id":7}',
	bodyRaw: '{"id":7}',
	size: 8,
	time: 31,
	authHeaders: ["X-Tenant-Key"],
	authQueryParam: "access_token",
});

describe("a Send row", () => {
	beforeEach(() => {
		append(
			sendConsoleRows({
				method: "POST",
				url: "https://api.test/orders?access_token=query-secret",
				response: liveResponse(),
				secrets: [],
			})
		);
	});

	const summary = () => screen.getByRole("button", { name: /api\.test\/orders/ });

	it("shows method, masked URL, status, time and size", () => {
		render(<ConsoleTab />);
		const row = listedRows()[0];
		expect(row).toHaveTextContent("POST");
		expect(row).toHaveTextContent("https://api.test/orders?access_token=<redacted>");
		expect(row).toHaveTextContent("200");
		expect(row).toHaveTextContent("31ms");
		expect(row).toHaveTextContent("8 B");
		expect(row).not.toHaveTextContent("query-secret");
	});

	it("prints no number, since the ring's id also counts its console lines", () => {
		append([line("before"), line("between")]);
		render(<ConsoleTab />);

		const sendRow = listedRows().find((row) => row.textContent?.includes("api.test/orders"));
		expect(sendRow).toBeDefined();
		expect(sendRow?.textContent).not.toMatch(/#\d/);
	});

	it("opens to the request and response bodies and headers, masked", () => {
		render(<ConsoleTab />);
		fireEvent.click(summary());

		expect(bodyJson("Response body")).toEqual({ id: 7 });
		expect(bodyJson("Request body")).toEqual({ sku: "a-1" });

		const headers = [section("Request headers"), section("Response headers")];
		for (const list of headers) {
			expect(list).not.toHaveTextContent("live-secret");
			expect(list).not.toHaveTextContent("tenant-secret");
		}
		expect(headers[0]).toHaveTextContent("<redacted>");
	});

	it("copies the masked request as cURL, and says so before the click", async () => {
		const writeText = vi.fn((_text: string) => Promise.resolve());
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		render(<ConsoleTab />);

		const copy = screen.getByRole("button", { name: "Copy as cURL" });
		fireEvent.focus(copy);
		expect(await screen.findByRole("tooltip")).toHaveTextContent(
			"Copy as cURL, with credentials as <redacted>"
		);
		fireEvent.click(copy);

		await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
		const code = writeText.mock.calls[0][0];
		expect(code).toContain("curl 'https://api.test/orders?access_token=<redacted>'");
		expect(code).toContain("-H 'Authorization: <redacted>'");
		expect(code).toContain("-H 'X-Tenant-Key: <redacted>'");
		expect(code).toContain(`--data-raw '{"sku":"a-1"}'`);
		expect(code).not.toMatch(/live-secret|tenant-secret|query-secret/);
	});

	it("offers History only for a Send that knows its run", () => {
		render(<ConsoleTab />);
		expect(screen.queryByRole("button", { name: "Open run" })).toBeNull();
	});
});

describe("a Send answered with a binary body (#4011)", () => {
	const png = (): ResponseState => ({
		...liveResponse(),
		headers: { "content-type": "image/png" },
		body: "",
		bodyRaw: undefined,
		size: 70,
		rawBytes: { data: new Uint8Array(70), isText: false },
	});

	function expand(response: ResponseState, runId?: string) {
		append(
			sendConsoleRows({
				method: "GET",
				url: "https://api.test/logo.png",
				response,
				...(runId && { runId }),
				secrets: [],
			})
		);
		render(<ConsoleTab />);
		fireEvent.click(screen.getByRole("button", { name: /api\.test\/logo\.png/ }));
	}

	it("says the console does not keep it, and points at Open run when the row has one", () => {
		expand(png(), "run_42");
		expect(
			screen.getByText(
				"The console does not keep a binary body (70 B). Open the run to see it."
			)
		).toBeInTheDocument();
		expect(screen.queryByText("No response body")).toBeNull();
		expect(screen.getByRole("button", { name: "Open run" })).toBeInTheDocument();
	});

	it("stops at the size when the row has no run", () => {
		expand(png());
		expect(
			screen.getByText("The console does not keep a binary body (70 B).")
		).toBeInTheDocument();
		expect(screen.queryByText(/Open the run/)).toBeNull();
		expect(screen.queryByText("No response body")).toBeNull();
	});

	it.each([
		["a 204", { status: 204, statusText: "No Content", size: 0 }],
		["an empty 200", { size: 0 }],
	])("still says a body that is empty is: %s", (_name, overrides) => {
		expand({ ...liveResponse(), body: "", bodyRaw: "", ...overrides });
		expect(screen.getByText("No response body")).toBeInTheDocument();
		expect(screen.queryByText(/does not keep/)).toBeNull();
	});
});

describe("a streamed Send's row", () => {
	it("opens its run in History", () => {
		append(
			sendConsoleRows({
				method: "GET",
				url: "https://api.test/events",
				response: liveResponse(),
				runId: "run_42",
				secrets: [],
			})
		);
		const openTab = vi.fn();
		useTabsStore.setState({ openTab });
		render(<ConsoleTab />);

		fireEvent.click(screen.getByRole("button", { name: "Open run" }));
		expect(openTab).toHaveBeenCalledWith({ type: "run", entityId: "run_42" });
	});
});

describe("which request a row came from (#4008)", () => {
	const sent = (requestId: string | undefined, requestName: string | undefined) =>
		sendConsoleRows({
			method: "GET",
			url: "https://api.test/orders",
			response: {
				...liveResponse(),
				consoleLogs: [{ source: "pre", level: "log", message: "warming up" }],
			},
			requestId,
			requestName,
			secrets: [],
		});

	it("draws the name before the method, on the Send and on its script line", () => {
		append(sent("req_1", "Create order"));
		render(<ConsoleTab />);

		const [lineRow, sendRow] = listedRows();
		expect(lineRow).toHaveTextContent("warming up");
		expect(lineRow).toHaveTextContent("Create order");
		const name = within(sendRow).getByText("Create order");
		const method = within(sendRow).getByText("GET");
		expect(
			name.compareDocumentPosition(method) & Node.DOCUMENT_POSITION_FOLLOWING
		).toBeTruthy();
	});

	it("opens the request in a tab of its own, from the Send row", () => {
		append(sent("req_1", "Create order"));
		const openTab = vi.fn();
		useTabsStore.setState({ openTab });
		render(<ConsoleTab />);

		fireEvent.click(screen.getByRole("button", { name: "Open the request Create order" }));
		expect(openTab).toHaveBeenCalledWith({ type: "request", entityId: "req_1" });
	});

	it("opens the request from a collection-run step's row", () => {
		append([step({ requestId: "req_9" })]);
		const openTab = vi.fn();
		useTabsStore.setState({ openTab });
		render(<ConsoleTab />);

		fireEvent.click(screen.getByRole("button", { name: "Open the request Get token" }));
		expect(openTab).toHaveBeenCalledWith({ type: "request", entityId: "req_9" });
	});

	it("offers nothing to open, and draws no name, for a Send of an unsaved request", () => {
		append([...sent(undefined, undefined), step()]);
		render(<ConsoleTab />);

		expect(screen.queryByRole("button", { name: /^Open the request/ })).toBeNull();
		expect(screen.queryByRole("button", { name: "Open request" })).toBeNull();
		const [lineRow, sendRow] = listedRows();
		expect(lineRow.textContent).toMatch(/warming upPre-request script$/);
		expect(sendRow.textContent).toMatch(/^GET/);
	});

	it("opens a saved request whose name was not recorded, under the plain label", () => {
		append(sent("req_1", undefined));
		const openTab = vi.fn();
		useTabsStore.setState({ openTab });
		render(<ConsoleTab />);

		const [lineRow, sendRow] = listedRows();
		expect(lineRow.textContent).toMatch(/warming upPre-request script$/);
		expect(sendRow.textContent).toMatch(/^GET/);
		fireEvent.click(screen.getByRole("button", { name: "Open request" }));
		expect(openTab).toHaveBeenCalledWith({ type: "request", entityId: "req_1" });
	});

	it("tells two requests that share a URL apart, and opens each by its own id", () => {
		append([...sent("req_1", "Create order"), ...sent("req_2", "Preview order")]);
		const openTab = vi.fn();
		useTabsStore.setState({ openTab });
		render(<ConsoleTab />);

		const sends = listedRows().filter((row) => row.textContent?.includes("api.test/orders"));
		expect(sends[0]).toHaveTextContent("Create order");
		expect(sends[0]).not.toHaveTextContent("Preview order");
		expect(sends[1]).toHaveTextContent("Preview order");

		fireEvent.click(screen.getByRole("button", { name: "Open the request Preview order" }));
		expect(openTab).toHaveBeenCalledWith({ type: "request", entityId: "req_2" });
	});

	it("is found by the search box", () => {
		append([...sent("req_1", "Create order"), ...sent("req_2", "Preview order")]);
		render(<ConsoleTab />);

		fireEvent.change(screen.getByRole("textbox", { name: "Search the console" }), {
			target: { value: "preview" },
		});
		expect(
			listedRows().filter((row) => row.textContent?.includes("api.test/orders"))
		).toHaveLength(1);
		expect(screen.queryByText("Create order")).toBeNull();
	});
});

/** The run's report, holding the stored row of step 1 of iteration 0. */
const storedReport = (): RunReport =>
	({
		results: [
			{
				timestamp: 1_700_000_000_000,
				statusCode: 200,
				latencyMs: 9,
				trace: {
					iteration: 0,
					stepIndex: 1,
					stepName: "Get token",
					outcome: "passed",
					request: {
						method: "GET",
						url: "https://api.test/token",
						sentHeaders: { Authorization: "Bearer stored-secret", Accept: "*/*" },
					},
					response: {
						headers: { "content-type": "application/json" },
						body: '{"token":"issued"}',
					},
					scripts: {
						consoleLogs: [
							{ source: "pre", level: "log", message: "before the request" },
							{ source: "test", level: "warn", message: "after the response" },
						],
					},
				},
			},
		],
	}) as unknown as RunReport;

describe("a collection-run step's row", () => {
	// Not the Open request button, which names the step too.
	const summary = () => screen.getByRole("button", { name: /^(?!Open the request).*Get token/ });

	describe("the name in the title", () => {
		const nameOf = (name: string) => screen.getByText(name);

		// jsdom has no layout, so the guard reads the class list: `shrink-0` on the name is what
		// let a long one overprint the status, time and Open run beside it.
		it("truncates a long name instead of holding its width", () => {
			const long = "Request ".repeat(16).trim();
			append([step({ name: long })]);
			render(<ConsoleTab />);

			const name = nameOf(long);
			expect(name).toHaveClass("min-w-0", "truncate");
			expect(name).not.toHaveClass("shrink-0");
		});

		it("draws a short name the same way, whole", () => {
			append([step()]);
			render(<ConsoleTab />);

			const name = nameOf("Get token");
			expect(name).toHaveTextContent("Get token");
			expect(name).toHaveClass("min-w-0", "truncate", "text-sm", "text-foreground");
		});

		it("keeps the outcome chip at its own width", () => {
			append([step()]);
			render(<ConsoleTab />);

			expect(screen.getByText("passed")).toHaveClass("shrink-0");
		});
	});

	it("prints no number, since the ring's id also counts its console lines", () => {
		append([line("before"), step()]);
		render(<ConsoleTab />);

		expect(summary().textContent).not.toMatch(/#\d/);
	});

	it("asks for the report only once the row is open", () => {
		append([step()]);
		render(<ConsoleTab />);
		expect(report.asked.every((runId) => runId === null)).toBe(true);

		fireEvent.click(summary());
		expect(report.asked).toContain("run_7");
	});

	it("opens to the stored exchange, with the scripts' lines around it in the order they ran", () => {
		report.answer = { data: storedReport() };
		append([step()]);
		render(<ConsoleTab />);
		fireEvent.click(summary());

		const before = screen.getByText("before the request");
		const body = bodyEditor("Response body");
		const after = screen.getByText("after the response");
		expect(bodyJson("Response body")).toEqual({ token: "issued" });
		expect(
			before.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING
		).toBeTruthy();
		expect(body.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

		const headers = section("Request headers");
		expect(headers).toHaveTextContent("<redacted>");
		expect(headers).not.toHaveTextContent("stored-secret");
	});

	describe("script time (#3739)", () => {
		/** The stored report whose step carries the flat `scriptMs` key, or none. */
		const reportWithScriptMs = (scriptMs?: number): RunReport => {
			const stored = storedReport();
			stored.results![0].trace = {
				...stored.results![0].trace,
				...(scriptMs !== undefined && { scriptMs }),
			};
			return stored;
		};

		it.each([
			["a reported figure", 3010, "3.01s"],
			["a reported zero", 0, "0ms"],
		])("draws %s as the Scripts tile", (_name, scriptMs, shown) => {
			report.answer = { data: reportWithScriptMs(scriptMs) };
			append([step()]);
			render(<ConsoleTab />);
			fireEvent.click(summary());

			expect(screen.getByText("Scripts").parentElement).toHaveTextContent(shown);
		});

		it("draws none when the stored step reported no script time", () => {
			report.answer = { data: reportWithScriptMs(undefined) };
			append([step()]);
			render(<ConsoleTab />);
			fireEvent.click(summary());

			expect(screen.queryByText("Scripts")).toBeNull();
		});
	});

	describe("a Send row's script time (#3739)", () => {
		const timing = {
			totalMs: 12,
			dnsMs: 1,
			connectMs: 1,
			tlsMs: 1,
			firstByteMs: 1,
			downloadMs: 1,
		};
		const sendWithTiming = (scriptMs?: number): ConsoleRowInput => {
			const row = send("https://api.test/send");
			if (row.kind !== "send") throw new Error("send() builds a send row");
			return { ...row, exchange: { ...row.exchange, timing: { ...timing, scriptMs } } };
		};

		it.each([
			["draws the figure the send reported", 3010, "3.01s"],
			["draws a reported zero", 0, "0ms"],
		])("%s", (_name, scriptMs, shown) => {
			append([sendWithTiming(scriptMs)]);
			render(<ConsoleTab />);
			fireEvent.click(screen.getByRole("button", { name: /api.test\/send/ }));

			expect(screen.getByText("Scripts").parentElement).toHaveTextContent(shown);
		});

		it("draws none when the send reported none", () => {
			append([sendWithTiming(undefined)]);
			render(<ConsoleTab />);
			fireEvent.click(screen.getByRole("button", { name: /api.test\/send/ }));

			expect(screen.getByText("Timing breakdown")).toBeInTheDocument();
			expect(screen.queryByText("Scripts")).toBeNull();
		});
	});

	describe("a secret variable in the stored request (#4016)", () => {
		const SECRET = "tenant-s3cr3t";
		/** The stored step sent the secret in a header and its body, from collection `col_run`. */
		const reportWithSecret = (): RunReport => {
			const stored = storedReport();
			const trace = stored.results![0].trace!;
			stored.results![0].trace = {
				...trace,
				request: {
					...trace.request,
					sentHeaders: { "X-Trace": SECRET },
					rawRequest: `POST /token HTTP/1.1\r\nX-Trace: ${SECRET}\r\n\r\n{"k":"${SECRET}"}`,
				},
			};
			stored.metadata = { scenario: { collectionId: "col_run" } } as RunReport["metadata"];
			return stored;
		};
		const open = (requestId?: string) => {
			report.answer = { data: reportWithSecret() };
			append([step({ requestId })]);
			render(<ConsoleTab />);
			fireEvent.click(summary());
		};
		const requestHalf = () => ({
			headers: section("Request headers").textContent,
			body: bodyJson("Request body"),
		});

		it("masks a secret variable in the stored request, scoped to the step's request", () => {
			scope.request = { collectionId: "col_step" };
			scope.variables = { tenant: { value: SECRET, secret: true } };
			open("req_7");

			const { headers, body } = requestHalf();
			expect(headers).toContain("<redacted>");
			expect(headers).not.toContain(SECRET);
			expect(body).toEqual({ k: "<redacted>" });
			expect(scope.resolvedFor).toContain("col_step");
		});

		it("draws a variable that is not secret as sent", () => {
			scope.variables = { tenant: { value: SECRET, secret: false } };
			open("req_7");

			const { headers, body } = requestHalf();
			expect(headers).toContain(SECRET);
			expect(body).toEqual({ k: SECRET });
		});

		it("falls back to the run's collection when the step's request is not known", () => {
			open();

			// The list's own masker asks for no collection (`useStepSecretMasker`), so it is left out.
			expect(new Set(scope.resolvedFor.filter((id) => id !== undefined))).toEqual(
				new Set(["col_run"])
			);
		});
	});

	describe("a secret variable in a step's script request (#4057)", () => {
		const SECRET = "tenant-s3cr3t";
		/** One `pm.sendRequest` from @p source's script, its URL, header and body carrying the secret. */
		const reportWithScriptRequest = (source: "pre" | "test"): RunReport => {
			const stored = storedReport();
			const trace = stored.results![0].trace!;
			stored.results![0].trace = {
				...trace,
				scripts: {
					...trace.scripts,
					scriptRequests: [
						{
							source,
							status: 200,
							request: {
								method: "POST",
								url: `https://auth.test/${SECRET}/token`,
								sentHeaders: { "X-Key": SECRET },
								body: `key=${SECRET}`,
							},
						},
					],
				},
			};
			stored.metadata = { scenario: { collectionId: "col_run" } } as RunReport["metadata"];
			return stored;
		};

		it.each(["pre", "test"] as const)(
			"hides the value in a %s script's request, scoped to the run's collection",
			(source) => {
				scope.variables = { tenant: { value: SECRET, secret: true } };
				report.answer = { data: reportWithScriptRequest(source) };
				append([step()]);
				const { container } = render(<ConsoleTab />);
				fireEvent.click(summary());
				fireEvent.click(screen.getByRole("button", { name: /POST/ }));

				expect(screen.getByRole("button", { name: /POST/ }).textContent).toContain("••••");
				expect(screen.getByText("X-Key:").parentElement?.textContent).toBe("X-Key:••••");
				expect(container.textContent).not.toContain(SECRET);
				expect(scope.resolvedFor).toContain("col_run");
			}
		);

		it("draws a variable that is not secret as sent", () => {
			scope.variables = { tenant: { value: SECRET, secret: false } };
			report.answer = { data: reportWithScriptRequest("pre") };
			append([step()]);
			render(<ConsoleTab />);
			fireEvent.click(summary());

			expect(screen.getByRole("button", { name: /POST/ }).textContent).toContain(SECRET);
		});
	});

	describe("a secret variable in the title's URL (#4058)", () => {
		const SECRET = "tenant-s3cr3t";
		const PLAIN = "plain-value";
		const urlWith = (value: string) => `https://api.test/orders?key=${value}`;
		const search = () => screen.getByRole("textbox", { name: "Search the console" });

		/** Where the secret is defined: each scope the title's masker reads. */
		const DEFINED_IN: [string, () => void][] = [
			["the globals", () => (scope.globals = { tenant: { value: SECRET, secret: true } })],
			[
				"the active environment",
				() => (scope.environment = { tenant: { value: SECRET, secret: true } }),
			],
			[
				"a collection the step's request is not in",
				() =>
					(scope.collections = [
						{ id: "col_other", variables: { tenant: { value: SECRET, secret: true } } },
					]),
			],
		];

		it.each(DEFINED_IN)("draws the marker for a secret defined in %s", (_name, define) => {
			define();
			append([step({ url: urlWith(SECRET) })]);
			render(<ConsoleTab />);

			expect(listedRows()[0]).toHaveTextContent(urlWith(WITHHELD_MARKER));
			expect(listedRows()[0]).not.toHaveTextContent(SECRET);
		});

		it.each(DEFINED_IN)(
			"finds nothing when searching the value of a secret in %s",
			(_n, define) => {
				define();
				append([step({ url: urlWith(SECRET) })]);
				render(<ConsoleTab />);

				fireEvent.change(search(), { target: { value: SECRET } });
				expect(screen.getByText("No rows match these filters.")).toBeInTheDocument();

				fireEvent.change(search(), { target: { value: "api.test/orders" } });
				expect(listedRows()).toHaveLength(1);
			}
		);

		it("draws a variable that is not secret as sent, and finds it", () => {
			scope.globals = { tenant: { value: PLAIN, secret: false } };
			scope.collections = [{ id: "col_a", variables: { tenant: { value: PLAIN } } }];
			append([step({ url: urlWith(PLAIN) })]);
			render(<ConsoleTab />);
			expect(listedRows()[0]).toHaveTextContent(urlWith(PLAIN));

			fireEvent.change(search(), { target: { value: PLAIN } });
			expect(listedRows()).toHaveLength(1);
		});

		it("does not hide the value of a secret row that is disabled", () => {
			scope.collections = [
				{
					id: "col_a",
					variables: { tenant: { value: SECRET, secret: true, enabled: false } },
				},
			];
			append([step({ url: urlWith(SECRET) })]);
			render(<ConsoleTab />);

			expect(listedRows()[0]).toHaveTextContent(urlWith(SECRET));
		});
	});

	it("matches the stored row on iteration and position, not on name", () => {
		report.answer = { data: storedReport() };
		append([step({ iteration: 1 })]);
		render(<ConsoleTab />);
		fireEvent.click(summary());

		expect(screen.queryByTestId("code-editor")).toBeNull();
		expect(screen.getByText("History has no stored copy of this step.")).toBeInTheDocument();
	});

	it("says the exchange arrives when the run ends, while the run is still streaming", () => {
		report.answer = { data: { results: [] } as unknown as RunReport };
		useScenarioRunStore.setState({ runId: "run_7", isStreaming: true });
		append([step()]);
		render(<ConsoleTab />);
		fireEvent.click(summary());

		expect(screen.getByText(/appear here once the run finishes/)).toBeInTheDocument();
	});

	it("says it is reading while the report loads", () => {
		report.answer = { isLoading: true };
		append([step()]);
		render(<ConsoleTab />);
		fireEvent.click(summary());

		expect(screen.getByText("Reading this step from History…")).toBeInTheDocument();
	});

	it("says why a read failed, and tries again on request", () => {
		report.answer = { error: new Error("Vayu's engine didn't respond") };
		append([step()]);
		render(<ConsoleTab />);
		fireEvent.click(summary());

		expect(screen.getByRole("alert")).toHaveTextContent(
			"Couldn't read this step from History - Vayu's engine didn't respond"
		);
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(report.refetch).toHaveBeenCalledTimes(1);
	});

	it("opens its run in History", () => {
		append([step()]);
		const openTab = vi.fn();
		useTabsStore.setState({ openTab });
		render(<ConsoleTab />);

		fireEvent.click(screen.getByRole("button", { name: "Open run" }));
		expect(openTab).toHaveBeenCalledWith({ type: "run", entityId: "run_7" });
	});
});

describe("a redirected exchange (#4009)", () => {
	const HOPS = [
		{
			status: 302,
			statusText: "Found",
			url: "https://alice:hop-pass@api.test/start?page=1",
			headerLines: [
				{ name: "Location", value: "https://api.test/final" },
				{ name: "Set-Cookie", value: "sid=hop-cookie; Path=/" },
			],
		},
	];
	const NOTE = "Phases are summed over 2 requests: 1 redirect and the final response.";
	const timing = { totalMs: 12, dnsMs: 1, connectMs: 1, tlsMs: 1, firstByteMs: 1, downloadMs: 1 };

	const expectHopsDrawn = () => {
		expect(screen.getByText("Redirects")).toBeInTheDocument();
		expect(screen.getByText("302 Found")).toBeInTheDocument();
		expect(
			screen.getByText("https://alice:<redacted>@api.test/start?page=1")
		).toBeInTheDocument();
		expect(screen.getByText("https://api.test/final")).toBeInTheDocument();
		expect(document.body).not.toHaveTextContent(/hop-pass|hop-cookie/);
		expect(screen.getByText(NOTE)).toBeInTheDocument();
	};

	it("lists a Send's hops, masked, and says the phases are summed", () => {
		append(
			sendConsoleRows({
				method: "GET",
				url: "https://api.test/start",
				response: { ...liveResponse(), timing, redirects: HOPS },
				secrets: [],
			})
		);
		render(<ConsoleTab />);
		fireEvent.click(screen.getByRole("button", { name: /api\.test\/start/ }));

		expectHopsDrawn();
	});

	it("lists a script request's hops as the engine masked them", () => {
		const hop = { ...HOPS[0], url: "https://alice:<redacted>@api.test/start?page=1" };
		hop.headerLines = [{ name: "Set-Cookie", value: "<redacted>" }, HOPS[0].headerLines[0]];
		append([
			{
				...(scriptRequest("https://api.test/start") as Extract<
					ConsoleRowInput,
					{ kind: "scriptRequest" }
				>),
				exchange: { requestHeaders: {}, responseHeaders: {}, timing, redirects: [hop] },
			},
		]);
		render(<ConsoleTab />);
		fireEvent.click(screen.getByRole("button", { name: /api\.test\/start/ }));

		expectHopsDrawn();
	});

	it("lists a step's stored hops, masked, and says the phases are summed", () => {
		const stored = storedReport();
		const trace = stored.results![0].trace as unknown as {
			response: Record<string, unknown>;
		} & Record<string, unknown>;
		trace.scriptMs = 5;
		trace.response = { ...trace.response, redirects: HOPS };
		report.answer = { data: stored };
		append([step()]);
		render(<ConsoleTab />);
		fireEvent.click(screen.getByRole("button", { name: /Get token/ }));

		expectHopsDrawn();
	});

	it("leaves a row that followed no redirect without a list or a note", () => {
		append(
			sendConsoleRows({
				method: "GET",
				url: "https://api.test/start",
				response: { ...liveResponse(), timing },
				secrets: [],
			})
		);
		render(<ConsoleTab />);
		fireEvent.click(screen.getByRole("button", { name: /api\.test\/start/ }));

		expect(screen.getByText("Timing breakdown")).toBeInTheDocument();
		expect(screen.queryByText("Redirects")).toBeNull();
		expect(screen.queryByText(/Phases are summed/)).toBeNull();
	});
});

describe("a row the reader opens while the list follows", () => {
	const VIEWPORT = 100;

	/** Two Sends in a list pinned to the end of 1000px of content; the newer one is the one clicked. */
	function followingList() {
		const resize = stubResizeObserver();
		append([send("https://api.test/older"), send("https://api.test/newer")]);
		render(<ConsoleTab />);
		const scroller = screen.getByRole("list", { name: "Console rows" }).parentElement!;
		const model = modelScroller(scroller, { height: 1000, viewport: VIEWPORT });
		append([line("tick")]);
		expect(model.top()).toBe(900);
		return { scroller, model, resize };
	}

	/**
	 * Click the newer Send. It sits low in the box and opens taller: the content grows by
	 * @p growth, and its bottom edge is below the viewport's by @p overflow once opened.
	 */
	function openNewer(model: ReturnType<typeof modelScroller>, growth: number, overflow: number) {
		model.setHeight(1000 + growth);
		placeInViewport(listedRows()[1], { top: VIEWPORT - 20, height: 20 + overflow });
		fireEvent.click(screen.getByRole("button", { name: /api\.test\/newer/ }));
	}

	it("scrolls the opened row into view inside the list's own scroller", () => {
		const { scroller, model } = followingList();

		openNewer(model, 60, 60);

		// The row's bottom is at 900 + 80 + 80 = 1060 in a viewport that ends at 1000.
		expect(model.scrollTo).toHaveBeenCalledTimes(1);
		expect(model.scrollTo.mock.contexts[0]).toBe(scroller);
		expect(model.scrollTo).toHaveBeenCalledWith({ top: 960 });
		expect(model.top()).toBe(960);
	});

	describe("a row taller than the list", () => {
		/** The newer Send opens to 220px in a 100px list; its summary sits @p summaryTop in the viewport. */
		function openTallerThanList(model: ReturnType<typeof modelScroller>, summaryTop: number) {
			const summary = screen.getByRole("button", { name: /api\.test\/newer/ });
			placeInViewport(summary, { top: summaryTop, height: 20 });
			openNewer(model, 200, 200);
		}

		it("leaves a summary that is in view where it is, rather than showing the row's bottom", () => {
			const { model } = followingList();

			openTallerThanList(model, VIEWPORT - 20);

			expect(model.scrollTo).not.toHaveBeenCalled();
			expect(model.top()).toBe(900);
		});

		it("brings a summary that is partly out of view into view, not the row's bottom", () => {
			const { model } = followingList();

			openTallerThanList(model, VIEWPORT - 10);

			expect(model.scrollTo).toHaveBeenCalledTimes(1);
			expect(model.scrollTo).toHaveBeenCalledWith({ top: 910 });
		});
	});

	it("does not pin to the end when the list resizes under the opened row", () => {
		const { model, resize } = followingList();
		openNewer(model, 60, 60);

		// The rows below settle to their real height a frame later.
		model.setHeight(1500);
		resize.fire();

		expect(model.top()).toBe(960);
	});

	it("stops following, so a row appended below the opened one leaves the reader where they are", () => {
		const { model } = followingList();
		openNewer(model, 60, 60);

		model.setHeight(1500);
		append([line("later")]);

		expect(model.top()).toBe(960);
	});

	it("stays off when the reveal itself lands at the end", () => {
		const { scroller, model } = followingList();
		// The row only just overflows, so the reveal ends at the end of the content.
		openNewer(model, 40, 40);
		expect(model.top()).toBe(940);
		fireEvent.scroll(scroller);

		model.setHeight(1500);
		append([line("later")]);

		expect(model.top()).toBe(940);
	});

	it("leaves the list where it is when the row closes", () => {
		const { model } = followingList();
		openNewer(model, 60, 60);
		model.scrollTo.mockClear();

		fireEvent.click(screen.getByRole("button", { name: /api\.test\/newer/ }));

		expect(model.scrollTo).not.toHaveBeenCalled();
	});

	it("keeps following the newest row when no row is opened", () => {
		const { model, resize } = followingList();

		model.setHeight(1500);
		resize.fire();
		expect(model.top()).toBe(1400);

		model.setHeight(1600);
		append([line("later")]);
		expect(model.top()).toBe(1500);
	});
});
