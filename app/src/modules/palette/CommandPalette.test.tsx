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
 * What the palette promises: the chord reaches it from anywhere, typing part of
 * a name finds the thing, Enter opens it, and Escape puts focus back where it
 * was.
 *
 * Two of those are guards against a specific way of failing:
 *
 * - **Capture phase.** Monaco consumes ⌘K as a chord prefix and stops it
 *   propagating, so a bubble-phase listener never sees the key while the caret
 *   is in an editor. The test dispatches through an element that calls
 *   `stopPropagation`, which is what an editor does; move the listener to the
 *   bubble and it fails.
 * - **Focus restoration.** Radix restores to a dialog's trigger, and a palette
 *   opened by a chord has none, so the module captures and restores it itself.
 *   Drop that and this fails with focus on `<body>` - which is what it did
 *   before the capture was added.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { screen, cleanup, waitFor, fireEvent, act } from "@testing-library/react";
import { render } from "@/test/render-with-tooltips";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { CommandPalette } from "./CommandPalette";
import { useImportModalStore, useLayoutStore, useTabsStore, useToastStore } from "@/stores";
import { useSettingsStore } from "@/modules/settings/settings-store";
import { useLiveCommandSurfaceStore, type CommandContext } from "@/lib/commands";
import { CLOSE_TAB_CHORD } from "@/constants/shortcuts";
import { tabElementId } from "@/components/layout/tab-aria";
import { BottomPanelButton } from "@/components/layout/BottomPanelButton";
import { RailButton } from "@/components/layout/RailButton";
import { regionProps } from "@/components/layout/region-focus";
import { BOTTOM_PANEL_LABEL } from "@/constants/layout";
import { formatNumber } from "@/lib/format-number";
import { chordKeys, isMac } from "@/lib/platform";
import { formatInstant } from "@/lib/time-value";
import { pluralize } from "@/modules/dashboard/utils/format";
import { PALETTE_GROUP_RENDER_LIMIT, RECENT_LIMIT } from "./ranking";

/**
 * The primary modifier as this platform sends it.
 *
 * The chord is `mod: "strict"` (#938): the platform's own modifier and not the
 * other one, so that Ctrl+K on a Mac stays the focused field's
 * kill-to-end-of-line. These cases used to hardcode `metaKey`, which is a host
 * assumption of the kind `platform.test.ts` exists to warn about - it passed on
 * Linux CI only because the modifier was lenient. The strict branches
 * themselves are asserted under a stubbed platform in
 * `CommandPalette.ctrl-k.test.tsx`.
 */
const MOD = isMac ? { metaKey: true } : { ctrlKey: true };

// `elements` and `auth` because every stored row carries them, and the run
// dialog's data-column audit (issue #2050) reads both.
const COLLECTIONS = [
	{ id: "c1", name: "Payments", parentId: undefined, elements: [] },
	{ id: "c2", name: "Auth", parentId: "c1", elements: [] },
];

const stored = { elements: [], auth: { mode: "none" } };
const REQUESTS = new Map([
	[
		"c1",
		[
			{
				id: "r1",
				collectionId: "c1",
				name: "Charge card",
				method: "POST",
				url: "/charges",
				...stored,
			},
			{
				id: "r2",
				collectionId: "c1",
				name: "Refund",
				method: "POST",
				url: "/refunds",
				...stored,
			},
		],
	],
	[
		"c2",
		[
			{
				id: "r3",
				collectionId: "c2",
				name: "Issue token",
				method: "GET",
				url: "/token",
				...stored,
			},
		],
	],
]);

/** Runs, newest-first, as the infinite query hands them over. */
let runPages: { data: { id: string; requestId: string | null; startTime: number }[] }[] = [
	{ data: [] },
];

vi.mock("@/queries", () => ({
	requestDetailOptions: () => ({
		queryKey: ["request"],
		queryFn: async () => undefined,
		enabled: false,
	}),
	runDetailOptions: () => ({ queryKey: ["run"], queryFn: async () => undefined, enabled: false }),
	useCollectionsQuery: () => ({ data: COLLECTIONS }),
	useMultipleCollectionRequests: () => ({ requestsByCollection: REQUESTS, isLoading: false }),
	// The run dialog's column audit reads whole rows (#2546).
	useFullCollectionRequests: () => ({ requestsByCollection: new Map(), isLoading: false }),
	useRunsQuery: () => ({ data: { pages: runPages } }),
	// The deep sources (phase 3). Their own behaviour lives in
	// `deep-sources.test.tsx`; here they only have to exist so the list renders.
	useConfigQuery: () => ({ data: { entries: [] } }),
	useEnvironmentsQuery: () => ({ data: [] }),
	useGlobalsQuery: () => ({ data: undefined }),
	useRunSearchQuery: () => ({ data: undefined, isError: false }),
	flattenRunPages: (data?: { pages: { data: unknown[] }[] }) =>
		data ? data.pages.flatMap((p) => p.data) : [],
	// Reached through the command surfaces the palette now hosts: the shared
	// new-request flow and the run dialog.
	useCreateRequestMutation: () => ({ mutateAsync: vi.fn() }),
	useCreateCollectionMutation: () => ({ mutateAsync: vi.fn() }),
	useStartScenarioRunMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useInboxesQuery: () => ({ data: [] }),
	useMockServersQuery: () => ({ data: [] }),
}));
vi.mock("@/hooks/useVariableResolver", () => ({
	useVariableResolver: () => ({ resolveString: (s: string) => s }),
}));

/**
 * The row no source produces yet: a command that also carries a recency stamp.
 * `ranking.ts` sends anything stamped to Recents (#1197), so such a row reaches
 * `PaletteRow` with a chord *and* an age to print - the collision the trailing
 * slots guard against (#1260). `commandItems` has no code path that writes
 * `recencyAt`, and that is the premise under test rather than an omission, so
 * the stamp is applied here, to one row, by id.
 */
