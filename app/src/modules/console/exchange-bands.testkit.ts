/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Reading one section of a Console row's expansion (#4115). The stack draws a body under its eyebrow
 * and a header list under its heading, each in a wrapper of its own, so a case that names the title
 * reads that section alone. A body's editor is the `code-editor` test id, which the file mocks
 * (`vi.mock("@/components/shared/CodeEditor")`) to a `<pre>` of its value.
 */

import { screen, within } from "@testing-library/react";

/** The wrapper of the section titled @p title (an eyebrow and what sits under it). */
export function section(title: string): HTMLElement {
	const wrapper = screen.getByText(title).parentElement;
	if (!wrapper) throw new Error(`"${title}" has no section around it`);
	return wrapper;
}

/** The editor of the body under @p title, as the mocked editor holds it. */
export function bodyEditor(title: "Request body" | "Response body"): HTMLElement {
	return within(section(title)).getByTestId("code-editor");
}

/** The body under @p title parsed as JSON, which the viewer pretty-prints. */
export function bodyJson(title: "Request body" | "Response body"): unknown {
	return JSON.parse(bodyEditor(title).textContent ?? "");
}
