/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @file tests/threshold_eval_test.cpp
 * @brief The pure core behind a run's pass/fail budgets.
 *
 * Two properties carry the feature. The verdict must be computed from the same
 * numbers the summary stores - a report that prints `p99: 47` beside a failed
 * p99 budget of 50 is worse than no verdict at all - and a run that declared no
 * budget must produce no section, because "not judged" and "judged and passed
 * nothing" are different answers and only absence can say the first.
 *
 * The error rate is the case worth reading twice: the collector's transport
 * counter (`total_errors()`) sees no HTTP 500 at all, so a run of nothing but
 * 500s scores 0% by it. The verdict counts every non-2xx/3xx status, the one
 * definition every surface reports (`vayu::count_status_failures`, #2124).
 */

#include <gtest/gtest.h>
#include <nlohmann/json.hpp>

#include <array>
#include <cstddef>
#include <optional>
#include <string>
#include <unordered_map>

#include "optional_assert.hpp"
#include "vayu/core/metrics_collector.hpp"
#include "vayu/core/run_manager.hpp"
#include "vayu/core/threshold_eval.hpp"

namespace {

using vayu::core::AssertionPopulations;
using vayu::core::build_threshold_outcome_payload;
using vayu::core::evaluate_thresholds;
using vayu::core::RunSummaryInputs;
using vayu::core::ThresholdOutcome;
using vayu::core::thresholds_fail_run;
using vayu::core::validate_thresholds;

/// A run that completed 1000 requests: 990 OK, 8 server errors, 2 transport
/// failures (status 0). p50/p95/p99 = 10/40/47 ms at 500 rps - so the error
/// rate is 1%, not the 0.2% the collector's transport counter alone would give.
RunSummaryInputs measured_run () {
    RunSummaryInputs inputs;
    inputs.total_requests = 1000;
    inputs.throughput     = 500.0;
    inputs.status_codes   = { { 200, 990 }, { 500, 8 }, { 0, 2 } };
    inputs.latency.count  = 1000;
    inputs.latency.p50    = 10.0;
    inputs.latency.p95    = 40.0;
    inputs.latency.p99    = 47.0;
    return inputs;
}

nlohmann::json config_with (const nlohmann::json& thresholds) {
    return nlohmann::json{ { "url", "http://localhost/" }, { "thresholds", thresholds } };
}

/// The one check in an outcome that declared exactly one budget. By value
/// rather than by reference, so an outcome that never arrived is a named
/// failure and a default check rather than a read of an empty optional.
vayu::core::ThresholdCheck only_check (const std::optional<ThresholdOutcome>& outcome) {
    if (!outcome.has_value ()) {
        ADD_FAILURE () << "the evaluation reported no outcome at all";
        return {};
    }
    EXPECT_EQ (outcome->checks.size (), 1u);
    return outcome->checks.at (0);
}

/// The label `threshold_eval.cpp`'s own metrics table shows for each of its
/// fixed keys, mirrored here so a rejection's wording can be asserted without
/// a second copy of the engine's own table - drift between the two shows up
/// as a test failure rather than silently.
const std::unordered_map<std::string, std::string>& metric_labels () {
    static const std::unordered_map<std::string, std::string> labels{
        { "latencyP50Ms", "p50 latency" },
        { "latencyP95Ms", "p95 latency" },
        { "latencyP99Ms", "p99 latency" },
        { "maxErrorRatePct", "Error rate" },
        { "minThroughputRps", "Throughput" },
        { "maxAssertionFailureRatePct", "Assertion failure rate" },
        { "streamTimeToFirstEventP95Ms", "Time to first event p95" },
        { "streamTimeToFirstMatchP95Ms", "Time to first match p95" },
        { "streamEventsPerSecondMin", "Events per second" },
        { "streamErroredStreamsMax", "Stream errors" },
        { "maxToolErrors", "Tool errors" },
        { "maxProtocolErrors", "Protocol errors" },
        { "maxTransportErrors", "Transport errors" },
        { "maxToolErrorRatePct", "Tool error rate" },
        { "maxProtocolErrorRatePct", "Protocol error rate" },
        { "maxTransportErrorRatePct", "Transport error rate" },
    };
    return labels;
}

/// Assert rejection and that the message names the offending budget - a 400
/// whose body does not say which one is wrong is barely better than silence.
/// @p key is the wire key; the message itself names the field's *label* for a
/// key this engine defines (`metric_labels`), or the wire key verbatim for one
/// it does not (an unknown key, `failRun`, or a `custom.<name>.<stat>` key the
/// caller typed itself, none of which have a label to show instead).
void expect_rejected (const nlohmann::json& thresholds, const std::string& key) {
    auto reason = validate_thresholds (config_with (thresholds));
    ASSERT_HAS_VALUE (reason)
    << "expected rejection for " << key << " in " << thresholds.dump ();
    const auto label = metric_labels ().find (key);
    const std::string& expected = label != metric_labels ().end () ? label->second : key;
    EXPECT_NE (reason->find (expected), std::string::npos)
    << "message should name '" << expected << "', got: " << *reason;
}

} // namespace

// --- Absence: the property that keeps the report section out --------------

TEST (ThresholdEval, AConfigWithNoThresholdsIsNotJudged) {
    nlohmann::json config{ { "url", "http://localhost/" } };
    EXPECT_FALSE (evaluate_thresholds (config, measured_run ()).has_value ());
    EXPECT_FALSE (validate_thresholds (config).has_value ());
}

TEST (ThresholdEval, AnEmptyThresholdsObjectIsRejectedRatherThanStored) {
    // Accepting it would complete the run with no verdict, which is precisely
    // what the caller believed it was asking for.
    auto reason = validate_thresholds (config_with (nlohmann::json::object ()));
    ASSERT_HAS_VALUE (reason);
    EXPECT_NE (reason->find ("no budget"), std::string::npos) << *reason;
}

TEST (ThresholdEval, AnObjectOfOnlyNullsDeclaresNothing) {
    // Null reads as absent per the config-wide rule, so this object is empty in
    // every sense that matters - and must be rejected as one.
    nlohmann::json thresholds{ { "latencyP99Ms", nullptr }, { "maxErrorRatePct", nullptr } };
    EXPECT_TRUE (validate_thresholds (config_with (thresholds)).has_value ());
    EXPECT_FALSE (
    evaluate_thresholds (config_with (thresholds), measured_run ()).has_value ());
}

TEST (ThresholdEval, ANonObjectThresholdsValueIsRejected) {
    EXPECT_TRUE (validate_thresholds (config_with (50)).has_value ());
    EXPECT_TRUE (validate_thresholds (config_with ("fast")).has_value ());
    EXPECT_TRUE (
    validate_thresholds (config_with (nlohmann::json::array ({ 1, 2 }))).has_value ());
}

TEST (ThresholdEval, AnExplicitNullThresholdsKeyIsAbsent) {
    nlohmann::json config{ { "url", "http://localhost/" }, { "thresholds", nullptr } };
    EXPECT_FALSE (validate_thresholds (config).has_value ());
    EXPECT_FALSE (evaluate_thresholds (config, measured_run ()).has_value ());
}

// --- Validation: an unusable budget fails loudly, before the run exists ----

TEST (ThresholdEval, AnUnknownBudgetIsRejectedAndNamed) {
    // The failure this prevents is silent: a typo'd key accepted here would be
    // a budget the evaluator never checks and the report never mentions.
    expect_rejected ({ { "latencyP98Ms", 50 } }, "latencyP98Ms");
}

TEST (ThresholdEval, ANonNumericBudgetIsRejected) {
    expect_rejected ({ { "latencyP99Ms", "50ms" } }, "latencyP99Ms");
    expect_rejected ({ { "minThroughputRps", true } }, "minThroughputRps");
}

TEST (ThresholdEval, ALatencyBudgetOfZeroOrLessIsRejected) {
    expect_rejected ({ { "latencyP50Ms", 0 } }, "latencyP50Ms");
    expect_rejected ({ { "latencyP95Ms", -1 } }, "latencyP95Ms");
    expect_rejected ({ { "latencyP99Ms", 86400001 } }, "latencyP99Ms");
}

TEST (ThresholdEval, AZeroErrorRateBudgetIsAccepted) {
    // "No request may fail" is the one zero that is an intent rather than a
    // typo, so the error rate is the only budget whose floor is inclusive.
    EXPECT_FALSE (
    validate_thresholds (config_with ({ { "maxErrorRatePct", 0 } })).has_value ());
}

TEST (ThresholdEval, AnErrorRateBudgetOutsideZeroToHundredIsRejected) {
    expect_rejected ({ { "maxErrorRatePct", -0.1 } }, "maxErrorRatePct");
    expect_rejected ({ { "maxErrorRatePct", 100.5 } }, "maxErrorRatePct");
}

TEST (ThresholdEval, AThroughputFloorOfZeroIsRejected) {
    // A floor nothing can fall below is not a budget.
    expect_rejected ({ { "minThroughputRps", 0 } }, "minThroughputRps");
}

TEST (ThresholdEval, EveryKnownBudgetIsAcceptedTogether) {
    nlohmann::json thresholds{ { "latencyP50Ms", 20 }, { "latencyP95Ms", 40 },
        { "latencyP99Ms", 50 }, { "maxErrorRatePct", 0.1 },
        { "minThroughputRps", 10000 }, { "maxAssertionFailureRatePct", 5 },
        { "streamTimeToFirstEventP95Ms", 800 }, { "streamTimeToFirstMatchP95Ms", 900 },
        { "streamEventsPerSecondMin", 200 }, { "streamErroredStreamsMax", 0 },
        { "maxToolErrors", 5 }, { "maxProtocolErrors", 0 },
        { "maxTransportErrors", 1 }, { "maxToolErrorRatePct", 1 },
        { "maxProtocolErrorRatePct", 0 }, { "maxTransportErrorRatePct", 0.5 } };
    EXPECT_FALSE (validate_thresholds (config_with (thresholds)).has_value ());
    auto outcome = evaluate_thresholds (config_with (thresholds), measured_run ());
    ASSERT_HAS_VALUE (outcome);
    EXPECT_EQ (outcome->checks.size (), 16u);
}

// --- The verdict: each budget passes and fails off the run's own numbers ---

TEST (ThresholdEval, ALatencyBudgetPassesAtOrUnderTheLimit) {
    // 47 ms measured. The boundary is a pass: a budget of "p99 under 47" that
    // rejected exactly 47 would be reporting a breach the numbers deny.
    EXPECT_TRUE (only_check (
    evaluate_thresholds (config_with ({ { "latencyP99Ms", 50 } }), measured_run ()))
    .passed);
    EXPECT_TRUE (only_check (
    evaluate_thresholds (config_with ({ { "latencyP99Ms", 47 } }), measured_run ()))
    .passed);
    EXPECT_FALSE (only_check (
    evaluate_thresholds (config_with ({ { "latencyP99Ms", 46.9 } }), measured_run ()))
    .passed);
}

TEST (ThresholdEval, EachPercentileReadsItsOwnMeasurement) {
    // The failure this catches is a copy-paste in the metric table: three
    // budgets all judging p99 would look correct until a run's p50 breached.
    auto config = config_with (
    { { "latencyP50Ms", 20 }, { "latencyP95Ms", 40 }, { "latencyP99Ms", 50 } });
    auto outcome = evaluate_thresholds (config, measured_run ());
    ASSERT_HAS_VALUE (outcome);
    ASSERT_EQ (outcome->checks.size (), 3u);
    EXPECT_EQ (outcome->checks[0].metric, "latencyP50Ms");
    EXPECT_DOUBLE_EQ (outcome->checks[0].actual, 10.0);
    EXPECT_EQ (outcome->checks[1].metric, "latencyP95Ms");
    EXPECT_DOUBLE_EQ (outcome->checks[1].actual, 40.0);
    EXPECT_EQ (outcome->checks[2].metric, "latencyP99Ms");
    EXPECT_DOUBLE_EQ (outcome->checks[2].actual, 47.0);
}

TEST (ThresholdEval, TheErrorRateCountsEveryNonSuccessStatus) {
    // 8 server errors + 2 transport failures out of 1000 = 1%. The transport
    // counter alone would say 0.2% here, and a run of nothing but 500s would
    // score a clean 0 - which is the bug this test exists to pin.
    auto check = only_check (evaluate_thresholds (
    config_with ({ { "maxErrorRatePct", 5 } }), measured_run ()));
    EXPECT_DOUBLE_EQ (check.actual, 1.0);
    EXPECT_TRUE (check.passed);

    EXPECT_FALSE (only_check (
    evaluate_thresholds (config_with ({ { "maxErrorRatePct", 0.5 } }), measured_run ()))
    .passed);
}

TEST (ThresholdEval, AThroughputFloorFailsBelowTheLimit) {
    // The one budget judged the other way round - a copy of the latency
    // comparison here would call a starved run a pass.
    EXPECT_TRUE (only_check (
    evaluate_thresholds (config_with ({ { "minThroughputRps", 500 } }), measured_run ()))
    .passed);
    EXPECT_FALSE (only_check (
    evaluate_thresholds (config_with ({ { "minThroughputRps", 501 } }), measured_run ()))
    .passed);
}

TEST (ThresholdEval, TalliesSplitPassedFromFailed) {
    auto outcome = evaluate_thresholds (
    config_with ({ { "latencyP50Ms", 20 }, { "latencyP95Ms", 40 },
    { "latencyP99Ms", 46 }, { "maxErrorRatePct", 0.5 }, { "minThroughputRps", 100 } }),
    measured_run ());
    ASSERT_HAS_VALUE (outcome);
    EXPECT_EQ (outcome->passed, 3u); // p50, p95, throughput
    EXPECT_EQ (outcome->failed, 2u); // p99 (47 > 46), error rate (1% > 0.5%)
    EXPECT_EQ (outcome->checks.size (), 5u);
}

TEST (ThresholdEval, AnErrorRateBudgetOnARunThatSentNothingIsNotEvaluatedAndCountsAsFailed) {
    // 0/0 is no rate, not a clean 0%: a run stopped before its first request
    // met no error budget, the way a latency ceiling is unmet with no sample
    // (#3540). Reading it as 0% passed a budget nothing had been measured
    // against, and a 0 ceiling passed the same way.
    RunSummaryInputs empty;
    for (const double ceiling : { 1.0, 0.0 }) {
        auto outcome =
        evaluate_thresholds (config_with ({ { "maxErrorRatePct", ceiling } }), empty);
        ASSERT_HAS_VALUE (outcome);
        ASSERT_EQ (outcome->checks.size (), 1u);
        const auto& check = outcome->checks[0];
        EXPECT_FALSE (check.evaluated) << ceiling;
        EXPECT_FALSE (check.passed) << ceiling;
        EXPECT_EQ (outcome->passed, 0u);
        EXPECT_EQ (outcome->failed, 1u);

        const auto row = build_threshold_outcome_payload (*outcome)["checks"][0];
        EXPECT_EQ (row["evaluated"], false);
        EXPECT_FALSE (row.contains ("actual")) << row.dump ();
    }
}

TEST (ThresholdEval, AnErrorRateBudgetOnARunWithRequestsAndNoErrorsStillPasses) {
    // The data-present guard is on requests, not on errors: a clean run is
    // evaluated at 0% and meets even a 0 ceiling.
    RunSummaryInputs clean;
    clean.total_requests = 50;
    clean.status_codes   = { { 200, 50 } };
    auto check           = only_check (
    evaluate_thresholds (config_with ({ { "maxErrorRatePct", 0 } }), clean));
    EXPECT_TRUE (check.evaluated);
    EXPECT_TRUE (check.passed);
    EXPECT_DOUBLE_EQ (check.actual, 0.0);
}

// --- Zero samples: a latency ceiling must not read a default as a measurement
// (issue #1484: a run where every request failed reported its budgets met) ---

TEST (ThresholdEval, ALatencyBudgetWithNoCompletionsIsNotEvaluatedAndCountsAsFailed) {
    // Every request failed before its transfer ran - a request the pre-send
    // gate refused, a row that would not bind - so the run has a 100% error
    // rate and no latency sample at all (a timeout would be one, #2384).
    // `latency` keeps its all-default Percentiles (count 0, p99 0.0), which
    // must not read as "p99 was 0ms".
    RunSummaryInputs inputs;
    inputs.total_requests = 5999;
    inputs.status_codes   = { { 0, 5999 } };

    auto check = only_check (
    evaluate_thresholds (config_with ({ { "latencyP99Ms", 200 } }), inputs));
    EXPECT_FALSE (check.evaluated);
    EXPECT_FALSE (check.passed);
}

TEST (ThresholdEval, ARunWithSomeCompletionsStillEvaluatesEveryDeclaredLatencyBudget) {
    // The guard reads each metric's own sample count, not a single run-wide
    // flag - a run that completed at least one request must not blanket every
    // percentile as unevaluated.
    RunSummaryInputs inputs;
    inputs.total_requests = 10;
    inputs.status_codes   = { { 200, 10 } };
    inputs.latency.count  = 10;
    inputs.latency.p99    = 5.0;

    auto check = only_check (
    evaluate_thresholds (config_with ({ { "latencyP99Ms", 200 } }), inputs));
    EXPECT_TRUE (check.evaluated);
    EXPECT_TRUE (check.passed);
    EXPECT_DOUBLE_EQ (check.actual, 5.0);
}

// #2384: the budget judges the collector's own histogram, which holds the
// timeouts beside the answers. One request in twenty at the 2 s timeout puts
// p99 at the timeout, so a 200 ms ceiling fails a run it used to pass at
// 10 ms.
TEST (ThresholdEval, ALatencyBudgetJudgesTheTimeoutsBesideTheAnswers) {
    vayu::core::MetricsCollector collector ("run_timeouts");
    for (int i = 0; i < 95; ++i) {
        collector.record_success (200, 10.0, 0.0);
    }
    for (int i = 0; i < 5; ++i) {
        collector.record_error (vayu::ErrorCode::Timeout, "timed out", "",
        nullptr, vayu::core::AttemptDuration{ 2000.0, 0.0 });
    }

    RunSummaryInputs inputs;
    inputs.total_requests = collector.total_requests ();
    inputs.status_codes   = collector.status_code_distribution ();
    inputs.latency        = collector.calculate_percentiles ();

    auto check = only_check (
    evaluate_thresholds (config_with ({ { "latencyP99Ms", 200 } }), inputs));
    EXPECT_TRUE (check.evaluated);
    EXPECT_FALSE (check.passed);
    EXPECT_NEAR (check.actual, 2000.0, 2.0);
}

TEST (ThresholdEval, AnUnevaluatedLatencyCheckDoesNotHideAFailingErrorRateBudget) {
    // The bug's own reproduction: a 100% error rate run with both a latency
    // ceiling and an error-rate ceiling declared. The error rate is judged by
    // the requests the run made, not by its latency samples, so the missing
    // samples must not take it down with the latency check.
    RunSummaryInputs inputs;
    inputs.total_requests = 5999;
    inputs.status_codes   = { { 0, 5999 } };

    auto outcome = evaluate_thresholds (
    config_with ({ { "latencyP99Ms", 200 }, { "maxErrorRatePct", 1 } }), inputs);
    ASSERT_HAS_VALUE (outcome);
    ASSERT_EQ (outcome->checks.size (), 2u);
    EXPECT_FALSE (outcome->checks[0].evaluated); // latencyP99Ms: no completions
    EXPECT_FALSE (outcome->checks[0].passed);
    EXPECT_TRUE (outcome->checks[1].evaluated); // maxErrorRatePct: 5999 requests
    EXPECT_FALSE (outcome->checks[1].passed);   // 100% > 1%
    EXPECT_EQ (outcome->passed, 0u);
    EXPECT_EQ (outcome->failed, 2u);
}

TEST (ThresholdEval, AThroughputBudgetIsAlwaysEvaluated) {
    // Throughput has no "no data" state of its own: a starved floor already
    // fails on its own numbers.
    RunSummaryInputs empty;
    auto throughput = only_check (
    evaluate_thresholds (config_with ({ { "minThroughputRps", 10 } }), empty));
    EXPECT_TRUE (throughput.evaluated);
    EXPECT_FALSE (throughput.passed); // 0 rps never meets a floor above zero
}

// --- maxAssertionFailureRatePct (issue #1497): assert.* elements and
// pm.test calls, judged per population (#2892) ---

TEST (ThresholdEval, AZeroAssertionFailureRateBudgetIsAccepted) {
    // Same reasoning as the error rate: "no assertion may fail" is a real ask.
    EXPECT_FALSE (
    validate_thresholds (config_with ({ { "maxAssertionFailureRatePct", 0 } })).has_value ());
}

TEST (ThresholdEval, AnAssertionFailureRateBudgetOutsideZeroToHundredIsRejected) {
    expect_rejected ({ { "maxAssertionFailureRatePct", -0.1 } }, "maxAssertionFailureRatePct");
    expect_rejected ({ { "maxAssertionFailureRatePct", 100.5 } }, "maxAssertionFailureRatePct");
}

TEST (ThresholdEval, AnAssertionFailureRateBudgetIsUnevaluatedWithNoAssertions) {
    // The run made no assertion at all - `inputs.assertions` stays unset, the
    // same "no data" state a latency percentile with zero completions has.
    auto check = only_check (evaluate_thresholds (
    config_with ({ { "maxAssertionFailureRatePct", 0 } }), measured_run ()));
    EXPECT_FALSE (check.evaluated);
    EXPECT_FALSE (check.passed);
}

// Mutation check: reduce `assertion_data_present` to `has_value ()` and this
// reads evaluated.
TEST (ThresholdEval, AnAssertionPopulationsObjectWithNothingInItIsUnevaluated) {
    RunSummaryInputs inputs = measured_run ();
    inputs.assertions       = AssertionPopulations{};
    auto check              = only_check (evaluate_thresholds (
    config_with ({ { "maxAssertionFailureRatePct", 0 } }), inputs));
    EXPECT_FALSE (check.evaluated);
    EXPECT_FALSE (check.assertions.has_value ());
}

// #2892: an exact assertion that never fails beside a sampled pm.test that
// fails half the time is judged at 50%, the sampled rate. A blend over equal
// counts reads 25%; over the counts a 1-in-100 replay gives, 0.495%.
// Mutation check: return the blended failed/total in
// `measured_assertion_failure_rate` and both readings red.
TEST (ThresholdEval, AnAssertionBudgetJudgesTheWorseOfTheExactAndSampledRates) {
    for (const size_t exact_passed : { size_t{ 2 }, size_t{ 200 } }) {
        RunSummaryInputs inputs = measured_run ();
        inputs.assertions       = AssertionPopulations{
            .exact       = { .passed = exact_passed, .failed = 0 },
            .sampled     = { .passed = 1, .failed = 1 },
            .sample_rate = 100,
        };

        auto pass = only_check (evaluate_thresholds (
        config_with ({ { "maxAssertionFailureRatePct", 50 } }), inputs));
        EXPECT_TRUE (pass.evaluated);
        EXPECT_DOUBLE_EQ (pass.actual, 50.0) << exact_passed << " exact passes";
        EXPECT_TRUE (pass.passed);

        auto fail = only_check (evaluate_thresholds (
        config_with ({ { "maxAssertionFailureRatePct", 49 } }), inputs));
        EXPECT_FALSE (fail.passed) << exact_passed << " exact passes";
    }
}

// The same rule from the other side: a failing exact population is not
// diluted by a clean sampled one.
TEST (ThresholdEval, AFailingExactPopulationIsNotDilutedByACleanSampledOne) {
    RunSummaryInputs inputs = measured_run ();
    inputs.assertions       = AssertionPopulations{
        .exact       = { .passed = 18, .failed = 2 }, // 10%
        .sampled     = { .passed = 500, .failed = 0 },
        .sample_rate = 10,
    };
    auto check = only_check (evaluate_thresholds (
    config_with ({ { "maxAssertionFailureRatePct", 9 } }), inputs));
    EXPECT_DOUBLE_EQ (check.actual, 10.0);
    EXPECT_FALSE (check.passed);
}

// A run whose only assertions came from the deferred replay is still judged.
// Mutation check: read only `exact` in `assertion_data_present` and this
// reads unevaluated.
TEST (ThresholdEval, ASampledOnlyAssertionPopulationIsEvaluated) {
    RunSummaryInputs inputs = measured_run ();
    inputs.assertions       = AssertionPopulations{
        .exact = {}, .sampled = { .passed = 3, .failed = 1 }, .sample_rate = 10
    };
    auto check = only_check (evaluate_thresholds (
    config_with ({ { "maxAssertionFailureRatePct", 30 } }), inputs));
    EXPECT_TRUE (check.evaluated);
    EXPECT_DOUBLE_EQ (check.actual, 25.0);
    EXPECT_TRUE (check.passed);
}

// The stored check names both populations and the period the sampled one ran
// at, beside the worse rate as `actual`. Mutation check: drop the
// `append_assertion_populations` call in `build_threshold_outcome_payload`
// and every key below reds.
TEST (ThresholdEval, AnAssertionCheckPayloadNamesBothPopulations) {
    RunSummaryInputs inputs = measured_run ();
    inputs.assertions       = AssertionPopulations{
        .exact       = { .passed = 200, .failed = 0 },
        .sampled     = { .passed = 1, .failed = 1 },
        .sample_rate = 100,
    };
    auto outcome = evaluate_thresholds (
    config_with ({ { "maxAssertionFailureRatePct", 10 } }), inputs);
    ASSERT_HAS_VALUE (outcome);
    const auto payload = build_threshold_outcome_payload (*outcome);
    const auto& check  = payload["checks"][0];
    EXPECT_DOUBLE_EQ (check["actual"].get<double> (), 50.0);
    EXPECT_EQ (check.value ("assertionsExact", nlohmann::json ()),
    (nlohmann::json{ { "passed", 200 }, { "failed", 0 } }));
    EXPECT_EQ (check.value ("assertionsSampled", nlohmann::json ()),
    (nlohmann::json{ { "passed", 1 }, { "failed", 1 } }));
    EXPECT_EQ (check.value ("sampleRate", 0), 100);
}

// Nothing sampled: the sampled object is still written, at zero, and no
// sample rate is named. Mutation check: write `sampleRate` unconditionally in
// `append_assertion_populations` and the last assertion reds.
TEST (ThresholdEval, AnExactOnlyAssertionCheckNamesNoSampleRate) {
    RunSummaryInputs inputs = measured_run ();
    inputs.assertions       = AssertionPopulations{
        .exact = { .passed = 18, .failed = 2 }, .sampled = {}, .sample_rate = 1
    };
    auto outcome = evaluate_thresholds (
    config_with ({ { "maxAssertionFailureRatePct", 10 } }), inputs);
    ASSERT_HAS_VALUE (outcome);
    EXPECT_DOUBLE_EQ (outcome->checks.at (0).actual, 10.0);
    const auto payload = build_threshold_outcome_payload (*outcome);
    const auto& check  = payload["checks"][0];
    EXPECT_EQ (check.value ("assertionsExact", nlohmann::json ()),
    (nlohmann::json{ { "passed", 18 }, { "failed", 2 } }));
    EXPECT_EQ (check.value ("assertionsSampled", nlohmann::json ()),
    (nlohmann::json{ { "passed", 0 }, { "failed", 0 } }));
    EXPECT_FALSE (check.contains ("sampleRate")) << check.dump ();
}

// The populations belong to the assertion check alone, and an unevaluated
// one carries none, as it carries no `actual`. Mutation check: fill
// `check.assertions` for every evaluated metric in
// `evaluate_known_metric_check` and the error-rate row reds.
TEST (ThresholdEval, OnlyAnEvaluatedAssertionCheckCarriesPopulations) {
    RunSummaryInputs inputs = measured_run ();
    inputs.assertions       = AssertionPopulations{
        .exact = { .passed = 1, .failed = 0 }, .sampled = {}, .sample_rate = 1
    };
    auto outcome = evaluate_thresholds (
    config_with ({ { "maxErrorRatePct", 5 }, { "maxAssertionFailureRatePct", 5 } }), inputs);
    ASSERT_HAS_VALUE (outcome);
    const auto payload = build_threshold_outcome_payload (*outcome);
    ASSERT_EQ (payload["checks"].size (), 2u);
    EXPECT_FALSE (payload["checks"][0].contains ("assertionsExact")) << payload.dump ();
    EXPECT_TRUE (payload["checks"][1].contains ("assertionsExact")) << payload.dump ();

    auto unjudged = evaluate_thresholds (
    config_with ({ { "maxAssertionFailureRatePct", 5 } }), measured_run ());
    ASSERT_HAS_VALUE (unjudged);
    const auto row = build_threshold_outcome_payload (*unjudged)["checks"][0];
    EXPECT_FALSE (row.contains ("assertionsExact")) << row.dump ();
    EXPECT_FALSE (row.contains ("assertionsSampled")) << row.dump ();
}

// --- Streaming budgets (issue #3234): the report's `stream` section --------

/// measured_run (), streamed: 19,200 events over 60 s is 320 events/s, and 400
/// of its 480 streams delivered a timed first event, p95 650 ms.
RunSummaryInputs streaming_run () {
    RunSummaryInputs inputs = measured_run ();
    inputs.test_duration_s  = 60.0;
    vayu::core::MetricsCollector::StreamTotals stream;
    stream.completions               = 480;
    stream.total_events              = 19200;
    stream.time_to_first_event.count = 400;
    stream.time_to_first_event.p95   = 650.0;
    inputs.stream                    = stream;
    return inputs;
}

TEST (ThresholdEval, AStreamBudgetOutsideItsRangeIsRejected) {
    expect_rejected ({ { "streamTimeToFirstEventP95Ms", 0 } }, "streamTimeToFirstEventP95Ms");
    expect_rejected ({ { "streamTimeToFirstEventP95Ms", 86400001 } },
    "streamTimeToFirstEventP95Ms");
    expect_rejected ({ { "streamTimeToFirstEventP95Ms", "fast" } }, "streamTimeToFirstEventP95Ms");
    expect_rejected ({ { "streamTimeToFirstMatchP95Ms", 0 } }, "streamTimeToFirstMatchP95Ms");
    expect_rejected ({ { "streamTimeToFirstMatchP95Ms", 86400001 } },
    "streamTimeToFirstMatchP95Ms");
    expect_rejected ({ { "streamEventsPerSecondMin", 0 } }, "streamEventsPerSecondMin");
    expect_rejected ({ { "streamEventsPerSecondMin", 1e9 + 1 } }, "streamEventsPerSecondMin");
    expect_rejected ({ { "streamEventsPerSecondMin", true } }, "streamEventsPerSecondMin");
    expect_rejected ({ { "streamErroredStreamsMax", -1 } }, "streamErroredStreamsMax");
    expect_rejected ({ { "streamErroredStreamsMax", 1e12 + 1 } }, "streamErroredStreamsMax");
    expect_rejected ({ { "streamErroredStreamsMax", "none" } }, "streamErroredStreamsMax");
}

// "No stream may error" is a real ask, so the stream errors ceiling takes 0
// as an error count does. Mutation check: make its `min_inclusive` false and
// the first expectation fails.
TEST (ThresholdEval, AStreamErrorsBudgetOfZeroOrTheCountBoundIsAccepted) {
    EXPECT_FALSE (
    validate_thresholds (config_with ({ { "streamErroredStreamsMax", 0 } })).has_value ());
    EXPECT_FALSE (
    validate_thresholds (config_with ({ { "streamErroredStreamsMax", 1e12 } })).has_value ());
}

// A ceiling on the first event's p95, at the boundary a pass. Mutation check:
// read `time_to_first_event.p50` in `measured_first_event_p95` and the actual
// reads 0.
TEST (ThresholdEval, AFirstEventBudgetJudgesTheStreamsP95) {
    auto pass = only_check (evaluate_thresholds (
    config_with ({ { "streamTimeToFirstEventP95Ms", 650 } }), streaming_run ()));
    EXPECT_TRUE (pass.evaluated);
    EXPECT_DOUBLE_EQ (pass.actual, 650.0);
    EXPECT_TRUE (pass.passed);
    EXPECT_FALSE (only_check (
    evaluate_thresholds (
    config_with ({ { "streamTimeToFirstEventP95Ms", 649 } }), streaming_run ()))
    .passed);
}

// #3774: a ceiling on the first content marker's p95, judged off the report's
// own figure: an API that opens with a preamble event reads 650 ms to its
// first event and 1,200 ms to its first content, and a 900 ms budget on the
// content fails where the same budget on the first event would pass. Mutation
// check: measure `time_to_first_event.p95` in `measured_first_match_p95` and
// the 900 ms budget passes.
TEST (ThresholdEval, AFirstMatchBudgetJudgesTheStreamsMatchP95) {
    RunSummaryInputs inputs = streaming_run ();
    ASSERT_HAS_VALUE (inputs.stream);
    inputs.stream->time_to_first_match.count = 380;
    inputs.stream->time_to_first_match.p95   = 1200.0;

    auto fail = only_check (evaluate_thresholds (
    config_with ({ { "streamTimeToFirstMatchP95Ms", 900 } }), inputs));
    EXPECT_TRUE (fail.evaluated);
    EXPECT_DOUBLE_EQ (fail.actual, 1200.0);
    EXPECT_FALSE (fail.passed);
    EXPECT_TRUE (only_check (
    evaluate_thresholds (config_with ({ { "streamTimeToFirstMatchP95Ms", 1200 } }), inputs))
    .passed);
}

// A run whose streams never matched (no marker declared, or the content never
// came) has no time to first match, so its budget is unevaluated and failed,
// never a pass read off a 0, while the first-event budget beside it is
// judged. Mutation check: make the match row's `has_data` `stream_data_present`
// and the first check reads evaluated and passed.
TEST (ThresholdEval, AFirstMatchBudgetIsUnevaluatedWhenNoStreamMatched) {
    auto outcome =
    evaluate_thresholds (config_with ({ { "streamTimeToFirstMatchP95Ms", 900 },
                         { "streamTimeToFirstEventP95Ms", 800 } }),
    streaming_run ());
    ASSERT_HAS_VALUE (outcome);
    ASSERT_EQ (outcome->checks.size (), 2u);
    const auto payload = build_threshold_outcome_payload (*outcome);
    for (std::size_t i = 0; i < outcome->checks.size (); ++i) {
        const auto& check   = outcome->checks[i];
        const bool is_match = check.metric == "streamTimeToFirstMatchP95Ms";
        EXPECT_EQ (check.evaluated, !is_match) << check.metric;
        EXPECT_EQ (check.passed, !is_match) << check.metric;
        EXPECT_EQ (payload["checks"][i].contains ("actual"), !is_match)
        << payload.dump ();
    }
    EXPECT_EQ (outcome->failed, 1u);
}

// A floor on the rate the report prints, judged the other way round from a
// ceiling. Mutation check: measure `in.throughput` (500) instead and 321 passes.
TEST (ThresholdEval, AnEventRateFloorJudgesTheReportedRate) {
    auto pass = only_check (evaluate_thresholds (
    config_with ({ { "streamEventsPerSecondMin", 320 } }), streaming_run ()));
    EXPECT_TRUE (pass.evaluated);
    EXPECT_DOUBLE_EQ (pass.actual, 320.0);
    EXPECT_TRUE (pass.passed);
    EXPECT_FALSE (only_check (
    evaluate_thresholds (config_with ({ { "streamEventsPerSecondMin", 321 } }), streaming_run ()))
    .passed);
}

// A run that did not stream measured neither figure, so neither budget reads
// a 0 as a measurement: unevaluated, and so failed. Mutation check: make the
// event rate's `has_data` nullptr and its check reads evaluated with actual 0.
TEST (ThresholdEval, StreamBudgetsOnARunThatDidNotStreamAreUnevaluated) {
    auto outcome =
    evaluate_thresholds (config_with ({ { "streamTimeToFirstEventP95Ms", 800 },
                         { "streamEventsPerSecondMin", 1 } }),
    measured_run ());
    ASSERT_HAS_VALUE (outcome);
    ASSERT_EQ (outcome->checks.size (), 2u);
    for (const auto& check : outcome->checks) {
        EXPECT_FALSE (check.evaluated) << check.metric;
        EXPECT_FALSE (check.passed) << check.metric;
    }
    EXPECT_EQ (outcome->failed, 2u);
    const auto payload = build_threshold_outcome_payload (*outcome);
    EXPECT_FALSE (payload["checks"][1].contains ("actual")) << payload.dump ();
}

// Streams that all stayed silent still have an event rate (0), but no first
// event to time. Mutation check: reduce `first_event_data_present` to
// `stream_data_present` and the first check reads evaluated.
TEST (ThresholdEval, AFirstEventBudgetIsUnevaluatedWhenNoStreamWasTimed) {
    RunSummaryInputs inputs = streaming_run ();
    vayu::core::MetricsCollector::StreamTotals silent;
    silent.completions = 480;
    inputs.stream      = silent;
    auto outcome =
    evaluate_thresholds (config_with ({ { "streamTimeToFirstEventP95Ms", 800 },
                         { "streamEventsPerSecondMin", 1 } }),
    inputs);
    ASSERT_HAS_VALUE (outcome);
    ASSERT_EQ (outcome->checks.size (), 2u);
    EXPECT_FALSE (outcome->checks[0].evaluated);
    EXPECT_TRUE (outcome->checks[1].evaluated);
    EXPECT_DOUBLE_EQ (outcome->checks[1].actual, 0.0);
    EXPECT_FALSE (outcome->checks[1].passed);
}

// #4077: a ceiling on the streams that carried an in-band error event, at the
// boundary a pass. Mutation check: measure `error_events` (9) in
// `measured_errored_streams` and the 6-stream limit fails.
TEST (ThresholdEval, AStreamErrorsBudgetJudgesTheErroredStreams) {
    RunSummaryInputs inputs = streaming_run ();
    ASSERT_HAS_VALUE (inputs.stream);
    inputs.stream->errored_streams = 6;
    inputs.stream->error_events    = 9;

    auto pass = only_check (
    evaluate_thresholds (config_with ({ { "streamErroredStreamsMax", 6 } }), inputs));
    EXPECT_TRUE (pass.evaluated);
    EXPECT_DOUBLE_EQ (pass.actual, 6.0);
    EXPECT_TRUE (pass.passed);
    EXPECT_FALSE (only_check (
    evaluate_thresholds (config_with ({ { "streamErroredStreamsMax", 5 } }), inputs))
    .passed);
}

// A streaming run with no errored stream measured 0 and meets "no stream may
// error"; a run that did not stream measured nothing, so the same budget is
// unevaluated and failed. Mutation check: make the row's `has_data` nullptr
// and the second check reads evaluated and passed.
TEST (ThresholdEval, AStreamErrorsBudgetOfZeroPassesACleanStreamAndNotANonStreamRun) {
    const auto clean = only_check (evaluate_thresholds (
    config_with ({ { "streamErroredStreamsMax", 0 } }), streaming_run ()));
    EXPECT_TRUE (clean.evaluated);
    EXPECT_DOUBLE_EQ (clean.actual, 0.0);
    EXPECT_TRUE (clean.passed);

    const auto unstreamed = only_check (evaluate_thresholds (
    config_with ({ { "streamErroredStreamsMax", 0 } }), measured_run ()));
    EXPECT_FALSE (unstreamed.evaluated);
    EXPECT_FALSE (unstreamed.passed);
}

// --- MCP error classes (issue #3830): the report's `summary.errorClasses` ---

/// measured_run (), as an `mcp` run: of its 1000 requests 20 replies answered
/// `isError`, 4 a JSON-RPC error and 1 no readable reply, all under status 0.
RunSummaryInputs mcp_run () {
    RunSummaryInputs inputs = measured_run ();
    inputs.status_codes     = { { 200, 975 }, { 0, 25 } };
    const auto record = [&inputs] (vayu::McpErrorClass error_class, int times) {
        for (int i = 0; i < times; ++i) {
            inputs.error_classes.record (error_class, std::nullopt);
        }
    };
    record (vayu::McpErrorClass::Tool, 20);
    record (vayu::McpErrorClass::Protocol, 4);
    record (vayu::McpErrorClass::Transport, 1);
    return inputs;
}

constexpr std::array<const char*, 3> ERROR_CLASS_COUNT_KEYS = { "maxToolErrors",
    "maxProtocolErrors", "maxTransportErrors" };
constexpr std::array<const char*, 3> ERROR_CLASS_RATE_KEYS  = {
    "maxToolErrorRatePct", "maxProtocolErrorRatePct", "maxTransportErrorRatePct"
};

TEST (ThresholdEval, AnErrorClassBudgetOutsideItsRangeIsRejected) {
    for (const char* key : ERROR_CLASS_COUNT_KEYS) {
        expect_rejected ({ { key, -1 } }, key);
        expect_rejected ({ { key, 1e12 + 1 } }, key);
        expect_rejected ({ { key, "five" } }, key);
        EXPECT_FALSE (validate_thresholds (config_with ({ { key, 0 } })).has_value ()) << key;
        EXPECT_FALSE (validate_thresholds (config_with ({ { key, 1e12 } })).has_value ())
        << key;
    }
    for (const char* key : ERROR_CLASS_RATE_KEYS) {
        expect_rejected ({ { key, -0.1 } }, key);
        expect_rejected ({ { key, 100.5 } }, key);
        EXPECT_FALSE (validate_thresholds (config_with ({ { key, 0 } })).has_value ()) << key;
        EXPECT_FALSE (validate_thresholds (config_with ({ { key, 100 } })).has_value ())
        << key;
    }
}

// The issue's case: at most 5 tool failures against 20 fails the run's only
// budget, so its verdict cannot read passed; at the boundary it passes.
// Mutation check: measure 0 in `measured_error_class_count` and this reds.
TEST (ThresholdEval, AToolErrorBudgetFailsARunOverIt) {
    const auto outcome =
    evaluate_thresholds (config_with ({ { "maxToolErrors", 5 } }), mcp_run ());
    const auto check = only_check (outcome);
    EXPECT_TRUE (check.evaluated);
    EXPECT_DOUBLE_EQ (check.actual, 20.0);
    EXPECT_FALSE (check.passed);
    ASSERT_HAS_VALUE (outcome);
    EXPECT_EQ (outcome->passed, 0u);
    EXPECT_EQ (outcome->failed, 1u);

    EXPECT_TRUE (only_check (
    evaluate_thresholds (config_with ({ { "maxToolErrors", 20 } }), mcp_run ()))
    .passed);
}

// A copy-paste in the table (every row reading `Tool`) passes the tool rows
// and fails the other four here.
TEST (ThresholdEval, EachErrorClassBudgetReadsItsOwnClass) {
    const auto outcome = evaluate_thresholds (
    config_with ({ { "maxToolErrors", 20 }, { "maxProtocolErrors", 4 },
    { "maxTransportErrors", 1 }, { "maxToolErrorRatePct", 2 },
    { "maxProtocolErrorRatePct", 0.4 }, { "maxTransportErrorRatePct", 0.1 } }),
    mcp_run ());
    ASSERT_HAS_VALUE (outcome);
    const std::unordered_map<std::string, double> expected{ { "maxToolErrors", 20.0 },
        { "maxProtocolErrors", 4.0 }, { "maxTransportErrors", 1.0 },
        { "maxToolErrorRatePct", 2.0 }, { "maxProtocolErrorRatePct", 0.4 },
        { "maxTransportErrorRatePct", 0.1 } };
    ASSERT_EQ (outcome->checks.size (), expected.size ());
    for (const auto& check : outcome->checks) {
        EXPECT_TRUE (check.evaluated) << check.metric;
        EXPECT_DOUBLE_EQ (check.actual, expected.at (check.metric)) << check.metric;
        EXPECT_TRUE (check.passed) << check.metric;
    }
    EXPECT_EQ (outcome->failed, 0u);
}

// A run with requests and no failed reply (an `mcp` run that never failed, or
// no `mcp` traffic at all) measured zero of each class and meets a 0 ceiling.
TEST (ThresholdEval, AnErrorClassBudgetOfZeroPassesARunWithNoFailedReply) {
    for (const char* key : { "maxToolErrors", "maxToolErrorRatePct" }) {
        const auto check = only_check (
        evaluate_thresholds (config_with ({ { key, 0 } }), measured_run ()));
        EXPECT_TRUE (check.evaluated) << key;
        EXPECT_DOUBLE_EQ (check.actual, 0.0) << key;
        EXPECT_TRUE (check.passed) << key;
    }
}

// A run that sent nothing measured no class, so neither form reads its zero
// as a pass. Mutation check: make a class row's `has_data` nullptr and its
// check reads evaluated and passed.
TEST (ThresholdEval, AnErrorClassBudgetOnARunThatSentNothingIsUnevaluated) {
    nlohmann::json thresholds = nlohmann::json::object ();
    for (const char* key : ERROR_CLASS_COUNT_KEYS) {
        thresholds[key] = 0;
    }
    for (const char* key : ERROR_CLASS_RATE_KEYS) {
        thresholds[key] = 0;
    }
    const auto outcome =
    evaluate_thresholds (config_with (thresholds), RunSummaryInputs{});
    ASSERT_HAS_VALUE (outcome);
    ASSERT_EQ (outcome->checks.size (), 6u);
    EXPECT_EQ (outcome->failed, 6u);
    const auto payload = build_threshold_outcome_payload (*outcome);
    for (const auto& row : payload["checks"]) {
        EXPECT_EQ (row["evaluated"], false) << row.dump ();
        EXPECT_FALSE (row.contains ("actual")) << row.dump ();
    }
}

// --- thresholds.failRun (issue #1497): a flag, not a budget -----------------

TEST (ThresholdEval, FailRunAcceptsOnlyABoolean) {
    EXPECT_FALSE (validate_thresholds (
    config_with ({ { "maxErrorRatePct", 5 }, { "failRun", true } }))
    .has_value ());
    EXPECT_FALSE (validate_thresholds (
    config_with ({ { "maxErrorRatePct", 5 }, { "failRun", nullptr } }))
    .has_value ()); // null reads as absent, the rule every other key follows
    expect_rejected ({ { "maxErrorRatePct", 5 }, { "failRun", "yes" } }, "failRun");
}

TEST (ThresholdEval, FailRunAloneDeclaresNoBudget) {
    // Not a budget itself - it needs at least one to mean anything, the same
    // rejection an empty `{}` gets.
    auto reason = validate_thresholds (config_with ({ { "failRun", true } }));
    ASSERT_HAS_VALUE (reason);
    EXPECT_NE (reason->find ("no budget"), std::string::npos) << *reason;
}

TEST (ThresholdEval, FailRunDoesNotBecomeASixthCheck) {
    // The evaluator's declared-budget count must ignore it too, or `failRun`
    // would show up in the report as a phantom, unjudgeable check.
    auto outcome = evaluate_thresholds (
    config_with ({ { "maxErrorRatePct", 5 }, { "failRun", true } }), measured_run ());
    ASSERT_HAS_VALUE (outcome);
    EXPECT_EQ (outcome->checks.size (), 1u);
}

TEST (ThresholdEval, ThresholdsFailRunReadsTheFlag) {
    EXPECT_TRUE (thresholds_fail_run (
    config_with ({ { "maxErrorRatePct", 5 }, { "failRun", true } })));
    EXPECT_FALSE (thresholds_fail_run (config_with ({ { "maxErrorRatePct", 5 } })));
    EXPECT_FALSE (thresholds_fail_run (
    config_with ({ { "maxErrorRatePct", 5 }, { "failRun", false } })));
    EXPECT_FALSE (thresholds_fail_run (nlohmann::json{ { "url", "http://localhost/" } }));
}

TEST (ThresholdEval, AStoredBudgetOfTheWrongTypeIsSkippedRatherThanGuessed) {
    // The evaluator reads a persisted config snapshot, which the route gate
    // cannot vouch for - an older or hand-edited row must not take the whole
    // section down, nor invent a limit for an unreadable value.
    auto outcome = evaluate_thresholds (
    config_with ({ { "latencyP99Ms", "fast" }, { "minThroughputRps", 100 } }),
    measured_run ());
    ASSERT_HAS_VALUE (outcome);
    ASSERT_EQ (outcome->checks.size (), 1u);
    EXPECT_EQ (outcome->checks[0].metric, "minThroughputRps");
}

// --- custom.<name>.<stat> (issue #1500) -------------------------------------

RunSummaryInputs run_with_custom_trend (const std::string& name, double p95, size_t count) {
    RunSummaryInputs inputs = measured_run ();
    vayu::core::CustomMetricSummary trend;
    trend.type            = vayu::core::CustomMetricType::Trend;
    trend.count           = count;
    trend.p95             = p95;
    inputs.custom_metrics = { { name, trend } };
    return inputs;
}

TEST (ThresholdEval, ValidateAcceptsACustomMetricKey) {
    EXPECT_FALSE (
    validate_thresholds (config_with ({ { "custom.ttfb2.p95", 50 } })).has_value ());
}

TEST (ThresholdEval, ValidateRejectsAnUnknownStat) {
    expect_rejected ({ { "custom.ttfb2.p999", 50 } }, "custom.ttfb2.p999");
}

TEST (ThresholdEval, ValidateRejectsANegativeCustomLimit) {
    expect_rejected ({ { "custom.ttfb2.p95", -1 } }, "custom.ttfb2.p95");
}

TEST (ThresholdEval, ValidateRejectsAnUnknownKeyMentioningTheCustomPattern) {
    auto reason = validate_thresholds (config_with ({ { "notARealBudget", 5 } }));
    ASSERT_HAS_VALUE (reason);
    EXPECT_NE (reason->find ("custom.<name>.<stat>"), std::string::npos) << *reason;
}

TEST (ThresholdEval, ACustomMetricTrendEvaluatesAgainstItsRecordedP95) {
    auto outcome = evaluate_thresholds (config_with ({ { "custom.ttfb2.p95", 50.0 } }),
    run_with_custom_trend ("ttfb2", 47.0, 10));
    const auto check = only_check (outcome);
    EXPECT_EQ (check.metric, "custom.ttfb2.p95");
    EXPECT_TRUE (check.evaluated);
    EXPECT_DOUBLE_EQ (check.actual, 47.0);
    EXPECT_TRUE (check.passed);
}

TEST (ThresholdEval, ACustomMetricTrendCanFailTheRun) {
    auto outcome = evaluate_thresholds (config_with ({ { "custom.ttfb2.p95", 20.0 } }),
    run_with_custom_trend ("ttfb2", 47.0, 10));
    const auto check = only_check (outcome);
    EXPECT_FALSE (check.passed);
    ASSERT_HAS_VALUE (outcome);
    EXPECT_EQ (outcome->failed, 1u);
}

TEST (ThresholdEval, ACustomMetricNeverRecordedIsUnevaluatedRatherThanATrivialPass) {
    // "custom.ttfb2.p95" declared, but this run's collector never recorded
    // that name (a typo, or a metric.record on a step the run never
    // reached) - not the same as a metric that measured 0.
    auto outcome = evaluate_thresholds (
    config_with ({ { "custom.ttfb2.p95", 50.0 } }), measured_run ());
    const auto check = only_check (outcome);
    EXPECT_FALSE (check.evaluated);
    EXPECT_FALSE (check.passed);
}

TEST (ThresholdEval, ACustomCounterReadsItsRunningTotalUnderValueOrRate) {
    RunSummaryInputs inputs = measured_run ();
    vayu::core::CustomMetricSummary counter;
    counter.type          = vayu::core::CustomMetricType::Counter;
    counter.count         = 4;
    counter.value         = 4096.0;
    inputs.custom_metrics = { { "bytesOut", counter } };

    auto outcome = evaluate_thresholds (
    config_with ({ { "custom.bytesOut.value", 8192.0 } }), inputs);
    const auto check = only_check (outcome);
    EXPECT_DOUBLE_EQ (check.actual, 4096.0);
    EXPECT_TRUE (check.passed);
}

// The ceiling `{"custom.failures.value": 0}` exists for: a counter that was
// recorded, and only ever by zero, is evaluated and passes (#1937). Fed
// through a real collector, because the defect was the collector's `count`.
// Mutation check: derive `count` from the total in
// `MetricsCollector::custom_metric_summaries` and this reads unevaluated.
TEST (ThresholdEval, ACustomCounterRecordedOnlyAsZeroIsEvaluatedAndPasses) {
    vayu::core::MetricsCollector collector ("zero-counter");
    collector.record_custom_metric ("x", vayu::core::CustomMetricType::Counter, 0.0);
    RunSummaryInputs inputs = measured_run ();
    inputs.custom_metrics   = collector.custom_metric_summaries ();

    auto outcome =
    evaluate_thresholds (config_with ({ { "custom.x.value", 0.0 } }), inputs);
    const auto check = only_check (outcome);
    EXPECT_TRUE (check.evaluated);
    EXPECT_DOUBLE_EQ (check.actual, 0.0);
    EXPECT_TRUE (check.passed);
}

// The other half: a counter the plan registered but nothing ever recorded
// through is unevaluated, the same answer a typo'd name gets.
TEST (ThresholdEval, ACustomCounterRegisteredButNeverRecordedIsUnevaluated) {
    vayu::core::MetricsCollector collector ("idle-counter");
    ASSERT_TRUE (
    collector.register_custom_metric ("x", vayu::core::CustomMetricType::Counter));
    RunSummaryInputs inputs = measured_run ();
    inputs.custom_metrics   = collector.custom_metric_summaries ();

    auto outcome =
    evaluate_thresholds (config_with ({ { "custom.x.value", 0.0 } }), inputs);
    const auto check = only_check (outcome);
    EXPECT_FALSE (check.evaluated);
    EXPECT_FALSE (check.passed);
}

TEST (ThresholdEval, ACustomRateReadsItsPercentageUnderRate) {
    RunSummaryInputs inputs = measured_run ();
    vayu::core::CustomMetricSummary rate;
    rate.type             = vayu::core::CustomMetricType::Rate;
    rate.count            = 10;
    rate.value            = 30.0;
    inputs.custom_metrics = { { "cacheHit", rate } };

    auto outcome =
    evaluate_thresholds (config_with ({ { "custom.cacheHit.rate", 50.0 } }), inputs);
    const auto check = only_check (outcome);
    EXPECT_DOUBLE_EQ (check.actual, 30.0);
    EXPECT_TRUE (check.passed);
}

// --- a stat the metric's type does not carry (issue #4227) ------------------

/// A summary of @p type with every field the collector fills for it set to a
/// non-zero figure, as `MetricsCollector::custom_metric_summaries` writes one.
vayu::core::CustomMetricSummary recorded_summary (vayu::core::CustomMetricType type) {
    vayu::core::CustomMetricSummary summary;
    summary.type = type;
    switch (type) {
    case vayu::core::CustomMetricType::Trend:
        summary.count = 42;
        summary.p50   = 10.0;
        summary.p95   = 40.0;
        summary.p99   = 47.0;
        summary.max   = 50.0;
        break;
    case vayu::core::CustomMetricType::Counter:
        summary.count = 4;
        summary.value = 4096.0;
        break;
    case vayu::core::CustomMetricType::Rate:
        summary.count = 10;
        summary.value = 30.0;
        break;
    }
    return summary;
}

struct StatPairing {
    vayu::core::CustomMetricType type = vayu::core::CustomMetricType::Trend;
    const char* stat                  = "";
    /// The figure the stat reads, or nothing for a stat the type lacks.
    std::optional<double> reads;
};

// Every type against every stat: a trend is judged on its four distribution
// stats, a counter and a rate on `value` / `rate`, and every other pairing is
// unevaluated and failed with the type named, never `actual: 0` and passed.
// Mutation check: drop the `custom_metric_type_has_stat` test from
// `custom_metric_unevaluated_reason` and every mismatched row reads evaluated,
// `actual` 0, passed.
TEST (ThresholdEval, ACustomStatIsJudgedOnlyAgainstAMetricTypeThatCarriesIt) {
    using vayu::core::CustomMetricType;
    const std::array<StatPairing, 18> pairings{ {
    { CustomMetricType::Trend, "p50", 10.0 },
    { CustomMetricType::Trend, "p95", 40.0 },
    { CustomMetricType::Trend, "p99", 47.0 },
    { CustomMetricType::Trend, "max", 50.0 },
    { CustomMetricType::Trend, "value", std::nullopt },
    { CustomMetricType::Trend, "rate", std::nullopt },
    { CustomMetricType::Counter, "p50", std::nullopt },
    { CustomMetricType::Counter, "p95", std::nullopt },
    { CustomMetricType::Counter, "p99", std::nullopt },
    { CustomMetricType::Counter, "max", std::nullopt },
    { CustomMetricType::Counter, "value", 4096.0 },
    { CustomMetricType::Counter, "rate", 4096.0 },
    { CustomMetricType::Rate, "p50", std::nullopt },
    { CustomMetricType::Rate, "p95", std::nullopt },
    { CustomMetricType::Rate, "p99", std::nullopt },
    { CustomMetricType::Rate, "max", std::nullopt },
    { CustomMetricType::Rate, "value", 30.0 },
    { CustomMetricType::Rate, "rate", 30.0 },
    } };
    for (const auto& pairing : pairings) {
        const std::string key = std::string ("custom.m.") + pairing.stat;
        const std::string label =
        std::string (vayu::core::custom_metric_type_name (pairing.type)) + " " + key;
        RunSummaryInputs inputs = measured_run ();
        inputs.custom_metrics   = { { "m", recorded_summary (pairing.type) } };

        const auto outcome = evaluate_thresholds (config_with ({ { key, 1e9 } }), inputs);
        const auto check = only_check (outcome);
        if (const auto& reads = pairing.reads) {
            EXPECT_TRUE (check.evaluated) << label;
            EXPECT_DOUBLE_EQ (check.actual, *reads) << label;
            EXPECT_TRUE (check.passed) << label;
            EXPECT_FALSE (check.unevaluated_reason.has_value ()) << label;
            continue;
        }
        EXPECT_FALSE (check.evaluated) << label;
        EXPECT_FALSE (check.passed) << label;
        ASSERT_HAS_VALUE (outcome);
        EXPECT_EQ (outcome->failed, 1u) << label;
        const auto& reason = check.unevaluated_reason;
        ASSERT_HAS_VALUE (reason) << label;
        EXPECT_EQ (reason->cause, vayu::core::UnevaluatedCause::StatNotOfType) << label;
        EXPECT_EQ (reason->metric_type, pairing.type) << label;
    }
}

// The issue's first row end to end: a counter recorded through a real
// collector, budgeted on `p50` (the dialog's default stat), fails the run and
// says why in the stored shape, rather than reading `actual: 0` and passing.
// Mutation check: as above, and this reads evaluated with `actual` 0.
TEST (ThresholdEval, ACounterBudgetedOnAPercentileFailsWithTheTypeNamed) {
    vayu::core::MetricsCollector collector ("counter-on-p50");
    collector.record_custom_metric (
    "failed_logins", vayu::core::CustomMetricType::Counter, 4096.0);
    RunSummaryInputs inputs = measured_run ();
    inputs.custom_metrics   = collector.custom_metric_summaries ();

    const auto outcome = evaluate_thresholds (
    config_with ({ { "custom.failed_logins.p50", 0.0 } }), inputs);
    ASSERT_HAS_VALUE (outcome);
    EXPECT_EQ (outcome->passed, 0u);
    EXPECT_EQ (outcome->failed, 1u);

    const auto payload = build_threshold_outcome_payload (*outcome);
    ASSERT_EQ (payload["checks"].size (), 1u);
    const auto& row = payload["checks"][0];
    EXPECT_EQ (row["evaluated"], false) << row.dump ();
    EXPECT_EQ (row["passed"], false) << row.dump ();
    EXPECT_FALSE (row.contains ("actual")) << row.dump ();
    EXPECT_EQ (row.value ("unevaluatedReason", nlohmann::json ()),
    (nlohmann::json{ { "code", "stat_not_of_type" }, { "metricType", "counter" } }))
    << row.dump ();
}

// The other reason, and where none is written: a never-recorded name says so,
// while an evaluated custom check and an unevaluated fixed-table one (whose
// only cause is no samples) carry no `unevaluatedReason`, so every row
// written before #4227 reads the same.
TEST (ThresholdEval, OnlyAnUnevaluatedCustomCheckNamesWhyItWasNotJudged) {
    RunSummaryInputs inputs = run_with_custom_trend ("ttfb2", 47.0, 10);
    inputs.latency.count    = 0;
    const auto outcome =
    evaluate_thresholds (config_with ({ { "latencyP99Ms", 50 },
                         { "custom.ttfb2.p95", 50.0 }, { "custom.typo.p95", 50.0 } }),
    inputs);
    ASSERT_HAS_VALUE (outcome);
    const auto payload = build_threshold_outcome_payload (*outcome);
    ASSERT_EQ (payload["checks"].size (), 3u) << payload.dump ();

    std::unordered_map<std::string, nlohmann::json> rows;
    for (const auto& row : payload["checks"]) {
        rows[row["metric"].get<std::string> ()] = row;
    }
    EXPECT_EQ (rows["latencyP99Ms"]["evaluated"], false);
    EXPECT_FALSE (rows["latencyP99Ms"].contains ("unevaluatedReason"));
    EXPECT_EQ (rows["custom.ttfb2.p95"]["evaluated"], true);
    EXPECT_FALSE (rows["custom.ttfb2.p95"].contains ("unevaluatedReason"));
    EXPECT_EQ (rows["custom.typo.p95"]["evaluated"], false);
    EXPECT_EQ (rows["custom.typo.p95"].value ("unevaluatedReason", nlohmann::json ()),
    (nlohmann::json{ { "code", "not_recorded" } }));
}
