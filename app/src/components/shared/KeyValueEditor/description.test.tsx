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
 * A row's description through the real table (#4237): editing it writes the
 * member on the one row and leaves the rest alone, and clearing it removes the
 * member, so a saved row never carries `description: ""` for the engine's sync
 * to compare.
 */

import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import type { KeyValueItem } from "@/types";
import KeyValueEditor from "./index";
import { toKeyValueEntries } from "./key-value";

const ITEMS: KeyValueItem[] = [
	{
		id: "r1",
		key: "limit",
		value: "10",
		enabled: true,
		description: "Page size",
		valueless: true,
	},
	{ id: "r2", key: "cursor", value: "", enabled: true, description: "Opaque cursor" },
	{ id: "r3", key: "", value: "", enabled: true },
];

function mount(props: Partial<React.ComponentProps<typeof KeyValueEditor>> = {}) {
	const onChange = vi.fn<(items: KeyValueItem[]) => void>();
	render(
		<TooltipProvider>
			<KeyValueEditor items={ITEMS} onChange={onChange} {...props} />
		</TooltipProvider>
	);
	return onChange;
}

const edit = (name: string, text: string) => {
	fireEvent.click(screen.getByRole("button", { name }));
	fireEvent.change(screen.getByRole("textbox", { name: /^Description of/ }), {
		target: { value: text },
	});
};

describe("editing a row's description", () => {
	it("changes that row's description and nothing else", () => {
		const onChange = mount();
		edit("Page size", "How many items");
		const next = onChange.mock.calls[0][0];
		expect(next[0]).toEqual({ ...ITEMS[0], description: "How many items" });
		expect(next[1]).toEqual(ITEMS[1]);
	});

	it("drops the member when the text is cleared", () => {
		const onChange = mount();
		edit("Page size", "");
		const next = onChange.mock.calls[0][0];
		expect(next[0]).not.toHaveProperty("description");
		expect(toKeyValueEntries(next)[0]).toEqual({
			key: "limit",
			value: "10",
			enabled: true,
			valueless: true,
		});
	});

	it("is refused where the table's canEdit refuses the field", () => {
		const onChange = mount({ canEdit: (_item, field) => field !== "description" });
		fireEvent.click(screen.getByRole("button", { name: "Page size" }));
		expect(screen.queryByRole("textbox", { name: /^Description of/ })).toBeNull();
		expect(onChange).not.toHaveBeenCalled();
	});
});
