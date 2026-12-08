/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { describe, expect, test, vi } from "vitest";
import { dispatchTool } from "../tools.js";
import { fakeClient, ctxWith } from "../tools.testkit.js";

/*
 * An mcp body is a POST (#4224). Mutation check: restore `?? "GET"` in create_request and the
 * first case posts GET; drop `echoNotingMcpOnGet` and the caveat case loses its line.
 */
describe("the method of an mcp body", () => {
	const CALL = '{"method":"tools/list"}';
	const created = { collectionId: "c1", name: "List", url: "https://mcp.example.com/mcp" };
	const createdWith = async (args: Record<string, unknown>) => {
		const client = fakeClient();
		await dispatchTool(
			"create_request",
			{ ...created, ...args },
			ctxWith(client, { allowWrites: true })
		);
		return (client.createRequest as ReturnType<typeof vi.fn>).mock.calls[0][0];
	};

	test("create_request stores POST and the mcp marker when no method is stated", async () => {
		const payload = await createdWith({ bodyType: "mcp", body: CALL });
		expect(payload).toMatchObject({ method: "POST", methodSource: "mcp" });
	});

	test("create_request stores a stated method as given, with no marker", async () => {
		const payload = await createdWith({ bodyType: "mcp", body: CALL, method: "GET" });
		expect(payload.method).toBe("GET");
		expect(Object.keys(payload)).not.toContain("methodSource");
	});

	test.each([
		["a json body", { bodyType: "json", body: "{}" }],
		["a graphql body", { bodyType: "graphql", body: "{ a }" }],
		["no body", {}],
	])("create_request stores GET and no marker for %s", async (_case, args) => {
		const payload = await createdWith(args);
		expect(payload.method).toBe("GET");
		expect(Object.keys(payload)).not.toContain("methodSource");
	});

	test.each([
		["GET", true],
		["POST", false],
	])("update_request answering a %s row names the caveat: %s", async (method, caveat) => {
		const client = fakeClient({
			updateRequest: vi.fn().mockResolvedValue({
				id: "req_1",
				method,
				body: { mode: "mcp", content: CALL },
			}),
		});
		const res = await dispatchTool(
			"update_request",
			{ requestId: "req_1", bodyType: "mcp", body: CALL },
			ctxWith(client, { allowWrites: true })
		);
		expect(res.isError).toBeFalsy();
		expect(
			res.content
				.map((part) => part.text)
				.join("\n")
				.includes("MCP call stored on GET")
		).toBe(caveat);
	});

	test("update_request names the caveat on the write that reads no stored row", async () => {
		const client = fakeClient({
			updateRequest: vi
				.fn()
				.mockResolvedValue({ id: "req_1", method: "GET", body: { mode: "mcp" } }),
		});
		const res = await dispatchTool(
			"update_request",
			{ requestId: "req_1", method: "GET" },
			ctxWith(client, { allowWrites: true })
		);
		expect(client.getRequest).not.toHaveBeenCalled();
		expect(res.content.map((part) => part.text).join("\n")).toContain("MCP call stored on GET");
	});

	test("update_request answering a GET row with another body has no caveat", async () => {
		const client = fakeClient({
			updateRequest: vi
				.fn()
				.mockResolvedValue({ id: "req_1", method: "GET", body: { mode: "json" } }),
		});
		const res = await dispatchTool(
			"update_request",
			{ requestId: "req_1", name: "Renamed" },
			ctxWith(client, { allowWrites: true })
		);
		expect(res.content).toHaveLength(1);
	});

	test("update_request never states a method of its own", async () => {
		const client = fakeClient();
		await dispatchTool(
			"update_request",
			{ requestId: "req_1", bodyType: "mcp", body: CALL },
			ctxWith(client, { allowWrites: true })
		);
		const payload = (client.updateRequest as ReturnType<typeof vi.fn>).mock.calls[0][1];
		expect(Object.keys(payload)).not.toContain("method");
	});
});