const stampedCommand = vi.hoisted(() => ({ id: null as string | null, at: 0 }));

vi.mock("./sources/commandItems", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./sources/commandItems")>();
	return {
		commandItems: (ctx: CommandContext) =>
			actual
				.commandItems(ctx)
				.map((item) =>
					item.id === stampedCommand.id ? { ...item, recencyAt: stampedCommand.at } : item
				),
	};
});

/**
 * The two things `closeTabFromKeyboard` looks for in the strip, and nothing
 * else: a focusable element per open tab under the id the strip gives it, and
 * the "+" button. Rendered so the palette's own focus handling has real
 * elements to collide with.
 */
function StripStub() {
	const openTabs = useTabsStore((s) => s.openTabs);
	return (
		<div>
			{openTabs.map((tab) => (
				<button key={tab.id} id={tabElementId(tab.id)} role="tab" aria-label={tab.id} />
			))}
			<button data-tab-new aria-label="New tab" />
		</div>
	);
}

function renderPalette() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<QueryClientProvider client={client}>
			{/* A focusable neighbour, so "focus goes back where it was" has
			    somewhere to go back to. */}
			<input aria-label="outside" />
			<StripStub />
			<CommandPalette />
		</QueryClientProvider>
	);
}

/** Dispatch ⌘K the way an editor does: swallowed before it can bubble. */
function pressPaletteChordInsideAnEditor() {
	const editor = document.createElement("div");
	editor.addEventListener("keydown", (e) => e.stopPropagation());
	document.body.appendChild(editor);
	act(() =>
		editor.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "k",
				...MOD,
				bubbles: true,
				cancelable: true,
			})
		)
	);
	editor.remove();
}

/** Open it the way the store does, inside `act` so the dialog mounts. */
function open() {
	act(() => useLayoutStore.getState().setPaletteOpen(true));
}

/** The palette's search field. */
function input(): HTMLInputElement {
	return screen.getByPlaceholderText(/Search tabs/) as HTMLInputElement;
}

function typeQuery(text: string) {
	fireEvent.change(input(), { target: { value: text } });
}

/** Enter on the highlighted row - cmdk handles the key on its root. */
function pressEnter() {
	fireEvent.keyDown(input(), { key: "Enter" });
}

function pressKey(key: string) {
	fireEvent.keyDown(input(), { key });
}

/** The rows cmdk currently highlights, by their title. */
function highlightedRows(): string[] {
	return [...document.querySelectorAll("[cmdk-item][aria-selected='true']")].map(
		(el) => el.querySelector("span.flex-1")?.textContent ?? ""
	);
}

/** The rows under one heading, in visible order. */
function rowsUnder(heading: string): string[] {
	const group = screen.getByText(heading).closest("[cmdk-group]")!;
	return [...group.querySelectorAll("[cmdk-item]")].map(
		(el) => el.querySelector("span.flex-1")?.textContent ?? ""
	);
}

/** Every group heading on screen, in visible order. */
function headings(): string[] {
	return [...document.querySelectorAll("[cmdk-group-heading]")].map((el) => el.textContent ?? "");
}

/** Every result row on screen, in visible order. Escape rows are not results. */
function visibleRows(): string[] {
	return [...document.querySelectorAll("[cmdk-item]")]
		.filter((el) => el.closest("[cmdk-group]")?.querySelector("[cmdk-group-heading]"))
		.map((el) => el.querySelector("span.flex-1")?.textContent ?? "");
}

beforeEach(() => {
	// cmdk scrolls the highlighted row into view; jsdom has no such method.
	Element.prototype.scrollIntoView = vi.fn();
	runPages = [{ data: [] }];
	useLayoutStore.setState({ paletteOpen: false, drawerOpen: false, drawerView: "collections" });
	useTabsStore.setState({ openTabs: [], activeTabId: null, tabFocusedAt: {} });
	useImportModalStore.setState({ isOpen: false });
	useSettingsStore.setState({ selectedCategory: "appearance", highlightedKey: null });
	stampedCommand.id = null;
	useLiveCommandSurfaceStore.setState({
		startLoadTest: null,
		sendRequest: null,
		exportRun: null,
	});
});
afterEach(cleanup);

describe("the ⌘K chord", () => {
	it("opens the palette even when an editor swallows the key", () => {
		renderPalette();
		pressPaletteChordInsideAnEditor();
		expect(useLayoutStore.getState().paletteOpen).toBe(true);
	});

	it("closes it again, so the chord that opened it dismisses it", () => {
		renderPalette();
		pressPaletteChordInsideAnEditor();
		pressPaletteChordInsideAnEditor();
		expect(useLayoutStore.getState().paletteOpen).toBe(false);
	});

	it("ignores the key without the modifier, and ⇧⌘K", () => {
		renderPalette();
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", bubbles: true }));
		expect(useLayoutStore.getState().paletteOpen).toBe(false);
		window.dispatchEvent(
			new KeyboardEvent("keydown", { key: "K", ...MOD, shiftKey: true, bubbles: true })
		);
		expect(useLayoutStore.getState().paletteOpen).toBe(false);
	});

	it("matches the chord under Caps Lock, which reports an upper-case key", () => {
		renderPalette();
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "K", ...MOD, bubbles: true }));
		expect(useLayoutStore.getState().paletteOpen).toBe(true);
	});
});

