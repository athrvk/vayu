// The measuring half of scripts/function-size-lint.py: the size of every
// function in the TypeScript files it is handed, keyed by a name that survives
// line moves. The cap, the exceptions and the baseline are the Python side's.
//
//   node scripts/function-size-measure.mjs <root>   < newline-separated paths
//
// Prints one JSON object, `{ "<path>::<name>": lines }`, with every function
// in every file. `typescript` resolves from `app/node_modules`, the one install
// in the repository, so `pnpm install` in `app/` comes first.
//
// A function's size is what ESLint's `max-lines-per-function` counts with
// `skipBlankLines` and `skipComments`: every line from the one its first token
// is on to the one its last token is on, less the lines that are blank or hold
// only comment. A nested function counts toward its parent as well as itself.
//
// A function's name is the chain of named scopes it sits in, joined with `.`:
//
//   - a function or class declaration, a method, accessor or class field:
//     its own name (`constructor` for a constructor);
//   - a function bound to something, directly or through wrapping calls
//     (`const Row = memo(forwardRef(() => ...))`): the binding's name, from a
//     variable, an object property, an assignment's last property, a JSX
//     attribute (`onClick`) or `export default` (`default`);
//   - otherwise, a callback: the called function's name with `()`
//     (`useEffect()`, `map()`), or `<anonymous>`;
//   - the second and later function of one name in one scope take `#2`, `#3`
//     in source order.
//
// Classes are a scope; object literals, blocks and modules are not.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(new URL("../app/package.json", import.meta.url));
const ts = require("typescript");

const FUNCTION_KINDS = new Set([
	ts.SyntaxKind.FunctionDeclaration,
	ts.SyntaxKind.FunctionExpression,
	ts.SyntaxKind.ArrowFunction,
	ts.SyntaxKind.MethodDeclaration,
	ts.SyntaxKind.Constructor,
	ts.SyntaxKind.GetAccessor,
	ts.SyntaxKind.SetAccessor,
]);

const CLASS_KINDS = new Set([ts.SyntaxKind.ClassDeclaration, ts.SyntaxKind.ClassExpression]);

// Wrappers between a function and the thing it is bound to that do not change
// what the function is: `(fn)`, `fn as T`, `fn satisfies T`, `fn!`, `<T>fn`.
const TRANSPARENT_KINDS = new Set([
	ts.SyntaxKind.ParenthesizedExpression,
	ts.SyntaxKind.AsExpression,
	ts.SyntaxKind.SatisfiesExpression,
	ts.SyntaxKind.NonNullExpression,
	ts.SyntaxKind.TypeAssertionExpression,
]);

function scriptKind(file) {
	return file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

function propertyNameText(name) {
	if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) return name.text;
	if (ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
	return `[${name.getText()}]`;
}

function calleeName(call) {
	let callee = call.expression;
	while (TRANSPARENT_KINDS.has(callee.kind)) callee = callee.expression;
	if (ts.isIdentifier(callee)) return callee.text;
	if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
	return undefined;
}

function bindingName(parent) {
	if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
	if (ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)) {
		return propertyNameText(parent.name);
	}
	if (ts.isJsxAttribute(parent)) return parent.name.getText();
	if (ts.isExportAssignment(parent)) return "default";
	if (
		ts.isBinaryExpression(parent) &&
		parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
	) {
		const target = parent.left;
		if (ts.isIdentifier(target)) return target.text;
		if (ts.isPropertyAccessExpression(target)) return target.name.text;
	}
	return undefined;
}

// The name of a function expression or arrow: walk out through transparent
// wrappers and the calls it is an argument of, to the first binding.
function expressionName(fn) {
	let node = fn;
	let firstCall;
	for (;;) {
		const parent = node.parent;
		if (TRANSPARENT_KINDS.has(parent.kind) || ts.isJsxExpression(parent)) {
			node = parent;
			continue;
		}
		if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression !== node) {
			firstCall ??= parent;
			node = parent;
			continue;
		}
		const bound = bindingName(parent);
		if (bound !== undefined) return bound;
		break;
	}
	if (fn.name) return fn.name.text;
	const callee = firstCall && calleeName(firstCall);
	return callee ? `${callee}()` : "<anonymous>";
}

