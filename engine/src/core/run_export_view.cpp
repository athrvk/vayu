/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * The run-report document read into the sections every text renderer shares
 * (#2131, #2135): a verdict, the run, the headline numbers, latency against
 * budgets, a streaming run's events (#3240), a capacity search's result, the
 * contract coverage and schema checks (#3036), a scenario's sequence and
 * transactions, errors, the comparison and the warnings (#2819).
 */

#include "vayu/core/run_export_view.hpp"

#include "vayu/core/load_pacing.hpp"
#include "vayu/core/mcp_error_counts.hpp"
#include "vayu/core/run_compare.hpp"
#include "vayu/utils/reentrant.hpp"

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <ctime>
#include <format>
#include <functional>
#include <iterator>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace vayu::core {

namespace {

using ordered = nlohmann::ordered_json;
using doc::at_path;
using doc::find_check;
using doc::member;
using doc::number_at;
using doc::Path;
using doc::text_at;

constexpr std::string_view ABSENT = "-";

/// Rows a table fed by an open set (status codes, error types) shows before
/// the rest are folded into one line, so a run that saw 300 distinct codes
/// writes the same few lines as one that saw three.
constexpr std::size_t MAX_OPEN_SET_ROWS = 10;
/// Rows a table fed by the plan (steps, transactions) shows before the rest are
/// folded into one `and N more` line. Document order, never by count: the order
/// is the sequence, and sorting it would hide which step comes first.
constexpr std::size_t MAX_SEQUENCE_ROWS = 20;
constexpr std::size_t MAX_WARNINGS      = 10;
constexpr std::size_t MAX_WARNING_NAMES = 5;

} // namespace

// --- text ---------------------------------------------------------------------------------

ReportText ReportText::words (std::string text) {
    ReportText out;
    out.runs_.push_back ({ std::move (text), false });
    return out;
}

ReportText ReportText::user (std::string text) {
    ReportText out;
    out.runs_.push_back ({ std::move (text), true });
    return out;
}

ReportText& ReportText::operator+= (const ReportText& more) {
    runs_.insert (runs_.end (), more.runs_.begin (), more.runs_.end ());
    return *this;
}

bool ReportText::empty () const {
    return std::ranges::all_of (
    runs_, [] (const TextRun& run) { return run.text.empty (); });
}

std::string ReportText::flat () const {
    return render ([] (const std::string& text) { return text; },
    [] (const std::string& text) { return text; });
}

// --- reading the document ----------------------------------------------------------

namespace doc {

const ordered& member (const ordered& source, std::string_view key) {
    static const ordered absent;
    if (!source.is_object ()) {
        return absent;
    }
    const auto found = source.find (std::string (key));
    return found == source.end () ? absent : *found;
}

const ordered& at_path (const ordered& root, Path path) {
    const ordered* at = &root;
    for (const std::string_view key : path) {
        at = &member (*at, key);
    }
    return *at;
}

std::optional<double> number_at (const ordered& root, Path path) {
    const ordered& value = at_path (root, path);
    return value.is_number () ? std::optional (value.get<double> ()) : std::nullopt;
}

/// A non-empty string at @p path, or empty.
std::string text_at (const ordered& root, Path path) {
    const ordered& value = at_path (root, path);
    return value.is_string () ? value.get<std::string> () : std::string ();
}

const ordered& find_check (const ordered& document, std::string_view metric) {
    static const ordered absent;
    const ordered& checks =
    at_path (document, { "report", "thresholdValidation", "checks" });
    if (!checks.is_array ()) {
        return absent;
    }
    const auto found = std::ranges::find_if (checks, [metric] (const ordered& check) {
        return text_at (check, { "metric" }) == metric;
    });
    return found == checks.end () ? absent : *found;
}

} // namespace doc

// --- numbers -------------------------------------------------------------------------

namespace {

std::string group_thousands (std::string_view digits) {
    std::string out;
    for (std::size_t at = 0; at < digits.size (); ++at) {
        if (at > 0 && (digits.size () - at) % 3 == 0) {
            out += ',';
        }
        out += digits[at];
    }
    return out;
}

bool is_zero_text (std::string_view text) {
    return text.find_first_of ("123456789") == std::string_view::npos;
}

/// `std::format` rounds an exact tie to even (12.5 is "12"); the app's
/// `Intl.NumberFormat` rounds it away from zero ("13"), and so do we: a
/// @p magnitude exactly halfway at @p decimals is nudged one step up. The
/// product is tested with `fma`, which keeps 2.675 (a hair under halfway as a
/// double) out.
double round_tie_away (double magnitude, int decimals) {
    double scale = 2;
    for (int place = 0; place < decimals; ++place) {
        scale *= 10;
    }
    const double doubled = magnitude * scale;
    const bool odd_whole =
    doubled == std::floor (doubled) && std::fmod (doubled, 2.0) == 1.0;
    const bool exact = std::fma (magnitude, scale, -doubled) == 0.0;
    return odd_whole && exact ? std::nextafter (magnitude, HUGE_VAL) : magnitude;
}

/// @p value with @p decimals places, thousands grouped; @p trim drops trailing
/// zeros. A value that rounds to zero carries no sign.
std::string spell_number (double value, int decimals, bool trim) {
    if (!std::isfinite (value)) {
        return "0";
    }
    const std::string raw =
    std::format ("{:.{}f}", round_tie_away (std::abs (value), decimals), decimals);
    const auto point = raw.find ('.');
    std::string fraction =
    point == std::string::npos ? std::string () : raw.substr (point + 1);
    while (trim && !fraction.empty () && fraction.back () == '0') {
        fraction.pop_back ();
    }
    std::string body = group_thousands (raw.substr (0, point));
    if (!fraction.empty ()) {
        body += '.' + fraction;
    }
    if (value < 0 && !is_zero_text (body)) {
        body.insert (body.begin (), '-');
    }
    return body;
}

/// `+12` or `-12`; zero has no sign.
template <typename Spell>
std::string signed_text (double value, const Spell& spell) {
    std::string body = spell (std::abs (value));
    if (value != 0) {
        body.insert (body.begin (), value > 0 ? '+' : '-');
    }
    return body;
}

std::string with_unit (const std::string& text, std::string_view unit) {
    return text + std::string (unit);
}

} // namespace

std::string format_run_figure (double value) {
    if (value > 0 && value < 0.01) {
        return "<0.01";
    }
    return spell_number (value, std::abs (value) < 10 ? 2 : 0, true);
}

std::string format_run_count (double value) {
    return spell_number (value, 0, true);
}

std::string format_run_percent (double value) {
    if (!std::isfinite (value) || value <= 0) {
        return "0.0";
    }
    const std::string fixed = spell_number (value, 1, false);
    return is_zero_text (fixed) ? "<0.1" : fixed;
}

std::string format_run_bytes (double value) {
    constexpr std::array<std::string_view, 3> UNITS = { "KB", "MB", "GB" };
    if (!std::isfinite (value) || value < 1024) {
        return spell_number (std::max (value, 0.0), 0, true) + " B";
    }
    double scaled    = value / 1024;
    std::size_t unit = 0;
    while (scaled >= 1024 && unit + 1 < UNITS.size ()) {
        scaled /= 1024;
        ++unit;
    }
    return spell_number (scaled, 1, false) + ' ' + std::string (UNITS.at (unit));
}

std::string format_run_seconds (double value) {
    return spell_number (value, 1, true) + " s";
}

namespace {

using Row   = ReportRow;
using Table = ReportTable;

ReportText words (std::string text) {
    return ReportText::words (std::move (text));
}

ReportText user (std::string text) {
    return ReportText::user (std::move (text));
}

ReportCell cell (ReportText text, Tone tone = Tone::neutral) {
    return { std::move (text), tone };
}

ReportCell plain_cell (std::string text) {
    return cell (words (std::move (text)));
}

ReportText absent () {
    return words (std::string (ABSENT));
}

ReportText text_or_absent (ReportText text) {
    return text.empty () ? absent () : std::move (text);
}

/// @p word's tone: good for @p good, bad for @p bad, otherwise neutral.
Tone tone_of (std::string_view word, std::string_view good, std::string_view bad) {
    if (word == good) {
        return Tone::good;
    }
    return word == bad ? Tone::bad : Tone::neutral;
}

// --- budgets ----------------------------------------------------------------------------------

/// Decimals a measured value may gain to tell itself from its budget's limit.
constexpr int MAX_BUDGET_DECIMALS = 6;

struct BudgetMetric {
    std::string_view key;
    std::string_view name;
    std::string_view unit;
    bool floor;
    std::string (*figure) (double);
};

/// The app's `THRESHOLD_METRICS` (`components/shared/threshold-metrics.ts`):
/// the short name a sentence uses and the unit a figure carries. A key not
/// here (a `custom.<name>.<stat>` budget) keeps its raw name and no unit.
constexpr auto BUDGET_METRICS = std::to_array<BudgetMetric> ({
{ "latencyP50Ms", "p50", " ms", false, format_run_figure },
{ "latencyP95Ms", "p95", " ms", false, format_run_figure },
{ "latencyP99Ms", "p99", " ms", false, format_run_figure },
{ "maxErrorRatePct", "error rate", "%", false, format_run_percent },
{ "minThroughputRps", "throughput", " req/s", true, format_run_figure },
{ "maxAssertionFailureRatePct", "assertion failures", "%", false, format_run_percent },
{ "streamTimeToFirstEventP95Ms", "time to first event p95", " ms", false, format_run_figure },
{ "streamTimeToFirstMatchP95Ms", "time to first match p95", " ms", false, format_run_figure },
{ "streamEventsPerSecondMin", "event rate", " events/s", true, format_run_figure },
{ "streamErroredStreamsMax", "stream errors", "", false, format_run_count },
{ "maxToolErrors", "tool errors", "", false, format_run_count },
{ "maxProtocolErrors", "protocol errors", "", false, format_run_count },
{ "maxTransportErrors", "transport errors", "", false, format_run_count },
{ "maxToolErrorRatePct", "tool error rate", "%", false, format_run_percent },
{ "maxProtocolErrorRatePct", "protocol error rate", "%", false, format_run_percent },
{ "maxTransportErrorRatePct", "transport error rate", "%", false, format_run_percent },
});

const BudgetMetric* find_budget_metric (std::string_view key) {
    const auto found = std::ranges::find (BUDGET_METRICS, key, &BudgetMetric::key);
    return found == BUDGET_METRICS.end () ? nullptr : &*found;
}

const ordered& budget_checks (const ordered& document) {
    return at_path (document, { "report", "thresholdValidation", "checks" });
}

/// The display-tier spelling of @p value for @p meta (no unit).
std::string tier_figure (const BudgetMetric* meta, double value) {
    return meta == nullptr ? format_run_figure (value) : meta->figure (value);
}

/// @p text without its thousands commas, and without a fraction's trailing
/// zeros (`1,000` -> `1000`, `1.0` -> `1`): two spellings of one number
/// compare equal, and a floor such as `<0.1` stays itself.
std::string plain_figure (std::string_view text) {
    std::string plain;
    std::ranges::copy_if (
    text, std::back_inserter (plain), [] (char c) { return c != ','; });
    if (plain.find ('.') == std::string::npos) {
        return plain;
    }
    while (plain.back () == '0') {
        plain.pop_back ();
    }
    if (plain.back () == '.') {
        plain.pop_back ();
    }
    return plain;
}

/// The shortest decimal that reads back as @p value, in fixed notation (never
/// an exponent), its integer part grouped like the tiers: `0.05`, `1,234.5`.
std::string shortest_figure (double value) {
    std::array<char, 400> buffer{};
    const auto written = std::to_chars (buffer.data (),
    std::to_address (buffer.end ()), std::abs (value), std::chars_format::fixed);
    const std::string_view digits (buffer.data (), written.ptr);
    const std::size_t point = digits.find ('.');
    std::string out         = group_thousands (digits.substr (0, point));
    if (point != std::string_view::npos) {
        out += digits.substr (point);
    }
    return value < 0 ? '-' + out : out;
}

/// The limit as the caller declared it, no unit: the tier spelling when that
/// reads back as the same number (`1.0`, `3,000`), else every digit sent
/// (`0.05`), and never a `<` floor, because a limit is not a measurement.
std::string declared_figure (const BudgetMetric* meta, double limit) {
    if (limit == 0) {
        return "0";
    }
    std::string tier = tier_figure (meta, limit);
    std::string full = shortest_figure (limit);
    if (!std::isfinite (limit) || plain_figure (tier) == plain_figure (full)) {
        return tier;
    }
    return full;
}

/// Whether @p tier, the measured value's display spelling, would sit next to
/// the limit and read as the limit: the same figure as the declared limit or
/// as the limit's own tier spelling, or a `<` floor beside a limit the tier
/// cannot show (zero, or itself under the floor).
bool reads_like_limit (const std::string& tier,
const std::string& declared,
const std::string& limit_tier) {
    const std::string seen = plain_figure (tier);
    if (seen == plain_figure (declared) || seen == plain_figure (limit_tier)) {
        return true;
    }
    return tier.starts_with ('<') &&
    (limit_tier.starts_with ('<') || is_zero_text (limit_tier));
}

/// The measured value, no unit: its tier spelling, or while that reads as the
/// limit and the numbers differ, one more decimal at a time up to
/// MAX_BUDGET_DECIMALS.
std::string measured_figure (const BudgetMetric* meta, double limit, double actual) {
    std::string tier             = tier_figure (meta, actual);
    const std::string declared   = declared_figure (meta, limit);
    const std::string limit_tier = tier_figure (meta, limit);
    if (actual == limit || !reads_like_limit (tier, declared, limit_tier)) {
        return tier;
    }
    std::string text;
    for (int decimals = 1; decimals <= MAX_BUDGET_DECIMALS; ++decimals) {
        text = spell_number (actual, decimals, true);
        // A positive value rounded to nothing reads as zero, not as itself.
        const bool vanished = actual != 0 && is_zero_text (text);
        if (!vanished && !reads_like_limit (text, declared, limit_tier)) {
            break;
        }
    }
    return text;
}

const BudgetMetric* check_metric (const ordered& check) {
    return find_budget_metric (text_at (check, { "metric" }));
}

std::string unit_of (const BudgetMetric* meta) {
    return meta == nullptr ? std::string () : std::string (meta->unit);
}

double check_limit (const ordered& check) {
    return number_at (check, { "limit" }).value_or (0);
}

/// The measured value of @p check with its unit, spelled to tell it from the
/// check's limit.
std::string budget_actual (const ordered& check, double actual) {
    const BudgetMetric* meta = check_metric (check);
    return measured_figure (meta, check_limit (check), actual) + unit_of (meta);
}

ReportText budget_name (const ordered& check) {
    const std::string key    = text_at (check, { "metric" });
    const BudgetMetric* meta = find_budget_metric (key);
    return meta == nullptr ? user (key) : words (std::string (meta->name));
}

/// `<= 30 ms`, or `>= 500 req/s` for a floor: the limit as declared.
std::string budget_limit (const ordered& check) {
    const BudgetMetric* meta = check_metric (check);
    return std::string (meta != nullptr && meta->floor ? ">= " : "<= ") +
    declared_figure (meta, check_limit (check)) + unit_of (meta);
}

bool is_false (const ordered& value) {
    return value.is_boolean () && !value.get<bool> ();
}

/// `met`, `missed` or `not evaluated`, as the check recorded it.
std::string budget_status (const ordered& check) {
    if (is_false (member (check, "evaluated"))) {
        return "not evaluated";
    }
    return is_false (member (check, "passed")) ? "missed" : "met";
}

/// The Budget column's cell for @p key: `<= 30 ms - met`, or `-` for no budget.
ReportCell budget_cell (const ordered& document, std::string_view key) {
    const ordered& check = find_check (document, key);
    if (!check.is_object ()) {
        return cell (absent ());
    }
    const std::string status = budget_status (check);
    return cell (words (budget_limit (check) + " - " + status),
    tone_of (status, "met", "missed"));
}

/// The Value cell of the row @p key's budget judged, when that budget was
/// missed: the check's measured value spelled by `measured_figure`, as the
/// verdict line spells it, with @p unit. A figure at its table tier can read as
/// the limit beside a `- missed` (p95 `200` for 200.3 against 200), so the
/// table follows the verdict line. Nothing for a met, unmeasured or absent check.
std::optional<ReportText>
missed_figure (const ordered& document, std::string_view key, std::string_view unit) {
    const ordered& check = find_check (document, key);
    if (!check.is_object () || budget_status (check) != "missed") {
        return std::nullopt;
    }
    const auto actual = number_at (check, { "actual" });
    if (!actual) {
        return std::nullopt;
    }
    return words (measured_figure (check_metric (check), check_limit (check), *actual) +
    std::string (unit));
}

// --- title and reference ------------------------------------------------------------------------

/// The run's title, read back out of its reference line
/// (`Vayu run "<title>" (<id>) - ...`): the reference is the one place the
/// document spells the title, and `quote_name` escaped `\` and `"` in it.
std::string reference_title (std::string_view reference) {
    constexpr std::string_view OPENING = "Vayu run \"";
    if (!reference.starts_with (OPENING)) {
        return {};
    }
    std::string title;
    for (std::size_t at = OPENING.size (); at < reference.size (); ++at) {
        if (reference[at] == '"') {
            break;
        }
        if (reference[at] == '\\' && at + 1 < reference.size ()) {
            ++at;
        }
        title += reference[at];
    }
    return title;
}

// --- verdict ------------------------------------------------------------------------------------------

ReportText verdict_label (std::string_view state) {
    if (state == "passed") {
        return "Passed";
    }
    if (state == "failed") {
        return "Failed";
    }
    return state == "not_judged" ? ReportText ("Not judged") : user (std::string (state));
}

/// Every check that did not pass, as `p95 <= 30 ms missed (41 ms)`.
ReportText missed_budgets (const ordered& document) {
    const ordered& checks = budget_checks (document);
    ReportText out;
    if (!checks.is_array ()) {
        return out;
    }
    for (const ordered& check : checks) {
        if (!is_false (member (check, "passed"))) {
            continue;
        }
        if (!out.empty ()) {
            out += "; ";
        }
        out += budget_name (check) +
        words (' ' + budget_limit (check) + ' ' + budget_status (check));
        if (const auto actual = number_at (check, { "actual" });
        actual && !is_false (member (check, "evaluated"))) {
            out += words (" (" + budget_actual (check, *actual) + ')');
        }
    }
    return out;
}

/// `3 of 3 budgets met`, from the counts the report holds.
ReportText budgets_met_text (const ordered& document) {
    const ordered& thresholds = at_path (document, { "report", "thresholdValidation" });
    const double passed = number_at (thresholds, { "passed" }).value_or (0);
    const double failed = number_at (thresholds, { "failed" }).value_or (0);
    const double total  = passed + failed;
    return words (format_run_count (passed) + " of " +
    format_run_count (total) + (total == 1 ? " budget met" : " budgets met"));
}

ReportText errored_text (const ordered& document) {
    const double rate =
    number_at (document, { "report", "summary", "errorRate" }).value_or (0);
    return words (format_run_percent (rate) + "% of requests errored");
}

/// `68 assertions failed` for a positive @p count of @p noun, or empty.
std::string counted_phrase (double count, std::string_view noun, std::string_view verb) {
    if (count <= 0) {
        return {};
    }
    return format_run_count (count) + ' ' + std::string (noun) +
    (count == 1 ? "" : "s") + ' ' + std::string (verb);
}

/// The failed assertions of the report's `assertions` block (#3537), as the
/// app's `failedAssertionsReason` words them: `150 assertions failed`,
/// `4 assertions failed in the sampled replay`, or
/// `150 assertions failed, 4 more in the sampled replay`. Empty when none did.
std::string assertions_failed_phrase (const ordered& block) {
    const double sampled = number_at (block, { "sampled", "failed" }).value_or (0);
    std::string exact = counted_phrase (
    number_at (block, { "exact", "failed" }).value_or (0), "assertion", "failed");
    if (sampled <= 0) {
        return exact;
    }
    if (exact.empty ()) {
        return counted_phrase (sampled, "assertion", "failed") + " in the sampled replay";
    }
    return exact + ", " + format_run_count (sampled) + " more in the sampled replay";
}

/// Every failed check the `assertions` block counts, joined in the verdict's
/// order: assertions, `3 elements errored`, `1 teardown script failed`. Empty
/// when it counts none.
ReportText failed_checks_text (const ordered& document) {
    const ordered& block = at_path (document, { "report", "assertions" });
    const auto phrases = std::to_array<std::string> ({ assertions_failed_phrase (block),
    counted_phrase (number_at (block, { "errored" }).value_or (0), "element", "errored"),
    counted_phrase (number_at (block, { "teardownFailed" }).value_or (0),
    "teardown script", "failed") });
    std::string joined;
    for (const std::string& phrase : phrases) {
        if (phrase.empty ()) {
            continue;
        }
        joined += (joined.empty () ? "" : ", ") + phrase;
    }
    return words (std::move (joined));
}

/// What undercut met budgets: the error rate when requests errored, then every
/// failed check, as the app's `judgeRun` joins them.
ReportText undercut_text (const ordered& document, bool requests_errored) {
    ReportText out = requests_errored ? errored_text (document) : ReportText ();
    if (const ReportText checks = failed_checks_text (document); !checks.empty ()) {
        if (!out.empty ()) {
            out += ", ";
        }
        out += checks;
    }
    return out;
}

/// `no budgets declared`, then the failed checks when the run has any.
ReportText no_budgets_text (const ordered& document) {
    ReportText out = "no budgets declared";
    if (const ReportText checks = failed_checks_text (document); !checks.empty ()) {
        out += "; ";
        out += checks;
    }
    return out;
}

/// `15 requests were still unanswered when the drain was stopped` (#3538).
ReportText drain_stopped_text (const ordered& document) {
    const double cancelled =
    number_at (document, { "report", "summary", "drainCut", "cancelled" }).value_or (0);
    return words (format_run_count (cancelled) +
    (cancelled == 1 ? " request was" : " requests were") +
    " still unanswered when the drain was stopped");
}

/// A met-budget reason that the failed checks undercut (#2820, #3537).
bool is_failed_check_reason (std::string_view reason) {
    return reason == "budgets_met_with_assertion_failures" ||
    reason == "budgets_met_with_element_errors" ||
    reason == "budgets_met_with_teardown_failures";
}

/// The words after the verdict's label, chosen by the document's own `reason`.
ReportText verdict_detail (const ordered& document, std::string_view reason) {
    if (reason == "budgets_met") {
        return budgets_met_text (document);
    }
    if (reason == "budgets_missed") {
        ReportText missed = missed_budgets (document);
        return missed.empty () ? ReportText ("budgets missed") : missed;
    }
    if (reason == "budgets_met_with_errors" || is_failed_check_reason (reason)) {
        return budgets_met_text (document) + ", but " +
        undercut_text (document, reason == "budgets_met_with_errors");
    }
    if (reason == "no_budgets") {
        return no_budgets_text (document);
    }
    if (reason == "drain_stopped") {
        return drain_stopped_text (document);
    }
    if (reason == "run_failed") {
        return "the run failed before it finished";
    }
    if (reason == "stopped") {
        return "a stopped run is not judged";
    }
    std::string spelled (reason);
    std::ranges::replace (spelled, '_', ' ');
    return user (std::move (spelled));
}

/// A duration in seconds from the configuration's `duration`: a number of
/// seconds, or the string `parse_duration_ms` reads (`30`, `1.5s`, `500ms`,
/// `2m`, `1h`).
std::optional<double> duration_seconds (const ordered& duration) {
    if (duration.is_number ()) {
        return duration.get<double> ();
    }
    if (!duration.is_string ()) {
        return std::nullopt;
    }
    const auto milliseconds =
    parse_duration_ms (duration.get_ref<const std::string&> ());
    return milliseconds ? std::optional (static_cast<double> (*milliseconds) / 1000.0) :
                          std::nullopt;
}

const ordered& configuration_of (const ordered& document) {
    return at_path (document, { "config", "configuration" });
}

/// `Stopped early at 3 s of 20 s`.
std::string stopped_early_line (const ordered& document) {
    std::string line = "Stopped early";
    if (const auto elapsed = number_at (document, { "report", "summary", "testDuration" })) {
        line += " at " + format_run_seconds (*elapsed);
        if (const auto planned =
            duration_seconds (member (configuration_of (document), "duration"))) {
            line += " of " + format_run_seconds (*planned);
        }
    }
    return line;
}

ReportVerdict verdict_of (const ordered& document) {
    const ordered& verdict  = member (document, "verdict");
    const std::string state = text_at (verdict, { "state" });
    ReportVerdict out;
    out.label  = verdict_label (state);
    out.tone   = tone_of (state, "passed", "failed");
    out.detail = verdict_detail (document, text_at (verdict, { "reason" }));
    if (member (verdict, "stoppedEarly") == true) {
        out.stopped_early = words (stopped_early_line (document));
    }
    return out;
}

// --- notices -------------------------------------------------------------------------------------------------------------

/// What a crashed run's report lacks, said next to the verdict so a reader
/// does not take the figures it does carry for whole-run measurements (#2895,
/// #2905, #2938).
std::vector<ReportText> notices_of (const ordered& document) {
    const ordered& summary = at_path (document, { "report", "summary" });
    std::vector<ReportText> notices;
    if (member (summary, "partial") == true) {
        notices.emplace_back (
        "Partial run: the engine stopped before this run finished, "
        "so the totals are the last saved tick's and latency was "
        "not recorded.");
    }
    if (member (summary, "summaryMissing") == true) {
        notices.emplace_back (
        "No summary was recorded for this run, so the counts are "
        "not whole-run totals and latency was not recorded.");
    }
    return notices;
}

// --- run ------------------------------------------------------------------------------------------------

const ordered& scenario_of (const ordered& document) {
    return at_path (document, { "report", "scenario" });
}

/// The plan's step count from `scenario.steps`; nothing when the document
/// holds no per-step stats (`stepsStored` counts stored executions, not steps).
std::optional<std::size_t> steps_per_iteration (const ordered& document) {
    const ordered& steps = member (scenario_of (document), "steps");
    if (!steps.is_array () || steps.empty ()) {
        return std::nullopt;
    }
    return steps.size ();
}

ReportText collection_run_text (const ordered& document) {
    const auto steps = steps_per_iteration (document);
    if (!steps) {
        return "Collection run";
    }
    return words ("Collection run, " + format_run_count (static_cast<double> (*steps)) +
    (*steps == 1 ? " step per iteration" : " steps per iteration"));
}

ReportText target_text (const ordered& document) {
    const std::string method = text_at (document, { "config", "method" });
    const std::string url    = text_at (document, { "config", "url" });
    if (!method.empty () || !url.empty ()) {
        return user (method + (method.empty () || url.empty () ? "" : " ") + url);
    }
    return scenario_of (document).is_object () ? collection_run_text (document) :
                                                 absent ();
}

bool is_capacity_run (const ordered& document) {
    return text_at (configuration_of (document), { "mode" }) == "capacity";
}

std::string virtual_users_noun (double count) {
    return count == 1 ? "virtual user" : "virtual users";
}

/// A capacity run's `concurrency` is the ceiling it searches up to, and
/// `startConcurrency` the first level it measures.
ReportText capacity_virtual_users_text (const ordered& config) {
    const auto ceiling = number_at (config, { "concurrency" });
    if (!ceiling) {
        return absent ();
    }
    const double first = number_at (config, { "startConcurrency" }).value_or (1);
    return words ("Search from " + format_run_count (first) + " up to " +
    format_run_count (*ceiling) + ' ' + virtual_users_noun (*ceiling));
}

/// The concurrency, and for a ramp its start level and ramp time too.
ReportText virtual_users_text (const ordered& document) {
    const ordered& config = configuration_of (document);
    if (is_capacity_run (document)) {
        return capacity_virtual_users_text (config);
    }
    const auto peak = number_at (config, { "concurrency" });
    if (!peak) {
        return absent ();
    }
    std::string out;
    const auto start = number_at (config, { "startConcurrency" });
    if (text_at (config, { "mode" }) == "ramp_up" && start) {
        out = format_run_count (*start) + " to ";
    }
    out += format_run_count (*peak);
    ReportText text     = words (std::move (out));
    const ordered& ramp = member (config, "rampUpDuration");
    if (text_at (config, { "mode" }) == "ramp_up" && ramp.is_string ()) {
        text += ", ramp " + user (ramp.get<std::string> ());
    }
    return text;
}

/// `Deadline 300 s, ran 142.5 s`: a capacity search ends when it finds its
/// limit, so the configured duration is a ceiling and the run's own length is
/// what it took.
ReportText capacity_duration_text (const ordered& document) {
    std::string out;
    if (const auto deadline =
        duration_seconds (member (configuration_of (document), "duration"))) {
        out = "Deadline " + format_run_seconds (*deadline);
    }
    if (const auto ran = number_at (document, { "report", "summary", "testDuration" })) {
        out += (out.empty () ? "Ran " : ", ran ") + format_run_seconds (*ran);
    }
    return out.empty () ? absent () : words (std::move (out));
}

ReportText duration_text (const ordered& document) {
    if (is_capacity_run (document)) {
        return capacity_duration_text (document);
    }
    const ordered& duration = member (configuration_of (document), "duration");
    if (const auto seconds = duration_seconds (duration)) {
        return words (format_run_seconds (*seconds));
    }
    return duration.is_string () ? user (duration.get<std::string> ()) : absent ();
}

/// How long a capacity search holds each level: the string as it was sent
/// (`5s`), or a number of seconds. Empty when the run left it at its default.
ReportText step_length_text (const ordered& document) {
    const ordered& step = member (configuration_of (document), "stepDuration");
    if (step.is_number ()) {
        return words (format_run_seconds (step.get<double> ()));
    }
    return step.is_string () ? user (step.get<std::string> ()) : ReportText ();
}

ReportText started_text (const ordered& document) {
    const auto start = number_at (document, { "run", "startTime" });
    if (!start || *start <= 0) {
        return absent ();
    }
    return text_or_absent (words (vayu::utils::format_utc_time (
    static_cast<std::time_t> (*start / 1000), "%Y-%m-%dT%H:%M:%SZ")));
}

ReportText mode_text (const ordered& document) {
    std::string mode = text_at (configuration_of (document), { "mode" });
    std::ranges::replace (mode, '_', ' ');
    return text_or_absent (user (std::move (mode)));
}

ReportRow field_row (std::string_view label, ReportText value) {
    return { plain_cell (std::string (label)), cell (std::move (value)) };
}

Table run_table (const ordered& document) {
    Table table{ { "Field", "Value" }, {} };
    table.rows.push_back (field_row ("Target", target_text (document)));
    table.rows.push_back (field_row ("Mode", mode_text (document)));
    table.rows.push_back (field_row ("Virtual users", virtual_users_text (document)));
    if (const auto rate = number_at (configuration_of (document), { "targetRps" })) {
        table.rows.push_back (
        field_row ("Target rate", words (format_run_figure (*rate) + " req/s")));
    }
    table.rows.push_back (field_row ("Duration", duration_text (document)));
    if (const ReportText step = step_length_text (document); !step.empty ()) {
        table.rows.push_back (field_row ("Step", step));
    }
    table.rows.push_back (field_row ("Started", started_text (document)));
    table.rows.push_back (field_row ("Engine version",
    text_or_absent (user (text_at (document, { "engineVersion" })))));
    if (std::string comment = text_at (document, { "run", "comment" }); !comment.empty ()) {
        table.rows.push_back (field_row ("Comment", user (std::move (comment))));
    }
    return table;
}

// --- results ------------------------------------------------------------------------------------------------

/// @p value spelled by @p spell with @p unit, or `-` for a figure the report
/// does not hold.
ReportText figure_text (const std::optional<double>& value,
std::string (*spell) (double),
std::string_view unit = {}) {
    return value ? words (with_unit (spell (*value), unit)) : absent ();
}

/// `15.0%`, and when requests errored the two ways they can: an HTTP error
/// status, or no response at all. The rate is the report's, never recomputed;
/// a missed error-rate budget spells it as the verdict line does.
ReportText error_rate_text (const ordered& document) {
    const ordered& summary = at_path (document, { "report", "summary" });
    ReportText out =
    figure_text (number_at (summary, { "errorRate" }), format_run_percent, "%");
    if (auto missed = missed_figure (document, "maxErrorRatePct", "%")) {
        out = std::move (*missed);
    }
    const auto http        = number_at (summary, { "httpErrorRequests" });
    const auto no_response = number_at (summary, { "noResponseRequests" });
    if (http.value_or (0) + no_response.value_or (0) <= 0) {
        return out;
    }
    out += words (" (HTTP errors " + format_run_count (http.value_or (0)) +
    ", " + std::string (NO_RESPONSE_LABEL) + ' ' +
    format_run_count (no_response.value_or (0)) + ')');
    return out;
}

ReportRow metric_row (std::string_view label, ReportText value, ReportCell budget) {
    return { plain_cell (std::string (label)), cell (std::move (value)), std::move (budget) };
}

/// `completedWhileSending / sendingDurationSeconds` (#2882), the drain-free
/// counterpart of `avgRps`; nothing for a run stored before either field.
std::optional<double> responses_per_second_while_sending (const ordered& summary) {
    const auto completed = number_at (summary, { "completedWhileSending" });
    const auto seconds   = number_at (summary, { "sendingDurationSeconds" });
    if (!completed || !seconds || *seconds <= 0) {
        return std::nullopt;
    }
    return *completed / *seconds;
}

/// `625 requests skipped: the load generator stalled for 2.5 s` (#2911), the
/// app's dropped-requests card in words. Nothing when the summary holds no skip
/// (a run stored before the field, or one the pacer kept up with), so an older
/// document renders unchanged.
std::optional<ReportText> skipped_requests_text (const ordered& summary) {
    const auto skipped = number_at (summary, { "skippedRequests" });
    if (!skipped || *skipped <= 0) {
        return std::nullopt;
    }
    const double stalled_seconds =
    number_at (summary, { "stalledMs" }).value_or (0) / 1000;
    // A stall under half a tenth of a second would spell "0 s", which reads as
    // no stall at all next to a positive skip count.
    const std::string stalled =
    stalled_seconds > 0 && format_run_seconds (stalled_seconds) == "0 s" ?
    "<0.1 s" :
    format_run_seconds (stalled_seconds);
    return words (format_run_count (*skipped) + (*skipped == 1 ? " request" : " requests") +
    " skipped: the load generator stalled for " + stalled);
}

Table results_table (const ordered& document) {
    const ordered& summary = at_path (document, { "report", "summary" });
    const ReportCell none  = cell (absent ());
    Table table{ { "Metric", "Value", "Budget" }, {} };
    table.rows.push_back (metric_row ("Requests",
    figure_text (number_at (summary, { "totalRequests" }), format_run_count), none));
    if (const auto skipped = skipped_requests_text (summary)) {
        table.rows.push_back (metric_row ("Skipped requests", *skipped, none));
    }
    table.rows.push_back (
    metric_row ("Requests per second (whole run, drain included)",
    missed_figure (document, "minThroughputRps", " req/s")
    .value_or (figure_text (number_at (summary, { "avgRps" }), format_run_figure, " req/s")),
    budget_cell (document, "minThroughputRps")));
    if (const auto while_sending = responses_per_second_while_sending (summary)) {
        table.rows.push_back (metric_row ("Responses per second while sending",
        figure_text (while_sending, format_run_figure, " req/s"), none));
    }
    table.rows.push_back (metric_row ("Error rate", error_rate_text (document),
    budget_cell (document, "maxErrorRatePct")));
    table.rows.push_back (metric_row ("Bytes in",
    figure_text (number_at (summary, { "bytesReceived" }), format_run_bytes), none));
    table.rows.push_back (metric_row ("Bytes out",
    figure_text (number_at (summary, { "bytesSent" }), format_run_bytes), none));
    return table;
}

struct LatencyRow {
    std::string_view key;
    std::string_view budget;
};

constexpr auto LATENCY_ROWS = std::to_array<LatencyRow> ({
{ "min", "" },
{ "p50", "latencyP50Ms" },
{ "p90", "" },
{ "p95", "latencyP95Ms" },
{ "p99", "latencyP99Ms" },
{ "p999", "" },
{ "max", "" },
});

const ordered& stream_of (const ordered& document) {
    return at_path (document, { "report", "stream" });
}

/// A stream's latency is its whole transfer, which grows with the events the
/// server chooses to send, not the time to a first one.
ReportText stream_latency_caption () {
    return "Each stream's full duration.";
}

ReportText latency_caption (const ordered& document) {
    ReportText caption;
    // A scenario run has one histogram for every step; the per-step ones are
    // the Sequence table's.
    if (scenario_of (document).is_object ()) {
        caption = "All steps pooled.";
    }
    if (stream_of (document).is_object ()) {
        caption += caption.empty () ? stream_latency_caption () :
                                      " " + stream_latency_caption ();
    }
    return caption;
}

Table latency_table (const ordered& document) {
    const ordered& latency = at_path (document, { "report", "latency" });
    Table table{ { "Measure", "Latency (ms)", "Budget" }, {} };
    table.caption = latency_caption (document);
    for (const LatencyRow& row : LATENCY_ROWS) {
        const ReportText measured =
        figure_text (number_at (latency, { row.key }), format_run_figure);
        if (row.budget.empty ()) {
            table.rows.push_back (metric_row (row.key, measured, cell (absent ())));
            continue;
        }
        table.rows.push_back (metric_row (row.key,
        missed_figure (document, row.budget, "").value_or (measured),
        budget_cell (document, row.budget)));
    }
    return table;
}

// --- stream ------------------------------------------------------------------------------------------------

constexpr auto STREAM_DISTRIBUTION_ROWS =
std::to_array<std::string_view> ({ "p50", "p95", "p99", "max" });

Table stream_totals_table (const ordered& stream) {
    const auto count_row = [&stream] (std::string_view label, std::string_view key) {
        return field_row (label, figure_text (number_at (stream, { key }), format_run_count));
    };
    Table table{ { "Metric", "Value" }, {} };
    table.rows.push_back (count_row ("Streams", "completions"));
    table.rows.push_back (count_row ("Events", "totalEvents"));
    table.rows.push_back (field_row ("Events per second",
    figure_text (number_at (stream, { "eventsPerSecond" }), format_run_figure, " events/s")));
    table.rows.push_back (count_row ("Streams ended at a cap", "capped"));
    // Absent when no stream carried an in-band error (#4077): then no row,
    // never a dash.
    if (member (stream, "erroredStreams").is_number ()) {
        table.rows.push_back (count_row ("Streams with an error event", "erroredStreams"));
        table.rows.push_back (count_row ("Error events", "errorEvents"));
    }
    return table;
}

/// A per-stream distribution the engine writes only once a stream measured
/// it, so its column is there only when the document holds it: a zero never
/// stands for a figure that was not measured.
struct StreamMeasuredColumn {
    std::string_view member;
    std::string_view header;
};

/// Each a figure, never a count: three are latencies and the rate is
/// fractional for a slow stream.
constexpr auto STREAM_MEASURED_COLUMNS = std::to_array<StreamMeasuredColumn> ({
{ "timeToFirstEvent", "Time to first event (ms)" },
{ "timeToFirstMatch", "Time to first match (ms)" },
{ "maxEventGap", "Largest event gap (ms)" },
{ "eventRate", "Event rate (events/s)" },
});

/// Events are whole counts, so they take the request-count spelling.
Table stream_distribution_table (const ordered& stream) {
    std::vector<const ordered*> measured;
    Table table{ { "Measure", "Events per stream" }, {} };
    for (const StreamMeasuredColumn& column : STREAM_MEASURED_COLUMNS) {
        if (const ordered& figure = member (stream, column.member); figure.is_object ()) {
            measured.push_back (&figure);
            table.headers.emplace_back (column.header);
        }
    }
    const ordered& events = member (stream, "events");
    for (const std::string_view key : STREAM_DISTRIBUTION_ROWS) {
        Row row{ plain_cell (std::string (key)),
            cell (figure_text (number_at (events, { key }), format_run_count)) };
        for (const ordered* figure : measured) {
            row.push_back (
            cell (figure_text (number_at (*figure, { key }), format_run_figure)));
        }
        table.rows.push_back (std::move (row));
    }
    return table;
}

/// Empty for a run whose document has no `report.stream`.
std::optional<ReportStream> stream_report_of (const ordered& document) {
    const ordered& stream = stream_of (document);
    if (!stream.is_object ()) {
        return std::nullopt;
    }
    ReportStream out;
    out.note   = "The Latency table above is each stream's full duration, not "
                 "the time to its first event.";
    out.totals = stream_totals_table (stream);
    out.distribution = stream_distribution_table (stream);
    return out;
}

// --- errors ------------------------------------------------------------------------------------------------------

struct CountedLabel {
    ReportText label;
    double count;
    /// What orders two entries of one count: the key as the document spells it.
    std::string key;
};

/// The numeric members of the object at @p path, labelled by @p label_of.
std::vector<CountedLabel>
counted (const ordered& document, Path path, ReportText (*label_of) (const std::string&)) {
    std::vector<CountedLabel> out;
    const ordered& counts = at_path (document, path);
    if (!counts.is_object ()) {
        return out;
    }
    for (const auto& [key, count] : counts.items ()) {
        if (count.is_number () && count.get<double> () > 0) {
            out.push_back ({ label_of (key), count.get<double> (), key });
        }
    }
    return out;
}

/// @p entries, most frequent first, cut to @ref MAX_OPEN_SET_ROWS with the
/// remainder summed into one `Other (<n> <noun>)` row.
void append_capped (std::vector<Row>& rows, std::vector<CountedLabel> entries, std::string_view noun) {
    std::ranges::sort (entries, [] (const CountedLabel& a, const CountedLabel& b) {
        return a.count != b.count ? a.count > b.count : a.key < b.key;
    });
    double rest = 0;
    for (std::size_t at = 0; at < entries.size (); ++at) {
        if (at < MAX_OPEN_SET_ROWS) {
            rows.push_back ({ cell (entries[at].label),
            plain_cell (format_run_count (entries[at].count)) });
        } else {
            rest += entries[at].count;
        }
    }
    if (entries.size () > MAX_OPEN_SET_ROWS) {
        rows.push_back (
        { plain_cell ("Other (" +
          format_run_count (static_cast<double> (entries.size () - MAX_OPEN_SET_ROWS)) +
          ' ' + std::string (noun) + ')'),
        plain_cell (format_run_count (rest)) });
    }
}

/// An error row's label for status @p code: `HTTP 503`, or @ref NO_RESPONSE_LABEL for 0.
ReportText status_code_label (const std::string& code) {
    return code == "0" ? words (std::string (NO_RESPONSE_LABEL)) : "HTTP " + user (code);
}

/// Settles code 0 against the type rows so each no-response request is listed
/// once: the remainder the types do not cover stays as the code row, which goes
/// when they cover it all (#2400). A run stored before the per-type counts has
/// types that stop at the error store's cap, so the remainder is the requests
/// no type row can name.
void settle_no_response (std::vector<CountedLabel>& codes,
const std::vector<CountedLabel>& types) {
    double typed = 0;
    for (const CountedLabel& type : types) {
        typed += type.count;
    }
    for (CountedLabel& code : codes) {
        if (code.key == "0") {
            code.count -= typed;
        }
    }
    std::erase_if (
    codes, [] (const CountedLabel& code) { return code.count <= 0; });
}

/// One row per `summary.errorClasses` class the run counted (#3828), in
/// document order, labelled `MCP <class> failures`. A class is a view of the
/// same failures, not a further population (a failed reply is also under its
/// HTTP status or its `mcp_*` type), so these rows are never added to the ones
/// above. A document without the key adds none.
void append_error_class_rows (std::vector<Row>& rows, const ordered& document) {
    for (const std::string_view name : MCP_ERROR_CLASS_NAMES) {
        const double count =
        number_at (document, { "report", "summary", "errorClasses", name }).value_or (0);
        if (count > 0) {
            rows.push_back ({ cell (words ("MCP " + std::string (name) + " failures")),
            plain_cell (format_run_count (count)) });
        }
    }
}

/// Empty rows when the run recorded no error. Never an `HTTP 0` row: the
/// requests that got no response appear under their types, plus one
/// @ref NO_RESPONSE_LABEL row for any the types do not cover. The MCP class
/// rows close the table.
Table errors_table (const ordered& document) {
    Table table{ { "Error", "Requests" }, {} };
    auto codes =
    counted (document, { "report", "errors", "byStatusCode" }, status_code_label);
    auto types = counted (document, { "report", "errors", "types" },
    [] (const std::string& type) { return user (type); });
    settle_no_response (codes, types);
    append_capped (table.rows, std::move (codes), "codes");
    append_capped (table.rows, std::move (types), "types");
    append_error_class_rows (table.rows, document);
    return table;
}

// --- comparison ------------------------------------------------------------------------------------------------------

struct ComparedFormat {
    std::string_view metric;
    std::string_view label;
    std::string (*spell) (double);
    std::string_view unit;
};

/// The app's `METRIC_LABELS` and `formatValue` (`run-comparison-format.ts`),
/// keyed by `COMPARED_METRICS`' metric names. The two rates name their window
/// because both divide by `testDuration`, drain included (#2882).
constexpr auto COMPARED_FORMATS = std::to_array<ComparedFormat> ({
{ "latency.p50", "P50 latency", format_run_figure, " ms" },
{ "latency.p90", "P90 latency", format_run_figure, " ms" },
{ "latency.p95", "P95 latency", format_run_figure, " ms" },
{ "latency.p99", "P99 latency", format_run_figure, " ms" },
{ "latency.avg", "Average latency", format_run_figure, " ms" },
{ "latency.max", "Max latency", format_run_figure, " ms" },
{ "summary.avgRps", "Throughput (whole run, drain included)", format_run_figure, " req/s" },
{ "summary.throughput", "Response rate (whole run, drain included)", format_run_figure, " req/s" },
{ "summary.errorRate", "Error rate", format_run_percent, "%" },
{ "summary.totalRequests", "Total requests", format_run_count, "" },
});

/// `improved` or `regressed` by the direction the delta carries
/// (`COMPARED_METRICS`, the app's `deltaVerdict`); `unchanged` only for a
/// change of exactly zero; `not compared` for a metric one run lacks, which is
/// no claim that nothing moved. A neutral metric that moved (the request count)
/// is `-`: neither better nor worse, and `unchanged` would contradict the
/// Change column beside it. `deltaVerdict` folds that case into `unchanged` on
/// purpose, for a colour rather than a sentence.
std::string delta_word (const ordered& delta) {
    const auto change = number_at (delta, { "delta" });
    if (!change) {
        return "not compared";
    }
    if (*change == 0) {
        return "unchanged";
    }
    const std::string direction = text_at (delta, { "direction" });
    if (direction == NEUTRAL) {
        return std::string (ABSENT);
    }
    return (direction == LOWER_IS_BETTER) == (*change < 0) ? "improved" : "regressed";
}

/// `+5 ms (+50.0%)`: the change in the metric's unit, then as a share of the base.
std::string change_text (const ordered& delta, const ComparedFormat& format) {
    const auto change = number_at (delta, { "delta" });
    if (!change) {
        return std::string (ABSENT);
    }
    const auto spell = [&format] (double value) {
        return with_unit (format.spell (value), format.unit);
    };
    std::string out = signed_text (*change, spell);
    if (const auto share = number_at (delta, { "pctChange" })) {
        out += " (" +
        signed_text (*share, [] (double v) { return spell_number (v, 1, false); }) + "%)";
    }
    return out;
}

Row delta_row (const ordered& delta) {
    const std::string metric = text_at (delta, { "metric" });
    const auto found =
    std::ranges::find (COMPARED_FORMATS, metric, &ComparedFormat::metric);
    const ComparedFormat format = found == COMPARED_FORMATS.end () ?
    ComparedFormat{ metric, "", format_run_figure, "" } :
    *found;
    const auto value = [&format] (const std::optional<double>& number) {
        return plain_cell (number ? with_unit (format.spell (*number), format.unit) :
                                    std::string (ABSENT));
    };
    const std::string verdict = delta_word (delta);
    return { format.label.empty () ? cell (user (metric)) :
                                     plain_cell (std::string (format.label)),
        value (number_at (delta, { "base" })), value (number_at (delta, { "target" })),
        plain_cell (change_text (delta, format)),
        cell (words (verdict), tone_of (verdict, "improved", "regressed")) };
}

/// What each `differences[].field` code is called.
constexpr auto DIFFERENCE_LABELS =
std::to_array<std::pair<std::string_view, std::string_view>> ({
{ "run_type", "Run type" },
{ "mode", "Mode" },
{ "concurrency", "Virtual users" },
{ "target_rps", "Target rate" },
{ "duration", "Duration" },
{ "stream_caps", "Stream caps" },
{ "retry_after", "Retry-After back-off" },
{ "status", "Status" },
{ "http_version", "HTTP version" },
{ "data_file", "Data file" },
{ "request", "Request" },
{ "compression", "Compression" },
{ "expect_continue", "Expect: 100-continue" },
});

ReportText difference_line (const ordered& difference) {
    const std::string field = text_at (difference, { "field" });
    const auto found        = std::ranges::find (DIFFERENCE_LABELS, field,
    &std::pair<std::string_view, std::string_view>::first);
    const ReportText label  = found == DIFFERENCE_LABELS.end () ?
    user (field) :
    words (std::string (found->second));
    return label + ": " + user (text_at (difference, { "base" })) +
    " in the base run, " + user (text_at (difference, { "target" })) + " in this one";
}

/// Empty when the document holds no comparison.
std::optional<ReportComparison> comparison_of (const ordered& document) {
    const ordered& comparison = member (document, "comparison");
    if (!comparison.is_object ()) {
        return std::nullopt;
    }
    ReportComparison out;
    out.base_reference = user (text_at (comparison, { "baseReference" }));
    out.table = { { "Metric", "Base", "This run", "Change", "Result" }, {} };
    const ordered& deltas = member (comparison, "deltas");
    if (deltas.is_array ()) {
        std::ranges::transform (deltas, std::back_inserter (out.table.rows), delta_row);
    }
    const ordered& differences = member (comparison, "differences");
    if (differences.is_array ()) {
        std::ranges::transform (
        differences, std::back_inserter (out.differences), difference_line);
    }
    if (!out.differences.empty ()) {
        out.caveat =
        "The two runs were not set up the same way, so these changes "
        "may not be like for like:";
    }
    return out;
}

// --- capacity --------------------------------------------------------------------------------------------------------

struct StopReason {
    std::string_view key;
    std::string_view label;
    /// The detail of a stop whose wording does not depend on the report.
    std::string_view fixed_detail;
};

/// The app's `STOP_REASONS` and `FIXED_DETAILS`
/// (`components/shared/capacityStop.ts`): both lists word the same stops, so a
/// change to one is a change to the other. A reason not here keeps its raw key,
/// as in the app.
constexpr auto STOP_REASONS = std::to_array<StopReason> ({
{ "slo_exceeded", "Latency budget exceeded", "" },
{ "errors_exceeded", "Errors exceeded the limit", "" },
{ "plateau", "Throughput plateaued", "" },
{ "cap_reached", "Reached the virtual user ceiling", "The target held its budget all the way up. Raise the ceiling to find the limit." },
{ "deadline", "Ran out of time", "The run's deadline passed before the search found a limit." },
{ "stopped", "Stopped by hand", "The run was stopped before the search reached a conclusion." },
});

const StopReason* find_stop_reason (std::string_view key) {
    const auto found = std::ranges::find (STOP_REASONS, key, &StopReason::key);
    return found == STOP_REASONS.end () ? nullptr : &*found;
}

/// A search that ran out of ceiling, time or patience: its best level is a
/// floor, not a limit (the app's `OPEN_ENDED_STOPS`).
bool is_open_ended_stop (std::string_view stop) {
    return stop == "cap_reached" || stop == "deadline" || stop == "stopped";
}

/// The stops with no field naming the level that was open when they hit.
bool is_interrupted_stop (std::string_view stop) {
    return stop == "deadline" || stop == "stopped";
}

/// A figure of @p capacity spelled by @p spell with @p unit, or `-`.
std::string capacity_figure (const ordered& capacity,
std::string_view key,
std::string (*spell) (double),
std::string_view unit = {}) {
    const auto value = number_at (capacity, { key });
    return value ? with_unit (spell (*value), unit) : std::string (ABSENT);
}

std::string capacity_ms (const ordered& capacity, std::string_view key) {
    return capacity_figure (capacity, key, format_run_figure, " ms");
}

std::string users_text (double count) {
    return format_run_count (count) + ' ' + virtual_users_noun (count);
}

/// `41 virtual users`, or `-` for a level the search did not report.
std::string users_figure (const ordered& capacity, std::string_view key) {
    const auto count = number_at (capacity, { key });
    return count ? users_text (*count) : std::string (ABSENT);
}

/// `14 req/s, p99 41 ms` for the level whose three figures are named by the
/// keys.
std::string level_reading (const ordered& capacity, std::string_view rps_key, std::string_view p99_key) {
    return capacity_figure (capacity, rps_key, format_run_figure, " req/s") +
    ", p99 " + capacity_ms (capacity, p99_key);
}

bool has_levels (const ordered& capacity) {
    const ordered& levels = member (capacity, "levels");
    return levels.is_array () && !levels.empty ();
}

/// Where throughput stopped growing; a plateau stored before `saturation*`
/// existed names no level.
std::string plateau_headline (const ordered& capacity) {
    if (!number_at (capacity, { "saturationConcurrency" }) ||
    !number_at (capacity, { "saturationRps" }) ||
    !number_at (capacity, { "saturationP99Ms" })) {
        return "Throughput stopped growing. More only queued.";
    }
    return "Throughput stopped growing at " +
    users_figure (capacity, "saturationConcurrency") + " (" +
    level_reading (capacity, "saturationRps", "saturationP99Ms") + "). More only queued.";
}

/// No level held: the first one the search tried was already over.
std::string no_level_headline (const ordered& capacity, std::string_view stop) {
    if (stop == "errors_exceeded") {
        return "No level stayed under the error limit - the target was already "
               "over "
               "it at the fewest virtual users the search tried.";
    }
    return "No level met the " + capacity_ms (capacity, "sloMs") +
    " budget - the target was already over it at the fewest virtual users the "
    "search tried.";
}

/// A floor: the target held this much and the search stopped for a reason of
/// its own.
std::string open_ended_headline (const ordered& capacity, std::string_view stop) {
    return "At least " + users_figure (capacity, "maxHealthyConcurrency") +
    " held the budget (" + level_reading (capacity, "maxHealthyRps", "p99AtMaxHealthyMs") +
    "). The search did not find a limit." +
    (is_interrupted_stop (stop) ? " The next level was still being measured." : "");
}

std::string sustained_headline (const ordered& capacity) {
    return "Sustained " + users_figure (capacity, "maxHealthyConcurrency") + " at " +
    capacity_figure (capacity, "maxHealthyRps", format_run_figure, " req/s") +
    ", with a p99 of " + capacity_ms (capacity, "p99AtMaxHealthyMs") +
    " against a " + capacity_ms (capacity, "sloMs") + " budget.";
}

/// What the search found, chosen the way the app's `headlineKind` chooses it:
/// the same `maxHealthy*` figures are a measured capacity when the target gave
/// out, a floor when the search ran out of ceiling or time, and an overshoot
/// when throughput plateaued.
std::string capacity_headline (const ordered& capacity, std::string_view stop) {
    if (!has_levels (capacity)) {
        return "The search ended before it finished measuring a single level, "
               "so it "
               "has nothing to report about this target. Give the run longer "
               "than "
               "one step, or shorten the step.";
    }
    if (stop == "plateau") {
        return plateau_headline (capacity);
    }
    if (!number_at (capacity, { "maxHealthyConcurrency" })) {
        return no_level_headline (capacity, stop);
    }
    return is_open_ended_stop (stop) ? open_ended_headline (capacity, stop) :
                                       sustained_headline (capacity);
}

/// What was measured at the knee: the error share when errors ended the search,
/// the p99 otherwise, each only when the document holds it.
std::string knee_evidence (const ordered& capacity, std::string_view stop) {
    if (const auto errors = number_at (capacity, { "kneeErrorPct" });
    stop == "errors_exceeded" && errors) {
        return ", where " + format_run_percent (*errors) + "% of requests failed";
    }
    if (const auto p99 = number_at (capacity, { "kneeP99Ms" })) {
        return ", where p99 reached " + format_run_figure (*p99) + " ms";
    }
    return {};
}

/// Where the limit sits. With a held level beside it the knee is half of a
/// bracket; without one the first level tried already gave out.
std::string knee_sentence (const ordered& capacity, std::string_view stop, double knee) {
    const std::string evidence = knee_evidence (capacity, stop) + '.';
    const auto held = number_at (capacity, { "maxHealthyConcurrency" });
    if (!held) {
        return "It gave out at " + users_text (knee) + evidence;
    }
    return "The limit lies between " + format_run_count (*held) + " and " +
    users_text (knee) + ": it held " + format_run_count (*held) +
    " and gave out at " + format_run_count (knee) + evidence;
}

/// A breach is a verdict only once the search has measured the level twice; each
/// measurement is one step of the level, so the step length is the one duration
/// the sentence can name.
ReportText consecutive_measurements (const ReportText& step_length) {
    ReportText out = "two consecutive measurements of the level";
    if (!step_length.empty ()) {
        out += " (each " + step_length + " long)";
    }
    return out;
}

ReportText errors_detail (const ordered& capacity, const ReportText& step_length) {
    const auto limit = number_at (capacity, { "maxErrorPct" });
    ReportText lead  = limit ?
    words ("More than " + format_run_figure (*limit) + "% of requests failed across ") :
    ReportText ("More requests failed than the limit allows across ");
    return lead + consecutive_measurements (step_length) + ".";
}

/// Quotes the p99 rise only when the document proves one: the saturation
/// level's p99 against the last level tried.
std::string plateau_detail (const ordered& capacity) {
    const std::string lead =
    "More virtual users stopped buying more throughput";
    const auto saturated  = number_at (capacity, { "saturationP99Ms" });
    const ordered& levels = member (capacity, "levels");
    const auto last =
    has_levels (capacity) ? number_at (levels.back (), { "p99Ms" }) : std::nullopt;
    if (!saturated || !last || *last <= *saturated) {
        return lead + ".";
    }
    return lead + "; p99 stayed inside the budget but rose from " +
    format_run_figure (*saturated) + " ms to " + format_run_figure (*last) + " ms.";
}

/// The line under the headline: why the search stopped, in the document's own
/// figures. Empty for a reason with no words.
ReportText capacity_detail (const ordered& capacity,
std::string_view stop,
const ReportText& step_length) {
    if (stop == "slo_exceeded") {
        return "p99 stayed above the budget across " +
        consecutive_measurements (step_length) + ".";
    }
    if (stop == "errors_exceeded") {
        return errors_detail (capacity, step_length);
    }
    if (stop == "plateau") {
        return words (plateau_detail (capacity));
    }
    const StopReason* reason = find_stop_reason (stop);
    return reason == nullptr ? ReportText () : words (std::string (reason->fixed_detail));
}

/// `Budget: p99 <= 200 ms; error limit: 1.0%; step length: 5s`, naming only
/// what the document records.
ReportText capacity_limits (const ordered& capacity, const ReportText& step_length) {
    std::vector<ReportText> parts;
    if (number_at (capacity, { "sloMs" })) {
        parts.push_back (words ("Budget: p99 <= " + capacity_ms (capacity, "sloMs")));
    }
    if (number_at (capacity, { "maxErrorPct" })) {
        parts.push_back (words ("error limit: " +
        capacity_figure (capacity, "maxErrorPct", format_run_percent, "%")));
    }
    if (!step_length.empty ()) {
        parts.push_back ("step length: " + step_length);
    }
    ReportText out;
    for (const ReportText& part : parts) {
        out += out.empty () ? part : "; " + part;
    }
    return out;
}

/// Which optional columns the levels table has: a run stored before errors were
/// judged has no `errorPct` on any level, and its column would be empty cells.
struct LevelColumns {
    bool errors  = false;
    bool samples = false;
};

LevelColumns level_columns (const ordered& levels) {
    const auto carries = [&levels] (std::string_view key) {
        return std::ranges::any_of (levels,
        [key] (const ordered& level) { return member (level, key).is_number (); });
    };
    return { carries ("errorPct"), carries ("samples") };
}

/// The concurrency, marked when an earlier level measured it already: the
/// search re-measures a level after one bad measurement, and that repeat is the
/// audit trail, not a duplicate.
ReportCell level_concurrency_cell (const ordered& level, std::vector<double>& seen) {
    const auto concurrency = number_at (level, { "concurrency" });
    if (!concurrency) {
        return cell (absent ());
    }
    const bool repeated = std::ranges::find (seen, *concurrency) != seen.end ();
    seen.push_back (*concurrency);
    return plain_cell (
    format_run_count (*concurrency) + (repeated ? " (re-measured)" : ""));
}

/// A figure with the words that flag it when @p over holds; colour never
/// carries it alone.
ReportCell flagged_cell (const std::optional<double>& value,
std::string (*spell) (double),
bool over,
std::string_view flag) {
    if (!value) {
        return cell (absent ());
    }
    return cell (words (spell (*value) + (over ? " (" + std::string (flag) + ")" : "")),
    over ? Tone::bad : Tone::neutral);
}

Row level_row (const ordered& level,
const ordered& capacity,
const LevelColumns& columns,
std::vector<double>& seen) {
    const auto p99         = number_at (level, { "p99Ms" });
    const auto slo         = number_at (capacity, { "sloMs" });
    const auto error_pct   = number_at (level, { "errorPct" });
    const auto error_limit = number_at (capacity, { "maxErrorPct" });
    Row row                = { level_concurrency_cell (level, seen),
        cell (figure_text (number_at (level, { "rps" }), format_run_figure)),
        flagged_cell (p99, format_run_figure, p99 && slo && *p99 > *slo, "over budget") };
    if (columns.errors) {
        row.push_back (flagged_cell (error_pct, format_run_percent,
        error_pct && error_limit && *error_pct > *error_limit, "over limit"));
    }
    if (columns.samples) {
        row.push_back (
        cell (figure_text (number_at (level, { "samples" }), format_run_count)));
    }
    return row;
}

Table capacity_levels (const ordered& capacity) {
    const ordered& levels = member (capacity, "levels");
    Table table{ { "Virtual users", "Throughput (req/s)", "p99 (ms)" }, {} };
    if (!levels.is_array ()) {
        return table;
    }
    const LevelColumns columns = level_columns (levels);
    if (columns.errors) {
        table.headers.emplace_back ("Errors (%)");
    }
    if (columns.samples) {
        table.headers.emplace_back ("Samples");
    }
    std::vector<double> seen;
    for (const ordered& level : levels) {
        table.rows.push_back (level_row (level, capacity, columns, seen));
    }
    return table;
}

/// Empty when the document holds no capacity section.
std::optional<ReportCapacity> capacity_of (const ordered& document) {
    const ordered& capacity = at_path (document, { "report", "capacity" });
    if (!capacity.is_object ()) {
        return std::nullopt;
    }
    const std::string stop       = text_at (capacity, { "stopReason" });
    const ReportText step_length = step_length_text (document);
    const StopReason* reason     = find_stop_reason (stop);
    ReportCapacity out;
    out.stop     = reason == nullptr ? text_or_absent (user (stop)) :
                                       words (std::string (reason->label));
    out.headline = words (capacity_headline (capacity, stop));
    if (const auto knee = number_at (capacity, { "kneeConcurrency" })) {
        out.knee = words (knee_sentence (capacity, stop, *knee));
    }
    out.detail = capacity_detail (capacity, stop, step_length);
    out.limits = capacity_limits (capacity, step_length);
    out.levels = capacity_levels (capacity);
    return out;
}

// --- sequence ---------------------------------------------------------------------------------------------------------

/// `2,105 iterations started, 2,100 completed, 3 abandoned, 2 cut short`. The
/// cut-short count is derived as the app derives it: started and neither
/// completed nor abandoned by a step that got no response, clamped at none.
ReportText iterations_text (const ordered& scenario) {
    const auto started = number_at (scenario, { "iterations" });
    if (!started) {
        return {};
    }
    const auto completed = number_at (scenario, { "iterationsCompleted" });
    const double abandoned =
    number_at (scenario, { "iterationsAbandoned" }).value_or (0);
    std::string out = format_run_count (*started) +
    (*started == 1 ? " iteration" : " iterations") + " started";
    if (completed) {
        out += ", " + format_run_count (*completed) + " completed";
    }
    if (abandoned > 0) {
        out += ", " + format_run_count (abandoned) + " abandoned";
    }
    if (const double cut_short = *started - completed.value_or (*started) - abandoned;
    completed && cut_short > 0) {
        out += ", " + format_run_count (cut_short) + " cut short";
    }
    return words (std::move (out));
}

/// The inline assertion outcomes of one step: `assert.*` elements, `script.*`
/// ones whose `pm.test` calls ran inline, and a required extractor's misses,
/// each failing the step as a failed assertion does. A script the engine only
/// replays afterwards is `deferred`, with no pass or fail count here.
struct AssertionTally {
    bool counted    = false;
    double passed   = 0;
    double failed   = 0;
    double deferred = 0;
};

/// How often @p element, a required extractor, found nothing; 0 for any
/// other element. Its hits are extractions, not assertions, and add nothing.
double required_misses (const ordered& element) {
    const ordered& required = member (element, "required");
    if (!required.is_boolean () || !required.get<bool> ()) {
        return 0;
    }
    return number_at (element, { "missing" }).value_or (0);
}

AssertionTally assertions_of (const ordered& step) {
    AssertionTally tally;
    const ordered& elements = member (step, "elements");
    if (!elements.is_array ()) {
        return tally;
    }
    for (const ordered& element : elements) {
        if (const double misses = required_misses (element); misses > 0) {
            tally.counted = true;
            tally.failed += misses;
            continue;
        }
        const std::string kind = text_at (element, { "kind" });
        if (!kind.starts_with ("assert.") && !kind.starts_with ("script.")) {
            continue;
        }
        tally.counted = true;
        tally.passed += number_at (element, { "passed" }).value_or (0);
        // An assertion or script that threw failed it too (#3051).
        tally.failed += number_at (element, { "failed" }).value_or (0) +
        number_at (element, { "error" }).value_or (0);
        tally.deferred += number_at (element, { "deferred" }).value_or (0);
    }
    return tally;
}

ReportCell assertions_cell (const AssertionTally& tally) {
    if (!tally.counted) {
        return cell (absent ());
    }
    if (tally.passed + tally.failed == 0 && tally.deferred > 0) {
        return plain_cell ("deferred to a post-run replay");
    }
    return cell (words (format_run_count (tally.passed) + " passed, " +
                 format_run_count (tally.failed) + " failed"),
    tally.failed > 0 ? Tone::bad : Tone::neutral);
}

ReportCell percentile_cell (const ordered& source, std::string_view key) {
    return cell (figure_text (number_at (source, { "latency", key }), format_run_figure));
}

ReportCell count_cell (const ordered& source, std::string_view key) {
    return cell (figure_text (number_at (source, { key }), format_run_count));
}

/// The step's name, or its position when the document names none.
ReportText step_name (const ordered& step, std::size_t position) {
    if (std::string name = text_at (step, { "name" }); !name.empty ()) {
        return user (std::move (name));
    }
    const double index =
    number_at (step, { "index" }).value_or (static_cast<double> (position));
    return words ("Step " + format_run_count (index + 1));
}

/// @ref step_name, followed by an `mcp` step's call in parentheses (#3829).
ReportText step_label (const ordered& step, std::size_t position) {
    ReportText name   = step_name (step, position);
    std::string label = text_at (step, { "label" });
    if (label.empty ()) {
        return name;
    }
    return name + words (" (") + user (std::move (label)) + words (")");
}

Row step_row (const ordered& step, std::size_t position) {
    return { cell (step_label (step, position)), count_cell (step, "executed"),
        count_cell (step, "errors"), assertions_cell (assertions_of (step)),
        percentile_cell (step, "p50"), percentile_cell (step, "p95"),
        percentile_cell (step, "p99") };
}

Row transaction_row (const ordered& transaction, std::size_t /*position*/) {
    return { cell (user (text_at (transaction, { "name" }))),
        count_cell (transaction, "count"), count_cell (transaction, "errors"),
        percentile_cell (transaction, "p50"), percentile_cell (transaction, "p95"),
        percentile_cell (transaction, "p99") };
}

/// @p table filled from @p items in document order, cut to
/// @ref MAX_SEQUENCE_ROWS with the rest named in one `and N more <noun>s` row;
/// @p noun is the singular.
Table folded_table (Table table,
const ordered& items,
Row (*row_of) (const ordered&, std::size_t),
std::string_view noun) {
    if (!items.is_array ()) {
        return table;
    }
    for (std::size_t at = 0; at < items.size () && at < MAX_SEQUENCE_ROWS; ++at) {
        table.rows.push_back (row_of (items[at], at));
    }
    if (items.size () > MAX_SEQUENCE_ROWS) {
        const std::size_t hidden = items.size () - MAX_SEQUENCE_ROWS;
        Row fold (table.headers.size ());
        fold.front () =
        plain_cell ("and " + format_run_count (static_cast<double> (hidden)) +
        " more " + std::string (noun) + (hidden == 1 ? "" : "s"));
        table.rows.push_back (std::move (fold));
    }
    return table;
}

Table steps_table (const ordered& scenario) {
    return folded_table (
    { { "Step", "Executed", "Errors", "Assertions", "p50 (ms)", "p95 (ms)", "p99 (ms)" }, {} },
    member (scenario, "steps"), step_row, "step");
}

Table transactions_table (const ordered& scenario) {
    return folded_table (
    { { "Transaction", "Count", "Errors", "p50 (ms)", "p95 (ms)", "p99 (ms)" }, {} },
    member (scenario, "transactions"), transaction_row, "transaction");
}

/// Empty when the run is not a scenario run, or the document says nothing about
/// its iterations or steps.
std::optional<ReportSequence> sequence_of (const ordered& document) {
    const ordered& scenario = scenario_of (document);
    if (!scenario.is_object ()) {
        return std::nullopt;
    }
    ReportSequence out;
    out.iterations = iterations_text (scenario);
    out.steps      = steps_table (scenario);
    if (out.iterations.empty () && out.steps.rows.empty ()) {
        return std::nullopt;
    }
    return out;
}

// --- contract ---------------------------------------------------------------------------------------------------------

/// `1 response`, `2 responses`, or `-` for a count the document lacks.
std::string counted (const std::optional<double>& count, std::string_view noun) {
    if (!count) {
        return std::string (ABSENT) + ' ' + std::string (noun) + 's';
    }
    return format_run_count (*count) + ' ' + std::string (noun) + (*count == 1 ? "" : "s");
}

std::string count_or_dash (const ordered& source, std::string_view key) {
    const auto count = number_at (source, { key });
    return count ? format_run_count (*count) : std::string (ABSENT);
}

/// `3 of 5 operations covered`; empty when the document holds neither figure.
std::string operations_covered_sentence (const ordered& coverage) {
    if (!number_at (coverage, { "operationsCovered" }) &&
    !number_at (coverage, { "operationsTotal" })) {
        return {};
    }
    return count_or_dash (coverage, "operationsCovered") + " of " +
    count_or_dash (coverage, "operationsTotal") + " operations covered";
}

/// `declared-response coverage 80.0% (8 of 10)`, the percentage the document
/// holds; empty when it holds none.
std::string declared_responses_sentence (const ordered& coverage) {
    const auto pct = number_at (coverage, { "declaredResponseCoveragePct" });
    if (!pct) {
        return {};
    }
    std::string out = "declared-response coverage " + format_run_percent (*pct) + '%';
    if (number_at (coverage, { "declaredResponsesHit" }) &&
    number_at (coverage, { "declaredResponsesTotal" })) {
        out += " (" + count_or_dash (coverage, "declaredResponsesHit") +
        " of " + count_or_dash (coverage, "declaredResponsesTotal") + ')';
    }
    return out;
}

/// Empty when the document holds no coverage figure.
ReportText coverage_text (const ordered& coverage) {
    std::string out;
    for (const std::string& sentence : { operations_covered_sentence (coverage),
         declared_responses_sentence (coverage) }) {
        if (!sentence.empty ()) {
            out += (out.empty () ? "Coverage: " : "; ") + sentence;
        }
    }
    return out.empty () ? ReportText () : words (out + '.');
}

/// A load run's check walks a reservoir of the responses it stored, so its
/// figures describe a sample unless the document says `exact`.
ReportText validation_text (const ordered& validation) {
    const ordered& exact_flag = member (validation, "exact");
    const bool exact   = exact_flag.is_boolean () && exact_flag.get<bool> ();
    const auto sampled = number_at (validation, { "sampled" });
    const auto checked = number_at (validation, { "checked" });
    const std::string unchecked = sampled && checked ?
    format_run_count (std::max (*sampled - *checked, 0.0)) :
    std::string (ABSENT);
    return words ("Schema validation (" +
    std::string (exact ? "every step checked" : "sampled") +
    "): " + counted (sampled, "response") + (exact ? "" : " sampled") + ", " +
    count_or_dash (validation, "checked") + " checked (" +
    count_or_dash (validation, "valid") + " valid, " +
    count_or_dash (validation, "failed") + " failed), " + unchecked + " unchecked.");
}

struct UncheckedReason {
    std::string_view key;
    std::string_view label;
};

/// The app's `UNCHECKED_REASONS` (`response-viewer/validation-reasons.ts`),
/// shortened to fit a clause. A code not here keeps its raw key, as an engine
/// newer than this one may send it.
constexpr auto UNCHECKED_REASONS = std::to_array<UncheckedReason> ({
{ "no_operation", "request not bound to an operation" },
{ "no_index", "document carries no response schemas" },
{ "hash_mismatch", "document changed since the collection was bound" },
{ "never_stamped", "binding never recorded a document version" },
{ "operation_not_declared", "operation no longer declared" },
{ "no_schema_for_status", "no schema for the status" },
{ "no_schema_for_content_type", "no schema for the content type" },
{ "no_response", "no response to check" },
{ "body_not_json", "body is not JSON or nests too deeply" },
});

/// How many reasons are named before the rest are counted.
constexpr std::size_t MAX_UNCHECKED_REASONS = 3;

ReportText unchecked_reason_label (const std::string& key) {
    const auto found = std::ranges::find (UNCHECKED_REASONS, key, &UncheckedReason::key);
    return found == UNCHECKED_REASONS.end () ? user (key) :
                                               words (std::string (found->label));
}

/// `Unchecked: body is not JSON (4), no schema for the status (2) and 1 more
/// reason.` - the commonest first, ties in document order. Empty when no
/// response went unchecked.
ReportText unchecked_text (const ordered& validation) {
    const ordered& reasons = member (validation, "uncheckedReasons");
    std::vector<std::pair<std::string, double>> counts;
    if (reasons.is_object ()) {
        for (const auto& [key, count] : reasons.items ()) {
            if (count.is_number () && count.get<double> () > 0) {
                counts.emplace_back (key, count.get<double> ());
            }
        }
    }
    if (counts.empty ()) {
        return {};
    }
    std::ranges::stable_sort (
    counts, std::ranges::greater (), &std::pair<std::string, double>::second);
    ReportText out = "Unchecked: ";
    for (std::size_t at = 0; at < counts.size () && at < MAX_UNCHECKED_REASONS; ++at) {
        out += (at == 0 ? ReportText () : ReportText (", ")) +
        unchecked_reason_label (counts[at].first) +
        words (" (" + format_run_count (counts[at].second) + ')');
    }
    if (counts.size () > MAX_UNCHECKED_REASONS) {
        const std::size_t hidden = counts.size () - MAX_UNCHECKED_REASONS;
        out += words (" and " + format_run_count (static_cast<double> (hidden)) +
        " more reason" + (hidden == 1 ? "" : "s"));
    }
    return out + ".";
}

/// `GET /pets/{id}`: the method and path are the author's text.
Row operation_row (const ordered& operation, std::size_t /*position*/) {
    const std::string id = text_at (operation, { "operationId" });
    const auto count_of  = [&operation] (std::string_view key) {
        const ordered& names = member (operation, key);
        return plain_cell (format_run_count (
        names.is_array () ? static_cast<double> (names.size ()) : 0));
    };
    return { cell (user (text_at (operation, { "method" }) + ' ' +
             text_at (operation, { "path" }))),
        cell (id.empty () ? absent () : user (id)), count_cell (operation, "sent"),
        count_of ("declaredHit"), count_of ("declaredMissed") };
}

Table operations_table (const ordered& coverage) {
    return folded_table (
    { { "Operation", "Id", "Sent", "Declared hit", "Declared missed" }, {} },
    member (coverage, "operations"), operation_row, "operation");
}

/// Empty when the document holds neither section: a run of a collection that
/// binds no document has nothing to say about a contract.
std::optional<ReportContract> contract_of (const ordered& document) {
    const ordered& coverage = at_path (document, { "report", "coverage" });
    const ordered& validation = at_path (document, { "report", "schemaValidation" });
    ReportContract out;
    if (coverage.is_object ()) {
        out.coverage   = coverage_text (coverage);
        out.operations = operations_table (coverage);
    }
    if (validation.is_object ()) {
        out.validation = validation_text (validation);
        out.unchecked  = unchecked_text (validation);
    }
    if (out.coverage.empty () && out.validation.empty () && out.operations.rows.empty ()) {
        return std::nullopt;
    }
    return out;
}

// --- warnings -------------------------------------------------------------------------------------------------------------

ReportText warning_names (const ordered& names) {
    ReportText listed;
    for (std::size_t at = 0; at < names.size () && at < MAX_WARNING_NAMES; ++at) {
        const ordered& name = names[at];
        if (at > 0) {
            listed += ", ";
        }
        listed += name.is_string () ? user (name.get<std::string> ()) : absent ();
    }
    if (names.size () > MAX_WARNING_NAMES) {
        listed += words (" and " +
        format_run_count (static_cast<double> (names.size () - MAX_WARNING_NAMES)) + " more");
    }
    return listed;
}

/// Whether @p message already ends with `: ` and every name joined by `, `, as
/// `build_run_warnings` (`run_manager.cpp`) writes an unresolved-variable
/// warning. Raw strings are compared, before any escaping, and only the exact
/// tail counts, so a message that cites a name in passing still gets the list.
bool message_ends_with_names (const std::string& message, const ordered& names) {
    std::string tail = ": ";
    for (std::size_t at = 0; at < names.size (); ++at) {
        if (!names[at].is_string ()) {
            return false;
        }
        tail += (at == 0 ? "" : ", ") + names[at].get<std::string> ();
    }
    return message.ends_with (tail);
}

ReportText warning_line (const ordered& warning) {
    const std::string message = text_at (warning, { "message" });
    ReportText line           = user (message);
    if (const std::string hint = text_at (warning, { "hint" }); !hint.empty ()) {
        line += " " + user (hint);
    }
    if (const std::string code = text_at (warning, { "code" }); !code.empty ()) {
        line += " (" + user (code) + ")";
    }
    const ordered& names = member (warning, "names");
    if (names.is_array () && !names.empty () && !message_ends_with_names (message, names)) {
        line += ": " + warning_names (names);
    }
    return line;
}

/// Empty when the report carries no warning.
std::vector<ReportText> warning_lines (const ordered& document) {
    const ordered& warnings = at_path (document, { "report", "warnings" });
    std::vector<ReportText> lines;
    if (!warnings.is_array ()) {
        return lines;
    }
    for (std::size_t at = 0; at < warnings.size () && at < MAX_WARNINGS; ++at) {
        lines.push_back (warning_line (warnings[at]));
    }
    if (warnings.size () > MAX_WARNINGS) {
        lines.push_back (words ("and " +
        format_run_count (static_cast<double> (warnings.size () - MAX_WARNINGS)) + " more"));
    }
    return lines;
}

ReportText footer_of (const ordered& document) {
    const std::string version = text_at (document, { "engineVersion" });
    return "Generated by Vayu" +
    (version.empty () ? ReportText () : " " + user (version)) +
    ". No request or response data is included.";
}

} // namespace

ReportView build_run_report_view (const ordered& document) {
    const std::string reference = text_at (document, { "run", "reference" });
    const std::string title     = reference_title (reference);
    ReportView view;
    view.title     = title.empty () ? ReportText ("Load test") : user (title);
    view.reference = user (reference);
    view.verdict   = verdict_of (document);
    view.notices   = notices_of (document);
    view.run       = run_table (document);
    view.results   = results_table (document);
    view.latency   = latency_table (document);
    view.stream    = stream_report_of (document);
    view.capacity  = capacity_of (document);
    view.contract  = contract_of (document);
    view.sequence  = sequence_of (document);
    view.transactions = transactions_table (scenario_of (document));
    view.errors       = errors_table (document);
    view.comparison   = comparison_of (document);
    view.warnings     = warning_lines (document);
    view.footer       = footer_of (document);
    return view;
}

} // namespace vayu::core
