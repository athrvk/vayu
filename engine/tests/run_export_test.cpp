/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @file tests/run_export_test.cpp
 * @brief `POST /export/run-report` (#2127): what the document leaves out, how
 *        it reads the report, and the refusals - the route core called
 *        directly, the suite's route-test convention.
 *
 * The leak fixture stores a run whose snapshot, traces, captured samples and
 * script output each carry a marker; none of the markers may reach the file.
 */

#include <gtest/gtest.h>

#include <algorithm>
#include <array>
#include <cstddef>
#include <filesystem>
#include <fstream>
#include <memory>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

#include "run_export_fixtures.hpp"
#include "temp_database.hpp"
#include "vayu/core/run_compare.hpp"
#include "vayu/core/run_export.hpp"
#include "vayu/core/run_export_markdown.hpp"
#include "vayu/core/run_export_view.hpp"
#include "vayu/db/database.hpp"
#include "vayu/http/routes.hpp"
#include "vayu/types.hpp"
#include "vayu/version.hpp"

namespace {

using nlohmann::json;
using vayu::core::RunExportInput;
using vayu::core::RunExportRun;
using vayu::http::routes::export_run_report_response;

/// 2026-10-05T08:10:00Z.
constexpr int64_t START_MS = 1791187800000;

json leak_snapshot () {
    return json{ { "url", "https://u:p@h/x?api_key=LIT&page=2" }, { "method", "POST" },
        { "headers", { { "X-Custom", "LEAKHDR" }, { "Authorization", "<redacted>" } } },
        { "params",
        json::array ({ { { "key", "api_key" }, { "value", "LIT" } },
        { { "key", "page" }, { "value", "2" } } }) },
        { "body", { { "mode", "json" }, { "content", R"({"note":"LEAKBODY"})" } } },
        { "auth", { { "mode", "bearer" } } }, { "requestName", "Checkout load" },
        { "comment", "nightly" }, { "mode", "constant_vus" },
        { "duration", "60s" }, { "concurrency", 10 } };
}

/// A script element's report row carrying what its script threw and logged
/// (#3127), which the export leaves behind.
json leak_script_row () {
    return json{ { "id", "el_post" }, { "kind", "script.post" },
        { "passed", 0 }, { "failed", 0 }, { "missing", 0 }, { "error", 6 },
        { "skipped", 0 }, { "deferred", 0 },
        { "messages", json::array ({ { { "kind", "error" }, { "text", "LEAKTHROWN" } } }) },
        { "messagesDropped", 2 },
        { "console", json::array ({ { { "level", "log" }, { "text", "LEAKCONSOLE" } } }) },
        { "consoleDropped", 3 } };
}

/// The deferred replay's tallies with what its scripts logged (#3127), which
/// the export leaves behind.
json leak_replay_tests (const char* marker) {
    return json{ { "sampled", 6 }, { "passed", 5 }, { "failed", 1 },
        { "console", json::array ({ { { "level", "log" }, { "text", marker } } }) },
        { "consoleDropped", 2 } };
}

json leak_summary () {
    return json{ { "total_requests", 6 }, { "rps", 0.1 }, { "test_duration", 60.0 },
        { "status_codes", { { "200", 5 }, { "500", 1 } } },
        { "latency",
        { { "min", 1.0 }, { "max", 9.0 }, { "avg", 3.0 }, { "p50", 2.0 }, { "p75", 3.0 },
        { "p90", 4.0 }, { "p95", 5.0 }, { "p99", 8.0 }, { "p999", 9.0 } } },
        { "sampling", { { "response_bodies_captured", 1 } } },
        { "thresholds",
        { { "checks",
          json::array ({ { { "metric", "latencyP99Ms" }, { "limit", 50 },
          { "actual", 8.0 }, { "passed", true }, { "evaluated", true } } }) },
        { "passed", 1 }, { "failed", 0 } } },
        { "schemaValidation",
        { { "sampled", 2 }, { "checked", 2 }, { "valid", 1 }, { "failed", 1 },
        { "unevaluated", 0 },
        { "failures", json::array ({ { { "status", 200 }, { "path", "/id" }, { "message", "LEAKSCHEMA" } } }) },
        { "failuresTotal", 1 } } },
        { "lifecycle",
        { { "teardown",
        json::array ({ { { "id", "el_t" }, { "kind", "script.teardown" },
        { "origin", json::object () }, { "outcome", "error" }, { "message", "LEAKSCRIPT" },
        { "messages", json::array ({ { { "kind", "error" }, { "text", "LEAKTHROWN" } } }) },
        { "console", json::array ({ { { "level", "log" }, { "text", "LEAKCONSOLE" } } }) },
        { "consoleDropped", 2 } } }) } } },
        { "auth", { { "refreshes", json::array () }, { "refreshFailures", 1 }, { "lastError", "LEAKAUTH" } } },
        { "elements", json::array ({ leak_script_row () }) },
        { "tests", leak_replay_tests ("LEAKREPLAY") },
        { "scenario",
        { { "steps",
        json::array ({ { { "index", 0 }, { "name", "Checkout" },
        { "elements", json::array ({ leak_script_row () }) },
        { "tests", leak_replay_tests ("LEAKSTEPREPLAY") } } }) } } } };
}

/// Every key name anywhere under @p node.
void collect_keys (const json& node, std::vector<std::string>& keys) {
    if (node.is_object ()) {
        for (const auto& [key, value] : node.items ()) {
            keys.push_back (key);
            collect_keys (value, keys);
        }
    } else if (node.is_array ()) {
        for (const json& value : node) {
            collect_keys (value, keys);
        }
    }
}

class RunExportTest : public ::testing::Test {
    protected:
    static constexpr const char* DB_PATH = "test_run_export.db";

    void SetUp () override {
        vayu::tests::remove_database_files (DB_PATH);
        db_ = std::make_unique<vayu::db::Database> (DB_PATH);
        db_->init ();
    }
    void TearDown () override {
        db_.reset ();
        vayu::tests::remove_database_files (DB_PATH);
    }

    void seed_run (const std::string& id,
    vayu::RunType type,
    vayu::RunStatus status,
    const json& snapshot = json{ { "url", "https://x.test/a" }, { "method", "GET" } },
    const json& summary = json ()) {
        vayu::db::Run run;
        run.id              = id;
        run.type            = type;
        run.status          = status;
        run.config_snapshot = snapshot.dump ();
        run.start_time      = START_MS;
        run.end_time        = START_MS + 60000;
        db_->create_run (run);
        if (!summary.is_null ()) {
            db_->update_run_summary (id, summary.dump ());
        }
    }

    /// A finished load run whose snapshot recorded @p expect_continue as its
    /// `defaultHeaders` decision, or none when it is null (a run from before
    /// issue #2516).
    void seed_expect_continue_run (const std::string& id, const json& expect_continue) {
        json snapshot = { { "url", "https://x.test/a" }, { "method", "GET" } };
        if (!expect_continue.is_null ()) {
            snapshot["defaultHeaders"] = { { "expectContinue", expect_continue } };
        }
        seed_run (id, vayu::RunType::Load, vayu::RunStatus::Completed, snapshot,
        json{ { "total_requests", 10 }, { "test_duration", 60.0 } });
    }

    /// A data-driven run over one file, read with its numbers cast or not.
    void seed_data_file_run (const std::string& id, bool cast_numbers) {
        json snapshot = { { "url", "https://x.test/a" }, { "method", "GET" },
            { "dataRowCount", 2 }, { "dataFileName", "users.csv" },
            { "dataFileHash", std::string (64, 'a') } };
        if (cast_numbers) {
            snapshot["dataFileCastNumbers"] = true;
        }
        seed_run (id, vayu::RunType::Load, vayu::RunStatus::Completed, snapshot,
        json{ { "total_requests", 10 }, { "test_duration", 60.0 } });
    }

    /// The leak fixture: credentials and payload in the snapshot, a trace
    /// carrying the sent `Authorization`, a captured `Set-Cookie`, and one
    /// metric tick. A non-null @p status_seconds is stored on the tick as it
    /// stands, a shape the engine would never write included; null stores the
    /// tick as a run from before #2866 has it.
    void seed_leak_run (const std::string& id, const json& status_seconds = json ()) {
        seed_run (id, vayu::RunType::Load, vayu::RunStatus::Completed,
        leak_snapshot (), leak_summary ());
        vayu::db::Result result;
        result.run_id      = id;
        result.timestamp   = START_MS + 10;
        result.status_code = 500;
        result.status_text = "Internal Server Error";
        result.latency_ms  = 4.0;
        result.trace_data =
        json{ { "rawRequest", "POST /x\r\nAuthorization: Bearer LEAKTRACE" },
            { "sentHeaders", { { "Authorization", "Bearer LEAKTRACE" } } },
            { "error_type", "http_error" } }
        .dump ();
        vayu::db::PendingResultBody body;
        body.result_index = 0;
        body.headers   = json{ { "Set-Cookie", "session=LEAKSAMPLE" } }.dump ();
        body.body      = "LEAKSAMPLE";
        body.body_hash = "hash-leak";
        body.body_bytes = 10;
        db_->add_results_batch ({ result }, { body });

        vayu::db::MetricTick tick;
        tick.run_id    = id;
        tick.timestamp = START_MS + 1000;
        json payload   = json{ { "timestamp", START_MS + 1000 },
            { "elapsed_seconds", 1.0 }, { "requests_completed", 6 },
            { "requests_failed", 1 }, { "http_errors", 1 }, { "no_response", 0 },
            { "cancelled", 0 }, { "current_rps", 6.0 }, { "current_concurrency", 2 },
            { "send_rate", 6.0 }, { "throughput", 6.0 }, { "backpressure", 0 },
            { "error_rate", 16.7 }, { "dropped_requests", 0 },
            { "bytes_sent", 10 }, { "bytes_received", 20 },
            { "status_codes", { { "200", 5 }, { "500", 1 } } }, { "latency_p50_ms", 1.0 },
            { "latency_p95_ms", 2.0 }, { "latency_p99_ms", 3.0 } };
        if (!status_seconds.is_null ()) {
            payload["status_seconds"] = status_seconds;
        }
        tick.payload = payload.dump ();
        db_->add_metric_tick (tick);
    }

    /// A 200 export of @p body, its document parsed.
    std::pair<json, json> export_ok (const json& body) {
        auto [status, envelope] = export_run_report_response (*db_, body);
        EXPECT_EQ (status, 200) << envelope.dump ();
        const json document = envelope.contains ("text") ?
        json::parse (envelope["text"].get<std::string> ()) :
        json ();
        return { envelope, document };
    }

    // A `const char*`, not a `std::string_view`: MSVC finds `json == string_view`
    // ambiguous (C2666) between json's operator and string_view's.
    void expect_refusal (const json& body, int status, const char* code) {
        auto [got, envelope] = export_run_report_response (*db_, body);
        EXPECT_EQ (got, status) << body.dump () << " -> " << envelope.dump ();
        EXPECT_EQ (envelope["error"]["code"], code) << envelope.dump ();
    }

    std::unique_ptr<vayu::db::Database> db_;
};

TEST_F (RunExportTest, NoMarkerFromTheLeakFixtureReachesTheFile) {
    seed_leak_run ("run_leak");
    auto [envelope, document] = export_ok (json{ { "runId", "run_leak" } });
    const std::string text    = envelope["text"].get<std::string> ();
    ASSERT_FALSE (text.empty ());
    for (const char* marker : { "LIT", "p@", "LEAKHDR", "LEAKBODY", "LEAKTRACE",
         "LEAKSAMPLE", "LEAKSCHEMA", "LEAKSCRIPT", "LEAKAUTH", "LEAKTHROWN",
         "LEAKCONSOLE", "LEAKREPLAY", "LEAKSTEPREPLAY" }) {
        EXPECT_EQ (text.find (marker), std::string::npos) << marker << " in:\n"
                                                          << text;
    }
    EXPECT_EQ (document["config"]["url"], "https://u@h/x?api_key=&page=2");
    EXPECT_EQ (envelope["notes"]["urlCredentialsOmitted"], 2);
}

// #3127: a script element's row is exported counts-only, on a single-request
// run and a scenario step alike: what its script threw and logged is a
// script's own text, and the lists' dropped counts mean nothing without them.
// Mutation check: add "consoleDropped" to ELEMENT_TALLY_KEYS (run_export.cpp)
// and this fails. Adding "messages" alone does not: `pick` copies no list of
// objects, so the lists would need a picker of their own to leak.
TEST_F (RunExportTest, AScriptElementRowIsExportedWithoutItsMessages) {
    seed_leak_run ("run_leak");
    auto [envelope, document] = export_ok (json{ { "runId", "run_leak" } });
    const auto& report        = document.at ("report");
    ASSERT_TRUE (report.contains ("elements")) << report.dump ();
    ASSERT_TRUE (report.contains ("scenario")) << report.dump ();
    for (const json* row : { &report.at ("elements").at (0),
         &report.at ("scenario").at ("steps").at (0).at ("elements").at (0) }) {
        EXPECT_EQ (row->at ("error").get<int> (), 6)
        << "the row itself is exported: " << row->dump ();
        for (const char* key : { "messages", "messagesDropped", "console", "consoleDropped" }) {
            EXPECT_FALSE (row->contains (key)) << key << " in " << row->dump ();
        }
    }
}

// #3455: a lifecycle row's `messages` and `console` lists (and the dropped
// counts) are script text and stay out of the export, as its `message` does,
// while the row itself is exported. The report carries them, so the absence is
// the export's doing. Mutation check: add "console" and "consoleDropped" to
// LIFECYCLE_OUTCOME_KEYS (run_export.cpp) and `consoleDropped` is exported.
TEST_F (RunExportTest, ALifecycleRowIsExportedWithoutItsMessagesOrConsole) {
    seed_leak_run ("run_leak");
    auto [status, report] = vayu::http::routes::run_report_response (*db_, "run_leak");
    ASSERT_EQ (status, 200) << report.dump ();
    ASSERT_TRUE (report.at ("lifecycle").at ("teardown").at (0).contains ("console"))
    << report.dump ();

    auto [envelope, document] = export_ok (json{ { "runId", "run_leak" } });
    const auto& row = document.at ("report").at ("lifecycle").at ("teardown").at (0);
    EXPECT_EQ (row.at ("outcome"), "error") << row.dump ();
    for (const char* key :
    { "message", "messages", "messagesDropped", "console", "consoleDropped" }) {
        EXPECT_FALSE (row.contains (key)) << key << " in " << row.dump ();
    }
}

// A lifecycle script that only logged still held text the export left behind,
// so the file says messages were not carried. Mutation check: read only
// "message" in `held_message_text` (run_export.cpp) and `message_text` is absent.
TEST_F (RunExportTest, ALifecycleRowThatOnlyLoggedStillReportsMessageTextNotCarried) {
    json summary = leak_summary ();
    summary["lifecycle"]["teardown"][0].erase ("message");
    summary["lifecycle"]["teardown"][0].erase ("messages");
    summary["schemaValidation"].erase ("failures");
    seed_run ("run_quiet", vayu::RunType::Load, vayu::RunStatus::Completed,
    leak_snapshot (), summary);

    auto [envelope, document] = export_ok (json{ { "runId", "run_quiet" } });

    std::vector<std::string> codes;
    for (const json& entry : document["notCarried"]) {
        codes.push_back (entry["code"]);
    }
    EXPECT_NE (std::ranges::find (codes, "message_text"), codes.end ())
    << document["notCarried"].dump ();
}

// #3127: the replay's tallies are exported counts-only, the run's
// `testValidation` and a step alike: its console lines are a script's own
// text. The report itself carries them, so the absence is the export's doing.
// Mutation check: add "consoleDropped" to TEST_VALIDATION_KEYS (run_export.cpp)
// and this fails.
TEST_F (RunExportTest, TheReplaysConsoleLinesAreNotExported) {
    seed_leak_run ("run_leak");
    auto [status, report] = vayu::http::routes::run_report_response (*db_, "run_leak");
    ASSERT_EQ (status, 200) << report.dump ();
    ASSERT_TRUE (report.at ("testValidation").contains ("consoleDropped"))
    << report.dump ();

    auto [envelope, document] = export_ok (json{ { "runId", "run_leak" } });
    const auto& exported      = document.at ("report");
    ASSERT_TRUE (exported.contains ("testValidation")) << exported.dump ();
    const auto& validation = exported.at ("testValidation");
    EXPECT_EQ (validation.at ("samplesTested").get<int> (), 6) << validation.dump ();
    const auto& step = exported.at ("scenario").at ("steps").at (0);
    for (const json* section : { &validation, &step }) {
        for (const char* key : { "console", "consoleDropped" }) {
            EXPECT_FALSE (section->contains (key)) << key << " in " << section->dump ();
        }
    }
    EXPECT_FALSE (step.contains ("tests")) << step.dump ();
}

TEST_F (RunExportTest, NoTraceResultOrSampleKeyAnywhere) {
    seed_leak_run ("run_leak");
    auto [envelope, document] = export_ok (json{ { "runId", "run_leak" } });
    std::vector<std::string> keys;
    collect_keys (document, keys);
    ASSERT_FALSE (keys.empty ());
    for (const std::string& key : keys) {
        for (const char* forbidden : { "trace", "rawRequest", "sentHeaders", "results" }) {
            EXPECT_NE (key, forbidden);
        }
    }
}

TEST_F (RunExportTest, KeepsNamesAndShapeButNoValues) {
    seed_leak_run ("run_leak");
    auto [envelope, document] = export_ok (json{ { "runId", "run_leak" } });
    const json& config        = document["config"];
    EXPECT_EQ (config["method"], "POST");
    EXPECT_EQ (config["headerNames"], json::array ({ "Authorization", "X-Custom" }));
    EXPECT_EQ (config["paramNames"], json::array ({ "api_key", "page" }));
    EXPECT_EQ (config["body"], (json{ { "mode", "json" }, { "bytes", 19 } }));
    EXPECT_EQ (config["auth"], (json{ { "mode", "bearer" } }));
    EXPECT_EQ (config["configuration"]["concurrency"], 10);
    EXPECT_EQ (document["run"]["name"], "Checkout load");
    EXPECT_EQ (document["run"]["comment"], "nightly");

    std::vector<std::string> codes;
    for (const json& entry : document["notCarried"]) {
        codes.push_back (entry["code"]);
    }
    EXPECT_EQ (codes,
    (std::vector<std::string>{ "traces_and_samples", "request_values",
    "message_text", "credential_refreshes" }));
    EXPECT_FALSE (document["report"].contains ("auth"));
    EXPECT_EQ (document["report"]["schemaValidation"]["failuresTotal"], 1);
    EXPECT_FALSE (document["report"]["schemaValidation"].contains ("failures"));
    EXPECT_EQ (document["report"]["lifecycle"]["teardown"][0]["outcome"], "error");
}

TEST_F (RunExportTest, StatusCodesAreAnObjectWhileTheReportCarriesPairs) {
    seed_leak_run ("run_leak");
    auto [status, report] = vayu::http::routes::run_report_response (*db_, "run_leak");
    ASSERT_EQ (status, 200);
    ASSERT_TRUE (report["statusCodes"].is_array ()) << report["statusCodes"].dump ();
    EXPECT_EQ (report["statusCodes"][0], json::array ({ 200, 5 }));

    auto [envelope, document] = export_ok (json{ { "runId", "run_leak" } });
    EXPECT_EQ (document["report"]["statusCodes"], (json{ { "200", 5 }, { "500", 1 } }));
    EXPECT_EQ (document["report"]["errors"]["byStatusCode"], (json{ { "500", 1 } }));
}

TEST_F (RunExportTest, EnvelopeNamesTheFileAndItsType) {
    seed_leak_run ("run_leak");
    auto [envelope, document] = export_ok (json{ { "runId", "run_leak" } });
    EXPECT_EQ (envelope["fileName"], "Checkout load 2026-10-05 0810.run.json");
    EXPECT_EQ (envelope["mimeType"], "application/json");
    EXPECT_EQ (document["schema"], "vayu.run-report");
    EXPECT_EQ (document["schemaVersion"], 1);
    EXPECT_EQ (document["engineVersion"], vayu::Version::string);
    EXPECT_EQ (document["run"]["reference"],
    "Vayu run \"Checkout load\" (run_leak) - load test, POST /x, "
    "2026-10-05T08:10:00Z, completed");
    EXPECT_TRUE (document["comparison"].is_null ());
}

TEST_F (RunExportTest, TimeSeriesIsAllowlistedAndOptional) {
    seed_leak_run ("run_leak");
    auto [full, document] = export_ok (json{ { "runId", "run_leak" } });
    ASSERT_EQ (document["timeSeries"].size (), 1U);
    const json& tick = document["timeSeries"][0];
    EXPECT_EQ (tick["requests_failed"], 1);
    EXPECT_EQ (tick["status_codes"], (json{ { "200", 5 }, { "500", 1 } }));
    EXPECT_FALSE (tick.contains ("send_rate"));
    EXPECT_FALSE (tick.contains ("timestamp"));

    auto [none, without] =
    export_ok (json{ { "runId", "run_leak" }, { "series", "none" } });
    EXPECT_FALSE (without.contains ("timeSeries"));
}

// #2888: the allowlist copies the key by hand because `pick` carries scalars
// and lists of scalars only.
// Mutation check: drop `copy_status_seconds` from `time_series` and the copied
// and empty cases fail; copy `stored` unfiltered and the malformed case fails.
TEST_F (RunExportTest, StatusSecondsAreCopiedWhenTheStoredTickCarriesThem) {
    const json entries = json::array (
    { { { "second", 0 }, { "span", 1 }, { "counts", { 9, 0, 0, 1, 0 } } },
    { { "second", 1 }, { "span", 3 }, { "counts", { 30, 3, 0, 0, 2 } } } });
    seed_leak_run ("run_seconds", entries);

    auto [envelope, document] = export_ok (json{ { "runId", "run_seconds" } });
    ASSERT_EQ (document["timeSeries"].size (), 1U);
    EXPECT_EQ (document["timeSeries"][0]["status_seconds"], entries);
}

TEST_F (RunExportTest, AnEmptyStatusSecondsIsKeptAsTheSeriesWideSwitch) {
    seed_leak_run ("run_seconds", json::array ());

    auto [envelope, document] = export_ok (json{ { "runId", "run_seconds" } });
    const json& tick          = document["timeSeries"][0];
    ASSERT_TRUE (tick.contains ("status_seconds")) << tick.dump ();
    EXPECT_EQ (tick["status_seconds"], json::array ());
}

TEST_F (RunExportTest, ATickStoredBeforeStatusSecondsExportsWithoutTheKey) {
    seed_leak_run ("run_before");
    auto [envelope, document] = export_ok (json{ { "runId", "run_before" } });
    EXPECT_FALSE (document["timeSeries"][0].contains ("status_seconds"));
}

TEST_F (RunExportTest, AMalformedStatusSecondsEntryIsDroppedAndTheRestKept) {
    const json good = { { "second", 4 }, { "span", 1 }, { "counts", { 1, 2, 3, 4, 5 } } };
    seed_leak_run ("run_seconds",
    json::array ({ "not an entry", 7, nullptr,
    { { "second", -1 }, { "span", 1 }, { "counts", { 1, 0, 0, 0, 0 } } },
    { { "second", 1.5 }, { "span", 1 }, { "counts", { 1, 0, 0, 0, 0 } } },
    { { "second", 0 }, { "span", 0 }, { "counts", { 1, 0, 0, 0, 0 } } },
    { { "second", 0 }, { "span", 1 }, { "counts", { 1, 0, 0, 0 } } },
    { { "second", 0 }, { "span", 1 }, { "counts", { 1, 0, 0, 0, 0, 0 } } },
    { { "second", 0 }, { "span", 1 }, { "counts", { 1, 0, 0, -1, 0 } } },
    { { "second", 0 }, { "span", 1 }, { "counts", { 1, 0, 0, 0.5, 0 } } },
    { { "second", 0 }, { "span", 1 }, { "counts", { "1", 0, 0, 0, 0 } } },
    { { "second", 0 }, { "span", 1 } }, { { "span", 1 }, { "counts", { 1, 0, 0, 0, 0 } } }, good,
    { { "second", 5 }, { "span", 1 }, { "counts", { 0, 0, 0, 0, 0 } }, { "note", "LEAKNOTE" } } }));

    auto [envelope, document] = export_ok (json{ { "runId", "run_seconds" } });
    EXPECT_EQ (document["timeSeries"][0]["status_seconds"],
    json::array (
    { good, { { "second", 5 }, { "span", 1 }, { "counts", { 0, 0, 0, 0, 0 } } } }));
}

TEST_F (RunExportTest, AStatusSecondsThatIsNotAnArrayIsLeftOut) {
    seed_leak_run ("run_seconds", json::object ());
    auto [envelope, document] = export_ok (json{ { "runId", "run_seconds" } });
    EXPECT_FALSE (document["timeSeries"][0].contains ("status_seconds"));
}

TEST_F (RunExportTest, AStoppedRunIsAResult) {
    seed_run ("run_stopped", vayu::RunType::Load, vayu::RunStatus::Stopped);
    auto [envelope, document] = export_ok (json{ { "runId", "run_stopped" } });
    EXPECT_EQ (document["verdict"]["state"], "not_judged");
    EXPECT_EQ (document["verdict"]["stoppedEarly"], true);
}

TEST_F (RunExportTest, RefusesWhatIsNotAFinishedLoadRun) {
    seed_run ("run_load", vayu::RunType::Load, vayu::RunStatus::Completed);
    seed_run ("run_design", vayu::RunType::Design, vayu::RunStatus::Completed);
    seed_run ("run_sequence", vayu::RunType::Scenario, vayu::RunStatus::Completed);
    seed_run ("run_running", vayu::RunType::Load, vayu::RunStatus::Running);
    seed_run ("run_pending", vayu::RunType::Load, vayu::RunStatus::Pending);

    expect_refusal (json{ { "runId", "run_nope" } }, 404, "not_found");
    expect_refusal (json{ { "runId", "run_design" } }, 400, "unsupported_run_type");
    expect_refusal (json{ { "runId", "run_sequence" } }, 400, "unsupported_run_type");
    expect_refusal (json{ { "runId", "run_running" } }, 409, "run_in_progress");
    expect_refusal (json{ { "runId", "run_pending" } }, 409, "run_in_progress");

    expect_refusal (json{ { "runId", "run_load" }, { "baseRunId", "run_nope" } },
    404, "not_found");
    expect_refusal (json{ { "runId", "run_load" }, { "baseRunId", "run_load" } },
    400, "bad_request");
    expect_refusal (json{ { "runId", "run_load" }, { "baseRunId", "run_design" } },
    400, "unsupported_run_type");
    expect_refusal (json{ { "runId", "run_load" }, { "baseRunId", "run_running" } },
    409, "run_in_progress");
}

TEST_F (RunExportTest, ComparesWithAFinishedLoadBase) {
    seed_run ("run_load", vayu::RunType::Load, vayu::RunStatus::Completed,
    json{ { "url", "https://x.test/a" }, { "method", "GET" } },
    json{ { "total_requests", 200 }, { "test_duration", 60.0 },
    { "status_codes", { { "200", 200 } } } });
    seed_run ("run_base", vayu::RunType::Load, vayu::RunStatus::Stopped,
    json{ { "url", "https://x.test/a" }, { "method", "GET" } },
    json{ { "total_requests", 100 }, { "test_duration", 6.0 },
    { "status_codes", { { "200", 90 }, { "503", 10 } } } });
    const json document =
    export_ok (json{ { "runId", "run_load" }, { "baseRunId", "run_base" } }).second;
    const json& comparison = document["comparison"];
    ASSERT_TRUE (comparison.is_object ()) << document.dump (2);
    EXPECT_EQ (comparison["baseRunId"], "run_base");
    EXPECT_EQ (comparison["baseReference"], "Vayu run \"GET /a\" (run_base) - load test, GET /a, 2026-10-05T08:10:00Z, stopped");
    EXPECT_EQ (comparison["differences"], json::parse (R"([{"field":"duration","base":"6 s, stopped","target":"60 s"},
        {"field":"status","base":"Stopped","target":"Completed"}])"));
    ASSERT_EQ (comparison["deltas"].size (), vayu::core::COMPARED_METRICS.size ());
    EXPECT_EQ (comparison["deltas"][9], json::parse (R"({"metric":"summary.totalRequests","base":100,"target":200,
        "delta":100.0,"pctChange":100.0,"direction":"neutral"})"));
    EXPECT_EQ (comparison["statusCodes"],
    json::parse (R"({"200":{"base":90,"target":200},"503":{"base":10,"target":0}})"));
}

// #3828: the comparison carries the mcp failure classes only when both runs
// recorded them; a run stored before the engine counted them is not a run with
// zero failures.
TEST_F (RunExportTest, ComparesFailureClassesOnlyWhenBothRunsRecordedThem) {
    const json request = { { "url", "https://x.test/a" }, { "method", "GET" } };
    const auto summary = [] (const json& classes) {
        json out{ { "total_requests", 100 }, { "test_duration", 6.0 } };
        if (!classes.is_null ()) {
            out["error_classes"] = classes;
        }
        return out;
    };
    seed_run ("run_target", vayu::RunType::Load, vayu::RunStatus::Completed, request,
    summary (json{ { "tool", 7 }, { "protocol", 3 },
    { "protocolCodes", { { "-32602", 3 } } } }));
    seed_run ("run_recorded", vayu::RunType::Load, vayu::RunStatus::Completed,
    request, summary (json{ { "tool", 2 }, { "transport", 1 } }));
    seed_run ("run_clean", vayu::RunType::Load, vayu::RunStatus::Completed,
    request, summary (json::object ()));
    seed_run ("run_legacy", vayu::RunType::Load, vayu::RunStatus::Completed,
    request, summary (json ()));
    const auto classes = [this] (const char* base) {
        return export_ok (json{ { "runId", "run_target" }, { "baseRunId", base } })
        .second["comparison"]["errorClasses"];
    };

    EXPECT_EQ (classes ("run_recorded"), json::parse (R"({"transport":{"base":1,"target":0},"protocol":{"base":0,"target":3},
        "tool":{"base":2,"target":7}})"));
    EXPECT_EQ (classes ("run_clean"),
    json::parse (R"({"protocol":{"base":0,"target":3},"tool":{"base":0,"target":7}})"));
    EXPECT_EQ (classes ("run_legacy"), json::object ());
}

// Two runs that differ only in sendExpectContinue are not the same experiment
// (issue #2516), and an old run with no key reads as "not allowed".
TEST_F (RunExportTest, ComparingRunsThatDifferOnlyInExpectContinueSaysSo) {
    seed_expect_continue_run ("run_allowed", true);
    seed_expect_continue_run ("run_refused", false);
    seed_expect_continue_run ("run_allowed_again", true);
    seed_expect_continue_run ("run_old", json ());

    const auto differences = [this] (const char* run, const char* base) {
        return export_ok (json{ { "runId", run }, { "baseRunId", base } }).second["comparison"]["differences"];
    };
    EXPECT_EQ (differences ("run_allowed", "run_refused"),
    json::parse (R"([{"field":"expect_continue","base":"not allowed","target":"allowed"}])"));
    EXPECT_EQ (differences ("run_refused", "run_allowed"),
    json::parse (R"([{"field":"expect_continue","base":"allowed","target":"not allowed"}])"));
    EXPECT_EQ (differences ("run_allowed", "run_old"),
    json::parse (R"([{"field":"expect_continue","base":"not allowed","target":"allowed"}])"));
    EXPECT_EQ (differences ("run_allowed_again", "run_allowed"), json::array ());
    EXPECT_EQ (differences ("run_refused", "run_old"), json::array ());
}

TEST_F (RunExportTest, TheConfigurationNamesWhetherExpectContinueWasAllowed) {
    seed_expect_continue_run ("run_allowed", true);
    seed_expect_continue_run ("run_refused", false);
    seed_expect_continue_run ("run_old", json ());

    const auto configuration = [this] (const char* run) {
        return export_ok (json{ { "runId", run } }).second["config"]["configuration"];
    };
    EXPECT_EQ (configuration ("run_allowed").at ("expectContinue"), true);
    EXPECT_EQ (configuration ("run_refused").at ("expectContinue"), false);
    EXPECT_FALSE (configuration ("run_old").contains ("expectContinue"));
}

// One file read two ways is two data sets (issue #2540): the export names the
// reading, and a comparison says it differs although the hash agrees.
// Mutation check: drop `dataFileCastNumbers` from `CONFIGURATION_KEYS` and the
// configuration half reds; compare only the hashes in `data_file_difference`
// and the comparison half does.
TEST_F (RunExportTest, ADataFileReadWithNumbersCastIsNamedAndComparesAsADifferentFile) {
    seed_data_file_run ("run_text", false);
    seed_data_file_run ("run_cast", true);

    const auto configuration = [this] (const char* run) {
        return export_ok (json{ { "runId", run } }).second["config"]["configuration"];
    };
    EXPECT_EQ (configuration ("run_cast").value ("dataFileCastNumbers", false), true);
    EXPECT_FALSE (configuration ("run_text").contains ("dataFileCastNumbers"));

    const json differences =
    export_ok (json{ { "runId", "run_cast" }, { "baseRunId", "run_text" } }).second["comparison"]["differences"];
    const json expected =
    json::array ({ json{ { "field", "data_file" }, { "base", "users.csv (aaaaaaaa)" },
    { "target", "users.csv (aaaaaaaa), numbers read as numbers" } } });
    EXPECT_EQ (differences, expected);
}

// A capacity run's own knobs (issue #2925) ride the export, and a load run's
// export has neither. Mutation check: drop "stepDuration" or "sloMs" from
// `CONFIGURATION_KEYS` and the capacity half reds; drop the mode gate in
// `add_capacity_config` and the load half does.
TEST_F (RunExportTest, ACapacityRunsConfigurationNamesItsStepDurationAndSlo) {
    const json summary = { { "total_requests", 10 }, { "test_duration", 60.0 } };
    seed_run ("run_capacity", vayu::RunType::Load, vayu::RunStatus::Completed,
    json{ { "url", "https://x.test/a" }, { "method", "GET" },
    { "mode", "capacity" }, { "stepDuration", "5s" }, { "sloMs", 200 } },
    summary);
    seed_run ("run_ramp", vayu::RunType::Load, vayu::RunStatus::Completed,
    json{ { "url", "https://x.test/a" }, { "method", "GET" },
    { "mode", "ramp_up" }, { "stepDuration", "5s" }, { "sloMs", 200 } },
    summary);

    const auto configuration = [this] (const char* run) {
        return export_ok (json{ { "runId", run } }).second["config"]["configuration"];
    };
    EXPECT_EQ (configuration ("run_capacity").value ("stepDuration", ""), "5s");
    EXPECT_EQ (configuration ("run_capacity").value ("sloMs", 0), 200);
    EXPECT_FALSE (configuration ("run_ramp").contains ("stepDuration"));
    EXPECT_FALSE (configuration ("run_ramp").contains ("sloMs"));
}

// A streaming run's caps and its Retry-After back-off (#4235) ride the export,
// and a comparison names each that differs. Mutation check: drop a key from
// `CONFIGURATION_KEYS` and the configuration half reds; drop `stream_caps` or
// `retry_after_difference` from `DIFFERENCE_RULES` and the comparison half does.
TEST_F (RunExportTest, StreamCapsAndRetryAfterRideTheExportAndCompare) {
    const json summary = { { "total_requests", 10 }, { "test_duration", 60.0 } };
    const auto seed = [&] (const char* id, int64_t duration_ms, bool backoff) {
        json snapshot = { { "url", "https://x.test/chat" }, { "method", "POST" },
            { "mode", "constant_concurrency" }, { "stream", true },
            { "maxStreamDurationMs", duration_ms }, { "maxStreamEvents", 250 } };
        if (backoff) {
            snapshot["retryAfterBackoff"] = true;
            snapshot["retryAfterMaxMs"]   = 30000;
        }
        seed_run (id, vayu::RunType::Load, vayu::RunStatus::Completed, snapshot, summary);
    };
    seed ("run_short", 20000, false);
    seed ("run_long", 60000, true);

    const json configuration =
    export_ok (json{ { "runId", "run_long" } }).second["config"]["configuration"];
    EXPECT_EQ (configuration.value ("maxStreamDurationMs", 0), 60000)
    << configuration.dump ();
    EXPECT_EQ (configuration.value ("maxStreamEvents", 0), 250) << configuration.dump ();
    EXPECT_EQ (configuration.value ("retryAfterBackoff", false), true)
    << configuration.dump ();
    EXPECT_EQ (configuration.value ("retryAfterMaxMs", 0), 30000)
    << configuration.dump ();

    const json differences =
    export_ok (json{ { "runId", "run_long" }, { "baseRunId", "run_short" } }).second["comparison"]["differences"];
    EXPECT_EQ (differences, json::parse (R"([
        {"field":"stream_caps","base":"20 s / 250 events","target":"60 s / 250 events"},
        {"field":"retry_after","base":"not waited out","target":"waited out"}])"));
}

TEST_F (RunExportTest, ABaseRunsCredentialsStayOutOfTheComparison) {
    seed_leak_run ("run_leak");
    seed_run ("run_load", vayu::RunType::Load, vayu::RunStatus::Completed);
    auto [envelope, document] =
    export_ok (json{ { "runId", "run_load" }, { "baseRunId", "run_leak" } });
    const std::string text = envelope["text"].get<std::string> ();
    for (const char* marker : { "LIT", "p@", "LEAKHDR", "LEAKBODY", "LEAKTRACE",
         "LEAKSAMPLE", "LEAKSCHEMA", "LEAKSCRIPT", "LEAKAUTH" }) {
        EXPECT_EQ (text.find (marker), std::string::npos) << marker << " in:\n"
                                                          << text;
    }
    // The base differs in its request, so its URL is shown - cut to its path.
    const json& differences = document["comparison"]["differences"];
    const auto request      = std::ranges::find_if (
    differences, [] (const json& d) { return d.at ("field") == "request"; });
    ASSERT_NE (request, differences.end ()) << differences.dump (2);
    EXPECT_EQ (*request,
    (json{ { "field", "request" }, { "base", "POST https://h/x" },
    { "target", "GET https://x.test/a" } }));
}

TEST_F (RunExportTest, HtmlIsTextHtmlNamedAfterTheRun) {
    seed_leak_run ("run_leak");
    auto [status, envelope] = export_run_report_response (
    *db_, json{ { "runId", "run_leak" }, { "format", "html" } });
    ASSERT_EQ (status, 200) << envelope.dump ();
    EXPECT_EQ (envelope["mimeType"], "text/html");
    EXPECT_EQ (envelope["fileName"], "Checkout load 2026-10-05 0810.run.html");
    EXPECT_EQ (envelope["notes"]["urlCredentialsOmitted"], 2);
    const std::string text = envelope["text"].get<std::string> ();
    EXPECT_TRUE (text.starts_with ("<!DOCTYPE html>")) << text;
    EXPECT_NE (text.find ("<h1>Checkout load</h1>"), std::string::npos) << text;
}

TEST_F (RunExportTest, HtmlDrawsTheSeriesWhateverTheRequestSaidAboutIt) {
    seed_leak_run ("run_leak");
    for (const json& series : { json ("full"), json ("none"), json () }) {
        json body = { { "runId", "run_leak" }, { "format", "html" } };
        if (!series.is_null ()) {
            body["series"] = series;
        }
        auto [status, envelope] = export_run_report_response (*db_, body);
        ASSERT_EQ (status, 200) << envelope.dump ();
        EXPECT_NE (envelope["text"].get<std::string> ().find ("<svg"), std::string::npos)
        << body.dump ();
    }
    // The other formats still honour it.
    auto [status, envelope] = export_run_report_response (
    *db_, json{ { "runId", "run_leak" }, { "series", "none" } });
    ASSERT_EQ (status, 200) << envelope.dump ();
    EXPECT_EQ (
    json::parse (envelope["text"].get<std::string> ()).contains ("timeSeries"), false);
}

TEST_F (RunExportTest, MarkdownIsTextMarkdownNamedAfterTheRun) {
    seed_leak_run ("run_leak");
    auto [status, envelope] = export_run_report_response (
    *db_, json{ { "runId", "run_leak" }, { "format", "markdown" } });
    ASSERT_EQ (status, 200) << envelope.dump ();
    EXPECT_EQ (envelope["mimeType"], "text/markdown");
    EXPECT_EQ (envelope["fileName"], "Checkout load 2026-10-05 0810.run.md");
    EXPECT_EQ (envelope["notes"]["urlCredentialsOmitted"], 2);
    const std::string text = envelope["text"].get<std::string> ();
    EXPECT_TRUE (text.starts_with ("# Checkout load\n")) << text;
    EXPECT_NE (text.find ("| Error rate "), std::string::npos) << text;
}

// #2905, #2938: a run whose summary is partial, or missing, says so in all three
// formats and carries no latency; a completed run says neither. Mutation check:
// drop "partial" and "summaryMissing" from SUMMARY_KEYS and the JSON and the two
// text formats fail; restore the old notice text and the notice assertions do.
TEST_F (RunExportTest, AReconciledRunSaysSoInEveryFormat) {
    struct Case {
        std::string id;
        vayu::RunStatus status;
        json summary;
        /// The summary flag the document carries, and the text both renderers
        /// open with for it; both empty for a run that carries none.
        std::string flag;
        std::string notice;
    };
    const std::array<Case, 3> cases = { {
    { "run_partial", vayu::RunStatus::Failed,
    json{ { "partial", true }, { "total_requests", 40 }, { "test_duration", 4.0 } },
    "partial", "Partial run:" },
    { "run_missing", vayu::RunStatus::Failed, json (), "summaryMissing", "No summary was recorded" },
    { "run_whole", vayu::RunStatus::Completed,
    json{ { "total_requests", 10 }, { "test_duration", 60.0 } }, "", "" },
    } };
    for (const Case& c : cases) {
        seed_run (c.id, vayu::RunType::Load, c.status,
        json{ { "url", "https://x.test/a" }, { "method", "GET" } }, c.summary);
        const json report = export_ok (json{ { "runId", c.id } }).second["report"];
        const json& summary = report["summary"];
        for (const std::string key : { "partial", "summaryMissing" }) {
            EXPECT_EQ (summary.contains (key), key == c.flag) << c.id << " " << key;
        }
        // #2938: a flagged run has no latency section, a whole one keeps it.
        EXPECT_EQ (report.contains ("latency"), c.flag.empty ()) << c.id;
        for (const char* format : { "markdown", "html" }) {
            const auto [status, envelope] = export_run_report_response (
            *db_, json{ { "runId", c.id }, { "format", format } });
            ASSERT_EQ (status, 200) << envelope.dump ();
            const std::string text = envelope["text"].get<std::string> ();
            const bool says_so =
            !c.notice.empty () && text.find (c.notice) != std::string::npos;
            EXPECT_EQ (says_so, !c.notice.empty ()) << c.id << " " << format;
            EXPECT_EQ (text.find ("Partial run:") != std::string::npos, c.flag == "partial")
            << c.id << " " << format;
            // #2938: the notice says the latency is absent, not that it is 0.
            EXPECT_EQ (text.find ("latency was not recorded") != std::string::npos,
            !c.flag.empty ())
            << c.id << " " << format;
            EXPECT_EQ (text.find ("is 0"), std::string::npos) << c.id << " " << format;
            if (std::string_view (format) == "html") {
                EXPECT_EQ (
                text.find ("<tr><th scope=\"row\">p99</th><td>-</td>") != std::string::npos,
                !c.flag.empty ())
                << c.id;
            }
        }
    }
}

TEST_F (RunExportTest, NoMarkerFromTheLeakFixtureReachesTheMarkdown) {
    seed_leak_run ("run_leak");
    seed_run ("run_load", vayu::RunType::Load, vayu::RunStatus::Completed);
    // The leak run is exported itself, and again as the base of a comparison.
    for (const json& body : { json{ { "runId", "run_leak" }, { "format", "markdown" } },
         json{ { "runId", "run_load" }, { "baseRunId", "run_leak" }, { "format", "markdown" } } }) {
        auto [status, envelope] = export_run_report_response (*db_, body);
        ASSERT_EQ (status, 200) << envelope.dump ();
        const std::string text = envelope["text"].get<std::string> ();
        ASSERT_FALSE (text.empty ());
        for (const char* marker : { "LIT", "p@", "LEAKHDR", "LEAKBODY",
             "LEAKTRACE", "LEAKSAMPLE", "LEAKSCHEMA", "LEAKSCRIPT", "LEAKAUTH",
             "LEAKTHROWN", "LEAKCONSOLE", "LEAKREPLAY", "LEAKSTEPREPLAY" }) {
            EXPECT_EQ (text.find (marker), std::string::npos) << marker << " in:\n"
                                                              << text;
        }
    }
}

TEST_F (RunExportTest, NoMarkerFromTheLeakFixtureReachesTheHtml) {
    seed_leak_run ("run_leak");
    seed_run ("run_load", vayu::RunType::Load, vayu::RunStatus::Completed);
    // The leak run is exported itself, and again as the base of a comparison.
    for (const json& body : { json{ { "runId", "run_leak" }, { "format", "html" } },
         json{ { "runId", "run_load" }, { "baseRunId", "run_leak" }, { "format", "html" } } }) {
        auto [status, envelope] = export_run_report_response (*db_, body);
        ASSERT_EQ (status, 200) << envelope.dump ();
        const std::string text = envelope["text"].get<std::string> ();
        ASSERT_FALSE (text.empty ());
        for (const char* marker : { "LIT", "p@", "LEAKHDR", "LEAKBODY",
             "LEAKTRACE", "LEAKSAMPLE", "LEAKSCHEMA", "LEAKSCRIPT", "LEAKAUTH",
             "LEAKTHROWN", "LEAKCONSOLE", "LEAKREPLAY", "LEAKSTEPREPLAY" }) {
            EXPECT_EQ (text.find (marker), std::string::npos) << marker << " in:\n"
                                                              << text;
        }
    }
}

TEST_F (RunExportTest, RefusesAMalformedBody) {
    seed_run ("run_load", vayu::RunType::Load, vayu::RunStatus::Completed);
    expect_refusal (json::array (), 400, "bad_request");
    expect_refusal (json::object (), 400, "bad_request");
    expect_refusal (json{ { "runId", "" } }, 400, "bad_request");
    expect_refusal (json{ { "runId", "run_load" }, { "format", "pdf" } }, 400, "bad_request");
    expect_refusal (json{ { "runId", "run_load" }, { "format", 1 } }, 400, "bad_request");
    expect_refusal (json{ { "runId", "run_load" }, { "series", "some" } }, 400, "bad_request");
    expect_refusal (json{ { "runId", "run_load" }, { "baseRunId", 7 } }, 400, "bad_request");
}

// --- the builder, without a database -----------------------------------------

/// @p sections are merged into the report as they stand (a top-level
/// `assertions` block, `elements`, `scenario`, ...); null adds none.
RunExportRun judged_run (const std::string& status,
const json& thresholds,
double error_rate,
const json& sections = json ()) {
    RunExportRun run;
    run.id     = "run_v";
    run.status = status;
    run.report =
    json{ { "summary", { { "totalRequests", 10 }, { "errorRate", error_rate } } } };
    if (!thresholds.is_null ()) {
        run.report["thresholdValidation"] = thresholds;
    }
    if (sections.is_object ()) {
        run.report.update (sections);
    }
    return run;
}

json verdict_of (const RunExportRun& run) {
    RunExportInput input;
    input.run = run;
    vayu::core::RunExportNotes notes;
    const auto document = vayu::core::build_run_export_document (input, notes);
    return json::parse (document.at ("verdict").dump ());
}

TEST (RunExportBuilder, VerdictFollowsTheBudgetsAndTheStatus) {
    const json met = { { "checks", json::array ({ { { "metric", "latencyP99Ms" } } }) },
        { "passed", 1 }, { "failed", 0 }, { "verdict", "passed" } };
    const json missed = { { "checks", json::array ({ { { "metric", "latencyP99Ms" } } }) },
        { "passed", 0 }, { "failed", 1 }, { "verdict", "failed" } };
    struct Case {
        std::string status;
        json thresholds;
        double error_rate;
        std::string state;
        std::string reason;
    };
    const auto cases = std::to_array<Case> ({
    { "stopped", missed, 0.0, "not_judged", "stopped" },
    { "failed", json (), 0.0, "failed", "run_failed" },
    { "failed", missed, 0.0, "failed", "budgets_missed" },
    { "completed", missed, 0.0, "failed", "budgets_missed" },
    { "completed", met, 0.0, "passed", "budgets_met" },
    { "completed", met, 2.5, "not_judged", "budgets_met_with_errors" },
    { "completed", json (), 0.0, "not_judged", "no_budgets" },
    });
    for (const Case& c : cases) {
        const json verdict =
        verdict_of (judged_run (c.status, c.thresholds, c.error_rate));
        EXPECT_EQ (verdict["state"], c.state) << c.status << " " << c.reason;
        EXPECT_EQ (verdict["reason"], c.reason) << c.status;
        EXPECT_EQ (verdict["stoppedEarly"], c.status == "stopped");
    }
}

/// The report's `assertions` block (#3537) with @p exact and @p sampled failed
/// assertions, @p errored element executions and @p teardown_failed teardowns.
json assertion_block (int exact, int sampled, int errored, int teardown_failed) {
    return { { "assertions",
    { { "exact", { { "passed", 10 }, { "failed", exact } } },
    { "sampled", { { "passed", 10 }, { "failed", sampled } } },
    { "errored", errored }, { "teardownFailed", teardown_failed } } } };
}

/// Any failed check of the `assertions` block keeps met budgets from reading
/// `passed`, as `judgeRun` does (#2820, #3458, #3537), for a single-request run
/// as for a scenario. Mutation check: read only `scenario.assertions.failed` in
/// `verdict_section` (the reader before #3537) and the four single-request rows
/// answer `passed`/`budgets_met`.
TEST (RunExportBuilder, FailedAssertionsKeepMetBudgetsFromPassing) {
    const json met = { { "checks", json::array ({ { { "metric", "latencyP99Ms" } } }) },
        { "passed", 1 }, { "failed", 0 }, { "verdict", "passed" } };
    json scenario_failed        = assertion_block (68, 0, 0, 0);
    scenario_failed["scenario"] = { { "assertions",
    { { "passed", 8352 }, { "failed", 68 } } } };
    json inline_failed          = assertion_block (150, 0, 0, 0);
    inline_failed["elements"]   = json::array ({ { { "kind", "script.post" },
    { "passed", 0 }, { "failed", 150 }, { "error", 0 }, { "deferred", 0 } } });
    json replay_failed          = assertion_block (0, 4, 0, 0);
    replay_failed["testValidation"] = { { "samplesTested", 4 },
        { "testsPassed", 0 }, { "testsFailed", 4 } };
    json script_errored             = assertion_block (0, 0, 997, 0);
    script_errored["elements"]   = json::array ({ { { "kind", "script.post" },
    { "passed", 0 }, { "failed", 0 }, { "error", 997 }, { "deferred", 0 } } });
    json teardown_failed         = assertion_block (0, 0, 0, 1);
    teardown_failed["lifecycle"] = { { "teardown",
    json::array ({ { { "kind", "script.teardown" }, { "outcome", "failed" } } }) } };
    struct Case {
        std::string status;
        json thresholds;
        double error_rate;
        json sections;
        std::string state;
        std::string reason;
    };
    const auto cases = std::to_array<Case> ({
    { "completed", met, 0.0, scenario_failed, "not_judged", "budgets_met_with_assertion_failures" },
    { "completed", met, 0.0, inline_failed, "not_judged", "budgets_met_with_assertion_failures" },
    { "completed", met, 0.0, replay_failed, "not_judged", "budgets_met_with_assertion_failures" },
    { "completed", met, 0.0, script_errored, "not_judged", "budgets_met_with_element_errors" },
    { "completed", met, 0.0, teardown_failed, "not_judged", "budgets_met_with_teardown_failures" },
    { "completed", met, 0.4, scenario_failed, "not_judged", "budgets_met_with_errors" },
    { "completed", met, 0.0, assertion_block (0, 0, 0, 0), "passed", "budgets_met" },
    { "completed", met, 0.0, json (), "passed", "budgets_met" },
    { "completed", met, 0.0, json{ { "assertions", json::object () } }, "passed", "budgets_met" },
    { "completed", json (), 0.0, inline_failed, "not_judged", "no_budgets" },
    { "stopped", met, 0.0, inline_failed, "not_judged", "stopped" },
    });
    for (const Case& c : cases) {
        const json verdict =
        verdict_of (judged_run (c.status, c.thresholds, c.error_rate, c.sections));
        EXPECT_EQ (verdict["state"], c.state) << c.reason << " " << c.sections;
        EXPECT_EQ (verdict["reason"], c.reason) << c.sections;
    }
}

/// A missed MCP error-class budget (#3830) fails the verdict, which names it in
/// words and units as the app's `THRESHOLD_METRICS` does. Mutation check: drop
/// the class rows from `BUDGET_METRICS` and the detail reads the raw keys.
TEST (RunExportBuilder, AMissedErrorClassBudgetFailsTheVerdictInItsOwnWords) {
    const json missed = {
        { "checks",
        json::array ({ { { "metric", "maxToolErrors" }, { "limit", 5 },
                       { "actual", 20.0 }, { "passed", false }, { "evaluated", true } },
        { { "metric", "maxTransportErrorRatePct" }, { "limit", 1 },
        { "actual", 2.5 }, { "passed", false }, { "evaluated", true } } }) },
        { "passed", 0 }, { "failed", 2 }
    };
    RunExportInput input;
    input.run = judged_run ("completed", missed, 0.0);
    vayu::core::RunExportNotes notes;
    const auto document = vayu::core::build_run_export_document (input, notes);
    EXPECT_EQ (document.at ("verdict").at ("state"), "failed");
    EXPECT_EQ (document.at ("verdict").at ("reason"), "budgets_missed");
    const std::string detail =
    vayu::core::build_run_report_view (document).verdict.detail.flat ();
    EXPECT_NE (detail.find ("tool errors <= 5 missed (20)"), std::string::npos) << detail;
    EXPECT_NE (detail.find ("transport error rate <= 1.0% missed (2.5%)"), std::string::npos)
    << detail;
}

/// A missed stream errors budget (#4077) names itself as a count, with no
/// unit. Mutation check: drop its row from `BUDGET_METRICS` and the detail
/// reads the raw key.
TEST (RunExportBuilder, AMissedStreamErrorsBudgetFailsTheVerdictInItsOwnWords) {
    const json missed = {
        { "checks",
        json::array ({ { { "metric", "streamErroredStreamsMax" }, { "limit", 0 },
        { "actual", 6.0 }, { "passed", false }, { "evaluated", true } } }) },
        { "passed", 0 }, { "failed", 1 }
    };
    RunExportInput input;
    input.run = judged_run ("completed", missed, 0.0);
    vayu::core::RunExportNotes notes;
    const auto document = vayu::core::build_run_export_document (input, notes);
    EXPECT_EQ (document.at ("verdict").at ("state"), "failed");
    const std::string detail =
    vayu::core::build_run_report_view (document).verdict.detail.flat ();
    EXPECT_NE (detail.find ("stream errors <= 0 missed (6)"), std::string::npos) << detail;
}

/// The stream section's error rows (#4077) are there only when the document
/// carries the counts. Mutation check: drop the `erroredStreams` branch in
/// `stream_totals_table` and the first expectation fails; make it
/// unconditional and the last does.
TEST (RunExportBuilder, AStreamSectionNamesItsErroredStreamsOnlyWhenThereWereAny) {
    nlohmann::ordered_json document =
    vayu::tests::read_document ("stream-load");
    const std::string clean = vayu::core::render_run_export_markdown (document);
    document["report"]["stream"]["erroredStreams"] = 6;
    document["report"]["stream"]["errorEvents"]    = 9;
    const std::string errored = vayu::core::render_run_export_markdown (document);
    EXPECT_NE (errored.find ("| Streams with an error event | 6 "), std::string::npos)
    << errored;
    EXPECT_NE (errored.find ("| Error events                | 9 "), std::string::npos)
    << errored;
    EXPECT_EQ (clean.find ("error event"), std::string::npos) << clean;
}

/// A warning's `hint` reaches the report text between its message and its code,
/// so an export keeps the advice the engine split out of `message` (#4022).
/// Mutation check: drop "hint" from WARNING_KEYS, or the `hint` read in
/// `warning_line` (`run_export_view.cpp`), and this fails.
TEST (RunExportBuilder, AWarningsHintReachesTheReportTextBeforeItsCode) {
    const json warnings = json::array ({ { { "code", "rate_limited_dominant" },
    { "message", "3 of 4 responses were 429 Too Many Requests." },
    { "hint", "Set retryAfterBackoff to wait out Retry-After." },
    { "backoffApplies", true }, { "count", 3 } } });
    RunExportInput input;
    input.run = judged_run ("completed", json (), 0.0, { { "warnings", warnings } });
    vayu::core::RunExportNotes notes;
    const auto document = vayu::core::build_run_export_document (input, notes);
    const auto view     = vayu::core::build_run_report_view (document);
    ASSERT_EQ (view.warnings.size (), 1u);
    EXPECT_EQ (view.warnings.front ().flat (),
    "3 of 4 responses were 429 Too Many Requests. "
    "Set retryAfterBackoff to wait out Retry-After. (rate_limited_dominant)");
}

/// The export carries the report's `assertions` block member by member, and
/// only what the report holds (#3537).
TEST (RunExportBuilder, CarriesTheAssertionBlock) {
    RunExportRun run =
    judged_run ("completed", json (), 0.0, assertion_block (1, 2, 3, 4));
    run.report["assertions"]["exact"]["unlisted"] = "dropped";
    RunExportInput input;
    input.run = run;
    vayu::core::RunExportNotes notes;
    const json report = json::parse (
    vayu::core::build_run_export_document (input, notes).at ("report").dump ());
    EXPECT_EQ (report.value ("assertions", json ()),
    (json{ { "exact", { { "passed", 10 }, { "failed", 1 } } },
    { "sampled", { { "passed", 10 }, { "failed", 2 } } }, { "errored", 3 },
    { "teardownFailed", 4 } }));

    input.run.report["assertions"] = { { "exact", { { "passed", 1 }, { "failed", 0 } } } };
    const json derived = json::parse (
    vayu::core::build_run_export_document (input, notes).at ("report").dump ());
    EXPECT_EQ (derived.value ("assertions", json ()),
    (json{ { "exact", { { "passed", 1 }, { "failed", 0 } } } }));
}

TEST (RunExportBuilder, ReferenceAndFileNameFollowTheAppsRules) {
    RunExportInput input;
    input.run.id         = "run_r";
    input.run.status     = "completed";
    input.run.start_time = START_MS;
    input.run.config_snapshot = json{ { "url", "https://{{host}}/v1/orders?token=abc#f" },
        { "method", "GET" }, { "requestName", "New Request" } };
    auto outcome =
    vayu::core::export_run_report (input, vayu::core::RUN_EXPORT_FORMATS.front ());
    json document = json::parse (outcome.text);
    EXPECT_EQ (document["run"]["reference"],
    "Vayu run \"GET /v1/orders\" (run_r) - load test, GET /v1/orders, "
    "2026-10-05T08:10:00Z, completed");
    EXPECT_EQ (outcome.file_name, "GET _v1_orders 2026-10-05 0810.run.json");

    input.run.config_snapshot = json{ { "requestName", "say \"hi\"\r\nnow: a/b" },
        { "scenario", { { "collectionId", "col_1" } } } };
    input.run.collection_name = "Checkout";
    outcome =
    vayu::core::export_run_report (input, vayu::core::RUN_EXPORT_FORMATS.front ());
    document = json::parse (outcome.text);
    EXPECT_EQ (document["run"]["reference"],
    "Vayu run \"say \\\"hi\\\" now: a/b\" (run_r) - load test, collection "
    "\"Checkout\", "
    "2026-10-05T08:10:00Z, completed");
    EXPECT_EQ (outcome.file_name, "say _hi___now_ a_b 2026-10-05 0810.run.json");
}

TEST (RunExportBuilder, CarriesOnlyWhatItNames) {
    RunExportInput input;
    input.run.id = "run_a";
    input.run.report =
    json{ { "summary", { { "totalRequests", 1 }, { "futureField", 1 } } },
        { "futureSection", { { "secret", "LEAKNEW" } } },
        { "latency", { { "p50", { { "nested", "LEAKNESTED" } } }, { "p99", 2.0 } } },
        { "metadata", { { "requestUrl", "https://h/?token=LEAKMETA" } } } };
    vayu::core::RunExportNotes notes;
    const std::string text =
    vayu::core::build_run_export_document (input, notes).dump ();
    for (const char* marker :
    { "futureField", "futureSection", "LEAKNEW", "LEAKNESTED", "LEAKMETA" }) {
        EXPECT_EQ (text.find (marker), std::string::npos) << marker << " in:\n"
                                                          << text;
    }
    EXPECT_NE (text.find ("\"p99\":2.0"), std::string::npos) << text;
}

// --- the comparison against the app's ---------------------------------------

/// `engine/tests/fixtures/run-compare-conformance.json`, shared with the app's
/// `compare.conformance.test.ts`, which replays it through both of the app's
/// `compareReports`: a case added there fails whichever side answers it
/// differently.
json load_compare_fixture () {
    const auto path = std::filesystem::path (VAYU_ENGINE_SOURCE_DIR) / "tests" /
    "fixtures" / "run-compare-conformance.json";
    std::ifstream in (path);
    if (!in.good ()) {
        ADD_FAILURE () << "fixture missing: " << path;
        return json::object ();
    }
    return json::parse (in);
}

/// What the engine writes for `compareReports`' @p expected: the three metric
/// groups as one `deltas[]`, and `comparability` as `{field, base, target}`;
/// `errorClasses`, `stream` and `customMetrics` are written as they stand.
json engine_shape (const json& expected) {
    json deltas = json::array ();
    for (const char* group : { "latency", "throughput", "reliability" }) {
        for (const json& metric : expected.at (group)) {
            deltas.push_back (metric);
        }
    }
    json differences = json::array ();
    for (const json& warning : expected.at ("comparability")) {
        differences.push_back ({ { "field", warning.at ("code") },
        { "base", warning.at ("base") }, { "target", warning.at ("target") } });
    }
    return { { "differences", differences }, { "deltas", deltas },
        { "statusCodes", expected.at ("statusCodes") },
        { "errorClasses", expected.at ("errorClasses") },
        { "stream", expected.at ("stream") },
        { "customMetrics", expected.at ("customMetrics") } };
}

TEST (RunCompareConformance, EveryCaseDiffsAsTheAppDiffsIt) {
    const json fixture = load_compare_fixture ();
    ASSERT_TRUE (fixture.contains ("cases"));
    ASSERT_FALSE (fixture.at ("cases").empty ());
    for (const json& c : fixture.at ("cases")) {
        const json got =
        json (vayu::core::compare_run_reports (c.at ("base"), c.at ("target")));
        EXPECT_EQ (got, engine_shape (c.at ("expected")))
        << c.at ("name").get<std::string> () << "\n"
        << got.dump (2);
    }
}

// --- the verdict against the app's -------------------------------------------

/// `engine/tests/fixtures/run-verdict-conformance.json` (#3537), shared with
/// the app's `run-outcome.test.ts`, which replays it through `reportOutcome`.
json load_verdict_fixture () {
    const auto path = std::filesystem::path (VAYU_ENGINE_SOURCE_DIR) / "tests" /
    "fixtures" / "run-verdict-conformance.json";
    std::ifstream in (path);
    if (!in.good ()) {
        ADD_FAILURE () << "fixture missing: " << path;
        return json::object ();
    }
    return json::parse (in);
}

/// Whether @p detail holds every one of @p names, in order.
bool names_in_order (const std::string& detail, const json& names) {
    std::size_t from = 0;
    for (const json& name : names) {
        const std::size_t at = detail.find (name.get<std::string> (), from);
        if (at == std::string::npos) {
            return false;
        }
        from = at + name.get_ref<const std::string&> ().size ();
    }
    return true;
}

/// Mutation check: change one reason `failed_check_reason` answers in
/// `run_export.cpp`, or one phrase in `run_export_view.cpp`, and the cases
/// that reach it fail.
TEST (RunVerdictConformance, EveryCaseJudgesAsTheAppJudgesIt) {
    const json fixture = load_verdict_fixture ();
    ASSERT_TRUE (fixture.contains ("cases"));
    ASSERT_FALSE (fixture.at ("cases").empty ());
    for (const json& c : fixture.at ("cases")) {
        const std::string name = c.at ("name").get<std::string> ();
        const json& expected   = c.at ("expected");
        RunExportInput input;
        input.run.id = "run_conformance";
        input.run.status =
        c.at ("report").at ("metadata").at ("status").get<std::string> ();
        input.run.report = c.at ("report");
        vayu::core::RunExportNotes notes;
        const auto document = vayu::core::build_run_export_document (input, notes);
        const json verdict = json::parse (document.at ("verdict").dump ());
        EXPECT_EQ (verdict.at ("state"), expected.at ("state")) << name;
        EXPECT_EQ (verdict.at ("reason"), expected.at ("reason")) << name;

        const std::string detail =
        vayu::core::build_run_report_view (document).verdict.detail.flat ();
        const json names = expected.value ("names", json::array ());
        EXPECT_TRUE (names_in_order (detail, names)) << name << "\n" << detail;
        if (names.empty ()) {
            for (const char* phrase : { "assertion failed", "assertions failed",
                 "elements errored", "element errored", "teardown script" }) {
                EXPECT_EQ (detail.find (phrase), std::string::npos) << name << "\n"
                                                                    << detail;
            }
        }
    }
}

} // namespace
