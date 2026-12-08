#pragma once

/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @brief Common types used throughout Vayu Engine
 */

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <expected>
#include <initializer_list>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <variant>
#include <vector>

// For `RequestExample::origin`'s default. The only bound-carrying header this
// one needs; constants.hpp depends on nothing but the version string, so it
// cannot cycle back here.
#include "vayu/core/constants.hpp"

// For `StreamTextPath`'s steps. Depends on nothing but the standard library
// and nlohmann, so it cannot cycle back here.
#include "vayu/core/json_path.hpp"

// For `CaseInsensitiveLess`, whose fold is the engine's one ASCII fold. Depends
// on nothing but the standard library, so it cannot cycle back here either.
#include "vayu/utils/ascii_case.hpp"

// For `ScriptResult::script_requests`, which are trace nodes (#3633). A
// forward declaration is not enough: every file that copies or destroys a
// `ScriptResult` instantiates the vector's members.
#include <nlohmann/json.hpp>

namespace vayu::http {
class ApprovedFile;        // vayu/http/file_ref.hpp
class StreamContentMarker; // vayu/http/stream_content_marker.hpp
} // namespace vayu::http

namespace vayu {

// ============================================================================
// Time Types
// ============================================================================

using Clock     = std::chrono::steady_clock;
using TimePoint = Clock::time_point;
using Duration  = std::chrono::milliseconds;

// ============================================================================
// HTTP Types
// ============================================================================

#ifdef WIN32
// Un-define Windows macros that conflict with Vayu types
#ifdef DELETE
#undef DELETE
#endif
#ifdef ERROR
#undef ERROR
#endif
#endif

enum class HttpMethod : std::uint8_t {
    GET,
    POST,
    PUT,
    DELETE,
    PATCH,
    HEAD,
    OPTIONS
};

inline const char* to_string (HttpMethod method) {
    switch (method) {
    case HttpMethod::GET: return "GET";
    case HttpMethod::POST: return "POST";
    case HttpMethod::PUT: return "PUT";
    case HttpMethod::DELETE: return "DELETE";
    case HttpMethod::PATCH: return "PATCH";
    case HttpMethod::HEAD: return "HEAD";
    case HttpMethod::OPTIONS: return "OPTIONS";
    }
    return "UNKNOWN";
}

inline std::optional<HttpMethod> parse_method (const std::string& str) {
    if (str == "GET")
        return HttpMethod::GET;
    if (str == "POST")
        return HttpMethod::POST;
    if (str == "PUT")
        return HttpMethod::PUT;
    if (str == "DELETE")
        return HttpMethod::DELETE;
    if (str == "PATCH")
        return HttpMethod::PATCH;
    if (str == "HEAD")
        return HttpMethod::HEAD;
    if (str == "OPTIONS")
        return HttpMethod::OPTIONS;
    return std::nullopt;
}

/**
 * @brief Case-insensitive ordering for HTTP header names.
 *
 * HTTP header field names are case-insensitive (RFC 9110 §5.1), so the Headers
 * map treats `Authorization` and `authorization` as one key, which rules out
 * duplicate-header and missed-lookup bugs.
 */
struct CaseInsensitiveLess {
    bool operator() (const std::string& a, const std::string& b) const {
        return std::lexicographical_compare (
        a.begin (), a.end (), b.begin (), b.end (), [] (char c1, char c2) {
            return utils::ascii_lower (c1) < utils::ascii_lower (c2);
        });
    }

    /// Header-name equality, for callers comparing a name outside the map: the
    /// map ordering's rule, not a private lower-casing copy at each call site.
    /// Both halves fold through `utils::ascii_lower` (#1060), so the map's
    /// ordering and this answer cannot disagree about what two names being the
    /// same means.
    static bool equal (const std::string& a, const std::string& b) {
        return utils::ascii_lower_equal (a, b);
    }
};

/**
 * @brief HTTP headers, one value per name (case-insensitive keys).
 *
 * A response's folded map and a header set that is single-valued by contract
 * (`Client::get`, a script's `pm.request.headers`). A request's own headers
 * are a `HeaderList`, because a name can go out more than once.
 */
using Headers = std::map<std::string, std::string, CaseInsensitiveLess>;

/**
 * @brief One response header line as it arrived (#2460).
 *
 * `Headers` folds a repeated name into one lower-cased entry; this keeps what
 * the fold throws away. `name` is as received, case kept. `value` has the
 * leading and trailing space and tab of RFC 9110 section 5.5 removed.
 */
struct HeaderLine {
    std::string name;
    std::string value;

    bool operator== (const HeaderLine&) const = default;
};

/**
 * @brief A request's headers as the lines that go on the wire, in order
 *        (#2466).
 *
 * `Headers` holds one value per name; a `curl_slist` carries any number of
 * same-named lines and sends them in order. So a request keeps every line it
 * was given, each in its own spelling, and the order it was given them in is
 * the order they are sent in.
 *
 * Every lookup compares names without case, as `Headers` does. `operator[]` is
 * the single-valued write: it leaves one line under the name (the first one's
 * spelling and place), which is what an engine-applied header such as auth
 * means. `add` appends, which is what an authored row means.
 */
class HeaderList {
    public:
    using value_type     = HeaderLine;
    using iterator       = std::vector<HeaderLine>::iterator;
    using const_iterator = std::vector<HeaderLine>::const_iterator;

    HeaderList () = default;
    HeaderList (std::initializer_list<HeaderLine> lines) : lines_ (lines) {
    }
    /// One line per entry of a single-valued map, in the map's order.
    explicit HeaderList (const Headers& folded) {
        lines_.reserve (folded.size ());
        for (const auto& [name, value] : folded) {
            lines_.push_back ({ name, value });
        }
    }

    [[nodiscard]] iterator begin () noexcept {
        return lines_.begin ();
    }
    [[nodiscard]] iterator end () noexcept {
        return lines_.end ();
    }
    [[nodiscard]] const_iterator begin () const noexcept {
        return lines_.begin ();
    }
    [[nodiscard]] const_iterator end () const noexcept {
        return lines_.end ();
    }
    [[nodiscard]] bool empty () const noexcept {
        return lines_.empty ();
    }
    [[nodiscard]] size_t size () const noexcept {
        return lines_.size ();
    }
    [[nodiscard]] const std::vector<HeaderLine>& lines () const noexcept {
        return lines_;
    }
    void clear () noexcept {
        lines_.clear ();
    }

    /// The first line under @p name, or `end ()`.
    [[nodiscard]] const_iterator find (std::string_view name) const {
        return std::find_if (lines_.begin (), lines_.end (),
        [name] (const HeaderLine& line) { return names_one (line.name, name); });
    }
    [[nodiscard]] iterator find (std::string_view name) {
        return std::find_if (lines_.begin (), lines_.end (),
        [name] (const HeaderLine& line) { return names_one (line.name, name); });
    }
    [[nodiscard]] bool contains (std::string_view name) const {
        return find (name) != end ();
    }
    /// How many lines carry @p name.
    [[nodiscard]] size_t count (std::string_view name) const {
        return static_cast<size_t> (std::count_if (lines_.begin (), lines_.end (),
        [name] (const HeaderLine& line) { return names_one (line.name, name); }));
    }
    /// The first line's value under @p name; throws `std::out_of_range` when
    /// there is none, as `std::map::at` does.
    [[nodiscard]] const std::string& at (std::string_view name) const {
        const auto it = find (name);
        if (it == end ()) {
            throw std::out_of_range ("no header named " + std::string (name));
        }
        return it->value;
    }

    /// Append a line, whatever is already there under its name.
    void add (std::string name, std::string value) {
        lines_.push_back ({ std::move (name), std::move (value) });
    }
    /// The value of the one line left under @p name: the first keeps its
    /// spelling and place, every later one is removed, and a name not there
    /// is appended with an empty value - `std::map`'s `operator[]`, kept to
    /// one line per name.
    std::string& operator[] (std::string_view name) {
        auto first = find (name);
        if (first == end ()) {
            lines_.push_back ({ std::string (name), std::string () });
            return lines_.back ().value;
        }
        const auto offset = first - lines_.begin ();
        lines_.erase (
        std::remove_if (first + 1, lines_.end (),
        [name] (const HeaderLine& line) { return names_one (line.name, name); }),
        lines_.end ());
        return lines_.at (static_cast<size_t> (offset)).value;
    }
    /// Remove every line under @p name; how many there were.
    size_t erase (std::string_view name) {
        return std::erase_if (lines_,
        [name] (const HeaderLine& line) { return names_one (line.name, name); });
    }

    /**
     * One value per name: a repeated name's values joined with `", "` (RFC 9110
     * section 5.3), `Cookie`'s with `"; "` (RFC 6265 section 5.4), under the
     * first line's spelling. For the readers that hold a header as one value -
     * a script's `pm.request.headers`, the `requestHeaders` record.
     */
    [[nodiscard]] Headers folded () const {
        Headers out;
        for (const auto& [name, value] : lines_) {
            const auto [it, inserted] = out.emplace (name, value);
            if (!inserted) {
                it->second += (names_one (name, "Cookie") ? "; " : ", ") + value;
            }
        }
        return out;
    }

    bool operator== (const HeaderList&) const = default;

    private:
    static bool names_one (std::string_view a, std::string_view b) {
        return utils::ascii_lower_equal (a, b);
    }

    std::vector<HeaderLine> lines_;
};

/**
 * @brief Request body content types
 *
 * `Form` is `x-www-form-urlencoded` and `FormData` is `multipart/form-data`.
 * Both carry their content as `Body::fields`, never as `Body::content` - see
 * `vayu/http/form_body.hpp` for the wire encoding of each.
 */
enum class BodyMode : std::uint8_t {
    None,
    Json,
    Text,
    Form,
    FormData,
    Binary,
    GraphQL,
    JsonRpc,
    Xml,
    Mcp
};

/**
 * @brief What a `form-data` part carries: typed text, or a file from disk.
 *
 * `x-www-form-urlencoded` has no file form - its wire encoding is a string of
 * pairs - so a `File` part is only ever valid under `BodyMode::FormData`, and
 * `parse_form_fields` refuses it anywhere else.
 */
enum class FormFieldType : std::uint8_t { Text, File };

/**
 * @brief A file on this machine that a request body sends: the whole body of a
 * `binary` request, or one `form-data` file part (whose members `FormField`
 * mirrors).
 *
 * `src` is an absolute path, stored as written. Whether it may be sent is a
 * property of the path on this machine, never of the reference: it must lie
 * under a folder the user allowed (`file_roots`) or be a file a person picked
 * (`file_grants`), both read by `vayu::http::FileAccessPolicy` (#2356). See
 * `vayu/http/file_ref.hpp` for the rule.
 *
 * The last four members are filled once per send or run by the plan step, never
 * stored or serialised, all off the one file the rule approved and opened: a
 * file at or under `INLINE_FILE_LIMIT` is read once into `inline_bytes` and
 * shared by every transfer of a run; a larger one streams from `approved`,
 * never from `src` again (#2678).
 */
struct FileRef {
    std::string src;
    std::string file_name;    // declared filename; empty = basename of `src`
    std::string content_type; // empty = derived (see `implied_content_type`)
    std::shared_ptr<const std::string> inline_bytes;
    std::string sha256;
    std::uint64_t size = 0;
    // The open file a streamed body is read from; null for an inline one.
    std::shared_ptr<const vayu::http::ApprovedFile> approved;
};

/// The largest file a run reads once and shares across its transfers; a larger
/// one is streamed from the open file the plan approved.
inline constexpr std::size_t INLINE_FILE_LIMIT = std::size_t{ 4 } * 1024 * 1024;

/**
 * @brief A folder the user allowed Vayu to read request-body files from without
 * choosing each one in the editor (`file_roots` table, schema version 3).
 */
struct FileRoot {
    std::string id;
    std::string path;
    std::int64_t created_at = 0;
};

/**
 * @brief One file a person picked, which Vayu may send from wherever it lies
 * (`file_grants` table, schema version 6, #2356).
 *
 * `path` is the file's canonical form at the moment it was picked (every
 * symlink resolved), and a send compares the canonical form of what it is about
 * to read against it exactly, so a link swapped after the pick names another
 * file and is refused.
 */
struct FileGrant {
    std::string id;
    std::string path;
    std::int64_t created_at = 0;
};

/**
 * @brief One entry of a form body.
 *
 * Mirrors the renderer's `KeyValueEntry`: a disabled row is stored and
 * round-tripped, and dropped only when the body is put on the wire.
 *
 * A **file part** (`type == FormFieldType::File`) names a path in `src` rather
 * than carrying bytes in `value`. The file rule opens it once, when it approves
 * it, and every transfer reads that open file (`approved`), never `src` again.
 * `file_name` and `content_type` override what the part declares about itself;
 * empty means derived (the basename, and `vayu::http::file_part_content_type`).
 * A file part whose `src` is empty, unreadable or untrusted is refused before
 * the transfer starts - see `vayu::http::unsendable_file_ref`. A text part may
 * carry `content_type` too, sent as that part's own Content-Type (#2539).
 */
struct FormField {
    FormField () = default;
    /// A text part, what three positional values mean. Written out rather than
    /// left to aggregate initialization, so the file members below do not turn
    /// every `{key, value, enabled}` in the tree into a
    /// `-Wmissing-field-initializers` warning.
    FormField (std::string field_key, std::string field_value, bool is_enabled = true)
    : key (std::move (field_key)), value (std::move (field_value)),
      enabled (is_enabled) {
    }

