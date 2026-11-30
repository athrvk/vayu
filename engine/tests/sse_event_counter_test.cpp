/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @file sse_event_counter_test.cpp
 * @brief The load path's in-band error count (#4077): `SseEventCounter`
 *        judging each counted event, `StreamTally` reporting it, and the
 *        run's stream totals summing it.
 *
 * The centrepiece is `AgreesWithTheParserOnErrorEvents`: the counter's figure
 * is built from bytes it never assembles into events, so it is held to the
 * design path's reading of the same bytes (`SseParser`, then
 * `sse_event_is_error`) however the bytes are split into writes.
 */

#include <gtest/gtest.h>

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "optional_assert.hpp"
#include "vayu/core/constants.hpp"
#include "vayu/core/metrics_collector.hpp"
#include "vayu/http/sse_event_counter.hpp"
#include "vayu/http/sse_parser.hpp"
#include "vayu/http/sse_stream.hpp"
#include "vayu/http/stream_tally.hpp"
#include "vayu/types.hpp"

using vayu::http::SseEventCounter;

namespace {

/// An OpenAI-compatible stream's token chunk and its mid-stream failure.
constexpr std::string_view TOKEN = R"(data: {"choices":[{"delta":{"content":"Hel"}}]})"
                                   "\n\n";
constexpr std::string_view IN_BAND_ERROR =
R"(data: {"error":{"message":"overloaded","type":"server_error"}})"
"\n\n";

struct Reading {
    std::size_t events = 0;
    std::size_t errors = 0;
};

/// What the design path reads in @p body: its events, and those
/// `sse_event_is_error` marks.
Reading parsed (std::string_view body) {
    vayu::http::SseParser parser (vayu::core::constants::sse::MAX_EVENT_BYTES);
    auto events = parser.feed (body);
    for (auto& event : parser.finish ()) {
        events.push_back (std::move (event));
    }
    Reading out;
    out.events = events.size ();
    for (const auto& event : events) {
        if (vayu::http::sse_event_is_error (event)) {
            ++out.errors;
        }
    }
    return out;
}

/// What the counter reads in @p body fed in writes of at most @p write bytes.
Reading counted (std::string_view body, std::size_t write) {
    SseEventCounter counter;
    for (std::size_t at = 0; at < body.size (); at += write) {
        counter.feed (body.substr (at, write));
    }
    counter.finish ();
    return { counter.events (), counter.error_events () };
}

/// What the counter reads in @p body cut once, at @p split.
Reading counted_split (std::string_view body, std::size_t split) {
    SseEventCounter counter;
    counter.feed (body.substr (0, split));
    counter.feed (body.substr (split));
    counter.finish ();
    return { counter.events (), counter.error_events () };
}

/// One event carrying @p data on a single line.
std::string data_frame (std::string_view data) {
    return "data: " + std::string (data) + "\n\n";
}

std::string repeated (char c, std::size_t count) {
    return std::string (count, c);
}

vayu::Headers event_stream_headers () {
    vayu::Headers headers;
    headers["Content-Type"] = "text/event-stream";
    return headers;
}

/// @p chunks through a tally capped at @p max_events, then reported.
vayu::Response tallied (const std::vector<std::string_view>& chunks,
const vayu::Headers& headers,
int64_t max_events = 1000) {
    const auto started = vayu::http::StreamTally::Clock::now ();
    vayu::http::StreamTally tally;
    tally.start (vayu::StreamBounds{ 60000, max_events }, started);
    for (const auto chunk : chunks) {
        tally.feed (chunk, headers, started);
    }
    vayu::Response response;
    response.headers = headers;
    tally.report (response);
    return response;
}

} // namespace

// ---------------------------------------------------------------------------
// The contract: the counter's errors are the parser's
// ---------------------------------------------------------------------------