describe("searching", () => {
	it("finds a request by part of its name and opens its tab on Enter", async () => {
		renderPalette();
		open();

		typeQuery("refu");
		pressEnter();

		const { openTabs, activeTabId } = useTabsStore.getState();
		expect(openTabs).toHaveLength(1);
		expect(openTabs[0]).toMatchObject({ type: "request", entityId: "r2" });
		expect(activeTabId).toBe(openTabs[0].id);
		// A pick always closes it - a palette left open over the thing it just
		// opened is in the way.
		expect(useLayoutStore.getState().paletteOpen).toBe(false);
	});

	it("finds a request by its URL, which its name need not mention", async () => {
		renderPalette();
		open();

		typeQuery("/token");
		expect(screen.getByText("Issue token")).toBeInTheDocument();
		expect(screen.queryByText("Charge card")).not.toBeInTheDocument();
	});

	it("shows a collection's path, so two same-named requests are told apart", async () => {
		renderPalette();
		open();
		// "Auth" is nested under "Payments", and its request says so.
		expect(screen.getByText("Payments / Auth")).toBeInTheDocument();
	});

	it("lets a long path give way to the name instead of taking the row (#3495)", () => {
		/*
		 * jsdom has no layout, so the rule is held as the classes that make it:
		 * a `shrink-0` subtitle kept its full width, `truncate` never engaged,
		 * and the title was squeezed to 0px beside it.
		 */
		renderPalette();
		open();

		const subtitle = screen.getByText("Payments / Auth");
		const subtitleClasses = (subtitle.getAttribute("class") ?? "").split(/\s+/);
		expect(subtitleClasses).toEqual(
			expect.arrayContaining(["min-w-0", "max-w-[50%]", "truncate"])
		);
		expect(subtitleClasses).not.toContain("shrink-0");

		const titleClasses = (screen.getByText("Issue token").getAttribute("class") ?? "").split(
			/\s+/
		);
		expect(titleClasses).toEqual(expect.arrayContaining(["min-w-[12ch]", "flex-1"]));
	});

	/*
	 * Saying so is half of it. A launcher that matched nothing offers what it
	 * can still do (#1177) - drop the verbs from the no-match branch of
	 * `ranking.ts` and the palette is a dead end again, which is what the second
	 * half of this asserts.
	 */
	it("says nothing matched, and offers the verbs instead of a dead end", async () => {
		renderPalette();
		open();
		typeQuery("zzzzz");

		expect(screen.getByText(/No matches for “zzzzz”/)).toBeInTheDocument();
		expect(rowsUnder("Quick actions")).toContain("Import collection");
		// Suggestions are not results: the announcement still says the query
		// narrowed everything away.
		expect(screen.getByText(/searchable results?$/).textContent).toBe(
			`0 searchable ${pluralize(0, "result")}`
		);
	});

	/*
	 * Enter on a miss (#3321). The verbs are an offer, and cmdk highlights the
	 * first row of whatever it is given - so Enter on "zzzzz" opened a new
	 * request. Drop the controlled `value` in `CommandPalette` and the first of
	 * these fails with "New request" highlighted.
	 */
	describe("when nothing matched", () => {
		it("highlights no suggestion, and Enter does nothing", () => {
			renderPalette();
			open();
			typeQuery("zzzzz");

			expect(highlightedRows()).toEqual([]);
			pressEnter();

			expect(useTabsStore.getState().openTabs).toHaveLength(0);
			expect(useImportModalStore.getState().isOpen).toBe(false);
			expect(useLayoutStore.getState().paletteOpen).toBe(true);
		});

		it("keeps no highlight as the query changes from one miss to another", () => {
			renderPalette();
			open();
			typeQuery("zzzzz");
			typeQuery("zzzzzz");

			expect(highlightedRows()).toEqual([]);
			pressEnter();
			expect(useLayoutStore.getState().paletteOpen).toBe(true);
		});

		it("runs a suggestion once the arrow keys have chosen it", () => {
			renderPalette();
			open();
			typeQuery("zzzzz");

			pressKey("ArrowDown");
			const [first] = highlightedRows();
			expect(first).toBe(rowsUnder("Quick actions")[0]);

			pressEnter();
			expect(useLayoutStore.getState().paletteOpen).toBe(false);
		});

		it("highlights the row the pointer moves onto, and Enter runs it", () => {
			renderPalette();
			open();
			typeQuery("zzzzz");
			const row = screen.getByText("Import collection").closest("[cmdk-item]")!;

			fireEvent.pointerMove(row);
			expect(highlightedRows()).toEqual(["Import collection"]);

			pressEnter();
			expect(useImportModalStore.getState().isOpen).toBe(true);
		});

		it.each([
			["Home", false],
			["End", false],
			["n", true],
			["j", true],
		])("chooses a suggestion on %s (ctrl %s), as cmdk moves the highlight", (key, ctrlKey) => {
			renderPalette();
			open();
			typeQuery("zzzzz");

			fireEvent.keyDown(input(), { key, ctrlKey });

			expect(highlightedRows()).toHaveLength(1);
		});

		it("does not take a bare letter or a modifier for choosing", () => {
			renderPalette();
			open();
			typeQuery("zzzzz");

			pressKey("j");
			pressKey("Shift");
			expect(highlightedRows()).toEqual([]);
		});

		it("asks again after the query changes", () => {
			renderPalette();
			open();
			typeQuery("zzzzz");
			pressKey("ArrowDown");
			expect(highlightedRows()).toHaveLength(1);

			typeQuery("zzzzzy");

			expect(highlightedRows()).toEqual([]);
			pressEnter();
			expect(useLayoutStore.getState().paletteOpen).toBe(true);
		});

		it("highlights the first row again once a query matches", () => {
			renderPalette();
			open();
			typeQuery("zzzzz");
			typeQuery("refu");

			expect(highlightedRows()).toEqual([visibleRows()[0]]);
			pressEnter();
			expect(useTabsStore.getState().openTabs).toHaveLength(1);
		});
	});

	/*
	 * The reported symptom (#1175), end to end. "theme" scores Theme mode at
	 * 0.99 and the request rows at 0.01-0.10, and the user saw the requests:
	 * the sections rendered in a fixed order no score could cross. Put the
	 * wrapper back in charge - drop the promotion in `ranking.ts` - and the
	 * first row is a request again.
	 */
	it("puts the setting a query names first, above better-placed sections", async () => {
		renderPalette();
		open();

		typeQuery("theme");

		expect(visibleRows()[0]).toBe("Theme mode");
		const headings = [...document.querySelectorAll("[cmdk-group-heading]")].map(
			(el) => el.textContent
		);
		expect(headings[0]).toBe("Top result");
	});

	/*
	 * The floor. Every request here matches "theme" only as scattered
	 * subsequence noise through a URL, which is how they outranked the setting
	 * in the first place - so none of them may render at all.
	 */
	it("does not render a row that matched only as subsequence noise", async () => {
		renderPalette();
		open();

		typeQuery("theme");

		expect(screen.queryByText("Charge card")).not.toBeInTheDocument();
		expect(screen.queryByText("Refund")).not.toBeInTheDocument();
		expect(screen.queryByText("Issue token")).not.toBeInTheDocument();
	});

	/*
	 * The announced count is the rendered count. It used to be summed from the
	 * pre-filter groups, so a typed query announced every row the sources had
	 * produced - the comment above it said as much and the line below did the
	 * opposite.
	 */
	it("announces the number of rows it actually rendered", async () => {
		renderPalette();
		open();

		typeQuery("theme");

		const announced = screen.getByText(/searchable results?$/).textContent ?? "";
		expect(announced).toBe(
			`${visibleRows().length} searchable ${pluralize(visibleRows().length, "result")}`
		);
	});

	it("switches to an open tab rather than opening a second one", async () => {
		useTabsStore.setState({
			openTabs: [
				{ id: "t1", type: "settings", entityId: null },
				{ id: "t2", type: "inbox", entityId: null },
			],
			activeTabId: "t2",
			tabFocusedAt: {},
		});
		renderPalette();
		open();

		typeQuery("Settings");
		pressEnter();

		const state = useTabsStore.getState();
		expect(state.openTabs).toHaveLength(2);
		expect(state.activeTabId).toBe("t1");
	});
});

