#pragma once

/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @brief One design-mode exchange - pre-request script, send, test script -
 *        extracted from the `POST /execute` handler so the scenario runner
 *        executes the same body rather than a copy of it.
 *
 * The route owns everything that is the route's: parsing the payload,
 * creating the run row, deciding what to persist and what to answer with. What
 * lives here is the part a scenario step and a single Send have to perform
 * identically - the script/send/script ordering, the write-back that lets a
 * pre-request script change what goes on the wire, and the cookie-write
 * discipline that applies each script's jar writes exactly once.
 *
 * It lives in `vayu_core` (not with the route sources) because the runner is a
 * core component: a copy of this sequence in the runner would be a copy that
 * never receives this one's fixes.
 */

#include <atomic>
#include <chrono>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <nlohmann/json.hpp>
#include <optional>
#include <random>
#include <set>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "vayu/core/constants.hpp"
#include "vayu/core/elements.hpp"
#include "vayu/core/list_snapshot.hpp"
#include "vayu/db/database.hpp"
#include "vayu/http/auth_resolver.hpp"
#include "vayu/http/cookie_jar.hpp"
#include "vayu/http/default_headers.hpp"
#include "vayu/http/file_ref.hpp"
#include "vayu/http/request_composer.hpp"
#include "vayu/http/sse_stream.hpp"
#include "vayu/http/target_policy.hpp"
#include "vayu/http/transport_policy.hpp"
#include "vayu/runtime/script_engine.hpp"
#include "vayu/types.hpp"

namespace vayu::http::routes {

/**
 * Which rows a run's three writable scopes were read from, and what each held
 * at that read: the baseline `persist_script_variables` diffs against, so that
 * what reaches disk is the run's own change and nothing it merely held a stale
 * copy of (#1878).
 *
 * Filled by `load_script_variable_scopes` and never changed after. Empty on a
 * hand-built `ScriptVariableScopes`, which therefore persists no environment
 * or collection and reads every global as new.
 */
struct ScriptVariableBaseline {
    std::optional<std::string> environment_id;
    /// The leaf collection, empty for none; ancestors are never written.
    std::string collection_id;
    vayu::Environment environment;
    vayu::Environment globals;
    vayu::Environment collection;
};

/**
 * The variable scopes a design run hands its pre/post-request scripts.
 *
 * `collection` is the leaf of the send's chain - the only collection scope a
 * script may write, and the one `persist_script_variables` writes back.
 * `collection_ancestors` is the rest of that collection's chain, root first,
 * which scripts read through but cannot modify (#234).
 */
struct ScriptVariableScopes {
    vayu::Environment environment;
    vayu::Environment globals;
    vayu::Environment collection;
    std::vector<vayu::Environment> collection_ancestors;
    /// The id of each of `collection_ancestors`, in the same order; the
    /// leaf's is `baseline.collection_id`. What lets a load run's
    /// @ref ScopeOverlay tell one folder's writes from another's (#3248).
    std::vector<std::string> collection_ancestor_ids;
    /**
     * The run-local scope `pm.variables.set` writes (#2564): read above every
     * other tier, a bound data row included, and never stored -
     * `persist_script_variables` does not read it and the baseline has no
     * entry for it. It lives exactly as long as this object, so its lifetime
     * is whoever owns the scopes: one send, one collection run, or (through
     * @ref ScopeOverlay) one load-run virtual user's iteration.
     */
    vayu::Environment local;
    ScriptVariableBaseline baseline;
};

/**
 * The collection whose chain a single-request send or run reads (#3461): the
 * collection of the request row @p request_id names, when there is one, and
 * otherwise @p collection_id, the inline request's scope that `POST /compose`
 * echoes on its answer. Composition's own precedence
 * (`resolve_compose_variables`), so a script and a request field read one
 * chain. Empty for neither; an id naming nothing (unknown, trashed) is
 * answered as given and loads as an empty scope, as composition degrades it.
 */
std::string scope_collection_id (vayu::db::Database& db,
const std::optional<std::string>& request_id,
const std::optional<std::string>& collection_id);

/**
 * The variable scopes a run's scripts read: globals, the environment
 * @p environment_id names, and the chain of @p collection_id (its leaf
 * writable, its ancestors read-only). The chain is the walk `{{variable}}`
 * composition uses, so a script and a request field resolve an inherited name
 * identically. A single-request send names its collection through
 * `scope_collection_id`; a scenario load run's `script.setup` and
 * `script.teardown` name the collection being run, and its steps, like a
 * sequential collection run's, read their own folders (#3248). An empty
 * @p collection_id is no collection scope at all, and an id or environment
 * naming nothing yields that scope empty.
 */
ScriptVariableScopes load_script_variable_scopes (vayu::db::Database& db,
const std::optional<std::string>& environment_id,
const std::string& collection_id);

/**
 * The value of every variable marked `secret` in @p scopes, enabled or not -
 * what `sanitize_config_snapshot` masks out of a run's stored snapshot
 * (#1803). Composition answers with values, not provenance, so the snapshot
 * can only recognise a secret by its text.
 */
std::vector<std::string> secret_variable_values (const ScriptVariableScopes& scopes);

/**
 * Write what a run's scripts changed in @p scopes back to the rows they were
 * loaded from (design mode and the sequential collection run; best-effort).
 *
 * Each scope's delta against `scopes.baseline` is applied onto a fresh read of
 * its row under one `Database::with_lock`, so a write another client made
 * while the run was in flight survives (#1878); the definition states the
 * delta rule. A scope whose delta changes nothing is not written, which keeps
 * `updated_at` and every field the serializer does not know (#135). A missing
 * or deleted environment or collection row is never recreated; the globals
 * singleton is created from an empty set when none was ever saved (#3453).
 * Failures are logged and swallowed per scope: the run's result must not
 * depend on a variable write.
 *
 * @param before_write Test seam, invoked inside the lock scope after each
 *        scope's fresh read and immediately before that scope's write.
 */
void persist_script_variables (vayu::db::Database& db,
const ScriptVariableScopes& scopes,
const std::function<void ()>& before_write = {});

/**
 * One collection's variables over a run whose steps read several (#3248): as
 * the run read them and as its scripts left them.
 */
struct CollectionScopeState {
    std::string collection_id;
    vayu::Environment loaded;
    vayu::Environment current;
};

/**
 * @ref persist_script_variables for a run that holds several collection
 * scopes: @p scopes' environment and globals, and each of @p collections by
 * the same delta rule, all under the one `Database::with_lock`.
 * `scopes.baseline`'s own collection is not read; @p collections replaces it.
 * A collection the run left as it read it is not read again.
 */
void persist_script_variables (vayu::db::Database& db,
const ScriptVariableScopes& scopes,
std::span<const CollectionScopeState> collections,
const std::function<void ()>& before_write = {});

/**
 * A sequential collection run's variable scopes (#3248).
 *
 * The environment, the globals and the run-local scope are one set for the
 * whole run. The collection scope is each step's own: the chain
 * `collection_chain` walks up from the collection the step's request sits in,
 * that collection the writable leaf, which is what a Send of the same request
 * reads. Every collection is read once, when the run starts, so a value one
 * step's script writes into a folder is what every later step whose chain
 * holds that folder reads.
 */
class RunVariableScopes {
    public:
    /// Reads the environment, the globals and the chain of each of
    /// @p collection_ids, each collection once however many chains hold it.
    RunVariableScopes (vayu::db::Database& db,
    const std::optional<std::string>& environment_id,
    std::span<const std::string> collection_ids);

