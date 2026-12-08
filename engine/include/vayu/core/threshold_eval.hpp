#pragma once

/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @brief Pure core for a run's pass/fail budgets: what a `thresholds` object
 *        may say, and what verdict the run's own numbers give it.
 *
 * The two halves live together on purpose: `validate_thresholds` (the route's
 * gate) and `evaluate_thresholds` (the run's verdict) read the *same* metric
 * table, so a key the route accepts cannot be one the evaluator silently
 * ignores.
 *
 * Both are total functions over arbitrary JSON: the route's copy is handed a
 * client body, and the evaluator's a stored config snapshot, which an older
 * engine may have written or a person hand-edited.
 */

#include <cstddef>
#include <cstdint>
#include <nlohmann/json.hpp>
#include <optional>
#include <string>
#include <vector>

#include "vayu/core/custom_metric_type.hpp"

namespace vayu::core {

// Declared, not included: `evaluate_thresholds` reads the same whole-run
// results the summary is built from, and run_manager.hpp includes this header
// for `ThresholdOutcome`. Taking it by const reference keeps that one-way.
struct RunSummaryInputs;

/// Passed and failed assertions in one population.
struct AssertionTotals {
    size_t passed = 0;
    size_t failed = 0;

    [[nodiscard]] size_t total () const {
        return passed + failed;
    }
};

/// What `maxAssertionFailureRatePct` judges (#2892): two populations kept
/// apart because they count different things. `exact` is every `assert.*`
/// outcome, required `extract.*` miss and inline script `pm.test` call,
/// counted on each completion; `sampled` is the deferred `pm.test` replay over
/// responses sampled at 1 in `sample_rate` (the reservoir cap can make a long
/// run's set sparser). Blending them lets one side's volume dilute the other's
/// failures, so the budget reads the worse of the two rates.
struct AssertionPopulations {
    AssertionTotals exact;
    AssertionTotals sampled;
    /// The response sample period the replay ran at (keep 1 in N); 1 where
    /// no replay ran.
    size_t sample_rate = 1;
};

/// Why a `custom.<name>.<stat>` check could not be judged (#4227).
enum class UnevaluatedCause : std::uint8_t {
    NotRecorded,   ///< The run recorded no value under the name.
    StatNotOfType, ///< The stat is not one the metric's type carries.
};

struct UnevaluatedReason {
    UnevaluatedCause cause = UnevaluatedCause::NotRecorded;
    /// The metric's recorded type; meaningful with `StatNotOfType` only.
    CustomMetricType metric_type = CustomMetricType::Trend;
};

/// One declared budget and how the run measured against it.
struct ThresholdCheck {
    /// The wire key the budget was declared under, e.g. "latencyP99Ms".
    std::string metric;
    double limit  = 0.0;
    double actual = 0.0;
    bool passed   = false;
    /// False when the run recorded no sample for this metric - a latency
    /// percentile with zero completed requests reads as 0ms, which trivially
    /// satisfies an "at most" ceiling. `actual` is meaningless then, and the
    /// check counts toward `failed`: a budget the run could not measure was
    /// not met.
    bool evaluated = true;
    /// Set on an unevaluated `custom.<name>.<stat>` check only: a fixed-table
    /// check has one cause, no samples, and names none.
    std::optional<UnevaluatedReason> unevaluated_reason;
    /// The populations `actual` was judged from, on an evaluated
    /// `maxAssertionFailureRatePct` check only.
    std::optional<AssertionPopulations> assertions;
};

/// Every declared budget's verdict. `failed == 0` is the run's pass.
struct ThresholdOutcome {
    std::vector<ThresholdCheck> checks;
    size_t passed = 0;
    size_t failed = 0;
};

/**
 * @brief Reject a `thresholds` object the run could not act on.
 *
 * Reads @p config (the whole run config), and looks only at its `thresholds`
 * key - an absent one is valid, since budgets are opt-in. Present means it must
 * be usable: an object, carrying at least one known budget, every key drawn
 * from the metric table and every value finite and in range. A `null` value is
 * read as absent, the same rule the flat numeric fields follow, so a client
 * that sends its unset fields as nulls is not punished for it - but an object
 * that says nothing after that is rejected rather than stored as a budget the
 * report will never mention.
 *
 * @return Why the object is unusable, or `std::nullopt` if it is.
 */
[[nodiscard]] std::optional<std::string> validate_thresholds (const nlohmann::json& config);

/**
 * @brief Judge a completed run against the budgets its config declared.
 *
 * Evaluated off the same @ref RunSummaryInputs the stored summary is built
 * from, so the verdict and the numbers printed beside it cannot disagree. The
 * error rate is the one every surface reports (`vayu::count_status_failures`):
 * every status outside 2xx/3xx, including the no-response failures recorded
 * under code 0.
 *
 * @return `std::nullopt` when the config declared no usable budgets, which is
 *         what keeps the report's section absent rather than zeroed. A run
 *         stopped early still reports what it measured.
 */
[[nodiscard]] std::optional<ThresholdOutcome>
evaluate_thresholds (const nlohmann::json& config, const RunSummaryInputs& inputs);

/**
 * @brief Does this run's config ask a failed budget to fail the run?
 *
 * Reads `thresholds.failRun`, defaulting to `false`: a run that does not ask
 * gets a budget miss reported but never a changed terminal status. Absent,
 * `null` or anything but `true` reads as `false`; `validate_thresholds` already
 * refuses anything else the key could hold.
 */
[[nodiscard]] bool thresholds_fail_run (const nlohmann::json& config);

/**
 * @brief Serialize a verdict into the `thresholds` block a run's stored summary
 *        carries.
 *
 * The one writer for both run modes' summaries (#1564): a load run's
 * `RunSummaryInputs::thresholds` and a collection run's
 * `ScenarioSummaryInputs::thresholds` are both a
 * `std::optional<ThresholdOutcome>` filled by the same `evaluate_thresholds`,
 * so one writer keeps the three keys from drifting. The report route's
 * `apply_stored_summary` reads this shape off `summary["thresholds"]` whichever
 * mode wrote it.
 *
 * A check carrying `assertions` adds `assertionsExact` and `assertionsSampled`
 * (each `{passed, failed}`, both always written), and `sampleRate` only when
 * the sampled population is non-empty. An unevaluated check carrying
 * `unevaluated_reason` adds `unevaluatedReason`: `{"code": "not_recorded"}`, or
 * `{"code": "stat_not_of_type", "metricType": "counter"}`.
 */
[[nodiscard]] nlohmann::json build_threshold_outcome_payload (const ThresholdOutcome& outcome);

} // namespace vayu::core
