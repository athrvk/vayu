#pragma once

/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @file mcp_reply_fixture.hpp
 * @brief The hand-built `mcp` requests and replies the reply reader's suites
 *        share (`mcp_reply_test.cpp`, `mcp_reply_response_test.cpp`): a
 *        `tools/call`, its result frame, and a reply in either shape.
 */

#include <string>
#include <utility>

#include "vayu/types.hpp"

namespace vayu::tests::mcp_reply {

inline constexpr const char* kToolsCall =
R"({"method":"tools/call","params":{"name":"execute_sql","arguments":{"region":"us-west1","query":"SELECT 1"}}})";

inline constexpr const char* kResultFrame =
R"({"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"42 rows"}],"isError":false}})";

inline Request mcp_request (const std::string& content = kToolsCall) {
    Request request;
    request.method       = HttpMethod::POST;
    request.url          = "http://127.0.0.1:1/mcp";
    request.body.mode    = BodyMode::Mcp;
    request.body.content = content;
    return request;
}

inline Response reply (int status, const std::string& content_type, std::string body) {
    Response response;
    response.status_code = status;
    if (!content_type.empty ()) {
        response.headers["content-type"] = content_type;
    }
    response.body      = std::move (body);
    response.body_size = response.body.size ();
    return response;
}

/// One `message` event carrying @p data.
inline std::string event (const std::string& data) {
    return "event: message\ndata: " + data + "\n\n";
}

/// A progress notification, which carries no `id` and is never the response.
inline const std::string& progress () {
    static const std::string note = event (
    R"({"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"p","progress":1}})");
    return note;
}

} // namespace vayu::tests::mcp_reply
