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
 * What a Console row draws of a response body that carried a secret variable's value (#4147): the
 * body band and an MCP reply's tool result of a Send row, a script request's base64 body, and a
 * collection-run step's body read back from its stored trace, which `StepExchange` masks with the
 * scope the step's request belongs to. The values are the marker the builder wrote
 * (`console-rows.response-body.test.ts` holds the builder), a variable not marked secret is drawn
 * as stored, and an uncut body keeps a character that merely equals a secret's first.
 *
 * Mutation checks (each run, each failed, each restored): return the Send's body from
 * `sendResponseBody` (`console-rows.ts`) unmasked and the Send and MCP cases fail; return the script
 * request's `responseBody` unmasked and the base64 case fails; pass `consoleSecretMasker([])` to
 * `maskedExchange` in `StepExchange` and the step cases that hide the value fail; drop
 * `bodyTruncated` from the stored step's response (`responseHeadFromTrace`) and "hides the prefix of
 * a body storage truncated" fails.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render as renderPlain, screen } from "@testing-library/react";
import { render } from "@/test/render-with-tooltips";
import type { RunReport } from "@/types";
import type { ResponseState } from "@/modules/request-builder/types";
import type { ConsoleRow, ConsoleSendRow, ConsoleStepRow } from "@/stores/console-store";
import { consoleSecretMasker, sendConsoleRows } from "./console-rows";
import { ExchangeView } from "./ExchangeView";
import { bodyEditor } from "./exchange-bands.testkit";
import { StepRow } from "./StepRow";

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <pre data-testid="code-editor">{value}</pre>,
}));

const SECRET = "s3cr3t/key";

const state = vi.hoisted(() => ({
	report: undefined as RunReport | undefined,
	variables: {} as Record<string, { value: string; secret?: boolean }>,
}));

vi.mock("@/queries/runs", () => ({
	useRunReportQuery: (runId: string | null) => ({
		data: runId ? state.report : undefined,
		isLoading: false,
		error: null,
		refetch: vi.fn(),
	}),
}));

vi.mock("@/queries/collections", () => ({
	useRequestQuery: () => ({ data: undefined }),
}));

vi.mock("@/hooks/useVariableResolver", () => ({
	useVariableResolver: () => ({ getAllVariables: () => ({ ...state.variables }) }),
}));

beforeEach(() => {
	state.variables = {};
});
afterEach(cleanup);

const reply = (body: string, overrides: Partial<ResponseState> = {}): ResponseState => ({
	status: 200,
	statusText: "OK",
	headers: { "content-type": "application/json" },
	body,
	bodyRaw: body,
	size: body.length,
	time: 5,
	...overrides,
});

const sendRows = (response: ResponseState, secrets: string[] = [SECRET]) =>
	sendConsoleRows({ method: "GET", url: "https://api.test/v1", response, secrets });

const sendExchange = (response: ResponseState, secrets?: string[]) =>
	(sendRows(response, secrets).find((row) => row.kind === "send") as ConsoleSendRow).exchange;

describe("a Send row's response body", () => {
	it("draws the marker where the server echoed the value", () => {
		renderPlain(<ExchangeView exchange={sendExchange(reply(`{"echo":"${SECRET}"}`))} />);

		expect(bodyEditor("Response body").textContent).toContain('"echo": "<redacted>"');
		expect(document.body.textContent).not.toContain(SECRET);
	});

	it("draws a variable that is not marked secret as received", () => {
		renderPlain(<ExchangeView exchange={sendExchange(reply(`{"echo":"${SECRET}"}`), [])} />);

		expect(bodyEditor("Response body").textContent).toContain(`"echo": "${SECRET}"`);
	});

	it("draws the marker in an MCP tool result as well as in the band", () => {
		const text = `token ${SECRET} rejected`;
		const result = JSON.stringify({
			jsonrpc: "2.0",
			id: 2,
			result: { isError: true, content: [{ type: "text", text }] },
		});
		renderPlain(<ExchangeView exchange={sendExchange(reply(result, { mcp: {} }))} />);

		expect(screen.getByLabelText("MCP result")).toHaveTextContent("token <redacted> rejected");
		expect(document.body.textContent).not.toContain(SECRET);
	});
});

describe("a script request's base64 response body", () => {
	const scriptExchange = (secrets?: string[]) => {
		const rows = sendRows(
			reply("{}", {
				consoleLogs: [
					{ source: "pre", level: "info", message: "GET t 200", scriptRequest: 0 },
				],
				scriptRequests: [
					{
						source: "pre",
						status: 200,
						totalMs: 4,
						request: { method: "GET", url: "https://api.test/t" },
						response: {
							headers: { "content-type": "text/plain" },
							body: btoa(`token=${SECRET}`),
							bodyEncoding: "base64",
						},
					},
				],
			}),
			secrets
		);
		const row = rows.find((r) => r.kind === "scriptRequest");
		if (row?.kind !== "scriptRequest") throw new Error("no script request row");
		return row.exchange;
	};

	it("draws the decoded text with the marker over the value", () => {
		renderPlain(<ExchangeView exchange={scriptExchange()} />);

		expect(bodyEditor("Response body").textContent).toBe("token=<redacted>");
	});

	it("draws a variable that is not marked secret as stored", () => {
		renderPlain(<ExchangeView exchange={scriptExchange([])} />);

		expect(bodyEditor("Response body").textContent).toBe(`token=${SECRET}`);
	});
});

const row = {
	id: 1,
	kind: "step",
	runId: "run_7",
	iteration: 0,
	stepIndex: 1,
	name: "Get token",
	outcome: "passed",
	method: "GET",
	url: "https://api.test/token",
	status: 200,
	timeMs: 9,
	sizeBytes: 15,
} as ConsoleRow & ConsoleStepRow;

function openStep(response: Record<string, unknown>) {
	state.report = {
		metadata: { scenario: { collectionId: "col_run" } },
		results: [
			{
				timestamp: 1_700_000_000_000,
				statusCode: 200,
				latencyMs: 9,
				trace: {
					iteration: 0,
					stepIndex: 1,
					stepName: "Get token",
					outcome: "passed",
					request: { method: "GET", url: "https://api.test/token" },
					response: { headers: { "content-type": "text/plain" }, ...response },
				},
			},
		],
	} as unknown as RunReport;
	render(
		<StepRow row={row} isExpanded onToggle={() => {}} masker={consoleSecretMasker([SECRET])} />
	);
	return bodyEditor("Response body").textContent;
}

describe("a collection-run step's response body", () => {
	it("draws the marker over a secret variable's value in the scope", () => {
		state.variables = { tenant: { value: SECRET, secret: true } };

		expect(openStep({ body: `echo ${SECRET} done` })).toBe("echo <redacted> done");
	});

	it("draws a variable that is not marked secret as stored", () => {
		state.variables = { tenant: { value: SECRET } };

		expect(openStep({ body: `echo ${SECRET} done` })).toBe(`echo ${SECRET} done`);
	});

	it("hides the prefix of a body storage truncated, and only of a truncated one", () => {
		state.variables = { tenant: { value: SECRET, secret: true } };

		expect(openStep({ body: "echo s3cr3", bodyTruncated: true })).toBe("echo <redacted>");
		cleanup();
		expect(openStep({ body: "echo s3cr3" })).toBe("echo s3cr3");
	});
});
