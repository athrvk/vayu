/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @file tests/config_snapshot_test.cpp
 * @brief A run's stored `config_snapshot` withholds the composed request's
 *        credentials, from `POST /execute` and from `POST /runs` (#1803).
 *
 * `request_builder_test.cpp` holds `sanitize_config_snapshot` to its rules on
 * a payload it builds by hand. This file holds the route to them: the real
 * `POST /execute` and `POST /runs` handlers, with the secret values read from
 * the scopes the payload names - an environment and the collection of the
 * request it links - and the run row read back out of the database.
 *
 * The same route stamps a streaming run's resolved caps into the snapshot
 * (#4235), held here end to end; `run_row_seed_test.cpp` holds the helpers.
 */

// Before the first include: `curl/curl.h` reaches `windows.h`, whose `min` /
// `max` macros break `vayu/core/run_manager.hpp`; `url_scheme_test.cpp`
// carries the same guard for the same reason.
#ifndef NOMINMAX
#define NOMINMAX
#endif

#include <gtest/gtest.h>

#include <chrono>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <thread>

#include <httplib.h>
#include <nlohmann/json.hpp>

#include "echo_server.hpp"
#include "optional_assert.hpp"
#include "temp_database.hpp"
#include "vayu/core/run_manager.hpp"
#include "vayu/db/database.hpp"
#include "vayu/http/routes.hpp"
#include "vayu/http/run_summary_cache.hpp"
#include "vayu/http/server.hpp"
#include "vayu/http/sse_stream.hpp"
#include "vayu/types.hpp"

namespace {

using nlohmann::json;

constexpr const char* ENV_SECRET        = "env-secret-7f3a";
constexpr const char* COLLECTION_SECRET = "collection-secret-91c2";
// A value a JSON body holds escaped: `"` and `\` become `\"` and `\\`.
constexpr const char* QUOTED_SECRET = R"(pa"ss\word-12345)";
// A value whose path spelling (`a%20b%7Bc@d&e`) is neither its raw text nor
// its strict or query percent-encoding.
constexpr const char* SPACED_SECRET = "a b{c@d&e";

class ConfigSnapshotExecuteTest : public ::testing::Test {
    protected:
    static constexpr const char* DB_PATH = "test_config_snapshot_execute.db";

    void SetUp () override {
        vayu::tests::remove_database_files (DB_PATH);
        db_ = std::make_unique<vayu::db::Database> (DB_PATH);
        db_->init ();
        seed_scopes ();
        manager_ = std::make_unique<vayu::http::SseStreamManager> ();
        ctx_     = std::make_unique<vayu::http::routes::RouteContext> (
        vayu::http::routes::RouteContext{ svr_, *db_, run_manager_, nullptr,
        authorize_manager_, cookie_jar_, mock_issuer_manager_, inbox_manager_,
        mock_server_manager_, *manager_, run_summary_cache_ });
        vayu::http::routes::register_execution_routes (*ctx_);
        port_   = svr_.bind_to_any_port ("127.0.0.1");
        thread_ = std::thread ([this] () { svr_.listen_after_bind (); });
        svr_.wait_until_ready ();
    }

    void TearDown () override {
        // A `POST /runs` worker writes through `db_`, so it is drained first.
        run_manager_.shutdown ();
        svr_.stop ();
        if (thread_.joinable ()) {
            thread_.join ();
        }
        manager_.reset ();
        ctx_.reset ();
        db_.reset ();
        vayu::tests::remove_database_files (DB_PATH);
    }

    // An environment and a collection, each holding one secret variable and
    // one plain one, and a request filed in the collection.
    void seed_scopes () {
        vayu::db::Environment env;
        env.id        = "env_1";
        env.name      = "Prod";
        env.variables = json{
            { "token", { { "value", ENV_SECRET }, { "secret", true } } },
            { "host", { { "value", "api.example.com" } } }
        }.dump ();
        db_->save_environment (env);

        vayu::db::Collection collection;
        collection.id        = "col_1";
        collection.name      = "API";
        collection.variables = json{
            { "signing", { { "value", COLLECTION_SECRET }, { "secret", true } } },
            { "quoted", { { "value", QUOTED_SECRET }, { "secret", true } } },
            { "spaced", { { "value", SPACED_SECRET }, { "secret", true } } },
            { "region", { { "value", "eu-west-1" } } }
        }.dump ();
        collection.auth = "{}";
        db_->create_collection (collection);

        vayu::db::Request request;
        request.id            = "req_1";
        request.collection_id = "col_1";
        request.name          = "Create item";
        request.method        = vayu::HttpMethod::POST;
        request.url           = "{{host}}/items";
        request.params        = "[]";
        request.headers       = "[]";
        request.body          = R"({"mode":"none"})";
        request.body_type     = "none";
        request.auth          = R"({"mode":"none"})";
        db_->save_request (request);
    }

    void execute (const json& payload) const {
        httplib::Client client ("127.0.0.1", port_);
        client.set_read_timeout (20, 0);
        auto response = client.Post ("/execute", payload.dump (), "application/json");
        ASSERT_TRUE (response);
        EXPECT_EQ (response->status, 200) << response->body;
    }

    /// `POST /runs` for @p payload, held until the run it started has settled.
    void start_run_and_wait (const json& payload) const {
        httplib::Client client ("127.0.0.1", port_);
        client.set_read_timeout (20, 0);
        auto response = client.Post ("/runs", payload.dump (), "application/json");
        ASSERT_TRUE (response);
        ASSERT_EQ (response->status, 202) << response->body;
        const std::string run_id = json::parse (response->body).value ("runId", "");
        const auto deadline =
        std::chrono::steady_clock::now () + std::chrono::seconds (20);
        while (std::chrono::steady_clock::now () < deadline) {
            const auto run = db_->get_run (run_id);
            if (run && run->status != vayu::RunStatus::Pending &&
            run->status != vayu::RunStatus::Running) {
                return;
            }
            std::this_thread::sleep_for (std::chrono::milliseconds (10));
        }
        ADD_FAILURE () << "run " << run_id << " never settled";
    }

    /// The one run the send recorded, or an empty snapshot after a failure.
    std::string stored_snapshot () const {
        const auto runs = db_->get_all_runs ();
        EXPECT_EQ (runs.size (), 1U);
        return runs.empty () ? std::string () : runs.front ().config_snapshot;
    }

    std::unique_ptr<vayu::db::Database> db_;
    httplib::Server svr_;
    std::thread thread_;
    int port_ = 0;
    vayu::core::RunManager run_manager_;
    vayu::http::OAuth2AuthorizeManager authorize_manager_;
    vayu::http::CookieJar cookie_jar_;
    vayu::http::MockIssuerManager mock_issuer_manager_;
    vayu::http::InboxManager inbox_manager_;
    vayu::http::MockServerManager mock_server_manager_;
    vayu::http::RunSummaryCache run_summary_cache_;
    std::unique_ptr<vayu::http::SseStreamManager> manager_;
    std::unique_ptr<vayu::http::routes::RouteContext> ctx_;
};

// What a Send of `Authorization: Bearer {{token}}` reaches `/execute` as: the
// composed payload, every variable already a value.
TEST_F (ConfigSnapshotExecuteTest, ADesignRunsSnapshotHoldsNoComposedCredential) {
    const vayu::tests::EchoServer echo;
    const std::string env_secret        = ENV_SECRET;
    const std::string collection_secret = COLLECTION_SECRET;
    execute ({ { "method", "POST" }, { "url", echo.url () + "?sig=" + collection_secret },
    { "headers",
    { { "Authorization", "Bearer " + env_secret },
    { "Content-Type", "application/json" }, { "X-Region", "eu-west-1" } } },
    { "body",
    { { "mode", "json" },
    { "content", json{ { "token", env_secret }, { "n", 1 } }.dump () } } },
    { "requestId", "req_1" }, { "environmentId", "env_1" } });

    // The send itself carried the credential: the snapshot is not withholding
    // something that was never there.
    EXPECT_EQ (echo.header ("Authorization"), "Bearer " + env_secret);

    const std::string snapshot = stored_snapshot ();
    ASSERT_FALSE (snapshot.empty ());
    EXPECT_EQ (snapshot.find (env_secret), std::string::npos) << snapshot;
    EXPECT_EQ (snapshot.find (collection_secret), std::string::npos) << snapshot;

    const auto parsed = json::parse (snapshot);
    EXPECT_EQ (parsed["headers"]["Authorization"], "<redacted>");
    EXPECT_EQ (parsed["headers"]["Content-Type"], "application/json");
    EXPECT_EQ (parsed["headers"]["X-Region"], "eu-west-1");
    EXPECT_EQ (parsed["url"], echo.url () + "?sig=<redacted>");
    EXPECT_EQ (json::parse (parsed["body"]["content"].get<std::string> ()),
    (json{ { "token", "<redacted>" }, { "n", 1 } }));
}

// Mutation check: replace `run_snapshot_secrets (...)` in
// `execution.cpp`'s `POST /runs` handler with `{}` and the collection secret
// stays in the URL and the JSON body. Its JSON-escaped form is in the body
// too, because that is how a JSON body holds a value with a quote in it.
TEST_F (ConfigSnapshotExecuteTest, ALoadRunsSnapshotHoldsNoCollectionScopeSecret) {
    const vayu::tests::EchoServer echo;
    const std::string collection_secret = COLLECTION_SECRET;
    const std::string quoted_secret     = QUOTED_SECRET;

    start_run_and_wait (
    { { "method", "POST" }, { "url", echo.url () + "?sig=" + collection_secret },
    { "body",
    { { "mode", "json" },
    { "content", json{ { "sig", collection_secret }, { "q", quoted_secret } }.dump () } } },
    { "mode", "iterations" }, { "iterations", 1 }, { "concurrency", 1 },
    { "requestId", "req_1" } });

    const std::string snapshot = stored_snapshot ();
    ASSERT_FALSE (snapshot.empty ());
    EXPECT_EQ (snapshot.find (collection_secret), std::string::npos) << snapshot;
    EXPECT_EQ (snapshot.find ("word-12345"), std::string::npos) << snapshot;

    const auto parsed = json::parse (snapshot);
    EXPECT_EQ (parsed["url"], echo.url () + "?sig=<redacted>");
    EXPECT_EQ (json::parse (parsed["body"]["content"].get<std::string> ()),
    (json{ { "sig", "<redacted>" }, { "q", "<redacted>" } }));
}

// Composition writes a URL's path through `encode_url_as_postman`, which
// leaves `@` and `&` raw where the strict and query spellings escape them, so
// the stored URL holds the secret in a spelling only that encoder writes.
// Mutation check: drop the path spelling from `masked_secret_forms` in
// `utils/json.cpp` and the secret stays in the stored URL.
TEST_F (ConfigSnapshotExecuteTest, ADesignRunsSnapshotHoldsNoSecretWrittenIntoThePath) {
    const vayu::tests::EchoServer echo;

    execute ({ { "method", "GET" }, { "url", echo.url () + "/items/a%20b%7Bc@d&e/more" },
    { "requestId", "req_1" }, { "environmentId", "env_1" } });

    const std::string snapshot = stored_snapshot ();
    ASSERT_FALSE (snapshot.empty ());
    EXPECT_EQ (json::parse (snapshot)["url"], echo.url () + "/items/<redacted>/more")
    << snapshot;
}

// A recursive scenario run composes each step through its own folder's chain
// (#3248), so a secret on a sub-folder below the run collection reaches the
// run's values while the run collection's chain does not hold it (#3270). The
// payload carries both secrets in a top-level header, the part of a scenario
// body the snapshot keeps verbatim apart from masking.
// Mutation check: have `run_snapshot_secrets` read only the run collection's
// chain (`load_script_variable_scopes (db, run.environment_id,
// scenario->request.collection_id)`) and the sub-folder secret stays in the
// header.
TEST_F (ConfigSnapshotExecuteTest, AScenarioRunsSnapshotHoldsNoSubFolderSecret) {
    const vayu::tests::EchoServer echo;
    const std::string root_secret = "root-secret-4be8";
    const std::string sub_secret  = "sub-folder-secret-d02f";

    const auto folder = [this] (const std::string& id,
                        std::optional<std::string> parent, const json& variables) {
        vayu::db::Collection collection;
        collection.id        = id;
        collection.name      = id;
        collection.parent_id = std::move (parent);
        collection.variables = variables.dump ();
        collection.auth      = "{}";
        db_->create_collection (collection);
    };
    folder ("scen_root", std::nullopt,
    { { "rootKey", { { "value", root_secret }, { "secret", true } } } });
    folder ("scen_sub", "scen_root",
    { { "subKey", { { "value", sub_secret }, { "secret", true } } } });

    vayu::db::Request request;
    request.id            = "req_sub";
    request.collection_id = "scen_sub";
    request.name          = "In the sub-folder";
    request.method        = vayu::HttpMethod::GET;
    request.url           = echo.url () + "?k={{subKey}}";
    request.params        = "[]";
    request.headers       = "[]";
    request.body          = R"({"mode":"none"})";
    request.body_type     = "none";
    request.auth          = R"({"mode":"none"})";
    db_->save_request (request);

    start_run_and_wait ({ { "scenario",
                          { { "source", "collection" }, { "collectionId", "scen_root" },
                          { "recursive", true }, { "iterations", 1 } } },
    { "headers", { { "X-Trace", root_secret + "/" + sub_secret } } } });

    const std::string snapshot = stored_snapshot ();
    ASSERT_FALSE (snapshot.empty ());
    EXPECT_EQ (snapshot.find (root_secret), std::string::npos) << snapshot;
    EXPECT_EQ (snapshot.find (sub_secret), std::string::npos) << snapshot;
    EXPECT_EQ (json::parse (snapshot)["headers"]["X-Trace"], "<redacted>/<redacted>");
}

// A streaming run states the caps it measured under (#4235): the one it named
// as named, the one it left out as the `sse*` setting at start. Mutation
// check: drop the `with_stream_caps_snapshot` call in the `POST /runs` handler
// and both keys red.
TEST_F (ConfigSnapshotExecuteTest, AStreamingRunsSnapshotStatesItsResolvedCaps) {
    const vayu::tests::EchoServer echo;
    auto setting = db_->get_config_entry ("sseMaxStreamEvents");
    ASSERT_HAS_VALUE (setting);
    setting->value = "321";
    db_->save_config_entry (*setting);

    start_run_and_wait ({ { "method", "GET" }, { "url", echo.url () },
    { "stream", true }, { "maxStreamDurationMs", 20'000 },
    { "mode", "iterations" }, { "iterations", 1 }, { "concurrency", 1 } });

    const auto stored = json::parse (stored_snapshot ());
    EXPECT_EQ (stored.value ("maxStreamDurationMs", int64_t{ 0 }), 20'000)
    << stored.dump ();
    EXPECT_EQ (stored.value ("maxStreamEvents", int64_t{ 0 }), 321) << stored.dump ();
}

// A run that does not stream was bounded by no cap, so it states none.
TEST_F (ConfigSnapshotExecuteTest, ANonStreamingRunsSnapshotStatesNoCaps) {
    const vayu::tests::EchoServer echo;

    start_run_and_wait ({ { "method", "GET" }, { "url", echo.url () },
    { "mode", "iterations" }, { "iterations", 1 }, { "concurrency", 1 } });

    const auto stored = json::parse (stored_snapshot ());
    EXPECT_FALSE (stored.contains ("maxStreamDurationMs")) << stored.dump ();
    EXPECT_FALSE (stored.contains ("maxStreamEvents")) << stored.dump ();
}

// A collection run's caps are its streaming steps', named or not: here the
// duration is the `sse*` setting at start. Mutation check: pass a null plan to
// `run_stream_caps` in the `POST /runs` handler and both keys red.
TEST_F (ConfigSnapshotExecuteTest, AStreamingCollectionRunsSnapshotStatesItsResolvedCaps) {
    const vayu::tests::EchoServer echo;
    auto setting = db_->get_config_entry ("sseMaxStreamDurationMs");
    ASSERT_HAS_VALUE (setting);
    setting->value = "45000";
    db_->save_config_entry (*setting);

    vayu::db::Collection collection;
    collection.id   = "stream_col";
    collection.name = "Streams";
    collection.auth = "{}";
    db_->create_collection (collection);
    vayu::db::Request request;
    request.id            = "req_stream";
    request.collection_id = "stream_col";
    request.name          = "Chat";
    request.method        = vayu::HttpMethod::GET;
    request.url           = echo.url ();
    request.params        = "[]";
    request.headers       = "[]";
    request.body          = R"({"mode":"none"})";
    request.body_type     = "none";
    request.auth          = R"({"mode":"none"})";
    request.stream        = true;
    db_->save_request (request);

    start_run_and_wait (
    { { "scenario",
      { { "source", "collection" }, { "collectionId", "stream_col" }, { "iterations", 1 } } },
    { "maxStreamEvents", 250 } });

    const auto stored = json::parse (stored_snapshot ());
    EXPECT_EQ (stored.value ("maxStreamDurationMs", int64_t{ 0 }), 45'000)
    << stored.dump ();
    EXPECT_EQ (stored.value ("maxStreamEvents", int64_t{ 0 }), 250) << stored.dump ();
}

// A collection run that names caps but has no streaming step was bounded by
// none, so its snapshot keeps neither of the payload's. Mutation check: drop
// the erase in `with_stream_caps_snapshot` and both keys red.
TEST_F (ConfigSnapshotExecuteTest, ANonStreamingCollectionRunsSnapshotStatesNoCaps) {
    const vayu::tests::EchoServer echo;

    vayu::db::Collection collection;
    collection.id   = "plain_col";
    collection.name = "Plain";
    collection.auth = "{}";
    db_->create_collection (collection);
    vayu::db::Request request;
    request.id            = "req_plain";
    request.collection_id = "plain_col";
    request.name          = "Get";
    request.method        = vayu::HttpMethod::GET;
    request.url           = echo.url ();
    request.params        = "[]";
    request.headers       = "[]";
    request.body          = R"({"mode":"none"})";
    request.body_type     = "none";
    request.auth          = R"({"mode":"none"})";
    db_->save_request (request);

    start_run_and_wait (
    { { "scenario",
      { { "source", "collection" }, { "collectionId", "plain_col" }, { "iterations", 1 } } },
    { "maxStreamDurationMs", 20'000 }, { "maxStreamEvents", 250 } });

    const auto stored = json::parse (stored_snapshot ());
    EXPECT_FALSE (stored.contains ("maxStreamDurationMs")) << stored.dump ();
    EXPECT_FALSE (stored.contains ("maxStreamEvents")) << stored.dump ();
}

} // namespace
