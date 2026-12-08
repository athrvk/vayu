/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * What a Bulk edit commit keeps of the rows it rebuilds from text (#4237). The text spells a row's
 * key, value, enabled state and bareness; a row also holds members it cannot spell (`description`,
 * an import's `equals`, a form part's `type`), and those must outlive a commit that touched other
 * lines.
 */

import type { KeyValueItem } from "@/types";

export interface CarryRules {
	/** Whether `row`, a parsed line, says what `previous` already said: the line was left alone. */
	restates: (previous: KeyValueItem, row: KeyValueItem) => boolean;
	/** Whether `row` is `previous` with its value edited: the same name, claimed in order. */
	sameKey: (previous: KeyValueItem, row: KeyValueItem) => boolean;
}

/**
 * `rows` (freshly parsed lines, each with a new id) with what each line leaves unsaid taken from
 * `previous`, every previous row claimed once.
 *
 * A line that restates a row is that row: its id and every member the text cannot spell, with
 * `key`, `value` and `enabled` read from the line, and `valueless` only if the line is bare. The
 * id marks a row as carried for `buildUrlWithParams` (#1771).
 *
 * A line that only shares a row's key is an edit of it: it keeps the row's `description` and gets
 * the fresh id, so an edited row never reads as carried. Restating lines claim first, so an edited
 * line cannot take a row that a later untouched line restates.
 */
export function carryRowMembers(
	previous: readonly KeyValueItem[],
	rows: readonly KeyValueItem[],
	rules: CarryRules
): KeyValueItem[] {
	const claimed = new Array<boolean>(previous.length).fill(false);
	const claim = (matches: (prev: KeyValueItem) => boolean): KeyValueItem | undefined => {
		const at = previous.findIndex((prev, i) => !claimed[i] && matches(prev));
		if (at === -1) return undefined;
		claimed[at] = true;
		return previous[at];
	};

	const restated = rows.map((row) => claim((prev) => rules.restates(prev, row)));
	return rows.map((row, i) => {
		const same = restated[i];
		if (same) {
			const { valueless: _bare, ...members } = same;
			return { ...members, ...row, id: same.id };
		}
		const edited = claim((prev) => rules.sameKey(prev, row));
		return edited?.description === undefined
			? row
			: { ...row, description: edited.description };
	});
}