    /**
     * The scopes a script or the residual pass reads for a request in
     * @p collection_id, valid until the next call. What the previously bound
     * leaf's scripts wrote is kept first. An id the constructor was not given,
     * or one naming no collection, binds no collection scope.
     */
    ScriptVariableScopes& bind (const std::string& collection_id);

    /// Every scope's change written back, by @ref persist_script_variables.
    void persist (vayu::db::Database& db, const std::function<void ()>& before_write = {});

    /// Empties the run-local scope (`pm.variables`), which every binding
    /// shares.
    void clear_local () {
        scopes_.local.clear ();
    }

    private:
    /// Copy the bound leaf's variables back to its state.
    void stow_bound_leaf ();

    ScriptVariableScopes scopes_;
    /// Every collection any chain holds, each once.
    std::vector<CollectionScopeState> collections_;
    /// A leaf id's chain as positions in `collections_`, root first.
    std::unordered_map<std::string, std::vector<size_t>> chains_;
    /// The id bound now and its leaf's position; no position when it binds none.
    std::string bound_id_;
    std::optional<size_t> bound_leaf_;
};

/**
 * Build the `trace_data` JSON one exchange persists (request + response, the
 * subset `restore-response.ts` restores a response pane from).
 *
 * The stored trace is a contract - the app rebuilds a response pane from it
 * after a restart, so what lands here decides what a restored tab can show, and
 * `execution_trace_test.cpp` drives this directly for that reason.
 *
 * Timing carries all eight `*Ms` keys unconditionally - the same set the live
 * `/execute` response serializes and the load-mode success writer stores - and
 * a skipped phase (reused connection, plain HTTP) is stored as 0, exactly as
 * the live response reports it. Rows written by older engines omitted zero
 * phases and the three totals, so readers must keep defaulting missing keys.
 */
nlohmann::json build_result_trace (const vayu::Request& request,
const vayu::Response& response);

/**
 * Record the method and URL @p request was dialled with onto @p node, as
 * `method` and `url`, raw (the URL keeps its auth-written query parameter, as
 * the trace's `request.url` and `rawRequest` do; masking is the reader's, which
 * has `authQueryParam` to mask by).
 *
 * A pre-request script can retarget the send after the client composed it
 * (`pm.request.url`, `pm.request.method`), so this is the only record of where
 * it went. One writer, two homes, as for `record_auth_provenance`:
 * `build_result_trace` calls it on the trace's `request` node and `POST
 * /execute` on the top level of its buffered answer (#3650).
 */
void record_request_line (nlohmann::json& node, const vayu::Request& request);

/**
 * Record what `apply_auth` did to @p request onto @p node: the two keys a
 * reader that masks credentials cannot recover from the URL or the header set
 * (#1835), `authQueryParam` (the raw name of the query parameter) and
 * `authHeaders` (the header names), and `authNotice`, the sentence saying the
 * auth wrote nothing and why: a mode Vayu does not execute (#2474), an empty
 * bearer token or API key name (#3203). Each is omitted when empty - unlike
 * `serialize (Response)`'s always-present fields - and a reader treats absent
 * as "nothing written".
 *
 * One writer, two homes: `build_result_trace` calls it on the trace's `request`
 * node, and `POST /execute` calls it on the top level of its answer (#1845), so
 * the live record and the stored one cannot disagree about what auth wrote.
 */
void record_auth_provenance (nlohmann::json& node, const vayu::Request& request);

/**
 * @brief `{fileName, size, sha256}` for a binary body, or nothing.
 *
 * What a record of a send says about the file it carried: never its bytes and
 * never its path, which is this machine's layout. `size` and `sha256` are
 * present once the file rule read the file (`FilePlan`); a send refused before
 * that carries `fileName` alone. Written as `request.bodyFile` on a trace and
 * at the top level of the `/execute` response.
 */
std::optional<nlohmann::json> body_file_node (const vayu::Request& request);

/**
 * What an execution's two scripts produced: `testResults`, `consoleLogs`,
 * `preScriptError`, `postScriptError` and `scriptRequests` (#3633).
 *
 * One object, several homes - and every design send uses both of its (#725). A
 * buffered send merges it into the `/execute` response body *and* hands the
 * same object to `record_design_result`; a streaming send has already answered
 * `202`, so the trace is the only route it takes; a collection run's step has
 * only the trace either way (#724), the run being viewed entirely through its
 * stored rows. Building it twice, or storing it on one transport only, lets the
 * live pane and the restored one disagree about what a failed assertion looks
 * like, and leaves a restored Tests tab unable to tell "passed" from "never
 * ran".
 *
 * Declared here beside `build_result_trace` rather than in `routes.hpp`,
 * because the scenario runner writes the same node onto its step traces and is
 * core rather than a route; the definition stays in `execution.cpp` with the
 * design path it was written for.
 *
 * **Both** scripts' assertions, each entry naming the script that made it in
 * `source` (`"pre"` / `"test"`, the spellings `consoleLogs` uses). `pm.test` is
 * bound in both phases (#810), so a post-request-only list would leave a
 * pre-request assertion - typically about a `pm.sendRequest` the script made -
 * failing its scenario step through `describe_failed_tests` while appearing in
 * no list any surface renders.
 *
 * Each key is present only when it has something to say, so a request with no
 * scripts contributes an empty object and stores nothing. An entry's `scope`
 * names the level that produced it (#2522) and is absent where none was
 * stamped; `preScriptError` / `postScriptError` are the bare message when the
 * request's own script threw and `script_failure_text` when an inherited level
 * did, so the level is named wherever the error is read.
 *
 * `scriptRequests` is both phases' `pm.sendRequest` records, pre before test,
 * each with its `source`; a console line's `scriptRequest` is its record's
 * index in it. Every record's bodies share @p max_trace_body_bytes
 * (`cap_trace_bodies_together`), applied here because the node is the live
 * answer and the stored trace's at once.
 *
 * Non-static: execution_trace_test.cpp drives it directly.
 */
[[nodiscard]] nlohmann::json build_script_result_node (const vayu::ScriptResult& pre_script_result,
const vayu::ScriptResult& post_script_result,
size_t max_trace_body_bytes);

/**
 * A thrown script phase as one line, naming the level that threw (#2522):
 * `"Collection pre-request script failed - <message>"`, `"Folder test script
 * failed - ..."`, and for the request's own (or an unstamped) script
 * `"Pre-request script failed - ..."` / `"Test script failed - ..."`.
 * @p phase is `"pre-request"` or `"test"`. A collection run's step error and
 * an inherited level's `preScriptError` / `postScriptError` are this text.
 */
[[nodiscard]] std::string
script_failure_text (const vayu::ScriptResult& result, std::string_view phase);

/** Execute one script, turning any exception into a failed `ScriptResult`. */
vayu::ScriptResult execute_script (vayu::runtime::ScriptEngine& engine,
const std::string& script,
vayu::runtime::ScriptContext& ctx,
const std::string& script_type);

/**
 * Runs @p run_script and adds its wall time to @p script_ms, so each send that
 * reports `scriptMs` (#3676, #4007) sums its pre-request and test scripts, their
 * `pm.sendRequest` waits included, by one rule.
 */
template <typename RunScript>
auto timed_script (double& script_ms, const RunScript& run_script) {
    const auto started = std::chrono::steady_clock::now ();
    auto result        = run_script ();
    script_ms += std::chrono::duration<double, std::milli> (
    std::chrono::steady_clock::now () - started)
                 .count ();
    return result;
}

/**
 * The `ScriptEngine` this OS thread uses for a load run's inline scripts
 * (#1495), constructed once per thread on first use rather than shared behind
 * one pool mutex - each event-loop worker and the strategy thread run their own
 * inline scripts locally.
 *
 * Safe as a thread-local: a load run's worker threads - the strategy thread and
 * every event-loop worker - are spawned fresh for that run and joined before it
 * retains (`RunContext::release_execution_resources`), the same lifetime
 * `docs/engine/architecture.md` documents for the event loop itself, so the
 * first call on a thread this run, this config, and no other run's config is
 * ever observed here.
 */
[[nodiscard]] vayu::runtime::ScriptEngine& script_engine_for_this_thread (
const vayu::runtime::ScriptConfig& config);

/**
 * Point @p ctx's variable scopes at @p scopes, the run-local one included, and
 * nothing else.
 *
 * The leaf collection scope is handed over writable while its ancestors are
 * read-only (#234); that rule is the reason this is a function rather than five
 * assignments at each call site.
 *
 * Separate from `bind_script_scopes` because a **deferred** replay - a load
 * run's `tests` script, a scenario load run's per-step script - has scopes to
 * read but no transfer and therefore no cookie jar to bind (#728). It must not
 * be the call site that re-derives which scope is writable.
 */
void bind_variable_scopes (vayu::runtime::ScriptContext& ctx, ScriptVariableScopes& scopes);

/**
 * Point @p ctx's variable scopes and cookie surfaces at this run's.
 *
 * The rules here are not obvious and each one is load-bearing: the leaf
 * collection scope is writable while its ancestors are not (#234), and
 * every script of a run shares one jar so `pm.cookies` and the transfer cannot
 * disagree about which session they are looking at (#301). A second copy
 * of the block would be a copy that stops receiving those fixes, so the
 * streaming path (execution.cpp), which brackets a transfer this function's
 * usual caller does not own, binds through here too.
 *
 * Identity - `request_id`, `request_name`, the iteration fields - stays with
 * the caller: only it knows what this script is running as.
 *
 * @param writes Where `pm.cookies.jar()` stages this script's writes, or null
 *               to refuse them. Never shared between two scripts: each set is
 *               applied exactly once, by the transfer that follows it or by the
 *               caller when none does.
 */
void bind_script_scopes (vayu::runtime::ScriptContext& ctx,
ScriptVariableScopes& scopes,
vayu::http::CookieJar& jar,
const std::string& cookie_scope,
std::vector<vayu::http::CookieWrite>* writes);

/**
 * A per-virtual-user write layer over a run's shared @ref ScriptVariableScopes
 * (#1495).
 *
 * A load run's `script.*` and `extract.*` elements write through
 * `ElementContext::set_variable` exactly as a design send's do, but the target
 * they must land in cannot be the run-wide scopes a design send and the
 * sequential runner mutate directly: a scenario load run's virtual users share
 * one event loop, and two users writing the same variable name into one
 * `ScriptVariableScopes` is the cross-contamination the overlay exists to stop
 * (`docs/engine/architecture.md`'s "a VU is a small value" note - cookies are
 * per-VU for the identical reason). Each VU instead holds one of these: a
 * handful of overridden names, not a copy of the run's whole variable set -
 * about 200 bytes per written name, so 1,000 users cost kilobytes, never the
 * size of the scopes themselves.
 *
 * `apply_onto` layers the overlay onto an already-flattened base map (built
 * once per run by @ref flatten_variable_scopes, never per submission) in the
 * same precedence `values_from_scopes` gives the run's own scopes - local over
 * environment over the collection chain over globals - so a name this VU wrote
 * reads back exactly as `pm.variables.get` would report it, and a name it never
 * touched still falls through to the run's shared value.
 *
 * The collection entries are kept per collection id (#3248), because a scenario
 * load run's steps read different folders: every method takes the base of the
 * step at hand, a write lands on that base's leaf (`baseline.collection_id`),
 * and a read takes the entries of every collection on its chain
 * (`collection_ancestor_ids`). So what a step writes into its folder answers
 * that folder's later steps and its sub-folders', never a sibling folder's, as
 * in a sequential collection run.
 *
 * The run-local scope (#2564) rides here too, which is what makes it per-VU: it
 * starts each iteration empty (a load run's base scopes hold no local,
 * `run_scenario_load_setup` discards what `script.setup` set) and is the one
 * part `clear_local` drops at the iteration boundary. The environment,
 * collection and globals entries live as long as the VU (#3044), so a token a
 * `control.once` login extracted still answers every later iteration.
 *
 * An unset in one of those three (`unset`, an extractor's miss, #3053; a
 * script's `pm.*.unset` or `clear`, through `replace_from`, #3088) cannot erase
 * the shared base, so it is kept as a tombstone: the base value of that name in
 * that scope reads as absent for this VU until it sets the name again, in every
 * iteration, through `apply_onto`, `materialize` and `replace_from` alike.
 */
class ScopeOverlay {
    public:
    /// Mirrors `set_scope_variable`'s own target selection, so an `extract.*`
    /// element's `ElementContext::set_variable` call lands in the same slot
    /// here it would in a design send's shared scopes; a collection write
    /// lands on @p base's leaf.
    void set (std::string_view scope,
    const std::string& name,
    const std::string& value,
    const ScriptVariableScopes& base);