describe("the empty query", () => {
	it("puts the most recently focused tab first", async () => {
		useTabsStore.setState({
			openTabs: [
				{ id: "t1", type: "settings", entityId: null },
				{ id: "t2", type: "inbox", entityId: null },
				{ id: "t3", type: "variables", entityId: null },
			],
			activeTabId: "t1",
			// Insertion order is t1, t2, t3; attention order is t2, t3, t1.
			tabFocusedAt: { t1: 1000, t2: 3000, t3: 2000 },
		});
		renderPalette();
		open();

		// Recency is what Recents is ordered by, and a dated row is lifted into
		// it - so this is where the attention order shows, rather than inside
		// Tabs as it did before the section existed.
		expect(rowsUnder("Recents")).toEqual(["Inbox", "Variables", "Settings"]);
	});

	it("puts the most recently sent request first", async () => {
		runPages = [
			{
				data: [
					{ id: "run2", requestId: "r2", startTime: 5000 },
					{ id: "run1", requestId: "r1", startTime: 1000 },
				],
			},
		];
		renderPalette();
		open();

		// Tree order is Charge card, Refund, Issue token; Refund ran last, and
		// Issue token has never run, so it is not recent at all.
		expect(rowsUnder("Recents")).toEqual(["Refund", "Charge card"]);
		expect(rowsUnder("Requests")).toEqual(["Issue token"]);
	});

	it("keeps the groups in a fixed order", async () => {
		useTabsStore.setState({
			openTabs: [{ id: "t1", type: "settings", entityId: null }],
			activeTabId: "t1",
			tabFocusedAt: {},
		});
		renderPalette();
		open();

		expect(screen.getByText("Tabs")).toBeInTheDocument();
		// Nothing here is dated - no focus time, no runs - so Recents is absent
		// and the verbs lead. "Commands" does not appear: on an empty query its
		// rows are Quick actions.
		expect(headings()).toEqual([
			"Quick actions",
			"Tabs",
			"Requests",
			"Collections",
			"Views",
			"Settings",
		]);
	});
});

/**
 * The launcher affordances (#1176): the two sections the empty query leads
 * with, the chord chips, and the hints under the list.
 *
 * The thing each of these is guarding is the same one the top result guards -
 * a section above the fixed order holds rows *lifted* out of the sections
 * below, never copied into it. Two rows carrying the same cmdk `value` both
 * read as selected, and both would be counted.
 */
