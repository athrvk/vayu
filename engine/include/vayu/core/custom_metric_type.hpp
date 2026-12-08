#pragma once

/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @brief `CustomMetricType` alone, in its own header (issue #1500).
 *
 * `core/elements.hpp` (a `metric.record` element's
 * `ElementContext::record_metric` callback) and `runtime/script_engine.hpp`
 * (`pm.metrics`'s `ScriptContext` field) both need this enum, and neither
 * should pull in the rest of `core/metrics_collector.hpp`, a
 * `Database`-and-HdrHistogram header, to name three values.
 * `metrics_collector.hpp` includes this one too, so `MetricsCollector`'s own
 * API is the single place the enum's *meaning* is documented; this file only
 * keeps the modules agreeing on its values and their wire names.
 */

#include <cstdint>

namespace vayu::core {

/// What a `metric.record` element or a `pm.metrics` call names its value as
/// (issue #1500) - k6's own three kinds. See `MetricsCollector::record_custom_metric`
/// for what each does with a recorded value.
enum class CustomMetricType : std::uint8_t {
    Trend,   ///< A distribution; reported as count/p50/p95/p99/max.
    Counter, ///< A running total, incremented by each recorded value.
    Rate,    ///< Share of recorded values that were true, as a percentage.
};

/// The wire name of @p type: a `metric.record` element's `type`, the report's
/// `customMetrics.<name>.type` and a threshold check's `unevaluatedReason`.
constexpr const char* custom_metric_type_name (CustomMetricType type) {
    switch (type) {
    case CustomMetricType::Trend: return "trend";
    case CustomMetricType::Counter: return "counter";
    case CustomMetricType::Rate: return "rate";
    }
    return "trend"; // Unreachable for a value the enum actually holds.
}

} // namespace vayu::core
