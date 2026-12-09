/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The files outside `app/` that the app suite reads, and the CI filters that
 * have to route them.
 *
 * Guards under `app/` assert against files the app does not own - pages under
 * `docs/`, sources and fixtures under `engine/`, files at the repository root -
 * which makes each of those files a test input in the same sense a source file
 * under `app/src` is: edit it and `pnpm test` can go red. The area filters in
 * `pr-tests.yml` route on `app/**` and exclude Markdown, so until #1118 none of
 * those edits ran the job that would catch them: the failure surfaced on the
 * next unrelated change under `app/`, attributed to that change. #1118 routed
 * one guard's two pages, #1121 the other doc guards', #1122 the engine half,
 * #1130 the two root files.
 *
 * The lists live here, not in the guards, for the reason the routing exists at
 * all: two copies of a path list drift. A guard imports the paths it reads, the
 * workflow lists the union per filter, and `routed-inputs.test.ts` compares the
 * two - so a path added to a guard is red until it is routed, and a path routed
 * that no guard reads is red too.
 *
 * The engine suite has the same defect for the pages and schemas under `docs/`
 * that its tests open (`ENGINE_DOC_READING_GUARDS`, #3846); those readers are
 * C++, so the registry is the only part of the mechanism they share.
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

/** The repository root. This file is `app/src/lib/`, so three levels up. */
export const repoRoot = join(here, "..", "..", "..");

/**
 * A repository-relative, POSIX-spelled path as this machine spells it. The
 * POSIX form is the one the workflow lists and the one these tests compare, so
 * it is what the guards hold; only the read needs the native separator.
 */
export function fromRepoRoot(path: string): string {
	return join(repoRoot, ...path.split("/"));
}

/**
 * A registry entry that ends in `/` names a directory of pages, and the filter
 * lists it as the `**` glob under it. A split page becomes a directory of pages
 * (`docs/app/COMPONENTS/`), and one entry then answers for every page added
 * to it, where a list of file names would need an edit per page.
 */
export function filterGlob(entry: string): string {
	return entry.endsWith("/") ? `${entry}**` : entry;
}

/**
 * Whether a registry entry routes @p path: the file itself, or the directory it
 * sits under. A guard that reads one page of a split directory asserts this, so
 * moving the page out of the directory is red here and not silently unrouted.
 */
export function entryCovers(entry: string, path: string): boolean {
	return entry.endsWith("/") ? path.startsWith(entry) : entry === path;
}

/** Every `.md` file under a directory, at any depth, in name order. */
export function markdownFiles(directory: string): string[] {
	return readdirSync(directory)
		.sort()
		.flatMap((name) => {
			const path = join(directory, name);
			if (statSync(path).isDirectory()) return markdownFiles(path);
			return name.endsWith(".md") ? [path] : [];
		});
}

/**
 * Whether an entry still names something. A file entry must exist. A directory
 * entry must hold at least one `.md` file at any depth: a glob over an empty or
 * renamed directory matches nothing, routes nothing, and would read as routed.
 */
export function entryExists(entry: string, root: string = repoRoot): boolean {
	const path = join(root, ...entry.split("/"));
	if (!entry.endsWith("/")) return existsSync(path);
	return existsSync(path) && statSync(path).isDirectory() && markdownFiles(path).length > 0;
}

/**
 * This module, as a guard imports it and as the repository stores it.
 * `routed-inputs.test.ts` asserts both, so a rename that reaches most of the
 * guards cannot pass by leaving a stale name that still reads as a prefix.
 */
export const TESTKIT_MODULE = "@/lib/routed-inputs.testkit";
export const TESTKIT_PATH = "app/src/lib/routed-inputs.testkit.ts";

/**
 * One test that reads outside `app/`, with the repository-relative paths it
 * reads.
 *
 * `reader` is the file itself: `routed-inputs.test.ts` asserts each one exists
 * and imports this module, so an entry cannot outlive the guard that justified
 * it or quietly stop being that guard's own list. It is usually a `.test.ts`,
 * but a `.testkit.ts` a suite imports is a reader too - the fixture it opens
 * turns those suites red exactly the same way.
 *
 * `paths` entries are files, except in `DOC_READING_GUARDS`, where an entry
 * ending in `/` names a directory of pages (`filterGlob`, `entryExists`).
 */
interface ReadingGuard {
	readonly reader: string;
	readonly paths: readonly string[];
}

/**
 * Every guard that reads a page under `docs/`, with the pages it reads.
 *
 * A fifth guard belongs here the day it is written - the union below is derived,
 * so adding an entry is what asks CI to route its pages.
 */
export const DOC_READING_GUARDS = {
	scriptTypedefs: {
		reader: "app/src/hooks/script-typedefs.docs-compile.test.ts",
		paths: ["docs/engine/scripting/", "docs/app/pm-api-compatibility.md"],
	},
	/*
	 * The same pages, read for a different question (#1223): the script
	 * panels stopped stating the `pm.*` rules in prose, so this guard is what
	 * holds each rule to the surface it moved to - the completion table for a
	 * member's rule, these pages for a hook's. It names the two scripting pages
	 * that hold a hook's rule, and the directory entry routes them.
	 */
	scriptRules: {
		reader: "app/src/modules/request-builder/components/RequestTabs/panels/script-rules.test.ts",
		paths: ["docs/engine/scripting/", "docs/app/pm-api-compatibility.md"],
	},
	/*
	 * The anchor an app link carries (#2576): `pmApiCompatibility` opens the
	 * "Not (yet) supported" section, and a heading renamed on the page alone
	 * would send the link to the top of it.
	 */
	appLinkAnchors: {
		reader: "app/electron/app-links.test.ts",
		paths: ["docs/app/pm-api-compatibility.md"],
	},
	designSystem: {
		reader: "app/src/design-system-doc.test.ts",
		paths: ["docs/design-system/"],
	},
	/*
	 * The second reader of those pages, and the one that reads their prose: the
	 * Type Scale Conventions table on `typography.md` names the weight of the
	 * micro/badge step, which the components either match or do not (#1199).
	 * `design-system-doc` checks the colour *values* against `index.css` and says
	 * so - a table cell is not a value, and neither guard covers the other's
	 * half. The directory entry routes the page.
	 */
	typeScale: {
		reader: "app/src/components/ui/type-scale.test.ts",
		paths: ["docs/design-system/"],
	},
	/*
	 * The third reader, and the second of the prose (#1282): `accessibility.md`
	 * enumerates the `jsx-a11y` rules suppressed at the line, and the guard
	 * holds that list to what `app/src` actually carries. A site edited out of
	 * the page alone is the drift it exists to catch, so the page is one of its
	 * inputs in the same sense the sources are.
	 */
	a11ySuppressions: {
		reader: "app/src/components/a11y-suppressions.test.ts",
		paths: ["docs/design-system/"],
	},
	/*
	 * The fourth reader (#1202), and the only one that checks the pages against
	 * something other than the app's own source: the x-height table on
	 * `typography.md` states what each bundled face measures, and the guard
	 * parses the `@fontsource` files to hold the table to them. A number edited
	 * into the page alone is the drift it exists to catch.
	 */
	fontMetrics: {
		reader: "app/src/constants/appearance.font-metrics.test.ts",
		paths: ["docs/design-system/"],
	},
	rendererState: {
		reader: "app/src/state-management-doc.test.ts",
		paths: [
			"docs/app/state-management/",
			"docs/app/architecture.md",
			"docs/app/api-integration/",
		],
	},
	rowPersistence: {
		reader: "app/src/modules/collections/row-persistence-claims.test.ts",
		paths: ["docs/app/data-driven-runs.md", "docs/app/COMPONENTS/"],
	},
	/*
	 * The same page, read for what it says about how a data file's cells are
	 * typed (#2540): the Newman difference and the option's own name, which a
	 * heading or sentence reworded on the page alone would drop.
	 */
	dataFileReading: {
		reader: "app/src/modules/collections/data-file-reading-docs.test.ts",
		paths: ["docs/app/data-driven-runs.md"],
	},
	/*
	 * The one guard whose input is a *number* in prose (#1431): the MCP tool
	 * registry grows by a tool, and a page that states how many there are stays
	 * on the figure that was true when it was written - 24 on two pages, 49 on
	 * two more, against 68 in `TOOLS`. So no page states one except the
	 * generated `docs/engine/mcp/tools.md`, and this guard fails a page that
	 * does. The pages that name no count are listed too, so the guard covers
	 * them from the day one is added. The resource and prompt totals ride the
	 * same pages (#2108).
	 */
	mcpToolCount: {
		reader: "app/electron/mcp/tool-count-docs.test.ts",
		paths: [
			"docs/index.md",
			"docs/engine/mcp/",
			"docs/compare/vayu-vs-bruno.md",
			"docs/compare/vayu-vs-postman.md",
		],
	},
	/*
	 * `docs/engine/mcp/tools.md` is the tool table and the count, rendered from
	 * the registry (#3848); the guard holds the committed page equal to the
	 * render. The write roster in `safety.md` is read by `mcpToolCount` above.
	 */
	mcpToolsDoc: {
		reader: "app/electron/mcp/tools-doc.fresh.test.ts",
		paths: ["docs/engine/mcp/"],
	},
	/*
	 * The JMeter comparison page's claim about which logic controllers the
	 * importer translates (#2406): it said "six" while `SwitchController` stayed
	 * a plain folder, and nothing re-read the sentence against the importer.
	 */
	jmeterCompareControllers: {
		reader: "app/src/services/importers/jmeter-compare-doc.test.ts",
		paths: ["docs/compare/vayu-vs-jmeter.md"],
	},
	/*
	 * The reference lines the app copies for an agent (#2046): the page prints
	 * one example per kind, and the guard holds each to what the formatters
	 * produce, so a separator changed in `agent-reference.ts` or a line edited
	 * on the page alone reddens the edit that did it.
	 */
	agentReference: {
		reader: "app/src/lib/agent-reference.docs.test.ts",
		paths: ["docs/engine/mcp/"],
	},
	/*
	 * The app-side logger (#1558) is a from-scratch port of the engine's
	 * `LogRecord`, and this is the one schema both sides claim to match: every
	 * line `log.ts` writes validates against it, hand-checked rather than with
	 * ajv (the schema is small), and its `cat` enums for `src: "app"` and
	 * `src: "renderer"` are what `log-record.conformance.test.ts` holds
	 * `log.ts` and `error-logger.ts`'s category lists to.
	 */
	appLogSchema: {
		reader: "app/electron/log.test.ts",
		paths: ["docs/engine/log-record.schema.json"],
	},
	appLogConformance: {
		reader: "app/electron/log-record.conformance.test.ts",
		paths: ["docs/engine/log-record.schema.json"],
	},
	/*
	 * The Logs tab's reader (#3635) parses what both loggers write; its engine
	 * fixture is validated against the schema so the lines it reads back are
	 * ones the engine could have written.
	 */
	logReader: {
		reader: "app/electron/log-reader.test.ts",
		paths: ["docs/engine/log-record.schema.json"],
	},
} as const satisfies Record<string, ReadingGuard>;

/**
 * Every guard that reads a file under `engine/`, with the files it reads.
 *
 * Two shapes, one rule. A *parity* guard reads engine source and pins a value
 * the app restates - a bound, an enum, a directory name - so the two cannot
 * drift apart silently. A *conformance* guard replays a fixture the engine's
 * own tests generate, so both sides answer the same cases the same way. Either
 * way the engine file is the input, and an edit to it is what the guard exists
 * to catch (#1122).
 */
export const ENGINE_READING_GUARDS = {
	mcpSafetyCeiling: {
		reader: "app/electron/mcp/safety.test.ts",
		paths: ["engine/include/vayu/core/constants.hpp", "engine/src/core/scenario_load.cpp"],
	},
	/*
	 * The engine's copy of the MCP server's port (#2355): the server lives in the
	 * app, so `electron/constants.ts` owns the number and the header restates it
	 * for the loopback guard.
	 */
	mcpPort: {
		reader: "app/electron/engine-endpoint.test.ts",
		paths: ["engine/include/vayu/core/constants.hpp"],
	},
	dataDirLayout: {
		reader: "app/electron/app-paths.test.ts",
		paths: ["engine/src/daemon.cpp"],
	},
	/* The grant secret's header, environment variable and minimum length
	   (#2356): the app spells them in `electron/constants.ts`, and a drift
	   refuses every allowed-folder and picked-file write with nothing red. */
	grantSecret: {
		reader: "app/electron/file-trust-client.test.ts",
		paths: ["engine/include/vayu/http/grant_secret.hpp"],
	},
	loadTestBounds: {
		reader: "app/src/constants/load-test.engine-parity.test.ts",
		paths: ["engine/include/vayu/core/constants.hpp", "engine/src/http/routes/execution.cpp"],
	},
	importEvents: {
		reader: "app/src/constants/import.engine-parity.test.ts",
		paths: [
			"engine/include/vayu/core/constants.hpp",
			"engine/include/vayu/core/mcp_import.hpp",
		],
	},
	dataFileNesting: {
		reader: "app/src/constants/data-files.engine-parity.test.ts",
		paths: ["engine/include/vayu/core/constants.hpp"],
	},
	settingsShelves: {
		reader: "app/src/modules/settings/engine-categories.test.ts",
		// One file per category (#1611) - `seed_default_config` in
		// `database.cpp` is now just the ordered list of calls into these.
		paths: [
			"engine/src/db/config_seeds/general.cpp",
			"engine/src/db/config_seeds/network.cpp",
			"engine/src/db/config_seeds/services.cpp",
			"engine/src/db/config_seeds/observability.cpp",
			"engine/src/db/config_seeds/data_retention.cpp",
			"engine/src/db/config_seeds/limits.cpp",
			"engine/src/db/config_seeds/scripting.cpp",
		],
	},
	httpVersionOptions: {
		reader: "app/src/modules/settings/main/SettingsMain.enum.test.tsx",
		paths: ["engine/include/vayu/types.hpp", "engine/src/db/config_seeds/network.cpp"],
	},
	/*
	 * The one guard in both registries: it reads three pages under `docs/` and,
	 * for the identifiers those pages name that `app/src` does not declare, the
	 * engine headers that do.
	 */
	rendererStateOwners: {
		reader: "app/src/state-management-doc.test.ts",
		paths: [
			"engine/include/vayu/core/constants.hpp",
			"engine/include/vayu/http/curl_version_map.hpp",
		],
	},
	/* The importer's controller table, the other input of the page guard in the
	   registry above (#2406). */
	jmeterCompareControllers: {
		reader: "app/src/services/importers/jmeter-compare-doc.test.ts",
		paths: ["engine/src/core/jmeter_import.cpp"],
	},
	scriptTypedefs: {
		reader: "app/src/hooks/script-typedefs.docs-compile.test.ts",
		paths: ["engine/tests/fixtures/script-typedefs.d.ts"],
	},
	/* The generated declarations carry the completion table's documentation
	   strings verbatim, which is what makes them readable as the rules the
	   script panels no longer state (#1223). */
	scriptRules: {
		reader: "app/src/modules/request-builder/components/RequestTabs/panels/script-rules.test.ts",
		paths: ["engine/tests/fixtures/script-typedefs.d.ts"],
	},
	treeOrder: {
		reader: "app/src/types/tree-order.conformance.test.ts",
		paths: ["engine/tests/fixtures/tree-order-conformance.json"],
	},
	recursiveRunOrder: {
		reader: "app/src/modules/collections/CollectionTree.run-order.conformance.test.tsx",
		paths: ["engine/tests/fixtures/recursive-run-order-conformance.json"],
	},
	/*
	 * The same two fixtures, read by the MCP server's copy of the sibling order
	 * (#2535): `move_item` plans over it and the scenario pre-flight walks with
	 * it, and the main process cannot import the renderer's comparator.
	 */
	mcpTreeOrder: {
		reader: "app/electron/mcp/sibling-order.conformance.test.ts",
		paths: ["engine/tests/fixtures/tree-order-conformance.json"],
	},
	mcpRecursiveRunOrder: {
		reader: "app/electron/mcp/sibling-order.conformance.test.ts",
		paths: ["engine/tests/fixtures/recursive-run-order-conformance.json"],
	},
	variableResolution: {
		reader: "app/src/lib/variable-resolution.conformance.test.ts",
		paths: ["engine/tests/fixtures/variable-resolution-conformance.json"],
	},
	/*
	 * The same fixture, read by the third implementation of the resolution order
	 * (issue #1207): the MCP `resolve_variables` tool cannot import the
	 * renderer's resolver across the process boundary, so it mirrors it and this
	 * guard replays the fixture against both.
	 */
	mcpVariableOrigins: {
		reader: "app/electron/mcp/variable-origins.conformance.test.ts",
		paths: ["engine/tests/fixtures/variable-resolution-conformance.json"],
	},
	/* How a bound row's cell is escaped for the field it lands in (#2639): the
	   Send-with-row preview restates the engine's bind. */
	dataBindEscaping: {
		reader: "app/src/lib/variable-resolution.row.test.ts",
		paths: ["engine/tests/fixtures/data-bind-escaping-conformance.json"],
	},
	/*
	 * The `vayu://elements/kinds` resource and the `elements` argument's `kind`
	 * examples both name element kinds by string (issue #1517); this is what
	 * pins them to the registry the engine's own fixture describes. It also
	 * holds `start_load_run`'s collection-only kinds to the fixture's (#3070).
	 */
	mcpElementKinds: {
		reader: "app/electron/mcp/element-kinds.conformance.test.ts",
		paths: ["engine/tests/fixtures/element-kinds.json"],
	},
	setCookie: {
		reader: "app/src/modules/request-builder/components/ResponseViewer/parse-set-cookie.conformance.test.ts",
		paths: ["engine/tests/fixtures/set-cookie-conformance.json"],
	},
	pathVariables: {
		reader: "app/src/modules/request-builder/utils/path-variables.conformance.test.ts",
		paths: ["engine/tests/fixtures/path-variable-conformance.json"],
	},
	queryEncoding: {
		reader: "app/src/modules/request-builder/utils/query-encoding.conformance.test.ts",
		paths: ["engine/tests/fixtures/query-encoding-conformance.json"],
	},
	authHeaderPrecedence: {
		reader: "app/src/services/codegen/prepare.conformance.test.ts",
		paths: ["engine/tests/fixtures/auth-header-precedence.json"],
	},
	headerRows: {
		reader: "app/src/modules/request-builder/utils/header-rows.conformance.test.ts",
		paths: ["engine/tests/fixtures/header-rows-conformance.json"],
	},
	impliedContentType: {
		reader: "app/src/modules/request-builder/utils/implied-content-type.conformance.test.ts",
		paths: ["engine/tests/fixtures/implied-content-type-conformance.json"],
	},
	importPayloads: {
		reader: "app/src/services/importers/orchestrator.payload-conformance.test.ts",
		paths: ["engine/tests/fixtures/import-conformance.json"],
	},
	/*
	 * Not a suite of its own: the five `ImportModal.*.test.tsx` files reach this
	 * fixture through `import-preview.testkit.ts`, so an edit to it turns them
	 * red without any of them naming it.
	 */
	recordedParse: {
		reader: "app/src/modules/collections/recorded-parse.testkit.ts",
		paths: ["engine/tests/fixtures/import-conformance.json"],
	},
	/*
	 * The element-kind catalogue `GET /elements/kinds` serves (issue #1512):
	 * every kind the engine registers either has a bespoke form in
	 * `elementForms.ts` or falls through to the schema-driven generic one, and
	 * this fixture is the engine's own idea of the catalogue's current shape.
	 */
	elementKinds: {
		reader: "app/src/components/shared/ElementList/element-kinds.conformance.test.tsx",
		paths: ["engine/tests/fixtures/element-kinds.json"],
	},
	/*
	 * The same fixture, read for the Add-element picker's category display map
	 * (issue #1604): every category the registry produces, folding
	 * `control.transaction` into `controller`, has to have a label and a
	 * position in `element-categories.ts`.
	 */
	elementCategoryLabels: {
		reader: "app/src/components/shared/ElementList/element-categories.conformance.test.tsx",
		paths: ["engine/tests/fixtures/element-kinds.json"],
	},
	/*
	 * The same fixture, read to hold the LLM request templates' elements to the
	 * schema of the kind each one names (#3778).
	 */
	llmRequestPresets: {
		reader: "app/src/modules/welcome/llm-request-presets.test.ts",
		paths: ["engine/tests/fixtures/element-kinds.json"],
	},
	/*
	 * The same fixture, read for the load dialog's list of scenario-only kinds
	 * (#3050), a renderer copy of the engine's single-request whitelist. The
	 * whitelist itself (#3070) is the other input, so the test holds its own
	 * written-out copy of it to the source: fixture first, source second.
	 */
	scenarioOnlyKinds: {
		reader: "app/src/modules/request-builder/components/LoadTestConfigDialog/scenario-only.conformance.test.ts",
		paths: ["engine/tests/fixtures/element-kinds.json", "engine/src/core/load_strategy.cpp"],
	},
	/*
	 * One fixture, two readers: `log.ts`'s port of the engine's redaction, and
	 * the snippet generator's header-name list (#1806), whose names the engine
	 * test asserts are secret field names.
	 */
	logRedaction: {
		reader: "app/electron/log-redaction.conformance.test.ts",
		paths: ["engine/tests/fixtures/log-redaction-conformance.json"],
	},
	sensitiveHeaders: {
		reader: "app/src/lib/sensitive-headers.conformance.test.ts",
		paths: ["engine/tests/fixtures/log-redaction-conformance.json"],
	},
	/* The session Console's header masking (#3672): the logger's name set less
	   the challenge headers, as a script-request row carries it. */
	secretHeaderNames: {
		reader: "app/src/lib/secret-header-name.conformance.test.ts",
		paths: ["engine/tests/fixtures/log-redaction-conformance.json"],
	},
	consoleHeaderMasking: {
		reader: "app/src/modules/console/console-rows.test.ts",
		paths: ["engine/tests/fixtures/log-redaction-conformance.json"],
	},
	/* The session Console's URL masking (#3634): the engine's
	   `redact_url_credentials` names, replayed through `maskUrlCredentials`. */
	urlCredentials: {
		reader: "app/src/lib/url-credentials.conformance.test.ts",
		paths: ["engine/tests/fixtures/log-redaction-conformance.json"],
	},
	/*
	 * The MCP server's own copy of that list (#1809): `electron/` cannot import
	 * `src/lib/sensitive-headers.ts`, so the fixture pins a third list.
	 */
	mcpSensitiveHeaders: {
		reader: "app/electron/mcp/withhold.conformance.test.ts",
		paths: ["engine/tests/fixtures/log-redaction-conformance.json"],
	},
	mcpQueryEncoding: {
		reader: "app/electron/mcp/withhold.conformance.test.ts",
		paths: ["engine/tests/fixtures/query-encoding-conformance.json"],
	},
	/*
	 * Three copies of one diff (#2127): the renderer's and the MCP server's
	 * `compareReports`, and the run-report export's comparison in the engine.
	 * The one reader replays the fixture through both TypeScript copies.
	 */
	runCompare: {
		reader: "app/electron/mcp/compare.conformance.test.ts",
		paths: ["engine/tests/fixtures/run-compare-conformance.json"],
	},
	/*
	 * One run verdict, two readers (#3537): the run-report export's `verdict`
	 * and its Markdown/HTML line, and the app's `reportOutcome`.
	 */
	runVerdict: {
		reader: "app/src/components/shared/run-outcome.test.ts",
		paths: ["engine/tests/fixtures/run-verdict-conformance.json"],
	},
	/*
	 * The verdict a list row draws and the engine stores as `runs.outcome`
	 * (#3547): `judge_run_row` and the app's `rowOutcome`, one table.
	 */
	runRowOutcome: {
		reader: "app/src/components/shared/run-outcome.test.ts",
		paths: ["engine/tests/fixtures/run-row-outcome-conformance.json"],
	},
	/*
	 * The formats the run-report export can write (#2139): the renderer's
	 * registry and the MCP server's list each read the fixture the engine's
	 * `RUN_EXPORT_FORMATS` table is held to. `electron/` cannot import
	 * `src/lib`, so the MCP list is a copy with a reader of its own.
	 */
	runExportFormats: {
		reader: "app/src/lib/run-export-formats.test.ts",
		paths: ["engine/tests/fixtures/run-export-formats.json"],
	},
	mcpRunExportFormats: {
		reader: "app/electron/mcp/run-export-formats.test.ts",
		paths: ["engine/tests/fixtures/run-export-formats.json"],
	},
	/*
	 * How a budget row spells its limit and its measured value (#4241): the
	 * export's rule in the engine and the budgets card's, one table of digits.
	 */
	budgetFigures: {
		reader: "app/src/lib/format-number.budget-figures.test.ts",
		paths: ["engine/tests/fixtures/run-export-budget-figures.json"],
	},
} as const satisfies Record<string, ReadingGuard>;

/**
 * Every guard that reads a file at the repository root, with the files it reads.
 *
 * The third route to the same defect (#1130). These two are neither prose the
 * `app` filter excludes nor engine sources it never matched: `README.md` is
 * rejected by `!*.md` *and* twice over by `code`, so a README-only pull request
 * runs no job at all, and `install.sh` matches `installer` and `scripts` - which
 * run the installer suite and shellcheck, and not the one guard holding the
 * Electron side to the shell's layout.
 *
 * Both guards exist because a value lives in two places that cannot share a
 * constant: the macOS update command in the README and in `updater.ts`, the
 * Linux install layout in `install.sh` and in `appimage-stamp.ts`. Routing them
 * is what makes the edit to the copy outside `app/` run the guard.
 */
export const ROOT_READING_GUARDS = {
	macUpdateCommand: {
		reader: "app/electron/updater.test.ts",
		paths: ["README.md"],
	},
	appImageLayout: {
		reader: "app/electron/appimage-stamp.layout.test.ts",
		paths: ["install.sh"],
	},
	/*
	 * The third of the same kind (#1165): the packaged app prints its startup
	 * line with a marker `scripts/perf/measure-app.mjs` waits for, and the two
	 * cannot share a constant across the process boundary - one is compiled into
	 * the main process, the other is a standalone script the workflow runs. The
	 * script matches `scripts`, which runs shellcheck and the installer suite,
	 * and never `pnpm test`.
	 */
	startupMarker: {
		reader: "app/electron/startup-probe.test.ts",
		paths: ["scripts/perf/measure-app.mjs"],
	},
	/*
	 * The README is read by the doc guard of the same name above: it is the
	 * page a count drifted on first (#1431), and it states none now.
	 */
	mcpToolCount: {
		reader: "app/electron/mcp/tool-count-docs.test.ts",
		paths: ["README.md"],
	},
	/*
	 * The updater refuses an installer that has no attestation (#2372), and
	 * the workflow decides which release assets get one. Nothing in `app/`
	 * otherwise reads it.
	 */
	releaseAttestationScope: {
		reader: "app/electron/release-attestation-scope.test.ts",
		paths: [".github/workflows/release.yml"],
	},
	/*
	 * SECURITY.md states facts that live in `app/` (the CSP's engine ports, the
	 * update check), and it is Markdown, so no filter routes an edit to it. The
	 * guards keep the document and the code from drifting apart (#2381); the
	 * ports check is a second reader because `src/` cannot import `electron/`.
	 */
	securityPolicy: {
		reader: "app/src/security-md.test.ts",
		paths: ["SECURITY.md"],
	},
	securityPolicyPorts: {
		reader: "app/electron/security-md-ports.test.ts",
		paths: ["SECURITY.md"],
	},
} as const satisfies Record<string, ReadingGuard>;

/**
 * Every engine test that reads a file under `docs/`, with the files it reads.
 *
 * The engine mirror of `DOC_READING_GUARDS`, for the same defect (#3846): the
 * `engine` filter excludes Markdown and routes nothing under `docs/`, so an
 * edit to one of these ran no C++ test and failed on the next unrelated engine
 * change. A reader here is C++ and cannot import this module, so
 * `routed-inputs.test.ts` holds it to naming each file it reads instead.
 */
export const ENGINE_DOC_READING_GUARDS = {
	/* Holds the `pm.response.to` words and `.` names the page lists to what the
	   runtime accepts. */
	pmApiCompatibility: {
		reader: "engine/tests/script_chai_conformance_test.cpp",
		paths: ["docs/app/pm-api-compatibility.md"],
	},
	/* The run-report export is validated against its schema by the schema test
	   and, through this header, by the Markdown and HTML export tests. */
	runExportSchema: {
		reader: "engine/tests/run_export_schema_support.hpp",
		paths: ["docs/engine/run-export.schema.json"],
	},
	/* The same schema `DOC_READING_GUARDS` routes to the app, read by the
	   engine's own log tests. */
	logRecordSchema: {
		reader: "engine/tests/log_record_schema_test.cpp",
		paths: ["docs/engine/log-record.schema.json"],
	},
	logCapture: {
		reader: "engine/tests/log_capture.hpp",
		paths: ["docs/engine/log-record.schema.json"],
	},
} as const satisfies Record<string, ReadingGuard>;

function union(guards: Record<string, ReadingGuard>): readonly string[] {
	return [...new Set(Object.values(guards).flatMap((guard) => guard.paths))];
}

/**
 * What each filter must list, derived rather than written out: a hand-kept union
 * is the third copy of the same list.
 */
export const ROUTED_DOC_PAGES = union(DOC_READING_GUARDS);
export const ROUTED_ENGINE_PATHS = union(ENGINE_READING_GUARDS);
export const ROUTED_ROOT_PATHS = union(ROOT_READING_GUARDS);
export const ROUTED_ENGINE_DOC_PAGES = union(ENGINE_DOC_READING_GUARDS);

export const WORKFLOW_PATH = fromRepoRoot(".github/workflows/pr-tests.yml");

/**
 * The filters in that workflow whose whole job is to route the paths above, and
 * the guards each one answers for. One table rather than three comparisons: the
 * engine half arrived a fix later than the doc half (#1122 after #1118 and
 * #1121) and the root half later still (#1130), and the table is what made the
 * third kind of input cost an entry here rather than a third copy of the same
 * assertions.
 *
 * `suite` is the one whose job reads the filter, and so whose fingerprint has to
 * cover it. `readers` is how a reader proves it is the guard's own list: an app
 * test imports this module, a C++ test names the file it opens.
 */
export const ROUTED_INPUTS = [
	{
		filter: "app_doc_fixtures",
		suite: "app",
		readers: "import",
		guards: DOC_READING_GUARDS,
		routed: ROUTED_DOC_PAGES,
	},
	{
		filter: "app_engine_inputs",
		suite: "app",
		readers: "import",
		guards: ENGINE_READING_GUARDS,
		routed: ROUTED_ENGINE_PATHS,
	},
	{
		filter: "app_root_inputs",
		suite: "app",
		readers: "import",
		guards: ROOT_READING_GUARDS,
		routed: ROUTED_ROOT_PATHS,
	},
	{
		filter: "engine_doc_fixtures",
		suite: "engine",
		readers: "name",
		guards: ENGINE_DOC_READING_GUARDS,
		routed: ROUTED_ENGINE_DOC_PAGES,
	},
] as const;

/**
 * The paths one filter routes to the job running `pnpm test`.
 *
 * Read as text, not YAML: `app/` declares no YAML parser, and the block is a
 * flat list of single-quoted paths - the same shape every other guard in this
 * repository scans its input in. A line that is neither a comment nor a list
 * entry ends the filter, which is how the next filter's key stops the walk.
 */
export function routedPaths(workflow: string, filter: string): string[] {
	const lines = workflow.split("\n");
	const key = lines.findIndex((line) => line.trim() === `${filter}:`);
	if (key === -1) return [];

	const keyIndent = lines[key].length - lines[key].trimStart().length;
	const routed: string[] = [];
	for (const line of lines.slice(key + 1)) {
		const indent = line.length - line.trimStart().length;
		if (indent <= keyIndent) break;
		const trimmed = line.trim();
		if (trimmed.startsWith("#")) continue;
		const entry = /^- '(.+)'$/.exec(trimmed);
		if (!entry) break;
		routed.push(entry[1]);
	}
	return routed;
}
