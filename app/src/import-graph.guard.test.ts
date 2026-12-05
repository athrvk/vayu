/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The app's import rules, held on the graph the compiler resolves. What each
 * layer may import, and why, is `docs/app/architecture.md#import-layering`;
 * this file is the mechanism, and a failure prints the chain that breaks a rule.
 *
 * The graph covers the production sources of both trees: `src/` under
 * `tsconfig.json`, `electron/` under `tsconfig.node.json`, every specifier
 * resolved by `ts.resolveModuleName` with that tree's options, so an `@/` alias
 * lands where tsc and Vite put it. Tests, testkits, `src/test/`, fixtures and
 * declaration files are not evaluated by the app and are left out.
 *
 * An edge is classified from the syntax alone, because a type checker over
 * both trees costs many times the parse. `import type`, `export type` and a
 * brace list whose every name carries `type` are erased; anything else is a
 * value import, including a plain `import { Foo }` that only names a type, so
 * a false cycle through one is answered by writing `type` on that import.
 */

import { beforeAll, describe, expect, it } from "vitest";
import ts from "typescript";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** `static` is evaluated when its importer is, `dynamic` when the `import()` runs, `type` never. */
type EdgeKind = "static" | "dynamic" | "type";

/** `to` is an app-relative source path (`src/lib/utils.ts`) or `pkg:<name>`. */
interface Edge {
	to: string;
	kind: EdgeKind;
}

/** Keyed by app-relative path, `/`-separated on every platform. */
type ImportGraph = Map<string, Edge[]>;

interface Tree {
	files: string[];
	options: ts.CompilerOptions;
	/** The `paths` prefixes (`@/`, `@shared/`): a specifier under one is a path, not a package. */
	aliases: string[];
}

const NOT_PRODUCTION = [
	/\.test\.tsx?$/,
	/\.testkit\.tsx?$/,
	/\.d\.ts$/,
	/\/__fixtures__\//,
	/^src\/test\//,
];

function appRelative(file: string): string {
	return path.relative(APP, path.resolve(file)).split(path.sep).join("/");
}

/** `react-dom/client` -> `react-dom`, `@scope/pkg/sub` -> `@scope/pkg`. */
function packageName(specifier: string): string {
	const segments = specifier.split("/");
	return specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
}

function isTypeOnlyImport(clause: ts.ImportClause | undefined): boolean {
	if (!clause) return false;
	if (clause.isTypeOnly) return true;
	const bindings = clause.namedBindings;
	if (clause.name || !bindings || !ts.isNamedImports(bindings)) return false;
	return bindings.elements.length > 0 && bindings.elements.every((name) => name.isTypeOnly);
}

function isTypeOnlyExport(declaration: ts.ExportDeclaration): boolean {
	if (declaration.isTypeOnly) return true;
	const clause = declaration.exportClause;
	if (!clause || !ts.isNamedExports(clause)) return false;
	return clause.elements.length > 0 && clause.elements.every((name) => name.isTypeOnly);
}

function collectDynamicImports(node: ts.Node, out: string[]): void {
	if (
		ts.isCallExpression(node) &&
		node.expression.kind === ts.SyntaxKind.ImportKeyword &&
		node.arguments.length > 0 &&
		ts.isStringLiteralLike(node.arguments[0])
	) {
		out.push(node.arguments[0].text);
	}
	ts.forEachChild(node, (child) => collectDynamicImports(child, out));
}

/** Every specifier a file names, with the kind of evaluation it causes. */
function specifiersOf(file: string): { specifier: string; kind: EdgeKind }[] {
	const text = readFileSync(file, "utf8");
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
	const found: { specifier: string; kind: EdgeKind }[] = [];

	for (const statement of source.statements) {
		if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
			const kind = isTypeOnlyImport(statement.importClause) ? "type" : "static";
			found.push({ specifier: statement.moduleSpecifier.text, kind });
		} else if (
			ts.isExportDeclaration(statement) &&
			statement.moduleSpecifier &&
			ts.isStringLiteral(statement.moduleSpecifier)
		) {
			const kind = isTypeOnlyExport(statement) ? "type" : "static";
			found.push({ specifier: statement.moduleSpecifier.text, kind });
		}
	}
	// The full walk costs more than the parse, and most files have no `import(` to find.
	if (text.includes("import(")) {
		const dynamic: string[] = [];
		collectDynamicImports(source, dynamic);
		for (const specifier of dynamic) found.push({ specifier, kind: "dynamic" });
	}
	return found;
}

