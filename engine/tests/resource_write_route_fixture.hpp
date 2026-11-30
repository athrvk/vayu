#pragma once

/**
 * @file resource_write_route_fixture.hpp
 * @brief The `ResourceWriteRouteTest` fixture and the route cores it drives,
 *        shared by `resource_write_route_test.cpp` and
 *        `resource_write_route_method_source_test.cpp`.
 *
 * The suite is split across those files and keeps one name, so
 * `--gtest_filter=ResourceWriteRouteTest.*`, the scratch-database list and the
 * ctest regexes see it whole. The class is defined here, once, so each
 * translation unit sees the same type; gtest refuses a suite whose `TEST_F`s
 * name different fixture classes.
 */

#include <gtest/gtest.h>

#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include <nlohmann/json.hpp>

#include "temp_database.hpp"
#include "vayu/db/database.hpp"
#include "vayu/http/entity_tag.hpp"

namespace vayu::http::routes {
// Defined in collections.cpp / requests.cpp / environments.cpp. Each returns
// {http_status, json_body} - the same pair the HTTP handler writes out.
std::pair<int, nlohmann::json>
create_collection_response (vayu::db::Database& db, const nlohmann::json& json);
std::pair<int, nlohmann::json> update_collection_response (vayu::db::Database& db,
const std::string& id,
const nlohmann::json& json);
std::pair<int, nlohmann::json>
create_request_response (vayu::db::Database& db, const nlohmann::json& json);
std::pair<int, nlohmann::json> update_request_response (vayu::db::Database& db,
const std::string& id,
const nlohmann::json& json);
std::pair<int, nlohmann::json>
create_environment_response (vayu::db::Database& db, const nlohmann::json& json);
std::pair<int, nlohmann::json> update_environment_response (vayu::db::Database& db,
const std::string& id,
const nlohmann::json& json);
std::pair<int, nlohmann::json>
delete_environment_response (vayu::db::Database& db, const std::string& id);
// The same three cores with their `before_write` seam - invoked inside the lock
// scope with the merged row staged and immediately before it is written, which
// is the only way to drive a second writer into the window (#1440). A separate
// overload rather than a defaulted parameter, so the three-argument
// declarations every other test file carries keep naming the same symbol.
std::pair<int, nlohmann::json> update_collection_response (vayu::db::Database& db,
const std::string& id,
const nlohmann::json& json,
const std::function<void ()>& before_write);
std::pair<int, nlohmann::json> update_request_response (vayu::db::Database& db,
const std::string& id,
const nlohmann::json& json,
const std::function<void ()>& before_write);
std::pair<int, nlohmann::json> update_environment_response (vayu::db::Database& db,
const std::string& id,
const nlohmann::json& json,
const std::function<void ()>& before_write);
// The same three with the request's `If-Match` (#2433), judged in that scope.
std::pair<int, nlohmann::json> update_collection_response (vayu::db::Database& db,
const std::string& id,
const nlohmann::json& json,
const std::optional<vayu::http::IfMatch>& if_match,
const std::function<void ()>& before_write);
std::pair<int, nlohmann::json> update_request_response (vayu::db::Database& db,
const std::string& id,
const nlohmann::json& json,
const std::optional<vayu::http::IfMatch>& if_match,
const std::function<void ()>& before_write);
std::pair<int, nlohmann::json> update_environment_response (vayu::db::Database& db,
const std::string& id,
const nlohmann::json& json,
const std::optional<vayu::http::IfMatch>& if_match,
const std::function<void ()>& before_write);
// Defined in requests.cpp - the list serializer, which is separate code from
// the single-request one and has been the half a new field missed before.
std::string list_requests_body (vayu::db::Database& db, const std::string& collection_id);
// Defined in config.cpp - used here only to flip the "defaultHttpVersion"
// global mid-test, proving the httpVersion seed is read live rather than
// baked in at process start.
std::pair<int, nlohmann::json>
apply_config_update (vayu::db::Database& db, const std::string& body);
} // namespace vayu::http::routes

class ResourceWriteRouteTest : public ::testing::Test {
    protected:
    static constexpr const char* DB_PATH = "test_resource_write_route.db";

    void SetUp () override {
        cleanup ();
        db_ = std::make_unique<vayu::db::Database> (DB_PATH);
        db_->init ();
    }
    void TearDown () override {
        db_.reset ();
        cleanup ();
    }
    static void cleanup () {
        vayu::tests::remove_database_files (DB_PATH);
    }

    /** Creates a collection and returns its id - the parent most tests need. */
    std::string make_collection (const std::string& name = "Parent") {
        auto [status, body] = vayu::http::routes::create_collection_response (
        *db_, nlohmann::json{ { "name", name } });
        EXPECT_EQ (status, 200);
        return body["id"].get<std::string> ();
    }

    /** Creates a request in `collection_id` and returns its id. */
    std::string make_request (const std::string& collection_id) {
        auto [status, body] = vayu::http::routes::create_request_response (*db_,
        nlohmann::json{ { "collectionId", collection_id }, { "name", "R" },
        { "method", "GET" }, { "url", "https://example.com" } });
        EXPECT_EQ (status, 200);
        return body["id"].get<std::string> ();
    }

    /**
     * Values that are valid JSON but not an object - each one used to be dumped
     * into the blob column verbatim. `"bearer"` is the realistic one: an `auth`
     * written as a bare mode string rather than `{"mode":"bearer",...}`.
     */
    static const std::vector<nlohmann::json>& wrong_shapes () {
        static const std::vector<nlohmann::json> values{ nlohmann::json (42),
            nlohmann::json ("bearer"), nlohmann::json::array ({ 1, 2 }),
            nlohmann::json (true) };
        return values;
    }

    /** A key no `{{ }}` token can reach (#3251) and the words its 400 uses. */
    struct UnaddressableKey {
        std::string key;
        std::string reason;
    };
    static const std::vector<UnaddressableKey>& unaddressable_keys () {
        static const std::vector<UnaddressableKey> keys{
            { " x ", "leading or trailing whitespace" },
            { "x ", "leading or trailing whitespace" },
            { "\tx", "leading or trailing whitespace" },
            { "x\r\n", "leading or trailing whitespace" },
            { "", "empty or whitespace-only" },
            { "   ", "empty or whitespace-only" },
        };
        return keys;
    }

    static nlohmann::json variables_named (const std::string& key) {
        nlohmann::json variables = nlohmann::json::object ();
        variables[key]           = { { "value", "v" }, { "enabled", true } };
        return nlohmann::json{ { "variables", variables } };
    }

    /** The 400 for @p bad: it says why and quotes the key it refused. */
    static void expect_refused_key (int status,
    const nlohmann::json& body,
    const UnaddressableKey& bad) {
        EXPECT_EQ (status, 400) << "key = '" << bad.key << "'";
        if (status != 400) {
            return; // an accepted write has no error body to read
        }
        const std::string message = body["error"]["message"].get<std::string> ();
        EXPECT_NE (message.find ("'variables'"), std::string::npos) << message;
        EXPECT_NE (message.find ("key '" + bad.key + "'"), std::string::npos) << message;
        EXPECT_NE (message.find (bad.reason), std::string::npos) << message;
    }

    std::unique_ptr<vayu::db::Database> db_;
};
