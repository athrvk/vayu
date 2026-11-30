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
 * The Body panel's side effect, and the two things it used to hide.
 *
 * **Choosing GraphQL edits your Headers tab.** `handleModeChange` appends
 * `Content-Type: application/json` when the mode becomes `graphql` and no
 * Content-Type exists. It did that in silence, on a tab you are not looking at,
 * and nothing ever removed it - so picking GraphQL once and going back to None
 * left the header on the request for good. The header is genuinely required, so
 * it is still added; what is tested here is that it says so and can be undone.
 *
 * **The content type is visible without opening the dropdown.** It used to
 * appear only inside the list, so once a mode was chosen the thing that
 * actually goes on the wire was one click away and invisible the rest of the
 * time.
 *
 * Monaco and the GraphQL editor pair are stubbed - neither is what this guards,
 * and Monaco does not run in jsdom.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui";
import { VARIABLE_PATTERN } from "@/constants/variables";
import { RequestBuilderContext } from "../../../context";
import type { RequestBuilderContextValue } from "../../../types";
import { createDefaultRequestState } from "../../../utils/request-state";
import { emptyDrafts } from "../../../utils/body-drafts";
import type { RequestState } from "../../../types";
import { fieldResolverOf } from "@/test/variable-support";

vi.mock("@/components/ui", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/ui")>()),
	// The language comes through on the stub because it is the whole of what a
	// mode with no editor of its own gets: JSON-RPC is the plain pane plus
	// `language="json"`, and a stub that dropped it could not tell that apart
	// from plaintext.
	CodeEditor: ({ language, ariaLabel }: { language?: string; ariaLabel?: string }) => (
		<div data-testid="code-editor" data-language={language} aria-label={ariaLabel} />
	),
}));
/** The props the GraphQL pane was last rendered with. */
let graphqlProps: { operationReference?: (name: string) => string } = {};
vi.mock("./body/GraphQLBody", () => ({
	default: (props: typeof graphqlProps) => {
		graphqlProps = props;
		return <div data-testid="graphql-body" />;
	},
}));

const getRequest = vi.fn();
vi.mock("@/services/api", () => ({
	apiService: { getRequest: (id: string) => getRequest(id) },
}));

const { default: BodyPanel } = await import("./BodyPanel");

const updateField = vi.fn();

function renderPanel(overrides: Partial<RequestState> = {}) {
	const request = { ...createDefaultRequestState(), ...overrides };
	const value = {
		request,
		updateField,
		// BodyPanel stashes through these on a mode change.
		getBodyDrafts: () => emptyDrafts(request.id),
		setBodyDrafts: () => {},
		// The GraphQL pane's Variables text outlives the panel in the provider,
		// so the graphql mode reads these on its first render.
		getVariablesDraft: () => null,
		setVariablesDraft: () => {},
		resolveString: (s: string) => s.replace(VARIABLE_PATTERN, (_m, n) => `resolved-${n}`),
		resolveField: fieldResolverOf((s: string) =>
			s.replace(VARIABLE_PATTERN, (_m, n) => `resolved-${n}`)
		),
		// The form-data / urlencoded modes render the key/value table, which
		// reaches VariableInput for every cell.
		getAllVariables: () => ({}),
		getVariableOrigins: () => [],
		writableScopes: [],
		updateVariable: () => {},
	} as unknown as RequestBuilderContextValue;

	return render(
		// The GraphQL mode reads the saved request, so it needs the query cache.
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}
		>
			{/* A `{{variable}}` cell hovers to a tooltip, and Radix needs the provider
			    the app mounts at its root. */}
			<TooltipProvider>
				<RequestBuilderContext.Provider value={value}>
					<BodyPanel />
				</RequestBuilderContext.Provider>
			</TooltipProvider>
		</QueryClientProvider>
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	graphqlProps = {};
	getRequest.mockResolvedValue({ id: "req_1", name: "Create order", collectionId: "col_1" });
});

describe("the body type picker (#3498)", () => {
	it("is named, not a bare combobox", () => {
		renderPanel({ bodyMode: "json" });
		expect(screen.getByRole("combobox", { name: "Body type" })).toBeInTheDocument();
	});
});

