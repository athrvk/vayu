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
 * The MCP tool fields write the stored tool and read it back (#3762), inside a card that is closed
 * over a stored tool (#4036). Monaco does not run in jsdom, so the schema editor is a textarea
 * here, which also means its model disposal on unmount is not exercised: what these cases hold is
 * that the text lives in this component, not in the editor.
 */

import { useState } from "react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useTabSelectionStore } from "@/stores";
import type { McpTool } from "@/types";
import McpToolFields, { MCP_TOOL_ROW_ID } from "./McpToolFields";
import { SCHEMA_WITHOUT_NAME } from "./mcp-tool";

vi.mock("@/components/ui", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/ui")>()),
	CodeEditor: ({
		value,
		onChange,
		ariaLabel,
	}: {
		value: string;
		onChange: (v: string) => void;
		ariaLabel: string;
	}) => (
		<textarea aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} />
	),
}));

/**
 * The fields over a stored tool the way the panel holds one, with every write
 * recorded; `store` is what the round trip makes of a write before it is read
 * back.
 */
function Harness({
	initial,
	writes,
	body = "",
	requestId = "req_1",
	store = (next) => next,
}: {
	initial?: McpTool;
	writes: Array<McpTool | undefined>;
	body?: string;
	requestId?: string;
	store?: (next: McpTool | undefined) => McpTool | undefined;
}) {
	const [tool, setTool] = useState<McpTool | undefined>(initial);
	return (
		<McpToolFields
			tool={tool}
			body={body}
			requestId={requestId}
			onToolChange={(next) => {
				writes.push(next);
				setTool(store(next));
			}}
		/>
	);
}

/** The same JSON value with every object's members in reverse order. */
function reversed(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(reversed);
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(
		Object.entries(value)
			.reverse()
			.map(([key, member]) => [key, reversed(member)])
	);
}

function reversedMembers(tool: McpTool | undefined): McpTool | undefined {
	return tool && (reversed(tool) as McpTool);
}

/** Stored tools the fields do not write themselves; each looped the resync (#4030). */
const UNWRITTEN_TOOLS: Array<[string, unknown]> = [
	["an extra member", { name: "search", description: "Finds things" }],
	["a name with trailing space", { name: "search " }],
	["a blank name", { name: " " }],
	["a null input schema", { name: "search", inputSchema: null }],
	["a null output schema", { name: "search", outputSchema: null }],
];

const SCHEMA = '{"type":"object","properties":{"region":{"x-mcp-header":"Region"}}}';
const OUTPUT = '{"type":"object","properties":{"rows":{"type":"array"}}}';

const callBody = (name: string) =>
	JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name } });
const MISMATCH = /so no Mcp-Param-\* header is sent/;

/** The card's own toggle: its header, named by the title and the summary beside it. */
function toggleCard() {
	fireEvent.click(screen.getByRole("button", { name: /^MCP tool/ }));
}
function openCard() {
	toggleCard();
	expect(screen.getByLabelText("MCP tool")).toBeInTheDocument();
}
function setName(value: string) {
	fireEvent.change(screen.getByLabelText("MCP tool"), { target: { value } });
}
function setSchema(value: string) {
	fireEvent.change(screen.getByLabelText("MCP tool input schema"), { target: { value } });
}
function setOutputSchema(value: string) {
	fireEvent.change(screen.getByLabelText("MCP tool output schema"), { target: { value } });
}

beforeEach(() => {
	useTabSelectionStore.getState().clearAll();
});

