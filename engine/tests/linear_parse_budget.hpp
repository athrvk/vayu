#pragma once

/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @file tests/linear_parse_budget.hpp
 * @brief `within_linear_parse_budget` - tells a linear parse from a quadratic
 *        one by the CPU time it spends (#2497).
 *
 * A guarded input (`wide_object_json`, a megabyte of adversarial script) costs a
 * linear parse about a second of CPU at most in a Debug build and a quadratic
 * one tens of seconds or more; `LINEAR_PARSE_BUDGET` sits between those two
 * readings. It is a hang detector, not a speed check.
 *
 * The reading is CPU time, never wall time. A busy runner (`ctest -j8` on four
 * cores, the app suite beside it, three vCPUs on macOS) preempts the test, and
 * that stretches the wall clock by however much other work there is while the
 * CPU the parse spends stays where it was. A sanitizer slows the parse itself
 * by an order of magnitude (the macOS TSan leg reads past the plain budget), so
 * the budget scales with it instead.
 */

#include <gtest/gtest.h>

#include <chrono>
#include <cstdint>
#include <source_location>
#include <type_traits>
#include <utility>

#include "process_cpu.hpp"

namespace vayu::tests {

#if defined(__SANITIZE_ADDRESS__) || defined(__SANITIZE_THREAD__)
#define VAYU_LINEAR_PARSE_SANITIZED 1
#elif defined(__has_feature)
#if __has_feature(address_sanitizer) || __has_feature(thread_sanitizer)
#define VAYU_LINEAR_PARSE_SANITIZED 1
#endif
#endif

/// Far past a linear parse of a guarded input and far short of a quadratic
/// one, on every leg. Fixed: when a healthy reading nears it, shrink the input
/// rather than raise the budget.
#ifdef VAYU_LINEAR_PARSE_SANITIZED
inline constexpr auto LINEAR_PARSE_BUDGET = std::chrono::seconds (60);
#else
inline constexpr auto LINEAR_PARSE_BUDGET = std::chrono::seconds (5);
#endif

/// Runs @p work once and answers what it returns, failing the calling test at
/// @p caller when the CPU time this process spent in it reaches
/// `LINEAR_PARSE_BUDGET`. The process's CPU sums every thread, so work an entry
/// point hands to another thread still counts.
template <typename Work>
auto within_linear_parse_budget (Work&& work,
const std::source_location caller = std::source_location::current ()) {
    const int64_t before = process_cpu_ms ();
    const auto check     = [&] {
        const int64_t spent_ms = process_cpu_ms () - before;
        const int64_t budget_ms =
        std::chrono::milliseconds{ LINEAR_PARSE_BUDGET }.count ();
        if (spent_ms >= budget_ms) {
            ADD_FAILURE_AT (caller.file_name (), static_cast<int> (caller.line ()))
            << "the parse spent " << spent_ms
            << " ms of CPU; the linear-parse budget is " << budget_ms << " ms";
        }
    };
    if constexpr (std::is_void_v<std::invoke_result_t<Work>>) {
        std::forward<Work> (work) ();
        check ();
    } else {
        auto result = std::forward<Work> (work) ();
        check ();
        return result;
    }
}

} // namespace vayu::tests
