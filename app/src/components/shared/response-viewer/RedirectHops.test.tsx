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
 * The redirect list a script request's expansion and the session Console's exchange share: one
 * entry per hop with its status, URL and header lines, and nothing for a response that followed
 * none.
 *
 * Mutation check: guard on `!hops` alone and "draws nothing for an empty list" fails (the heading
 * renders for `[]`); drop the `CompactHeadersViewer` and "lists each hop" fails on the header line.
 */

import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { render } from "@/test/render-with-tooltips";
import type { RedirectHop } from "@/types/domain";
import { RedirectHops } from "./RedirectHops";

const HOPS: RedirectHop[] = [
	{
		status: 302,
		statusText: "Found",
		url: "https://a.test/start",
		headerLines: [{ name: "Location", value: "https://b.test/next" }],
	},
	{
		status: 301,
		statusText: "Moved Permanently",
		url: "https://b.test/next",
		headerLines: [{ name: "Location", value: "https://c.test/final" }],
	},
];

describe("RedirectHops", () => {
	it("lists each hop with its status, URL and header lines", () => {
		render(<RedirectHops hops={HOPS} />);

		expect(screen.getByText("Redirects")).toBeInTheDocument();
		expect(screen.getByText("302 Found")).toBeInTheDocument();
		expect(screen.getByText("301 Moved Permanently")).toBeInTheDocument();
		expect(screen.getByText("https://a.test/start")).toBeInTheDocument();
		expect(screen.getByText("https://c.test/final")).toBeInTheDocument();
	});

	it.each<[string, RedirectHop[] | undefined]>([
		["no list", undefined],
		["an empty list", []],
	])("draws nothing for %s", (_name, hops) => {
		const { container } = render(<RedirectHops hops={hops} />);

		expect(container).toBeEmptyDOMElement();
	});
});
