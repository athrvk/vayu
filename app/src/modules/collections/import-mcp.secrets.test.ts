/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/** What a Dismissed MCP preview hands back to the form (#4033): everything but the secrets. */

import { describe, it, expect } from "vitest";
import type { KeyValueItem } from "@/types";
import { emptyMcpForm, withoutSecrets, type McpFormState } from "./import-mcp";
import { SERVER, serverTree } from "./import-mcp-tab.testkit";

const row = (id: string, key: string, value: string, enabled = true): KeyValueItem => ({
	id,
	key,
	value,
	enabled,
});

function sentForm(over: Partial<McpFormState> = {}): McpFormState {
	return {
		...emptyMcpForm(),
		url: SERVER,
		token: "s3cret",
		headers: [
			row("1", "X-Tenant", "acme"),
			row("2", " authorization ", "Bearer typed"),
			row("3", "Cookie", "session=abc", false),
			row("4", "", ""),
		],
		include: { tools: true, resources: true, prompts: false },
		...over,
	};
}

describe("withoutSecrets", () => {
	const result = serverTree({ blankedHeaders: ["Authorization"] });

	it("clears the token and keeps the URL, the include ticks and the plain header", () => {
		const next = withoutSecrets(sentForm(), result);

		expect(next.token).toBe("");
		expect(next.url).toBe(SERVER);
		expect(next.include).toEqual({ tools: true, resources: true, prompts: false });
		expect(next.headers[0]).toEqual(row("1", "X-Tenant", "acme"));
	});

	it("blanks the value of a row the engine blanked, matched case- and space-insensitively", () => {
		const next = withoutSecrets(sentForm(), result);

		expect(next.headers[1]).toEqual(row("2", " authorization ", ""));
	});

	it("leaves a row the connect never sent as it was, and the spare row", () => {
		const next = withoutSecrets(sentForm(), serverTree({ blankedHeaders: ["Cookie"] }));

		// Disabled, so never sent: nothing of it was blanked by the engine.
		expect(next.headers[2]).toEqual(row("3", "Cookie", "session=abc", false));
		expect(next.headers[3]).toEqual(row("4", "", ""));
	});

	it("keeps an OAuth choice, and still clears a token left behind it", () => {
		const next = withoutSecrets(sentForm({ auth: "oauth" }), result);

		expect(next.auth).toBe("oauth");
		expect(next.token).toBe("");
	});

	it("blanks no header when the tab holds no result", () => {
		const next = withoutSecrets(sentForm());

		expect(next.token).toBe("");
		expect(next.headers[1].value).toBe("Bearer typed");
	});

	it("does not touch the form it was given", () => {
		const form = sentForm();
		withoutSecrets(form, result);

		expect(form.token).toBe("s3cret");
		expect(form.headers[1].value).toBe("Bearer typed");
	});
});