    std::string key;
    std::string value;
    bool enabled       = true;
    FormFieldType type = FormFieldType::Text;
    std::string src;          // file parts only - a path on this machine
    std::string file_name;    // declared filename; empty = basename of `src`
    std::string content_type; // per-part Content-Type; empty = derived
    // Plan-time, never serialised: the file `FilePlan` approved and opened
    // (#2416). Null until it fills the part, and the send gate refuses an
    // enabled file part without it.
    std::shared_ptr<const vayu::http::ApprovedFile> approved;
};

/**
 * @brief One `x-mcp-header` annotation in an MCP tool's `inputSchema`: the
 *        argument at `path` (the chain of `properties` keys leading to it) is
 *        mirrored as the header `Mcp-Param-<header>`.
 */
struct McpParamHeader {
    std::vector<std::string> path;
    std::string header;
};

/**
 * @brief What a send reads of an `mcp` body's stored `mcpTool`
 *        (`{name, inputSchema}`, #3762): the tool it describes and the
 *        arguments its schema mirrors into headers. Read by
 *        `vayu::http::read_mcp_tool`; the stored object itself stays in the
 *        request's body blob.
 */
struct McpTool {
    std::string name;
    std::vector<McpParamHeader> param_headers;
};

/**
 * @brief Request body
 *
 * Exactly one of `content`, `fields` and `file` carries the body: the two form
 * modes use `fields`, `Binary` uses `file`, every other content-bearing mode
 * uses `content`. `mcp_tool` is read for the `Mcp` mode only.
 */
struct Body {
    BodyMode mode = BodyMode::None;
    std::string content;
    std::vector<FormField> fields;
    FileRef file;
    std::optional<McpTool> mcp_tool;
};

/**
 * @brief Transport HTTP version for a request, stored as TEXT in the DB.
 *
 * `all_http_versions()` is the single enumeration of this domain - request
 * validation and the seeded config `options` list both derive their allowed
 * values from it rather than writing a literal list, so the two cannot drift.
 */
enum class HttpVersion : std::uint8_t { Auto, Http1_1, Http2 };

inline std::string to_string (HttpVersion version) {
    switch (version) {
    case HttpVersion::Auto: return "auto";
    case HttpVersion::Http1_1: return "http1.1";
    case HttpVersion::Http2: return "http2";
    }
    return "unknown";
}

inline std::string http_version_label (HttpVersion version) {
    switch (version) {
    case HttpVersion::Auto: return "Auto";
    case HttpVersion::Http1_1: return "HTTP/1.x";
    case HttpVersion::Http2: return "HTTP/2";
    }
    return "Unknown";
}

inline std::optional<HttpVersion> http_version_from_string (const std::string& str) {
    if (str == "auto")
        return HttpVersion::Auto;
    if (str == "http1.1")
        return HttpVersion::Http1_1;
    if (str == "http2")
        return HttpVersion::Http2;
    return std::nullopt;
}

inline const std::vector<HttpVersion>& all_http_versions () {
    static const std::vector<HttpVersion> versions = { HttpVersion::Auto,
        HttpVersion::Http1_1, HttpVersion::Http2 };
    return versions;
}

constexpr HttpVersion DEFAULT_HTTP_VERSION = HttpVersion::Auto;

/**
 * @brief A load run's live stream counters (#3236, #3304), shared by every
 *        streaming transfer of the run and read by the live tick.
 *
 * Owned by the run's `MetricsCollector` and reached by a transfer only through
 * `StreamBounds::live`, so a transfer that does not stream can never count into
 * it. `StreamTally` is the one writer of both fields.
 */
struct LiveStreamCounts {
    /// Events delivered so far, counted as they arrive.
    std::atomic<std::size_t> events{ 0 };
    /// Streaming transfers started and not yet ended. Every ending path
    /// decrements it (a cap, the server's close, an error, a cancel), so a
    /// settled run reads 0.
    std::atomic<std::size_t> open{ 0 };
};

/**
 * @brief A request's declared `streamTextPath` (#3773), compiled once for
 *        every response it reads: the text as written, which a stored row
 *        keeps, and the steps of the elements' JSONPath subset
 *        (`vayu/core/json_path.hpp`) each event's `data` is read through.
 */
struct StreamTextPath {
    std::string source;
    std::vector<core::detail::JsonPathStep> steps;
};

/**
 * @brief The caps that end a bounded streaming transfer (#576).
 *
 * Present on a `Request` exactly when that request is a stream driven by the
 * load event loop, or a collection run's step whose stored request streams
 * (#3235; the plan sets it, and the event loop or, for a sequential run,
 * `Client` honours it through `StreamTally`). Absent everywhere else -
 * including on `POST /execute`'s stream, which `SseStreamManager` manages and
 * ends by rules of its own.
 *
 * Both caps are always set, never zero-for-unbounded: the load loop is
 * completion-driven (`in_flight() = sent - completed`, refill per completion),
 * so a transfer that never completes does not merely skew a number - it leaks
 * its concurrency slot for the rest of the run. "Bounded by construction" is
 * that invariant stated as a type: if a `Request` says it streams, it also says
 * when it stops.
 */
struct StreamBounds {
    /// Wall-clock ceiling on the transfer, from submission.
    int64_t max_duration_ms = 0;
    /// Ceiling on events delivered, counted by `SseFrameCounter`.
    int64_t max_events = 0;
    /// The run's live stream counters. Null when the run reports no stream
    /// metrics, which leaves the write path one null check. The initializer
    /// is what lets a caller spell the two caps alone
    /// (`StreamBounds{ ms, events }`) under `-Wmissing-field-initializers`.
    std::shared_ptr<LiveStreamCounts> live = nullptr;
    /// The request's `streamTextPath`, which `StreamTally::report` hands to
    /// the response it ends. Null for none, so a run that declares none
    /// copies nothing but a null pointer per transfer.
    std::shared_ptr<const StreamTextPath> text_path = nullptr;
    /// The request's first content marker (#3774), which `StreamTally`
    /// times as `Response::stream_first_match_ms`. Null for none, so a
    /// stream that declares none scans nothing and pays one null check.
    std::shared_ptr<const http::StreamContentMarker> first_content_marker = nullptr;
};

/**
 * @brief A `:name` path variable composition could not finish (#1764): its
 *        row's value still holds a `{{token}}` something later answers.
 */
struct PendingPathVariable {
    std::string key;
    /// The value as composition resolved it, the unanswered tokens verbatim.
    std::string value;
};

struct Request {
    HttpMethod method = HttpMethod::GET;
    std::string url;
    /**
     * @brief The `:name` segments of `url` still waiting for their value.
     *
     * Composition writes a path variable's value into its segment, encoded as
     * Postman encodes one (`core::encode_path_variable_value`). A value that
     * still holds a token after composition (a data column bound per iteration,
     * a deferred `{{$guid}}`, a variable the pre-request script sets) cannot be
     * encoded yet, because encoding is a property of the *answer*: joined into
     * the URL afterwards, `a b?c` would go out with a raw space and a query. So
     * its segment stays `:name` in `url` and the value waits here, read from
     * the payload's `params` (the `in: "path"` rows composition left), until
     * the bind or the residual pass answers it and
     * `core::settle_path_variables` writes it in. Empty for every request whose
     * path composition finished, which is nearly all of them.
     */
    std::vector<PendingPathVariable> path_variables;
    /// Every line the request carries, in send order - see `HeaderList`.
    HeaderList headers;
    /**
     * @brief Header names `apply_auth` filled from a credential the request's
     *        auth block names (API-key auth), redacted from the verbose
     *        transfer log on top of the shared field list.
     */
    std::vector<std::string> secret_header_names;
    /**
     * @brief The raw (unencoded) name of the query parameter `apply_auth`
     *        appended to `url` for a credential (API-key-in-query, or an OAuth
     *        2.0 token placed in the query), empty when auth wrote none.
     *
     * Recorded as `authQueryParam` on the stored trace (#1835) and the live
     * answer (#1845), because the URL alone cannot say which parameter auth
     * wrote: a reader that masks credentials needs the name.
     */
    std::string auth_query_param;
    /**
     * @brief The header `apply_auth` wrote a credential into (`Authorization`,
     *        or an API key's name), empty when it wrote none - a header the
     *        request already carried under that name included.
     *
     * Not recorded on the trace: it exists so a pre-request script assigning
     * `pm.request.auth` replaces the credential the engine applied and no
     * header anyone else wrote (#3131).
     */
    std::string auth_header;
    /**
     * @brief A pre-request script assigned `pm.request.auth`, so the auth on
     *        the request is the script's and a deferred auth block
     *        (`apply_late_auth`) applies nothing over it (#3131).
     */
    bool auth_from_script = false;
    /**
     * @brief Why the request's auth block put nothing on the wire, empty when
     *        it was sent or there was none.
     *
     * Set by `apply_auth` for a mode Vayu stores but does not execute (digest,
     * AWS Signature, NTLM, ...), and for a bearer token or an API key name that
     * is empty (#3203); each sends the request without that credential rather
     * than refusing it. Also set for an OAuth 2.0 config that yielded to the
     * request's own Authorization header (#3202). Recorded as `authNotice` on
     * the live `/execute` answer and the stored trace (#2474), so the send says
     * what the user could not otherwise tell from a 401.
     */
    std::string auth_notice;
    Body body;

    // Options
    int timeout_ms           = 30000;
    bool follow_redirects    = true;
    int max_redirects        = 10;
    bool verify_ssl          = true;
    HttpVersion http_version = DEFAULT_HTTP_VERSION;

    /**
     * @brief Give this transfer its own cookie engine, seeded with
     *        `cookie_lines` and read back into `Response::cookie_lines`.
     *
     * The event loop's handles come from a pool and are reused, so a cookie
     * engine left enabled on one would carry a session from whichever transfer
     * ran before it. Setting this flushes the handle first (`CURLOPT_COOKIELIST
     * "ALL"`) and seeds only what the caller supplied, which is what makes a
     * per-virtual-user session on a shared pool possible at all.
     *
     * Off for every single-request load run: `false` here is the difference
     * between two `curl_easy_setopt` calls per transfer and none.
     */
    bool track_cookies = false;

    /**
     * @brief libcurl's own Netscape lines to seed this transfer with.
     *
     * Same representation the jar stores (`http/cookie_jar.hpp`) and for the
     * same reason: libcurl owns the cookie semantics - domain and path
     * matching, `Secure`, expiry, replacement - and a hand-rolled copy of that
     * does not receive its fixes. Read only when `track_cookies` is set.
     */
    std::vector<std::string> cookie_lines;

    /**
     * @brief Keep the cookie jar out of this transfer (#1765, Postman's
     *        `disableCookies`).
     *
     * Neither half runs: no jar cookie is attached and no `Set-Cookie` is
     * stored. A `Cookie` header the request itself carries still goes out, and
     * the response still reports what the server set. With the jar on, that
     * typed `Cookie` and the jar's matches go out as one `Cookie` line, the
     * jar's first (`typed_cookie_value`, #2788). Read by each driver where it
     * decides whether a jar rides the transfer - the buffered and streaming
     * design sends and a scenario load run's per-VU session.
     */
    bool disable_cookies = false;

    /**
     * @brief Write this request's URL as typed, not percent-encoded (#1765,
     *        Postman's `disableUrlEncoding`).
     *
     * With it set, a path value skips Postman's path encode set entirely (`a"b`
     * goes out as `a"b`, not `a%22b`), as do the api-key query parameter, a
     * substituted `{{variable}}` and the URL's literal text, exactly as
     * Postman's `toNodeUrl (url, disableEncoding)` sends it. With it clear, the
     * whole URL is written as `toNodeUrl` writes it
     * (`core::encode_url_as_postman` in `wire_url`, #2465). libcurl's own URL
     * handling is untouched either way: with it set a raw space is still
     * refused, with a message that names it (`curl_to_error`), and dot-segments
     * are still normalised.
     */
    bool disable_url_encoding = false;

    /**
     * @brief Default headers this send refuses, by name (#1229).
     *
     * The engine adds a small, declared set to every request nobody wrote them
     * into - `User-Agent`, `Accept-Encoding`, an optional correlation id; see
     * `http/default_headers.hpp`. A testing tool has to be able to send exactly
     * the request that was written, so each of them can be refused per send,
     * which is what a client's auto-header toggle carries here.
     *
     * Case-insensitive, like every header name. A name that is not a header
     * name at all is refused where the payload is read, because a malformed
     * opt-out is a request the caller will not get; a well-formed name the
     * engine adds nothing under is accepted and does nothing, because config
     * can switch a default off between the moment a client read the declared
     * set and the moment it sends.
     */
    std::set<std::string, CaseInsensitiveLess> suppressed_default_headers;