describe("the launcher sections", () => {
	/** Three tabs and two sent requests: five dated rows, one short of the cap. */
	function withRecentActivity() {
		useTabsStore.setState({
			openTabs: [
				{ id: "t1", type: "settings", entityId: null },
				{ id: "t2", type: "inbox", entityId: null },
				{ id: "t3", type: "variables", entityId: null },
			],
			activeTabId: "t1",
			tabFocusedAt: { t1: 9000, t2: 8000, t3: 7000 },
		});
		runPages = [
			{
				data: [
					{ id: "run2", requestId: "r2", startTime: 5000 },
					{ id: "run1", requestId: "r1", startTime: 1000 },
				],
			},
		];
	}

	it("leads with Recents, then the verbs, above the fixed order", () => {
		withRecentActivity();
		renderPalette();
		open();

		expect(headings().slice(0, 2)).toEqual(["Recents", "Quick actions"]);
	});

	it("lifts a recent row out of its own section rather than copying it", () => {
		withRecentActivity();
		renderPalette();
		open();

		const rows = visibleRows();
		// A lifted row appears exactly once in the whole list. Only the request
		// names are asserted this way: a tab reads as its view does ("Inbox" is
		// both an open tab and the drawer view), so a count would be testing
		// that coincidence rather than the lift.
		for (const label of ["Refund", "Charge card"]) {
			expect(rows.filter((row) => row === label)).toHaveLength(1);
		}
		// The section a row was lifted from no longer lists it - and with every
		// tab dated, Tabs has nothing left to render at all.
		expect(screen.queryByText("Tabs")).not.toBeInTheDocument();
		expect(rowsUnder("Requests")).toEqual(["Issue token"]);
	});

	it("counts a lifted row once in the announcement", () => {
		withRecentActivity();
		renderPalette();
		open();

		const announced = screen.getByText(/^\d+ results?$/).textContent ?? "";
		expect(announced).toBe(
			`${visibleRows().length} ${pluralize(visibleRows().length, "result")}`
		);
	});

	it("caps Recents, keeping the newest", () => {
		useTabsStore.setState({
			openTabs: Array.from({ length: RECENT_LIMIT + 2 }, (_, i) => ({
				id: `t${i}`,
				type: "settings" as const,
				entityId: null,
			})),
			activeTabId: "t0",
			// t0 is the oldest, so the two oldest fall off the end of the cap.
			tabFocusedAt: Object.fromEntries(
				Array.from({ length: RECENT_LIMIT + 2 }, (_, i) => [`t${i}`, 1000 + i])
			),
		});
		renderPalette();
		open();

		expect(rowsUnder("Recents")).toHaveLength(RECENT_LIMIT);
		// The two that did not fit are still reachable, in the section they
		// were lifted from - a cap must not make a row unreachable.
		expect(rowsUnder("Tabs")).toHaveLength(2);
	});

	it("says how long ago a recent row was touched", () => {
		const fiveMinutesAgo = Date.now() - 5 * 60 * 1000;
		runPages = [{ data: [{ id: "run2", requestId: "r2", startTime: fiveMinutesAgo }] }];
		renderPalette();
		open();

		const row = screen.getByText("Refund").closest("[cmdk-item]")!;
		expect(row.textContent).toContain(formatInstant(fiveMinutesAgo, "relative"));
	});

	it("offers the verbs on an empty query and ranks them as Commands on a typed one", () => {
		renderPalette();
		open();

		expect(rowsUnder("Quick actions")).toContain("Import collection");
		expect(screen.queryByText("Commands")).not.toBeInTheDocument();

		typeQuery("import");
		expect(screen.queryByText("Quick actions")).not.toBeInTheDocument();
		expect(screen.queryByText("Recents")).not.toBeInTheDocument();
		expect(visibleRows()).toContain("Import collection");
	});

	/*
	 * Nothing here asserts a platform, for the reason `KeyboardShortcutsPanel`'s
	 * tests give: `chordKeys` answers differently on macOS and elsewhere, and the
	 * rule being held is that the row reads the chord the handler matches rather
	 * than spelling one of its own. So the caps are compared to what `chordKeys`
	 * returns for that same chord, which fails on a hardcoded string, on
	 * `formatChord`'s single joined cap, and on the wrong chord.
	 */
	it("prints a row's chord as key-caps, one Kbd per key", () => {
		useTabsStore.setState({
			openTabs: [{ id: "t1", type: "inbox", entityId: null }],
			activeTabId: "t1",
			tabFocusedAt: {},
		});
		renderPalette();
		open();

		const row = screen.getByText('Close "Inbox"').closest("[cmdk-item]")!;
		const caps = [...row.querySelectorAll("kbd")].map((el) => el.textContent);
		expect(caps).toEqual(chordKeys(CLOSE_TAB_CHORD));
	});

	it("prints no caps on a row no chord runs", () => {
		renderPalette();
		open();

		// The registry binds no chord to importing - and a made-up one on screen
		// is worse than none, since nothing would answer it.
		const row = screen.getByText("Import collection").closest("[cmdk-item]")!;
		expect(row.querySelectorAll("kbd")).toHaveLength(0);
	});

	it("prints the chord and not the age on a Recents row carrying both", () => {
		const fiveMinutesAgo = Date.now() - 5 * 60 * 1000;
		useTabsStore.setState({
			openTabs: [{ id: "t1", type: "inbox", entityId: null }],
			activeTabId: "t1",
			tabFocusedAt: {},
		});
		stampedCommand.id = "command:close-tab";
		stampedCommand.at = fiveMinutesAgo;
		renderPalette();
		open();

		// The stamp is what put it in Recents, and no other row is dated.
		expect(rowsUnder("Recents")).toEqual(['Close "Inbox"']);

		const row = screen.getByText('Close "Inbox"').closest("[cmdk-item]")!;
		const caps = [...row.querySelectorAll("kbd")].map((el) => el.textContent);
		expect(caps).toEqual(chordKeys(CLOSE_TAB_CHORD));
		// Drop the `!item.shortcut` guard in `PaletteRow` and this is the line
		// that reds: both slots draw, each with its own `ml-auto`, so the age
		// no longer pushes right and the row reads `⌘W  5 minutes ago` with the
		// spacing of neither.
		expect(row.textContent).not.toContain(formatInstant(fiveMinutesAgo, "relative"));
	});

	it("puts the keyboard hints outside the band that scrolls", () => {
		renderPalette();
		open();

		const footer = document.querySelector('[data-slot="command-footer"]')!;
		expect(footer).toBeInTheDocument();
		expect(footer.textContent).toContain("Navigate");
		// Inside `CommandList` the hints would scroll away with the results
		// they describe - which is the whole reason the band exists (#773).
		expect(footer.closest('[data-slot="command-list"]')).toBeNull();
	});
});

/**
 * How much of the list is on screen (#1177). The primitive's 300px showed about
 * six rows at the old density, so the Settings section a query named sat below
 * the fold with nothing saying it was there - the search fix put the right row
 * first, and this is what makes the rest of the answer visible.
 */
