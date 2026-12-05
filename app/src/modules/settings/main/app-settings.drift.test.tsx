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
 * The app-settings catalogue and the panels have to agree on two things, and
 * both used to be able to drift:
 *
 * - **Where a result lands.** `anchor` is the `data-setting-anchor` the panel
 *   puts on the block; rename a card, move a row into another panel, delete a
 *   setting, and search keeps offering a result that lands on nothing.
 * - **What it is called.** The catalogue used to hand-write a second copy of the
 *   heading, so rewording a card on screen left search offering the old name.
 *   The panels now render `appSetting("<anchor>").label`, and this file checks
 *   that they really do - a heading typed back into a panel as a literal is the
 *   regression, and it is the one a reviewer reads straight past.
 *
 * Both hold for the Cards an engine category renders (`ENGINE_CATEGORY_CARDS`)
 * as well: the catalogue files them under the engine
 * category, and the same two checks run over what that category renders.
 *
 * Rendered rather than source-scanned, because both the anchor and the label
 * arrive through props (the `NumberSettingRow` and `ToggleRow` rows do) and no
 * scan of a panel file would see them.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render as renderBare, cleanup } from "@testing-library/react";
import type { ReactElement } from "react";
import { TooltipProvider } from "@/components/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { APP_SETTINGS } from "./app-settings";
import { APP_SETTINGS_PANELS } from "./app-panels";
import { APP_PANEL_COMPONENTS } from "./app-panel-components";
import { ENGINE_SETTINGS_CATEGORIES } from "../engine-categories";
import { ENGINE_CATEGORY_CARDS } from "./engine-category-cards";

/**
 * The app mounts one `TooltipProvider` at its root (`main.tsx`), so a panel
 * rendered bare is in a state the app is never in - and since #1690 a gated
 * control inside one carries a real tooltip, which throws without it. Every
 * render in this file goes through the provider, the way the app does.
 */
function render(ui: ReactElement, options?: Parameters<typeof renderBare>[1]) {
	return renderBare(ui, { wrapper: TooltipProvider, ...options });
}