    /// `unset_scope_variable`'s counterpart: drops this VU's own value of
    /// @p name and hides @p base's, answering whether the scope held one.
    bool unset (std::string_view scope, const std::string& name, const ScriptVariableScopes& base);

    /**
     * After an inline `script.pre` / `script.post` ran against a
     * `materialize`d copy, replace this VU's overlay wholesale with what the
     * script left the four writable scopes as.
     *
     * A whole-scope replace rather than a diff, and still correct: the copy
     * the script mutated already started as the run's base scopes with this
     * VU's *prior* overlay applied, so "what came out" already **is** "base
     * plus every override this VU has ever made" - storing it back is the
     * same operation a diff-then-merge would perform, without needing
     * `Variable`'s equality to find what changed. A tombstoned name the
     * copy holds was set by the script, so its tombstone goes; a name of
     * @p base's scope the copy lacks was unset, by the script or before it,
     * and is tombstoned. @p base is the one `materialize` was given; only
     * its leaf's collection entry is replaced, because a script cannot write
     * an ancestor.
     */
    void replace_from (const ScriptVariableScopes& scopes, const ScriptVariableScopes& base);

    [[nodiscard]] bool empty () const;

    /// Empty the run-local scope alone, at a VU's iteration boundary (#3044):
    /// a `pm.variables.set` value lasts one iteration, while what the VU saved
    /// to the environment, collection or globals scope stays for its later
    /// iterations, the way a sequential run keeps it.
    void clear_local ();

