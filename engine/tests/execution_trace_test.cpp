// Copyright (c) 2026 Atharva Kusumbia
// Licensed under AGPL-3.0; see LICENSE in the engine directory.
//
// The stored design-run trace is a contract: restore-response.ts rebuilds a
// request tab's response pane from it after a restart, so whatever
// build_result_trace omits, the restored Timing tab silently loses. That is
// exactly what happened with wireMs/queueWaitMs (never stored) and zero-valued
// phases (stored only when > 0) - the live Timing tab showed Wire and Queue,
// the restored one didn't.
//
// These tests pin the fixed contract two ways: every timing key is stored,
// including zeros, and - the invariant that keeps the two writers from
// drifting again - the stored key set matches what serialize(Response) puts
// on the live /execute wire, key for key.
//
// Covers vayu::http::routes::build_result_trace (the trace builder) in
// isolation, not the POST /execute route handler - the suite has no
// in-process HTTP route tests (see run_route_test.cpp).

#include "vayu/types.hpp"
#include "vayu/utils/json.hpp"
#include <gtest/gtest.h>
#include <nlohmann/json.hpp>

#include <array>
#include <string>
#include <string_view>

namespace vayu::http::routes {
// Declared in execution.cpp.
nlohmann::json build_result_trace (const vayu::Request& request,
const vayu::Response& response);
nlohmann::json build_script_result_node (const vayu::ScriptResult& pre_script_result,
const vayu::ScriptResult& post_script_result,
size_t max_trace_body_bytes);
std::string script_failure_text (const vayu::ScriptResult& result, std::string_view phase);
} // namespace vayu::http::routes

