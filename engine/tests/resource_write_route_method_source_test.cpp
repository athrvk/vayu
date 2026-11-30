/**
 * @file tests/resource_write_route_method_source_test.cpp
 * @brief `ResourceWriteRouteTest` cases for a request's `methodSource`, the
 *        marker that says which body mode's auto-`POST` set `method` (#1505).
 *
 * Part of the suite in `resource_write_route_test.cpp`, which holds the
 * create/update split and the null-vs-absent rule this field follows; the
 * fixture is `resource_write_route_fixture.hpp`'s.
 */

#include <gtest/gtest.h>

#include <string>

#include <nlohmann/json.hpp>

#include "optional_assert.hpp"
#include "resource_write_route_fixture.hpp"

using nlohmann::json;

namespace {

using vayu::http::routes::create_request_response;
using vayu::http::routes::update_request_response;

// ---------------------------------------------------------------------------
// Requests - methodSource (issues #1505, #4035). Which body mode's auto-`POST`
// last wrote `method` (`graphql` or `mcp`), still unclaimed by the user -
// nullable like `specOperation`, validated like it too, on the same
// null-vs-absent rule.
// ---------------------------------------------------------------------------

TEST_F (ResourceWriteRouteTest, RequestCreateAbsentMethodSourceIsNull) {
    const std::string collection = make_collection ();
    auto [status, body]          = create_request_response (*db_,
    json{ { "collectionId", collection }, { "name", "R" }, { "method", "GET" },
    { "url", "https://example.com" } });
    ASSERT_EQ (status, 200);
    ASSERT_TRUE (body.contains ("methodSource"));
    EXPECT_TRUE (body["methodSource"].is_null ());
    const auto stored_request = db_->get_request (body["id"].get<std::string> ());
    ASSERT_HAS_VALUE (stored_request);
    EXPECT_FALSE (stored_request->method_source.has_value ());
}

TEST_F (ResourceWriteRouteTest, RequestCreateStoresMethodSourceGraphql) {
    const std::string collection = make_collection ();
    auto [status, body]          = create_request_response (*db_,
    json{ { "collectionId", collection }, { "name", "R" }, { "method", "POST" },
    { "url", "https://example.com" }, { "methodSource", "graphql" } });
    ASSERT_EQ (status, 200);
    EXPECT_EQ (body["methodSource"], "graphql");
    const auto stored_request = db_->get_request (body["id"].get<std::string> ());
    ASSERT_HAS_VALUE (stored_request);
    ASSERT_HAS_VALUE (stored_request->method_source);
    EXPECT_EQ (*stored_request->method_source, "graphql");
}

TEST_F (ResourceWriteRouteTest, RequestCreateStoresMethodSourceMcp) {
    const std::string collection = make_collection ();
    auto [status, body]          = create_request_response (*db_,
    json{ { "collectionId", collection }, { "name", "R" }, { "method", "POST" },
    { "url", "https://example.com" }, { "methodSource", "mcp" } });
    ASSERT_EQ (status, 200) << body.dump ();
    EXPECT_EQ (body["methodSource"], "mcp");
    const auto stored_request = db_->get_request (body["id"].get<std::string> ());
    ASSERT_HAS_VALUE (stored_request);
    ASSERT_HAS_VALUE (stored_request->method_source);
    EXPECT_EQ (*stored_request->method_source, "mcp");
}

TEST_F (ResourceWriteRouteTest, RequestUpdateKeepsMethodSourceWhenAbsent) {
    const std::string collection = make_collection ();
    const std::string id         = make_request (collection);
    ASSERT_EQ (update_request_response (*db_, id,
               json{ { "method", "POST" }, { "methodSource", "graphql" } })
               .first,
    200);

    auto [status, body] =
    update_request_response (*db_, id, json{ { "name", "Renamed" } });
    ASSERT_EQ (status, 200);
    EXPECT_EQ (body["methodSource"], "graphql")
    << "an untouched marker must survive a patch";
}

// Switching the body type from GraphQL to MCP keeps `POST` and hands the
// marker over in one write, rather than reverting to `GET` in between.
TEST_F (ResourceWriteRouteTest, RequestUpdateHandsMethodSourceFromGraphqlToMcp) {
    const std::string collection = make_collection ();
    const std::string id         = make_request (collection);
    ASSERT_EQ (update_request_response (*db_, id,
               json{ { "method", "POST" }, { "methodSource", "graphql" } })
               .first,
    200);

    auto [status, body] =
    update_request_response (*db_, id, json{ { "methodSource", "mcp" } });
    ASSERT_EQ (status, 200) << body.dump ();
    EXPECT_EQ (body["methodSource"], "mcp");
    EXPECT_EQ (body["method"], "POST");
    const auto stored_request = db_->get_request (id);
    ASSERT_HAS_VALUE (stored_request);
    ASSERT_HAS_VALUE (stored_request->method_source);
    EXPECT_EQ (*stored_request->method_source, "mcp");
}

TEST_F (ResourceWriteRouteTest, RequestUpdateNullMethodSourceClears) {
    const std::string collection = make_collection ();
    const std::string id         = make_request (collection);
    ASSERT_EQ (update_request_response (*db_, id,
               json{ { "method", "POST" }, { "methodSource", "graphql" } })
               .first,
    200);

    auto [status, body] =
    update_request_response (*db_, id, json{ { "methodSource", nullptr } });
    ASSERT_EQ (status, 200);
    EXPECT_TRUE (body["methodSource"].is_null ())
    << "leaving GraphQL - or any other write - clears the marker";
}

TEST_F (ResourceWriteRouteTest, RequestInvalidMethodSourceIsRejected) {
    const std::string collection = make_collection ();
    const std::string id         = make_request (collection);
    auto [status, body] =
    update_request_response (*db_, id, json{ { "methodSource", "typed-it-myself" } });
    EXPECT_EQ (status, 400);
    EXPECT_NE (
    body["error"]["message"].get<std::string> ().find ("methodSource"), std::string::npos);

    const auto stored_request = db_->get_request (id);
    ASSERT_HAS_VALUE (stored_request);
    EXPECT_FALSE (stored_request->method_source.has_value ())
    << "a rejected marker must not be stored under any other name";
}

// A marker is a string; a number is refused with the message that names the
// accepted values, not converted or quoted back.
TEST_F (ResourceWriteRouteTest, RequestNonStringMethodSourceIsRejected) {
    const std::string collection = make_collection ();
    const std::string id         = make_request (collection);
    auto [status, body] =
    update_request_response (*db_, id, json{ { "methodSource", 1 } });
    EXPECT_EQ (status, 400);
    EXPECT_EQ (body["error"]["message"],
    "Invalid 'methodSource': must be 'graphql', 'mcp' or null");

    const auto stored_request = db_->get_request (id);
    ASSERT_HAS_VALUE (stored_request);
    EXPECT_FALSE (stored_request->method_source.has_value ());
}

TEST_F (ResourceWriteRouteTest, MethodSourceReadsBackThroughBothSerializers) {
    // The two-serializer rule: `serialize` answers the single-request route and
    // `serialize_to_stream` the list - see VerifySSLReadsBackThroughBothSerializers
    // in resource_write_route_test.cpp for why both are asserted rather than one.
    const std::string collection = make_collection ();
    auto [status, created]       = create_request_response (*db_,
    json{ { "collectionId", collection }, { "name", "R" }, { "method", "POST" },
    { "url", "https://example.com" }, { "methodSource", "graphql" } });
    ASSERT_EQ (status, 200);

    const json listed =
    json::parse (vayu::http::routes::list_requests_body (*db_, collection));
    ASSERT_EQ (listed.size (), 1u);
    ASSERT_TRUE (listed[0].contains ("methodSource"))
    << "the list serializer dropped the field the single-request one carries";
    EXPECT_EQ (listed[0]["methodSource"], created["methodSource"]);
}

} // namespace
