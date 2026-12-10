#pragma once

/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @brief JSON utilities for request/response serialization
 */

#include <cstddef>
#include <cstdint>
#include <functional>
#include <nlohmann/json.hpp>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "vayu/core/constants.hpp"
#include "vayu/db/database.hpp"
#include "vayu/types.hpp"

namespace vayu::http {
class FileAccessPolicy;
}

namespace vayu::json {

using Json = nlohmann::json;

/**
 * @brief Parse a JSON string
 *
 * @param str The JSON string to parse
 * @return Result<Json> The parsed JSON or an error
 */
[[nodiscard]] Result<Json> parse (const std::string& str);

[[nodiscard]] Json serialize (const Request& request);

[[nodiscard]] Json serialize (const vayu::db::Collection& collection);

/**
 * @brief Serialize a Request (db) to JSON, its body's file references carrying
 * the `unresolved` @p files derives for them (`derive_file_trust`).
 *
 * The policy is a parameter rather than something a caller adds afterwards, so
 * no route can answer a stored body without the derived value the editor reads.
 */
[[nodiscard]] Json serialize (const vayu::db::Request& request,
const vayu::http::FileAccessPolicy& files);

/**
 * @brief Serialize a request summary to JSON (#2546): each key spelled and
 * valued as the full request serializers write it, and nothing else.
 */
[[nodiscard]] Json serialize (const vayu::db::RequestSummary& summary);

/**
 * @brief Serialize a saved example response to JSON (#481)
 */
[[nodiscard]] Json serialize (const vayu::db::RequestExample& example);

/**
 * @brief Serialize a stored OpenAPI document to JSON (#637)
 */
[[nodiscard]] Json serialize (const vayu::db::SpecDocument& spec);

/**
 * @brief The same document without the parts that make it big (#712).
 *
 * What `GET /specs/:id/meta` answers: where the document came from, when, its
 * hash and its byte size, with `content` and both stored indexes left out
 * rather than emptied, because an empty index means a document that declares
 * nothing and this one's index was not read.
 */
[[nodiscard]] Json serialize_meta (const vayu::db::SpecDocument& spec);

[[nodiscard]] Json serialize (const vayu::db::Environment& environment);

/**
 * @brief Serialize a client-certificate registry entry (#707).
 *
 * `passphrase` is **not** part of the shape: it is write-only over the wire.
 * The card managing these entries only needs to know whether the key has one
 * (`hasPassphrase`), and a secret never sent back cannot end up in a log, a
 * screenshot or a bug report. Storing it plaintext is the repo's precedent;
 * echoing it would be a new one.
 */
[[nodiscard]] Json serialize (const vayu::db::ClientCertificate& certificate);

[[nodiscard]] Json serialize (const vayu::db::Run& run);

/**
 * @brief A run's `origin` as both run shapes emit it (#1817):
 * `{kind, client}`, `client` null when none was kept. The one copy, so the
 * `GET /runs` list row and the single-run payload cannot drift.
 */
[[nodiscard]] Json serialize_run_origin (const vayu::db::Run& run);

/**
 * @brief A run's `endTime` as every run JSON emits it (#2953): the stored value
 * once the status is terminal, `null` before. The column is seeded with
 * `start_time` when a run starts (so a crashed run keeps a sane row), which a
 * client would read as a run that took no time. The one copy, so the list row,
 * the single-run payload and the report metadata cannot drift.
 */
[[nodiscard]] Json serialize_run_end_time (const vayu::db::Run& run);

/**
 * @brief Parse a stored variables blob (collections/environments/globals
 * `variables` column) into an in-memory Environment.
 *
 * Entries that are not JSON objects are skipped; a malformed blob yields an
 * empty Environment rather than throwing. `createdAt` is read only when it is
 * a number - anything else is treated as absent (see Variable::created_at).
 */
[[nodiscard]] vayu::Environment parse_variables (const std::string& json_str);

/**
 * @brief Serialize an Environment back to a stored variables blob.
 *
 * The exact inverse of `parse_variables`: it must write every field the parser
 * reads. `POST /execute` rewrites the three variable scopes through this pair
 * after running scripts, so a field missing here is erased from disk on the
 * next design run (#135 lost `createdAt` this way).
 *
 * `created_at` is omitted when unset rather than defaulted, so a variable whose
 * creation time is genuinely unknown stays unknown instead of being stamped
 * with "now" and jumping to the bottom of the user's list.
 */
[[nodiscard]] std::string serialize_variables (const vayu::Environment& env);

/**
 * Attach a design run's single exchange to its serialized run object.
 *
 * A design run is one request and one response, so the exchange belongs with
 * the run rather than inside `GET /run/:id/report` - that report is a load-test
 * aggregate whose summary, for a design run, is computed from one sample.
 *
 * Does nothing for a load run, where `results` means the sampled subset and
 * belongs in the report. Does nothing when there are no results. A stream's
 * `events` sidecar is served as the list its stored body holds, with the row's
 * error count (`vayu::http::expand_stored_stream_events`, #3770, #4075).
 */
void attach_design_result (nlohmann::json& json,
const vayu::db::Run& run,
const std::vector<vayu::db::Result>& results);

/**
 * Cap the request/response body strings in a design-run trace, in place.
 *
 * Applied to the trace built by `build_result_trace`
 * (engine/src/http/routes/execution.cpp) before it is persisted to
 * `results.trace_data`, so one large exchange cannot bloat the DB forever. When
 * a `body` exceeds @p max_body_bytes it is cut to at most that many bytes and
 * its node gains `bodyTruncated: true` and `bodyBytes` (the original byte
 * length) so a reader can tell a stored slice from the whole body. A text body
 * is cut on a character boundary (`without_incomplete_utf8_tail`, #3423), so
 * the slice can be up to three bytes shorter than the cap. A node whose
 * `bodyEncoding` is `base64` is capped by its decoded bytes instead, cut at a
 * multiple of three so the slice is still whole base64, and `bodyBytes` counts
 * decoded bytes too (#2458). A node that already carries `bodyBytes` keeps it:
 * `build_result_trace` writes the held length on every response node (#3423),
 * and a stream's wire count (#3238), which the body it holds can be shorter
 * than.
 *
 * The request node's `rawRequest` ends with that same body, so it is capped to
 * the same limit - body half only, header block kept whole, since the headers
 * are what the field is stored for. That cut lands on a character boundary too,
 * and sets the request node's `rawRequestTruncated: true` (absent when not cut)
 * so a reader can mask a secret prefix left at the end (#4060).
 * A header value can still carry a byte that is not UTF-8, so the caller dumps
 * with `error_handler_t::replace`. A response's `mcp.list` items (every page of
 * a paged list, #3824) are held to the same limit, kept whole or replaced by an
 * `error` naming it, never cut. A response's `mcp.response` (an event
 * stream's final response, #4234) is cut like a text body, marked
 * `mcp.responseTruncated: true` (absent when not cut). See
 * docs/engine/db-schema/run-artifacts.md (results.trace_data).
 */
void cap_trace_bodies (nlohmann::json& trace, size_t max_body_bytes);

/**
 * Calls @p visit with each header value in a payload's header set, in either
 * shape (#2466): an object's member values, or each `{"name", "value"}` line's
 * `value`. A name is never visited. Anything else is left alone.
 */
void for_each_header_value (nlohmann::json& headers,
const std::function<void (const std::string& name, nlohmann::json& value)>& visit);

/**
 * Cap the request and response bodies of @p traces as one budget, in place
 * (#3633): in order, each body is cut by `cap_trace_bodies`' rule to what the
 * bodies before it left of @p budget_bytes, so once the budget is spent a body
 * is stored empty with its `bodyTruncated` / `bodyBytes` pair. A response's
 * `mcp.response` draws on the same budget after its body. A body is
 * charged what it keeps, so a second pass over a list that holds one already
 * capped this way leaves that part as it was. For a send's `pm.sendRequest`
 * records (`ScriptResult::script_requests`), which carry no `rawRequest`.
 */
void cap_trace_bodies_together (std::span<nlohmann::json> traces, size_t budget_bytes);

/**
 * @brief Call @p visit on every file reference in the request body @p body: a
 * `binary` body's `file` object and each `type: "file"` entry of `fields`.
 */
void for_each_file_ref (Json& body, const std::function<void (Json& ref)>& visit);

/**
 * @brief Remove `unresolved` from every file reference in @p body.
 *
 * Trust is never stored (#2356): a client older than that rule still sends the
 * key, and every write of a request body or a run's snapshot drops it here, so
 * no stored value can be mistaken for a decision the engine made.
 */
void erase_file_trust (Json& body);

/**
 * @brief Write the derived `unresolved` onto every file reference in @p body,
 * for a reader to display.
 *
 * `true` when `src` names a concrete path @p files does not allow - not under
 * an allowed folder and not a picked file - so the editor can say "not chosen
 * on this machine". `false` for an allowed path and for one holding `{{`
 * (decided after composition; the editor says that with its own line). A
 * reference with no path carries no key: there is nothing to doubt, which is
 * how an import has always written one. Output only: a request body's
 * `unresolved` is ignored when it is parsed.
 */
void derive_file_trust (Json& body, const vayu::http::FileAccessPolicy& files);

[[nodiscard]] Result<Request> deserialize_request (const Json& json);

[[nodiscard]] Result<Request> deserialize_request (const std::string& str);

/**
 * How a response body's JSON string is to be read (#2458): `bodyRaw` on the
 * `POST /execute` answer, `body` on a stored trace's `response` node. A JSON
 * string holds only UTF-8, so a body that is not text
 * (`vayu::utils::is_valid_utf8_text`) travels as its base64 instead of failing
 * the serializer.
 */
inline constexpr std::string_view BODY_ENCODING_UTF8   = "utf8";
inline constexpr std::string_view BODY_ENCODING_BASE64 = "base64";

/**
 * @brief The text a response body travels as, or `std::nullopt` when it is not
 *        text and travels as base64.
 *
 * The one decision behind the live answer (`serialize`) and the stored trace
 * (`build_result_trace`), so the two spell a body alike. A body the read cap
 * cut (`Response::body_truncated`) can end inside a character, and that
 * incomplete tail is left off the text rather than sending the whole prefix
 * as base64 (`vayu::utils::without_incomplete_utf8_tail`). A view into
 * `response.body`.
 */
[[nodiscard]] std::optional<std::string_view> response_body_text (const Response& response);

/**
 * @brief `Response::header_lines` as a JSON array of `{name, value}` objects,
 *        in wire order (#2460).
 *
 * The one spelling behind `serialize`'s `headerLines` and the stored trace's
 * `response.headerLines`. An empty array for no lines.
 */
[[nodiscard]] Json serialize_header_lines (const std::vector<HeaderLine>& lines);

/// The followed redirect hops as `[{status, statusText, headerLines, url,
/// schemeDowngrade}]`, in the order they arrived (#2461). `url` is the
/// hop's `display_url`, a withheld credential written as `<redacted>` (#3707).
[[nodiscard]] Json serialize_redirects (const std::vector<RedirectHop>& hops);

/// `Response::warnings` as `[{code, message}]`, in the order they were found
/// (#3307). The one spelling behind `serialize`'s `warnings` and the
/// stored trace's top-level `warnings`.
[[nodiscard]] Json serialize_warnings (const std::vector<ResponseWarning>& warnings);

/// `Response::mcp_reply` as `{response?, pages?, list?, errorClass?, code?,
/// message?}` (#3762): `{}` for a one-page reply that succeeded, `code` only
/// when the reply carried a JSON-RPC error code, `pages` only past one, and
/// `list` (`{method, items}` or `{method, error}`) only for a paged list a Send
/// asked for (#3824). The one spelling behind `serialize`'s `mcp` and the
/// stored trace's `response.mcp`.
///
/// `response` is the final response's text (#4234), written only when the
/// caller passes the @p body it was read from and that body is not already it
/// (`mcp_response_is_not_body`): an event stream's, never a JSON reply's. A
/// load sample's node is `serialize_mcp_sample_reply`'s, which stores the reply
/// once.
[[nodiscard]] Json serialize_mcp_reply (const McpReply& reply,
std::optional<std::string_view> body = std::nullopt);

/// The `mcp` node a load run's kept trace and error record carry:
/// `serialize_mcp_reply`'s with no `response`, and `id`, the request's
/// JSON-RPC id, wherever that one would have written `response` (#4234). The
/// sample keeps the stream @p body, so the id is what lets a reader find the
/// final response in it by the engine's own rule, at a few bytes a sample.
[[nodiscard]] Json serialize_mcp_sample_reply (const McpReply& reply, std::string_view body);

/**
 * @brief Serialize a Response to JSON
 *
 * `bodyEncoding` is always present. `headerLines` is always present too, an
 * empty array when none were recorded, so a reader can tell "none" from "an
 * engine too old to say". A text body is `bodyRaw` as it arrived (less a capped
 * body's incomplete last character, `response_body_text`) and `body` its parse
 * (or `null`); any other body is `bodyRaw` in base64 with `body` `null`.
 * `bodySize` counts the bytes either way.
 *
 * `body` is also `null`, and no parse runs, when @p include_parsed_body is
 * false (`POST /execute`'s `includeParsedBody`) or the text is longer than
 * `MAX_PARSED_RESPONSE_BODY_BYTES` (#2544). The key is always present.
 */
[[nodiscard]] Json serialize (const Response& response, bool include_parsed_body = true);

/**
 * @brief The body bytes of a serialized Response: `bodyRaw`, decoded when
 *        `bodyEncoding` says base64.
 *
 * An absent `bodyEncoding` (an engine without the field) reads as `utf8`.
 * `std::nullopt` for an encoding this engine does not write, or a `base64` body
 * that does not decode.
 */
[[nodiscard]] std::optional<std::string> response_body_bytes (const Json& answer);

[[nodiscard]] std::string serialize_string (const Response& response,
int indent = vayu::core::constants::json::DEFAULT_INDENT);

[[nodiscard]] Json serialize (const Error& error);

/**
 * @brief Pretty-print JSON with colors for terminal output
 */
[[nodiscard]] std::string pretty_print (const Json& json, bool color = true);

[[nodiscard]] bool is_valid_json (const std::string& str);

[[nodiscard]] std::optional<Json> try_parse_body (const std::string& body);

/**
 * @brief Stream a Request to @p out as JSON, so a streamed response never holds
 *        the whole document in memory.
 * @param request The request to serialize
 * @param out Output stream to write JSON to
 * @param files What the body's derived `unresolved` is read from, as for
 *        `serialize`
 */
void serialize_to_stream (const vayu::db::Request& request,
std::ostream& out,
const vayu::http::FileAccessPolicy& files);

/**
 * @brief True when @p value nests deeper than @p max_depth levels (#2362).
 *
 * A scalar has depth 0 and an array or object has 1 plus its deepest child's,
 * so `[[1]]` is 2 and `[]` is 1. Walks with an explicit stack and stops at the
 * first container past the bound, which is the point: nlohmann parses
 * iteratively, but `dump ()` and the copy constructor recurse, so a payload
 * nested far past any real document must be refused before either runs on it.
 * This is the only probe that is safe on such a value.
 */
[[nodiscard]] bool exceeds_depth (const Json& value, size_t max_depth);

/**
 * @brief Sanitize a run's config snapshot before persistence: the composed
 *        request, with its credentials withheld (#1803).
 *
 * `body` is the `POST /execute` or `POST /runs` payload, which is already
 * composed: every `{{variable}}` it named holds its value. Three things are
 * withheld, each written as `vayu::utils::kRedactedMarker` where it is not
 * dropped:
 *
 * - **`auth`** is reduced to its `mode`. An allowlist (keep `mode`) rather
 *   than a blocklist of known secret names, so no future auth field can leak.
 * - **A credential header's value**: every `headers` entry whose name is in
 *   the shared secret set (`vayu::utils::is_secret_field_name`), or is the
 *   header an `apikey` auth names. The name is kept, so the snapshot still
 *   says the request carried one.
 * - **Every occurrence of a value in @p secret_values** (the request's
 *   secret-flagged variables), raw and in the two percent-encoded forms a URL
 *   carries, inside `url`, `params`, `headers`, `body.content` and
 *   `body.fields`. A value shorter than four characters is left alone.
 *
 * Everything else is kept, except the top-level `origin` (#1817), which the
 * run row stores in its own columns, the top-level `targetPolicy` (#2521),
 * which governs a send and is never stored, and a file reference's `unresolved`,
 * which is derived on read and never stored (`erase_file_trust`). If `body`
 * is not valid JSON it is returned unchanged.
 *
 * `body.content` (the request body being tested, not `body` itself) is capped
 * at `max_body_bytes`, the same limit `cap_trace_bodies` applies to a stored
 * trace, so one oversized send cannot leave a permanently bloated snapshot
 * behind. A cut records `bodyTruncated`/`bodyBytes` on the `body` object,
 * mirroring `cap_node_body`'s sibling-key shape.
 */
[[nodiscard]] std::string sanitize_config_snapshot (const std::string& body,
size_t max_body_bytes,
const std::vector<std::string>& secret_values = {});

} // namespace vayu::json