function ownName(node) {
	if (ts.isConstructorDeclaration(node)) return "constructor";
	if (ts.isFunctionDeclaration(node)) return node.name ? node.name.text : "default";
	if (ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) {
		return propertyNameText(node.name);
	}
	if (ts.isClassDeclaration(node)) return node.name ? node.name.text : "default";
	return expressionName(node);
}

// Every comment in the file, found from the parser's own tokens so that a `//`
// inside a string, a template, a regex or JSX text is never taken for one.
function commentRanges(sourceFile) {
	const text = sourceFile.text;
	const ranges = [];
	const visit = (node) => {
		const children = node.getChildren(sourceFile);
		if (children.length > 0) {
			children.forEach(visit);
			return;
		}
		// JSX text has no trivia of its own: it starts at the `>` before it.
		if (node.kind === ts.SyntaxKind.JsxText) return;
		// "Trailing" is the comments before the trivia's first line break and
		// "leading" the ones after it; the trivia holds both.
		ranges.push(...(ts.getTrailingCommentRanges(text, node.pos) ?? []));
		ranges.push(...(ts.getLeadingCommentRanges(text, node.pos) ?? []));
	};
	visit(sourceFile);
	return ranges;
}

// Per line (0-based, split where TypeScript splits lines): whether it holds
// anything that is neither whitespace nor comment.
function codeLines(sourceFile) {
	// Indexed by UTF-16 unit, as comment positions are.
	const masked = sourceFile.text.split("");
	for (const { pos, end } of commentRanges(sourceFile)) {
		for (let i = pos; i < end; i++) {
			if (!"\r\n\u2028\u2029".includes(masked[i])) masked[i] = " ";
		}
	}
	return masked
		.join("")
		.split(/\r\n|[\n\r\u2028\u2029]/)
		.map((line) => line.trim() !== "");
}

function measureFile(root, file) {
	const text = readFileSync(path.join(root, file), "utf8");
	const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
	const hasCode = codeLines(sourceFile);
	const lineOf = (pos) => sourceFile.getLineAndCharacterOfPosition(pos).line;
	const sizes = {};

	const walk = (node, scope, seen) => {
		const isFunction = FUNCTION_KINDS.has(node.kind) && node.body !== undefined;
		if (!isFunction && !CLASS_KINDS.has(node.kind)) {
			ts.forEachChild(node, (child) => walk(child, scope, seen));
			return;
		}
		const base = ownName(node);
		const count = (seen.get(base) ?? 0) + 1;
		seen.set(base, count);
		const name = count === 1 ? base : `${base}#${count}`;
		const inner = scope ? `${scope}.${name}` : name;
		if (isFunction) {
			let lines = 0;
			for (let line = lineOf(node.getStart(sourceFile)); line <= lineOf(node.getEnd()); line++) {
				if (hasCode[line]) lines++;
			}
			sizes[`${file}::${inner}`] = lines;
		}
		const innerSeen = new Map();
		ts.forEachChild(node, (child) => walk(child, inner, innerSeen));
	};
	walk(sourceFile, "", new Map());
	return sizes;
}

function main() {
	const root = process.argv[2];
	if (!root) {
		process.stderr.write("usage: function-size-measure.mjs <root> < paths\n");
		process.exit(2);
	}
	const files = readFileSync(0, "utf8").split("\n").filter(Boolean);
	const sizes = {};
	for (const file of files) Object.assign(sizes, measureFile(root, file));
	process.stdout.write(`${JSON.stringify(sizes)}\n`);
}

main();