describe("McpToolFields", () => {
	it("stores a tool once it is named, then adds the schema to it", () => {
		const writes: Array<McpTool | undefined> = [];
		render(<Harness writes={writes} />);

		setName("execute_sql");
		setSchema(SCHEMA);

		expect(writes).toEqual([
			{ name: "execute_sql" },
			{ name: "execute_sql", inputSchema: JSON.parse(SCHEMA) },
		]);
	});

	it("describes the name field by its hint, and by the error as well while there is one", () => {
		const writes: Array<McpTool | undefined> = [];
		render(<Harness writes={writes} />);
		const name = screen.getByLabelText("MCP tool");
		const hint = "The tool a tools/call body names. Set it to mirror x-mcp-header arguments.";
		expect(name).toHaveAccessibleDescription(hint);

		setSchema(SCHEMA);

		expect(name).toHaveAccessibleDescription(`${hint} ${SCHEMA_WITHOUT_NAME}`);
	});

	it("shows a stored tool and keeps what was typed rather than re-indenting it", () => {
		const writes: Array<McpTool | undefined> = [];
		render(
			<Harness writes={writes} initial={{ name: "t", inputSchema: { type: "object" } }} />
		);
		openCard();

		expect(screen.getByLabelText("MCP tool")).toHaveValue("t");
		expect(
			JSON.parse(
				(screen.getByLabelText("MCP tool input schema") as HTMLTextAreaElement).value
			)
		).toEqual({ type: "object" });

		setSchema('{"type":"object","a":1}');
		expect(screen.getByLabelText("MCP tool input schema")).toHaveValue(
			'{"type":"object","a":1}'
		);
	});

	it("clears the stored tool when both fields are emptied", () => {
		const writes: Array<McpTool | undefined> = [];
		render(<Harness writes={writes} initial={{ name: "t" }} />);
		openCard();

		setName("");

		expect(writes).toEqual([undefined]);
	});

	it("keeps the stored tool while the schema is not valid JSON, and says so", () => {
		const writes: Array<McpTool | undefined> = [];
		render(<Harness writes={writes} initial={{ name: "t" }} />);
		openCard();

		setSchema('{"type":');

		expect(writes).toEqual([]);
		expect(screen.getByRole("alert")).toHaveTextContent(
			"The input schema must be a JSON object."
		);
		expect(screen.getByLabelText("MCP tool input schema")).toHaveValue('{"type":');
	});

	it("stores no tool for a schema with no name, and says why", () => {
		const writes: Array<McpTool | undefined> = [];
		render(<Harness writes={writes} />);

		setSchema("{}");

		expect(writes).toEqual([]);
		expect(screen.getByRole("alert")).toHaveTextContent("Name the tool");
	});

	it("keeps what was typed when the stored schema comes back with its members reordered", () => {
		const writes: Array<McpTool | undefined> = [];
		render(<Harness writes={writes} store={reversedMembers} />);

		setName("execute_sql");
		setSchema(SCHEMA);
		const edited = '{"type":"object","properties":{"region":{"x-mcp-header":"Zone"}}}';
		setSchema(edited);

		expect(screen.getByLabelText("MCP tool input schema")).toHaveValue(edited);
		expect(writes).toEqual([
			{ name: "execute_sql" },
			{ name: "execute_sql", inputSchema: JSON.parse(SCHEMA) },
			{ name: "execute_sql", inputSchema: JSON.parse(edited) },
		]);
	});

	it("names the schema editor's group and describes it by the schema's error", () => {
		render(<Harness writes={[]} initial={{ name: "t" }} />);
		openCard();
		const group = screen.getByRole("group", { name: "Input schema" });
		expect(group).not.toHaveAttribute("aria-describedby");

		setSchema("[]");

		expect(group).toHaveAccessibleDescription("The input schema must be a JSON object.");
	});

	it("stores the output schema, and keeps it through an edit of the name or the input schema", () => {
		const writes: Array<McpTool | undefined> = [];
		render(<Harness writes={writes} initial={{ name: "t" }} />);
		openCard();

		setOutputSchema(OUTPUT);
		setName("t2");
		setSchema(SCHEMA);

		const output = JSON.parse(OUTPUT);
		expect(writes).toEqual([
			{ name: "t", outputSchema: output },
			{ name: "t2", outputSchema: output },
			{ name: "t2", inputSchema: JSON.parse(SCHEMA), outputSchema: output },
		]);
	});

	it("shows a stored output schema, and clears it when it is emptied", () => {
		const writes: Array<McpTool | undefined> = [];
		render(
			<Harness writes={writes} initial={{ name: "t", outputSchema: JSON.parse(OUTPUT) }} />
		);
		openCard();

		expect(
			JSON.parse(
				(screen.getByLabelText("MCP tool output schema") as HTMLTextAreaElement).value
			)
		).toEqual(JSON.parse(OUTPUT));

		setOutputSchema("");
		expect(writes).toEqual([{ name: "t" }]);
	});

	it("says what is wrong with an output schema that is not an object, on its own group", () => {
		const writes: Array<McpTool | undefined> = [];
		render(<Harness writes={writes} initial={{ name: "t" }} />);
		openCard();
		const group = screen.getByRole("group", { name: "Output schema" });

		setOutputSchema("[]");

		expect(writes).toEqual([]);
		expect(group).toHaveAccessibleDescription("The output schema must be a JSON object.");
		expect(screen.getByRole("group", { name: "Input schema" })).not.toHaveAttribute(
			"aria-describedby"
		);
	});

	it("takes a tool another writer stored", () => {
		const writes: Array<McpTool | undefined> = [];
		const { rerender } = render(
			<McpToolFields
				tool={undefined}
				body=""
				requestId="req_1"
				onToolChange={(t) => writes.push(t)}
			/>
		);

		rerender(
			<McpToolFields
				tool={{ name: "from_agent" }}
				body=""
				requestId="req_1"
				onToolChange={(t) => writes.push(t)}
			/>
		);

		expect(screen.getByLabelText("MCP tool")).toHaveValue("from_agent");
		expect(writes).toEqual([]);
	});

	it.each(UNWRITTEN_TOOLS)(
		"opens a stored tool with %s, showing it and writing nothing",
		(_, stored) => {
			const writes: Array<McpTool | undefined> = [];
			render(<Harness writes={writes} initial={stored as McpTool} />);
			openCard();

			expect(screen.getByLabelText("MCP tool")).toHaveValue((stored as McpTool).name);
			expect(writes).toEqual([]);
		}
	);

	it("keeps the members it does not draw through an edit of the name", () => {
		const writes: Array<McpTool | undefined> = [];
		const stored = {
			name: "search",
			title: "Search",
			annotations: { readOnlyHint: true },
			inputSchema: { type: "object" },
		};
		render(<Harness writes={writes} initial={stored} />);
		openCard();

		setName("search2");

		expect(writes).toEqual([{ ...stored, name: "search2" }]);
	});

	it("drops a schema from a stored tool only when its field is emptied", () => {
		const writes: Array<McpTool | undefined> = [];
		const stored = { name: "t", title: "T", inputSchema: { type: "object" } };
		render(<Harness writes={writes} initial={stored} />);
		openCard();

		setSchema("");

		expect(writes).toEqual([{ name: "t", title: "T" }]);
		expect(writes[0]).not.toHaveProperty("inputSchema");
	});

	it("adopts a tool written from outside once, and keeps what is typed after it", () => {
		const writes: Array<McpTool | undefined> = [];
		const { rerender } = render(
			<McpToolFields
				tool={{ name: "a", title: "A" }}
				body=""
				requestId="req_1"
				onToolChange={(t) => writes.push(t)}
			/>
		);
		openCard();

		rerender(
			<McpToolFields
				tool={{ name: "b", description: "from the agent" }}
				body=""
				requestId="req_1"
				onToolChange={(t) => writes.push(t)}
			/>
		);
		expect(screen.getByLabelText("MCP tool")).toHaveValue("b");

		setName("typed");
		expect(screen.getByLabelText("MCP tool")).toHaveValue("typed");
		expect(writes).toEqual([{ name: "typed", description: "from the agent" }]);
	});
});

