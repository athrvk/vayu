/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { describe, expect, it, vi } from "vitest";

const importFetch = vi.hoisted(() => vi.fn());
vi.mock("@/services/api", () => ({ apiService: { importFetch } }));

import { specFetchUrl } from "./spec-fetch-url";

describe("specFetchUrl", () => {
	it("fetches under the cap it was made with and answers the document text", async () => {
		importFetch.mockResolvedValue({ content: "openapi: 3.0.0", sourceUrl: "https://x/spec" });

		await expect(specFetchUrl(2048)("https://x/spec")).resolves.toBe("openapi: 3.0.0");
		expect(importFetch).toHaveBeenCalledWith(
			"https://x/spec",
			2048,
			undefined,
			undefined,
			undefined
		);
	});

	it("forwards the `$ref` marking the bundler passes", async () => {
		importFetch.mockResolvedValue({ content: "{}" });
		const options = { reference: true, sourceUrl: "https://x/spec" };

		await specFetchUrl(10)("https://x/schema.json", options);

		expect(importFetch).toHaveBeenLastCalledWith(
			"https://x/schema.json",
			10,
			undefined,
			undefined,
			options
		);
	});
});
