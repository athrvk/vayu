/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @file tests/run_export_budget_figures_test.cpp
 * @brief How a budget row prints its limit and its measured value in the
 *        Markdown report (#4241): the limit as declared, the measured value
 *        to a precision that tells it from the limit.
 *
 * The rows are `tests/fixtures/run-export-budget-figures.json`, the table the
 * app's budgets card is held to.
 */

#include <gtest/gtest.h>

#include <array>
#include <string>
#include <string_view>

#include <nlohmann/json.hpp>

#include "run_export_fixtures.hpp"
#include "vayu/core/run_export_markdown.hpp"

namespace {

using nlohmann::json;
using nlohmann::ordered_json;
using vayu::core::render_run_export_markdown;
using vayu::tests::fixtures_dir;
using vayu::tests::read_bytes;
using vayu::tests::read_document;

/// What a budget metric prints around its digits.
struct MetricWords {
    std::string_view name;
    std::string_view unit;
    bool floor;
};

MetricWords words_of (std::string_view metric) {
    if (metric == "latencyP95Ms") {
        return { "p95", " ms", false };
    }
    if (metric == "maxErrorRatePct") {
        return { "error rate", "%", false };
    }
    if (metric == "minThroughputRps") {
        return { "throughput", " req/s", true };
    }
    ADD_FAILURE () << "no words for " << metric;
    return { "", "", false };
}

/// The errors-and-budget-failed document with its one budget replaced by a
/// check of @p metric, so the verdict line and the Budget cell speak of nothing else.
ordered_json
document_with_check (std::string_view metric, double limit, double actual, bool passed) {
    ordered_json document = read_document ("errors-and-budget-failed");
    auto& thresholds      = document["report"]["thresholdValidation"];
    thresholds["checks"] =
    ordered_json::array ({ { { "metric", metric }, { "limit", limit },
    { "actual", actual }, { "passed", passed }, { "evaluated", true } } });
    thresholds["passed"]          = passed ? 1 : 0;
    thresholds["failed"]          = passed ? 0 : 1;
    thresholds["verdict"]         = passed ? "passed" : "failed";
    document["verdict"]["state"]  = passed ? "passed" : "failed";
    document["verdict"]["reason"] = passed ? "budgets_met" : "budgets_missed";
    return document;
}

bool is_met (const json& row) {
    const double limit  = row.at ("limit").get<double> ();
    const double actual = row.at ("actual").get<double> ();
    return words_of (row.at ("metric").get<std::string> ()).floor ? actual >= limit :
                                                                    actual <= limit;
}

TEST (RunExportBudgetFiguresTest, EveryRowPrintsItsLimitAsDeclaredAndItsMeasuredValueApart) {
    const json fixture =
    json::parse (read_bytes (fixtures_dir () / "run-export-budget-figures.json"));
    const json& rows = fixture.at ("rows");
    ASSERT_TRUE (rows.is_array ());
    ASSERT_GT (rows.size (), 10U);
    bool saw_met    = false;
    bool saw_missed = false;
    for (const json& row : rows) {
        const auto metric       = row.at ("metric").get<std::string> ();
        const MetricWords words = words_of (metric);
        const bool met          = is_met (row);
        saw_met                 = saw_met || met;
        saw_missed              = saw_missed || !met;
        const std::string limit = (words.floor ? ">= " : "<= ") +
        row.at ("expectedLimit").get<std::string> () + std::string (words.unit);
        const std::string text = render_run_export_markdown (document_with_check (metric,
        row.at ("limit").get<double> (), row.at ("actual").get<double> (), met));
        const std::string context = row.dump () + "\n" + text;
        EXPECT_NE (text.find (limit + " - " + (met ? "met" : "missed")), std::string::npos)
        << context;
        if (met) {
            continue;
        }
        EXPECT_NE (text.find (std::string (words.name) + " " + limit +
                   " missed (" + row.at ("expectedActual").get<std::string> () +
                   std::string (words.unit) + ")"),
        std::string::npos)
        << context;
    }
    EXPECT_TRUE (saw_met);
    EXPECT_TRUE (saw_missed);
}

/// The four budgets the issue names, as the verdict line and the Budget cell print them.
TEST (RunExportBudgetFiguresTest, ANearMissNamesTheDifferenceAndNoLimitPrintsAFloor) {
    struct Case {
        std::string_view metric;
        double limit;
        double actual;
        std::string_view verdict;
        std::string_view cell;
    };
    const std::array<Case, 4> cases = { {
    { "latencyP95Ms", 200, 200.3, "p95 <= 200 ms missed (200.3 ms)", "<= 200 ms - missed" },
    { "maxErrorRatePct", 0.05, 0.07, "error rate <= 0.05% missed (0.07%)", "<= 0.05% - missed" },
    { "maxErrorRatePct", 0.01, 0.02, "error rate <= 0.01% missed (0.02%)", "<= 0.01% - missed" },
    { "maxErrorRatePct", 0.04, 0.03, "", "<= 0.04% - met" },
    } };
    for (const Case& test : cases) {
        const bool met         = test.verdict.empty ();
        const std::string text = render_run_export_markdown (
        document_with_check (test.metric, test.limit, test.actual, met));
        EXPECT_NE (text.find (test.cell), std::string::npos) << text;
        if (!met) {
            EXPECT_NE (text.find ("**Failed** - " + std::string (test.verdict)),
            std::string::npos)
            << text;
        }
        EXPECT_EQ (text.find ("<= <"), std::string::npos) << text;
    }
}

} // namespace