    /// Every name this VU wrote or unset on @p base's chain, re-read over
    /// @p base's scopes as `materialize (base)` would answer it, so a write
    /// in a lower scope stays under a higher scope's base value. @p vars is
    /// @p base flattened, and the flattened map cannot say which scope
    /// answered a name.
    void apply_onto (vayu::http::VariableValues& vars, const ScriptVariableScopes& base) const;

    /// This VU's local scope as text (#2564), for the one reader that must
    /// tell it apart from the flattened map: a controller template, where a
    /// local beats a bound row's column (`resolve_template_with_optional_row`).
    /// The overlay alone is the whole local scope, because a load run's base
    /// scopes hold none.
    [[nodiscard]] vayu::http::VariableValues local_values () const;

    /**
     * A full `ScriptVariableScopes` an inline script can run against: @p base's
     * scopes, its read-only ancestors included, with this VU's overlay layered
     * on top - the one place the overlay pays a real copy, and only for a step
     * whose `script.*` element actually opted into running inline.
     */
    [[nodiscard]] ScriptVariableScopes materialize (const ScriptVariableScopes& base) const;

    private:
    /// One saved scope's overrides: what this VU wrote, and the base names it
    /// unset. A name is in at most one of the two.
    struct Layer {
        vayu::Environment written;
        std::set<std::string> unset;

        [[nodiscard]] bool empty () const {
            return written.empty () && unset.empty ();
        }
    };

    Layer& layer (std::string_view scope, const ScriptVariableScopes& base);
    /// Collection @p id's overrides, or null when this VU holds none.
    [[nodiscard]] const Layer* collection_layer (const std::string& id) const;
    /// The overrides of @p base's ancestor @p position, or null when this VU
    /// holds none or @p base does not name that ancestor.
    [[nodiscard]] const Layer*
    ancestor_layer (const ScriptVariableScopes& base, size_t position) const;
    /// What `values_from_scopes` would answer for @p name over
    /// `materialize (base)`, without the copy: nothing when no scope does.
    [[nodiscard]] std::optional<std::string>
    visible_value (const std::string& name, const ScriptVariableScopes& base) const;