    /**
     * @brief Consume this transfer as a bounded `text/event-stream` (#576).
     *
     * Absent for every ordinary transfer, and for `POST /execute`'s stream -
     * see `StreamBounds`. Set, it changes three things about the transfer and
     * nothing else: events are counted as they arrive, either cap ends it as a
     * **success**, and the whole-transfer timeout becomes a backstop around the
     * duration cap rather than the deadline itself.
     */
    std::optional<StreamBounds> stream_bounds;
};

struct Timing {
    double total_ms = 0.0; // perceived latency: submit → completion (after Plan 1)
    double wire_ms = 0.0; // CURLINFO_TOTAL_TIME less libcurl's connection-slot queue (detail::wire_seconds)
    double queue_wait_ms = 0.0; // total_ms − wire_ms: generator-side wait, libcurl's queue included (clamped >= 0)
    double dns_ms        = 0.0;
    double connect_ms    = 0.0;
    double tls_ms        = 0.0;
    double first_byte_ms = 0.0;
    double download_ms   = 0.0;
    // Wire bytes, headers and body, summed over every redirect hop (#2893);
    // set by the event loop's `detail::extract_response`, which names the formula.
    size_t bytes_down = 0;
    size_t bytes_up   = 0;
};

/**
 * @brief Why an `mcp` request's reply failed (#3762).
 *
 * - `Transport`: no reply, a non-2xx status that carries no JSON-RPC error, or
 *   an event stream that ended before the final response.
 * - `Protocol`: the final response carries a JSON-RPC `error` member, whatever
 *   the status (a `-32020` header mismatch, a `-32022` version refusal).
 * - `Tool`: the call succeeded and the tool reported `result.isError: true`.
 */
enum class McpErrorClass : std::uint8_t { Transport, Protocol, Tool };

/// The stable wire spelling of @p error_class, served as `errorClass`.
[[nodiscard]] constexpr const char* to_string (McpErrorClass error_class) noexcept {
    switch (error_class) {
    case McpErrorClass::Transport: return "transport";
    case McpErrorClass::Protocol: return "protocol";
    case McpErrorClass::Tool: return "tool";
    }
    return "transport";
}

// ============================================================================
// Error Types (defined early so Response can use ErrorCode)
// ============================================================================

enum class ErrorCode : std::uint8_t {
    None,
    Timeout,
    ConnectionFailed,
    DnsError,
    SslError,
    InvalidUrl,
    InvalidMethod,
    ScriptError,
    AuthRequired,
    AuthFailed,
    InternalError,
    /// A `{{data.column}}` token named a column its bound row does not carry,
    /// so the request could not be built and nothing was sent. Appended rather
    /// than inserted: the numeric value is what a stored trace's `error_code`
    /// holds, so the existing ones cannot move.
    DataBindingFailed,
    /// The proxy hop failed, not the target: an unresolvable proxy host, a
    /// proxy nothing listens on, a SOCKS handshake failure, a 4xx answered to
    /// the CONNECT, or a forwarding proxy's 407 on a plain `http://` request
    /// (#3257). Distinct because reporting these as `ConnectionFailed` or
    /// `InternalError` would send users debugging an endpoint that was never
    /// reached (#705). Appended, for `DataBindingFailed`'s reason.
    ProxyError,
    /// The response was refused because it was larger than the bound the caller
    /// set for this transfer (`ClientConfig::max_response_bytes`, #784) -
    /// either the advertised `Content-Length` was already over it, or the body
    /// grew past it mid-transfer and the write was cut short. Distinct because
    /// the caller has to answer it differently from a network failure: the
    /// `/import/fetch` proxy turns this into a `413` naming the bound, where a
    /// `ConnectionFailed` is a `502`. Appended, for `DataBindingFailed`'s
    /// reason. The load path's `maxResponseBodyBytes` overrun reports
    /// `InternalError`: that number is an engine memory guard, not a bound a
    /// client asked for, and every stored load trace carries it.
    ResponseTooLarge,
    /// The engine cancelled the transfer before it answered: a load run's event
    /// loop stopping (`EventLoop::stop`). Whether that is an error depends on
    /// why it stopped, which only the run knows - a user Stop is not one, a
    /// natural-end drain deadline is (#2136, `is_stop_cancellation`). Appended,
    /// for `DataBindingFailed`'s reason.
    Cancelled,
    /// The server redirected past the request's `maxRedirects` (#2462) -
    /// usually a loop. Distinct because the target answered every hop, so
    /// `ConnectionFailed` would send users looking for a network fault.
    /// Appended, for `DataBindingFailed`'s reason.
    TooManyRedirects,
    /// The response declared a `Content-Encoding` libcurl could not decode:
    /// bytes that are not that encoding, or an encoding this build has no
    /// decoder for (#2462). Appended, for `DataBindingFailed`'s reason.
    BadContentEncoding,
    /// A request header's name is not an RFC 9110 token once trimmed (#2467).
    /// Raised by the payload reader, so it is a refusal a route answers as
    /// `invalid_header_name` and never reaches a stored trace. Appended, for
    /// `DataBindingFailed`'s reason.
    InvalidHeaderName,
    /// The target answered in a protocol other than HTTP/1.x, usually an h2c
    /// server's binary preface to a request `CURL_HTTP_VERSION_2TLS` sent as
    /// HTTP/1.1 over `http://` (#3306). Distinct because the target was reached
    /// and the URL is fine, so `InvalidUrl` would send users to the wrong
    /// fault. Appended, for `DataBindingFailed`'s reason.
    ProtocolMismatch,
    /// A file the request names cannot be sent, and the cause is the request:
    /// an empty path, a `{{variable}}` left unresolved in one, a missing or
    /// unreadable file, or one outside the folders the user picked (#3693, the
    /// file rule in `file_ref.hpp`). Distinct because the engine did not fail
    /// and the target was never reached, so `InternalError` would send users
    /// looking for a Vayu fault where the request needs a different path.
    /// Stored traces from before it keep `InternalError`. Appended, for
    /// `DataBindingFailed`'s reason.
    UnsendableFile,
    /// An `mcp` reply whose status reads as a success failed by its
    /// `McpErrorClass` (#3762), one code per class. Never set on a `Response`,
    /// whose own status and body stay what the server sent: a load run's
    /// `handle_result` records such a completion as an error under these, so
    /// its error tally counts it. Appended, for `DataBindingFailed`'s reason.
    McpTransport,
    McpProtocol,
    McpTool
};

/// How many `ErrorCode` values there are, for a table indexed by one. Names the
/// last enumerator by hand: appending a code does not move it. The
/// `static_assert` after `to_string` fails the build when one is appended.
inline constexpr std::size_t ERROR_CODE_COUNT =
static_cast<std::size_t> (ErrorCode::McpTool) + 1;

/// The load error code an `mcp` reply's failure class is counted under.
[[nodiscard]] constexpr ErrorCode mcp_error_code (McpErrorClass error_class) noexcept {
    switch (error_class) {
    case McpErrorClass::Transport: return ErrorCode::McpTransport;
    case McpErrorClass::Protocol: return ErrorCode::McpProtocol;
    case McpErrorClass::Tool: return ErrorCode::McpTool;
    }
    return ErrorCode::McpTransport;
}

/**
 * @brief The name a load run reports an error under: a stored error trace's
 *        `error_type` and the run summary's `error_types` key (#2400).
 *
 * The one spelling of these names, so the per-type counts and the traces
 * cannot drift apart. A code with no name of its own reads `"unknown"`.
 */
[[nodiscard]] constexpr const char* error_type_name (ErrorCode code) noexcept {
    switch (code) {
    case ErrorCode::Timeout: return "timeout";
    case ErrorCode::ConnectionFailed: return "connection_failed";
    case ErrorCode::DnsError: return "dns_failed";
    case ErrorCode::SslError: return "ssl_error";
    case ErrorCode::InvalidUrl: return "invalid_url";
    case ErrorCode::InvalidMethod: return "invalid_method";
    case ErrorCode::ScriptError: return "script_error";
    case ErrorCode::DataBindingFailed: return "data_binding_failed";
    case ErrorCode::ProxyError: return "proxy_error";
    case ErrorCode::InternalError: return "internal_error";
    // Only a natural-end drain cancellation reaches a stored trace; a Stop's
    // is never recorded as an error (`is_stop_cancellation`).
    case ErrorCode::Cancelled: return "cancelled";
    case ErrorCode::TooManyRedirects: return "too_many_redirects";
    case ErrorCode::BadContentEncoding: return "bad_content_encoding";
    case ErrorCode::ProtocolMismatch: return "protocol_mismatch";
    case ErrorCode::UnsendableFile: return "unsendable_file";
    case ErrorCode::McpTransport: return "mcp_transport";
    case ErrorCode::McpProtocol: return "mcp_protocol";
    case ErrorCode::McpTool: return "mcp_tool";
    default: return "unknown";
    }
}

constexpr const char* to_string (ErrorCode code) {
    switch (code) {
    case ErrorCode::None: return "NONE";
    case ErrorCode::Timeout: return "TIMEOUT";
    case ErrorCode::ConnectionFailed: return "CONNECTION_FAILED";
    case ErrorCode::DnsError: return "DNS_ERROR";
    case ErrorCode::SslError: return "SSL_ERROR";
    case ErrorCode::InvalidUrl: return "INVALID_URL";
    case ErrorCode::InvalidMethod: return "INVALID_METHOD";
    case ErrorCode::ScriptError: return "SCRIPT_ERROR";
    case ErrorCode::AuthRequired: return "AUTH_REQUIRED";
    case ErrorCode::AuthFailed: return "AUTH_FAILED";
    case ErrorCode::InternalError: return "INTERNAL_ERROR";
    case ErrorCode::DataBindingFailed: return "DATA_BINDING_FAILED";
    case ErrorCode::ProxyError: return "PROXY_ERROR";
    case ErrorCode::ResponseTooLarge: return "RESPONSE_TOO_LARGE";
    case ErrorCode::Cancelled: return "CANCELLED";
    case ErrorCode::TooManyRedirects: return "TOO_MANY_REDIRECTS";
    case ErrorCode::BadContentEncoding: return "BAD_CONTENT_ENCODING";
    case ErrorCode::InvalidHeaderName: return "INVALID_HEADER_NAME";
    case ErrorCode::ProtocolMismatch: return "PROTOCOL_MISMATCH";
    case ErrorCode::UnsendableFile: return "UNSENDABLE_FILE";
    case ErrorCode::McpTransport: return "MCP_TRANSPORT";
    case ErrorCode::McpProtocol: return "MCP_PROTOCOL";
    case ErrorCode::McpTool: return "MCP_TOOL";
    }
    return "UNKNOWN";
}

// `to_string` has no `default`, so a code appended to `ErrorCode` must be named
// there (-Wswitch under VAYU_WERROR), and once named the value one past
// `ERROR_CODE_COUNT` is no longer "UNKNOWN". Raise `ERROR_CODE_COUNT` then, or
// the new code's `error_type_counts_` slot is clamped into slot 0.
static_assert (
std::string_view (to_string (static_cast<ErrorCode> (ERROR_CODE_COUNT))) == "UNKNOWN",
"ErrorCode grew: raise ERROR_CODE_COUNT to count the new code");

/**
 * @brief Does this status code count as a success when a run is *tallied*?
 *
 * 2xx and 3xx succeed; everything else - 4xx, 5xx, and the 0 a transport
 * failure is recorded under - is a failure. Deliberately wider than
 * `Response::is_success`, which answers a per-request question about one
 * exchange: an aggregate must classify a code it holds no `ErrorCode` for,
 * because a stored status distribution is all the numbers it has left.
 *
 * One copy so the run report, the sampled-results report and the threshold
 * verdict cannot disagree about what "failed" counted.
 */
[[nodiscard]] constexpr bool is_success_status (int status_code) noexcept {
    return status_code >= 200 && status_code < 400;
}

/**
 * @brief How many of a status distribution's requests are errors (#2124).
 *
 * The one definition of a load-test error: a status outside 2xx/3xx
 * (`is_success_status`), or no response at all (code 0). Every surface that
 * reports an error count - the live tick, the stop response, the report, the
 * threshold verdict, `pm.info.run.errorRate` - derives it here, from the
 * distribution, so none of them can count a different thing.
 *
 * A request a user Stop cancels is not in the distribution at all, so it is in
 * none of these counts: the collector keeps it apart as `cancelled` (#2136).
 */
struct StatusFailures {
    size_t total       = 0; ///< Every request the distribution holds.
    size_t failed      = 0; ///< Of those, errors.
    size_t no_response = 0; ///< Of the errors, those with no response (code 0).

    /// Errors that did get a response: a 4xx, a 5xx, or a code outside 1-599.
    [[nodiscard]] constexpr size_t http_errors () const noexcept {
        return failed - no_response;
    }

    /// `failed` as a percentage of `total`. The denominator is the
    /// distribution's own count, never a separately loaded request counter:
    /// a live reader racing the recorders could otherwise see more than 100.
    [[nodiscard]] constexpr double error_rate () const noexcept {
        return total > 0 ?
        static_cast<double> (failed) * 100.0 / static_cast<double> (total) :
        0.0;
    }
};

[[nodiscard]] inline StatusFailures count_status_failures (
const std::map<int, size_t>& distribution) noexcept {
    StatusFailures tally;
    for (const auto& [code, count] : distribution) {
        tally.total += count;
        if (is_success_status (code)) {
            continue;
        }
        tally.failed += count;
        if (code == 0) {
            tally.no_response += count;
        }
    }
    return tally;
}

/**
 * @brief One redirect response a followed chain passed through (#2461).
 *
 * `Response::headers` holds the final hop only, so a `Set-Cookie` or `Location`
 * on an earlier hop is otherwise gone. `header_lines` is the same
 * received-lines shape `Response::header_lines` uses.
 *
 * `url` is the request URL this response answered, so a reader can see where a
 * chain went; `scheme_downgrade` marks a Location that left `https` for `http`
 * (#2949). libcurl withholds `Authorization` and a typed `Cookie` on a change
 * of scheme, host name or port, but an API-key *header* is not withheld, so the
 * downgrade is the one hop a credential can cross in clear text.
 */
struct RedirectHop {
    int status_code = 0;
    std::string status_text;
    std::vector<HeaderLine> header_lines;
    /// The URL of the request this response answered, with the auth query
    /// parameter's value blanked (`Request::auth_query_param`) and libcurl's
    /// own removal of userinfo. Empty when libcurl reported none. The form a
    /// script reads (`pm.response.redirects[].url`) and an export writes.
    std::string url;
    /// @ref url with each withheld value written as `<redacted>` instead of
    /// blanked (#3707): the form `serialize_redirects` writes, so a hop reads
    /// as the trace's own request `url` does. A blanked value reads as one sent
    /// empty, which a record of what was sent must not say, so the two are
    /// built from the raw URL together (`record_hop`) rather than one from the
    /// other.
    std::string display_url;
    /// This hop's request went over `https` and the next one over `http`.
    bool scheme_downgrade = false;
};

/**
 * @brief One thing the engine did or declined to do to an exchange that the
 *        response alone does not show (#3307).
 *
 * `code` is a stable snake_case identifier a client branches on; `message` is
 * the sentence a person reads. A warning never fails the exchange.
 */
struct ResponseWarning {
    std::string code;
    std::string message;
};

/// One paged list read to its end for `POST /execute`'s `snapshotList`
/// (#3824), which the app records an `assert.snapshot` baseline from.
struct McpWholeList {
    /// The list method it was read for (`tools/list`, ...).
    std::string method;
    /// Every page's items in page order, or why the list was not read to its
    /// end, as a person reads it.
    std::expected<nlohmann::json, std::string> items;
};

/**
 * @brief An `mcp` request's reply as the reply reader read it
 *        (`vayu::http::read_mcp_reply`, #3762).
 */
struct McpReply {
    /// The final JSON-RPC response object, as the text it arrived as (the
    /// body of a JSON reply, the `data` of an event stream's final event).
    /// Empty when the reply held none. The element pipeline reads this in
    /// place of the body (`mcp_element_view`).
    std::string response;
    /// The `id` a final response must carry (`mcp_request_id`), so a reader
    /// that keeps only the stream can find @ref response in it again. Absent
    /// for a request that names none and for a transfer that failed.
    std::optional<nlohmann::ordered_json> request_id;
    /// Absent when the call succeeded.
    std::optional<McpErrorClass> error_class;
    /// The JSON-RPC `error.code`, when the reply carried one.
    std::optional<std::int64_t> code;
    /// What a person reads about the failure; empty on success.
    std::string message;
    /// The list pages the step requested, its own reply included: more than
    /// one only when `assert.snapshot` or a `snapshotList` Send followed
    /// `result.nextCursor` (#3824).
    std::size_t pages = 1;
    /// Set only when a Send asked for the list (`snapshotList`) and the reply
    /// paged it: an unpaged reply's body is already the whole list.
    std::optional<McpWholeList> list;
};

// `optin.performance.Padding` is right that size-ordering these fields would
// save 32 bytes, and the trade is refused deliberately, on the `ReportExtras`
// precedent (`http/routes/runs.cpp`): the layout groups each field beside the
// paragraph documenting what it means, and size order would interleave every
// one of those groups for a saving smaller than one cache line.
// NOLINTNEXTLINE(clang-analyzer-optin.performance.Padding)
struct Response {
    int status_code = 0;
    std::string status_text;
    Headers headers;

