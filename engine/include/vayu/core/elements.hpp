#pragma once

/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @brief The element registry (#1513) and the pipeline that runs a compiled
 *        element at a phase of a step (#1514): the kind a behaviour attached to
 *        a request or collection at a phase of a step is, never a column
 *        (#1512).
 *
 * A kind is one translation unit under `engine/src/core/elements/`, whose
 * `make_*_kind()` names it, its config schema and (once a kind runs one) its
 * behaviour; `Registry::instance()` holds the fixed, explicit list of them
 * (`engine/src/core/elements/registry.cpp`), the one place a kind name maps to
 * code (the extensibility contract's rule 1 in #1512). A namespace-scope
 * self-registering static initialiser - #1512's own wording - is declined:
 * `engine/CLAUDE.md` requires nothing at namespace scope be built at run time,
 * because a throwing initialiser before `main` has no frame to catch it and no
 * defined order against another translation unit's. An explicit call list
 * inside `Registry::instance()`'s function-local static keeps the same "one new
 * file, one new line" cost #1512 asks for, on the same "explicit list, never a
 * glob" precedent `engine/tests/CMakeLists.txt` uses.
 */

#include <array>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <expected>
#include <functional>
#include <memory>
#include <mutex>
#include <nlohmann/json.hpp>
#include <optional>
#include <random>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include "vayu/core/constants.hpp"
#include "vayu/core/custom_metric_type.hpp"
#include "vayu/http/sse_parser.hpp"
#include "vayu/types.hpp"

namespace vayu::core {

struct ScenarioPlan;
struct TimersOverride;

/**
 * @brief Cross-instance shared clocks, one atomic per name (#1570) -
 *        `timer.pacing(perUser: false)`'s coordination for one cadence shared
 *        across every virtual user under a scenario load run, kept generic over
 *        what a "name" is so a future kind holding one *fixed interval* per
 *        name never needs a second one. A kind coordinating a fractional *rate*
 *        wants `SharedThroughputBudgets` below instead (#1571): a token
 *        bucket's debt is a `double` beside a timestamp, and no single
 *        compare-exchange swaps both.
 *
 * Sized once at construction from an explicit name list the caller already
 * knows - `std::atomic` is neither copyable nor movable, so growing this
 * afterwards is not an option - which keeps this type decoupled from
 * `ScenarioPlan` / `CompiledElement`: the scan for which names need a clock
 * lives with whoever builds that list (`ScenarioLoadState`'s constructor,
 * `scenario_load.cpp`), not here. `advance` is a compare-exchange retry loop,
 * never a mutex: the load path's completion callback runs on every event-loop
 * worker at once, and nothing on it blocks for a lock.
 */
class SharedPacingClocks {
    public:
    explicit SharedPacingClocks (const std::vector<std::string>& names);

    /// Advances @p name's shared deadline by @p every_ms from wherever it
    /// currently stands (0 = never started - the first pass is never
    /// delayed, the same convention a per-VU clock uses) and returns the
    /// resulting wait, clamped to never negative. Returns 0 for a name this
    /// instance was not sized for, which does not happen in practice - the
    /// caller sizes this from exactly the names it will ever pass - but a
    /// defensive default costs less than a crash on a future caller's
    /// mistake.
    [[nodiscard]] int64_t advance (const std::string& name, int64_t every_ms, int64_t now_ms);

    private:
    std::vector<std::atomic<int64_t>> clocks_;
    std::unordered_map<std::string, size_t> index_of_id_;
};

/**
 * @brief Cross-instance shared rate budgets, one token bucket per name (issue
 *        #1571) - `timer.throughput(perUser: false)`'s coordination for one
 *        rate ("50 checkouts per minute across all users") shared by every
 *        virtual user of a scenario load run.
 *
 * The sibling of `SharedPacingClocks` above and sized the same way, from an
 * explicit name list the caller already knows, for the same reason: the scan
 * for which names need a budget lives with whoever knows what a plan is
 * (`shared_throughput_element_ids`, `scenario_load.cpp`), not here.
 *
 * Unlike that type this one is mutex-guarded rather than lock-free. Its state
 * is a fractional `double` beside a timestamp, which no single
 * compare-exchange can swap as a unit, and the alternatives - a seqlock, or
 * packing both into one 128-bit word - buy nothing measurable for a critical
 * section that is three arithmetic operations long and entered once per
 * completed step, not once per request. Correctness of the debt arithmetic is
 * what this type exists for; lock-freedom is not.
 */
class SharedThroughputBudgets {
    public:
    explicit SharedThroughputBudgets (const std::vector<std::string>& names);

    /**
     * Takes one slot of @p name's shared rate and returns how long the caller
     * must hold off before using it, clamped to never negative.
     *
     * Tokens accrue at @p target_rps between calls and the *fraction* left
     * over is carried - a rate of 3/s issues its slots 334ms, 333ms, 333ms
     * apart rather than losing a third of a slot every time.
     * Taking a slot the budget cannot yet afford drives the balance negative,
     * which is the reservation: the next caller waits out that debt plus its
     * own, so N virtual users claiming at once are spread across the rate
     * rather than all released together.
     *
     * A stretch with no claims at all banks at most one slot, so a run that
     * idles resumes at its configured rate instead of firing a burst it
     * "saved up". Returns 0 for a name this instance was not sized for or a
     * non-positive rate, on the same defensive-default rule
     * `SharedPacingClocks::advance` states.
     */
    [[nodiscard]] int64_t claim (const std::string& name, double target_rps, int64_t now_ms);

    private:
    struct Budget {
        std::mutex lock;
        /// Whole and fractional slots available; negative once claims have
        /// reserved further ahead than the rate has yet paid for.
        double balance = 1.0; // One free slot, so the first claim never waits.
        /// 0 until the first claim, which starts the clock rather than
        /// accruing a run's worth of tokens from an epoch timestamp.
        int64_t last_tick_ms = 0;
    };
    /// Sized exactly once at construction, like `SharedPacingClocks::clocks_`
    /// and for the same reason: `std::mutex` is neither copyable nor movable,
    /// so this vector can never be grown or reallocated afterwards.
    std::vector<Budget> budgets_;
    std::unordered_map<std::string, size_t> index_of_id_;
};

/**
 * The run-scoped, cross-virtual-user state a scenario load run hands to
 * `Element::scheduled_ready_delay_ms` (issues #1570, #1571). One struct rather
 * than a parameter per primitive: every kind that needs none of them ignores
 * one argument instead of gaining a new one each time a kind with its own
 * coordination shape is added, and the single call site
 * (`schedule_next_entry_wait`, `scenario_load.cpp`) fills it in once.
 *
 * Both `pacing` and `throughput` are null outside a scenario load run - no
 * other caller reaches this hook at all today - and a kind reading one must
 * say what it does without it (`timer.pacing` and `timer.throughput` both
 * fall back to no wait, which is what a run with no shared coordination
 * would produce).
 *
 * `timers_override` is the run's `elements.timers` override (issue #1498's
 * reopen): this hook runs before any step's `ElementContext` exists, so it
 * cannot read `ElementContext::timers_override` the way every other
 * `timer.*` kind's `apply` does - a kind that schedules through here must
 * consult this copy instead, through `apply_timers_override`, and check it
 * before doing anything else, so an `"off"` run books no wait and touches no
 * pacing state at all. `rng` (issue #1620) is the VU's own generator, for
 * `apply_timers_override`'s `Range` mode to draw from - the same
 * `std::mt19937_64` `ElementContext::rng` binds elsewhere, so a `Range`
 * override stays reproducible per #1498's `seed` contract whichever seam
 * drew it.
 */
struct SharedScheduleState {
    SharedPacingClocks* pacing            = nullptr;
    SharedThroughputBudgets* throughput   = nullptr;
    const TimersOverride* timers_override = nullptr;
    std::mt19937_64* rng                  = nullptr;
};

/**
 * One scope-spanning kind's first and last position in the plan (issue
 * #1515's `control.loop` / `control.transaction`): an element inherited from
 * a folder compiles once per member request, so each member's own instance
 * has to recognise "I am the folder's first member" or "I am its last"
 * independently. Keyed by the element's own `id` in `compute_element_spans`
 * (`scenario_plan.cpp`) - the same `id` string every one of a folder's
 * inherited members carries, since `compile_elements` compiles the same
 * source entry's `id` verbatim at each occurrence.
 */
struct ElementSpan {
    size_t first = 0;
    size_t last  = 0;
    /// `ScenarioStep::name` of `first` - what `control.loop` jumps back to
    /// through the same `resolve_next_step` a script's own `setNextRequest`
    /// resolves against, so a loop-back is an ordinary `Next` decision to
    /// every reader of the step list, not a second flow-control mechanism.
    std::string first_step_name;
};

/// The key `control.transaction`'s running-sum accumulator uses inside
/// `ElementContext::controller_state` (issue #1515), keyed by this element's
/// id and the current iteration so a later iteration - or an abandoned one -
/// never adds onto a stale total. The value is microseconds (#2387).
/// Exposed so a caller outside `core/elements` (`scenario_runner.cpp`'s and
/// `scenario_load.cpp`'s own `step.between` dispatch) can fold a
/// between-member `timer.*` wait into an *open* transaction's sum when its
/// config asks to (`includeTimers`, issue #1569), without either side
/// hardcoding the other's key format twice. Present only while the pass is
/// open: `settle_transactions` erases it when the pass closes.
[[nodiscard]] std::string transaction_sum_key (const std::string& element_id, size_t iteration);

/// The flag beside `transaction_sum_key`, keyed the same way: present once a
/// member of the open pass counted as an error (#3054).
[[nodiscard]] std::string
transaction_error_key (const std::string& element_id, size_t iteration);

/**
 * One shared counter pair per element whose registry kind declares
 * `supports_shared_state` and whose own config asks to share it
 * (`control.throughput`'s `perUser: false`, issue #1569 - JMeter's "All
 * threads" throughput mode: one budget for every virtual user of a scenario
 * load run, rather than one per user). Allocated up front from a scan of the
 * plan - never discovered mid-run - so a lookup is a hash-map read (built
 * once, at construction, and never mutated after, so concurrent reads need
 * no lock) plus one or two atomic operations on the found slot - the same
 * "no lock" bar `TransactionHistograms` holds itself to.
 */
class SharedThroughputCounters {
    public:
    explicit SharedThroughputCounters (const ScenarioPlan& plan);

    struct Counters {
        std::atomic<int64_t> count{ 0 };
        std::atomic<int64_t> carry{ 0 };
    };

    /// This element's shared slot, or null when its own config kept a
    /// per-VU counter instead - the caller falls back to `controller_state`.
    [[nodiscard]] Counters* find (const std::string& element_id);

    private:
    std::unordered_map<std::string, std::unique_ptr<Counters>> counters_;
};

/**
 * The run-level `elements.timers` override (issue #1498), read once at run
 * start (`RunContext`) and consulted by every `timer.*` kind's own wait
 * computation - never by the pipeline itself, which stays ignorant of what a
 * kind's config means. `AsConfigured` is the default: every `timer.*`
 * element runs its own stored config unchanged. `Off` silences every
 * `timer.*` element for the run. `Fixed` and `Range` replace every
 * `timer.*` element's own wait span with the same fixed value or uniform
 * range, whatever that element's own config says - the same "replaced, not
 * merged" rule `elements.scripts` already uses.
 */
struct TimersOverride {
    enum class Mode : std::uint8_t { AsConfigured, Off, Fixed, Range };
    Mode mode        = Mode::AsConfigured;
    int64_t fixed_ms = 0;
    int64_t min_ms   = 0;
    int64_t max_ms   = 0;
};

/**
 * One thing a script element said on one run of it (#3127): the error it
 * threw, a failing `pm.test` as `name: message`, or a console line. Each text
 * is already cut to `constants::script_validation::MAX_ELEMENT_MESSAGE_BYTES`.
 */
struct ElementMessage {
    enum class Kind : std::uint8_t { Error, Test, Console };
    Kind kind = Kind::Error;
    /// The console method; meaningful only for `Kind::Console`.
    vayu::ConsoleLevel level = vayu::ConsoleLevel::Log;
    std::string text;

    bool operator== (const ElementMessage&) const = default;
};

/// A kept message and how many times it was offered, the first offer
/// included: what a `DistinctMessageSample` reports once a run is done.
struct CountedMessage {
    ElementMessage message;
    size_t count = 0;

    bool operator== (const CountedMessage&) const = default;
};

/// Why `ElementContext::send_list_page` has no page to answer with (#3824).
struct ListPageFailure {
    /// What a person reads: the reply reader's failure class and message.
    std::string message;
    /// The run ended (a Stop, the caller leaving, a shutdown) while the page
    /// was in flight, which is no verdict about the list.
    bool cancelled = false;
};

/// @copydoc ElementContext::send_list_page
using ListPageSender =
std::function<std::expected<std::string, ListPageFailure> (const vayu::Request& page_request)>;

/// A paged list read to its end (`core::whole_snapshot_reply`, #3824):
/// nothing when the step's reply was the whole list, else one reply holding
/// every page's items, or why the list was not read to its end.
using WholeListReply = std::expected<std::optional<nlohmann::ordered_json>, ListPageFailure>;

/**
 * Everything a compiled element's `apply` reads and writes (issue #1514).
 *
 * Deliberately decoupled from `vayu::runtime::ScriptEngine` and from
 * `vayu::http::routes::ScriptVariableScopes`: those live one layer up (in
 * `vayu_core`'s http-adjacent code, which itself depends on `core/elements`),
 * so a script kind reaches them through callbacks its caller binds rather than
 * through a type this header would have to include and create a cycle with. A
 * declarative kind (`extract.*`, `assert.*`, `timer.think`) touches none of
 * the script fields at all.
 */
struct ElementContext {
    /// Mutable, before send in `step.before` and unchanged (already sent) in
    /// `step.after` - a kind that reads it in `step.after` is reading what
    /// went out, not what could still change.
    vayu::Request& request;
    /// Null in `step.before`; set once the send has answered.
    vayu::Response* response = nullptr;

    /// Runs @p script as this step's pre-request script, as `execute_exchange`
    /// does, and returns its result. Unset only in a context with no script
    /// slot at all (there is none today - both callers always bind this).
    std::function<vayu::ScriptResult (const std::string& script)> run_pre_script;
    std::function<vayu::ScriptResult (const std::string& script)> run_post_script;
    /// Where `script.pre` / `script.post` fold the result of the callbacks
    /// above, one level after another (#2522: appended and stamped with
    /// `element_scope`, never assigned, so a collection-level test survives
    /// the request's own script and an `assert.*` result or a controller's
    /// `control` written earlier survives a later script).
    vayu::ScriptResult& pre_script_result;
    vayu::ScriptResult& post_script_result;

    /// `extract.*`'s write, addressed by the schema's `scope` value
    /// (`"env"` | `"collection"` | `"globals"`) and variable name. The
    /// callback is the caller's: it knows which `ScriptVariableScopes` a
    /// design send or a sequential step's iteration is writing into.
    std::function<void (std::string_view scope, const std::string& name, const std::string& value)> set_variable;
    /// `extract.*`'s miss without a `default` (#3053): removes @p name from
    /// the scope `set_variable` writes and answers whether that scope held
    /// it. Every caller whose `set_variable` writes binds this beside it;
    /// unset where `set_variable` is a no-op.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::function<bool (std::string_view scope, const std::string& name)> unset_variable{};

    /// Polled by `timer.think`'s wait; returns true to abort it early (a
    /// design send has none - a single exchange has nothing to stop mid-wait -
    /// so only the sequential run's plan walk binds this).
    std::function<bool ()> should_stop;

    /// Resolves `{{name}}` tokens in @p text against this step's current
    /// variables - the same scopes and, under a data-driven run, the same
    /// row the request itself was bound against - through the caller's own
    /// `vayu::http::resolve_template`, never a copy of it here (issue
    /// #1515's `control.if` / `control.switch`, which read a condition or a
    /// dispatch variable that lives in config text rather than the request
    /// composition already resolved, and #3779's `assert.contains` `text` and
    /// `assert.jsonpath` `expected`). A token it cannot answer keeps its
    /// braces. Unset only where nothing needs it; a kind that needs an answer
    /// treats an unset hook as every token unanswered (`assert.*` fails
    /// naming it) rather than reading the template as typed.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::function<std::string (const std::string& text)> resolve_template{};

    /// This element's own `id`, set by `ElementPipeline::run` before every
    /// `apply` call - never by a kind itself (issue #1515). A controller
    /// that needs to recognise its own occurrence (`control.once`'s
    /// fire-once flag, `control.transaction`'s running sum) reads this
    /// rather than being handed its id as a constructor argument, so
    /// `Element::apply` keeps one signature for every kind.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::string element_id{};
    /// This element's `CompiledElement::scope`, set beside `element_id`:
    /// the level a script or assertion result is attributed to (#2522).
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::string element_scope{};
    /// 0-based, as `pm.info.iteration` reports it - unset (0) for a design
    /// send, which has no iteration to report. Read only by a kind whose
    /// state must reset every iteration (`control.transaction`'s
    /// per-iteration accumulator, `control.loop`'s per-iteration pass
    /// count), through a key this iteration number is folded into rather
    /// than a value `controller_state` is cleared for - clearing on an
    /// iteration boundary would erase `control.once`'s fire-once flag too,
    /// which must survive every iteration of a run.
    size_t iteration = 0;
    /// This step's position in the plan, unset for a design send (which
    /// resolves no plan at all). A scope-spanning kind reads it against
    /// `element_spans` to tell its folder's first member from its last;
    /// every other kind ignores it.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::optional<size_t> step_position{};
    /// The plan-wide first/last position of every scope-spanning element's
    /// id (issue #1515), computed once by `compute_element_spans` and
    /// shared read-only for the run's life. Null for a design send and for
    /// any plan that resolved no scope-spanning kind - neither needs one.
    const std::unordered_map<std::string, ElementSpan>* element_spans = nullptr;
    /// Where a kind's state must outlive one `apply` call and must not be
    /// shared between an inherited element's several independent occurrences
    /// (`control.once`'s fire-once flag, `control.throughput`'s producer-side
    /// counter, `control.transaction`'s running sum) - a fresh, empty map for a
    /// design send, one map for the whole sequential run (#1515's single
    /// implicit user), one map per virtual user under load, so one VU's count
    /// is never another's. Keyed by `element_id`, optionally folded with
    /// `iteration`. Null only where a caller resolves no element that reads it.
    /// A sibling of `pacing_state` below (#1498's identical shape for
    /// `timer.pacing`), kept separate rather than unified with it.
    std::unordered_map<std::string, int64_t>* controller_state = nullptr;
    /// Cross-VU counters for a kind whose config asked to share state across
    /// every virtual user of a scenario load run (issue #1569's
    /// `control.throughput` `perUser: false`), keyed by `element_id`. Null
    /// for a design send, the sequential run (whose single implicit user
    /// already makes `controller_state` above the "shared" instance) and any
    /// load run whose plan declared no element that asked to share - a kind
    /// that finds nothing here falls back to `controller_state`.
    SharedThroughputCounters* shared_controller_state = nullptr;

    /// True for the design send and the sequential run, where a `timer.*`
    /// kind's wait blocks the calling thread; false on a scenario load run's
    /// own producer/completion hooks, where blocking would stall the shared
    /// event loop and a kind must instead report its intended wait through
    /// `Element::scheduled_ready_delay_ms` for the caller to apply through
    /// `VirtualUser::ready_at_ms` (#1498).
    bool blocking_allowed = true;

    /// A run's seeded generator (#1498), for a `timer.*` kind whose wait is
    /// randomised and wants to be reproducible with the run's `elements.seed`.
    /// Null for a design send, which has no run and no seed to be reproducible
    /// against - a kind falls back to its own unseeded generator there.
    std::mt19937_64* rng = nullptr;

    /// Per-node "when did this node last start" state for `timer.pacing`
    /// (issue #1498), keyed by the pacing element's own id (stamped by
    /// `compile_elements` as `config._elementId`) - not by kind, since a
    /// step can carry more than one `timer.pacing` element on different
    /// scopes. Bound to a run-local map for the sequential run (one VU, one
    /// map, alive for the run's whole life) and to `VirtualUser`'s own map
    /// under load (one map per VU, so two users pacing the same folder never
    /// share a cadence). Null for a design send, where pacing cannot mean
    /// anything - a pacing element then always reports its first-ever
    /// occurrence and never waits.
    std::unordered_map<std::string, int64_t>* pacing_state = nullptr;

    /// The run's `elements.timers` override (issue #1498), or null for a
    /// design send, which has no run-level override to read. Read-only: a
    /// kind consults it, never writes it.
    const TimersOverride* timers_override = nullptr;

    /// `metric.record`'s write (issue #1500): records one named custom
    /// metric value into the run's `MetricsCollector`. Unset in a context
    /// with no run behind it - a bare design send has no collector to write
    /// into - which is what makes `metric.record` report `"skipped"` there
    /// rather than recording nowhere silently.
    std::function<void (const std::string& name, CustomMetricType type, double value)> record_metric;

    /// `script.setup` / `script.teardown` (#1499): runs @p script once, at
    /// `run.start` / `run.end`, against the run's own scopes rather than any
    /// step's. Trailing, like the `outcome_*` fields below, and for the same
    /// reason: no step-phase dispatch site sets either - only the two
    /// run-boundary dispatch sites bind them. `{}` is load-bearing on the same
    /// `Variable::created_at` precedent those fields cite.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::function<vayu::ScriptResult (const std::string& script)> run_setup_script{};
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::function<vayu::ScriptResult (const std::string& script)> run_teardown_script{};

    /// `assert.snapshot`'s follow-up request for the next page of a paged list
    /// (#3824): sends @p page_request, a copy of `request` with `params.cursor`
    /// set, the way the step's own send went, and answers that reply's final
    /// JSON-RPC response text. The binder adds the page's time to the step's
    /// response, so a step's latency is every page it read. Bound on every
    /// path but a streamed Send; under load the page blocks the event-loop
    /// worker for its time, as an inline `pm.sendRequest` does, which
    /// `blocking_allowed` does not govern (`vayu::http::LoadListPages`).
    /// Unset, a paged list fails its assertion rather than being compared on
    /// one page.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    ListPageSender send_list_page{};
    /// The paged list `whole_snapshot_reply` read for this step, beside the
    /// method it was read for: every reader of that list on the step (each
    /// `assert.snapshot`, `POST /execute`'s `snapshotList`) shares the one
    /// read, so no page is sent twice.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::optional<std::pair<std::string_view, WholeListReply>> whole_list{};

    /// One JSON parse of the response body, shared by every `extract.json` /
    /// `assert.jsonpath` / `metric.record` on the same step rather than paid
    /// per kind. Ordered, so a JSONPath wildcard visits members in the body's
    /// own order (#2459); compare a match against a plain `nlohmann::json` by
    /// converting it, because `ordered_json` object equality is
    /// order-sensitive. `body_parse_attempted` distinguishes "not tried yet"
    /// from "tried and the body was not JSON, or nested too deeply" so a
    /// second kind does not retry a parse that already failed.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::optional<nlohmann::ordered_json> parsed_body{};
    bool body_parse_attempted = false;
    /// `maxElementBodyBytes` - a response past this is not parsed, and every
    /// JSON-reading kind on the step reports the body unreadable
    /// (`constants::elements::BODY_UNREADABLE_MESSAGE`) rather than paying for
    /// (or failing on) a parse of an oversized body. A body that parses but
    /// nests past `constants::elements::MAX_BODY_DEPTH` is dropped the same
    /// way. The default is the config entry's own default; a caller that
    /// resolves the live setting (`EngineDefaults::max_element_body_bytes`,
    /// `ExchangeInputs::max_element_body_bytes`) overwrites it, the way every
    /// other config-backed `ElementContext` field here does.
    size_t max_body_bytes = vayu::core::constants::elements::MAX_BODY_BYTES;

    /// `sseMaxEventBytes`: one event's `data` is kept to this many bytes when
    /// `ensure_parsed_events` parses a streamed body, the bound
    /// `pm.response.events` reads the same stream with. A caller with the live
    /// setting (`ExchangeInputs::sse_limits`, `RunContext::sse_limits`)
    /// overwrites the default.
    size_t max_event_bytes = vayu::core::constants::sse::MAX_EVENT_BYTES;
    /// Every event of a streamed body, parsed once by `ensure_parsed_events`
    /// and shared by every `metric.record` `eventJsonpath` on the step. Never
    /// capped at `sseMaxStoredEvents`: the event a reader wants is usually the
    /// stream's last, which a stored-events cap is the first thing to drop.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::optional<std::vector<vayu::http::SseEvent>> parsed_events{};

    /// Filled by `Element::apply`, reset by `ElementPipeline::run` before each
    /// call and read back into the pushed `ElementOutcome` afterwards - the
    /// same "write through a bound reference, no return-shape per kind" split
    /// `ElementKind::compile` and `Element::apply` already use. The `{}` on
    /// each (not just a bare declaration) is load-bearing, on the
    /// `Variable::created_at` precedent: a designated-initializer call site
    /// that stops short of these trailing fields is otherwise a
    /// -Wmissing-field-initializers warning at every one of them.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::string outcome_status{}; ///< "ok" | "failed" | "missing" | "skipped" | "error"
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::optional<std::string> outcome_message{};
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::optional<int64_t> outcome_waited_ms{};
    /// Set only by a `control.transaction` close: the whole transaction in
    /// microseconds (#2387), which is what the runners record. A timer's
    /// wait never sets it, so it, not `outcome_waited_ms`, marks a close.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::optional<int64_t> outcome_duration_us{};
    /// Set only by the four `script.*` kinds: what this one script said.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::vector<ElementMessage> outcome_messages{};
    /// Set only by `script.setup` / `script.teardown`: the script's
    /// `pm.sendRequest` records (#3633). A step script's ride its slot instead.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::vector<nlohmann::json> outcome_script_requests{};
};

/**
 * The seven points of a step an element can run at (issue #1512's Model
 * section). Derived from a kind's registration, never stored on the element
 * instance itself.
 */
enum class Phase : std::uint8_t {
    RunStart,
    IterationStart,
    StepBefore,
    StepAfter,
    StepBetween,
    IterationEnd,
    RunEnd,
};

/**
 * Whether a compiled element runs inline on the load hot path, or is costly
 * enough (a `script.*` kind) that the load paths defer it to the replay by
 * default (#1495). A Declarative kind runs inline always, and one that sends
 * (`assert.snapshot` following a list page) blocks the event-loop worker for
 * that send, bounded by the request timeout and ended by a Stop.
 */
enum class HotPathClass : std::uint8_t {
    Declarative,
    Script,
};

/** A compiled, runnable behaviour. */
class Element {
    public:
    virtual ~Element ()                 = default;
    Element ()                          = default;
    Element (const Element&)            = delete;
    Element& operator= (const Element&) = delete;
    Element (Element&&)                 = delete;
    Element& operator= (Element&&)      = delete;

    [[nodiscard]] virtual Phase phase () const = 0;
    virtual void apply (ElementContext& ctx)   = 0;

    /**
     * Issue #1498: how long a scenario load run should hold the owning VU
     * back before this element's phase would otherwise dispatch it, or
     * `nullopt` for "nothing to schedule around" - the default every kind
     * but `timer.think` and `timer.pacing` keeps. Called by the load path's
     * own step-completion hook, before the VU is next considered ready, so a
     * kind that wants a non-blocking wait reports it here instead of
     * sleeping inside `apply` (a timer never blocks the load path; the one wait
     * that does is `assert.snapshot` following a list page, see
     * `send_list_page`). @p
     * pacing_state is the same per-VU map `ElementContext::pacing_state`
     * would bind for this VU; a kind that writes through it here must leave
     * `apply` free to run again without double-booking the wait. @p shared
     * (issues #1570, #1571) carries the cross-VU coordination a kind whose
     * own config asks for one cadence or one rate shared across every virtual
     * user (`timer.pacing` / `timer.throughput` with `perUser: false`) uses
     * instead of the per-VU map; its members are non-null on the load path,
     * which always constructs both from the plan even when nothing in it
     * needs either.
     */
    [[nodiscard]] virtual std::optional<int64_t> scheduled_ready_delay_ms (
    std::unordered_map<std::string, int64_t>& pacing_state,
    const SharedScheduleState& shared,
    int64_t now_ms) const {
        (void)pacing_state;
        (void)shared;
        (void)now_ms;
        return std::nullopt;
    }
};

/**
 * What the registry knows about one kind, independent of any element instance
 * - the catalogue `GET /elements/kinds` serves is this struct, one per
 * registered kind.
 */
struct ElementKind {
    std::string kind; // e.g. "assert.status"; validated, never displayed alone.
    int version = 1;
    std::vector<Phase> phases;
    nlohmann::json config_schema; // A JSON Schema `config` must validate against.
    std::string label;
    std::string description;
    std::string category;
    HotPathClass hot_path = HotPathClass::Declarative;
    // `script.setup` / `script.teardown` (#1499): true refuses the kind on a
    // request's own `elements`, both at validate time and in the catalogue
    // (`GET /elements/kinds`' `collectionOnly`), because a once-per-run
    // element attached to one request in the tree would run once per request
    // that happened to declare it rather than once per run - a question the
    // model has no answer for. Every other kind stays request-and-collection,
    // the default.
    bool collection_only = false;
    /// Whether this kind needs to know its own first/last occurrence across
    /// the folder it is inherited into (issue #1515's `control.loop` /
    /// `control.transaction`, which each compile once per member request and
    /// must recognise their own folder's boundary independently). Read by
    /// `compute_element_spans` through the registry, never a `kind ==`
    /// comparison outside `core/elements` (#1512's extensibility contract,
    /// rule 1).
    bool needs_span = false;
    /// Whether this kind redirects the plan walk in a way a scenario load run
    /// cannot follow. No kind sets it: `control.loop` and `control.switch`
    /// (#1515) jump on the load path's own mechanism (#1569).
    /// `find_load_incompatible_controller` (`scenario_load.cpp`) reads this -
    /// through the registry, never a `kind ==` comparison outside
    /// `core/elements` (#1512's extensibility contract, rule 1) - to refuse a
    /// load run carrying such a kind rather than silently running it once and
    /// ignoring what it asked for.
    bool jumps_or_repeats = false;
    /// Whether the plan compiler must track, across a whole iteration's step
    /// sequence, which occurrence of this kind's element id comes first
    /// (issue #1498). True only for `timer.pacing`: "the wait is measured
    /// from the previous start of the same node" needs to know which one
    /// occurrence - of the many a folder- or collection-scoped element is
    /// inherited into - is that node's actual start. Read by
    /// `scenario_plan.cpp` through the registry, never by a `kind ==`
    /// comparison, so the extensibility contract's rule 1 holds for a future
    /// kind that needs the same tracking. A sibling of `needs_span` above
    /// (which additionally needs the *last* occurrence, not only the
    /// first) rather than unified with it, for the same reason
    /// `controller_state` and `pacing_state` stay two fields above.
    bool tracks_scope_occurrence = false;
    /// Whether a config value can ask this kind's occurrences to share one
    /// counter across every virtual user of a scenario load run, rather than
    /// one per user (issue #1569's `control.throughput` `perUser: false`).
    /// Read by `SharedThroughputCounters`' own plan scan through the
    /// registry, never a `kind ==` comparison outside `core/elements`
    /// (#1512's extensibility contract, rule 1); the config key itself, not
    /// this flag alone, decides whether a given occurrence actually shares.
    bool supports_shared_state = false;
    /// Whether this kind can write a variable scope: every `script.*` kind
    /// (`pm.environment.set` and its kin) and every `extract.*` kind. Read by
    /// `scenario_plan.cpp` through the registry, never a `kind ==` comparison
    /// (#1512's extensibility contract, rule 1): a collection-run plan holding
    /// one, at a phase before some send, composes every step with its
    /// `{{names}}` left for the send (#2521), since an earlier step may have
    /// changed the value by then.
    bool writes_variables = false;
    /// A rule `config_schema` cannot express (a JSONPath that parses, a
    /// pattern RE2 compiles, one of several optional operands present), checked
    /// by `Registry::validate` only after the schema accepted the config.
    /// Returns the problem in the wording a client reads after
    /// `'<label>' (item N): `, or `nullopt` when the config is fine. Absent
    /// for a kind the schema alone covers.
    std::function<std::optional<std::string> (const nlohmann::json& config)> validate_config;
    // Absent for a kind that only validates (phase 0's `inherit.disable`);
    // present once a kind actually runs (#1514 onward).
    std::function<std::unique_ptr<Element> (const nlohmann::json& config)> compile;
};

/** Which stored row an `elements` array is being validated for (#1499): the
 *  one fact `collection_only` is checked against. */
enum class ElementOwner : std::uint8_t {
    Request,
    Collection,
};

/**
 * The one place a kind name maps to code (issue #1512's extensibility
 * contract, rule 1). A process-wide singleton behind a function-local static,
 * safe under the engine's worker-thread-per-connection model and free of the
 * static-initialisation-order problem a namespace-scope registry object would
 * have.
 */
class Registry {
    public:
    static Registry& instance ();

    /** Test-only: adds a kind beyond the fixed built-in list, e.g. `test.echo`. */
    void register_kind_for_test (ElementKind kind);

    [[nodiscard]] const ElementKind* find (const std::string& kind) const;
    [[nodiscard]] const std::vector<ElementKind>& kinds () const;

    /**
     * Validates the wire shape of an `elements` field: an array of objects,
     * each a known kind, each `config` against that kind's schema, with no
     * duplicate `id`, each honouring its kind's `collection_only` against
     * @p owner. Returns the first violation's message, or `nullopt` if the
     * whole array is well-formed - the same "pure validator, route converts
     * to a 400" split `core::validate_thresholds` uses.
     */
    [[nodiscard]] std::optional<std::string> validate (const nlohmann::json& elements,
    ElementOwner owner = ElementOwner::Request) const;

    Registry (const Registry&)            = delete;
    Registry& operator= (const Registry&) = delete;
    Registry (Registry&&)                 = delete;
    Registry& operator= (Registry&&)      = delete;

    private:
    Registry ()  = default;
    ~Registry () = default;

    void register_kind (ElementKind kind);

    std::vector<ElementKind> kinds_;
};

/** `GET /elements/kinds`' body: every registered kind, catalogue-shaped. */
[[nodiscard]] nlohmann::json elements_catalogue ();

/**
 * One compiled element's outcome, in the shape the step trace's `elements`
 * array and the `test.echo`-proved contract both serve (issue #1514).
 */
struct ElementOutcome {
    std::string id;
    std::string kind;
    /// `CompiledElement::name`; serialised only when non-empty.
    std::string name;
    nlohmann::json origin;
    /// `CompiledElement::required`; serialised only as `required: true`, so a
    /// reader can tell a miss that failed the step from one that did not.
    bool required = false;
    std::string status; ///< "ok" | "failed" | "missing" | "skipped" | "error"
    std::optional<std::string> message;
    std::optional<int64_t> waited_ms;
    /// A `"skipped"` whose element runs later, elsewhere (a load run's
    /// post-run replay), not never (#2144) - copied from `ElementSkip`. Not
    /// serialised by `to_json`; a load run's tallies are its only reader.
    bool deferred = false;
    /// `ElementContext::outcome_duration_us`: present only on a
    /// `control.transaction` close. Not serialised by `to_json`; the trace
    /// shows the same close as `waitedMs`, rounded to whole milliseconds.
    std::optional<int64_t> duration_us;
    /// `ElementContext::outcome_messages`. Not serialised by `to_json`: a
    /// trace already carries the step's tests and console lines whole, so a
    /// load run's tallies and `build_lifecycle_node` are its readers.
    std::vector<ElementMessage> messages;
    /// `ElementContext::outcome_script_requests`. Not serialised by
    /// `to_json`: `lifecycle_row` (reached through `build_lifecycle_node`) is its one reader.
    std::vector<nlohmann::json> script_requests;

    [[nodiscard]] nlohmann::json to_json () const;
};

/**
 * Whether @p outcome is an extraction that left its variable unset (#3053): an
 * `extract.*` reporting `"missing"`, or an optional `extract.json` `"skipped"`
 * over a body it could not read (`BODY_UNREADABLE_MESSAGE`), which unsets the
 * same way. A miss a `default` answered reports `"ok"` and is not one, and
 * `required` plays no part: it decides whether the step fails, not whether
 * the value went. A disabled extractor's skip unset nothing and is not one.
 */
[[nodiscard]] bool is_extractor_miss (const ElementOutcome& outcome);

/// How many of @p outcomes are extractor misses (`is_extractor_miss`).
[[nodiscard]] size_t count_extractor_misses (const std::vector<ElementOutcome>& outcomes);

/**
 * Why `ElementPipeline::run`'s `skip_reason` hook keeps an otherwise-runnable
 * element from running: reported as a `"skipped"` outcome carrying
 * @c message. @c deferred says the element still runs, later and elsewhere,
 * so a load run tallies it apart from a skip that means "never" (#2144).
 */
struct ElementSkip {
    std::string message;
    bool deferred = false;
};

struct CompiledElement;

/**
 * The first `MAX_ELEMENT_MESSAGES` distinct messages offered, in the order
 * first seen, each with how many times it was offered, and how many offers
 * the full list turned away (#3127).
 *
 * Offered from every event-loop worker at once. A slot is written once, under
 * `write_mutex_`, before `size_` publishes it, and never again, so a reader
 * takes no lock. Its count is an atomic beside it, set to one before the
 * publication and only ever incremented after. An offer locks only for a
 * message not yet kept while there is room, so a list that is full, or that
 * sees the same few messages every iteration, costs a few string compares, an
 * atomic increment and no lock.
 */
class DistinctMessageSample {
    public:
    void offer (const ElementMessage& message);
    /// The kept messages, in the order first offered, each with its count.
    [[nodiscard]] std::vector<CountedMessage> kept () const;
    /// Offers a full list turned away, a repeat of a turned-away message
    /// counted each time; a repeat of a kept one counts on its entry instead.
    [[nodiscard]] size_t dropped () const;

    private:
    /// Whether @p message needs no slot, judged against the first
    /// @p published: kept already (and counted on its entry), or turned away
    /// (and counted as dropped) because the list is full.
    bool settled (const ElementMessage& message, size_t published);

    std::array<ElementMessage, constants::script_validation::MAX_ELEMENT_MESSAGES> slots_{};
    std::array<std::atomic<size_t>, constants::script_validation::MAX_ELEMENT_MESSAGES> counts_{};
    std::atomic<size_t> size_{ 0 };
    std::atomic<size_t> dropped_{ 0 };
    std::mutex write_mutex_;
};

/// @p line as a `Kind::Console` message, its text cut to
/// `MAX_ELEMENT_MESSAGE_BYTES`: the one mapping an inline script's element
/// sample and the deferred replay's console sample share (#3127).
[[nodiscard]] ElementMessage console_message (const vayu::ConsoleEntry& line);

/**
 * Writes @p kept under @p key and @p dropped under @p dropped_key, each only
 * when there is something to say. A console line is `{level, text}`, any other
 * message `{kind, text}` with `kind` `"error"` or `"test"`, either one with
 * `count` beside it only when it was offered more than once: the one report
 * shape of a message sample, on an element row and on the replay's `tests`
 * alike.
 */
void write_message_sample (nlohmann::json& row,
const char* key,
const char* dropped_key,
std::span<const CountedMessage> kept,
size_t dropped);

/**
 * One element's outcomes summed across a load run: the counters
 * `StepElementTallies` (per plan step) and `RequestElementTallies` (a
 * single-request run) both keep per element, so the two report shapes
 * classify an outcome by one rule. The counts are lock-free, because `record`
 * runs on event-loop workers inside the completion drain; the two message
 * samples lock only to keep a new message (`DistinctMessageSample`).
 */
struct ElementOutcomeCounts {
    std::atomic<size_t> passed{ 0 };
    std::atomic<size_t> failed{ 0 };
    std::atomic<size_t> missing{ 0 };
    std::atomic<size_t> error{ 0 };
    std::atomic<size_t> skipped{ 0 };
    std::atomic<size_t> deferred{ 0 };
    /// A script element's thrown errors and failing tests, and apart from
    /// them its console lines, so a chatty script cannot crowd out why it
    /// failed.
    DistinctMessageSample messages;
    DistinctMessageSample console;

    /// One bucket per outcome word (#3051): `"ok"` is passed, `"failed"`,
    /// `"missing"` and `"error"` count under their own names, and a
    /// `"skipped"` is deferred when the element still runs later (#2144),
    /// skipped otherwise. The outcome's `messages` go to the two samples.
    void record (const ElementOutcome& outcome);

    /// Appends `{id, kind, name?, origin?, required?, passed, failed,
    /// missing, error, skipped, deferred, messages?, messagesDropped?,
    /// console?, consoleDropped?}` for @p element to @p rows, or nothing when
    /// no outcome was recorded: an element that never ran is omitted from the
    /// report, not a row of zeros. `required` is written only as `true`
    /// (`CompiledElement::required`), because it turns a `missing` into a
    /// failed step. Each message list and its dropped count is written only
    /// when non-empty and non-zero.
    void append_report_row (nlohmann::json& rows, const CompiledElement& element) const;
};

/**
 * `script.setup` / `script.teardown`'s outcomes (#1499), in the shape both run
 * modes' summary stores under the `lifecycle` key: `{"setup": [...],
 * "teardown": [...] }`, each key present only when that phase ran at least one
 * element - an empty array would read as "a setup element ran and did
 * nothing" rather than "this collection declared none". An empty object comes
 * back when both are empty, which every caller treats as absent, the same
 * `coverage` / `schema_validation` rule `RunSummaryInputs` already follows.
 * A row is `ElementOutcome::to_json` plus, when the script said anything,
 * `messages` and `console` lists (and their `*Dropped` counts) in the shape
 * of `ElementOutcomeCounts::append_report_row`'s (#3455).
 */
[[nodiscard]] nlohmann::json build_lifecycle_node (const std::vector<ElementOutcome>& run_start,
const std::vector<ElementOutcome>& run_end);

/**
 * One entry of a resolved `elements` array, compiled once (issue #1512's
 * "Pipeline" section - "compiled once per plan step").
 *
 * `config` is kept verbatim beside the compiled `element` (rather than only
 * inside the closure `compile` built) so a caller that needs the raw
 * configuration - the load path's deferred script replay reading a
 * `script.post` entry's `config.script` text (`run_manager.cpp`) - does not
 * have to invoke the element to get it.
 */
struct CompiledElement {
    std::string id;
    std::string kind;
    /// The entry's own `name`, the label a user gave it; empty when it has
    /// none (absent or `null`).
    std::string name;
    nlohmann::json origin;
    /// Whether `config.required` is boolean `true`, which turns an
    /// extractor's miss into a failed step; anything else is not required.
    bool required = false;
    /// `"collection"`, `"folder"` or `"request"` (#2522): `origin.scope`, or
    /// for an origin stamped without one, `origin.kind`; empty when neither
    /// names a level. Read once here so the pipeline does not parse `origin`
    /// per apply.
    std::string scope;
    nlohmann::json config;
    bool enabled = true;
    /// Null for a kind with no `compile` (`inherit.disable` never reaches
    /// here - `compose_elements` already consumes it - but a kind the
    /// registry cannot find, which validation should already have refused,
    /// compiles to nothing rather than aborting the whole step).
    std::unique_ptr<Element> element;
};

/**
 * The level an element was declared at, as its `origin` stamp names it
 * (`emit_level`, `request_composer.cpp`): `kind`, `scope` and `id`, each empty
 * when absent or not a string, all three empty for an entry with no `origin`.
 * Ids are unique within one level's list, not across the chain (a duplicated
 * collection keeps its elements' ids, #3101), so a level and an id together
 * name one element of a composed list. The views borrow from the `origin`
 * passed to `element_level`.
 */
struct ElementLevel {
    std::string_view kind;
    std::string_view scope;
    std::string_view id;

    bool operator== (const ElementLevel&) const = default;
};

[[nodiscard]] ElementLevel element_level (const nlohmann::json& origin);

/**
 * Which entry of one compiled list an outcome belongs to, by id and then by
 * `element_level`, for the load tallies that count per entry
 * (`StepElementTallies`, `RequestElementTallies`). Built once per list, so
 * `find` allocates nothing on the completion path, where event-loop workers
 * call it concurrently.
 */
class ElementSlotIndex {
    public:
    ElementSlotIndex () = default;
    explicit ElementSlotIndex (const std::vector<CompiledElement>& elements);

    /// @p outcome's position in the list, or nullopt for an id the list does
    /// not have. An origin matching none of an id's entries takes the first.
    [[nodiscard]] std::optional<size_t> find (const ElementOutcome& outcome) const;

    private:
    struct Slot {
        size_t index = 0;
        nlohmann::json origin;
    };
    std::unordered_map<std::string, std::vector<Slot>> slots_by_id_;
};

/**
 * Compile a resolved `elements` array (as `request_composer.cpp`'s
 * `compose_elements` produces it - each entry stamped with `origin`) into the
 * ordered list `ElementPipeline::run` iterates.
 *
 * One entry in, one `CompiledElement` out, in the same order. A kind with no
 * runnable behaviour - unknown to this registry (the DB held a row a newer
 * engine wrote), validate-only like `test.echo`, or a blank `script.*`
 * element (issue #1609, `is_blank_script_element`) - compiles to a null
 * `element`; with no phase to dispatch it at, `ElementPipeline::run` never
 * calls it and never reports an outcome for it, the same as a kind this build
 * has simply never heard of.
 */
[[nodiscard]] std::vector<CompiledElement> compile_elements (const nlohmann::json& elements);

/**
 * Whether @p text is empty or holds only whitespace - the one rule "blank"
 * means everywhere a script's own text is judged (issue #1609). Shared by
 * `is_blank_script_element` below and by `Database::migrate_before_sync`'s
 * fold of a pre-#1514 row's legacy script columns, which has no element to
 * check and only ever has the raw text.
 */
[[nodiscard]] bool is_blank_script_text (const std::string& text);

/**
 * Whether a script *threw* (or timed out, or had a `pm.request` write-back
 * refused) rather than merely disagreeing with the response (#2663).
 *
 * `ScriptResult::success` is also the tests' verdict - `ScriptEngine::execute`
 * clears it when any `pm.test` fails - so it cannot be read as "the script
 * ran". The message is what separates the two: a thrown script carries one and
 * a failed expectation carries none. The one predicate behind a script
 * element's `error` outcome, the level fold's "first level that threw", and a
 * collection step's `Errored` verdict.
 */
[[nodiscard]] bool script_threw (const vayu::ScriptResult& result);

/**
 * The first failed `pm.test`, phrased for one line: `"Test failed - <name>:
 * <message>"` for a single failure, `"N tests failed - <first name>: <first
 * message>"` for several, and empty when nothing failed. The one wording behind
 * a script element's `failed` outcome message and a collection step's
 * `results.error`; the two-result overload counts a step's pre-request and
 * post-request scripts together (#2663).
 */
[[nodiscard]] std::string describe_failed_tests (const vayu::ScriptResult& result);
[[nodiscard]] std::string describe_failed_tests (const vayu::ScriptResult& pre,
const vayu::ScriptResult& post);

/**
 * Whether @p kind is one of the four script kinds (`script.pre`,
 * `.post`, `.setup`, `.teardown`) and @p config's `script` is blank by
 * {@link is_blank_script_text} (absent counts as blank too - the kind's
 * schema requires the property present, not non-empty). A blank script
 * element is inert everywhere but storage (issue #1609): not composed
 * (`request_composer.cpp`'s `emit_level`), not compiled into runnable
 * behaviour (`compile_elements` below leaves it with no `element`, the same
 * "nothing this build can run" shape an unknown kind gets, so
 * `ElementPipeline::run` reports no outcome for it), not counted as "this
 * step carries a script" (`scenario_plan.cpp`'s `step_has_script`,
 * `run_manager.cpp`'s `find_step_post_scripts`). The stored row is untouched -
 * a user mid-edit still sees and can edit it in its own Elements tab.
 */
[[nodiscard]] bool
is_blank_script_element (const std::string& kind, const nlohmann::json& config);

/**
 * Assigns an `el_` id to every object entry of @p elements missing one - the
 * default a caller who names no id gets (`apply_elements_field`, `routes.hpp`).
 * Shared rather than copied a third time (#1573): a validator that skips this
 * and hands the raw, possibly id-less array straight to `Registry::validate`
 * refuses a payload this default was meant to accept, so validating and
 * compiling must stamp ids the same way `apply_elements_field` does for a
 * stored request/collection. A non-array or non-object entry is left alone -
 * `Registry::validate` / `compile_elements` are what name that refusal.
 */
void stamp_default_element_ids (nlohmann::json& elements);

/**
 * Folds a just-completed step's `step.between` wait into every *open*
 * `control.transaction` whose config asked to include it (issue #1569's
 * `includeTimers`) - shared by the sequential run's `run_iteration` and a
 * scenario load run's own `run_step_between`, so the rule (and the "never a
 * `kind ==` comparison outside `core/elements`" way it finds a transaction,
 * through the registry's `category`) is written once.
 *
 * "Open" means a member of this iteration's pass has already run (its sum
 * exists) and this step is not the folder's last member: a wait after the
 * last member belongs to whatever comes next, never back into the
 * transaction that `settle_transactions` closes there.
 *
 * @p wait_ms is whole milliseconds, as every timer reports its wait; it is
 * added to the sum as microseconds, the sum's unit (#2387).
 */
void fold_between_wait_into_open_transactions (const std::vector<CompiledElement>& elements,
const std::unordered_map<std::string, ElementSpan>& spans,
size_t step_index,
size_t iteration,
int64_t wait_ms,
std::unordered_map<std::string, int64_t>& controller_state);

/**
 * One finished execution of a plan step, as the transactions it is a member
 * of see it (#3054). Built by both runners once the step's outcome and the
 * iteration's next position are known.
 */
struct TransactionMember {
    size_t step_index = 0;
    size_t iteration  = 0;
    /// The step was sent, or failed trying (a transport failure, a row that
    /// would not bind). False only for a controller's or script's skip, which
    /// adds nothing to the pass.
    bool attempted = false;
    /// The attempt counts against the transaction.
    bool errored = false;
    /// Where the iteration goes next; `nullopt` when it ends after this step.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::optional<size_t> next_position{};
};

/**
 * Whether an attempted member counts against its `control.transaction`
 * (#3054), by the run report's own definition of an error: no response
 * (@p response null) or a transport failure, a status outside 2xx/3xx
 * (`vayu::is_success_status`), or a failed assertion (an `assert.*` element
 * or a `pm.test`, @p assertion_failed). Both runners and the design send
 * judge a member here.
 */
[[nodiscard]] bool transaction_member_errored (const vayu::Response* response,
bool assertion_failed);

/**
 * Settles every `control.transaction` on a step after its execution (#3054):
 * records an attempted member's error, and closes the pass when the iteration
 * leaves the folder - after the folder's last member however that member
 * ended (sent, skipped or failed), or after any member from which the
 * iteration jumps outside the folder or ends. Shared by both run modes, so a
 * pass closes at the same place whichever ran it.
 *
 * A pass closes only when a member was attempted (its sum exists): one whose
 * every member was skipped records nothing. The close is written onto the
 * step's own `control.transaction` outcome in @p outcomes, or appended there
 * for a step that never reached `step.after`: status `"failed"` when a member
 * errored, the name in `message`, the sum in `duration_us` (the runners record
 * it) and rounded in `waited_ms` (the trace shows it).
 */
void settle_transactions (const std::vector<CompiledElement>& elements,
const std::unordered_map<std::string, ElementSpan>& spans,
const TransactionMember& member,
std::unordered_map<std::string, int64_t>& controller_state,
std::vector<ElementOutcome>& outcomes);

/**
 * Applies the run's `elements.timers` override (issue #1498) to one
 * `timer.*` kind's own computed wait: `nullopt` means "run silenced by
 * `off`, do not wait at all"; a value means "wait this many milliseconds
 * instead of @p own_wait_ms". @p rng is the same generator
 * `ElementContext::rng` carries, drawn from for `Range`'s uniform pick;
 * null falls back to an unseeded draw, exactly as a kind with no run would.
 * A null @p override (a design send) returns @p own_wait_ms unchanged.
 */
[[nodiscard]] std::optional<int64_t> apply_timers_override (const TimersOverride* override_,
int64_t own_wait_ms,
std::mt19937_64* rng);

/**
 * The response body parsed as JSON in its own member order, cached on @p ctx
 * so the JSONPath kinds on the same step share one parse. Returns null when there
 * is no response yet, the body is over `ElementContext::max_body_bytes`, it
 * does not parse as JSON, or it nests deeper than
 * `constants::elements::MAX_BODY_DEPTH` (the kinds that read the tree recurse
 * over it, and its depth is the sender's choice) - a caller that needs to tell
 * those apart reads `ctx.body_parse_attempted` (true after this returns)
 * against whether a response is set.
 */
[[nodiscard]] const nlohmann::ordered_json* ensure_parsed_body (ElementContext& ctx);

/**
 * The response's events, parsed from its buffered body with the `SseParser`
 * every other stream reader uses and cached on @p ctx. Null when there is no
 * response or it was not a stream: `Response::stream_events` is set only for a
 * transfer whose final hop announced `text/event-stream` (#3771), so a body
 * that merely looks like one is not read as events.
 */
[[nodiscard]] const std::vector<vayu::http::SseEvent>* ensure_parsed_events (
ElementContext& ctx);

/**
 * The text a `field` config names (`body`, `headers`, `url` or `status`), as
 * `extract.regex` and `assert.contains` read it: anything else is the body.
 * The body and the URL are viewed in place, never copied; the headers (one
 * `Name: value` line each) and the status code are built into @p storage,
 * which must outlive the view. Empty when there is no response.
 */
[[nodiscard]] std::string_view response_field_text (const ElementContext& ctx,
std::string_view field,
std::string& storage);

/**
 * Runs every compiled element of @p elements whose kind's phase is @p phase,
 * in list order, appending one outcome to @p sink per element - including a
 * disabled one, reported `"skipped"` without calling `apply` (issue #1512's
 * extensibility contract, rule 1: the pipeline is the only thing that decides
 * whether a kind runs, never a caller re-implementing the phase filter).
 *
 * An exception `apply` lets escape is caught here and reported as this one
 * element's `"error"` outcome with the exception's `what()` as the message -
 * a kind that throws must not abort the rest of the step.
 */
class ElementPipeline {
    public:
    /**
     * @param skip_reason Consulted for an otherwise-runnable (enabled,
     *        phase-matching) element, before `apply` - `nullopt` from it means
     *        run as usual, an `ElementSkip` means report `"skipped"` with its
     *        message (and its `deferred`) instead of calling `apply` at all.
     *        Null (the default, every caller outside a load run) runs every
     *        enabled element unconditionally.
     *
     *        This is a load run's one hook for "declarative kinds always run
     *        here; a `script.*` kind runs here only when it opted in" (#1495):
     *        the load path reads `HotPathClass` off the registry and a
     *        `script.*` element's own `config.inline`, never a `kind ==`
     *        comparison, which stays the extensibility contract's rule.
     */
    static void run (Phase phase,
    ElementContext& ctx,
    const std::vector<CompiledElement>& elements,
    std::vector<ElementOutcome>& sink,
    const std::function<std::optional<ElementSkip> (const CompiledElement&)>& skip_reason = nullptr);
};

} // namespace vayu::core