function loadTree(configName: string): Tree {
	const { config } = ts.readConfigFile(path.join(APP, configName), ts.sys.readFile);
	const parsed = ts.parseJsonConfigFileContent(config, ts.sys, APP);
	const aliases = Object.keys(parsed.options.paths ?? {}).map((key) => key.replace(/\*$/, ""));
	return { files: parsed.fileNames, options: parsed.options, aliases };
}

/**
 * Where a specifier lands: a source file, a package, or nothing this graph
 * follows (a stylesheet, an image, a `?raw` asset: Vite's, not the resolver's).
 */
function resolveSpecifier(
	specifier: string,
	from: string,
	tree: Tree,
	cache: ts.ModuleResolutionCache
): string | null {
	const isPath =
		specifier.startsWith(".") || tree.aliases.some((alias) => specifier.startsWith(alias));
	if (!isPath) return `pkg:${packageName(specifier)}`;
	const { resolvedModule } = ts.resolveModuleName(specifier, from, tree.options, ts.sys, cache);
	if (!resolvedModule || resolvedModule.isExternalLibraryImport) return null;
	return appRelative(resolvedModule.resolvedFileName);
}

function buildGraph(): ImportGraph {
	const graph: ImportGraph = new Map();
	for (const configName of ["tsconfig.json", "tsconfig.node.json"]) {
		const tree = loadTree(configName);
		const cache = ts.createModuleResolutionCache(APP, (name) => name, tree.options);
		for (const file of tree.files) {
			const id = appRelative(file);
			if (NOT_PRODUCTION.some((pattern) => pattern.test(id))) continue;
			const edges: Edge[] = [];
			for (const { specifier, kind } of specifiersOf(file)) {
				const to = resolveSpecifier(specifier, file, tree, cache);
				if (to) edges.push({ to, kind });
			}
			graph.set(id, edges);
		}
	}
	return graph;
}

/**
 * Everything `entry` reaches over `kinds`, without entering a node in `walls`,
 * as the node each was first reached from. Breadth-first, so the chain
 * {@link chainTo} reads off it is a shortest one.
 */
function walk(
	graph: ImportGraph,
	entry: string,
	kinds: EdgeKind[],
	walls: ReadonlySet<string> = new Set()
): Map<string, string | null> {
	const parents = new Map<string, string | null>([[entry, null]]);
	const queue = [entry];
	for (let i = 0; i < queue.length; i++) {
		for (const { to, kind } of graph.get(queue[i]) ?? []) {
			if (!kinds.includes(kind) || parents.has(to) || walls.has(to)) continue;
			parents.set(to, queue[i]);
			queue.push(to);
		}
	}
	return parents;
}

/** `entry -> ... -> target`. */
function chainTo(parents: Map<string, string | null>, target: string): string {
	const chain: string[] = [];
	for (let at: string | null | undefined = target; at; at = parents.get(at)) {
		chain.unshift(at.replace(/^pkg:/, ""));
	}
	return chain.join(" -> ");
}

function importsStatically(graph: ImportGraph, from: string, to: string): boolean {
	return (graph.get(from) ?? []).some((edge) => edge.kind === "static" && edge.to === to);
}

/** Tarjan's strongly connected components over static edges, keeping only the cyclic ones. */
function cyclicComponents(graph: ImportGraph): string[][] {
	const index = new Map<string, number>();
	const low = new Map<string, number>();
	const stack: string[] = [];
	const components: string[][] = [];

	const visit = (file: string): void => {
		low.set(file, index.size);
		index.set(file, index.size);
		stack.push(file);
		for (const { to, kind } of graph.get(file) ?? []) {
			if (kind !== "static" || !graph.has(to)) continue;
			if (!index.has(to)) visit(to);
			if (stack.includes(to)) low.set(file, Math.min(low.get(file)!, low.get(to)!));
		}
		if (low.get(file) !== index.get(file)) return;
		const component = stack.splice(stack.indexOf(file));
		if (component.length > 1 || importsStatically(graph, file, file))
			components.push(component);
	};

	for (const file of graph.keys()) if (!index.has(file)) visit(file);
	return components;
}

/** One concrete loop through a component, `a -> b -> a`, from its first path in sort order. */
function describeCycle(graph: ImportGraph, component: string[]): string {
	const members = new Set(component);
	const start = [...component].sort()[0];
	const outside = new Set([...graph.keys()].filter((file) => !members.has(file)));
	const parents = walk(graph, start, ["static"], outside);
	const closing = component.find((file) => importsStatically(graph, file, start))!;
	return `${chainTo(parents, closing)} -> ${start}`;
}