    /**
     * @brief Every response header line in wire order, a repeated name repeated
     *        (#2460).
     *
     * `headers` stays the folded, lower-cased map scripts and assertions read.
     * This is the lossless form, which a display or a `Set-Cookie` parser
     * needs, since a cookie line is the one header that cannot be folded back
     * apart. Filled only where a caller asks - `Client::send` and the SSE
     * reader - and left empty on the load path, which is the hot path. Holds
     * the final redirect hop only, like `headers`.
     */
    std::vector<HeaderLine> header_lines;

    /**
     * @brief The 3xx responses the send followed before the final one, in the
     *        order they arrived (#2461).
     *
     * Filled only by `Client::send`, and only when `Request::follow_redirects`
     * is set; empty on the load path and when nothing was followed. Holds at
     * most `Request::max_redirects` entries (every hop when it is negative, no
     * limit), so a loop that ends in `TooManyRedirects` reports the hops it
     * made. A 1xx interim response is never a hop.
     */
    std::vector<RedirectHop> redirect_hops;

    /**
     * @brief Every header line `build_request_header_list` put on the wire, in
     *        order, a repeated name repeated (#2466).
     *
     * A typed `Cookie` row is listed as typed, one entry per row, though
     * libcurl sends the rows merged with the jar's matches on one line (#2788);
     * that line is `raw_request`'s.
     *
     * Served as `requestHeaderLines`, and folded to one value per name
     * (`HeaderList::folded`) as `requestHeaders`.
     */
    HeaderList request_headers;
    std::string raw_request; // Complete raw HTTP request
    std::string body;
    size_t body_size = 0;

    /**
     * @brief True when a read cap cut this body short, so `body` is a prefix of
     *        what the server was sending (#1157).
     *
     * Set only where the cap keeps what it read - the design-mode send, which
     * sets `ClientConfig::truncate_over_limit` - never on the paths that refuse
     * an over-bound transfer outright (`/import/fetch`, the connection
     * diagnostic, a load run), where there is no body left to describe.
     *
     * Kept apart from the stored trace's `bodyTruncated`, which is the same
     * word for a different cut: that one is `maxTraceBodyBytes` shortening a
     * body *for storage* after the whole of it was read and shown, and
     * re-sending fetches all of it. This one is what was read at all, so
     * re-sending under the same cap reads the same prefix - which is why the
     * two reach the app as different fields.
     */
    bool body_truncated = false;

    Timing timing;

    /**
     * @brief True when libcurl ran a transfer for this response that reached
     *        the network, so `timing` is a measurement - answered or not
     *        (#2384).
     *
     * Set by each driver where it stamps `timing` after a transfer
     * (`extract_response`, `Client::send`, `consume_sse_stream`) from
     * `detail::curl_transfer_attempted`, and false on a response built for a
     * request that never left: `error_response`, a residual or file-rule
     * refusal, a default `Response`. A transfer libcurl refused before it
     * resolved or connected (a URL it cannot parse, a scheme the handle does
     * not allow) is false too (#2412); a resolve failure, a refused connection
     * and a TLS file libcurl could not read are attempts, because each is
     * raised by work on the network. It decides which failures join a run's
     * latency population. `timing.total_ms > 0` cannot say it: a refusal reads
     * 0 and so could a real transfer under a coarse clock.
     */
    bool transfer_attempted = false;

    /**
     * @brief True when libcurl routed this transfer through a proxy, however
     *        the proxy was chosen (`detail::proxy_was_used`).
     *
     * Set by `Client::send` only, and the one place the engine learns that an
     * environment-picked proxy (`http_proxy`, `all_proxy`) was in the path:
     * the policy names none. The connection test reads it to say whether to
     * report the environment's proxy at all.
     */
    bool proxy_used = false;

    /**
     * @brief The protocol actually negotiated for this transfer, e.g.
     * "HTTP/1.1" or "HTTP/2" - read from CURLINFO_HTTP_VERSION after the
     * transfer completes.
     *
     * This is an *outcome*, not the request. It is deliberately a different
     * type and a different value space from the two other things also
     * called "http_version" in this codebase:
     *   - `Request::http_version` (HttpVersion enum) is what was asked for -
     *     Auto/Http1_1/Http2 - before the transfer ran.
     *   - `db::Request::http_version` (string) is that same request-side
     *     enum, persisted to disk.
     * Conflating either of those with this field would show a user a
     * protocol they asked for but were not actually granted.
     *
     * Empty when nothing was negotiated (e.g. the connection never reached a
     * server) - deliberately not defaulted to "HTTP/1.1", since that would be
     * a guess presented as a fact.
     */
    std::string http_version;

    /**
     * @brief True when the request explicitly asked for HTTP/2 and the
     * connection negotiated something older.
     *
     * Not derivable from `http_version` alone - that is the outcome, and the
     * outcome only becomes a complaint next to what was asked for, which the
     * Response does not otherwise carry. Computed once per transfer by
     * `vayu::http::http_version_downgraded` (curl_version_map.hpp) so both
     * drivers agree; see that function for why a silent downgrade needed
     * naming at all.
     */
    bool http_version_downgraded = false;

    /**
     * @brief How many times libcurl re-sent this request on a new connection
     *        after the server dropped or refused a reused one before a
     *        response byte (#2799). 0 when it did not.
     *
     * libcurl replays such a request on its own and says nothing, so without
     * this a run counts one request and one response while the target saw
     * two, and the latency covers both attempts. Never an error by itself:
     * the request was answered (or failed) on its last attempt like any
     * other. Filled by the event loop (`extract_response`) only; a design
     * send reads 0.
     */
    int connection_replays = 0;

    /**
     * @brief The client-certificate registry entry this transfer presented, as
     *        `host` or `host:port`; empty when none matched or the final hop
     *        was not `https`, where no certificate is presented (#707, #3260).
     *
     * On the *response* rather than left to be re-derived, because "why did
     * this work here and fail there" is the question a per-host certificate
     * registry creates, and neither the request nor the settings can answer it
     * after the fact: the registry may have changed, and the URL alone does not
     * say which entry won. Both design funnels carry it (the live `/execute`
     * body and the stored trace), so a restored response says what the live one
     * said.
     *
     * Not populated on the load path: it is a per-transfer string on a hot path
     * for a fact that is constant for the whole run - the policy is resolved
     * once at run start (#704 decision 3), so one host means one certificate
     * for every transfer in it.
     */
    std::string client_certificate;

    /**
     * @brief What the engine did to this exchange that the response does not
     *        show, in the order it was found (#3307); empty when nothing.
     *
     * On the *response* for the reason `client_certificate` is: the live
     * `/execute` body and the stored trace both carry it, so a restored
     * response warns about what the live one did. Design funnels only; the load
     * path counts instead (`set_cookie_headers_dropped`), because a
     * per-transfer list of strings is a hot-path cost for what a run reports as
     * one number.
     */
    std::vector<ResponseWarning> warnings;

    /**
     * @brief `Set-Cookie` headers libcurl's cookie engine discarded, over
     *        every hop (`set_cookie_limits.hpp`, #3307); 0 when none.
     *
     * Filled by the event loop (`header_callback`) only, and only for a
     * transfer that tracks cookies (`Request::track_cookies`): without one
     * libcurl's engine is off and discards nothing. A run sums it into its
     * `cookies_dropped` warning. A design send names what it dropped in
     * `warnings` instead and reads 0 here.
     */
    std::size_t set_cookie_headers_dropped = 0;

    /**
     * @brief Events this transfer delivered, when it was a bounded stream
     *        (`Request::stream_bounds`); absent otherwise (#576).
     *
     * Optional rather than a zero, and for the reason the report's sections are
     * omitted rather than zeroed: "this was not a stream" and "this stream
     * delivered nothing" are different facts, and a run whose target closed
     * every stream before the first event is exactly the one where telling them
     * apart matters. A transfer is a stream only when its final hop announced
     * `text/event-stream` (#3771): a 429 or a 200 JSON reply to a streaming
     * request leaves this absent, as does a transfer that never got an answer.
     *
     * Counted by `SseFrameCounter` on the write callback (through
     * `StreamTally`, on either curl driver), which agrees with `SseParser` on
     * what an event is - see that header.
     */
    std::optional<std::size_t> stream_events;

    /**
     * @brief How many of `stream_events` were in-band errors (#4077), as
     *        `sse_event_is_error` judges one; read only where `stream_events`
     *        is set, and 0 on every other transfer.
     *
     * Judged by `SseEventCounter` beside the count, so a load run's figure
     * and a design stream's `isError` marks are one rule's.
     */
    std::size_t stream_error_events = 0;

    /**
     * @brief How this stream's events read as text (#3773): the request's
     *        `StreamBounds::text_path`, set beside `stream_events` and null
     *        whenever it is absent or the request declared no path.
     *
     * On the response because everything that reads a run's streamed reply
     * holds the response and not always the request it was sent as: a
     * post-request script (`bind_buffered_stream_events`), a sampled
     * response replayed after the run, a captured exchange.
     */
    std::shared_ptr<const StreamTextPath> stream_text_path;

    /**
     * @brief Milliseconds from submission to the first event of a bounded
     *        stream (#3234); absent when no event arrived, and on every
     *        transfer that was not one.
     *
     * Not `timing.first_byte_ms`, which ends at the response headers: a server
     * that answers at once and then thinks puts its whole wait after them.
     * Measured from the same submission `timing.total_ms` is, so the two
     * compare. An unterminated last frame counted only at the close leaves this
     * unset, since nothing measured when it arrived.
     */
    std::optional<double> stream_first_event_ms;

    /**
     * @brief Milliseconds from submission to the write that delivered the last
     *        byte of the request's first content marker (#3774), on the clock
     *        `stream_first_event_ms` is read from.
     *
     * Absent when the request declared no marker, when the marker never
     * arrived, and on every transfer that was not a stream. The match is on the
     * wire bytes, across event framing, so it can land in a frame's `event:`
     * name or a comment as well as its `data`.
     */
    std::optional<double> stream_first_match_ms;

    /**
     * @brief The largest wait, in milliseconds, between two consecutive writes
     *        that completed an event of a bounded stream (#3776).
     *
     * Absent below two such writes, and wherever `stream_first_event_ms` is.
     * Its resolution is the chunk libcurl hands over, not the event: events
     * that share a write share a stamp, and a proxy that buffers the stream
     * shortens the gaps it hides.
     */
    std::optional<double> stream_max_event_gap_ms;

    /**
     * @brief A bounded stream's own event rate (#3776): the events delivered
     *        after the first write that completed an event, over the time from
     *        that write to the last, in events per second. The first write's
     *        own events are left out however many it carried (a replayed
     *        backlog), since they took no measured time.
     *
     * Absent below two such writes or over a zero span. An unterminated last
     * frame the close completed is not in it, for the reason it is not in
     * `stream_first_event_ms`.
     */
    std::optional<double> stream_event_rate;

    /**
     * @brief Body bytes the final response delivered over a design stream
     *        (`consume_sse_stream`, #3238); absent on every other path.
     *
     * Not `body_size`, which is what `body` holds: an event stream holds no
     * body at all, and any other reply holds at most the design bound. The
     * stored trace writes this as `response.bodyBytes` in place of `body_size`,
     * which every other response node carries there (#3423).
     */
    std::optional<std::size_t> stream_body_bytes;

    /**
     * @brief True when a cap in `Request::stream_bounds` is what ended this
     *        transfer, rather than the server closing the stream (#576).
     *
     * Both are successful completions - reaching the cap *is* a bounded
     * stream's intended end - so the status code cannot tell them apart and
     * this is what the report's `capped` tally counts.
     */
    bool stream_capped = false;

    /**
     * @brief The whole cookie jar the finishing handle held, when the request
     *        asked for one (`Request::track_cookies`); empty otherwise.
     *
     * The *whole* jar, not the `Set-Cookie`s of this exchange - what was seeded
     * plus whatever the response changed - which is why the caller replaces its
     * copy with this rather than merging: merging would resurrect a cookie the
     * server deleted by expiring it. Same representation as the shared jar's
     * lines (`CookieJar`).
     */
    std::vector<std::string> cookie_lines;

    /**
     * @brief The reply reader's reading of an `mcp` request's reply (#3762);
     *        absent for every other body mode.
     *
     * Set where each driver hands its response on (`execute_exchange`,
     * `consume_sse_stream`, the event loop's completion), so every consumer
     * reads one judgement: the element pipeline, the trace's `mcp` node,
     * `pm.response.mcp` and a load run's error tally. `body` is left as it
     * arrived, so scripts and the stored body keep the raw reply.
     */
    std::optional<McpReply> mcp_reply;

    // Set when the request failed before a server response: an invalid URL, a
    // connection error and the like.
    ErrorCode error_code = ErrorCode::None;
    std::string error_message;

    // Convenience methods
    [[nodiscard]] bool is_success () const {
        return status_code >= 200 && status_code < 300 && error_code == ErrorCode::None;
    }

    [[nodiscard]] bool is_redirect () const {
        return status_code >= 300 && status_code < 400 && error_code == ErrorCode::None;
    }

