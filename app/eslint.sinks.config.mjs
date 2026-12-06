// The code-from-a-string and markup-from-a-string rules, in one place because
// two configs enforce them: `eslint.config.mjs` (the app) and
// `eslint.repo-js.config.mjs` (the first-party JavaScript outside `app/`).
// The `.config.mjs` suffix keeps this file out of the app's own lint run, like
// the other two.
//
// The renderer's CSP stops markup injected into the window from running
// script, but it still lets that markup draw over the app, and the chart
// tooltip was once built from an HTML string (#1780). Every site that renders
// text is held by a behaviour test of its own; nothing stopped the next one.
// The rules are syntactic, so they do not need to know where the string came
// from, and the baseline is zero: a legitimate new use takes an
// `eslint-disable-next-line <rule> -- <reason>`, which a reviewer reads.
//
// Not covered, deliberately: Trusted Types in the CSP. Monaco and the chart
// library write markup of their own, and proving each against a policy is
// separate work with a runtime failure mode.

/** Core rules that refuse a string turned into code, the same way `eval` does. */
export const noStringEval = {
	"no-eval": "error",
	"no-implied-eval": "error",
	"no-new-func": "error",
};

const BUILD_FROM_TEXT = "Build the content from text (`textContent`, or createElement and append).";

/** `no-restricted-syntax` selectors for the ways a string becomes markup. */
export const noHtmlStringSinks = [
	{
		selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
		message: `dangerouslySetInnerHTML renders a string as markup. Render React elements instead.`,
	},
	{
		selector:
			"AssignmentExpression[left.type='MemberExpression']:matches([left.property.name=/^(innerHTML|outerHTML)$/], [left.property.value=/^(innerHTML|outerHTML)$/])",
		message: `Assigning innerHTML or outerHTML parses a string as markup. ${BUILD_FROM_TEXT}`,
	},
	{
		selector: "CallExpression[callee.property.name='insertAdjacentHTML']",
		message: `insertAdjacentHTML parses a string as markup. ${BUILD_FROM_TEXT}`,
	},
	{
		selector:
			"CallExpression[callee.object.name='document'][callee.property.name=/^(write|writeln)$/]",
		message: `document.write parses a string as markup. ${BUILD_FROM_TEXT}`,
	},
];