/** `electron`, and the `electron-*` runtime packages (`electron-updater`), which load it themselves. */
const ELECTRON_PACKAGE = /^pkg:electron(?:$|-)/;

/** Where a `components/ui` primitive must not reach: the state, the engine client, a feature's tree. */
function isPastPrimitiveReach(file: string): boolean {
	if (/^src\/(?:stores|queries|services)\//.test(file)) return true;
	// A feature's `utils/` holds pure helpers a second consumer imports where they were written
	// (`pluralize` lives in `modules/dashboard/utils/format.ts`); the rest of a module does not.
	return file.startsWith("src/modules/") && !/^src\/modules\/[^/]+\/utils\//.test(file);
}

/**
 * Files under `components/ui/` that reach past the primitives' rule today. Each
 * is a wall for the walk from every other primitive, so the rule still holds
 * for the rest of the directory, and an entry whose file no longer breaches
 * the rule fails as stale. An entry leaves by its file leaving
 * `components/ui/`; none is added.
 */
const PRIMITIVE_EXCEPTIONS: Record<string, string> = {
	"src/components/ui/code-editor.tsx":
		"CodeEditor reads the client settings store and the editor-token hooks: a composite, which the barrel re-exports to every importer of a Button",
};

const PRIMITIVE_WALLS: ReadonlySet<string> = new Set(Object.keys(PRIMITIVE_EXCEPTIONS));

let graph: ImportGraph;

beforeAll(() => {
	graph = buildGraph();
});

const filesUnder = (prefix: string) => [...graph.keys()].filter((file) => file.startsWith(prefix));

describe("the import graph", () => {
	it("is read from real source on both sides, with the aliases resolved", () => {
		expect(filesUnder("src/").length).toBeGreaterThan(800);
		expect(filesUnder("electron/").length).toBeGreaterThan(100);
		for (const entry of ["src/main.tsx", "electron/main.ts", "electron/mcp/cli.ts"]) {
			expect(graph.has(entry), entry).toBe(true);
		}
		// `@/lib/utils`, which only tsconfig.json's `paths` resolves.
		expect(graph.get("src/components/ui/button.tsx")).toContainEqual({
			to: "src/lib/utils.ts",
			kind: "static",
		});
	});

	it("has no cycle over value imports", () => {
		const cycles = cyclicComponents(graph).map((component) => describeCycle(graph, component));
		expect(
			cycles,
			"import the binding from the module that defines it, not a barrel that leads back"
		).toEqual([]);
	});

	it("keeps the renderer and the main process apart", () => {
		const crossings = [...graph].flatMap(([from, edges]) =>
			edges
				.filter(({ to }) => /^(?:src|electron)\//.test(to))
				.filter(({ to }) => from.split("/")[0] !== to.split("/")[0])
				.map(({ to, kind }) => `${from} -> ${to} (${kind})`)
		);
		expect(crossings, "the preload bridge is the only way across").toEqual([]);
	});
});

describe("the stdio MCP server", () => {
	it("reaches no Electron package on any path it can load", () => {
		const parents = walk(graph, "electron/mcp/cli.ts", ["static", "dynamic"]);
		// A walk that stopped at the entry would pass the rule below vacuously.
		expect(parents.has("electron/mcp/server.ts")).toBe(true);

		const electron = [...parents.keys()].filter((node) => ELECTRON_PACKAGE.test(node));
		expect(
			electron.map((node) => chainTo(parents, node)),
			"`node dist-electron/mcp/cli.js` runs without Electron, where this import fails to load"
		).toEqual([]);
	});
});

describe("the components/ui primitives", () => {
	it("reach no store, query, service or feature tree", () => {
		const primitives = filesUnder("src/components/ui/").filter((f) => !PRIMITIVE_WALLS.has(f));
		expect(primitives.length).toBeGreaterThan(50);
		expect(primitives).toContain("src/components/ui/index.ts");

		const breaches = primitives.flatMap((file) => {
			const parents = walk(graph, file, ["static"], PRIMITIVE_WALLS);
			const past = [...parents.keys()].find(isPastPrimitiveReach);
			return past ? [chainTo(parents, past)] : [];
		});
		expect(breaches, "a primitive imports lib, hooks, constants, config and types").toEqual([]);
	});

	it.each(Object.keys(PRIMITIVE_EXCEPTIONS))(
		"lists %s only while it breaches the rule",
		(file) => {
			const reached = [...walk(graph, file, ["static"]).keys()];
			expect(
				reached.some(isPastPrimitiveReach),
				`${file} is within the rule now: remove it from PRIMITIVE_EXCEPTIONS`
			).toBe(true);
		}
	);
});