// The panels reach outside Settings for three things, none of them the subject:
// the engine's run store, its cookie jar, and the Electron updater bridge.
vi.mock("@/queries/runs", () => ({
	useRunsCountQuery: () => ({ data: 0 }),
	useInvalidateRuns: () => vi.fn(),
}));
vi.mock("@/queries", () => ({
	useCookiesQuery: () => ({ data: [], isLoading: false, error: null }),
	useClearCookiesMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useEnvironmentsQuery: () => ({ data: [], isLoading: false, error: null }),
	useConfigQuery: () => ({ data: { entries: [] }, isLoading: false, error: null }),
	useUpdateConfigMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
	// Settings > Files lists and edits the engine's allowed folders.
	useFileRootsQuery: () => ({ data: [], isLoading: false, isError: false }),
	useAllowChosenFolderMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useDeleteFileRootMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
	// Network & connectivity's client-certificate registry, one of the engine
	// category Cards rendered below.
	useClientCertificatesQuery: () => ({ data: [], isError: false }),
	useCreateClientCertificateMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useDeleteClientCertificateMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useRestoreTrashMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

beforeEach(cleanup);

function renderPanel(Component: React.ComponentType) {
	const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<QueryClientProvider client={qc}>
			<Component />
		</QueryClientProvider>
	);
}

/**
 * What the block calls itself on screen.
 *
 * A settings block heading is one of four shapes and the block cannot say which
 * it is, so they are tried in the order a reader's eye takes them: a row that
 * *is* the setting names itself (`data-setting-row`, written from the same prop
 * the row prints), then a card's title, then a sub-block's eyebrow, then a row
 * nested inside the block. Order matters - a card holds rows, so the card's own
 * title has to win over the first row inside it.
 *
 * Compared exactly rather than by substring: "Theme Modes" contains "Theme
 * Mode", and a guard that accepts that is not a guard.
 */
function blockHeading(block: Element): string | null {
	const own = block.getAttribute("data-setting-row");
	if (own !== null) return own;
	const titled = block.querySelector('[data-slot="card-title"], [data-slot="eyebrow"]');
	if (titled) return titled.textContent?.trim() ?? "";
	const row = block.querySelector("[data-setting-row]");
	return row === null ? null : (row.getAttribute("data-setting-row") ?? "");
}

/** The `data-setting-anchor` values on screen. */
function renderedAnchors(container: HTMLElement): Set<string | null> {
	return new Set(
		[...container.querySelectorAll("[data-setting-anchor]")].map((el) =>
			el.getAttribute("data-setting-anchor")
		)
	);
}

/**
 * Assert the block for each declared setting is headed by the catalogue's label,
 * and return how many it checked so the caller can guard against checking none.
 * `ownerLabel` is the panel or engine category the blocks were rendered under.
 */
function expectBlocksHeadedByCatalogue(
	container: HTMLElement,
	declared: readonly (typeof APP_SETTINGS)[number][],
	ownerLabel: string
): number {
	let checked = 0;
	for (const setting of declared) {
		const block = container.querySelector(`[data-setting-anchor="${setting.anchor}"]`);
		// The anchor test owns the missing-block failure; skipping here keeps one
		// defect from failing two tests with two stories.
		if (block === null) continue;

		// A panel-level anchor is headed by the pane's band, not by a card
		// inside the panel: the catalogue label and the panel label are the
		// same string (Keyboard shortcuts is the only one), and a card
		// repeating it was the double heading issue #1688 removed. The band
		// half is asserted in SettingsMain.panel-heading.test.tsx, which
		// renders it - this file renders the panel alone, so the heading it
		// is looking for is genuinely elsewhere rather than missing.
		if (setting.label === ownerLabel) {
			checked += 1;
			continue;
		}

		const heading = blockHeading(block);
		expect(
			heading,
			`${ownerLabel}: the block for "${setting.anchor}" prints no heading a search result could be checked against - it needs a CardTitle, an Eyebrow or a named row`
		).not.toBeNull();
		expect(
			heading,
			`${ownerLabel}: search offers "${setting.label}" for "${setting.anchor}" but the block is headed "${heading}" - it should render appSetting("${setting.anchor}").label`
		).toBe(setting.label);
		checked += 1;
	}
	return checked;
}

describe("the app settings catalogue", () => {
	it("describes something - the guard is worthless against an empty list", () => {
		expect(APP_SETTINGS.length).toBeGreaterThan(20);
	});

	it("gives every setting a unique anchor", () => {
		// Two settings sharing an anchor means one of them can never be revealed:
		// `querySelector` stops at the first.
		const anchors = APP_SETTINGS.map((s) => s.anchor);
		expect(new Set(anchors).size).toBe(anchors.length);
	});

	it("names a panel or an engine category that exists for every setting", () => {
		const owners = new Set<string>([
			...APP_SETTINGS_PANELS.map((p) => p.id),
			...ENGINE_SETTINGS_CATEGORIES.map((c) => c.id),
		]);
		for (const setting of APP_SETTINGS) {
			expect(owners.has(setting.panel)).toBe(true);
		}
	});

	it.each(APP_SETTINGS_PANELS.map((p) => [p.id, p] as const))(
		"renders every anchor the catalogue declares for %s",
		(id, panel) => {
			const declared = APP_SETTINGS.filter((s) => s.panel === id);
			// Every panel holds settings; a panel with none declared is a whole
			// screen missing from search, which is the bug this file guards.
			expect(declared.length).toBeGreaterThan(0);

			const { container } = renderPanel(APP_PANEL_COMPONENTS[panel.id]);
			const rendered = renderedAnchors(container);

			for (const setting of declared) {
				expect(
					rendered.has(setting.anchor),
					`${panel.label} declares "${setting.anchor}" (${setting.label}) but renders no such data-setting-anchor`
				).toBe(true);
			}
		}
	);

	it.each(APP_SETTINGS_PANELS.map((p) => [p.id, p] as const))(
		"prints the catalogue's label as the heading of every block in %s",
		(id, panel) => {
			const declared = APP_SETTINGS.filter((s) => s.panel === id);
			const { container } = renderPanel(APP_PANEL_COMPONENTS[panel.id]);

			const checked = expectBlocksHeadedByCatalogue(container, declared, panel.label);

			// Guards the guard: a resolver that quietly found nothing would pass
			// every assertion above by never running one.
			expect(checked).toBe(declared.length);
		}
	);

	const ENGINE_CATEGORIES_WITH_CARDS = ENGINE_SETTINGS_CATEGORIES.filter(
		(c) => ENGINE_CATEGORY_CARDS[c.id] !== undefined
	);

	/** What the engine settings view renders for a category's cards, in order. */
	function renderCards(cards: readonly React.ComponentType[]) {
		return renderPanel(() => (
			<>
				{cards.map((Card, index) => (
					<Card key={index} />
				))}
			</>
		));
	}

	describe("the Cards of an engine category", () => {
		it("exist - the guard is worthless against an empty list", () => {
			expect(ENGINE_CATEGORIES_WITH_CARDS.length).toBeGreaterThan(0);
		});

		it.each(ENGINE_CATEGORIES_WITH_CARDS.map((c) => [c.id, c] as const))(
			"renders every anchor the catalogue declares for %s",
			(id, category) => {
				const declared = APP_SETTINGS.filter((s) => s.panel === id);
				expect(declared.length).toBeGreaterThan(0);

				const { container } = renderCards(ENGINE_CATEGORY_CARDS[id] ?? []);
				const rendered = renderedAnchors(container);

				// The other direction: a Card with no catalogue entry is a block search
				// cannot find.
				const declaredAnchors = new Set<string | null>(declared.map((s) => s.anchor));
				for (const anchor of rendered) {
					expect(
						declaredAnchors.has(anchor),
						`${category.label} renders "${anchor}" but the catalogue has no entry for it`
					).toBe(true);
				}

				for (const setting of declared) {
					expect(
						rendered.has(setting.anchor),
						`${category.label} declares "${setting.anchor}" (${setting.label}) but its Cards render no such data-setting-anchor`
					).toBe(true);
				}
			}
		);

		it.each(ENGINE_CATEGORIES_WITH_CARDS.map((c) => [c.id, c] as const))(
			"prints the catalogue's label as the heading of every Card in %s",
			(id, category) => {
				const declared = APP_SETTINGS.filter((s) => s.panel === id);
				const { container } = renderCards(ENGINE_CATEGORY_CARDS[id] ?? []);

				const checked = expectBlocksHeadedByCatalogue(container, declared, category.label);
				expect(checked).toBe(declared.length);
			}
		);
	});
});