    Layer environment_;
    Layer globals_;
    /// Keyed by collection id.
    std::unordered_map<std::string, Layer> collections_;
    vayu::Environment local_;
};

/**
 * The scopes as one map, with composition's precedence - environment over the
 * collection chain over globals - and the run-local scope above all three
 * (#2564), so a name resolves in a script exactly as `pm.variables.get` answers
 * it.
 *
 * Exposed for a load run (#1495): computed once per run from the base scopes
 * (never per submission - the ancestor chain walk this performs is not a cost
 * every virtual user should pay), then merged per-VU with a small
 * @ref ScopeOverlay by the residual-token overload below.
 */
[[nodiscard]] vayu::http::VariableValues flatten_variable_scopes (
const ScriptVariableScopes& scopes);

/**
 * `ElementContext::resolve_template` over @p scopes and the bound @p row (null
 * for none): the run-local scope above the row above the other scopes, the
 * precedence a script's `pm.variables.replaceIn` gives. A token naming a
 * missing `data.*` column leaves the whole text as it stands. One copy for the
 * buffered exchange and the streaming send, which both run elements outside a
 * load run.
 */
[[nodiscard]] std::string resolve_element_template (const std::string& text,
const ScriptVariableScopes& scopes,
const nlohmann::json* row);

/**
 * `extract.*`'s write target (#1514), addressed by the schema's `scope` value
 * (`"env"` | `"collection"` | `"globals"`). Unrecognised or absent falls back
 * to `"collection"`, the leaf scope a script's own `pm.collectionVariables.set`
 * writes. Non-static: both `execute_exchange` and the streaming send
 * (`execution.cpp`, which runs its own pipeline calls around the transfer
 * rather than through `execute_exchange`) bind `ElementContext::set_variable`
 * to this.
 */
void set_scope_variable (ScriptVariableScopes& scopes,
std::string_view scope,
const std::string& name,
const std::string& value);

/**
 * `extract.*`'s miss without a `default` (#3053): erase @p name from the scope
 * `set_scope_variable` would write, answering whether it was there. An
 * ancestor collection's value of the same name answers again, because only
 * the leaf collection is writable.
 */
bool unset_scope_variable (ScriptVariableScopes& scopes,
std::string_view scope,
const std::string& name);

/**
 * One exchange's inputs: a composed request, auth-resolved unless its auth
 * waits in @ref late_auth, and the scripts that bracket it.
 *
 * `iteration` / `vu` / `iteration_count` / `iteration_data` belong to a caller
 * that binds a row: the scenario runner, per iteration, and `POST /execute`
 * when the payload names a `data` row (#601, where the send is row 0 of 1).
 * Every other caller leaves them unset so `pm.info.iteration` and
 * `pm.iterationData` read `undefined` (#300, #356; see ScriptContext).
 */
struct ExchangeInputs {
    vayu::Request request;
    /// This exchange's resolved, compiled element list (#1514) - what
    /// `request_composer.cpp`'s `compose_elements` resolved, compiled once by
    /// the caller. Null or empty runs nothing; a design send compiles its own
    /// (one exchange, nothing to reuse), the sequential runner reuses
    /// `ScenarioStep::elements`, compiled once when the plan resolved.
    std::shared_ptr<const std::vector<vayu::core::CompiledElement>> elements;
    std::optional<std::string> request_id;
    std::optional<std::string> request_name;
    std::optional<size_t> iteration;
    /// Which virtual user this exchange runs as, 1-based (#994). Set wherever
    /// @ref iteration is and never on its own: an iteration always belongs to a
    /// user, and neither of these paths has more than one - a collection run in
    /// design mode walks its sequence once, and a send with a row is that one
    /// user's row 0.
    std::optional<size_t> vu;
    std::optional<size_t> iteration_count;
    /// This step's position in the plan (#1515's `control.loop` /
    /// `control.transaction`), null for a design send, which resolves no plan.
    /// Forwarded verbatim into `ElementContext::step_position`.
    std::optional<size_t> step_position;
    /// The plan-wide element spans a scope-spanning kind reads against
    /// @ref step_position (#1515), and the run-scoped (sequential) or per-VU
    /// (load - not this path) map its controller kinds keep their own count in.
    /// Both null for a design send, which has neither a plan nor a run to keep
    /// state across exchanges - the controller kinds' null-state branches
    /// (`core/elements/controller_kinds.cpp` and its siblings) degrade safely
    /// with nothing to remember.
    const std::unordered_map<std::string, vayu::core::ElementSpan>* element_spans = nullptr;
    std::unordered_map<std::string, int64_t>* controller_state = nullptr;
    /// Whether the scripts may redirect the sequence around this exchange - the
    /// scenario runner's alone, exactly as `iteration` is (#355).
    bool in_scenario = false;
    /// Polled by a `step.before` kind's blocking wait (`timer.pacing`, #1498)
    /// to abort it early - the same role `scenario_runner.cpp`'s own
    /// `step.between` dispatch gives `timer.think` via a lambda over
    /// `RunContext::should_stop`. Null for a design send (a single exchange has
    /// nothing to interrupt) and for a caller that sets none, which leaves the
    /// wait uninterruptible.
    std::function<bool ()> should_stop;
    /// `ClientConfig::cancel` for this exchange's send, every `pm.sendRequest`
    /// its scripts make and the OAuth 2.0 token @ref late_auth acquires
    /// (#2683): `POST /execute` passes its `DisconnectWatch`'s flag, which
    /// `Server::stop()` and the caller hanging up both raise (#3383), so
    /// neither waits on the transfer. The scenario runner passes
    /// `RunContext::should_stop` for every step (#3397), which a Stop and an
    /// engine shutdown both raise; null leaves all three uncancellable.
    const std::atomic<bool>* cancel = nullptr;
    /// `ScriptContext::stop` for both scripts (#3460): the scenario runner
    /// passes `RunContext::should_stop`, so a Stop ends a step's running script
    /// rather than waiting out its `scriptTimeout`. Null for `POST /execute`,
    /// whose scripts no flag ends early.
    const std::atomic<bool>* stop = nullptr;
    /// The data row this iteration binds to `pm.iterationData`, or null when
    /// the run has none. Borrowed for the length of the call and outlived by
    /// the run's `ScenarioExecution` (#356).
    const nlohmann::json* iteration_data = nullptr;
    /// How this exchange's send - and any `pm.sendRequest` its scripts make -
    /// reaches the network (#705). Carried on the inputs rather than resolved
    /// here because `execute_exchange` reads no setting (its one `Database` is
    /// @ref token_cache); the two callers that do (the design route and the
    /// scenario runner) resolve it once and hand it down.
    vayu::http::TransportPolicy transport;
    /// What the engine adds to this exchange's send that the request itself
    /// does not name (#1229). Carried here for the reason @ref transport is:
    /// `execute_exchange` reads no setting, and the two callers that do resolve
    /// the policy once and hand it down, so a design send and a collection run
    /// cannot add different sets.
    vayu::http::DefaultHeaderPolicy default_headers;
    /**
     * @brief Largest response body this exchange's send reads into memory, 0 =
     *        unbounded (#1157).
     *
     * Carried here for the reason @ref transport is: the bound is
     * `maxDesignResponseBodyBytes`, `execute_exchange` reads no setting, and
     * both callers that do - `POST /execute` and the scenario runner, whose
     * steps are design-mode sends too - resolve it once per run and hand it
     * down. The default is the constant rather than 0 so that a caller which
     * resolves nothing is still bounded; a test that wants an unbounded read
     * sets it to 0.
     *
     * Reaching it keeps the prefix rather than failing the send
     * (`ClientConfig::truncate_over_limit`).
     */
    size_t max_response_bytes = vayu::core::constants::http::MAX_DESIGN_RESPONSE_BODY_BYTES;

    /**
     * @brief `ElementContext::max_body_bytes` (#1514's reopen): the
     *        `maxElementBodyBytes` config entry, resolved once per run for the
     *        same reason @ref max_response_bytes is - `execute_exchange` reads
     *        no setting itself.
     */
    size_t max_element_body_bytes = vayu::core::constants::elements::MAX_BODY_BYTES;

    /// What bounds `pm.response.events` and a `metric.record` `eventJsonpath`
    /// (#3780) when this exchange's send was a bounded stream
    /// (`Request::stream_bounds`, #3769): the run's `sse*` settings, which the
    /// scenario runner reads once. A design send leaves the default; its
    /// buffered send is never a stream, so nothing reads it.
    vayu::http::SseLimits sse_limits;

    /// Bound onto `ElementContext::pacing_state` / `rng` / `timers_override`
    /// (#1498), for a `timer.pacing` or gaussian `timer.think` element this
    /// exchange's `step.before` / `step.between` dispatch runs. Null for a
    /// design send (a one-off exchange has no run to be reproducible against
    /// and no previous pass to measure a cadence from) - only the scenario
    /// runner's `run_step_exchange` sets these, from the run's own
    /// `RunContext`.
    std::unordered_map<std::string, int64_t>* pacing_state = nullptr;
    std::mt19937_64* rng                                   = nullptr;
    const vayu::core::TimersOverride* timers_override      = nullptr;

    /// `metric.record`'s and `pm.metrics`'s write destination (#1500). Null for
    /// a context with no run behind it - a bare design send - which is what
    /// makes both report "not available here" rather than silently recording
    /// nowhere; the scenario runner is the one caller that binds this, to its
    /// run's `MetricsCollector`.
    std::function<void (const std::string& name, vayu::core::CustomMetricType type, double value)> record_metric;

    /// The file rule for this exchange (`file_ref.hpp`): the design send's own
    /// plan over the stored `file_roots`, or the run's, which already checked
    /// every path its steps can name. Applied after the residual pass and
    /// before the send. Null checks against no allowed folder at all, so a
    /// caller that forgets it refuses every file nobody chose in the editor
    /// rather than sending it.
    vayu::http::FilePlan* files = nullptr;

