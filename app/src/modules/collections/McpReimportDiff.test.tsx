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
 * The re-import report's per-row selection (#3994): added and changed rows start ticked, removed
 * rows and possible renames (#3997) never do, and a tick is reported as a new selection, not applied in place. The writes the
 * ticks lead to are the dialog's (`ImportModal.mcp.test.tsx`).
 */

import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { render, screen, fireEvent, within } from "@testing-library/react";

import { McpReimportDiff } from "./McpReimportDiff";
import { buildMcpSelect, defaultMcpSelection, type McpSelection } from "./mcp-reimport-selection";
import type { ImportMcpDiffMatch } from "@/types";

const MATCH: ImportMcpDiffMatch = {
	collectionId: "col_1",
	name: "Acme tools",
	identical: false,
	added: [
		{ kind: "tool", key: "export", name: "export" },
		{ kind: "tool", key: "find", name: "find" },
	],
	removed: [
		{ kind: "resource", key: "file:///a.txt", name: "a.txt", requestId: "req_9" },
		{ kind: "tool", key: "search", name: "search", requestId: "req_5" },
	],
	renameCandidates: [
		{
			kind: "tool",
			key: "find",
			name: "search",
			requestId: "req_5",
			fields: [],
			renamedFrom: "search",
		},
	],
	changed: [
		{
			kind: "tool",
			key: "lookup",
			name: "lookup",
			requestId: "req_1",
			fields: ["description"],
		},
		{
			kind: "prompt",
			key: "greet",
			name: "greet",
			requestId: "req_2",
			fields: ["description"],
		},
	],
};

const SECOND: ImportMcpDiffMatch = {
	...MATCH,
	collectionId: "col_2",
	name: "Acme tools copy",
	added: [{ kind: "prompt", key: "hello", name: "hello" }],
	changed: [],
	removed: [],
	renameCandidates: [],
};

/** Holds the ticks the way the dialog does, and reports each change it is given. */
function Harness({
	matches,
	onChange,
	onUpdate,
	disabled,
}: {
	matches: ImportMcpDiffMatch[];
	onChange?: (collectionId: string, next: McpSelection) => void;
	onUpdate?: (collectionId: string) => void;
	disabled?: boolean;
}) {
	const [selections, setSelections] = useState<Record<string, McpSelection>>({});
	return (
		<McpReimportDiff
			matches={matches}
			selectionFor={(match) => selections[match.collectionId] ?? defaultMcpSelection(match)}
			onSelectionChange={(id, next) => {
				setSelections((current) => ({ ...current, [id]: next }));
				onChange?.(id, next);
			}}
			{...(disabled ? { disabled } : {})}
			{...(onUpdate ? { onUpdate } : {})}
		/>
	);
}

const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;

describe("McpReimportDiff selection", () => {
	it("starts with every added and changed row ticked, and the removed one not", () => {
		render(<Harness matches={[MATCH]} />);

		expect(box("export (tool)").checked).toBe(true);
		expect(box("find (tool)").checked).toBe(true);
		expect(box("lookup (tool): description").checked).toBe(true);
		expect(box("greet (prompt): description").checked).toBe(true);
		expect(box("Delete a.txt (resource)").checked).toBe(false);
		expect(box("Delete search (tool)").checked).toBe(false);
	});

	it("draws a possible rename as old → new, unticked, with a hint that says it is a guess", () => {
		render(<Harness matches={[MATCH]} />);

		expect(screen.getByText("Possible rename")).toBeInTheDocument();
		expect(box("search → find (tool)").checked).toBe(false);
		expect(screen.getByText(/A guess from a matching input schema/)).toHaveTextContent(
			/renamed in place and keeps its arguments, assertions and examples.*Unticked, they stand as an added and a removed entry/
		);
		// The Changed hint does not mention a rename.
		expect(screen.getByText(/Ticked ones are updated in place/)).not.toHaveTextContent(
			/rename/
		);
	});

	it("draws no list for a match with no candidate", () => {
		render(<Harness matches={[SECOND]} />);

		expect(screen.queryByText("Possible rename")).toBeNull();
	});

	it("reports a ticked rename, and shows its two halves unticked and untouchable until it is not", () => {
		const onChange = vi.fn();
		render(<Harness matches={[MATCH]} onChange={onChange} />);
		fireEvent.click(box("Delete a.txt (resource)"));

		fireEvent.click(box("search → find (tool)"));

		expect(box("find (tool)").checked).toBe(false);
		expect(box("find (tool)").disabled).toBe(true);
		expect(box("Delete search (tool)").checked).toBe(false);
		expect(box("Delete search (tool)").disabled).toBe(true);
		// Only the two halves: every other row is as it was.
		expect(box("export (tool)").disabled).toBe(false);
		expect(box("Delete a.txt (resource)").checked).toBe(true);
		const last = onChange.mock.calls[onChange.mock.calls.length - 1] as [string, McpSelection];
		expect(buildMcpSelect(MATCH, last[1])).toEqual({
			added: [{ kind: "tool", key: "export" }],
			changed: ["req_1", "req_2"],
			removed: ["req_9"],
			renamed: [{ requestId: "req_5", key: "find" }],
		});

		fireEvent.click(box("search → find (tool)"));

		expect(box("find (tool)").checked).toBe(true);
		expect(box("find (tool)").disabled).toBe(false);
		expect(box("Delete search (tool)").disabled).toBe(false);
	});

	it("names each list as a group described by its hint, and a removal's box says it deletes", () => {
		render(<Harness matches={[MATCH]} />);

		const removed = screen.getByRole("group", { name: "Removed" });
		expect(removed).toHaveAccessibleDescription(
			"Unticked by default - deleting a request takes everything saved on it."
		);
		const inRemoved = within(removed);
		expect(inRemoved.getAllByRole("checkbox")).toHaveLength(2);
		expect(
			inRemoved.getByRole("checkbox", { name: "Delete a.txt (resource)" })
		).toBeInTheDocument();
		expect(
			inRemoved.getByRole("checkbox", { name: "Delete search (tool)" })
		).toBeInTheDocument();
		// An added row is not a deletion, so its name is only what the row reads.
		expect(
			within(screen.getByRole("group", { name: "Added" })).getByRole("checkbox", {
				name: "export (tool)",
			})
		).toBeInTheDocument();
	});

	it("names a changed row by the fields it writes", () => {
		const changed = {
			kind: "tool" as const,
			key: "lookup",
			name: "lookup",
			requestId: "req_1",
			fields: ["description" as const, "inputSchema" as const, "outputSchema" as const],
		};
		render(<Harness matches={[{ ...SECOND, added: [], changed: [changed] }]} />);

		expect(
			within(screen.getByRole("group", { name: "Changed" })).getByRole("checkbox", {
				name: "lookup (tool): description, input schema, output schema",
			})
		).toBeChecked();
	});

	it("describes each locked half by the rename that covers it, and no other row", () => {
		render(<Harness matches={[MATCH]} />);
		fireEvent.click(box("search → find (tool)"));

		for (const name of ["find (tool)", "Delete search (tool)"]) {
			expect(box(name)).toBeDisabled();
			expect(box(name)).toHaveAccessibleDescription("Covered by the rename above");
		}
		expect(box("export (tool)")).toHaveAccessibleDescription("");
		expect(box("search → find (tool)")).toHaveAccessibleDescription("");

		fireEvent.click(box("search → find (tool)"));

		expect(box("find (tool)")).toHaveAccessibleDescription("");
		expect(screen.queryByText("Covered by the rename above")).toBeNull();
	});

	it("says what a tick does in each group, and that a removal is opt-in", () => {
		render(<Harness matches={[MATCH]} />);

		expect(screen.getByText(/Ticked ones become requests/)).toBeInTheDocument();
		expect(screen.getByText(/Ticked ones are updated in place/)).toBeInTheDocument();
		expect(
			screen.getByText(
				"Unticked by default - deleting a request takes everything saved on it."
			)
		).toBeInTheDocument();
	});

	it("gives each box the size of a hit target", () => {
		render(<Harness matches={[MATCH]} />);

		for (const checkbox of screen.getAllByRole("checkbox")) {
			expect(checkbox.className.split(/\s+/)).toContain("size-target");
		}
	});

	it("reports a toggle as a new selection that carries every other tick over", () => {
		const onChange = vi.fn();
		render(<Harness matches={[MATCH]} onChange={onChange} />);

		fireEvent.click(box("export (tool)"));
		fireEvent.click(box("Delete a.txt (resource)"));

		expect(box("export (tool)").checked).toBe(false);
		expect(box("Delete a.txt (resource)").checked).toBe(true);
		const last = onChange.mock.calls[onChange.mock.calls.length - 1] as [string, McpSelection];
		expect(last[0]).toBe("col_1");
		expect(buildMcpSelect(MATCH, last[1])).toEqual({
			added: [{ kind: "tool", key: "find" }],
			changed: ["req_1", "req_2"],
			removed: ["req_9"],
			renamed: [],
		});
	});

	it("moves one match's ticks and leaves the other's", () => {
		render(<Harness matches={[MATCH, SECOND]} />);

		const first = within(screen.getByRole("group", { name: "Acme tools" }));
		fireEvent.click(first.getByRole("checkbox", { name: "export (tool)" }));

		const second = within(screen.getByRole("group", { name: "Acme tools copy" }));
		expect(
			(first.getByRole("checkbox", { name: "export (tool)" }) as HTMLInputElement).checked
		).toBe(false);
		expect(
			(second.getByRole("checkbox", { name: "hello (prompt)" }) as HTMLInputElement).checked
		).toBe(true);
	});

	it("leaves every box untouchable while an update is being written", () => {
		render(<Harness matches={[MATCH]} disabled />);

		for (const checkbox of screen.getAllByRole("checkbox")) {
			expect((checkbox as HTMLInputElement).disabled).toBe(true);
		}
	});

	it("draws no box for a match that does not differ", () => {
		render(<Harness matches={[{ ...SECOND, identical: true, added: [] }]} />);

		expect(screen.queryAllByRole("checkbox")).toEqual([]);
	});
});

describe("McpReimportDiff's header ticks (#4101)", () => {
	const lastSelection = (onChange: ReturnType<typeof vi.fn>) =>
		(onChange.mock.calls[onChange.mock.calls.length - 1] as [string, McpSelection])[1];

	it("unticks and reticks every row of Added in one write each, reading mixed in between", () => {
		const onChange = vi.fn();
		render(<Harness matches={[MATCH]} onChange={onChange} />);
		const header = box("Select all added");
		expect(header.checked).toBe(true);
		expect(header.indeterminate).toBe(false);

		fireEvent.click(header);

		expect(onChange).toHaveBeenCalledTimes(1);
		expect(box("export (tool)").checked).toBe(false);
		expect(box("find (tool)").checked).toBe(false);
		expect(header.checked).toBe(false);
		expect(header.indeterminate).toBe(false);

		fireEvent.click(box("export (tool)"));
		expect(header.checked).toBe(false);
		expect(header.indeterminate).toBe(true);

		// A mixed list is ticked whole by a click, as a native mixed box does.
		fireEvent.click(header);

		expect(onChange).toHaveBeenCalledTimes(3);
		expect(box("export (tool)").checked).toBe(true);
		expect(box("find (tool)").checked).toBe(true);
		expect(header.checked).toBe(true);
		expect(header.indeterminate).toBe(false);
	});

	it("does the same for Changed, and leaves the other lists as they were", () => {
		render(<Harness matches={[MATCH]} />);
		fireEvent.click(box("Delete a.txt (resource)"));
		const header = box("Select all changed");

		fireEvent.click(header);

		expect(box("lookup (tool): description").checked).toBe(false);
		expect(box("greet (prompt): description").checked).toBe(false);
		expect(box("export (tool)").checked).toBe(true);
		expect(box("Delete a.txt (resource)").checked).toBe(true);

		fireEvent.click(box("greet (prompt): description"));
		expect(header.indeterminate).toBe(true);

		fireEvent.click(header);

		expect(box("lookup (tool): description").checked).toBe(true);
		expect(box("greet (prompt): description").checked).toBe(true);
	});

	it("leaves a row a ticked rename covers out of the header, and keeps its stored tick", () => {
		const onChange = vi.fn();
		render(<Harness matches={[MATCH]} onChange={onChange} />);
		fireEvent.click(box("search → find (tool)"));
		const header = box("Select all added");
		// `find` is drawn unticked and locked, so the one row the header counts is `export`.
		expect(header.checked).toBe(true);

		fireEvent.click(header);

		expect(box("export (tool)").checked).toBe(false);
		expect(lastSelection(onChange).added).toEqual(new Set(["tool:find"]));

		fireEvent.click(header);

		expect(box("find (tool)").checked).toBe(false);
		expect(box("find (tool)").disabled).toBe(true);
		expect(lastSelection(onChange).added).toEqual(new Set(["tool:export", "tool:find"]));

		// Unticking the rename gives `find` back with the tick it had.
		fireEvent.click(box("search → find (tool)"));
		expect(box("find (tool)").checked).toBe(true);
	});

	it("is disabled when every row of the list is covered by a rename", () => {
		const covered: ImportMcpDiffMatch = { ...MATCH, added: [MATCH.added[1]] };
		render(<Harness matches={[covered]} />);
		fireEvent.click(box("search → find (tool)"));

		expect(box("Select all added").disabled).toBe(true);
	});

	it("is untouchable while an update is being written", () => {
		render(<Harness matches={[MATCH]} disabled />);

		expect(box("Select all added").disabled).toBe(true);
		expect(box("Select all changed").disabled).toBe(true);
	});

	it("is drawn on Added and Changed only, never on Possible rename or Removed", () => {
		render(<Harness matches={[MATCH]} />);

		const headers = screen.getAllByRole("checkbox", { name: /^select all/i });
		expect(headers.map((header) => header.getAttribute("aria-label"))).toEqual([
			"Select all added",
			"Select all changed",
		]);
		for (const title of ["Removed", "Possible rename"]) {
			const list = within(screen.getByRole("group", { name: title }));
			expect(list.queryByRole("checkbox", { name: /^select all/i })).toBeNull();
		}
	});

	it("keeps each match's header to its own rows", () => {
		render(<Harness matches={[MATCH, SECOND]} />);
		const second = within(screen.getByRole("group", { name: "Acme tools copy" }));

		fireEvent.click(second.getByRole("checkbox", { name: "Select all added" }));

		expect(
			(second.getByRole("checkbox", { name: "hello (prompt)" }) as HTMLInputElement).checked
		).toBe(false);
		expect(box("export (tool)").checked).toBe(true);
	});
});

describe("McpReimportDiff's own action", () => {
	it("is absent unless the dialog asks for one, which its footer's button does otherwise", () => {
		render(<Harness matches={[MATCH]} />);

		expect(screen.queryByRole("button", { name: "Update existing" })).toBeNull();
	});

	it("updates the collection it sits under", () => {
		const onUpdate = vi.fn();
		render(<Harness matches={[MATCH, SECOND]} onUpdate={onUpdate} />);

		const second = within(screen.getByRole("group", { name: "Acme tools copy" }));
		fireEvent.click(second.getByRole("button", { name: "Update existing" }));

		expect(onUpdate).toHaveBeenCalledTimes(1);
		expect(onUpdate).toHaveBeenCalledWith("col_2");
	});

	it("is off once nothing is ticked, and while an update is being written", () => {
		const { rerender } = render(<Harness matches={[SECOND]} onUpdate={vi.fn()} />);
		const button = () =>
			screen.getByRole("button", { name: "Update existing" }) as HTMLButtonElement;
		expect(button().disabled).toBe(false);

		fireEvent.click(box("hello (prompt)"));
		expect(button().disabled).toBe(true);

		fireEvent.click(box("hello (prompt)"));
		expect(button().disabled).toBe(false);
		rerender(<Harness matches={[SECOND]} onUpdate={vi.fn()} disabled />);
		expect(button().disabled).toBe(true);
	});
});