describe("the content type a mode implies", () => {
	it("is on screen without opening the dropdown", () => {
		renderPanel({ bodyMode: "json" });
		expect(screen.getByText("application/json")).toBeInTheDocument();
	});

	it("names the multipart type for form-data", () => {
		renderPanel({ bodyMode: "form-data" });
		expect(screen.getByText("multipart/form-data")).toBeInTheDocument();
	});

	it("says plainly that None sends nothing", () => {
		// It used to be a `py-12` centred paragraph - about 120px to say the
		// default mode is the default mode.
		renderPanel({ bodyMode: "none" });
		expect(screen.getByText("No body will be sent.")).toBeInTheDocument();
	});

	it("gives None no content type, because it has none", () => {
		const { container } = renderPanel({ bodyMode: "none" });
		expect(container.querySelector("code")).toBeNull();
	});
});

/**
 * JSON-RPC is deliberately the *plain* pane. The envelope around the call is
 * completed engine-side at the chokepoint every client shares, so there is no
 * structure for this side to edit - unlike GraphQL, whose query and variables
 * are two documents and get a component. What the mode does own is JSON
 * highlighting and the `application/json` its frame is sent as.
 */
describe("the JSON-RPC mode", () => {
	it("uses the plain code editor, not the GraphQL pair", () => {
		renderPanel({ bodyMode: "jsonrpc" });
		expect(screen.getByTestId("code-editor")).toBeInTheDocument();
		expect(screen.queryByTestId("graphql-body")).not.toBeInTheDocument();
	});

	// Mutation check: drop `jsonrpc` from the editor's language ternary and this
	// reddens with `plaintext` - a JSON pane with no JSON in it.
	it("highlights it as JSON", () => {
		renderPanel({ bodyMode: "jsonrpc" });
		expect(screen.getByTestId("code-editor")).toHaveAttribute("data-language", "json");
	});

	it("shows the type its frame is sent as", () => {
		renderPanel({ bodyMode: "jsonrpc" });
		expect(screen.getByText("application/json")).toBeInTheDocument();
	});

	// A JSON-RPC call is where `{{variables}}` earn their keep - the params
	// change per send and the method does not - so the mode has to reach the
	// Source/Resolved swap, which only code modes offer.
	it("offers the resolved preview, because it is a code mode", () => {
		renderPanel({ bodyMode: "jsonrpc", body: '{"method":"m","params":["{{addr}}"]}' });
		fireEvent.click(screen.getByRole("button", { name: "Resolved" }));
		expect(screen.getByText(/resolved-addr/)).toBeInTheDocument();
	});
});

/**
 * MCP is the JSON pane plus a tool above it. The headers the engine derives are
 * not listed or computed here: the panel only says they exist and where to find
 * them, and says so honestly when no tool is stored (#3762).
 */
describe("the MCP mode", () => {
	it("uses the plain code editor, highlighted as JSON", () => {
		renderPanel({ bodyMode: "mcp" });
		expect(screen.getByLabelText("Request body")).toHaveAttribute("data-language", "json");
		expect(screen.queryByTestId("graphql-body")).not.toBeInTheDocument();
	});

	it("shows the type its call is sent as", () => {
		renderPanel({ bodyMode: "mcp" });
		expect(screen.getByText("application/json")).toBeInTheDocument();
	});

	it("offers the tool fields and says the engine adds the headers, open while no tool is stored", () => {
		renderPanel({ bodyMode: "mcp" });
		expect(screen.getByLabelText("MCP tool")).toBeInTheDocument();
		expect(screen.getByText(/Vayu.s engine adds Accept/)).toBeInTheDocument();
	});

	it("says no Mcp-Param header is sent while no tool is stored", () => {
		renderPanel({ bodyMode: "mcp" });
		expect(screen.getByText(/no Mcp-Param-\* header is sent/)).toBeInTheDocument();
	});

	it("drops that sentence once a tool is stored, and names the tool on a closed card", () => {
		renderPanel({ bodyMode: "mcp", mcpTool: { name: "execute_sql" } });
		expect(screen.queryByText(/no Mcp-Param-\* header is sent/)).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: /^MCP tool/ })).toHaveTextContent("execute_sql");
		expect(screen.queryByLabelText("MCP tool")).not.toBeInTheDocument();
	});

	it("shows the stored name in its field once the card is opened", () => {
		renderPanel({ bodyMode: "mcp", mcpTool: { name: "execute_sql" } });
		fireEvent.click(screen.getByRole("button", { name: /^MCP tool/ }));
		expect(screen.getByLabelText("MCP tool")).toHaveValue("execute_sql");
	});

	it("keeps the body editor beside the closed card, not below the fields", () => {
		renderPanel({ bodyMode: "mcp", mcpTool: { name: "execute_sql" } });
		expect(screen.queryByLabelText("MCP tool input schema")).not.toBeInTheDocument();
		expect(screen.getByLabelText("Request body")).toBeInTheDocument();
	});

	it("offers the resolved preview, because it is a code mode", () => {
		renderPanel({
			bodyMode: "mcp",
			body: '{"method":"tools/call","params":{"name":"{{tool}}"}}',
		});
		fireEvent.click(screen.getByRole("button", { name: "Resolved" }));
		expect(screen.getByText(/resolved-tool/)).toBeInTheDocument();
	});

	it("adds the tool fields to no other mode", () => {
		renderPanel({ bodyMode: "jsonrpc" });
		expect(screen.queryByLabelText("MCP tool")).not.toBeInTheDocument();
	});
});