// Each body is fed whole, a byte at a time and cut at every offset, and must
// read as the parser reads it. Mutation checks: judge only frames that lie
// inside one write (drop the `carry_.append` in `end_frame`) and the split
// cases fail; drop the `"\n"` that `frame_parser` feeds past the first frame
// and the mid-stream BOM body counts an error the parser does not see.
TEST (SseEventCounterTest, AgreesWithTheParserOnErrorEvents) {
    const std::string BOM = "\xEF\xBB\xBF";
    const std::string token (TOKEN);
    const std::string error (IN_BAND_ERROR);
    const std::vector<std::string> bodies = {
        "",
        token + token,
        error,
        token + error + token,
        error + error,
        "event: error\ndata: upstream overloaded\n\n",
        "event:error\ndata: x\n\n",
        // Two spaces leave a name of " error", which is not one.
        "event:  error\ndata: x\n\n",
        "event: error\n\n",
        ": error\n\ndata: fine\n\n",
        data_frame (R"({"choices":[{"delta":{"content":"error"}}]})"),
        data_frame (R"({"code":"error"})"),
        data_frame (R"({"error":null})"),
        data_frame (R"({"error":false})"),
        data_frame (R"({"response":{"error":{}}})"),
        // The data lines join with `\n` into one object.
        "data: {\ndata: \"error\": 1}\n\n",
        "data: {\"error\":1}\r\n\r\n" + token,
        "data: {\"error\":1}\r\rdata: ok\r\r",
        // No terminating blank line: the close completes the frame.
        token + R"(data: {"error":"cut"})",
        "data: ok\n\nevent: error\ndata: cut",
        BOM + "event: error\ndata: x\n\n",
        // Past the first frame a BOM is bytes, so the field is not `event`.
        token + BOM + "event: error\ndata: x\n\n",
        // Fields in any order, and the last name wins.
        "data: x\nevent: error\n\n",
        "event: error\nevent: message\ndata: x\n\n",
    };

    for (const auto& body : bodies) {
        const auto expected = parsed (body);
        const auto whole    = counted (body, body.size () + 1);
        EXPECT_EQ (whole.events, expected.events) << ::testing::PrintToString (body);
        EXPECT_EQ (whole.errors, expected.errors) << ::testing::PrintToString (body);
        EXPECT_EQ (counted (body, 1).errors, expected.errors)
        << "a byte at a time: " << ::testing::PrintToString (body);
        for (std::size_t split = 0; split <= body.size (); ++split) {
            EXPECT_EQ (counted_split (body, split).errors, expected.errors)
            << "cut at " << split << ": " << ::testing::PrintToString (body);
        }
    }
}

// A frame past `CARRY_BYTES` is handed to a parser, which keeps the per-event
// cap: an error object cut by it is judged by its name only, as everywhere.
// Writes of libcurl's sizes and of one byte cross the hand-over at different
// offsets. Mutation check: drop the `spill_` branch in `end_frame` and every
// large error is lost.
TEST (SseEventCounterTest, AFrameLargerThanTheCarryIsJudgedWhole) {
    constexpr std::size_t MAX = vayu::core::constants::sse::MAX_EVENT_BYTES;
    static_assert (SseEventCounter::CARRY_BYTES < MAX);
    const std::string large_error = "data: {\"error\":\"" +
    repeated ('x', SseEventCounter::CARRY_BYTES * 2) + "\"}\n\n";
    const std::string cut_error = "data: {\"error\":\"" + repeated ('x', MAX) + "\"}\n\n";
    const std::string large_named =
    "event: error\ndata: " + repeated ('x', MAX + 100) + "\n\n";
    const std::string large_token = "data: {\"content\":\"" +
    repeated ('x', SseEventCounter::CARRY_BYTES * 2) + "\"}\n\n";
    const std::vector<std::string> bodies = {
        large_error,
        cut_error,
        large_named,
        large_token,
        std::string (TOKEN) + large_error + std::string (IN_BAND_ERROR),
        large_token + "event: error\ndata: x",
    };

    for (const auto& body : bodies) {
        const auto expected = parsed (body);
        for (const std::size_t write : { std::size_t{ 1 }, std::size_t{ 1448 },
             std::size_t{ 16384 }, body.size () }) {
            const auto read = counted (body, write);
            EXPECT_EQ (read.events, expected.events) << write << " byte writes";
            EXPECT_EQ (read.errors, expected.errors) << write << " byte writes";
        }
    }
    EXPECT_EQ (parsed (large_error).errors, 1u);
    EXPECT_EQ (parsed (cut_error).errors, 0u)
    << "a truncated object is no error";
    EXPECT_EQ (parsed (large_named).errors, 1u);
}

// The gate decides whether a frame is parsed at all, so it may pass a frame
// the rule then clears, and must never refuse one the rule marks. Mutation
// check: drop the `event: ` spelling from `sse_frame_may_hold_error` and the
// named error with a space is refused.
TEST (SseEventCounterTest, TheGatePassesEveryFrameTheRuleCouldMark) {
    using vayu::http::sse_frame_may_hold_error;
    EXPECT_TRUE (sse_frame_may_hold_error (IN_BAND_ERROR));
    EXPECT_TRUE (sse_frame_may_hold_error ("event: error\ndata: x\n\n"));
    EXPECT_TRUE (sse_frame_may_hold_error ("event:error\ndata: x\n\n"));
    EXPECT_TRUE (sse_frame_may_hold_error (data_frame (R"({"error":null})")))
    << "the rule clears it, after the parse";

    EXPECT_FALSE (sse_frame_may_hold_error (TOKEN));
    EXPECT_FALSE (sse_frame_may_hold_error (
    data_frame (R"({"choices":[{"delta":{"content":" error handling"}}]})")));
    EXPECT_FALSE (sse_frame_may_hold_error ("error"));
    EXPECT_FALSE (sse_frame_may_hold_error ("event: message\ndata: x\n\n"));
}

// ---------------------------------------------------------------------------
// StreamTally: what a completion reports
// ---------------------------------------------------------------------------

