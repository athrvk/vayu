/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @file tests/transient_execute_test.cpp
 * @brief `POST /execute`'s transient mode (issue #382) - run fully, record
 * nothing.
 *
 * GraphQL schema introspection is a background fetch the user never asked for,
 * but it went through `POST /execute` and so became an ordinary design run:
 * a visible History entry per introspection, the post-auth request headers
 * (the user's live token) written to disk in the result trace, and - because
 * retention is count-based - a real run evicted for every schema load.
 *
 * Two halves are pinned here, and they are the two halves of "leaves no trace":
 *
 * 1. `read_transient_flag` - the payload says so, and says so in a way that
 *    fails loudly when it is malformed. A caller that believes this execution
 *    is private must not be told "false" silently.
 * 2. `record_design_result` - given no run id, it writes nothing: no result
 *    row, no terminal status, no retention prune. Both directions are asserted
 *    against a real database, so removing the `if (!run_id) return;` turns the
 *    transient cases red rather than passing vacuously.
 *
 * `validate_run_config` rejecting `transient` on `POST /runs` lives with the
 * rest of that endpoint's validation, in run_config_validation_test.cpp.
 *
 * `read_persist_variables_flag` (#1904) is the sibling opt-out for what the
 * scripts and extractors set, read by the same rule, so its table sits here;
 * the route honouring it on both transports is driven end to end in
 * `StreamExecuteTest` (sse_stream_fixture.hpp). `read_include_parsed_body_flag`
 * (#2544) is a third, for the answer's parsed `body`; the route honouring it
 * is driven in execute_binary_body_test.cpp.
 *
 * What is NOT covered here: that the route skips `create_run` for a transient
 * payload. The suite has no in-process HTTP route harness (see
 * run_route_test.cpp), so that ordering is held by the call site - the
 * `if (!transient.value)` block in execution.cpp that is the only writer of
 * `run.id`, and the `run_id` optional every later step reads.
 */

#include <gtest/gtest.h>

#include <array>
#include <chrono>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>

#include <nlohmann/json.hpp>
#include <sqlite3.h>

#include "optional_assert.hpp"
#include "temp_database.hpp"
#include "vayu/core/run_manager.hpp"
#include "vayu/db/database.hpp"
#include "vayu/http/routes.hpp"
#include "vayu/types.hpp"

namespace {

using nlohmann::json;
using vayu::http::routes::read_include_parsed_body_flag;
using vayu::http::routes::read_persist_variables_flag;
using vayu::http::routes::read_transient_flag;
using vayu::http::routes::record_design_result;

struct FlagCase {
    const char* name;
    const char* payload;
    bool expected_ok;
    bool expected_value;
};

constexpr auto TRANSIENT_FLAG_CASES = std::to_array<FlagCase> ({
{ "AbsentMeansRecorded", R"({"method":"GET","url":"http://x/"})", true, false },
{ "NullMeansRecorded", R"({"transient":null})", true, false },
{ "TrueOptsOut", R"({"transient":true})", true, true },
{ "FalseIsExplicitlyRecorded", R"({"transient":false})", true, false },
});

class TransientFlagAccepted : public ::testing::TestWithParam<FlagCase> {};

TEST_P (TransientFlagAccepted, ReadsTheExpectedValue) {
    const auto& c = GetParam ();
    auto flag     = read_transient_flag (json::parse (c.payload));
    EXPECT_EQ (flag.ok, c.expected_ok);
    EXPECT_EQ (flag.value, c.expected_value);
}

INSTANTIATE_TEST_SUITE_P (TransientFlag,
TransientFlagAccepted,
::testing::ValuesIn (TRANSIENT_FLAG_CASES),
[] (const ::testing::TestParamInfo<FlagCase>& info) {
    return std::string (info.param.name);
});

// The loud half. A client that sends the string "true" is asking for an
// execution that leaves nothing behind; answering `false` and filing the run
// anyway is the silent-wrong outcome this whole issue is about.
TEST (TransientFlag, ANonBooleanIsRejectedAndNamesTheField) {
    for (const auto& bad :
    { json ("true"), json (1), json (json::array ()), json (json::object ()) }) {
        auto flag = read_transient_flag (json{ { "transient", bad } });
        ASSERT_FALSE (flag.ok) << "expected rejection for " << bad.dump ();
        EXPECT_NE (flag.error.find ("transient"), std::string::npos)
        << "message should name the field, got: " << flag.error;
    }
}

// `persistVariables` (#1904) reads through the same rule with the opposite
// default: absent keeps writing back, so no existing caller changes.
constexpr auto PERSIST_VARIABLES_FLAG_CASES = std::to_array<FlagCase> ({
{ "AbsentMeansPersisted", R"({"method":"GET","url":"http://x/"})", true, true },
{ "NullMeansPersisted", R"({"persistVariables":null})", true, true },
{ "TrueIsExplicitlyPersisted", R"({"persistVariables":true})", true, true },
{ "FalseOptsOut", R"({"persistVariables":false})", true, false },
});

class PersistVariablesFlagAccepted : public ::testing::TestWithParam<FlagCase> {};

TEST_P (PersistVariablesFlagAccepted, ReadsTheExpectedValue) {
    const auto& c = GetParam ();
    auto flag     = read_persist_variables_flag (json::parse (c.payload));
    EXPECT_EQ (flag.ok, c.expected_ok);
    EXPECT_EQ (flag.value, c.expected_value);
}

INSTANTIATE_TEST_SUITE_P (PersistVariablesFlag,
PersistVariablesFlagAccepted,
::testing::ValuesIn (PERSIST_VARIABLES_FLAG_CASES),
[] (const ::testing::TestParamInfo<FlagCase>& info) {
    return std::string (info.param.name);
});

// A caller sending `"false"` believes nothing reaches disk; reading that as the
// default `true` would write anyway.
TEST (PersistVariablesFlag, ANonBooleanIsRejectedAndNamesTheField) {
    for (const auto& bad :
    { json ("false"), json (0), json (json::array ()), json (json::object ()) }) {
        auto flag = read_persist_variables_flag (json{ { "persistVariables", bad } });
        ASSERT_FALSE (flag.ok) << "expected rejection for " << bad.dump ();
        EXPECT_NE (flag.error.find ("persistVariables"), std::string::npos)
        << "message should name the field, got: " << flag.error;
    }
}

// `includeParsedBody` (#2544), the same rule again, defaulting to `true` so
// every existing caller keeps its `body`. Mutation check: read it with a
// fallback of `false` and the absent and null rows fail; read the wrong key
// and the false row and the rejection below fail.
constexpr auto INCLUDE_PARSED_BODY_FLAG_CASES = std::to_array<FlagCase> ({
{ "AbsentMeansIncluded", R"({"method":"GET","url":"http://x/"})", true, true },
{ "NullMeansIncluded", R"({"includeParsedBody":null})", true, true },
{ "TrueIsExplicitlyIncluded", R"({"includeParsedBody":true})", true, true },
{ "FalseOptsOut", R"({"includeParsedBody":false})", true, false },
});

class IncludeParsedBodyFlagAccepted : public ::testing::TestWithParam<FlagCase> {};

TEST_P (IncludeParsedBodyFlagAccepted, ReadsTheExpectedValue) {
    const auto& c = GetParam ();
    auto flag     = read_include_parsed_body_flag (json::parse (c.payload));
    EXPECT_EQ (flag.ok, c.expected_ok);
    EXPECT_EQ (flag.value, c.expected_value);
}

INSTANTIATE_TEST_SUITE_P (IncludeParsedBodyFlag,
IncludeParsedBodyFlagAccepted,
::testing::ValuesIn (INCLUDE_PARSED_BODY_FLAG_CASES),
[] (const ::testing::TestParamInfo<FlagCase>& info) {
    return std::string (info.param.name);
});

TEST (IncludeParsedBodyFlag, ANonBooleanIsRejectedAndNamesTheField) {
    for (const auto& bad :
    { json ("false"), json (0), json (json::array ()), json (json::object ()) }) {
        auto flag = read_include_parsed_body_flag (json{ { "includeParsedBody", bad } });
        ASSERT_FALSE (flag.ok) << "expected rejection for " << bad.dump ();
        EXPECT_NE (flag.error.find ("includeParsedBody"), std::string::npos)
        << "message should name the field, got: " << flag.error;
    }
}

class RecordDesignResultTest : public ::testing::Test {
    protected:
    static constexpr const char* DB_PATH = "test_transient_execute.db";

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

    // A run row in the state `POST /execute` leaves it in before the exchange.
    //
    // Stamped *now*, not at some fixed small number: recording a result drives
    // the run terminal, which runs the retention prune, and the day-based
    // retention window sweeps anything dated 1970 - so an epoch-seeded row
    // vanishes mid-test and the assertions read as "nothing was stored" when
    // the store worked fine. run_stop_test.cpp carries the same note.
    std::string seed_running_run (const std::string& id) {
        const auto now = std::chrono::duration_cast<std::chrono::milliseconds> (
        std::chrono::system_clock::now ().time_since_epoch ())
                         .count ();
        vayu::db::Run run;
        run.id         = id;
        run.type       = vayu::RunType::Design;
        run.status     = vayu::RunStatus::Running;
        run.start_time = now;
        run.end_time   = now;
        run.config_snapshot = R"({"url":"https://api.test/gql","method":"POST"})";
        db_->create_run (run);
        return id;
    }

    static vayu::Request sent_request () {
        vayu::Request request;
        request.method = vayu::HttpMethod::POST;
        request.url    = "https://api.test/gql";
        // The post-auth header set: this is the value that must never reach
        // disk on a transient execution.
        request.headers["Authorization"] = "Bearer sk_live_secret";
        return request;
    }

    static vayu::Response ok_response () {
        vayu::Response response;
        response.status_code     = 200;
        response.status_text     = "OK";
        response.body            = R"({"data":{"__schema":{}}})";
        response.timing.total_ms = 7.5;
        return response;
    }

    std::unique_ptr<vayu::db::Database> db_;
};

TEST_F (RecordDesignResultTest, ATransientExecutionWritesNoResultRow) {
    // A recorded run already exists, so "nothing new" is a real measurement
    // rather than a count that was going to be zero anyway.
    const auto existing  = seed_running_run ("run_existing");
    const int64_t before = db_->count_runs (vayu::db::RunFilter{});

    const auto result_id =
    record_design_result (*db_, std::nullopt, sent_request (), ok_response ());

    EXPECT_FALSE (result_id.has_value ())
    << "a transient send has no row to name";
    EXPECT_EQ (db_->count_runs (vayu::db::RunFilter{}), before);
    EXPECT_TRUE (db_->get_results (existing).empty ());
    // Untouched, not merely un-inserted: a transient execution must not move
    // some other run's status either.
    auto row = db_->get_run (existing);
    ASSERT_HAS_VALUE (row);
    EXPECT_EQ (row->status, vayu::RunStatus::Running);
}

TEST_F (RecordDesignResultTest, ATransientExecutionLeavesNoCredentialOnDisk) {
    seed_running_run ("run_existing");

    record_design_result (*db_, std::nullopt, sent_request (), ok_response ());

    // The trace is the only place the resolved Authorization header would have
    // landed (the run row's config_snapshot collapses `auth` to its mode), so
    // an empty result set is the whole claim.
    for (const auto& result : db_->get_results ("run_existing")) {
        EXPECT_EQ (result.trace_data.find ("sk_live_secret"), std::string::npos);
    }
    EXPECT_TRUE (db_->get_results ("run_existing").empty ());
}

// The other direction: with a run id, everything the transient path skips must
// still happen. Without these two, deleting the recording code entirely would
// leave the tests above green.
TEST_F (RecordDesignResultTest, ARecordedExecutionStoresTheTraceAndCompletesTheRun) {
    const auto id = seed_running_run ("run_recorded");

    const auto result_id =
    record_design_result (*db_, id, sent_request (), ok_response ());

    auto results = db_->get_results (id);
    ASSERT_EQ (results.size (), 1u);
    // The id the buffered `/execute` answer names (#3704).
    EXPECT_EQ (result_id, std::optional<int> (results[0].id));
    EXPECT_EQ (results[0].status_code, 200);
    auto trace = json::parse (results[0].trace_data);
    EXPECT_EQ (trace["request"]["url"], "https://api.test/gql");
    EXPECT_EQ (trace["request"]["headers"]["Authorization"], "Bearer sk_live_secret");

    auto row = db_->get_run (id);
    ASSERT_HAS_VALUE (row);
    EXPECT_EQ (row->status, vayu::RunStatus::Completed);
}

// A row that could not be written has no id to answer (#3704): the handle is
// absent rather than naming nothing. Mutation check: start
// `record_design_result`'s `result_id` at 0 and this reads one.
TEST_F (RecordDesignResultTest, AResultThatCouldNotBeWrittenAnswersNoId) {
    const auto id   = seed_running_run ("run_unwritable");
    sqlite3* handle = nullptr;
    ASSERT_EQ (sqlite3_open (DB_PATH, &handle), SQLITE_OK);
    sqlite3_busy_timeout (handle, 5000);
    const int renamed = sqlite3_exec (handle,
    "ALTER TABLE results RENAME TO results_unwritable", nullptr, nullptr, nullptr);
    sqlite3_close (handle);
    ASSERT_EQ (renamed, SQLITE_OK);

    const auto result_id =
    record_design_result (*db_, id, sent_request (), ok_response ());

    EXPECT_FALSE (result_id.has_value ());
    auto row = db_->get_run (id);
    ASSERT_HAS_VALUE (row);
    EXPECT_EQ (row->status, vayu::RunStatus::Failed);
}

// `engineMs` (#2132) rides the trace flat, beside `totalMs`, when the caller
// measured one; absent otherwise, which is also what every row stored before
// the key reads as.
TEST_F (RecordDesignResultTest, AMeasuredEngineCostIsStoredFlatOnTheTrace) {
    const auto id = seed_running_run ("run_engine_cost");

    record_design_result (*db_, id, sent_request (), ok_response (), nullptr,
    std::nullopt, nlohmann::json::object (), nlohmann::json::array (), 12.5);

    auto results = db_->get_results (id);
    ASSERT_EQ (results.size (), 1u);
    const auto trace = json::parse (results[0].trace_data);
    ASSERT_TRUE (trace.contains ("engineMs")) << trace.dump (2);
    EXPECT_DOUBLE_EQ (trace["engineMs"].get<double> (), 12.5);
    EXPECT_FALSE (trace["response"].contains ("engineMs")) << trace.dump (2);
}

TEST_F (RecordDesignResultTest, AnUnmeasuredRecordStoresNoEngineCost) {
    const auto id = seed_running_run ("run_no_engine_cost");

    record_design_result (*db_, id, sent_request (), ok_response ());

    auto results = db_->get_results (id);
    ASSERT_EQ (results.size (), 1u);
    EXPECT_FALSE (json::parse (results[0].trace_data).contains ("engineMs"));
}

// `scriptMs` (#3676) rides the trace flat beside `engineMs`, and a zero is a
// stored figure (a send with no script), not an absent one. Absent when the
// caller measured none.
TEST_F (RecordDesignResultTest, AMeasuredScriptTimeIsStoredFlatOnTheTrace) {
    const auto id = seed_running_run ("run_script_time");

    record_design_result (*db_, id, sent_request (), ok_response (), nullptr,
    std::nullopt, nlohmann::json::object (), nlohmann::json::array (), 12.5, 340.25);

    auto results = db_->get_results (id);
    ASSERT_EQ (results.size (), 1u);
    const auto trace = json::parse (results[0].trace_data);
    ASSERT_TRUE (trace.contains ("scriptMs")) << trace.dump (2);
    EXPECT_DOUBLE_EQ (trace["scriptMs"].get<double> (), 340.25);
    EXPECT_FALSE (trace["response"].contains ("scriptMs")) << trace.dump (2);
}

TEST_F (RecordDesignResultTest, AZeroScriptTimeIsStoredNotOmitted) {
    const auto id = seed_running_run ("run_zero_script_time");

    record_design_result (*db_, id, sent_request (), ok_response (), nullptr,
    std::nullopt, nlohmann::json::object (), nlohmann::json::array (), 12.5, 0.0);

    auto results = db_->get_results (id);
    ASSERT_EQ (results.size (), 1u);
    const auto trace = json::parse (results[0].trace_data);
    ASSERT_TRUE (trace.contains ("scriptMs")) << trace.dump (2);
    EXPECT_DOUBLE_EQ (trace["scriptMs"].get<double> (), 0.0);
}

TEST_F (RecordDesignResultTest, AnUnmeasuredRecordStoresNoScriptTime) {
    const auto id = seed_running_run ("run_no_script_time");

    record_design_result (*db_, id, sent_request (), ok_response ());

    auto results = db_->get_results (id);
    ASSERT_EQ (results.size (), 1u);
    EXPECT_FALSE (json::parse (results[0].trace_data).contains ("scriptMs"));
}

// The non-streaming path, unchanged by issue #573: no `events` node, and the
// terminal status still comes from the response alone. This is the golden half
// of the streaming work - a stream-shaped trace on an ordinary send would break
// every restore that reads one.
TEST_F (RecordDesignResultTest, AnOrdinaryRecordCarriesNoEventsNode) {
    const auto id = seed_running_run ("run_plain");

    record_design_result (*db_, id, sent_request (), ok_response ());

    auto results = db_->get_results (id);
    ASSERT_EQ (results.size (), 1u);
    auto trace = json::parse (results[0].trace_data);
    EXPECT_FALSE (trace.contains ("events"));
    // Not a stream, so no error count at all: NULL, never 0 (#4076).
    EXPECT_FALSE (results[0].stream_error_events.has_value ());
}

// A stream that the user stopped is `Stopped` - neither the `Completed` nor the
// `Failed` its response alone implies, so the status has to be stated.
TEST_F (RecordDesignResultTest, AStreamRecordCarriesItsEventsAndItsOwnStatus) {
    const auto id = seed_running_run ("run_streamed");

    vayu::http::routes::StreamRecord record;
    // The sidecar `stream_trace_node` builds (#3770), stored as given: the list
    // is the response body, parsed back when the trace is read.
    record.events = json{ { "totalEvents", 9 }, { "endReason", "stopped" },
        { "maxEventBytes", 64 }, { "receivedAt", json::array ({ 1000 }) } };
    record.status = vayu::RunStatus::Stopped;
    record.error_events = 3;

    record_design_result (*db_, id, sent_request (), ok_response (), &record);

    auto results = db_->get_results (id);
    ASSERT_EQ (results.size (), 1u);
    auto trace = json::parse (results[0].trace_data);
    ASSERT_TRUE (trace.contains ("events"));
    EXPECT_EQ (trace["events"], record.events);
    // On the row, where GET /runs reads it, and not in the trace (#4076).
    EXPECT_EQ (results[0].stream_error_events, std::optional<int64_t>{ 3 });

    auto row = db_->get_run (id);
    ASSERT_HAS_VALUE (row);
    EXPECT_EQ (row->status, vayu::RunStatus::Stopped);
}

TEST_F (RecordDesignResultTest, ARecordedFailureMarksTheRunFailed) {
    const auto id = seed_running_run ("run_failed");

    // The shape the route's auth-failure path builds: no HTTP status at all,
    // the failure carried by `error_code` (which is what `has_error()` reads -
    // a message alone is not an error).
    vayu::Response failed;
    failed.status_code   = 0;
    failed.error_code    = vayu::ErrorCode::AuthFailed;
    failed.error_message = "connection refused";

    record_design_result (*db_, id, sent_request (), failed);

    auto row = db_->get_run (id);
    ASSERT_HAS_VALUE (row);
    EXPECT_EQ (row->status, vayu::RunStatus::Failed);
    ASSERT_EQ (db_->get_results (id).size (), 1u);
    EXPECT_EQ (db_->get_results (id)[0].error, "connection refused");
}

// #3340: a buffered send has no run context, so `POST /runs/:id/stop` moves its
// row to `stopped` itself while the exchange is still on the wire. The result
// that lands afterwards is stored, the exchange having happened, and the row
// stays `stopped`: the design route's answer carries the exchange, not the
// run's status, so nothing it returns contradicts the row. Mutation check: let
// `record_design_result`'s move leave Stopped as well and the row reads
// `completed`.
TEST_F (RecordDesignResultTest, AStopBeforeTheResultLandsLeavesTheRunStopped) {
    const auto id = seed_running_run ("run_stopped_mid_send");
    vayu::core::RunManager no_contexts;

    const auto [status, body] =
    vayu::http::routes::stop_unregistered_run_response (*db_, no_contexts, id);
    EXPECT_EQ (status, 200);
    EXPECT_EQ (body.value ("status", ""), "stopped") << body.dump ();

    record_design_result (*db_, id, sent_request (), ok_response ());

    auto row = db_->get_run (id);
    ASSERT_HAS_VALUE (row);
    EXPECT_EQ (row->status, vayu::RunStatus::Stopped);
    ASSERT_EQ (db_->get_results (id).size (), 1u)
    << "the exchange was not stored";
}

} // namespace