describe("McpToolFields, a body calling another tool", () => {
	it("names both tools on a line under the card, readable while it is closed", () => {
		render(<Harness writes={[]} initial={{ name: "search" }} body={callBody("other_tool")} />);

		expect(screen.queryByLabelText("MCP tool")).not.toBeInTheDocument();
		expect(
			screen.getByText(
				/The body calls "other_tool" and the tool is "search", so no Mcp-Param-\* header is sent\./
			)
		).toBeVisible();
	});

	it("says nothing when the body calls the stored tool", () => {
		render(<Harness writes={[]} initial={{ name: "search" }} body={callBody("search")} />);

		expect(screen.queryByText(MISMATCH)).not.toBeInTheDocument();
	});

	it("says nothing about a name a data row binds at send", () => {
		render(<Harness writes={[]} initial={{ name: "search" }} body={callBody("{{tool}}")} />);

		expect(screen.queryByText(MISMATCH)).not.toBeInTheDocument();
	});

	it("keeps the no-tool sentence alone when no tool is stored", () => {
		render(<Harness writes={[]} body={callBody("other_tool")} />);

		expect(
			screen.getByText(/With no tool set, no Mcp-Param-\* header is sent\./)
		).toBeInTheDocument();
		expect(screen.queryByText(/The body calls/)).not.toBeInTheDocument();
	});

	it("says no tool is set under the card while it is closed over no tool", () => {
		render(<Harness writes={[]} />);
		toggleCard();

		expect(screen.queryByLabelText("MCP tool")).not.toBeInTheDocument();
		expect(
			screen.getByText(/With no tool set, no Mcp-Param-\* header is sent\./)
		).toBeVisible();
	});

	it("follows the tool name as it is typed", () => {
		render(<Harness writes={[]} initial={{ name: "search" }} body={callBody("other_tool")} />);
		openCard();
		expect(screen.getByText(MISMATCH)).toBeInTheDocument();

		setName("other_tool");

		expect(screen.queryByText(MISMATCH)).not.toBeInTheDocument();
	});
});

