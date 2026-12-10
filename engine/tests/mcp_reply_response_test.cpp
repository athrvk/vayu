/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @file mcp_reply_response_test.cpp
 * @brief The final response on the `mcp` node (#4234): written beside an event
 *        stream on the live answer and the design trace, never for a JSON
 *        reply, whose body already is it, and never for a load sample, which
 *        names the request's `id` instead.
 *
 * Its own file because `mcp_reply_test.cpp` sits at the test-size cap; the
 * replies are the hand-built ones that file's reader cases use.
 */

#include <gtest/gtest.h>
#include <nlohmann/json.hpp>

#include <optional>
#include <string>
#include <utility>

#include "mcp_reply_fixture.hpp"
#include "optional_assert.hpp"
#include "vayu/http/mcp_reply.hpp"
#include "vayu/http/request_exchange.hpp"
#include "vayu/utils/json.hpp"

namespace vayu::http {
namespace {

using nlohmann::json;
using vayu::tests::mcp_reply::event;
using vayu::tests::mcp_reply::kResultFrame;
using vayu::tests::mcp_reply::mcp_request;
using vayu::tests::mcp_reply::progress;
using vayu::tests::mcp_reply::reply;

/// @p response read as a reply to `mcp_request ()`.
Response read (Response response) {
    attach_mcp_reply (mcp_request (), response);
    return response;
}

/// The `mcp` node of the live answer and of the stored trace's response, in
/// that order, read through `value` so a missing node fails an expectation.
std::pair<json, json> mcp_nodes_of (const Response& response) {
    const auto live  = vayu::json::serialize (response);
    const auto trace = routes::build_result_trace (mcp_request (), response);
    return { live.value ("mcp", json ()),
        trace.value ("response", json::object ()).value ("mcp", json ()) };
}

// The final event's data, on both nodes, and the very text the elements read
// in place of the body. Mutation check: drop the `response` member in
// `serialize_mcp_reply` and both nodes lose it.
TEST (McpReplyResponse, AStreamedReplyCarriesItsFinalResponse) {
    auto response            = read (reply (
    200, "text/event-stream", progress () + event (kResultFrame) + progress ()));
    const auto [live, trace] = mcp_nodes_of (response);
    EXPECT_EQ (live, json ({ { "response", kResultFrame } }));
    EXPECT_EQ (trace, live);

    std::optional<Response> storage;
    EXPECT_EQ (mcp_element_view (response, storage)->body, kResultFrame);
}

// A JSON reply's body is its response, so the node stores it no second time.
TEST (McpReplyResponse, AJsonReplyCarriesNone) {
    auto response = read (reply (200, "application/json", kResultFrame));
    const auto [live, trace] = mcp_nodes_of (response);
    EXPECT_EQ (live, json::object ());
    EXPECT_EQ (trace, json::object ());

    std::optional<Response> storage;
    EXPECT_EQ (mcp_element_view (response, storage), &response);
}

// A response under another `id` (`"1"` for the request's `1`) is not the
// answer, so the node carries the failure and no response a reader could
// draw in its place.
TEST (McpReplyResponse, AStreamWithNoMatchingResponseCarriesNoneBesideItsFailure) {
    const auto response      = read (reply (200, "text/event-stream",
    progress () + event (R"({"jsonrpc":"2.0","id":"1","result":{"content":[]}})")));
    const auto [live, trace] = mcp_nodes_of (response);
    EXPECT_EQ (live.value ("errorClass", ""), "transport") << live.dump ();
    EXPECT_FALSE (live.contains ("response")) << live.dump ();
    EXPECT_EQ (trace, live);
}

// The form with no body to compare against writes no response, though the
// reply holds one.
TEST (McpReplyResponse, TheFormWithNoBodyCarriesNone) {
    const auto response =
    read (reply (200, "text/event-stream", progress () + event (kResultFrame)));
    ASSERT_HAS_VALUE (response.mcp_reply);
    EXPECT_EQ (vayu::json::serialize_mcp_reply (*response.mcp_reply), json::object ());
}

/// @p response's node as a load sample keeps it, beside the body it stores.
json sample_node_of (const Response& response) {
    const auto& reply = response.mcp_reply;
    return reply ? vayu::json::serialize_mcp_sample_reply (*reply, response.body) :
                   json ();
}

// A load sample keeps the stream, so its node names the request's `id`, the
// request's own and not a constant, where the live node writes `response`.
// Mutation check: drop the `id` member in `serialize_mcp_sample_reply` and
// both cases lose it.
TEST (McpReplyResponse, AStreamedSampleCarriesTheRequestsIdInPlaceOfTheResponse) {
    const auto stream = progress () + event (kResultFrame);
    EXPECT_EQ (sample_node_of (read (reply (200, "text/event-stream", stream))),
    json ({ { "id", 1 } }));

    auto named = reply (200, "text/event-stream",
    event (R"({"jsonrpc":"2.0","id":"req-7","result":{"content":[]}})"));
    attach_mcp_reply (
    mcp_request (R"({"jsonrpc":"2.0","id":"req-7","method":"tools/call","params":{}})"), named);
    EXPECT_EQ (sample_node_of (named), json ({ { "id", "req-7" } }));
}

// Where the live node writes no `response`, the sample's names no `id`: a JSON
// reply is its own answer, and a stream with none has nothing to find.
TEST (McpReplyResponse, ASampleWithNoResponseOutsideItsBodyCarriesNoId) {
    EXPECT_EQ (sample_node_of (read (reply (200, "application/json", kResultFrame))),
    json::object ());

    const auto unanswered = sample_node_of (read (reply (200, "text/event-stream",
    progress () + event (R"({"jsonrpc":"2.0","id":"1","result":{"content":[]}})"))));
    EXPECT_EQ (unanswered.value ("errorClass", ""), "transport") << unanswered.dump ();
    EXPECT_FALSE (unanswered.contains ("id")) << unanswered.dump ();
}

} // namespace
} // namespace vayu::http
