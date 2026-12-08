/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * `update_request { requestId, body }` over a saved request: a `body` with no
 * `bodyType` keeps the stored mode, and an `mcp` body with no `mcpTool` keeps
 * the stored tool (#4223). `create_request` keeps the `text` default.
 *
 * Mutation check: default the mode to `text` in `bodyOver` instead of the
 * stored one, and the mcp, json and form cases fail.
 */

import { describe, expect, test, vi } from "vitest";
import { dispatchTool } from "../tools.js";
import { ctxWith, fakeClient, firstText } from "../tools.testkit.js";

const TOOL = {
	name: "search",
	inputSchema: { type: "object", properties: { query: { "x-mcp-header": "Query" } } },
};
const CALL = '{"method":"tools/call","params":{"name":"search","arguments":{"query":"b"}}}';

/** A client whose saved request `req_1` stores @p body. */
const storing = (body: Record<string, unknown> | undefined) =>
	fakeClient({
		getRequest: vi.fn().mockResolvedValue({
			id: "req_1",
			name: "Search",
			method: "POST",
			url: "https://mcp.example.com/mcp",
			...(body ? { body, bodyType: body.mode } : {}),
			elements: [],
		}),
	});

const update = (client: ReturnType<typeof fakeClient>, args: Record<string, unknown>) =>
	dispatchTool(
		"update_request",
		{ requestId: "req_1", ...args },
		ctxWith(client, { allowWrites: true })
	);

const written = (client: ReturnType<typeof fakeClient>) =>
	(client.updateRequest as ReturnType<typeof vi.fn>).mock.calls[0][1] as Record<string, unknown>;

describe("update_request: a body with no bodyType over a saved request (#4223)", () => {
	test("keeps a stored mcp body's mode and tool, and says the tool was kept", async () => {
		const client = storing({ mode: "mcp", content: "{}", mcpTool: TOOL });
		const res = await update(client, { body: CALL });

		expect(res.isError).toBeFalsy();
		expect(written(client)).toEqual({
			body: { mode: "mcp", content: CALL, mcpTool: TOOL },
			bodyType: "mcp",
		});
		expect(res.content.map((c) => c.text).join("\n")).toContain(
			"The stored MCP tool (mcpTool) was kept"
		);
	});

	test("keeps a stored json mode", async () => {
		const client = storing({ mode: "json", content: "{}" });
		await update(client, { body: '{"a":1}' });

		expect(written(client)).toEqual({
			body: { mode: "json", content: '{"a":1}' },
			bodyType: "json",
		});
	});

	test("splits the body into fields under a stored form mode", async () => {
		const client = storing({ mode: "x-www-form-urlencoded", fields: [] });
		await update(client, { body: "a=1&b=2" });

		expect(written(client)).toEqual({
			body: {
				mode: "x-www-form-urlencoded",
				fields: [
					{ key: "a", value: "1", enabled: true },
					{ key: "b", value: "2", enabled: true },
				],
			},
			bodyType: "x-www-form-urlencoded",
		});
	});

	test("refuses a body over a stored binary file before any write, naming bodyType", async () => {
		const client = storing({ mode: "binary", file: { src: "/tmp/a.bin" } });
		const res = await update(client, { body: "hello" });

		expect(res.isError).toBe(true);
		expect(firstText(res)).toContain('"bodyType"');
		expect(client.updateRequest).not.toHaveBeenCalled();
	});

	test.each([
		["a none body", { mode: "none" }],
		["no body at all", undefined],
	])("writes text over %s", async (_case, body) => {
		const client = storing(body);
		await update(client, { body: "hello" });

		expect(written(client)).toEqual({
			body: { mode: "text", content: "hello" },
			bodyType: "text",
		});
	});

	test("a stated bodyType wins over the stored mode and reads nothing", async () => {
		const client = storing({ mode: "json", content: "{}" });
		await update(client, { body: "<a/>", bodyType: "xml" });

		expect(written(client)).toEqual({
			body: { mode: "xml", content: "<a/>" },
			bodyType: "xml",
		});
		expect(client.getRequest).not.toHaveBeenCalled();
	});

	test("takes no stored tool into a body the call turns to another mode", async () => {
		const client = storing({ mode: "mcp", content: "{}", mcpTool: TOOL });
		const res = await update(client, { body: "{}", bodyType: "json" });

		expect(written(client)).toEqual({
			body: { mode: "json", content: "{}" },
			bodyType: "json",
		});
		expect(res.content.map((c) => c.text).join("\n")).not.toContain("was kept");
	});

	test("bodyType with no body is still refused", async () => {
		const client = storing({ mode: "json", content: "{}" });
		const res = await update(client, { bodyType: "json" });

		expect(res.isError).toBe(true);
		expect(client.updateRequest).not.toHaveBeenCalled();
	});

	test("create_request still defaults a body with no bodyType to text", async () => {
		const client = fakeClient();
		await dispatchTool(
			"create_request",
			{ collectionId: "c1", name: "N", url: "https://api.example.com", body: "hello" },
			ctxWith(client, { allowWrites: true })
		);

		const payload = (client.createRequest as ReturnType<typeof vi.fn>).mock.calls[0][0];
		expect(payload).toMatchObject({
			body: { mode: "text", content: "hello" },
			bodyType: "text",
		});
		expect(client.getRequest).not.toHaveBeenCalled();
	});
});