    [[nodiscard]] bool is_client_error () const {
        return status_code >= 400 && status_code < 500 && error_code == ErrorCode::None;
    }

    [[nodiscard]] bool is_server_error () const {
        return status_code >= 500 && status_code < 600 && error_code == ErrorCode::None;
    }

    [[nodiscard]] bool has_error () const {
        return error_code != ErrorCode::None;
    }
};

// ============================================================================
// Error Information
// ============================================================================

struct Error {
    ErrorCode code = ErrorCode::None;
    std::string message;

    [[nodiscard]] bool has_error () const {
        return code != ErrorCode::None;
    }

    [[nodiscard]] explicit operator bool () const {
        return has_error ();
    }
};

// ============================================================================
// Result Type
// ============================================================================

template <typename T> class Result {
    public:
    Result (T value) : data_ (std::move (value)) {
    }
    Result (Error error) : data_ (std::move (error)) {
    }

    [[nodiscard]] bool is_ok () const {
        return std::holds_alternative<T> (data_);
    }

    [[nodiscard]] bool is_error () const {
        return std::holds_alternative<Error> (data_);
    }

    [[nodiscard]] const T& value () const& {
        return std::get<T> (data_);
    }

    [[nodiscard]] T&& value () && {
        return std::get<T> (std::move (data_));
    }

    [[nodiscard]] const Error& error () const& {
        return std::get<Error> (data_);
    }

    private:
    std::variant<T, Error> data_;
};

// ============================================================================
// Event Loop Types
// ============================================================================

struct BatchResult {
    std::vector<Result<Response>> responses;
    size_t successful    = 0;
    size_t failed        = 0;
    double total_time_ms = 0.0;
};

struct EventLoopStats {
    size_t total_requests     = 0;
    size_t active_requests    = 0;
    size_t pending_requests   = 0;
    size_t completed_requests = 0;
};

// ============================================================================
// Metrics Types
// ============================================================================

/**
 * Summary metrics for a stopped or completed run.
 */
struct RunSummary {
    size_t total_requests = 0;
    size_t errors      = 0; ///< By `count_status_failures`, like `error_rate`.
    size_t no_response = 0; ///< Of `errors`, those that got no response.
    /// Cancelled by the Stop, outside `total_requests` and `errors` (#2136).
    size_t cancelled      = 0;
    double error_rate     = 0.0;
    double avg_latency_ms = 0.0;
};

struct DetailedReport {
    // Summary
    size_t total_requests;
    size_t successful_requests;
    size_t failed_requests;
    double error_rate;
    double total_duration_s;
    double avg_rps;

    // Latency Statistics (ms)
    double latency_min;
    double latency_max;
    double latency_avg;
    double latency_p50;
    double latency_p75;
    double latency_p90;
    double latency_p95;
    double latency_p99;
    double latency_p999;

    // Distribution
    std::map<int, size_t> status_codes;

    // Error Details
    size_t errors_with_details; // Count of errors with trace data
    std::map<std::string, size_t> error_types; // e.g., {"timeout": 3, "connection_failed": 2}

    // Error categorization by status code
    std::map<int, size_t> errors_by_status_code;

    // Timing Breakdown (averages in ms) - only if timing data captured
    bool has_timing_data;
    double avg_dns_ms;
    double avg_connect_ms;
    double avg_tls_ms;
    double avg_first_byte_ms;
    double avg_download_ms;

    // Slow Requests
    size_t slow_requests_count;
    size_t slow_threshold_ms; // The threshold used (0 if not set)
    // Stored traces marked slow: a sample of `slow_requests_count` once the
    // run summary supplies the exact count (#2399), otherwise equal to it.
    size_t slow_traces_stored = 0;

    // Rate Control Metrics
    double target_rps;      // Configured target RPS (0 if unlimited)
    double actual_rps;      // Actual RPS achieved
    double rps_achievement; // Percentage of target achieved

    // Rate Metrics (Open Model)
    double send_rate;  // Avg rate at which requests were dispatched (req/s)
    double throughput; // Avg rate at which responses were received (req/s)

    // Timing context, in seconds (#2894). Setup: the load run's entry to load
    // start, `script.setup` included. Empty for a run stored before #2894,
    // whose stored `setup_overhead` was the cleanup figure below.
    std::optional<double> setup_overhead_s = 0.0;
    // Cleanup: load end to the run's auxiliary threads joined.
    double cleanup_overhead_s = 0.0;
};

// ============================================================================
// Script Types
// ============================================================================

/**
 * @brief Test assertion result
 *
 * `scope` is the level whose element produced it (#2522): `"collection"`,
 * `"folder"` or `"request"`, stamped when the step's elements fold their
 * results together. Empty means not known, which every reader treats as the
 * request's own (a trace stored before the field, a script run outside the
 * element pipeline).
 */
struct TestResult {
    std::string name;
    bool passed = false;
    std::string error_message;
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::string scope{};
    /// Written by an `assert.*` or `extract` element, not by a script.
    bool element = false;
};

/**
 * @brief Which `console.*` method a script line came from.
 *
 * QuickJS binds all four methods to one C function, so the level has to be
 * captured at the call: it is not recoverable from the text afterwards, and
 * without it every line reaches the app's Console tab looking the same whether
 * the script called `log` or `error`.
 */
enum class ConsoleLevel : std::uint8_t { Log, Info, Warn, Error };

/** Wire spelling of a level. The app matches on these exact strings. */
[[nodiscard]] constexpr const char* to_string (ConsoleLevel level) noexcept {
    switch (level) {
    case ConsoleLevel::Info: return "info";
    case ConsoleLevel::Warn: return "warn";
    case ConsoleLevel::Error: return "error";
    case ConsoleLevel::Log: break;
    }
    return "log";
}

/**
 * @brief One `console.*` line from a script.
 *
 * No `source` field: a `ScriptEngine` run does not know whether it is the
 * pre-request or the post-request script. Whoever merges the two knows, and
 * fills it in on the wire (`execution.cpp`). `scope` is `TestResult::scope`'s
 * level, set the same way; it is not `level`, which is the console method.
 */
struct ConsoleEntry {
    ConsoleLevel level = ConsoleLevel::Log;
    std::string message;
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::string scope{};
    /// On a `pm.sendRequest` summary line, the index of its record in the
    /// same `ScriptResult::script_requests` (#3633). Whoever concatenates two
    /// results' records rebases it.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::optional<std::size_t> script_request{};
};

/**
 * @brief What a script asked the sequence around it to do next (#355).
 *
 * `pm.execution.setNextRequest` / `skipRequest` **record** an intent here and
 * reach into nothing. `ScriptResult` is already the channel a script speaks to
 * its caller through, and the caller - the scenario runner - is the only thing
 * that knows what a sequence is; a binding that reached into the runner would
 * also have to exist for callers that have no sequence at all.
 *
 * Last call wins within one script, which is Postman's behaviour.
 *
 * A `Kind` other than `None` is only ever produced inside a scenario run: both
 * bindings throw where `ScriptContext::in_scenario` is false, so a
 * `POST /execute` send and a load run's deferred `tests` script can never hand
 * their caller an instruction it would silently drop.
 */
struct ScriptControl {
    enum class Kind : std::uint8_t {
        None,        ///< The script asked for nothing; run the next step.
        Next,        ///< `setNextRequest(name)` - jump to `target`.
        Skip,        ///< `skipRequest()` - do not send this step.
        EndIteration ///< `setNextRequest(null)` - end this iteration.
    };
    Kind kind = Kind::None;
    /// The step name to jump to; set for `Kind::Next` and empty otherwise.
    std::string target;
};

/**
 * @brief Script execution result
 *
 * One script's, or a step phase's several scripts folded into one (#2522,
 * `script.pre` / `script.post` in `core/elements/script_kinds.cpp`): tests and
 * console lines in run order, `success` false if any level's was, and
 * `error_message` the first level that threw, named by `error_scope`.
 */
struct ScriptResult {
    bool success = true;
    std::vector<TestResult> tests;
    std::vector<ConsoleEntry> console_output;
    /// One trace-shaped, masked record per `pm.sendRequest`, in call order,
    /// when `ScriptConfig::record_send_requests` asked for them (#3633);
    /// `ConsoleEntry::script_request` indexes it.
    std::vector<nlohmann::json> script_requests;
    std::string error_message;
    /// Flow control the script asked for - read by the scenario runner, and
    /// `Kind::None` for every other caller (see ScriptControl).
    ScriptControl control;
    /// The `TestResult::scope` of the level `error_message` came from; empty
    /// where no fold stamped one, read as the request's own.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::string error_scope{};
    /// True when `ScriptContext::cancel` ended one of this script's
    /// `pm.sendRequest` calls: in a run that is the run's Stop, so the
    /// script's outcome is no verdict on it (#3371). Read by the load
    /// replay's tally and by `script.setup` / `script.teardown`.
    bool send_cancelled = false;
    /// True when `ScriptContext::stop` ended the script itself before it
    /// finished: the run's Stop or the engine shutting down (#3460). Like
    /// `send_cancelled`, no verdict on the script.
    bool cancelled = false;
    /// True when the script's deadline (`scriptTimeout`) stopped it; the
    /// deferred replay does not run such a script again (#3460).
    bool timed_out = false;

    /// Whether the run ending cut this script short, so that its outcome is no
    /// verdict on it and no tally counts it.
    [[nodiscard]] bool ended_by_stop () const {
        return send_cancelled || cancelled;
    }
};

// ============================================================================
// Environment Types
// ============================================================================

/**
 * @brief The JavaScript value a script last `set` on a variable, kept for the
 *        rest of the run so its own reads answer that value (#2529).
 *
 * `Variable::value` stays the text form, which is all that substitution, the
 * wire and storage read. Plain data rather than a JSValue: a script context
 * is rebuilt for every script (#1782), and the value has to reach the next
 * one.
 *
 * Run-local by construction: `serialize_variables` never writes it, and every
 * carry compares equal to every other, so `Variable::operator==`, and through
 * it the persist delta (`apply_scope_delta`), sees only the stored fields.
 *
 * A string carries nothing, because the text already is the value. A nested
 * value travels as its JSON text, so it reads back as
 * `JSON.parse(JSON.stringify(value))` would; what JSON cannot write (a
 * function, a BigInt, a cycle) carries nothing and reads as text.
 */
struct ScriptValue {
    enum class Kind : std::uint8_t {
        None,      ///< nothing carried: a read casts the text by declared type
        Undefined, ///< `set(name, undefined)`; the text is ""
        Number,    ///< any number, NaN, the infinities and -0 included
        Json,      ///< null, a boolean, an object or an array, as JSON text
    };
    Kind kind     = Kind::None;
    double number = 0;
    std::string json;

    bool operator== (const ScriptValue& /*other*/) const {
        return true;
    }
};

/**
 * @brief Variable value with metadata.
 *
 * `value` is always stored as a string on disk. `type` is a UI/script hint (per
 * data-model PRD §5.2) declaring the conversion applied when scripts read this
 * variable via pm.*.get(...). One of: "string" (default), "number", "boolean",
 * "json". On a "string" row a value a script set this run reads back as that
 * value (`script_value`); the other three keep casting the text.
 *
 * `created_at` (ms epoch) is the app's row-ordering key - the variables editor
 * lists a scope oldest-first. The engine does not display it, but it must
 * round-trip through every read/write of a stored variables blob, or the app's
 * ordering is destroyed (#135). `std::nullopt` means "unknown", which the app
 * sorts as older than everything; the engine never invents a value for an
 * existing variable, only for one a script creates or an import creates
 * (#3252).
 *
 * Every field here except `script_value` is serialized by
 * `vayu::json::serialize_variables`; adding one without adding it there
 * silently drops it on the next design run.
 */
struct Variable {
    std::string value;
    bool secret      = false;
    bool enabled     = true;
    std::string type = "string";
    // `{}` rather than a bare declaration so the ~43 aggregate initializations
    // that stop short of this trailing field are not each a
    // -Wmissing-field-initializers warning; absent still means "unknown age".
    // Redundant to the default constructor, not to that warning - hence the
    // suppression rather than the removal (#946 measured the removal: clang
    // fails the macOS and Windows legs on every one of those sites).
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::optional<int64_t> created_at{};
    // A Postman import's variable `description`, kept for the Postman export
    // to write back; nothing else reads it, and "" writes no key. `{}` for the
    // same trailing-field reason as `created_at`.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::string description{};
    // What a script last set here, never stored; see `ScriptValue`. `{}` for
    // the same trailing-field reason as `created_at`.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    ScriptValue script_value{};