describe("the list's height", () => {
	it("caps the list at about eleven rows, and at 60vh before that", () => {
		renderPalette();
		open();

		const list = document.querySelector('[data-slot="command-list"]')!;
		const cls = (list.getAttribute("class") ?? "").split(/\s+/);
		expect(cls).toContain("max-h-[min(400px,60vh)]");
		// tailwind-merge has to have dropped the primitive's own cap, or both
		// declarations ship and the smaller one wins on source order.
		expect(cls).not.toContain("max-h-[300px]");
	});

	it("pins the row padding the row count is counted in", () => {
		/*
		 * The cap is one input to "about eleven rows"; the row's own height is
		 * the other, and a padding change would halve the visible count with the
		 * assertion above still green - jsdom has no layout, so nothing here can
		 * measure the rows themselves. So pin the padding they are drawn with:
		 * `CommandItem`'s `px-2 py-1.5` is the row measured at 30.0px in
		 * Chromium, read off a rendered palette row rather than the primitive,
		 * since a caller's
		 * `className` goes through tailwind-merge and can replace it - which is
		 * exactly what `command.chrome.test.tsx`'s density read of the bare
		 * primitive cannot see.
		 *
		 * The row *count* itself stays a manual measurement: eleven rows and two
		 * headings in Chromium at a 768px window, nine at 600px (#1177).
		 */
		renderPalette();
		open();

		const row = document.querySelector('[data-slot="command-item"]');
		expect(row).not.toBeNull();
		const cls = (row?.getAttribute("class") ?? "").split(/\s+/);
		expect(cls).toContain("px-2");
		expect(cls).toContain("py-1.5");
	});
});

/**
 * The registry's half of the palette. The point of these is that the palette
 * *offers* the roster and runs it - the commands themselves are held to their
 * behaviour in `lib/commands/registry.test.ts`, and duplicating that here would
 * be two tests for one rule.
 */