const header = () => screen.getByRole("button", { name: /^MCP tool/ });
const fieldsShown = () => screen.queryByLabelText("MCP tool") !== null;
const STORED: McpTool = {
	name: "search",
	inputSchema: JSON.parse(SCHEMA),
	outputSchema: JSON.parse(OUTPUT),
};

describe("McpToolFields, the card", () => {
	it("renders closed over a stored tool, naming it and its schemas in the header", () => {
		render(<Harness writes={[]} initial={STORED} />);

		expect(header()).toHaveTextContent("search · input schema · output schema");
		expect(header()).toHaveAttribute("aria-expanded", "false");
		expect(fieldsShown()).toBe(false);
		expect(screen.queryByLabelText("MCP tool input schema")).not.toBeInTheDocument();
		expect(screen.queryByLabelText("MCP tool output schema")).not.toBeInTheDocument();
	});

	it("shows the stored text once it is opened", () => {
		render(<Harness writes={[]} initial={STORED} />);

		openCard();

		expect(screen.getByLabelText("MCP tool")).toHaveValue("search");
		expect(
			JSON.parse(
				(screen.getByLabelText("MCP tool input schema") as HTMLTextAreaElement).value
			)
		).toEqual(JSON.parse(SCHEMA));
		expect(
			JSON.parse(
				(screen.getByLabelText("MCP tool output schema") as HTMLTextAreaElement).value
			)
		).toEqual(JSON.parse(OUTPUT));
	});

	it("keeps the headers note inside the card", () => {
		render(<Harness writes={[]} initial={STORED} />);
		expect(screen.queryByText(/engine adds Accept/)).not.toBeInTheDocument();

		openCard();

		expect(screen.getByText(/engine adds Accept/)).toBeInTheDocument();
	});

	it("renders open over no tool, saying none is set", () => {
		render(<Harness writes={[]} />);

		expect(header()).toHaveAttribute("aria-expanded", "true");
		expect(header()).toHaveTextContent("None set");
		expect(fieldsShown()).toBe(true);
	});

	it("does not collapse when typing a name commits a tool", () => {
		const writes: Array<McpTool | undefined> = [];
		render(<Harness writes={writes} />);

		setName("execute_sql");

		expect(writes).toEqual([{ name: "execute_sql" }]);
		expect(header()).toHaveTextContent("execute_sql");
		expect(fieldsShown()).toBe(true);
	});

	it("keeps an edit that is typed but not re-indented through a close and a reopen", () => {
		render(<Harness writes={[]} initial={STORED} />);
		openCard();
		const typed = '{"type":"object","a":1}';
		setSchema(typed);

		toggleCard();
		expect(fieldsShown()).toBe(false);
		toggleCard();

		expect(screen.getByLabelText("MCP tool input schema")).toHaveValue(typed);
	});

	it("names an invalid schema on the header and cannot be closed over it", () => {
		render(<Harness writes={[]} initial={STORED} />);
		openCard();

		setSchema('{"type":');
		expect(header()).toHaveTextContent("Invalid input schema");
		toggleCard();

		expect(fieldsShown()).toBe(true);
		expect(screen.getByRole("alert")).toHaveTextContent(
			"The input schema must be a JSON object."
		);
		expect(useTabSelectionStore.getState().getOpenElementRows("req_1")).toEqual(
			new Set([MCP_TOOL_ROW_ID])
		);
	});

	it("names an invalid output schema, and a schema with no name", () => {
		render(<Harness writes={[]} initial={{ name: "t" }} />);
		openCard();

		setOutputSchema("[]");
		expect(header()).toHaveTextContent("Invalid output schema");

		setOutputSchema("");
		setName("");
		setSchema("{}");
		expect(header()).toHaveTextContent("Name needed");
	});

	it("opens a stored tool whose fields are already wrong, and stays open once they are fixed", () => {
		render(<Harness writes={[]} initial={{ name: " ", inputSchema: { type: "object" } }} />);

		expect(header()).toHaveAttribute("aria-expanded", "true");
		expect(header()).toHaveTextContent("Name needed");

		setName("fixed");

		expect(fieldsShown()).toBe(true);
	});

	it("keeps the editors' boxes on the card's own surface rule", () => {
		render(<Harness writes={[]} />);

		const box = screen.getByLabelText("MCP tool input schema").closest("div");
		expect(box).toHaveClass("border-rule");
		expect(box).not.toHaveClass("border-input");
		expect(box?.closest(".surface-card")).not.toBeNull();
	});
});