    bool operator== (const Variable&) const = default;
};

using Environment = std::map<std::string, Variable>;

// ============================================================================
// Database Enums
// ============================================================================

/**
 * @brief What kind of work a `runs` row records.
 *
 * `Scenario` is not a flavour of `Design`: a design run has exactly one
 * `results` row and `GET /runs/:runId` serves it as `result` on that assumption
 * (`attach_design_result`, `utils/json.cpp`), while a scenario run writes one
 * row per step execution. Overloading `design` would break that reader.
 */
enum class RunType : std::uint8_t { Design, Load, Scenario };

inline const char* to_string (RunType type) {
    switch (type) {
    case RunType::Design: return "design";
    case RunType::Load: return "load";
    case RunType::Scenario: return "scenario";
    }
    return "unknown";
}

inline std::optional<RunType> parse_run_type (const std::string& str) {
    if (str == "design")
        return RunType::Design;
    if (str == "load")
        return RunType::Load;
    if (str == "scenario")
        return RunType::Scenario;
    return std::nullopt;
}

/**
 * @brief How a load run decides what to send.
 *
 * `Capacity` is the one member that is not a fixed shape chosen up front: it
 * is an adaptive step-ramp steered by the run's own latency, so it reads the
 * published metric tick and stops itself. Every other member's target is a
 * pure function of elapsed time.
 */
enum class LoadTestType : std::uint8_t {
    ConstantRps,
    ConstantConcurrency,
    RampUp,
    Iterations,
    Capacity
};

inline const char* to_string (LoadTestType type) {
    switch (type) {
    case LoadTestType::ConstantRps: return "constant_rps";
    case LoadTestType::ConstantConcurrency: return "constant_concurrency";
    case LoadTestType::RampUp: return "ramp_up";
    case LoadTestType::Iterations: return "iterations";
    case LoadTestType::Capacity: return "capacity";
    }
    return "unknown";
}

inline std::optional<LoadTestType> parse_load_test_type (const std::string& str) {
    if (str == "constant_rps")
        return LoadTestType::ConstantRps;
    if (str == "constant_concurrency")
        return LoadTestType::ConstantConcurrency;
    if (str == "ramp_up")
        return LoadTestType::RampUp;
    if (str == "iterations")
        return LoadTestType::Iterations;
    if (str == "capacity")
        return LoadTestType::Capacity;
    return std::nullopt;
}

enum class RunStatus : std::uint8_t {
    Pending,
    Running,
    Completed,
    Failed,
    Stopped
};

inline const char* to_string (RunStatus status) {
    switch (status) {
    case RunStatus::Pending: return "pending";
    case RunStatus::Running: return "running";
    case RunStatus::Completed: return "completed";
    case RunStatus::Failed: return "failed";
    case RunStatus::Stopped: return "stopped";
    }
    return "unknown";
}

/// Whether the engine has finished with the run. A stopped run is a result
/// (cut short), so it is terminal; pending and running ones are not.
constexpr bool is_terminal (RunStatus status) {
    switch (status) {
    case RunStatus::Completed:
    case RunStatus::Failed:
    case RunStatus::Stopped: return true;
    case RunStatus::Pending:
    case RunStatus::Running: return false;
    }
    return false;
}

/// Whether the engine still owns the run: the complement of @ref is_terminal.
constexpr bool is_in_flight (RunStatus status) {
    return !is_terminal (status);
}

inline std::optional<RunStatus> parse_run_status (const std::string& str) {
    if (str == "pending")
        return RunStatus::Pending;
    if (str == "running")
        return RunStatus::Running;
    if (str == "completed")
        return RunStatus::Completed;
    if (str == "failed")
        return RunStatus::Failed;
    if (str == "stopped")
        return RunStatus::Stopped;
    return std::nullopt;
}

/**
 * @brief The verdict a terminal run's list row draws (#3547): what
 * `core::stored_run_outcome` derives and `runs.outcome` stores.
 *
 * A status says how a run ended, this says whether it held up; a run the
 * renderer draws with no verdict has no outcome at all, never `NotJudged`.
 * Every terminal `failed` row is `Failed`, summary or not (#3643).
 */
enum class RunOutcome : std::uint8_t { Passed, Failed, NotJudged };

inline const char* to_string (RunOutcome outcome) {
    switch (outcome) {
    case RunOutcome::Passed: return "passed";
    case RunOutcome::Failed: return "failed";
    case RunOutcome::NotJudged: return "not_judged";
    }
    return "unknown";
}

inline std::optional<RunOutcome> parse_run_outcome (const std::string& str) {
    if (str == "passed")
        return RunOutcome::Passed;
    if (str == "failed")
        return RunOutcome::Failed;
    if (str == "not_judged")
        return RunOutcome::NotJudged;
    return std::nullopt;
}

// ============================================================================
// Database Types
// ============================================================================

/**
 * Every scalar member of a row struct below carries a default (#1013,
 * `cppcoreguidelines-pro-type-member-init`), and the argument is the one
 * `Run::end_time` already made for itself: these are aggregates, an insert site
 * builds one field by field, and a field it forgets is *indeterminate* rather
 * than zero - which sqlite_orm then binds and stores. A default cannot make an
 * insert correct, but it bounds what a wrong one can persist, and reading an
 * indeterminate `bool` or enum is undefined behaviour before it ever reaches
 * the database.
 *
 * The three enums (`Request::method`, `Run::type`, `Run::status`) default to
 * what `database.cpp`'s `row_extractor` already falls back to for a stored
 * value it cannot parse, so the struct and the reader agree about what an
 * unset field means rather than each picking its own answer.
 */
namespace db {

/**
 * @brief A stored body: bytes the client chose, a zero byte included (#3112).
 *
 * A `std::string` member is read back by sqlite_orm through `strlen`, so a body
 * holding a 0x00 byte would come back cut at it though the write stored it
 * whole. This type is a `std::string` for every caller; what differs is the
 * mapping in `database_impl.hpp`, whose `row_extractor` takes the length from
 * `sqlite3_column_bytes`. Use it for a column whose bytes are not text the
 * engine wrote: `inbox_requests.body`, `request_examples.body` and
 * `body_blobs.content` (#3159).
 */
struct BodyBytes : std::string {
    using std::string::string;
    using std::string::operator=;