describe("commands", () => {
	it("finds a command by name and performs it on Enter", () => {
		renderPalette();
		open();

		typeQuery("import");
		pressEnter();

		expect(useImportModalStore.getState().isOpen).toBe(true);
		expect(useLayoutStore.getState().paletteOpen).toBe(false);
	});

	it("finds a settings section by name and reveals it", () => {
		renderPalette();
		open();

		typeQuery("notificat");
		pressEnter();

		expect(useSettingsStore.getState().selectedCategory).toBe("notifications");
		expect(useTabsStore.getState().openTabs[0]).toMatchObject({ type: "settings" });
	});

	it("offers the collection command only while a collection tab is active", () => {
		renderPalette();
		open();
		expect(screen.queryByText(/^Run "/)).not.toBeInTheDocument();
		cleanup();

		useTabsStore.setState({
			openTabs: [{ id: "t1", type: "collection", entityId: "c1" }],
			activeTabId: "t1",
			tabFocusedAt: {},
		});
		renderPalette();
		open();
		// Named after its target, so Enter holds no surprise.
		expect(screen.getByText('Run "Payments"')).toBeInTheDocument();
	});

	/*
	 * The join the two ends cannot prove on their own: the registry declares the
	 * command available when a surface exists, the builder publishes one, and this
	 * hook is what carries the second to the first. Drop the merge in
	 * `useCommandSurfaces` and the row never appears. One case per live slot;
	 * `sendRequest` is the second (#1243).
	 */
	it.each([
		["startLoadTest", "Load test"],
		["sendRequest", "Send"],
	] as const)(
		"offers the %s command only while a mounted builder contributes it",
		(slot, verb) => {
			useTabsStore.setState({
				openTabs: [{ id: "t1", type: "request", entityId: "r1" }],
				activeTabId: "t1",
				tabFocusedAt: {},
			});
			renderPalette();
			open();
			// Named after the tab, like the other contextual commands. The request
			// query is stubbed empty here, so the strip calls this tab "Request".
			expect(screen.queryByText(`${verb} "Request"`)).not.toBeInTheDocument();
			cleanup();

			const invoked = vi.fn();
			useLiveCommandSurfaceStore.setState({ [slot]: invoked });
			renderPalette();
			open();
			expect(screen.getByText(`${verb} "Request"`)).toBeInTheDocument();

			typeQuery(`${verb} "Req`);
			pressEnter();

			expect(invoked).toHaveBeenCalledTimes(1);
			expect(useLayoutStore.getState().paletteOpen).toBe(false);
		}
	);

	/*
	 * The third slot (#2139): a finished run's Export menu contributes it, and
	 * the row hands its action to that handler. Drop the `exportRun` merge in
	 * `useCommandSurfaces` and the row never appears.
	 */
	it("offers the run-export command only while a mounted Export menu contributes it", () => {
		useTabsStore.setState({
			openTabs: [{ id: "t1", type: "run", entityId: "run_1" }],
			activeTabId: "t1",
			tabFocusedAt: {},
		});
		renderPalette();
		open();
		// The run query is stubbed empty here, so the strip calls this tab "Run".
		expect(screen.queryByText('Save "Run" as JSON')).not.toBeInTheDocument();
		cleanup();

		const invoked = vi.fn();
		useLiveCommandSurfaceStore.setState({ exportRun: invoked });
		renderPalette();
		open();
		expect(screen.getByText('Save "Run" as JSON')).toBeInTheDocument();

		typeQuery('Save "Run" as');
		pressEnter();

		expect(invoked).toHaveBeenCalledTimes(1);
		expect(invoked.mock.calls[0][0]).toMatchObject({ id: "save-json", delivery: "save" });
		expect(useLayoutStore.getState().paletteOpen).toBe(false);
	});

	/*
	 * The join the registry test cannot see (#2047): the line is the tab
	 * strip's descriptor, carried by `useCommandContext`, and the copy is the
	 * palette host's `useCopy`. Drop either and the row never appears.
	 */
	it("copies the active tab's reference, and offers nothing on a tab that names none", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		useToastStore.setState({ toasts: [] });

		useTabsStore.setState({
			openTabs: [{ id: "t1", type: "settings", entityId: null }],
			activeTabId: "t1",
			tabFocusedAt: {},
		});
		renderPalette();
		open();
		expect(screen.queryByText(/for agent$/)).not.toBeInTheDocument();
		cleanup();

		useTabsStore.setState({
			openTabs: [{ id: "t1", type: "collection", entityId: "c1" }],
			activeTabId: "t1",
			tabFocusedAt: {},
		});
		renderPalette();
		open();
		typeQuery('Copy "Pay');
		pressEnter();

		await waitFor(() =>
			expect(writeText).toHaveBeenCalledWith('Vayu collection "Payments" (c1)')
		);
		await waitFor(() =>
			expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual([
				"Reference copied",
			])
		);
	});

	it("keeps the run dialog on screen after the pick closes the palette", () => {
		useTabsStore.setState({
			openTabs: [{ id: "t1", type: "collection", entityId: "c1" }],
			activeTabId: "t1",
			tabFocusedAt: {},
		});
		renderPalette();
		open();

		typeQuery('Run "Pay');
		pressEnter();

		// The dialog is hosted beside the palette, not inside it - inside, the
		// pick that opened it would unmount it in the same commit.
		expect(useLayoutStore.getState().paletteOpen).toBe(false);
		expect(screen.getByRole("dialog", { name: /Run Payments/ })).toBeInTheDocument();
	});
});

describe("closing", () => {
	it("puts focus back where it was", async () => {
		renderPalette();
		const outside = screen.getByLabelText("outside");
		outside.focus();
		expect(document.activeElement).toBe(outside);

		open();
		expect(input()).toBeInTheDocument();
		fireEvent.keyDown(document, { key: "Escape" });

		await waitFor(() => expect(useLayoutStore.getState().paletteOpen).toBe(false));
		await waitFor(() => expect(document.activeElement).toBe(outside));
	});

	/*
	 * A palette command closes the dialog and runs as it goes, so the close-tab
	 * hand-off (#3401) has to survive the dialog's own focus handling: the focus
	 * trap that holds focus inside while the palette is open, and the restore
	 * above that returns to whatever was focused before it opened.
	 */
	describe("Close tab", () => {
		const TABS = [
			{ id: "t1", type: "welcome", entityId: null },
			{ id: "t2", type: "settings", entityId: null },
		] as const;

		function pickCloseTab() {
			open();
			typeQuery("close");
			act(() => {
				screen.getByText('Close "Settings"').click();
			});
		}

		it("leaves focus on the replacement tab when focus was outside the strip", async () => {
			useTabsStore.setState({ openTabs: [...TABS], activeTabId: "t2" });
			renderPalette();
			// Connected after the close, so the restore has a target to take focus to.
			screen.getByLabelText("outside").focus();

			pickCloseTab();

			await waitFor(() => expect(useLayoutStore.getState().paletteOpen).toBe(false));
			expect(useTabsStore.getState().activeTabId).toBe("t1");
			await waitFor(() =>
				expect(document.activeElement).toBe(document.getElementById(tabElementId("t1")))
			);
		});

		it("leaves focus on the replacement tab when the closed tab held focus", async () => {
			useTabsStore.setState({ openTabs: [...TABS], activeTabId: "t2" });
			renderPalette();
			document.getElementById(tabElementId("t2"))!.focus();

			pickCloseTab();

			await waitFor(() => expect(useLayoutStore.getState().paletteOpen).toBe(false));
			await waitFor(() =>
				expect(document.activeElement).toBe(document.getElementById(tabElementId("t1")))
			);
		});

		it("leaves focus on the New tab button when it closes the last tab", async () => {
			useTabsStore.setState({
				openTabs: [{ id: "t2", type: "settings", entityId: null }],
				activeTabId: "t2",
			});
			renderPalette();
			screen.getByLabelText("outside").focus();

			pickCloseTab();

			await waitFor(() => expect(useLayoutStore.getState().paletteOpen).toBe(false));
			await waitFor(() =>
				expect(document.activeElement).toBe(screen.getByLabelText("New tab"))
			);
		});
	});

	/*
	 * The palette closes before the command runs and restores focus to where it was, so a panel
	 * command meets focus back inside the panel it closes (#4222) and hands it to the toggle.
	 */
	describe("Show or hide a panel", () => {
		type OpenFlag = "drawerOpen" | "contextBarOpen" | "bottomPanelOpen";

		interface PanelCase {
			panel: string;
			title: string;
			openFlag: OpenFlag;
			region: "drawer" | "context" | "bottom-panel";
			/** The accessible name of the control that toggles the panel. */
			toggleName: string;
		}

		const CASES: PanelCase[] = [
			{
				panel: "sidebar",
				title: "Show or hide the sidebar",
				openFlag: "drawerOpen",
				region: "drawer",
				toggleName: "left rail",
			},
			{
				panel: "context bar",
				title: "Show or hide the context bar",
				openFlag: "contextBarOpen",
				region: "context",
				toggleName: "right rail",
			},
			{
				panel: "console",
				title: `Show or hide the ${BOTTOM_PANEL_LABEL.toLowerCase()}`,
				openFlag: "bottomPanelOpen",
				region: "bottom-panel",
				toggleName: BOTTOM_PANEL_LABEL,
			},
		];

		/** The panel's band, present only while its flag is set, as a closed panel is not drawn. */
		function PanelStandIn({ c }: { c: PanelCase }) {
			const open = useLayoutStore((s) => s[c.openFlag]);
			return open ? (
				<section aria-label={`${c.panel} stand-in`} {...regionProps(c.region)}>
					<button>inside the panel</button>
				</section>
			) : null;
		}

		/** The real Dock button for the console, a real rail button for the two side panels. */
		function Toggle({ c }: { c: PanelCase }) {
			if (c.region === "bottom-panel") return <BottomPanelButton />;
			return (
				<RailButton
					side={c.region === "drawer" ? "left" : "right"}
					variant="tile"
					label={c.toggleName}
					active
					tabIndex={0}
					onClick={() => {}}
				>
					<span />
				</RailButton>
			);
		}

		function renderWithPanel(c: PanelCase) {
			return render(
				<QueryClientProvider client={new QueryClient()}>
					<input aria-label="outside" />
					<PanelStandIn c={c} />
					<Toggle c={c} />
					<CommandPalette />
				</QueryClientProvider>
			);
		}

		function pickToggle(c: PanelCase) {
			open();
			typeQuery(c.title);
			act(() => {
				screen.getByText(c.title).click();
			});
		}

		function openOnly(flag: OpenFlag) {
			useLayoutStore.setState({
				drawerOpen: false,
				contextBarOpen: false,
				bottomPanelOpen: false,
				[flag]: true,
			});
		}

		it.each(CASES)(
			"leaves focus on the $panel's toggle when focus was inside it",
			async (c) => {
				openOnly(c.openFlag);
				renderWithPanel(c);
				screen.getByRole("button", { name: "inside the panel" }).focus();

				pickToggle(c);

				await waitFor(() => expect(useLayoutStore.getState()[c.openFlag]).toBe(false));
				await waitFor(() =>
					expect(document.activeElement).toBe(
						screen.getByRole("button", { name: c.toggleName })
					)
				);
			}
		);

		it.each(CASES)("leaves focus where it was when it was outside the $panel", async (c) => {
			openOnly(c.openFlag);
			renderWithPanel(c);
			const outside = screen.getByLabelText("outside");
			outside.focus();

			pickToggle(c);

			await waitFor(() => expect(useLayoutStore.getState()[c.openFlag]).toBe(false));
			await waitFor(() => expect(document.activeElement).toBe(outside));
		});
	});

	it("starts empty on the next open rather than restoring the last query", async () => {
		renderPalette();
		open();
		typeQuery("refu");
		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(useLayoutStore.getState().paletteOpen).toBe(false));

		pressPaletteChordInsideAnEditor();
		expect(input().value).toBe("");
	});
});