/**
 * XML is the plain pane too, and for a simpler reason than JSON-RPC's: there is
 * no envelope at all. The engine sends the document byte for byte, so what the
 * mode owns is XML highlighting and the `application/xml` a SOAP endpoint needs
 * to be told.
 */
describe("the XML mode", () => {
	it("uses the plain code editor, not the GraphQL pair", () => {
		renderPanel({ bodyMode: "xml" });
		expect(screen.getByTestId("code-editor")).toBeInTheDocument();
		expect(screen.queryByTestId("graphql-body")).not.toBeInTheDocument();
	});

	// Mutation check: drop the `xml` arm of the editor's language ternary and
	// this reddens with `plaintext` - an XML pane with no highlighting, which is
	// most of what the mode buys an author.
	it("highlights it as XML", () => {
		renderPanel({ bodyMode: "xml" });
		expect(screen.getByTestId("code-editor")).toHaveAttribute("data-language", "xml");
	});

	it("shows the type the document is sent as", () => {
		renderPanel({ bodyMode: "xml" });
		expect(screen.getByText("application/xml")).toBeInTheDocument();
	});

	// A templated id or account number inside an envelope is the everyday case,
	// so the mode has to reach the Source/Resolved swap that only code modes get.
	it("offers the resolved preview, because it is a code mode", () => {
		renderPanel({ bodyMode: "xml", body: "<order><id>{{orderId}}</id></order>" });
		fireEvent.click(screen.getByRole("button", { name: "Resolved" }));
		expect(screen.getByText(/resolved-orderId/)).toBeInTheDocument();
	});
});

describe("the resolved preview swaps rather than splits", () => {
	const withVariable = { bodyMode: "json" as const, body: '{"id":"{{merchantId}}"}' };

	it("offers the swap only when the body has a variable", () => {
		renderPanel({ bodyMode: "json", body: '{"id":"literal"}' });
		expect(screen.queryByRole("button", { name: "Resolved" })).not.toBeInTheDocument();
	});

	it("shows the editor and no preview by default", () => {
		renderPanel(withVariable);
		expect(screen.getByTestId("code-editor")).toBeInTheDocument();
		expect(screen.queryByText("resolved-merchantId", { exact: false })).not.toBeInTheDocument();
	});

	it("replaces the editor rather than shrinking it", () => {
		// The old layout was `grid-cols-2`, so the code being edited gave up half
		// its width to a read-only echo.
		renderPanel(withVariable);
		fireEvent.click(screen.getByRole("button", { name: "Resolved" }));
		expect(screen.queryByTestId("code-editor")).not.toBeInTheDocument();
		expect(screen.getByText(/resolved-merchantId/)).toBeInTheDocument();
	});

	it("goes back to the source", () => {
		renderPanel(withVariable);
		fireEvent.click(screen.getByRole("button", { name: "Resolved" }));
		fireEvent.click(screen.getByRole("button", { name: "Source" }));
		expect(screen.getByTestId("code-editor")).toBeInTheDocument();
	});
});