    BodyBytes () = default;
    // Implicit on purpose: a handler assigns a `std::string` it built straight
    // into a row, and the type exists only to pick the column's mapping.
    // NOLINTNEXTLINE(google-explicit-constructor, hicpp-explicit-conversions)
    BodyBytes (std::string value) : std::string (std::move (value)) {
    }
};

struct Collection {
    std::string id;
    std::optional<std::string> parent_id;
    std::string name;
    std::string description; // TEXT NOT NULL DEFAULT ''
    std::string variables;   // JSON - Collection-scoped variables
    std::string auth; // JSON - Auth config (mode + fields), never 'inherit'
    // JSON array of elements (#1513, run by #1514's pipeline): the ordered,
    // typed behaviours attached to this collection, `script.pre` /
    // `script.post` included. `[]` is "no elements". `migrate_before_sync`
    // (database.cpp) folds a pre-cutover row's `pre_request_script` /
    // `post_request_script` in here once, ahead of the `DROP COLUMN`
    // `sync_schema` performs.
    std::string elements{ "[]" };
    // JSON - the data contract this collection declares (#599):
    // {"columns":[...], "declaredAt": ms, "fileName"?: "users.csv"}. `{}` means
    // no contract. The *schema* lives here, never the rows - a data file's rows
    // are user data of unknown sensitivity and are persisted nowhere.
    std::string data_schema{ "{}" };
    // JSON - the OpenAPI document this collection is bound to (#637):
    // {"specId": "spec_...", "specHash": "<hex>", "syncedAt": ms}. `{}` means
    // unbound, which is what every collection written before the binding
    // existed backfills to. The *document* lives in `spec_documents`; this is
    // only the edge, so two collections may bind the same spec and unbinding
    // one leaves the document alone.
    std::string openapi{ "{}" };
    // JSON - the spec file this collection's Spec tab was picked from (#2765):
    // {"path": "...", "fileName": "..."}. `{}` means none. Stored so a
    // workspace backup carries it; the path is true of one machine, so a reader
    // treats it as a location to try, never as a file it may read.
    std::string spec_file{ "{}" };
    // JSON - the data file a run of this collection reads its rows from
    // (#2765): {"path", "fileName", "hash"?, "castNumbers"?}. `{}` means none.
    // The location only, never the rows (see `data_schema`).
    std::string data_file{ "{}" };
    int order          = 0;
    int64_t created_at = 0;
    int64_t updated_at = 0;
    // When this collection was deleted, in Unix ms - NULL while it is live
    // (#988). Every read surface filters on it, so a stamped row is gone to
    // every caller that is not the trash itself; the value is also the *cohort
    // key*, shared by every row one cascade stamped, which is what makes a
    // restore put back exactly what that delete took and nothing a separate
    // earlier delete removed. Nullable rather than 0-means-live for the reason
    // `spec_operation` is: NULL is the absence, and a second spelling of it is
    // one every reader would have to handle.
    std::optional<int64_t> deleted_at;
};

struct Request {
    std::string id;
    std::string collection_id;
    std::string name;
    std::string description; // TEXT NOT NULL DEFAULT ''
    HttpMethod method = HttpMethod::GET;
    // Which app setting set `method`, still untouched by the user since
    // (#1505). Nullable on the `spec_operation` precedent below: the only
    // writer is the GraphQL body mode setting `method` to POST on a fresh GET,
    // and NULL is "the user's own choice, or nothing has set it" - the same
    // absence a second spelling would make every reader handle twice. Cleared
    // the moment `method` is written by anything other than that same switch,
    // so a method the user has since picked is never reverted.
    std::optional<std::string> method_source;
    std::string url;
    std::string params; // JSON array of KeyValueEntry: [{key,value,enabled,description?}]
    std::string headers; // JSON array of KeyValueEntry
    std::string body; // JSON discriminated union: {mode,content?} | {mode,fields?}
    std::string body_type; // Denormalized: equals body.mode for queryability
    std::string auth; // JSON - RequestAuth (mode + fields, may be 'inherit')
    // JSON array of elements (#1513, run by #1514's pipeline) - see
    // `Collection::elements` above.
    std::string elements{ "[]" };
    int order = 0; // INTEGER NOT NULL DEFAULT 0 - position within collection
    // Execution options. Mirror the fields of the executable vayu::Request so a
    // saved request keeps the redirect policy the user chose. The in-struct
    // defaults match the column defaults, so a default-constructed row and a row
    // written before these columns existed agree.
    bool follow_redirects    = true;   // INTEGER NOT NULL DEFAULT 1
    int max_redirects        = 10;     // INTEGER NOT NULL DEFAULT 10
    std::string http_version = "auto"; // TEXT NOT NULL DEFAULT 'auto'
    // This endpoint's own whole-transfer timeout in ms (#2937), held to
    // `REQUEST_TIMEOUT_FIELD`'s range. Nullable with no default, on the
    // `spec_operation` precedent: NULL is "use the `defaultTimeout` setting",
    // which a stored number would freeze at the value of the day it was saved.
    std::optional<int> timeout_ms;
    // Whether the TLS certificate is verified (#706). Stored beside the
    // redirect policy for the same reason: it is a property of *this* endpoint
    // - the internal host with the self-signed certificate - not a mode the
    //   whole app is put into. Defaults to verifying, here and in the column,
    //   so that no row can arrive at "trust anything" by omission.
    bool verify_ssl = true; // INTEGER NOT NULL DEFAULT 1
    // Consume this request's response as a `text/event-stream` (#574). Stored
    // rather than chosen per send, because it changes what Send *is* for this
    // endpoint - the execution model, not one run's options - and a toggle that
    // reset on every tab switch would have to be re-found every time. The
    // executable `vayu::Request` has no mirror of it: `POST /execute` reads the
    // flag off the payload (`read_stream_flag`), which the by-id compose path
    // always carries (`payload_from_stored`, #3561).
    bool stream = false; // INTEGER NOT NULL DEFAULT 0
    // Postman's per-request protocol settings (#1765), stored beside the
    // redirect policy for the same reason it is: each is a property of this
    // endpoint. `disable_cookies` keeps the cookie jar out of this request's
    // transfer (neither read nor written); `disabled_system_headers` is a JSON
    // array of lowercased header names the engine does not add on its own
    // (unioned into `vayu::Request::suppressed_default_headers`);
    // `disable_url_encoding` sends path-variable values and api-key query
    // parameters as written.
    bool disable_cookies                = false; // INTEGER NOT NULL DEFAULT 0
    std::string disabled_system_headers = "[]";  // TEXT NOT NULL DEFAULT '[]'
    bool disable_url_encoding           = false; // INTEGER NOT NULL DEFAULT 0
    // The JSONPath, in the elements' subset, each event's `data` is read
    // through for the reply's text (#3773). A `stream` setting, placed beside
    // the other optionals rather than the bools for the struct's packing.
    // Nullable on the `spec_operation` precedent: NULL is "declares none". Read
    // only while `stream` is set, so a request whose stream is switched off
    // keeps the path for the next time it is switched on.
    std::optional<std::string> stream_text_path;
    // The literal byte string a run's stream is watched for, timed as
    // `stream.timeToFirstMatch` (#3774). A `stream` setting under
    // `stream_text_path`'s rules: NULL declares none, and a row whose stream is
    // switched off keeps it unread.
    std::optional<std::string> stream_first_content_marker;
    // The Postman item's `protocolProfileBehavior` object, verbatim and in
    // source key order, when the request was imported with one (#1765). Nothing
    // sends it: `POST /export/postman` is its one reader and writes it back
    // while it still agrees with the typed columns above, so an explicit
    // default and a key Vayu does not apply survive a round trip. Nullable on
    // the `spec_operation` precedent - NULL is "no carrier".
    std::optional<std::string> postman_protocol_behavior;
    // Which operation of the bound OpenAPI document this request *is* (#637):
    // {"operationId"?: "listPets", "method": "GET", "path": "/pets"}. Nullable
    // rather than NOT NULL-with-a-default, on the `config_entries.unit`
    // precedent: a request that answers to no operation declares nothing, and
    // NULL is that - `{}` would be a second spelling of the same absence for
    // every reader to handle.
    //
    // `path` is the *template* (`/pets/{petId}`), never a concrete URL, because
    // it is the identity a re-fetched spec is diffed against (#627) and the key
    // coverage counts by (#629). Two requests may name the same operation.
    std::optional<std::string> spec_operation;
    // Which of the request's saved examples a mock server answers with (#481).
    // "first" is the default, so a row with no opinion serves its first
    // example. Never anything else - validated at write time in
    // apply_request_fields, defaulted the same way an unparsable stored value
    // would be for a real enum column (see engine/CLAUDE.md's row-struct
    // convention), because this one is a plain TEXT column like http_version,
    // not a sqlite_orm-mapped enum.
    std::string mock_response_mode = "first";
    // The example `mock_response_mode == "fixed"` names. Nullable like
    // `spec_operation`: nothing to default it to, and NULL is the only
    // spelling of "no target" for `first` and `random`. A target that no
    // longer exists (deleted, or suppressed since this was set) is not
    // refused at write time - `pick_example` falls back to "first" for it -
    // so this column is never validated against `request_examples`.
    std::optional<std::string> mock_example_id;
    int64_t created_at = 0;
    int64_t updated_at = 0;
    // When this request was deleted, in Unix ms - NULL while it is live (#988).
    // Same rule and same cohort meaning as `Collection::deleted_at`; a request
    // stamped by its collection's cascade carries that cascade's timestamp, not
    // one of its own.
    std::optional<int64_t> deleted_at;
};

/**
 * @brief The columns of a `Request` a client builds its tree from (#2546).
 *
 * Not a table: a projection the `get_request_summaries_*` reads select column
 * by column, so body, headers, auth and elements are never read from SQLite.
 * Each field means what its `Request` namesake means.
 */
struct RequestSummary {
    std::string id;
    std::string collection_id;
    std::string name;
    HttpMethod method = HttpMethod::GET;
    std::string url;
    int order          = 0;
    int64_t created_at = 0;
    std::optional<std::string> spec_operation;
};

/**
 * @brief A saved example response for a request (#481).
 *
 * What an importer finds in `item.response[]` (Postman) or under an operation's
 * `responses` (OpenAPI). Owned by its request: `request_id` is the only owner,
 * and both `delete_request` and the `delete_collection` cascade remove the
 * examples with it, so an orphaned row is not a state the store can reach.
 *
 * `headers` is a JSON array of KeyValueEntry, the same shape `Request::headers`
 * uses - not the JSON object `result_bodies` / `inbox_requests` store. A stored
 * example is edited and re-served rather than merely displayed, so repeated
 * names (`Set-Cookie`) and the author's order both have to survive, which an
 * object cannot do.
 */
struct RequestExample {
    std::string id;
    std::string request_id;
    std::string name;
    int status = 200;    // HTTP status the example represents
    std::string headers; // JSON array of KeyValueEntry
    BodyBytes body;      // Response body, verbatim
    std::string content_type; // Denormalized from `headers` by the client that wrote it
    /**
     * Position among the request's examples, exactly like `Request::order`
     * within a collection - and load-bearing for the same reason it is there.
     * A bulk import writes every example of a request in one millisecond, so
     * `created_at` ties for all of them and the id tiebreak would hand back a
     * lottery; "the first example" is a contract (it is what a mock server
     * answers with), not a display preference.
     */
    int order = 0;
    /**
     * `import` or `user` - who wrote this row (#588).
     *
     * Not a display field: it exists so a spec sync (#627) can replace the
     * examples a document produced without touching the ones a person saved
     * from a live response. See `request_example::ORIGIN_*`.
     */
    std::string origin = vayu::core::constants::request_example::ORIGIN_IMPORT;
    /**
     * Whether `body` is only the first slice of the response it was saved from
     * (#659 item 2).
     *
     * A stored example is what a mock server answers with, verbatim and with no
     * sign that anything is missing - so an example saved from a body the trace
     * had already capped (`maxTraceBodyBytes`) is served as though it were a
     * whole response. The default *name* cannot carry that: a user renames it
     * at save time.
     *
     * `false` is honest for every row that predates the column: an importer
     * copies a complete documented body, and the app's save is the only writer
     * that ever had a partial one.
     */
    bool body_truncated = false;
    /**
     * A tombstone: the row is an imported example the user deleted (#722).
     *
     * A spec sync replaces every imported row of a request it applies *any*
     * change to, so removing an `origin="import"` example's row and recording
     * nothing would let the next rename-only sync bring the deleted example
     * back. The intent has to survive somewhere, and the row that held it is
     * the one thing that carries the identity: this flag keeps it as a marker
     * of "the document's example for this status is not wanted here", and
     * `refresh_examples` skips that status.
     *
     * A suppressed row is not an example any more. `get_request_example(s)` and
     * `count_request_examples` filter it out, so every reader (the list route,
     * the mock server, the export) behaves as though the delete had removed it,
     * and only the sync's own accessor (`get_suppressed_request_examples`) can
     * see it. `body`, `headers`, `content_type` and `postman_response` are
     * cleared when the flag goes on: nothing serves a tombstone, so keeping a
     * response body against a deleted row would retain bytes for a reader that
     * does not exist.
     *
     * `false` for every row that predates the column, which is what they all
     * are: a row a delete had reached was gone.
     */
    bool suppressed = false;
    /**
     * The key this example was taken from a 3.x response's named `examples`
     * map, if it was (#1457). NULL for every row that predates the column and
     * for one taken from a single `example` or sampled off a schema - nullable
     * rather than NOT NULL with a default, on the `Request::spec_operation`
     * precedent: nothing to backfill it from, and NULL is the only spelling of
     * "records no key".
     *
     * Not a display field, the same as `origin`: it exists so the bound export
     * can write an edited example back into the document entry it came from
     * instead of adding a new one beside it.
     */
    std::optional<std::string> spec_example_key;
    /**
     * The Postman saved response this example was imported from, as compact
     * JSON text in the source's own member order (schema version 2). NULL for
     * every other example - one saved from a live response, one from an
     * OpenAPI document, every row that predates the column.
     *
     * Every member is kept verbatim except `name` and `body`, which are
     * `null` placeholders holding only their position: the `name` and `body`
     * columns are the values. The Postman export is the reader
     * (`core/postman_export.cpp`): it writes `originalRequest`, `cookie`,
     * `responseTime` and the `_postman_*` members back as stored, and the
     * status text, `header[]` and preview members only while the columns they
     * describe (`status`, `headers`) still say what was imported - an edit to
     * those regenerates them instead. Only an import writes it; an update may
     * clear it (`null`) and nothing else.
     */
    std::optional<std::string> postman_response;
    int64_t created_at = 0;
    int64_t updated_at = 0;
    // When this example was deleted, in Unix ms - NULL while it is live
    // (#2971). Only a user's own example is ever stamped: deleting an imported
    // one tombstones it (`suppressed`) instead, so the two never meet on one
    // row. The `Environment::deleted_at` rule: one row, no cohort, and every
    // read filters it out. Not serialized - the trash is the one reader.
    std::optional<int64_t> deleted_at;
};

/**
 * @brief An OpenAPI document, stored once and bound to collections (#637).
 *
 * The text is kept verbatim - not a parsed model - because everything the epic
 * stacked behind this needs the *document*: the Spec tab renders it (#638),
 * sync re-fetches and diffs against it (#627), response validation resolves
 * `$ref`s through it (#628), and export writes a new one beside it (#630). A
 * parse here would have to be re-done by each of them anyway, and would lose
 * whatever the author wrote that the parser did not model.
 *
 * Owned by nobody: a spec is bound *by* collections (`Collection::openapi`)
 * rather than owned by one, so no cascade reaches it and `DELETE /specs/:id` is
 * refused while any collection names it.
 */
struct SpecDocument {
    std::string id; // "spec_"-prefixed, engine-minted like every other id
    std::string content;
    /// Where it was fetched from, when it came from a URL rather than a file.
    /// Nullable: "pasted or uploaded" is an answer, and `""` would be a second
    /// spelling of it. Sync (#627) re-fetches through this.
    std::optional<std::string> source_url;
    int64_t fetched_at = 0;
    /**
     * Hex-encoded `sha256(content)`, computed engine-side on every write.
     *
     * Never taken from the caller, and stored beside the content rather than
     * derived per read: a run stamps the hash it planned against
     * (`runs.config_snapshot`), and that stamp is only worth anything if the
     * value it was compared to was computed by the same code on the same bytes.
     * The `body_blobs` content+hash pair is the shape this follows.
     */
    std::string hash;
    /**
     * The operations this document declares (#629): a JSON array of
     * `{operationId?, method, path, responses[]}`, in document order.
     *
     * **Derived by the engine from `content`, never supplied** (#853):
     * `core::derive_spec_indexes` reads the document as it is stored, the way
     * `hash` is computed rather than taken, and a write carrying an
     * `operations` field is a `400`. One reader answers what a document
     * declares, the rule #625 decided (#761 put that reader engine-side).
     *
     * `""` means no index: a document stored before this column existed, or one
     * that declares no operation at all (a stored file that is not a contract).
     * A run of such a document reports **no coverage block at all** rather than
     * zero of zero operations covered - "not measured" and "measured nothing"
     * are different answers.
     */
    std::string operations;
    /**
     * The response schemas this document declares (#628): a JSON object of
     * `{refRoots?, operations: [{operationId?, method, path, responses: [{status,
     * contentType, schema}]}]}`.
     *
     * **Derived by the engine from `content`, never supplied** (#860), off
     * the *same* read as `operations` above - which is what keeps the two
     * agreeing about which operation declares which status, and what makes
     * translating OpenAPI 3.0's dialect into JSON Schema the engine's job. A
     * write carrying a `responseSchemas` field is a `400`.
     *
     * A column of its own rather than a field on `operations` above, because
     * that index is parsed when a run's plan resolves and held for the run's
     * whole life, while these are read only when a response with a body comes
     * back - and they are orders of magnitude larger. See
     * `core/schema_validation.hpp` for the storage shape and why the schemas
     * are stored as written beside one shared `refRoots`.
     *
     * `""` means no index, which a response reports as `checked: false` with
     * the reason `no_index` - never as a body that passed.
     */
    std::string response_schemas;
};

/**
 * @brief An operation of a bound document that a person declined by deleting
 * the request for it (`spec_declined_operations`, schema version 10, #3031),
 * or by moving it out of the binding (#3446).
 *
 * A row of its own rather than a flag on the request: a purge removes the
 * request row, and the decision has to outlive it. `POST /specs/diff` lists the
 * operation as `declined` instead of `added`, and a `policy: "safe"` sync never
 * re-creates it. Restoring the request, or a sync that creates the operation
 * on purpose, forgets the row; purging the request does not.
 *
 * The identity is the one `requests.spec_operation` records, so the diff
 * follows it into a re-fetched document by the rule it follows a request's.
 */
struct DeclinedOperation {
    int64_t id = 0;
    /// The bound collection the decision was made under: the nearest ancestor
    /// that binds a document of the request deleted, or moved out from under
    /// it (#3446).
    std::string collection_id;
    /// `""` for an operation that declares no `operationId`, never NULL, so the
    /// table's UNIQUE key treats two such rows for one endpoint as one.
    std::string operation_id;
    std::string method;
    std::string path;
    /// The request whose delete, or move out of the binding, recorded this;
    /// restoring a deleted one forgets the row. A later decline of the same
    /// operation by another request takes it over.
    std::string request_id;
};

struct Environment {
    std::string id;
    std::string name;
    std::string description; // TEXT NOT NULL DEFAULT ''
    std::string variables;   // JSON
    // The environment a client resolves against by default, and the one it
    // restores on the next launch. At most one row carries it: every write path
    // goes through Database::deactivate_other_environments_locked, so
    // activating one environment deactivates the previous one in the same
    // transaction. Selecting it is still a client action - the engine never
    // *applies* an active environment to a request, which must name its own
    // environmentId - but the choice is stored here rather than in client-local
    // state, so it survives a reinstall and is shared by every client on the
    // same database. See docs/engine/db-schema/environments-and-globals.md.
    bool is_active     = false;
    int64_t created_at = 0;
    int64_t updated_at = 0;
    // When this environment was deleted, in Unix ms - NULL while it is live
    // (#2970). The `Collection::deleted_at` rule without the cohort: an
    // environment owns no rows, so its stamp is only the trash's clock. A
    // stamped row is never active - the delete clears `is_active` with it.
    std::optional<int64_t> deleted_at;
};

struct Run {
    std::string id;
    std::optional<std::string> request_id; // Linked request (if design mode)
    std::optional<std::string> environment_id; // Environment used
    RunType type = RunType::Design;            // "design", "load" or "scenario"
    RunStatus status = RunStatus::Pending; // "pending", "running", "completed", "failed"
    std::string config_snapshot; // JSON: the request as composed, credentials withheld
    int64_t start_time = 0;
    // 0 means "no end recorded"; readers guard on `> 0` (the report route
    // substitutes now_ms(), the app's dashboard falls back to its own clock).
    // Written by `Database::transition_run_status` (#3340): a move to Running
    // clears it to 0, a terminal move keeps a value past start_time and
    // stamps now otherwise. Defaulted rather than left bare so an insert site
    // that forgets to stamp it cannot store an indeterminate value, which
    // reconciliation of a crashed run would otherwise carry into the report.
    // Both route inserts seed it to start_time via seed_run_times
    // (execution.cpp).
    int64_t end_time = 0;
    // Whole-run results, written once when the run reaches a terminal status.
    // JSON object; `""` means "not written": the run is still pending/running
    // or the engine died before a terminal status (#2436), so the report route
    // reports from the sampled `results` alone. NOT NULL with a `""`
    // default so sync_schema can ALTER TABLE ADD COLUMN it onto an existing
    // runs table (same pattern as requests.follow_redirects).
    std::string summary; // TEXT NOT NULL DEFAULT ''
    // Pinned as a known-good run to compare later runs against. Set through
    // `PUT /runs/:id/baseline`; the engine stays policy-free about *which*
    // baseline applies to a run (a client picks that, by request), so several
    // runs may carry the flag at once.
    //
    // Retention reads it: `prune_runs` never deletes a baseline and never
    // counts one toward either retained-run cap, because a pin a cap can
    // expire is not a pin. Defaulted (and stored with a `default_value`) so
    // sync_schema can ALTER TABLE ADD COLUMN it onto an existing runs table -
    // the same pattern as `summary` above and `requests.follow_redirects`.
    bool baseline = false; // INTEGER NOT NULL DEFAULT 0
    // Whether the terminal `summary` above carries a non-empty `warnings` array
    // (#1503). Derived and stamped by `Database::update_run_summary` itself,
    // from the same JSON it is about to store, so the two can never disagree -
    // never set anywhere else. Narrow and separate from `summary` (#1527) so
    // the paginated list route can read it straight off the row already fetched
    // for every page, with no cache and no per-row JSON parse:
    // `RunSummaryCache`'s compact-summary table keys on the immutable
    // `config_snapshot` and must never learn a completion-time fact, or a row
    // cached while the run was still running would show no warnings forever.
    // (Its load-outcome table does read `summary`, and only once the status is
    // terminal, for the same reason.)
    bool has_warnings = false; // INTEGER NOT NULL DEFAULT 0
    // Who started the run, as the starting client asserted it (#1817):
    // `"app"`, `"mcp"` or `"other"`, validated by `read_run_origin` before the
    // row exists. Metadata, not identity - nothing authorises on it. `"other"`
    // is also what a row stored before the column reads as.
    std::string origin = "other"; // TEXT NOT NULL DEFAULT 'other'
    // The MCP client's `clientInfo.name`, trimmed and capped; kept only when
    // `origin` is `"mcp"`, so it is null for every other kind.
    std::optional<std::string> origin_client;
    // The verdict the run's list row draws (#3547), `to_string (RunOutcome)`,
    // so `GET /runs?outcome=` can filter on it. Derived, like `has_warnings`,
    // from this row's own status, type and summary by `core::stored_run_outcome`
    // whenever `Database` writes either (`stamp_run_outcome`), and never set
    // anywhere else. A failed status is `failed` with or without a summary
    // (#3643). Null is no verdict: in flight, a completed design run, a clean
    // collection run, a non-failed row with no summary, and every row stored
    // before the column, which is not backfilled.
    std::optional<std::string> outcome;
};

/**
 * @brief One wide row per persisted metrics tick: the whole tick object as
 *        stored JSON, not ~18 EAV `metrics` rows.
 *
 * `payload` is exactly the snake_case per-tick object `GET /runs/:id/metrics`
 * returns (the app's `LoadTestMetrics` shape), built once at write time instead
 * of reassembled per request. Rows map 1:1 to `data[]` entries, which is what
 * makes that endpoint's pagination tick-aligned.
 */
struct MetricTick {
    int id = 0;
    std::string run_id;
    int64_t timestamp = 0; // Unix ms - the tick's single wall-clock sample
    std::string payload;   // JSON object (see build_metric_tick_payload)
};

/**
 * @brief One scrape of the run's configured server-vitals endpoint.
 *
 * Shaped exactly like `MetricTick` and stored in its own table on purpose: the
 * tick payload's key set is the `GET /runs/:id/metrics` contract, and external
 * numbers arriving at their own cadence are not part of it. `payload` is the
 * object `GET /runs/:id/monitor` returns verbatim (see
 * `build_monitor_sample_payload`).
 */
struct MonitorSample {
    // Every scalar is default-initialized: a default-constructed row whose id
    // the caller never sets is copied into a vector by test and helper code,
    // and reading an indeterminate `int` on the way is formally UB. The DB fills
    // these on the read path, so zero is never a value anything believes.
    int id = 0;
    std::string run_id;
    int64_t timestamp = 0; // Unix ms - when the engine scraped it
    std::string payload;   // JSON object: {timestamp, series:{name: value}}
};

struct Result {
    // Default-initialized for the reason on `MonitorSample` above - production
    // fills `id` from the DB and the rest from the transfer, but a row built
    // field-by-field and then copied would otherwise read four indeterminate
    // scalars.
    int id = 0;
    std::string run_id;
    int64_t timestamp = 0;
    int status_code   = 0;
    std::string status_text; // Wire reason phrase, or canonical IANA text
    double latency_ms = 0.0;
    std::string error;
    // JSON. Design mode stores the whole exchange here (request + response,
    // nested). A load run stores only the timing breakdown - never a body -
    // because `calculate_detailed_report` parses every row of this column on
    // every report fetch of a finished run (a live load run's report reads no
    // row, #2659). Load-run bodies live in `result_bodies`/`body_blobs`
    // instead, read only by GET /runs/:id/samples.
    std::string trace_data;
    // How many of a design stream's events were errors (#4076), stored beside
    // the status so GET /runs reads it without a trace. Null for every row that
    // was not a design stream, and for every row stored before the column,
    // which is not backfilled.
    std::optional<int64_t> stream_error_events;
};

/**
 * @brief One captured response body, content-addressed and shared within a run.
 *
 * Load-test responses are overwhelmingly identical, so the sample rows below
 * point at these rather than each carrying its own copy: 1000 samples of one
 * 2 KiB body store 2 KiB. Scoped per run (`run_id` + `hash` is unique) so
 * deleting a run deletes its blobs without any cross-run refcount to maintain.
 */
struct BodyBlob {
    int id = 0;
    std::string run_id;
    std::string hash; // lowercase hex SHA-256 of `content` (vayu::core::body_digest)
    BodyBytes content; // the stored bytes, already truncated to the per-body cap
};

/**
 * @brief The captured exchange for one sampled load-run result.
 *
 * Keyed by the `results` row it belongs to, one-to-one. Its own table so the
 * report path - which loads every `results` row for a run and JSON-parses each
 * `trace_data` - never reads a body it does not use.
 */
struct ResultBody {
    int result_id = 0; // PK, and the `results.id` this exchange belongs to
    std::string run_id;
    std::string headers; // JSON object of response headers
    // 0 when no body was stored: the response had none, it was binary, or the
    // run's capture budget was spent. `body_bytes` and the flags say which.
    int blob_id        = 0;
    int64_t body_bytes = 0; // size of the body as received, before truncation
    bool truncated     = false; // stored bytes are a prefix of `body_bytes`
    bool is_binary     = false; // stored as a descriptor; `blob_id` is 0
    std::string content_type;
    /**
     * Events the transfer delivered, when it was a bounded stream
     * (`Response::stream_events`); NULL otherwise, which is also what every row
     * written before #657 reads as (absent, not zero).
     *
     * Stored rather than derived from the body for the reason `body_bytes` is:
     * the body may be a prefix, and a count taken from a prefix would report a
     * cut stream as a short one. The events themselves are not stored - the
     * body *is* the `text/event-stream` bytes, and `GET /runs/:id/samples`
     * parses them back with the same parser the live path feeds.
     */
    std::optional<int64_t> stream_events;
    /**
     * The `streamTextPath` the streamed sample was sent with (#3773); NULL for
     * none and for a row written before the column. Stored per row because a
     * collection run's steps each declare their own and a sample names no step,
     * and so `GET /runs/:id/samples` derives each event's `text` from the bytes
     * rather than from a stored copy of it.
     */
    std::optional<std::string> stream_text_path;
};

/**
 * @brief A captured exchange on its way to `result_bodies`, still unattached.
 *
 * `results.id` is assigned by the insert, so the pairing between a result and
 * its exchange has to travel as the result's index within the batch. A body is
 * written in the same transaction as its result, the one for the result's
 * chunk (Database::add_results_batch), so a run never persists a body row
 * pointing at a result that did not land.
 */
struct PendingResultBody {
    size_t result_index = 0;
    std::string headers;   // JSON object
    std::string body;      // stored bytes; "" when binary, absent or dropped
    std::string body_hash; // digest of `body`; "" when nothing is stored
    int64_t body_bytes = 0;
    bool truncated     = false;
    bool binary        = false;
    std::string content_type;
    /// See `ResultBody::stream_events` - absent for everything that did not
    /// stream.
    std::optional<int64_t> stream_events;
    /// See `ResultBody::stream_text_path`.
    std::optional<std::string> stream_text_path;
};

/**
 * @brief One request captured by a webhook inbox listener (#480).
 *
 * The inbox itself is process-lifetime state on `InboxManager` - the rows are
 * here because a capture list is paged and must not grow a running daemon's
 * heap without bound. `Database::clear_inbox_requests_all` runs at `init()` for
 * exactly that reason: no inbox survives a restart, so neither may its rows.
 *
 * `body` holds at most `constants::inbox::MAX_BODY_BYTES`; `body_truncated`
 * says the stored bytes are a prefix, and `body_bytes` is the size as received.
 * Both are stored rather than derived because a truncated capture that looked
 * complete is the failure mode this table exists to avoid.
 */
struct InboxRequest {
    int id = 0; // PK, autoincrement - also the SSE event id
    std::string inbox_id;
    int64_t received_at = 0; // Unix ms
    std::string method;
    std::string path;
    std::string query;   // raw query string, without the '?'
    std::string headers; // JSON object
    BodyBytes body;      // stored bytes, already truncated to the cap
    int64_t body_bytes  = 0;
    bool body_truncated = false;
    std::string remote_addr;
};

/**
 * @brief Configuration entry with metadata for UI display
 */
struct ConfigEntry {
    std::string key;   // Unique identifier (e.g., "defaultTimeout")
    std::string value; // Current value as string (will be parsed based on type)
    std::string type;  // "integer", "string", "boolean", "number", "enum"
    std::string label; // Display label (e.g., "Default request timeout")
    std::string description; // Help text for UI
    std::string category; // Grouping (e.g., "server", "scripting", "performance")
    std::string default_value;            // Default value as string
    std::optional<std::string> min_value; // Optional minimum (for numbers)
    std::optional<std::string> max_value; // Optional maximum (for numbers)
    std::optional<std::string> options; // JSON array of {value,label}, enum types only
    int64_t updated_at = 0;             // Last update timestamp
    // Whether the running engine keeps the old value until it is restarted.
    // Serialized as `requiresRestart`; the app and the MCP `update_config` tool
    // both read it. A typed field, not a "(Requires Restart)" label suffix
    // both substring-parse, so a stale label cannot lie to both at once; a
    // test holds that no label carries the suffix.
    bool requires_restart = false;
    // Whether the setting is an internal that no everyday user story reaches
    // (a lock pragma, a watchdog backoff). Serialized as `advanced`; the app
    // renders these in a collapsed section at the bottom of their category
    // rather than beside the settings people actually tune.
    bool advanced = false;
    // Extra terms the settings search matches on: what a user types that the
    // label and the description never say ("ram" for dbCacheSize, "deadline"
    // for defaultTimeout). JSON array of strings, the same JSON-in-TEXT
    // convention as `options`, but never null - an entry with none holds "[]"
    // so the wire shape is always an array and no client has to tell an absent
    // field from an empty one. Never rendered: these are match terms only.
    std::string keywords = "[]";
    // What a numeric entry's value measures: "ms", "sec", "days" or "bytes".
    // Serialized as `unit` and omitted when absent, the same way `min_value` /
    // `max_value` / `options` are - a setting that measures nothing (a count of
    // workers, of retained runs) declares none, and "items" would be noise.
    //
    // The app renders it as the suffix inside the input, which is where a unit
    // is stated once; `bytes` additionally selects the human-readable byte
    // formatting for the value, the range hint and the default line,
    // so an entry added here needs no app-side key list.
    //
    // Declared after `updated_at` on purpose: the seeds aggregate-initialize
    // positionally up to that member, so every field added since is a trailing
    // defaulted one set through a wrapper in `seed_default_config`. The `{}` is
    // load-bearing for the same reason: without a default member initializer,
    // every one of those 53 positional seeds is a `-Wmissing-field-initializers`
    // warning, and the cure belongs on the field rather than at each site.
    // Redundant to the default constructor, not to that warning - hence the
    // suppression rather than the removal (#946 measured the removal).
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::optional<std::string> unit{};
    // The key of a boolean entry in the same category this one means nothing
    // without ("correlationIdHeader" names "correlationIdEnabled"). Serialized
    // as `dependsOn` and omitted when absent, `POST /config` never reads it (a
    // catalogue fact, not a value); the app renders the dependent nested under
    // its parent, disabled until the parent is true. `ConfigSeeder::
    // validate_dependencies` refuses a value naming an unknown key, a key in
    // another category, or a key that is not itself boolean.
    //
    // Declared after `unit` for the same reason `unit` is declared after
    // `updated_at`: every trailing field here is set through a wrapper, never
    // positionally, and the default member initializer keeps the 53 existing
    // positional seeds free of `-Wmissing-field-initializers`.
    // NOLINTNEXTLINE(readability-redundant-member-init)
    std::optional<std::string> depends_on{};