describe("McpToolFields, remembering the card", () => {
	it("keeps an opened card open when the request's panel is mounted again", () => {
		const first = render(<Harness writes={[]} initial={STORED} requestId="req_1" />);
		openCard();
		first.unmount();

		render(<Harness writes={[]} initial={STORED} requestId="req_1" />);

		expect(fieldsShown()).toBe(true);
	});

	it("keeps it closed again after it was opened and closed", () => {
		const first = render(<Harness writes={[]} initial={STORED} requestId="req_1" />);
		openCard();
		toggleCard();
		first.unmount();

		render(<Harness writes={[]} initial={STORED} requestId="req_1" />);

		expect(fieldsShown()).toBe(false);
	});

	it("leaves another request's card to its own default", () => {
		const first = render(<Harness writes={[]} initial={STORED} requestId="req_1" />);
		openCard();
		first.unmount();

		render(<Harness writes={[]} initial={STORED} requestId="req_2" />);

		expect(fieldsShown()).toBe(false);
	});

	it("files the choice under the request, as a row the Elements list never draws", () => {
		render(<Harness writes={[]} initial={STORED} requestId="req_1" />);
		openCard();

		expect(useTabSelectionStore.getState().getOpenElementRows("req_1")).toEqual(
			new Set([MCP_TOOL_ROW_ID])
		);
	});

	it("keeps the choice of a request with no id to the component, and files nothing", () => {
		const props = { tool: STORED, body: "", requestId: null, onToolChange: () => {} };
		const first = render(<McpToolFields {...props} />);
		openCard();
		expect(fieldsShown()).toBe(true);
		first.unmount();

		render(<McpToolFields {...props} />);

		expect(fieldsShown()).toBe(false);
		expect(useTabSelectionStore.getState().openElementRows.size).toBe(0);
	});
});
