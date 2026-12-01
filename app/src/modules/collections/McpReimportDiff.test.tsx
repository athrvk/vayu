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

describe("McpReimportDiff's list header (#4101)", () => {
	const header = (list: string) => {
		const name = `Select all ${list.toLowerCase()}`;
		return within(screen.getByRole("group", { name: list })).getByRole("checkbox", {
			name,
		}) as HTMLInputElement;
	};

	it("is drawn on Added and Changed, and on no other list", () => {
		render(<Harness matches={[MATCH]} />);

		const headers = screen
			.getAllByRole("checkbox", { name: /^Select all/ })
			.map((el) => el.getAttribute("aria-label"));
		expect(headers).toEqual(["Select all added", "Select all changed"]);
		for (const list of ["Removed", "Possible rename"]) {
			expect(
				within(screen.getByRole("group", { name: list })).queryByRole("checkbox", {
					name: /^Select all/,
				})
			).toBeNull();
		}
	});

	it("unticks and reticks every added row, and reads mixed in between", () => {
		render(<Harness matches={[MATCH]} />);
		expect(header("Added")).toBeChecked();

		fireEvent.click(header("Added"));

		expect(header("Added")).not.toBeChecked();
		expect(header("Added")).not.toBePartiallyChecked();
		expect(box("export (tool)").checked).toBe(false);
		expect(box("find (tool)").checked).toBe(false);

		fireEvent.click(box("export (tool)"));

		expect(header("Added")).toBePartiallyChecked();

		fireEvent.click(header("Added"));

		expect(box("export (tool)").checked).toBe(true);
		expect(box("find (tool)").checked).toBe(true);
		expect(header("Added")).toBeChecked();
		expect(header("Added")).not.toBePartiallyChecked();
	});

	it("moves the Changed rows alone, and leaves every other list's ticks", () => {
		const onChange = vi.fn();
		render(<Harness matches={[MATCH]} onChange={onChange} />);
		fireEvent.click(box("Delete a.txt (resource)"));

		fireEvent.click(header("Changed"));

		expect(box("lookup (tool): description").checked).toBe(false);
		expect(box("greet (prompt): description").checked).toBe(false);
		expect(onChange).toHaveBeenCalledTimes(2);
		const last = onChange.mock.calls[1] as [string, McpSelection];
		expect(buildMcpSelect(MATCH, last[1])).toEqual({
			added: [
				{ kind: "tool", key: "export" },
				{ kind: "tool", key: "find" },
			],
			changed: [],
			removed: ["req_9"],
			renamed: [],
		});
	});

	it("reports a bulk tick as one selection", () => {
		const onChange = vi.fn();
		render(<Harness matches={[MATCH]} onChange={onChange} />);

		fireEvent.click(header("Added"));

		expect(onChange).toHaveBeenCalledTimes(1);
	});

	it("leaves a row a ticked rename covers out of the list it reads and moves", () => {
		render(<Harness matches={[MATCH]} />);
		fireEvent.click(box("search → find (tool)"));
		// `find` is covered, so the only row a tick can reach is `export`, which is ticked.
		expect(header("Added")).toBeChecked();

		fireEvent.click(header("Added"));

		expect(box("export (tool)").checked).toBe(false);
		expect(box("find (tool)").checked).toBe(false);
		expect(box("find (tool)").disabled).toBe(true);

		fireEvent.click(box("search → find (tool)"));

		// The covered row got its own tick back untouched: it was ticked before the rename.
		expect(box("find (tool)").checked).toBe(true);
		expect(header("Added")).toBePartiallyChecked();
	});

	it("is off when every row is covered by a rename, and while an update is being written", () => {
		const covered: ImportMcpDiffMatch = {
			...MATCH,
			added: [{ kind: "tool", key: "find", name: "find" }],
		};
		const { unmount } = render(<Harness matches={[covered]} />);
		fireEvent.click(box("search → find (tool)"));
		expect(header("Added").disabled).toBe(true);
		unmount();

		render(<Harness matches={[MATCH]} disabled />);
		expect(header("Added").disabled).toBe(true);
		expect(header("Changed").disabled).toBe(true);
	});
});