describe("cost", () => {
	it("renders no results at all while shut", () => {
		renderPalette();
		expect(screen.queryByText("Views")).not.toBeInTheDocument();
	});
});

/**
 * A workspace of thousands of requests (#2545). The ranking sees all of them
 * and the list mounts a bounded number of rows; the group says how many it left
 * out. The fixture is the issue's 5,001 because the property under test is that
 * the mounted count does not follow the data - a fixture one step past the cap
 * would pass a cap of 5,000 too. Ranking it costs milliseconds, and it is the
 * rows that are capped, not the scoring.
 */
describe("a workspace with thousands of requests", () => {
	const BULK = 5001;
	const original = REQUESTS.get("c1")!;
	const bulk = Array.from({ length: BULK }, (_, n) => ({
		id: `bulk-${n}`,
		collectionId: "c1",
		name: `Bulk ${n}`,
		method: "GET",
		url: `/bulk/${n}`,
		...stored,
	}));
	const requestTotal = [...REQUESTS.values()].flat().length + BULK;

	beforeEach(() => REQUESTS.set("c1", [...original, ...bulk]));
	afterEach(() => REQUESTS.set("c1", original));

	/** The line a capped group closes with, or null when no group is capped. */
	function moreRow(): HTMLElement | null {
		return screen.queryByText(/ more - keep typing$/);
	}

	it("mounts a bounded number of rows on open, and says how many it left out", () => {
		renderPalette();
		open();

		// The fixture really is that large, so a bound over an empty list cannot pass.
		expect(requestTotal).toBeGreaterThan(5000);
		expect(document.querySelectorAll("[cmdk-item]").length).toBeLessThan(150);
		expect(rowsUnder("Requests")).toHaveLength(PALETTE_GROUP_RENDER_LIMIT);
		expect(moreRow()?.textContent).toBe(
			`${formatNumber(requestTotal - PALETTE_GROUP_RENDER_LIMIT)} more - keep typing`
		);
	});

	it("stays bounded under a one-letter query, which matches nearly every row", () => {
		renderPalette();
		open();

		typeQuery("b");

		expect(document.querySelectorAll("[cmdk-item]").length).toBeLessThan(150);
		expect(moreRow()).toBeInTheDocument();
		// Every matched row is announced, the unrendered ones included.
		expect(screen.getByText(/searchable results?$/).textContent).toMatch(/^[5-9]\d{3} /);
	});

	it("puts no more-row in reach of the arrow keys or Enter", () => {
		renderPalette();
		open();
		typeQuery("Bulk");

		const more = moreRow()!;
		expect(more.closest("[cmdk-item]")).toBeNull();

		// End goes to the last row cmdk can select; the arrow below it has
		// nowhere further to go, because the more-row is not a row.
		fireEvent.keyDown(input(), { key: "End" });
		fireEvent.keyDown(input(), { key: "ArrowDown" });
		const selected = document.querySelector("[cmdk-item][aria-selected='true']")!;
		const rows = document.querySelectorAll("[cmdk-item]");
		const lastRow = rows[rows.length - 1];
		expect(selected).toBe(lastRow);
		expect(more.contains(selected)).toBe(false);

		pressEnter();
		const { openTabs } = useTabsStore.getState();
		expect(openTabs).toHaveLength(1);
		expect(openTabs[0]).toMatchObject({ type: "request" });
		expect(openTabs[0].entityId).toMatch(/^bulk-\d+$/);
	});

	it("does nothing when the more-row is clicked", () => {
		renderPalette();
		open();
		typeQuery("Bulk");

		fireEvent.click(moreRow()!);

		expect(useTabsStore.getState().openTabs).toHaveLength(0);
		expect(useLayoutStore.getState().paletteOpen).toBe(true);
	});

	it("renders no more-row when nothing is left out", () => {
		renderPalette();
		open();

		typeQuery("Refund");

		expect(moreRow()).not.toBeInTheDocument();
	});
});