    /// Auth whose credentials still hold a name only the scopes answer
    /// (`core::credentials_await_scripts`, #2473), with any row already joined
    /// in; the build left @ref request without it, and this exchange applies it
    /// through @ref apply_late_auth after the pre-request script and the
    /// residual pass. Empty when the build or the bind applied the auth, which
    /// is every request whose credentials hold no such name.
    std::optional<vayu::http::Auth> late_auth;

    /// The OAuth 2.0 token cache a @ref late_auth config acquires through
    /// (#2521). The one `Database` this exchange touches, and only for that;
    /// null refuses such a config (`oauth2_no_database`) rather than sending
    /// the request without its token.
    vayu::db::Database* token_cache = nullptr;

    /// The hosts the caller allows this exchange to reach (`target_policy.hpp`),
    /// judged after the pre-request script and the residual pass and before
    /// the late auth, so a refused target fetches no token either; the late
    /// auth then judges its OAuth 2.0 token endpoints by it too. Null for a
    /// caller that states none, which sends wherever the request names.
    const vayu::http::TargetPolicy* target_policy = nullptr;

    /// `POST /execute`'s `snapshotList` (#3824): the list whose every page the
    /// reply's `mcp.list` carries when the reply pages it, read once with any
    /// `assert.snapshot` on the step (`core::record_whole_list`). Null, as for
    /// every other caller, asks for nothing.
    const vayu::core::SnapshotList* snapshot_list = nullptr;
};

/** What one exchange produced. */
struct ExchangeOutcome {
    /// The request as it went out - i.e. after the pre-request script's
    /// write-back, which is what the stored trace and the app's raw-request
    /// view must show.
    vayu::Request request;
    vayu::Response response;
    vayu::ScriptResult pre_script_result;
    vayu::ScriptResult post_script_result;
    /// One entry per compiled element the pipeline ran on this exchange - in
    /// `step.before` then `step.after` order, `script.pre` / `script.post`
    /// included beside `extract.*` / `assert.*` (#1514). Empty for an exchange
    /// with no elements at all, and for one the pre-request script skipped
    /// before `step.after` ran.
    std::vector<vayu::core::ElementOutcome> element_outcomes;
    /// Wall time spent inside the pre- and post-request script runs together
    /// (#2132), `pm.sendRequest` included. Read by `POST /execute`, which
    /// subtracts it from the handler's elapsed time to report `timing.engineMs`
    /// as Vayu's own cost and reports it as `timing.scriptMs` (#3676), and by a
    /// collection run's step trace (`scriptMs`).
    double script_ms = 0.0;
    /// What @ref ExchangeInputs::late_auth waited on an OAuth 2.0 token
    /// endpoint for (`AuthApplyResult::token_fetch_ms`), zero for a cached
    /// token and every other mode. Subtracted beside @ref script_ms.
    double auth_fetch_ms = 0.0;
    /// The rule's code when the residual pass or the late auth refused the
    /// send (@ref ResidualRefusal::code), beside the status-0 `response`
    /// carrying its sentence; empty otherwise. `POST /execute` answers it as
    /// `refusalCode`.
    std::string refusal_code;
    /// Every `{{name}}` still on the request when it went to the transfer,
    /// after the residual pass and the late auth (`unresolved_token_names`);
    /// empty for a request refused before the transfer or skipped. A
    /// collection run's step counts them (#3248).
    std::vector<std::string> unresolved_tokens;
    /**
     * Whether the request was actually sent.
     *
     * False only when the pre-request script called
     * `pm.execution.skipRequest()`: `response` is then default-constructed,
     * which reports neither an error nor a status, so a caller that classified
     * the outcome from the response alone would call a skipped step a pass -
     * the false-pass class #180 exists to eliminate. The test script does not
     * run on that path either; there is no response for it to assert on.
     */
    bool sent = true;
};

/**
 * Why a residually-resolved request must not be sent, in the two shapes its two
 * callers answer in.
 *
 * The pass serves a buffered send, which has a response to fill in, and a
 * streaming one, which has not answered its route yet - so it carries both
 * rather than making either caller derive the other's half from a message.
 */
struct ResidualRefusal {
    /// The pre-send gate's shape, which every buffered driver renders: an
    /// `InternalError` carrying the reason, answered as a status-0 response
    /// rather than a transfer.
    vayu::Error error;
    /// The `POST /compose` code for the same rule, for the streaming send's
    /// `400`. It comes from the file that holds the rule
    /// (`http/header_names.hpp`), so composition and this pass cannot name one
    /// refusal two ways.
    std::string code;
};

/**
 * Where @ref apply_late_auth acquires a deferred OAuth 2.0 token (#2521), and
 * what that acquisition waited on the provider for.
 */
struct LateTokenAcquisition {
    /// The token cache `apply_auth` reads and writes; null refuses OAuth 2.0.
    vayu::db::Database* token_cache = nullptr;
    /// The caller's host rule, judged on the resolved config's token endpoints
    /// before the cache is read (`refuse_token_endpoints`): a script can set
    /// the `accessTokenUrl` as easily as the request's URL. Null for none.
    const vayu::http::TargetPolicy* target_policy = nullptr;
    /// `ClientConfig::cancel` for the token request (#2683), the exchange's own
    /// (`ExchangeInputs::cancel`). Null for none.
    const std::atomic<bool>* cancel = nullptr;
    /// Added to by every acquisition (`AuthApplyResult::token_fetch_ms`).
    double fetch_ms = 0.0;
};

/**
 * Resolve the `{{tokens}}` composition left behind, against the variable state
 * a pre-request script has just written (#1008).
 *
 * Composition happens first, and exactly once: this pass only ever
 * sees the names composition left written - one it could not answer (#1009),
 * and every name a scope answers in a request a pre-request script runs
 * before (#2521). A value composition *did* substitute is finished text here -
 * the pass reads the request, not composition's decisions - so nothing is
 * resolved twice.
 *
 * It exists because the canonical imported auth pattern is a pre-request script
 * that fetches a token, `pm.environment.set("token", …)`, and a request that
 * sends `Bearer {{token}}`. Resolved before the script, the send would carry
 * the *previous* run's token - silently, and against a lenient API
 * successfully.
 * Postman resolves after the script, and so does a scripted request here.
 *
 * The same rules composition resolves by, because it is the same resolver: a
 * name nothing answers stays literal, a value holding tokens of its own is
 * followed under #1009's bound, and `{{data.column}}` is left alone - the data
 * namespace is bound per iteration by whoever owns the row, and a column no row
 * has has already been refused there.
 *
 * @param scopes Read as the scripts left them; the same layering
 *               `pm.variables.get` reads a name through.
 *
 * A request holding no `{{` at all - every unscripted request whose names
 * composition answered - pays one search per field and nothing else.
 *
 * @return why this request must not be sent: a header variable whose value
 *         ends or cuts the line (`UNSENDABLE_HEADER_CODE`, refused before
 *         anything is rewritten), or a resolved header name that lands on one
 *         the request already carries (`http/header_names.hpp`, #1051),
 *         is nothing (#1084) or is not a token (#2467) - each refused in the
 *         words and under the code `POST /compose` uses for it.
 *         `std::nullopt` is the ordinary answer, the request resolved in
 *         place.
 */
[[nodiscard]] std::optional<ResidualRefusal>
resolve_residual_tokens (vayu::Request& request, const ScriptVariableScopes& scopes);

/**
 * The same pass, over an already-flattened variable map rather than a
 * @ref ScriptVariableScopes (#1495).
 *
 * A load run's per-VU resolution reads this overload directly: the run's base
 * map is flattened once (@ref flatten_variable_scopes) and a VU's small
 * @ref ScopeOverlay is merged onto a copy of it per submission, which costs
 * proportional to what that VU actually wrote rather than to the run's whole
 * variable set or its collection-ancestor chain. The @p scopes overload above
 * is a thin wrapper over this one, so the two can never disagree about what
 * "resolve" means.
 */
[[nodiscard]] std::optional<ResidualRefusal>
resolve_residual_tokens (vayu::Request& request, const vayu::http::VariableValues& vars);

/**
 * The same pass over a single-request load run's shared template, once, before
 * it is split for the per-iteration bind (#3253): what makes a raw `POST /runs`
 * naming an `environmentId` or a `requestId` read its `{{names}}` as
 * `POST /execute` does, while a token-free run's fast path (#992) stays free.
 *
 * It leaves every token the bind owns written as it stands - `{{data.*}}`,
 * the `{{$vu}}` / `{{$iteration}}` identity, a generator such as `{{$guid}}`
 * (`DynamicResolution::Defer`) and a bare name in @p bound_columns, which the
 * row answers ahead of any scope (#1007) - and writes into the URL only the
 * path values it answered (`PathSettle::Answered`), the rest waiting on the
 * bind. The refusals are the pass's own.
 */
[[nodiscard]] std::optional<ResidualRefusal> resolve_load_template_tokens (vayu::Request& request,
const vayu::http::VariableValues& vars,
const vayu::http::BoundColumnNames& bound_columns);

/**
 * The same run's credentials, held back from the build, resolved once against
 * @p vars at start (#3288) and not applied: the caller applies them, or the
 * per-iteration bind does when a token it owns is left. Each credential is
 * resolved as @ref apply_late_auth resolves it (a generator generated once, as
 * composition generates one in an auth block, #995), except that `{{data.*}}`,
 * the identity and a bare name in @p bound_columns survive for the bind. A
 * value that cannot be spelled in the header line its credential is written
 * into is resolved anyway and answered as `unsendable_header`.
 */
[[nodiscard]] std::optional<ResidualRefusal> resolve_load_auth_tokens (vayu::http::Auth& auth,
const vayu::http::VariableValues& vars,
const vayu::http::BoundColumnNames& bound_columns);

/**
 * Apply auth the build deferred because a credential holds a name only the
 * variable scopes answer (`core::credentials_await_scripts`, #2473) -
 * one nothing answered at composition, or any name of a request a pre-request
 * script runs before (#2521): each credential resolved against @p vars by the
 * resolver the residual pass uses, then `apply_auth`.
 *
 * Called after the pre-request script and the residual pass, never before:
 * the point is that `pm.environment.set("password", …)` reaches a basic pair
 * before it is base64-encoded, which no pass over the request can do after.
 * It is Postman's order, with what follows from it: the script's
 * `pm.request.headers` does not hold the engine-applied header, and a header
 * the script set still wins, by `apply_auth`'s own rule (#2475). A name
 * nothing answers is encoded as written. A script that
 * assigned `pm.request.auth` (`Request::auth_from_script`, #3131) replaced
 * the block outright, so nothing of it is applied and no token is fetched.
 *
 * An OAuth 2.0 config (#2521) has every string resolved the same way, and only
 * then is its token acquired through @p acquisition's cache, so the cache key
 * is the resolved config's and a script that changed a client secret or scope
 * reaches the token endpoint. The endpoints it would post to are judged by
 * @p acquisition's target policy first, as resolved.
 *
 * @return why the send must not go out, in the residual pass's shape: a
 *         variable in a bearer token or a header-placed api key whose value
 *         ends or cuts the header line (`UNSENDABLE_HEADER_CODE`, named as the
 *         residual pass names a header row's, though the auth is applied
 *         first, so a load run, which never refuses, still sends it); or, when
 *         `apply_auth` fails, an api key name that is not a header name, an
 *         OAuth 2.0 token endpoint the target policy refuses (`InvalidUrl`,
 *         `target_not_allowed` or `target_host_unknown`), or an OAuth 2.0
 *         token not acquired (`oauth2_no_database` with no @p acquisition).
 */
[[nodiscard]] std::optional<ResidualRefusal> apply_late_auth (vayu::Request& request,
vayu::http::Auth auth,
const vayu::http::VariableValues& vars,
LateTokenAcquisition* acquisition = nullptr);

/**
 * @p policy's verdict on @p request (`refuse_target`) in the residual pass's
 * shape: an `InvalidUrl` error, the code `target_not_allowed` or
 * `target_host_unknown`. Nothing when @p policy is null or admits the host.
 * Both design sends call it at the same point, after the residual pass and
 * before the late auth.
 */
[[nodiscard]] std::optional<ResidualRefusal>
refuse_disallowed_target (const vayu::http::TargetPolicy* policy, const vayu::Request& request);

/** @ref apply_late_auth over the scopes, flattened as the residual pass reads them. */
[[nodiscard]] std::optional<ResidualRefusal> apply_late_auth (vayu::Request& request,
vayu::http::Auth auth,
const ScriptVariableScopes& scopes,
LateTokenAcquisition* acquisition = nullptr);

/**
 * Every `{{name}}` still on @p request, without attempting to resolve any of
 * them (#1503).
 *
 * The load path's cheaper question: not "what do these resolve to" (which needs
 * the scopes `resolve_residual_tokens` reads) but "were any left" - asked over
 * the same fields that pass walks, so a load run that never spends the residual
 * pass can still say what it did not fix. A request holding no `{{` at all pays
 * one search per field and nothing else, exactly as the residual pass does;
 * @p request is taken by reference only because @ref resolvable_strings is, not
 * because this reads anything mutable.
 */
[[nodiscard]] std::vector<std::string> unresolved_token_names (vayu::Request& request);

/**
 * The residual pass as the load paths run it before a submission: resolve
 * against @p vars, then apply @p late_auth (@ref apply_late_auth, #2473)
 * against the same map, then report.
 *
 * Never refused, only counted (#1503): the request is sent whatever this
 * answers, so the late auth is applied even after a refusal, and a credential
 * name nothing answers is encoded as written.
 *
 * @return what the run counts as unresolved, empty when nothing: the
 *         refusal's sentence when the pass refused, otherwise every `{{name}}`
 *         still on the request. A late bearer token or api key still holding
 *         one is among them; a name inside a basic pair's base64 is not.
 */
[[nodiscard]] std::vector<std::string> resolve_load_residuals (vayu::Request& request,
const vayu::http::VariableValues& vars,
std::optional<vayu::http::Auth> late_auth);

/**
 * Run one exchange: pre-request script, send, test script.
 *
 * @param engine     Reused across calls; contexts are pooled, so a scenario run
 *                   builds one engine and spends it on every step.
 * @param jar        The environment's cookie jar, shared by the send and by
 *                   both scripts' `pm.cookies` so they cannot disagree about
 *                   which session they are looking at.
 * @param cookie_scope  The environment id, or `NO_ENVIRONMENT_SCOPE`.
 * @param scopes     Mutated in place: this is how a script's
 * `pm.environment.set` in one step is readable by the next.
 *
 * The pre-request script's jar writes ride the send that follows; the test
 * script's are applied here, because no transfer is left to carry them. Either
 * way exactly once - see cookie_jar.hpp.
 *
 * Persisting the result is deliberately *not* here: a design run stores one row
 * and flips the run's status, a scenario run stores one row per step and
 * decides an outcome from the test results. Only the caller knows which.
 */
ExchangeOutcome execute_exchange (vayu::runtime::ScriptEngine& engine,
vayu::http::CookieJar& jar,
const std::string& cookie_scope,
ScriptVariableScopes& scopes,
ExchangeInputs inputs);

/**
 * What this database is configured to let a design-mode send read
 * (`maxDesignResponseBodyBytes`, #1157).
 *
 * One function rather than the same `get_config_int` at each of the two call
 * sites - `POST /execute` and the scenario runner - because a key spelled twice
 * is a key one of them can spell wrong, and a wrong spelling here falls back to
 * the compiled-in default silently: the Settings control would go on reading as
 * though it worked. This is what a test can call.
 */
[[nodiscard]] size_t design_response_body_bound (vayu::db::Database& db);

/**
 * One numeric field of a payload: what it is called on the wire, and the
 * closed interval it must fall in. Kept as data so a route's checks read as a
 * table rather than hand-written branches that can drift apart.
 */
struct NumericRunField {
    const char* key;
    int64_t min;
    int64_t max;
    const char* why; // appended to the message, explains the bound
};

/**
 * The `timeout` bound, in milliseconds. One definition for every writer of a
 * timeout: `POST /execute` and `POST /runs` hold a payload to it, and a stored
 * request's `timeout` (#2937) is held to it on `POST`/`PUT /requests`,
 * `POST /import/apply` and an OpenAPI import's `x-vayu-request.settings`.
 */
inline constexpr NumericRunField REQUEST_TIMEOUT_FIELD{ "timeout", 1, 86400000,
    "A transfer with no timeout never completes, so the run can never reach a "
    "terminal status." };

/**
 * Why @p payload's @p field is unusable - present but not a JSON number, or
 * outside its range - naming the field; nothing when it is usable. Absent and
 * `null` are always usable: every such field has a default.
 */
[[nodiscard]] std::optional<std::string>
check_numeric_field (const nlohmann::json& payload, const NumericRunField& field);

/**
 * Why @p holder's `streamTextPath` (#3773) cannot be stored or sent: a value
 * that is not a string, or a path outside the JSONPath subset the elements
 * read (`vayu/core/json_path.hpp`). Nothing when it is absent, `null` or a
 * path in the subset. Whether the request streams is the caller's rule:
 * `read_stream_flag` for a send or a run, the request applier for a stored
 * row, `x-vayu-request.settings` for an import. Here beside
 * `check_numeric_field` for the reason it is: that reader is in `core/`.
 */
[[nodiscard]] std::optional<std::string> stream_text_path_problem (
const nlohmann::json& holder);

/**
 * Why @p holder's `streamFirstContentMarker` (#3774) cannot be stored or sent:
 * a value that is not a string, an empty one (it would match before any byte
 * arrived), one past `constants::sse::MAX_FIRST_CONTENT_MARKER_BYTES`, or one
 * holding a NUL byte. Nothing when it is absent, `null` or usable. Whether the
 * request streams is the caller's rule, as for `stream_text_path_problem`.
 */
[[nodiscard]] std::optional<std::string> stream_first_content_marker_problem (
const nlohmann::json& holder);

/**
 * The timeout a request or run payload sends with: its own numeric `timeout`
 * when it carries one, otherwise `configured_default`. Absent and `null` both
 * mean "use the default". Reads, never validates: every route range-checks
 * `timeout` (`REQUEST_TIMEOUT_FIELD` above) before this.
 */
[[nodiscard]] int resolve_request_timeout_ms (const nlohmann::json& payload,
int configured_default);

/**
 * The same, with the default read from this database's `defaultTimeout` setting
 * (compiled-in `DEFAULT_TIMEOUT_MS` when unset). The one place the key is
 * spelled, for `POST /execute`, a scenario plan and a load run alike: a load
 * run reading its own literal would ignore the setting (#2798).
 */
[[nodiscard]] int resolve_request_timeout_ms (const nlohmann::json& payload,
vayu::db::Database& db);

/**
 * What this database is configured to let an `extract.json` / `assert.jsonpath`
 * element parse as JSON (`maxElementBodyBytes`, #1514's reopen), for the same
 * reason its `maxDesignResponseBodyBytes` sibling above is one function: every
 * call site that resolves `ElementContext::max_body_bytes` shares one spelling
 * of the key.
 */
[[nodiscard]] size_t element_body_bound (vayu::db::Database& db);

/**
 * What this database is configured to let a load-run transfer read
 * (`maxResponseBodyBytes`), for the same reason its design-mode sibling above
 * is one function: two call sites, one spelling.
 *
 * It reads a *load* bound from a header about the design exchange because the
 * two callers are the two halves of one run - the event loop reads it for the
 * transfers, and the deferred `tests` pass reads it for the `pm.sendRequest`
 * those scripts may make (#1188) - and a script that runs once per sampled
 * response belongs to the load path's memory budget.
 *
 * It clamps with `std::max (0, ...)`, which the design-mode sibling does not:
 * the config route holds both keys at 1024 or more, so the clamp guards only a
 * row written before that validation existed, nothing a caller can do.
 */
[[nodiscard]] size_t load_response_body_bound (vayu::db::Database& db);

} // namespace vayu::http::routes