namespace {

using vayu::http::routes::build_result_trace;

// The scripts node at the default `maxTraceBodyBytes`, for the cases that
// are not about the bound.
nlohmann::json script_node (const vayu::ScriptResult& pre,
const vayu::ScriptResult& post,
size_t max_trace_body_bytes = vayu::core::constants::json::MAX_TRACE_BODY_BYTES) {
    return vayu::http::routes::build_script_result_node (pre, post, max_trace_body_bytes);
}

vayu::ScriptResult script_with (std::vector<vayu::TestResult> tests) {
    vayu::ScriptResult result;
    result.tests = std::move (tests);
    return result;
}

vayu::TestResult passing (std::string name) {
    vayu::TestResult test;
    test.name   = std::move (name);
    test.passed = true;
    return test;
}

vayu::TestResult failing (std::string name, std::string message) {
    vayu::TestResult test;
    test.name          = std::move (name);
    test.passed        = false;
    test.error_message = std::move (message);
    return test;
}

vayu::Request make_request () {
    vayu::Request request;
    request.method            = vayu::HttpMethod::GET;
    request.url               = "http://127.0.0.1/health";
    request.headers["accept"] = "application/json";
    return request;
}

// A keep-alive reuse over plain HTTP: dns/connect/tls all legitimately 0.
vayu::Response make_response () {
    vayu::Response response;
    response.status_code          = 200;
    response.status_text          = "OK";
    response.body                 = R"({"ok":true})";
    response.headers["server"]    = "mock";
    response.timing.total_ms      = 12.5;
    response.timing.wire_ms       = 12.1;
    response.timing.queue_wait_ms = 0.4;
    response.timing.dns_ms        = 0.0;
    response.timing.connect_ms    = 0.0;
    response.timing.tls_ms        = 0.0;
    response.timing.first_byte_ms = 11.0;
    response.timing.download_ms   = 1.1;
    return response;
}

TEST (ExecutionTrace, StoresAllTimingKeysIncludingZeroPhases) {
    auto trace = build_result_trace (make_request (), make_response ());

    // Zero does not mean omitted: a reused plain-HTTP connection stores
    // dns/connect/tls as 0, exactly as the live response reports them.
    EXPECT_DOUBLE_EQ (trace["totalMs"], 12.5);
    EXPECT_DOUBLE_EQ (trace["wireMs"], 12.1);
    EXPECT_DOUBLE_EQ (trace["queueWaitMs"], 0.4);
    EXPECT_DOUBLE_EQ (trace["dnsMs"], 0.0);
    EXPECT_DOUBLE_EQ (trace["connectMs"], 0.0);
    EXPECT_DOUBLE_EQ (trace["tlsMs"], 0.0);
    EXPECT_DOUBLE_EQ (trace["firstByteMs"], 11.0);
    EXPECT_DOUBLE_EQ (trace["downloadMs"], 1.1);
}

TEST (ExecutionTrace, StoredTimingKeysMatchTheLiveWireKeys) {
    // The invariant behind "restored shows what live showed": every timing
    // key the live /execute response carries is also persisted. Add a ninth
    // field to serialize(Response) without storing it and this fails.
    auto response = make_response ();
    auto trace    = build_result_trace (make_request (), response);
    auto live     = vayu::json::serialize (response)["timing"];

    ASSERT_FALSE (live.empty ());
    for (const auto& [key, value] : live.items ()) {
        EXPECT_TRUE (trace.contains (key)) << "live timing key not stored: " << key;
        EXPECT_DOUBLE_EQ (trace[key].get<double> (), value.get<double> ())
        << "stored value diverges from live for: " << key;
    }
}

TEST (ExecutionTrace, SuccessNestsTheExchange) {
    auto trace = build_result_trace (make_request (), make_response ());

    EXPECT_EQ (trace["request"]["method"], "GET");
    EXPECT_EQ (trace["request"]["url"], "http://127.0.0.1/health");
    EXPECT_EQ (trace["response"]["body"], R"({"ok":true})");
    EXPECT_FALSE (trace.contains ("error_type"));
}

// The negotiated protocol is part of the stored contract too:
// restore-response.ts has nothing to show for a historical run's Protocol field
// without it. Stored under trace["response"], the same nesting as headers/body.
TEST (ExecutionTrace, ResponseCarriesNegotiatedHttpVersion) {
    auto response         = make_response ();
    response.http_version = "HTTP/2";

    auto trace = build_result_trace (make_request (), response);

    ASSERT_TRUE (trace.contains ("response"));
    EXPECT_EQ (trace["response"]["httpVersion"], "HTTP/2");
}

// Matches serialize(Response)'s convention (json.cpp): stored, not omitted,
// even when nothing was negotiated - so a reader can't confuse "empty" with
// "this key doesn't exist on a stored trace".
TEST (ExecutionTrace, EmptyHttpVersionStoredNotOmitted) {
    auto response = make_response (); // http_version defaults to ""

    auto trace = build_result_trace (make_request (), response);

    ASSERT_TRUE (trace["response"].contains ("httpVersion"));
    EXPECT_EQ (trace["response"]["httpVersion"], "");
}

// The lossless header list is stored with the folded map (issue #2460), so
// History shows a send the way the live pane did.
TEST (ExecutionTrace, ResponseCarriesHeaderLinesInWireOrder) {
    auto response         = make_response ();
    response.header_lines = { { "Set-Cookie", "a=1" }, { "X-Dup", "first" },
        { "Set-Cookie", "b=2" } };

    auto trace = build_result_trace (make_request (), response);

    ASSERT_TRUE (trace["response"].contains ("headerLines"));
    const auto& lines = trace["response"]["headerLines"];
    ASSERT_EQ (lines.size (), 3U);
    EXPECT_EQ (lines[0]["name"], "Set-Cookie");
    EXPECT_EQ (lines[1]["value"], "first");
    EXPECT_EQ (lines[2]["value"], "b=2");
}

// Written only when non-empty, on the `bodyCapped` rule below: a load sample
// and every row stored before the field hold the folded map alone, and absent
// is what says so.
TEST (ExecutionTrace, AResponseWithNoHeaderLinesStoresNoHeaderLinesKey) {
    auto trace = build_result_trace (make_request (), make_response ());

    EXPECT_FALSE (trace["response"].contains ("headerLines"));
}

// The followed redirect hops are stored with the final response (issue #2461),
// so History shows the cookie a redirect set the way the live pane did.
TEST (ExecutionTrace, ResponseCarriesTheRedirectHops) {
    auto response          = make_response ();
    response.redirect_hops = { { 302, "Found", { { "Set-Cookie", "hop=1" } },
    "https://a.test/login", "https://a.test/login", true } };

    auto trace = build_result_trace (make_request (), response);

    ASSERT_TRUE (trace["response"].contains ("redirects"));
    const auto& hops = trace["response"]["redirects"];
    ASSERT_EQ (hops.size (), 1U);
    EXPECT_EQ (hops[0]["status"], 302);
    EXPECT_EQ (hops[0]["statusText"], "Found");
    EXPECT_EQ (hops[0]["headerLines"][0]["value"], "hop=1");
    ASSERT_TRUE (hops[0].contains ("url"));
    ASSERT_TRUE (hops[0].contains ("schemeDowngrade"));
    EXPECT_EQ (hops[0]["url"], "https://a.test/login");
    EXPECT_TRUE (hops[0]["schemeDowngrade"].get<bool> ());
}

// The trace stores the hop's marked form, as its own request `url` reads a
// withheld credential (#3707): the blank copy is the script's. Mutation check:
// have `serialize_redirects` write `hop.url` and the trace reads
// `client_secret=`.
TEST (ExecutionTrace, ARedirectHopUrlReadsTheMarkerNotTheScriptsBlank) {
    auto response = make_response ();
    response.redirect_hops = { { 302, "Found", {}, "https://a.test/cb?client_secret=&page=2",
    "https://a.test/cb?client_secret=<redacted>&page=2", false } };

    auto trace = build_result_trace (make_request (), response);

    ASSERT_EQ (trace["response"]["redirects"].size (), 1U);
    EXPECT_EQ (trace["response"]["redirects"][0]["url"],
    "https://a.test/cb?client_secret=<redacted>&page=2");
}

// Written only when non-empty, on the `headerLines` rule above: absent is what
// a send that followed nothing, and every row stored before the field, say.
TEST (ExecutionTrace, AResponseThatFollowedNoRedirectStoresNoRedirectsKey) {
    auto trace = build_result_trace (make_request (), make_response ());

    EXPECT_FALSE (trace["response"].contains ("redirects"));
}

// The read cap travels with the exchange (issue #1157), so History says about
// a response what the live pane said: this body is a prefix, and re-sending
// under the same setting reads the same prefix. Stored under
// trace["response"], beside the body it describes.
TEST (ExecutionTrace, ResponseCarriesTheReadCapFlagWhenTheBodyWasCut) {
    auto response           = make_response ();
    response.body_truncated = true;

    auto trace = build_result_trace (make_request (), response);

    ASSERT_TRUE (trace["response"].contains ("bodyCapped"));
    EXPECT_TRUE (trace["response"]["bodyCapped"].get<bool> ());
}

// Written only when true, unlike the live body's always-present key: absent is
// what every row stored before this field means, and it means the same thing -
// nothing was cut. A reader that treats absent as false is right about both.
TEST (ExecutionTrace, AnUncutResponseStoresNoReadCapFlag) {
    auto trace = build_result_trace (make_request (), make_response ());

    EXPECT_FALSE (trace["response"].contains ("bodyCapped"));
}

// What a transfer the target never answered leaves on the response: the
// timing and raw request a driver fills, and no status line, header or body.
vayu::Response make_unanswered_response (vayu::ErrorCode code, std::string message) {
    auto response        = make_response ();
    response.status_code = 0;
    response.status_text = "";
    response.headers.clear ();
    response.body.clear ();
    response.error_code    = code;
    response.error_message = std::move (message);
    return response;
}

// The held length in bytes, on every response node (#3423): a reader cannot
// recount it from `body`, because a JSON string's length is not its UTF-8
// size ("caf\xC3\xA9" is four characters and five bytes). Mutation check: drop
// `bodyBytes` from `response_trace_node` and the key is missing.
TEST (ExecutionTrace, AnUncutResponseStoresItsByteCount) {
    auto response      = make_response ();
    response.body      = "caf\xC3\xA9";
    response.body_size = response.body.size ();

    auto trace = build_result_trace (make_request (), response);

    ASSERT_TRUE (trace["response"].contains ("bodyBytes")) << trace.dump ();
    EXPECT_EQ (trace["response"]["bodyBytes"].get<size_t> (), 5u);
}

// A stream's wire count (#3238) is what it delivered, which the held body
// cannot say, so it replaces the held length. Mutation check: write the held
// length after the stream's count and this reads 13.
TEST (ExecutionTrace, AStreamsWireCountWinsOverTheHeldLength) {
    auto response              = make_response ();
    response.body_size         = 13;
    response.stream_body_bytes = 5000;

    auto trace = build_result_trace (make_request (), response);

    EXPECT_EQ (trace["response"]["bodyBytes"].get<size_t> (), 5000u);
}

// A send that failed after the server's header block arrived (an undecodable
// body, a timeout mid-body, a redirect limit) is reported at status 0 by every
// driver, and keeps what the server sent beside the error (#3423), as the live
// answer does: the restored pane would otherwise read "No headers in
// response". Mutation check: write the response node only when
// `!response.has_error ()` and the node is missing.
TEST (ExecutionTrace, AFailureAfterTheHeadersKeepsThemBesideTheError) {
    auto response        = make_response ();
    response.status_code = 0;
    response.status_text = "";
    response.body.clear ();
    response.http_version = "HTTP/1.1";
    response.header_lines = { { "Content-Encoding", "gzip" }, { "server", "mock" } };
    response.headers = { { "content-encoding", "gzip" }, { "server", "mock" } };
    response.error_code    = vayu::ErrorCode::BadContentEncoding;
    response.error_message = "Unrecognized content encoding type";

    auto trace = build_result_trace (make_request (), response);

    ASSERT_TRUE (trace.contains ("response")) << trace.dump ();
    EXPECT_EQ (trace["response"]["headers"]["content-encoding"], "gzip");
    EXPECT_EQ (trace["response"]["headerLines"][1]["value"], "mock");
    EXPECT_EQ (trace["response"]["httpVersion"], "HTTP/1.1");
    EXPECT_EQ (trace["error_type"], to_string (vayu::ErrorCode::BadContentEncoding));
    EXPECT_EQ (trace["error_message"], "Unrecognized content encoding type");
}

// The same rule for a failure that names a status, which no driver reports
// today: the headers are what decide, not the code.
TEST (ExecutionTrace, AFailureAfterTheAnswerKeepsTheResponseBesideTheError) {
    auto response          = make_response ();
    response.http_version  = "HTTP/1.1";
    response.header_lines  = { { "server", "mock" } };
    response.error_code    = vayu::ErrorCode::BadContentEncoding;
    response.error_message = "bad gzip";

    auto trace = build_result_trace (make_request (), response);

    ASSERT_TRUE (trace.contains ("response")) << trace.dump ();
    EXPECT_EQ (trace["response"]["headers"]["server"], "mock");
    EXPECT_EQ (trace["response"]["headerLines"][0]["value"], "mock");
    EXPECT_EQ (trace["response"]["httpVersion"], "HTTP/1.1");
    EXPECT_EQ (trace["error_type"], to_string (vayu::ErrorCode::BadContentEncoding));
    EXPECT_EQ (trace["error_message"], "bad gzip");
}

// ============================================================================
// rawRequest - the wire message, stored (issue #348)
//
// The live raw-request view reads the transfer's own outbound frame; the
// restored one used to rebuild the string from the composed header map. Those
// two disagree the moment the cookie jar attaches anything, because libcurl
// adds `Cookie` itself and the composed map never sees it - so the same
// exchange showed a session right after a send and none after a reload.
// ============================================================================

// A response as `Client::send` leaves it: the wire frame carries the jar's
// cookie and libcurl's own `Accept`, neither of which is in `request.headers`.
vayu::Response make_response_with_wire_request () {
    auto response        = make_response ();
    response.raw_request = "GET /health HTTP/1.1\r\n"
                           "Host: 127.0.0.1\r\n"
                           "accept: application/json\r\n"
                           "Cookie: session=abc123\r\n"
                           "\r\n";
    return response;
}

TEST (ExecutionTrace, StoresTheWireRequestBesideTheComposedHeaders) {
    auto trace =
    build_result_trace (make_request (), make_response_with_wire_request ());

    ASSERT_TRUE (trace["request"].contains ("rawRequest"));
    EXPECT_NE (trace["request"]["rawRequest"].get<std::string> ().find (
               "Cookie: session=abc123"),
    std::string::npos);

    // The composed map is unchanged - it is neither the wire nor the sent
    // record, and the three are deliberately different views
    // (docs/engine/api-reference/execute.md).
    EXPECT_FALSE (trace["request"]["headers"].contains ("Cookie"));
}

// The sent record, stored beside the composed map (issue #664). Before it, the
// restored response pane rebuilt its "headers sent" disclosure from the
// composed map and so disagreed with the live pane about the same exchange:
// the live one reads `Response::request_headers`, which is what
// `build_request_header_list` appended.
vayu::Request make_multipart_request () {
    vayu::Request request;
    request.method = vayu::HttpMethod::POST;
    request.url    = "http://127.0.0.1/upload";
    // Composed, but not sent: libcurl writes the multipart Content-Type itself
    // with the boundary. X-Blank is a blank row, sent empty since #3220.
    request.headers["Content-Type"] = "multipart/form-data";
    request.headers["X-Blank"]      = "";
    request.headers["accept"]       = "application/json";
    return request;
}

// What build_request_header_list would have recorded for that request: the
// survivors, plus the two the engine derives at send time.
vayu::Response make_response_with_sent_headers () {
    auto response                      = make_response ();
    response.request_headers["accept"] = "application/json";
    response.request_headers["Content-Type"] =
    "multipart/form-data; boundary=------abc123";
    response.request_headers["User-Agent"] = "vayu/0.17.0";
    return response;
}

TEST (ExecutionTrace, StoresTheSentHeadersBesideTheComposedMap) {
    auto trace = build_result_trace (
    make_multipart_request (), make_response_with_sent_headers ());

    ASSERT_TRUE (trace["request"].contains ("sentHeaders"));
    const auto& sent = trace["request"]["sentHeaders"];

    // The two the composed map structurally cannot answer for.
    EXPECT_EQ (sent["User-Agent"], "vayu/0.17.0");
    EXPECT_EQ (sent["Content-Type"], "multipart/form-data; boundary=------abc123");
    // The record is the hand-built response's, which names no X-Blank.
    EXPECT_FALSE (sent.contains ("X-Blank"));

    // And the composed map is still stored, unchanged: design-run-seed.ts
    // reseeds a request tab from it, and seeding it from the sent record would
    // write the engine's derived headers back as if a person had typed them.
    EXPECT_EQ (trace["request"]["headers"]["X-Blank"], "");
    EXPECT_EQ (trace["request"]["headers"]["Content-Type"], "multipart/form-data");
}

// Omitted, not stored empty - for the reason the rawRequest omission has: the
// reader prefers this key when present, so an empty object would suppress the
// composed-map fallback that is the right answer both for a step that sent
// nothing and for every row written before the field. A load run's deferred
// replay is the same shape: it records no sent headers at all.
TEST (ExecutionTrace, OmitsSentHeadersWhenNothingWasRecorded) {
    auto trace = build_result_trace (make_multipart_request (), make_response ());

    EXPECT_FALSE (trace["request"].contains ("sentHeaders"));
}

// A step that sent nothing (`pm.execution.skipRequest()`) hands this a default
// Response. Omitted, not stored empty: the reader prefers this key when it is
// present, so "" would suppress the fallback synthesis that is the right answer
// there - and it is what every row written before #348 relies on.
TEST (ExecutionTrace, OmitsRawRequestWhenNothingWasSent) {
    auto trace = build_result_trace (make_request (), make_response ());

    EXPECT_FALSE (trace["request"].contains ("rawRequest"));
}

// Which parameter and headers `apply_auth` wrote (#1835): the URL and the
// composed map cannot say, and a reader that masks credentials needs the names.
TEST (ExecutionTrace, RecordsTheAuthWrittenQueryParamAndHeaders) {
    auto request                = make_request ();
    request.url                 = "http://127.0.0.1/health?api%20key=s3cret";
    request.auth_query_param    = "api key";
    request.secret_header_names = { "X-Api-Key", "X-Other" };

    auto trace = build_result_trace (request, make_response ());

    EXPECT_EQ (trace["request"]["authQueryParam"], "api key");
    EXPECT_EQ (trace["request"]["authHeaders"],
    (nlohmann::json::array ({ "X-Api-Key", "X-Other" })));
}

// Omitted, never stored empty: a reader tells "auth wrote nothing" from "auth
// wrote this" by the key, and every row stored before the field has neither.
TEST (ExecutionTrace, OmitsTheAuthProvenanceWhenAuthWroteNone) {
    auto trace = build_result_trace (make_request (), make_response ());

    EXPECT_FALSE (trace["request"].contains ("authQueryParam"));
    EXPECT_FALSE (trace["request"].contains ("authHeaders"));
}

// The two keys are independent: a header-placed key says nothing about a query.
TEST (ExecutionTrace, RecordsOnlyTheAuthKindThatWasWritten) {
    auto request                = make_request ();
    request.secret_header_names = { "X-Api-Key" };
    auto trace = build_result_trace (request, make_response ());
    EXPECT_TRUE (trace["request"].contains ("authHeaders"));
    EXPECT_FALSE (trace["request"].contains ("authQueryParam"));

    auto query_only             = make_request ();
    query_only.auth_query_param = "token";
    trace = build_result_trace (query_only, make_response ());
    EXPECT_TRUE (trace["request"].contains ("authQueryParam"));
    EXPECT_FALSE (trace["request"].contains ("authHeaders"));
}

// A transfer that failed before sending has no frame to read, but `Client::send`
// synthesizes one from the composed request - so an unreachable host still
// stores the request it attempted, on the branch that writes no response node.
TEST (ExecutionTrace, FailedTransferStillStoresItsSynthesizedRequest) {
    auto response =
    make_unanswered_response (vayu::ErrorCode::ConnectionFailed, "connection refused");
    response.raw_request = make_response_with_wire_request ().raw_request;

    auto trace = build_result_trace (make_request (), response);

    ASSERT_FALSE (trace.contains ("response"));
    ASSERT_TRUE (trace["request"].contains ("rawRequest"));
    EXPECT_NE (
    trace["request"]["rawRequest"].get<std::string> ().find ("GET /health"),
    std::string::npos);
}

// A failure that received no header block is no answer from the target, and
// stores the error with no response node.
TEST (ExecutionTrace, FailureStoresErrorInsteadOfResponse) {
    const auto response =
    make_unanswered_response (vayu::ErrorCode::ConnectionFailed, "connection refused");

    auto trace = build_result_trace (make_request (), response);

    EXPECT_FALSE (trace.contains ("response"));
    EXPECT_EQ (trace["error_type"], to_string (vayu::ErrorCode::ConnectionFailed));
    EXPECT_EQ (trace["error_message"], "connection refused");
    // Timing still stored - a timeout's partial phases are diagnostics.
    EXPECT_TRUE (trace.contains ("firstByteMs"));
}

// The client certificate the exchange presented (issue #707). Beyond the
// live-equals-stored invariant (`StoredFieldMatchesTheLiveWireKey` below), it
// survives a *failed* transfer, because a handshake refused by the server is
// the exchange where "which certificate did we send" is the whole question -
// and that one stores no `response` node at all.
TEST (ExecutionTrace, StoresTheClientCertificateOnAFailedExchangeToo) {
    auto response =
    make_unanswered_response (vayu::ErrorCode::SslError, "handshake failure");
    response.client_certificate = "api.example.com";

    auto trace = build_result_trace (make_request (), response);

    EXPECT_FALSE (trace.contains ("response"));
    EXPECT_EQ (trace["clientCertificate"], "api.example.com");
}

// Omitted rather than stored empty, unlike the always-present live key: every
// row written before the registry existed would otherwise be indistinguishable
// from one that matched nothing, and the two are the same fact.
TEST (ExecutionTrace, OmitsTheClientCertificateWhenNoneWasUsed) {
    auto trace = build_result_trace (make_request (), make_response ());

    EXPECT_FALSE (trace.contains ("clientCertificate"));
    EXPECT_EQ (vayu::json::serialize (make_response ())["clientCertificate"], "");
}

// The engine's warnings (issue #3307) are top level, like the certificate, so
// a failed exchange (no `response` node) still says what the engine did.
TEST (ExecutionTrace, StoresWarningsInOrderOnAFailedExchangeToo) {
    auto response = make_unanswered_response (vayu::ErrorCode::Timeout, "timed out");
    response.warnings = { { "first_code", "first message" },
        { "second_code", "second message" } };

    auto trace = build_result_trace (make_request (), response);

    EXPECT_FALSE (trace.contains ("response"));
    ASSERT_TRUE (trace.contains ("warnings")) << trace.dump ();
    EXPECT_EQ (trace["warnings"],
    (nlohmann::json::array ({ { { "code", "first_code" }, { "message", "first message" } },
    { { "code", "second_code" }, { "message", "second message" } } })));
}

// Omitted rather than stored empty, unlike the always-present live array: a row
// written before the field and a clean exchange are the same fact.
TEST (ExecutionTrace, OmitsWarningsWhenThereAreNone) {
    auto trace = build_result_trace (make_request (), make_response ());

    EXPECT_FALSE (trace.contains ("warnings"));
    const auto live = vayu::json::serialize (make_response ());
    ASSERT_TRUE (live.contains ("warnings"));
    EXPECT_TRUE (live["warnings"].is_array ());
    EXPECT_TRUE (live["warnings"].empty ());
}

// ============================================================================
// Stored equals live, field by field
//
// The invariant the timing test above holds for every timing key, held here
// for each other field the live /execute wire and the stored trace both carry:
// whatever serialize(Response) puts on the wire is what the trace stores, so
// the live and restored views of the same exchange cannot drift apart again.
// ============================================================================

vayu::Response make_response_with_http_version () {
    auto response         = make_response ();
    response.http_version = "HTTP/1.1";
    return response;
}

vayu::Response make_response_with_client_certificate () {
    auto response               = make_response ();
    response.client_certificate = "api.example.com:8443";
    return response;
}

vayu::Response make_response_with_body_size () {
    auto response      = make_response ();
    response.body_size = response.body.size ();
    return response;
}

vayu::Response make_response_with_warnings () {
    auto response     = make_response ();
    response.warnings = { { "first_code", "first message" },
        { "second_code", "second message" } };
    return response;
}

struct StoredEqualsLiveCase {
    const char* name;
    vayu::Request (*request_of) ();
    /// Sets the field under test; the rest is `make_response`'s exchange.
    vayu::Response (*response_of) ();
    /// JSON pointers into the stored trace and into serialize(Response).
    const char* trace_path;
    const char* live_path;
};

constexpr auto STORED_EQUALS_LIVE_CASES = std::to_array<StoredEqualsLiveCase> ({
{ "HttpVersion", make_request, make_response_with_http_version, "/response/httpVersion", "/httpVersion" },
{ "SentHeaders", make_multipart_request, make_response_with_sent_headers,
"/request/sentHeaders", "/requestHeaders" },
{ "RawRequest", make_request, make_response_with_wire_request, "/request/rawRequest", "/rawRequest" },
{ "ClientCertificate", make_request, make_response_with_client_certificate,
"/clientCertificate", "/clientCertificate" },
{ "Warnings", make_request, make_response_with_warnings, "/warnings", "/warnings" },
{ "BodyBytes", make_request, make_response_with_body_size, "/response/bodyBytes", "/bodySize" },
});

class ExecutionTraceStoredEqualsLive
: public ::testing::TestWithParam<StoredEqualsLiveCase> {};

TEST_P (ExecutionTraceStoredEqualsLive, StoredFieldMatchesTheLiveWireKey) {
    const auto& c       = GetParam ();
    const auto response = c.response_of ();

    const auto trace = build_result_trace (c.request_of (), response);
    const auto live  = vayu::json::serialize (response);

    const nlohmann::json::json_pointer trace_path (c.trace_path);
    const nlohmann::json::json_pointer live_path (c.live_path);
    ASSERT_TRUE (live.contains (live_path)) << "live key missing: " << c.live_path;
    ASSERT_TRUE (trace.contains (trace_path)) << "stored key missing: " << c.trace_path;
    // The case sets the field, so an equality between two empty values would
    // prove nothing about the writers agreeing.
    ASSERT_FALSE (live[live_path].is_null () || live[live_path].empty () ||
    live[live_path] == nlohmann::json::object ())
    << "the case left " << c.live_path << " empty";
    EXPECT_EQ (trace[trace_path], live[live_path]);
}

INSTANTIATE_TEST_SUITE_P (ExecutionTrace,
ExecutionTraceStoredEqualsLive,
::testing::ValuesIn (STORED_EQUALS_LIVE_CASES),
[] (const ::testing::TestParamInfo<StoredEqualsLiveCase>& info) {
    return std::string (info.param.name);
});

// ============================================================================
// The `scripts` node's assertion list (issue #810)
// ============================================================================
//
// `pm.test` is bound in both script phases and has always recorded in both, and
// a failing pre-request assertion fails its scenario step through
// `describe_failed_tests`. The node listed the post-request script's assertions
// alone, so that step was failed by an assertion no surface could name - and on
// a design send a pre-request assertion was reported nowhere at all.

TEST (ScriptResultNode, ListsBothScriptsAssertionsInExecutionOrder) {
    const auto node =
    script_node (script_with ({ passing ("token was issued") }),
    script_with ({ failing ("status is 200", "expected 500 to equal 200") }));

    ASSERT_TRUE (node.contains ("testResults")) << node.dump ();
    const auto& tests = node["testResults"];
    ASSERT_EQ (tests.size (), 2u) << tests.dump ();

    // Pre first: the list reads as the run happened, which is the only ordering
    // a reader can check the phases against.
    EXPECT_EQ (tests[0]["name"], "token was issued");
    EXPECT_EQ (tests[0]["source"], "pre");
    EXPECT_TRUE (tests[0]["passed"].get<bool> ());
    EXPECT_FALSE (tests[0].contains ("error"));

    EXPECT_EQ (tests[1]["name"], "status is 200");
    EXPECT_EQ (tests[1]["source"], "test");
    EXPECT_FALSE (tests[1]["passed"].get<bool> ());
    EXPECT_EQ (tests[1]["error"], "expected 500 to equal 200");
}

// The spellings are `consoleLogs`', deliberately: one pair of scripts, one pair
// of names, and the app reads both through the same union.
TEST (ScriptResultNode, NamesTheScriptTheWayConsoleLinesDo) {
    vayu::ScriptResult pre;
    pre.tests.push_back (passing ("fixture is present"));
    pre.console_output.push_back ({ vayu::ConsoleLevel::Log, "checking the fixture" });

    const auto node = script_node (pre, script_with ({ passing ("ok") }));

    EXPECT_EQ (node["testResults"][0]["source"], node["consoleLogs"][0]["source"]);
    EXPECT_EQ (node["testResults"][1]["source"], "test");
}

// A post-request-only list is what every stored trace and every older engine
// carries, so it keeps meaning exactly what it did - with the phase now said
// rather than assumed.
TEST (ScriptResultNode, APostRequestOnlyListIsUnchangedApartFromTheSource) {
    const auto node =
    script_node (vayu::ScriptResult{}, script_with ({ passing ("status is 200") }));

    ASSERT_EQ (node["testResults"].size (), 1u);
    EXPECT_EQ (node["testResults"][0]["name"], "status is 200");
    EXPECT_EQ (node["testResults"][0]["source"], "test");
}

// An element's result is `"element"` whichever phase's list holds it, and a
// `pm.test` beside it keeps its phase, so a consumer lists each kind once
// (#4028).
TEST (ScriptResultNode, NamesAnElementsResultElementAndAScriptsItsPhase) {
    auto element_assertion =
    failing ("Status code is one of [500]", "expected status one of [500], got 200");
    element_assertion.element = true;
    auto element_in_pre       = passing ("extract id");
    element_in_pre.element    = true;

    const auto node =
    script_node (script_with ({ element_in_pre, passing ("pre test") }),
    script_with ({ element_assertion, passing ("post test") }));

    const auto& tests = node["testResults"];
    ASSERT_EQ (tests.size (), 4u) << tests.dump ();
    EXPECT_EQ (tests[0]["source"], "element");
    EXPECT_EQ (tests[1]["source"], "pre");
    EXPECT_EQ (tests[2]["source"], "element");
    EXPECT_EQ (tests[2]["error"], "expected status one of [500], got 200");
    EXPECT_EQ (tests[3]["source"], "test");
}

// Absent, not empty: the pane reads an absent list as "no results", and an
// empty one would put a Tests tab's worth of nothing on every scriptless send.
TEST (ScriptResultNode, OmitsTheListWhenNeitherScriptAsserted) {
    const auto node = script_node (vayu::ScriptResult{}, vayu::ScriptResult{});

    EXPECT_FALSE (node.contains ("testResults")) << node.dump ();
}

// ============================================================================
// The level each result came from (issue #2522)
// ============================================================================

TEST (ScriptResultNode, NamesTheLevelOfEachTestAndConsoleLine) {
    auto collection_test = failing ("collection must fail", "expected 1 to equal 2");
    collection_test.scope   = "collection";
    auto request_test       = passing ("request passes");
    request_test.scope      = "request";
    vayu::ScriptResult post = script_with ({ collection_test, request_test });
    post.console_output.push_back ({ vayu::ConsoleLevel::Warn, "from the folder", "folder" });

    const auto node = script_node (vayu::ScriptResult{}, post);

    EXPECT_EQ (node["testResults"][0]["scope"], "collection");
    EXPECT_EQ (node["testResults"][1]["scope"], "request");
    // `level` stays the console method; the script's level is `scope`.
    EXPECT_EQ (node["consoleLogs"][0]["level"], "warn");
    EXPECT_EQ (node["consoleLogs"][0]["scope"], "folder");
}

// A result no fold stamped - every trace stored before the field - keeps the
// shape it had, which readers take as the request's own.
TEST (ScriptResultNode, OmitsTheScopeWhereNoneWasStamped) {
    vayu::ScriptResult pre = script_with ({ passing ("unstamped") });
    pre.console_output.push_back ({ vayu::ConsoleLevel::Log, "unstamped" });

    const auto node = script_node (pre, vayu::ScriptResult{});

    EXPECT_FALSE (node["testResults"][0].contains ("scope")) << node.dump ();
    EXPECT_FALSE (node["consoleLogs"][0].contains ("scope")) << node.dump ();
}

TEST (ScriptResultNode, AnInheritedLevelsErrorNamesTheLevel) {
    vayu::ScriptResult pre;
    pre.success       = false;
    pre.error_message = "ReferenceError: postman is not defined";
    pre.error_scope   = "collection";
    vayu::ScriptResult post;
    post.success       = false;
    post.error_message = "boom";
    post.error_scope   = "folder";

    const auto node = script_node (pre, post);

    EXPECT_EQ (node["preScriptError"], "Collection pre-request script failed - ReferenceError: postman is not defined");
    EXPECT_EQ (node["postScriptError"], "Folder test script failed - boom");
}

// ============================================================================
// The scripts' `pm.sendRequest` records (issue #3633)
// ============================================================================

/// A record naming @p url, with @p body as its response body.
nlohmann::json record_of (const std::string& url, const std::string& body = "") {
    nlohmann::json record{ { "request", { { "method", "GET" }, { "url", url } } },
        { "status", 200 } };
    if (!body.empty ()) {
        record["response"] = { { "body", body }, { "bodyBytes", body.size () } };
    }
    return record;
}

/// The summary line of the call to @p url, linked to record @p index.
vayu::ConsoleEntry line_for (const std::string& url, std::size_t index) {
    vayu::ConsoleEntry line{ vayu::ConsoleLevel::Info, "pm.sendRequest GET " + url };
    line.script_request = index;
    return line;
}

// One ordered list, pre before test, each record naming its phase, and every
// line's index pointing at its own call. Mutation check: drop the test phase's
// rebase in `build_script_result_node` and the post line points at a pre call.
TEST (ScriptResultNode, ListsBothPhasesScriptRequestsAndEachLineIndexesItsOwn) {
    vayu::ScriptResult pre;
    pre.script_requests = { record_of ("pre-0"), record_of ("pre-1") };
    pre.console_output  = { line_for ("pre-0", 0),
        { vayu::ConsoleLevel::Log, "between" }, line_for ("pre-1", 1) };
    vayu::ScriptResult post;
    post.script_requests = { record_of ("test-0") };
    post.console_output  = { line_for ("test-0", 0) };

    const auto node = script_node (pre, post);

    ASSERT_TRUE (node.contains ("scriptRequests")) << node.dump ();
    const auto& records = node["scriptRequests"];
    ASSERT_EQ (records.size (), 3u) << records.dump ();
    EXPECT_EQ (records[0]["source"], "pre");
    EXPECT_EQ (records[1]["source"], "pre");
    EXPECT_EQ (records[2]["source"], "test");
    EXPECT_EQ (records[2]["request"]["url"], "test-0");

    std::size_t linked = 0;
    for (const auto& line : node["consoleLogs"]) {
        if (!line.contains ("scriptRequest")) {
            continue;
        }
        ++linked;
        const auto& record = records.at (line["scriptRequest"].get<std::size_t> ());
        EXPECT_EQ ("pm.sendRequest GET " + record["request"]["url"].get<std::string> (),
        line["message"].get<std::string> ())
        << line.dump ();
        EXPECT_EQ (record["source"], line["source"]);
    }
    EXPECT_EQ (linked, 3u) << node["consoleLogs"].dump ();
}

// Absent, not empty, on the same rule as the other keys.
TEST (ScriptResultNode, OmitsScriptRequestsWhenNoScriptSentOne) {
    const auto node =
    script_node (script_with ({ passing ("ok") }), vayu::ScriptResult{});

    EXPECT_FALSE (node.contains ("scriptRequests")) << node.dump ();
}

// Both phases' bodies share one `maxTraceBodyBytes`, so a send's script
// requests add at most what its own response may. Mutation check: cap each
// phase's records alone and the test phase's body keeps all 80 bytes.
TEST (ScriptResultNode, ScriptRequestBodiesShareOneBudgetAcrossBothPhases) {
    vayu::ScriptResult pre;
    pre.script_requests = { record_of ("pre-0", std::string (80, 'p')) };
    vayu::ScriptResult post;
    post.script_requests = { record_of ("test-0", std::string (80, 't')) };

    const auto node = script_node (pre, post, /*max_trace_body_bytes=*/100);

    const auto& records = node["scriptRequests"];
    ASSERT_EQ (records.size (), 2u) << node.dump ();
    EXPECT_EQ (records[0]["response"]["body"].get<std::string> ().size (), 80u);
    EXPECT_FALSE (records[0]["response"].contains ("bodyTruncated"));
    EXPECT_EQ (records[1]["response"]["body"], std::string (20, 't'));
    EXPECT_TRUE (records[1]["response"].value ("bodyTruncated", false));
    EXPECT_EQ (records[1]["response"].value ("bodyBytes", std::size_t{ 0 }), 80u);
}

// The request's own script's error is stored exactly as it always was.
TEST (ScriptResultNode, TheRequestsOwnErrorIsTheBareMessage) {
    vayu::ScriptResult pre;
    pre.success       = false;
    pre.error_message = "x";
    pre.error_scope   = "request";

    const auto node = script_node (pre, vayu::ScriptResult{});

    EXPECT_EQ (node["preScriptError"], "x");
    EXPECT_EQ (vayu::http::routes::script_failure_text (pre, "pre-request"),
    "Pre-request script failed - x");
}

} // namespace
