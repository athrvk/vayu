/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

#include "vayu/http/sse_event_counter.hpp"

#include <algorithm>
#include <cstddef>
#include <string_view>
#include <vector>

#include "vayu/core/constants.hpp"
#include "vayu/http/sse_stream.hpp"

namespace vayu::http {

namespace {

std::size_t count_errors (const std::vector<SseEvent>& events) {
    return static_cast<std::size_t> (std::ranges::count_if (events, sse_event_is_error));
}

} // namespace

void SseEventCounter::feed (std::string_view chunk) {
    std::size_t frame_start = 0;
    frames_.feed (chunk, [&] (std::size_t frame_end, bool dispatched) {
        end_frame (chunk.substr (frame_start, frame_end - frame_start), dispatched);
        frame_start = frame_end;
    });
    hold (chunk.substr (frame_start));
}

void SseEventCounter::finish () {
    const std::size_t before = frames_.events ();
    frames_.finish ();
    if (frames_.events () > before) {
        if (spill_) {
            error_events_ += count_errors (spill_->finish ());
        } else {
            judge_whole (carry_);
        }
    }
    carry_.clear ();
    spill_.reset ();
}

void SseEventCounter::end_frame (std::string_view tail, bool dispatched) {
    if (dispatched) {
        if (spill_) {
            error_events_ += count_errors (spill_->feed (tail));
        } else if (carry_.empty ()) {
            judge_whole (tail);
        } else {
            carry_.append (tail);
            judge_whole (carry_);
        }
    }
    carry_.clear ();
    spill_.reset ();
    first_frame_ = false;
}

void SseEventCounter::hold (std::string_view head) {
    if (head.empty ()) {
        return;
    }
    if (spill_) {
        // No frame ends inside `head`, so the parser dispatches nothing here.
        spill_->feed (head);
        return;
    }
    if (carry_.size () + head.size () <= CARRY_BYTES) {
        carry_.append (head);
        return;
    }
    spill_.emplace (frame_parser ());
    spill_->feed (carry_);
    spill_->feed (head);
    carry_.clear ();
}

void SseEventCounter::judge_whole (std::string_view frame) {
    if (!sse_frame_may_hold_error (frame)) {
        return;
    }
    SseParser parser = frame_parser ();
    error_events_ += count_errors (parser.feed (frame));
    error_events_ += count_errors (parser.finish ());
}

SseParser SseEventCounter::frame_parser () const {
    SseParser parser (vayu::core::constants::sse::MAX_EVENT_BYTES);
    if (!first_frame_) {
        // An empty line dispatches nothing and ends the stream's start, so a
        // BOM is read as the bytes it is past the first frame.
        parser.feed ("\n");
    }
    return parser;
}

} // namespace vayu::http