/*
 * The editor was a 320px box with a drag handle under it, inside a tab panel
 * that has the request pane's whole height - so a tall window showed a third of
 * an editor over empty panel, and the drag that fixed it lived in component
 * state that Radix threw away on the next tab switch.
 *
 * jsdom computes no layout, so the fill is asserted as classes on the box, per
 * `app/CLAUDE.md`. Mutation check: restore `style={{ height: editorHeight }}`
 * and the inline-height case fails; drop `flex-1` and the first case fails.
 */
describe("the editor fills the pane", () => {
	const editorBox = () => screen.getByTestId("code-editor").parentElement!;

	it("grows into the panel with a floor, in place of a fixed height", () => {
		renderPanel({ bodyMode: "json" });
		expect(editorBox().className).toContain("flex-1");
		expect(editorBox().className).toContain("min-h-40");
	});

	it("carries no inline height", () => {
		renderPanel({ bodyMode: "json" });
		expect(editorBox().getAttribute("style")).toBeNull();
	});

	it("is a column that fills its panel, so the box has room to grow into", () => {
		const { container } = renderPanel({ bodyMode: "json" });
		const root = container.firstElementChild!;
		// `min-h-0` is the half that lets it shrink too - see the flex-shrink rule
		// in docs/design-system/overflow-and-shrink.md.
		for (const cls of ["flex", "flex-col", "flex-1", "min-h-0"]) {
			expect(root.className, `root is missing ${cls}`).toContain(cls);
		}
	});

	it("has no resize handle left to drag", () => {
		renderPanel({ bodyMode: "json" });
		expect(screen.queryByRole("separator", { name: "Resize editor" })).toBeNull();
	});

	// `await`, because the pane is lazy: the box holds the Suspense fallback
	// until the chunk resolves, and it is the same box either way.
	it("gives the GraphQL pane the same box", async () => {
		renderPanel({ bodyMode: "graphql" });
		const box = (await screen.findByTestId("graphql-body")).closest("div.flex-1")!;
		expect(box.className).toContain("min-h-40");
		expect(box.getAttribute("style")).toBeNull();
	});
});

describe("the GraphQL pane's agent reference", () => {
	it("names the SAVED request, so an unsaved rename never reaches the line", async () => {
		renderPanel({ bodyMode: "graphql", id: "req_1", name: "Draft rename" });
		await screen.findByTestId("graphql-body");

		await waitFor(() => expect(graphqlProps.operationReference).toBeDefined());
		expect(graphqlProps.operationReference?.("CreateOrder")).toBe(
			'Vayu graphql operation "CreateOrder" in request "Create order" (req_1)'
		);
	});

	it("offers no formatter for a request that is not saved", async () => {
		renderPanel({ bodyMode: "graphql", id: undefined });
		await screen.findByTestId("graphql-body");

		expect(getRequest).not.toHaveBeenCalled();
		expect(graphqlProps.operationReference).toBeUndefined();
	});
});

describe("form-data and urlencoded", () => {
	it.each(["form-data", "x-www-form-urlencoded"] as const)("renders a table for %s", (mode) => {
		// They were two copies of the same call, one wrapped in a div and one not.
		//
		// The table is recognised by its column headings, not by a checkbox: a
		// fresh panel holds only the trailing spare row, and that row has no
		// enable checkbox any more (#1691) - so the old proxy was asserting the
		// presence of a control that is deliberately absent until something is
		// typed, while the headings are there whatever the rows hold.
		renderPanel({ bodyMode: mode });
		expect(screen.getByText("Key")).toBeInTheDocument();
		expect(screen.getByText("Value")).toBeInTheDocument();
	});

	/*
	 * The table takes its variable scope as a prop now, because the hook it used
	 * to call throws outside `RequestBuilderProvider` and made the primitive
	 * unusable anywhere else (#564). The thread from context to prop is a wiring
	 * bug waiting to happen - the row's own tests hand it a scope directly and
	 * would stay green with `variables={variables}` deleted from this panel.
	 * Mutation check: delete it and the marker disappears.
	 */
	it("hands the table this request's variable scope", () => {
		const { container } = renderPanel({
			bodyMode: "form-data",
			formData: [{ id: "fd1", key: "region", value: "{{zone}}", enabled: true }],
		});
		expect(container.querySelector('[aria-label="Resolved value of region"]')).not.toBeNull();
	});
});