    // Every field, so `ConfigSeeder` can tell an entry whose metadata is
    // already current from one it has to rewrite.
    bool operator== (const ConfigEntry&) const = default;
};

/**
 * @brief Global variables - singleton storage for app-wide variables
 */
struct Globals {
    std::string id;        // Always "globals" - singleton
    std::string variables; // JSON - Global variables
    int64_t updated_at = 0;
};

/**
 * @brief Cached OAuth 2.0 token, keyed by config identity.
 *
 * cache_key derivation lives in vayu::http::oauth::cache_key and must stay
 * byte-identical with the app's computeOAuth2CacheKey.
 */
struct OAuthToken {
    std::string cache_key; // PK
    std::string access_token;
    std::string token_type;    // "Bearer" when the provider omits it
    std::string refresh_token; // "" = none
    std::string scope;
    int64_t expires_in = 0; // seconds; 0 = non-expiring
    int64_t created_at = 0; // ms epoch
};

/**
 * @brief A client certificate and the host it is presented to (#707).
 *
 * The registry row behind `vayu::http::ClientCertRule` - that struct is what
 * the transport policy carries onto the wire, this one is what SQLite holds.
 * They are separate because the http layer must not depend on the db layer to
 * apply a certificate, which is the same split `TransportPolicy` already has
 * from the config table.
 *
 * `cert_path` / `key_path` are *paths*: the key never enters the database.
 * `passphrase` is the exception and is stored plaintext, on the precedent every
 * stored auth credential already sets - see
 * docs/engine/db-schema/credentials-and-files.md, which discloses it.
 */
struct ClientCertificate {
    std::string id;   // PK, engine-assigned ("cert_...")
    std::string host; // lower-cased hostname, no scheme/port/path
    // NULL = this entry answers for the host on every port, which is a
    // different fact from "port 0" and is spelled as the absence it is - the
    // `result_bodies.stream_events` precedent. A new table needs no
    // ALTER-friendly default, so nothing pushes this towards a sentinel.
    std::optional<int> port;
    std::string cert_path;
    std::string key_path; // "" for a PKCS#12 entry, which carries its own key
    // What `cert_path` holds: `pem` or `p12` (#833). Stored rather than sniffed
    // per transfer - the applier runs on every handle of every load run, and a
    // format nothing recorded is one the Settings card cannot print. Held as
    // its wire spelling, like `requests.http_version`, so the column survives a
    // reorder of `vayu::http::ClientCertFormat`.
    std::string cert_format = "pem";
    std::string passphrase; // "" = the key has none; a PKCS#12 import password too
    int64_t created_at = 0;
    int64_t updated_at = 0;
    // When this entry was deleted, in Unix ms - NULL while it is live (#2973).
    // The `Environment::deleted_at` rule: one row, no cohort, and every read
    // filters it out, so a trashed entry is never presented to a host. Not
    // serialized - the trash is the one reader.
    std::optional<int64_t> deleted_at;
};
} // namespace db

} // namespace vayu
