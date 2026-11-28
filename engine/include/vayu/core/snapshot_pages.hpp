#pragma once

/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @brief The whole of a paged list `assert.snapshot` compares (#3824): every
 *        page a server's `nextCursor` names, read through
 *        `ElementContext::send_list_page` and `core::collect_mcp_list_pages`.
 *
 * A list that cannot be read to its end fails the assertion with the reason,
 * never passes on the pages read so far: a baseline compared against part of a
 * list would report every item past the cut as removed, or pass a change on a
 * page nobody read. The same read answers `POST /execute`'s `snapshotList`,
 * which the app records a baseline from, so the baseline and the comparison
 * are the one list.
 */

#include <nlohmann/json.hpp>

#include "vayu/core/elements.hpp"
#include "vayu/core/list_snapshot.hpp"
#include "vayu/types.hpp"

namespace vayu::core {

/**
 * @brief What `assert.snapshot` compares for @p first_page, the step's own
 *        reply as `ensure_parsed_body (ctx)` read it: nothing when that reply
 *        is the whole list (no `nextCursor`, or no list at the method's place,
 *        which `snapshot_drift` names), else one reply whose
 *        `result.<result_key>` holds every page's items in page order.
 *
 * Read once a step and kept on `ctx.whole_list`, so a second reader of the
 * same list sends no page. The failure's message is the bare reason
 * (`page 2 handed back a cursor already sent, ...`), which each caller words
 * around; `cancelled` says the run ended while a page was in flight.
 */
[[nodiscard]] const WholeListReply& whole_snapshot_reply (const SnapshotList& list,
const nlohmann::ordered_json& first_page,
ElementContext& ctx);

/**
 * @brief Set @p reply's `list` to the whole of @p list, for `POST /execute`'s
 *        `snapshotList`, when the step's reply paged it: its items, or why it
 *        was not read to its end. An unpaged reply, and a body the elements
 *        cannot read, leave `list` unset.
 */
void record_whole_list (const SnapshotList& list, ElementContext& ctx, McpReply& reply);

} // namespace vayu::core