// The tally reports what its counter judged, across writes. Mutation check:
// skip the count in the tally (drop `stream_error_events` from
// `StreamTally::report`) and both readings are 0.
TEST (StreamTallyErrorTest, ReportsTheErrorEventsItsStreamCarried) {
    const auto response = tallied ({ TOKEN, IN_BAND_ERROR.substr (0, 12),
                                   IN_BAND_ERROR.substr (12), "event: error\ndata: x" },
    event_stream_headers ());

    ASSERT_HAS_VALUE (response.stream_events);
    EXPECT_EQ (*response.stream_events, 3u);
    EXPECT_EQ (response.stream_error_events, 2u);
}

// The write that reaches the event cap is judged whole, as it is counted
// whole: the cap ends the transfer after it, and its last event is still one
// of the stream's.
TEST (StreamTallyErrorTest, TheWriteThatReachesTheCapIsJudgedWhole) {
    const auto started = vayu::http::StreamTally::Clock::now ();
    const auto headers = event_stream_headers ();
    vayu::http::StreamTally tally;
    tally.start (vayu::StreamBounds{ 60000, 2 }, started);
    const std::string chunk = std::string (TOKEN) + std::string (IN_BAND_ERROR);

    EXPECT_TRUE (tally.feed (chunk, headers, started));
    tally.mark_cap_reached ();
    vayu::Response response;
    response.headers = headers;
    tally.report (response);

    ASSERT_HAS_VALUE (response.stream_events);
    EXPECT_EQ (*response.stream_events, 2u);
    EXPECT_EQ (response.stream_error_events, 1u);
    EXPECT_TRUE (response.stream_capped);
}

// A reply that did not announce a stream is no stream, so its error bytes
// are judged by nothing here: the status mix already counts it.
TEST (StreamTallyErrorTest, AReplyThatIsNotAStreamJudgesNothing) {
    vayu::Headers json_headers;
    json_headers["Content-Type"] = "application/json";
    const auto response          = tallied ({ IN_BAND_ERROR }, json_headers);

    EXPECT_FALSE (response.stream_events.has_value ());
    EXPECT_EQ (response.stream_error_events, 0u);
}

// ---------------------------------------------------------------------------
// The run's stream totals and its report section
// ---------------------------------------------------------------------------

namespace {
std::unique_ptr<vayu::core::MetricsCollector> stream_collector () {
    vayu::core::MetricsCollectorConfig config;
    config.expected_requests = 100;
    config.stream_metrics    = true;
    return std::make_unique<vayu::core::MetricsCollector> ("test_run", config);
}
} // namespace

// Error events sum across completions, and a stream with several counts once
// among the errored. Mutation check: bump `stream_errored_` by the events
// rather than by one and `errored_streams` reads 4.
TEST (StreamErrorTotalsTest, SumErrorEventsAndCountTheStreamsThatCarriedOne) {
    auto collector = stream_collector ();
    collector->record_stream_completion ({ .events = 10, .error_events = 3 });
    collector->record_stream_completion ({ .events = 10 });
    collector->record_stream_completion ({ .events = 2, .error_events = 1 });

    const auto totals = collector->stream_totals ();
    ASSERT_HAS_VALUE (totals);
    EXPECT_EQ (totals->completions, 3u);
    EXPECT_EQ (totals->error_events, 4u);
    EXPECT_EQ (totals->errored_streams, 2u);
}

// Absent, never zeros: a run whose streams carried no error has neither
// member. Mutation check: write both whatever `errored_streams` holds and
// the clean half fails.
TEST (StreamErrorTotalsTest, TheSummaryCarriesErrorsOnlyWhenAStreamHadOne) {
    auto collector = stream_collector ();
    collector->record_stream_completion ({ .events = 3 });
    const auto clean = collector->stream_totals ();
    ASSERT_HAS_VALUE (clean);
    const auto without = vayu::core::build_stream_summary_payload (*clean, 1.0);
    EXPECT_FALSE (without.contains ("erroredStreams")) << without.dump ();
    EXPECT_FALSE (without.contains ("errorEvents")) << without.dump ();

    collector->record_stream_completion ({ .events = 3, .error_events = 2 });
    const auto errored = collector->stream_totals ();
    ASSERT_HAS_VALUE (errored);
    const auto with = vayu::core::build_stream_summary_payload (*errored, 1.0);
    EXPECT_EQ (with.value ("erroredStreams", size_t{ 0 }), 1u) << with.dump ();
    EXPECT_EQ (with.value ("errorEvents", size_t{ 0 }), 2u) << with.dump ();
}

// Both run modes read a response through `stream_completion_of`. Mutation
// check: drop `error_events` from it and the completion reads 0.
TEST (StreamErrorTotalsTest, TheCompletionCarriesTheResponsesErrorEvents) {
    vayu::Response streamed;
    streamed.stream_events       = 5;
    streamed.stream_error_events = 2;
    const auto completion        = vayu::core::stream_completion_of (streamed);
    ASSERT_HAS_VALUE (completion);
    EXPECT_EQ (completion->error_events, 2u);
}
