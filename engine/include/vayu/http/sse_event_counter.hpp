#pragma once

/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @brief A load stream's events, and how many of them were in-band errors
 *        (#4077).
 *
 * `SseFrameCounter` counts; this judges each event it counts by
 * `sse_event_is_error`, the one definition of an error event (#3996). That
 * rule reads an event's name and data, which the counter never assembles, so
 * the judgement is paid only where it can come out true:
 *
 * - The bytes of the frame still open when a chunk ends are carried into one
 *   buffer whose capacity is reused, so a frame split across writes is judged
 *   whole. A frame inside one chunk is judged where it lies, with no copy.
 * - A finished event is parsed (`SseParser`, then `sse_event_is_error`) only
 *   when `sse_frame_may_hold_error` passes its bytes. A stream with no error
 *   bytes parses nothing and allocates nothing past the buffer's growth.
 * - A frame that outgrows `CARRY_BYTES` is handed to a parser for its
 *   remaining bytes, which bounds what it holds by
 *   `constants::sse::MAX_EVENT_BYTES`, as a design stream's default does: an
 *   event cut there is judged by its name, as a truncated one is everywhere.
 *
 * The frame bytes a parse reads start after the blank line that ended the
 * frame before, so only the stream's first frame may open with a BOM the
 * parser drops; every later one is parsed as a continuation of the stream.
 *
 * Not thread-safe: one counter belongs to one transfer.
 */

#include <cstddef>
#include <optional>
#include <string>
#include <string_view>

#include "vayu/http/sse_frame_counter.hpp"
#include "vayu/http/sse_parser.hpp"

namespace vayu::http {

class SseEventCounter {
    public:
    /// The open frame's bytes kept between writes before a parser takes the
    /// frame over. A token frame is a few hundred bytes; this is one full
    /// libcurl write (`CURL_MAX_WRITE_SIZE`).
    static constexpr std::size_t CARRY_BYTES = std::size_t{ 16 } * 1024;

    /// Consume @p chunk, counting and judging every event it completed.
    void feed (std::string_view chunk);

    /// Count and judge the unterminated frame a closed stream left behind,
    /// as `SseFrameCounter::finish` counts it.
    void finish ();

    /// Events completed so far; exact after `finish ()`.
    [[nodiscard]] std::size_t events () const {
        return frames_.events ();
    }

    /// The events among `events ()` that `sse_event_is_error` marks.
    [[nodiscard]] std::size_t error_events () const {
        return error_events_;
    }

    private:
    /// Judge the frame that ended at @p tail, its last bytes in this chunk,
    /// when it was an event; then start the next frame.
    void end_frame (std::string_view tail, bool dispatched);
    /// Keep @p head, the open frame's bytes this chunk ended in.
    void hold (std::string_view head);
    /// Add the error events a fresh parser reads in @p frame, a whole frame.
    void judge_whole (std::string_view frame);
    /// A parser positioned where the frame being read starts.
    [[nodiscard]] SseParser frame_parser () const;

    SseFrameCounter frames_;
    /// The open frame's bytes from earlier chunks; empty while `spill_` holds
    /// the frame.
    std::string carry_;
    /// The open frame, once it outgrew `CARRY_BYTES`.
    std::optional<SseParser> spill_;
    /// True until the first frame ended: only that frame may open the stream.
    bool first_frame_         = true;
    std::size_t error_events_ = 0;
};

} // namespace vayu::http
