# ============================================================================
# The engine test suite
# ============================================================================
#
# **Why the source list lives here and not in `engine/CMakeLists.txt`** (#970).
# Nothing about the build needs the split - a single file compiled the suite
# for the whole of its life. The sanitizer workflow needs it.
# `.github/workflows/sanitizers.yml` triggers a five-leg ASan/TSan matrix on
# `engine/CMakeLists.txt`, correctly, because the `vayu_sanitizers` interface
# target is defined there; while this list sat in that same file, adding one
# `*_test.cpp` was a change to the trigger path and ran all five legs (~70 min
# on the slowest) over machinery the diff could not touch. Dropping the file
# from the trigger instead would cost the machinery its pre-merge proof, which
# is the trade the wrong way round: the file is in the path list *for* the
# machinery, and the test list was its tenant. So the tenant moved.
#
# Paths are relative to this directory, which is why the non-test sources this
# target compiles are spelled `../src/...`. Anything that must name the engine
# root - the fixture directory the tests read at runtime, and the paths the
# guards print - uses `${PROJECT_SOURCE_DIR}`.
#
# `VAYU_BUILD_TESTS` is checked by the parent before it adds this directory, so
# there is no second guard here.

# Keep this list in byte order (`LC_ALL=C sort`), so two changes that add
# different files do not edit the same line.
add_executable(vayu_tests
    ../src/http/managed_listener.cpp
    ../src/http/mock_activity.cpp
    ../src/http/request_log.cpp
    ../src/http/routes/changes.cpp
    ../src/http/routes/client_certificates.cpp
    ../src/http/routes/collections.cpp
    ../src/http/routes/compose.cpp
    ../src/http/routes/config.cpp
    ../src/http/routes/cookies.cpp
    ../src/http/routes/diagnostics.cpp
    ../src/http/routes/elements.cpp
    ../src/http/routes/environments.cpp
    ../src/http/routes/events.cpp
    ../src/http/routes/examples.cpp
    ../src/http/routes/execution.cpp
    ../src/http/routes/file_grants.cpp
    ../src/http/routes/file_roots.cpp
    ../src/http/routes/globals.cpp
    ../src/http/routes/health.cpp
    ../src/http/routes/import.cpp
    ../src/http/routes/import_mcp.cpp
    ../src/http/routes/inbox.cpp
    ../src/http/routes/metrics.cpp
    ../src/http/routes/mock_issuer.cpp
    ../src/http/routes/mock_server.cpp
    ../src/http/routes/oauth.cpp
    ../src/http/routes/oauth_authorize.cpp
    ../src/http/routes/postman_export.cpp
    ../src/http/routes/reorder.cpp
    ../src/http/routes/requests.cpp
    ../src/http/routes/run_export.cpp
    ../src/http/routes/runs.cpp
    ../src/http/routes/script_types.cpp
    ../src/http/routes/scripting.cpp
    ../src/http/routes/spec_bind.cpp
    ../src/http/routes/spec_describe.cpp
    ../src/http/routes/spec_diff.cpp
    ../src/http/routes/spec_export.cpp
    ../src/http/routes/spec_match.cpp
    ../src/http/routes/spec_sync.cpp
    ../src/http/routes/specs.cpp
    ../src/http/routes/trash.cpp
    ../src/http/routes/workspace.cpp
    # The daemon's own Server, so its shutdown ordering is testable rather
    # than only reachable by running the daemon (#646). It registers every
    # route group, which is why health.cpp joins the list here too.
    ../src/http/server.cpp
    argument_rules_test.cpp
    ascii_case_test.cpp
    assert_snapshot_pages_load_test.cpp
    assert_snapshot_pages_test.cpp
    auth_header_precedence_test.cpp
    auth_refresh_test.cpp
    auth_resolver_test.cpp
    bounds_primitives_test.cpp
    capacity_controller_test.cpp
    change_feed_test.cpp
    character_cast_test.cpp
    client_certificates_test.cpp
    collections_route_test.cpp
    compression_wire_test.cpp
    config_route_test.cpp
    config_seed_test.cpp
    config_snapshot_test.cpp
    connection_replay_test.cpp
    cookie_jar_test.cpp
    curl_transfer_test.cpp
    curl_utils_test.cpp
    db_concurrency_test.cpp
    db_layout_test.cpp
    db_migration_repair_test.cpp
    db_migration_test.cpp
    db_migration_versions_test.cpp
    db_recovery_test.cpp
    db_run_retention_test.cpp
    db_run_summary_test.cpp
    db_test.cpp
    debug_redact_test.cpp
    default_headers_test.cpp
    deferred_composition_test.cpp
    design_read_cap_test.cpp
    diagnostics_route_test.cpp
    dns_cache_test.cpp
    element_body_bound_test.cpp
    element_kinds_test.cpp
    elements_controllers_test.cpp
    elements_registry_test.cpp
    elements_setup_teardown_test.cpp
    elements_timers_test.cpp
    encoding_test.cpp
    entity_tag_test.cpp
    error_shape_route_test.cpp
    event_loop_test.cpp
    examples_route_test.cpp
    execute_auth_provenance_test.cpp
    execute_binary_body_test.cpp
    execute_disconnect_test.cpp
    execute_elements_validation_test.cpp
    execute_globals_test.cpp
    execute_result_handle_test.cpp
    execute_transport_failure_test.cpp
    execution_http_version_test.cpp
    execution_timeout_test.cpp
    execution_trace_test.cpp
    file_body_test.cpp
    file_grants_route_test.cpp
    file_lock_test.cpp
    form_body_test.cpp
    globals_route_test.cpp
    graphql_body_test.cpp
    header_min_max_scan_test.cpp
    health_route_test.cpp
    high_resolution_timer_test.cpp
    histogram_ceiling_test.cpp
    http_client_test.cpp
    http_version_support_test.cpp
    http_version_test.cpp
    httplib_resolver_test.cpp
    id_test.cpp
    idn_host_test.cpp
    if_match_route_test.cpp
    implied_content_type_test.cpp
    import_apply_route_test.cpp
    import_mcp_apply_route_test.cpp
    import_mcp_diff_test.cpp
    import_mcp_test.cpp
    import_parse_insomnia_test.cpp
    import_parse_openapi_test.cpp
    import_parse_postman_body_test.cpp
    import_parse_postman_test.cpp
    import_parse_test.cpp
    import_route_test.cpp
    inbox_test.cpp
    inline_collection_scope_test.cpp
    invariant_test.cpp
    jmeter_import_test.cpp
    json_depth_test.cpp
    json_test.cpp
    jsonrpc_body_test.cpp
    jwt_test.cpp
    list_page_test.cpp
    listener_registry_test.cpp
    live_metrics_route_test.cpp
    load_data_test.cpp
    load_failure_dedup_test.cpp
    load_identity_test.cpp
    load_pacing_test.cpp
    load_script_scopes_test.cpp
    load_strategy_capacity_test.cpp
    load_strategy_elements_test.cpp
    load_strategy_pacing_test.cpp
    load_strategy_test.cpp
    load_stream_events_test.cpp
    load_template_scopes_test.cpp
    log_category_scan_test.cpp
    log_record_schema_test.cpp
    logger_test.cpp
    loopback_guard_test.cpp
    main.cpp
    managed_listener_test.cpp
    mcp_body_test.cpp
    mcp_fixture_server_test.cpp
    mcp_list_pages_test.cpp
    mcp_reply_response_test.cpp
    mcp_reply_test.cpp
    metric_record_test.cpp
    metrics_collector_test.cpp
    metrics_helper_test.cpp
    mock_activity_test.cpp
    mock_issuer_test.cpp
    mock_server_routes_test.cpp
    monitor_test.cpp
    mutual_tls_test.cpp
    numeric_flag_test.cpp
    oauth_authorize_test.cpp
    oauth_client_test.cpp
    oauth_discovery_test.cpp
    oauth_route_test.cpp
    openapi_document_test.cpp
    openapi_drafts_test.cpp
    openapi_export_test.cpp
    operation_match_test.cpp
    optional_assert_test.cpp
    ordered_json_parse_test.cpp
    path_variables_test.cpp
    per_host_limit_test.cpp
    pkce_test.cpp
    platform_test.cpp
    postman_export_route_test.cpp
    postman_export_test.cpp
    query_encoding_test.cpp
    redirect_credentials_test.cpp
    redirect_policy_test.cpp
    reentrant_test.cpp
    refill_deficit_test.cpp
    reorder_route_test.cpp
    request_body_depth_test.cpp
    request_body_parse_scan_test.cpp
    request_builder_test.cpp
    request_composer_test.cpp
    request_log_test.cpp
    requests_route_test.cpp
    reservoir_test.cpp
    residual_token_test.cpp
    resource_write_route_method_source_test.cpp
    resource_write_route_test.cpp
    response_capture_test.cpp
    retry_after_backoff_test.cpp
    run_config_validation_test.cpp
    run_export_budget_figures_test.cpp
    run_export_formats_test.cpp
    run_export_html_test.cpp
    run_export_markdown_test.cpp
    run_export_schema_test.cpp
    run_export_test.cpp
    run_manager_live_frames_test.cpp
    run_manager_load_clock_test.cpp
    run_manager_summary_test.cpp
    run_manager_test.cpp
    run_origin_test.cpp
    run_phase_test.cpp
    run_result_summary_test.cpp
    run_retention_release_test.cpp
    run_route_test.cpp
    run_row_seed_test.cpp
    run_script_stop_test.cpp
    run_shutdown_test.cpp
    run_status_transition_test.cpp
    run_stop_test.cpp
    runs_route_report_sections_test.cpp
    runs_route_report_summary_test.cpp
    runs_route_report_test.cpp
    runs_route_rows_test.cpp
    runs_route_test.cpp
    runs_route_write_test.cpp
    sample_capture_test.cpp
    scenario_data_test.cpp
    scenario_load_breakdown_test.cpp
    scenario_load_rows_test.cpp
    scenario_load_test.cpp
    scenario_load_variables_test.cpp
    scenario_plan_test.cpp
    scenario_plan_tokens_test.cpp
    scenario_runner_data_test.cpp
    scenario_runner_events_test.cpp
    scenario_runner_flow_test.cpp
    scenario_runner_test.cpp
    schema_sampler_test.cpp
    schema_validation_test.cpp
    script_api_scan_test.cpp
    script_assertion_error_test.cpp
    script_chai_conformance_test.cpp
    script_completions_test.cpp
    script_compose_test.cpp
    script_config_test.cpp
    script_engine_async_test.cpp
    script_engine_encoding_test.cpp
    script_engine_execution_test.cpp
    script_engine_expect_chai_test.cpp
    script_engine_expect_test.cpp
    script_engine_legacy_test.cpp
    script_engine_request_test.cpp
    script_engine_require_assertions_test.cpp
    script_engine_require_test.cpp
    script_engine_response_test.cpp
    script_engine_test.cpp
    script_engine_variables_test.cpp
    script_error_log_test.cpp
    script_expect_message_test.cpp
    script_info_test.cpp
    script_json_schema_conformance_test.cpp
    script_levels_test.cpp
    script_parse_position_test.cpp
    script_request_auth_test.cpp
    script_request_body_test.cpp
    script_request_methods_test.cpp
    script_request_url_test.cpp
    script_response_assertions_test.cpp
    script_response_redirects_test.cpp
    script_send_request_cap_test.cpp
    script_send_request_test.cpp
    script_sent_headers_test.cpp
    script_types_test.cpp
    script_variables_test.cpp
    send_log_test.cpp
    send_with_row_test.cpp
    sent_headers_wire_test.cpp
    server_bind_test.cpp
    server_gate_test.cpp
    set_cookie_test.cpp
    shutdown_signal_test.cpp
    spec_bind_route_test.cpp
    spec_coverage_test.cpp
    spec_describe_route_test.cpp
    spec_diff_route_test.cpp
    spec_diff_test.cpp
    spec_export_route_test.cpp
    spec_match_route_test.cpp
    spec_sync_route_test.cpp
    specs_route_test.cpp
    sse_event_counter_test.cpp
    sse_frame_counter_test.cpp
    sse_load_stream_test.cpp
    sse_parser_test.cpp
    sse_stream_execute_body_test.cpp
    sse_stream_execute_test.cpp
    sse_stream_relay_test.cpp
    sse_stream_test.cpp
    stats_route_test.cpp
    status_seconds_test.cpp
    stop_signal_test.cpp
    storage_error_test.cpp
    stored_request_timeout_test.cpp
    svg_chart_test.cpp
    target_policy_test.cpp
    threshold_eval_test.cpp
    tls_verification_test.cpp
    trailing_window_test.cpp
    transient_execute_test.cpp
    transport_policy_test.cpp
    trash_listing_cost_test.cpp
    trash_test.cpp
    tree_order_test.cpp
    url_encoding_test.cpp
    url_parts_test.cpp
    url_scheme_test.cpp
    user_error_wording_scan_test.cpp
    vayu_extensions_test.cpp
    vendor_js_manifest_test.cpp
    version_isolation_test.cpp
    worker_count_test.cpp
    workspace_backup_test.cpp
    xml_body_test.cpp
)

# The binary stays at the top of the build tree, beside `vayu-engine` and
# `vayu-cli`, which is where it was for the whole of its life before this list
# became a subdirectory. `add_subdirectory` would otherwise land it in
# `build-*/tests/`, and this move was about which pull requests trigger the
# sanitizer matrix - relocating a build output is not part of it. The relocation
# would not have been quiet, either: `sanitizers.yml` probes
# `build-asan/vayu_tests` and `build-tsan/vayu_tests` to smoke-load the binary
# before running ctest, and answers a miss with "no vayu_tests binary under
# build-asan/ or build-tsan/" - a five-leg red matrix describing a path, not a
# defect. Every preset is single-config Ninja, so this is one directory.
set_target_properties(vayu_tests PROPERTIES
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}"
)

# A *_test.cpp that is on disk but absent from the list above is compiled
# into nothing and reports nothing - no output, no failure, just a suite
# count that quietly never included it. response_capture_test.cpp sat that
# way for ~140 commits and its 16 tests never ran once (#668). This is the
# "assert you scanned something non-empty" rule applied to the build: the
# glob is a *check* against the explicit list, never a substitute for it,
# so nothing about how the target is built becomes order-dependent or
# invisible in the diff. CONFIGURE_DEPENDS re-runs the glob when the
# directory changes, so the failure lands on whoever adds the file rather
# than on whoever notices years later.
file(GLOB vayu_test_files_on_disk CONFIGURE_DEPENDS
    "${CMAKE_CURRENT_SOURCE_DIR}/*_test.cpp")
if(NOT vayu_test_files_on_disk)
    message(FATAL_ERROR
        "Test registration guard found no *_test.cpp under "
        "${CMAKE_CURRENT_SOURCE_DIR} - the guard is scanning the "
        "wrong place and would pass no matter what is missing.")
endif()
get_target_property(vayu_registered_test_sources vayu_tests SOURCES)
set(vayu_registered_test_paths "")
foreach(source IN LISTS vayu_registered_test_sources)
    if(NOT IS_ABSOLUTE "${source}")
        set(source "${CMAKE_CURRENT_SOURCE_DIR}/${source}")
    endif()
    list(APPEND vayu_registered_test_paths "${source}")
endforeach()
set(vayu_unregistered_tests "")
foreach(test_file IN LISTS vayu_test_files_on_disk)
    if(NOT test_file IN_LIST vayu_registered_test_paths)
        file(RELATIVE_PATH relative_test_file "${PROJECT_SOURCE_DIR}" "${test_file}")
        list(APPEND vayu_unregistered_tests "${relative_test_file}")
    endif()
endforeach()
if(vayu_unregistered_tests)
    string(REPLACE ";" "\n  " vayu_unregistered_tests "${vayu_unregistered_tests}")
    message(FATAL_ERROR
        "These test files exist but are not in add_executable(vayu_tests ...), "
        "so none of their tests would run:\n  ${vayu_unregistered_tests}\n"
        "Add them to the source list in engine/tests/CMakeLists.txt.")
endif()

# The cross-language conformance fixture lives in the source tree and is
# read at test runtime by path (the app's vitest suite reads the same file),
# so the tests need to know where the sources are regardless of the build
# or ctest working directory.
target_compile_definitions(vayu_tests PRIVATE
    VAYU_ENGINE_SOURCE_DIR="${PROJECT_SOURCE_DIR}"
)

target_link_libraries(vayu_tests PRIVATE
    vayu_core
    # gtest_main already carries gtest; naming both made Apple's linker
    # report "ignoring duplicate libraries: libgtest.a" on every macOS build.
    GTest::gtest_main
    httplib::httplib
    vayu_warnings
    vayu_sanitizers
)
if(NOT MSVC)
    target_precompile_headers(vayu_tests PRIVATE <nlohmann/json.hpp>)
endif()

# The tests run scripts on the main thread, whose 1 MiB default reserve is
# below what QuickJS's soft stack check needs once /Od and ASan frames apply
# (the ajv and tv4 tests overflowed it, #2684). 8 MiB is what quickjs-ng links
# its own executables with. It is address space reserved, committed lazily.
if(MSVC)
    target_link_options(vayu_tests PRIVATE /STACK:8388608)
endif()

# The test binary needs the manifest for two reasons: any test that opens a
# TLS connection would otherwise run without ALPN, and `WindowsOsVersionShim`
# in http_version_support_test.cpp asserts on *this* process's view of the OS
# version - which is only meaningful if this process is manifested the same
# way vayu-engine is.
vayu_embed_windows_manifest(vayu_tests)

# The suite is discovered in two halves so the tests that open a scratch
# `Database` can carry a CTest RESOURCE_LOCK the rest does not (#805
# phase 5). CTest never runs two tests holding the same lock at once, so no
# two database tests overlap while everything else runs `-j` beside them.
#
# Only Windows takes the lock. `ctest -j` is *correct* on every platform
# already - each test process owns a private scratch directory, see
# `tests/temp_database.hpp` - and what differs is the price of concurrent
# SQLite commits. On Windows a plain `-j4` measured ~37 min against a ~6 min
# serial run (#808), which is the cost this lock removes; the same `-j4`
# cuts ubuntu from 3-5 min to 1m15s, so locking the group there would only
# slow down a platform that has no such problem.
#
# The list is a performance statement, not a correctness one. A database
# suite missing from it still passes - it just contends - and a suite listed
# here that opens no database only gives up its own concurrency. So the
# guards below check the two things that can be checked exactly and cheaply
# (a name matching no test at all, and a database-using file no name here
# represents) rather than parsing C++ for what constructs a `Database`.
#
# The list was derived by tracing: every suite run alone under `strace` that
# opened a `*.db` file, which agreed with a source read everywhere but one
# false positive. Re-derive it the same way rather than by eye.
#
# **Why it is a list and not "every suite in a file that includes
# `temp_database.hpp`"** (#3852). Measured on linux-dev, 7,993 tests, the
# lock forced on as Windows runs it, ctest -j8, best of two: the list as it
# stands (137 suites, 2,754 tests, 636s of the 1,186s serial run) finished in
# 613s; the derived set (371 suites, 4,044 tests, 816s) in 788s, 29% longer.
# The 234 extra suites are pure-logic or timer- and socket-bound tests that
# share a file with database ones, and on Windows each would queue behind the
# lock for nothing - two of them, `ElementsTimersLoadTest` and `SseConsumer`,
# are 62s of the 179s added. The strace derivation above is what separates
# them, so the list stays and so do both guards.
set(vayu_scratch_database_suites
    AssertSnapshotPagesLoadTest
    AuthRefreshTuningTest
    AuthResolverOAuth2Test
    ChangeFeedDatabaseTest
    ChangeFeedRouteTest
    ClientCertificateDbTest
    CollectMetrics
    BinaryBodyLoadRun
    ColumnTextFixture
    CollectionsRouteTest
    ConfigRouteTest
    ConfigSeedTest
    ScriptConfigDbTest
    ScriptConfigExecuteTest
    ConfigSnapshotExecuteTest
    ConnectionReplayRunTest
    ExecuteAuthProvenanceTest
    ExecuteBinaryBodyTest
    ExecuteElementsValidation
    ExecuteGlobalsTest
    ExecuteTransportFailureTest
    ExecuteDisconnectTest
    McpReplyLoadTally
    McpReplyRunTest
    McpReplyStreamTest
    SendLogRouteTest
    ExecuteResultHandleTest
    ExecuteByteRowTest
    CustomCaVerificationTest
    DatabaseConcurrencyTest
    DefaultHeaderConfigTest
    DatabaseTest
    DbRecoveryTest
    DeferredCompositionTest
    InlineCollectionScopeTest
    TargetPolicyRouteTest
    FileRootsRouteTest
    FileGrantsRouteTest
    DeleteRunTest
    ElementsControllersTest
    ElementsControllersLoadTest
    ElementsRouteTest
    ElementsTimersRunnerTest
    ErrorShapeRouteTest
    ExamplesRouteTest
    GlobalsRouteTest
    HealthRouteTest
    IfMatchRouteTest
    IfMatchServerTest
    ImportApplyRouteTest
    ImportMcpApplyRouteTest
    ImportMcpApplyTest
    ImportMcpDiffTest
    ImportParseRoute
    InboxListenerTest
    InboxStorageTest
    LiveMetricsRouteTest
    LoadDataTest
    LoadIdentityTest
    ScenarioIdentityTest
    LoadReplayEventsTest
    LoadInlineEventsTest
    LoadScriptScopesTest
    LoadTemplateScopesRunTest
    LoadFailureDedupTest
    LoadClock
    LoadDrain
    LoadRunTimeoutTest
    LoadRunToTerminalTest
    LoadStream
    LoadStrategyTest
    MetricsCollectorFlushTest
    MidRunRefreshTest
    MockCollectionTrashTest
    MockIssuerTest
    MockServerTest
    MonitorLimitsTest
    MonitorRunTest
    MutualTlsTest
    OAuthAuthorizeTest
    OAuthClientTest
    OAuthDiscoveryTest
    OAuthRouteTest
    PerHostLimitRunTest
    PersistIntoUnsavedGlobalsTest
    PersistScriptVariablesTest
    PlanAuthRefreshTest
    PlanScenarioAuthRefreshTest
    PostmanExportRouteTest
    RecordDesignResultTest
    RelayTest
    RemoteOAuthDiscoveryTest
    ReorderRouteTest
    RequestBodyDepthRouteTest
    RequestComposerTest
    RequestsRouteTest
    ResourceWriteRouteTest
    ResponseCaptureTest
    RetryAfterBackoffRunTest
    RunConfigValidationRouteTest
    RunExportSchemaTest
    RunExportTest
    RunOriginRouteTest
    RunRetentionReleaseTest
    RunScriptStopTest
    RunShutdownTest
    RunStatusTransitionTest
    RunStopAccountingTest
    RunsRouteTest
    ScenarioLoadTest
    ScenarioMidRunRefreshTest
    ScenarioPlanTest
    ScenarioRunnerTest
    ScratchDatabaseCleanup
    ScriptLevelSend
    ScriptLifecycleTest
    ScriptRequestNameTest
    ScriptSendRequestCapLoadTest
    ScriptVariableScopesTest
    SendTimeQueryValues
    ServerBindTest
    ServerGateTest
    SpecBindRouteTest
    SpecExportRouteTest
    SpecMatchRouteTest
    SpecDiffRouteTest
    SpecDescribeRouteTest
    SpecSyncRouteTest
    SpecsRouteTest
    SseLimitsTest
    SseServerShutdownTest
    StatsRouteTest
    StoredRequestTimeoutTest
    StreamExecuteTest
    StreamedSampleRouteTest
    TransportPolicyDbTest
    TrashTest
    TrashListingCostTest
    TreeOrderTest
    UrlSchemeExecuteTest
    WorkspaceBackupTest
)

# Both guards read the same scan: every test macro in this suite sits at the
# start of a line, so which suites exist, and which file declares them, can
# be read off without compiling anything.
set(vayu_declared_test_suites "")
set(vayu_unrepresented_database_files "")
foreach(test_file IN LISTS vayu_test_files_on_disk)
    file(STRINGS "${test_file}" vayu_test_macro_lines REGEX "^TEST(_F|_P)?[ \t]*\\(")
    set(vayu_file_test_suites "")
    foreach(macro_line IN LISTS vayu_test_macro_lines)
        string(REGEX REPLACE "^TEST(_F|_P)?[ \t]*\\([ \t]*([A-Za-z0-9_]+).*$" "\\2"
            vayu_file_test_suite "${macro_line}")
        list(APPEND vayu_file_test_suites "${vayu_file_test_suite}")
    endforeach()
    list(APPEND vayu_declared_test_suites ${vayu_file_test_suites})

    # Guard two: a test file that opens scratch databases and contributes no
    # locked suite is a whole file's worth of contention nobody decided on -
    # the shape a new `*_route_test.cpp` arrives in.
    file(STRINGS "${test_file}" vayu_temp_database_include REGEX "temp_database\\.hpp")
    if(vayu_temp_database_include)
        set(vayu_file_is_represented FALSE)
        foreach(suite IN LISTS vayu_file_test_suites)
            if(suite IN_LIST vayu_scratch_database_suites)
                set(vayu_file_is_represented TRUE)
                break()
            endif()
        endforeach()
        if(NOT vayu_file_is_represented)
            file(RELATIVE_PATH vayu_relative_test_file
                "${PROJECT_SOURCE_DIR}" "${test_file}")
            list(APPEND vayu_unrepresented_database_files "${vayu_relative_test_file}")
        endif()
    endif()
endforeach()
if(NOT vayu_declared_test_suites)
    message(FATAL_ERROR
        "Found no TEST/TEST_F declarations under ${CMAKE_CURRENT_SOURCE_DIR} - "
        "the scratch-database guards are scanning the wrong place and would "
        "pass no matter which suite was missing.")
endif()
# Guard one: a name above that matches no test locks nothing and says so
# nowhere - a rename would quietly return that suite to contending.
foreach(suite IN LISTS vayu_scratch_database_suites)
    if(NOT suite IN_LIST vayu_declared_test_suites)
        message(FATAL_ERROR
            "vayu_scratch_database_suites names '${suite}', which no test declares. "
            "It locks nothing: on Windows that suite would run concurrently with "
            "the other database tests again. Fix the name or drop it.")
    endif()
endforeach()
if(vayu_unrepresented_database_files)
    string(REPLACE ";" "\n  " vayu_unrepresented_database_files
        "${vayu_unrepresented_database_files}")
    message(FATAL_ERROR
        "These test files include temp_database.hpp but contribute no suite to "
        "vayu_scratch_database_suites, so their database tests would run "
        "concurrently with every other one on Windows:\n  "
        "${vayu_unrepresented_database_files}\n"
        "Add the suites that open a Database to the list in engine/tests/CMakeLists.txt.")
endif()

# Discover tests for CTest. A per-test TIMEOUT acts as a safety net so a
# deadlock (e.g. a worker-thread teardown hang) is reported as a failure
# instead of blocking the suite indefinitely; healthy tests finish in <10s
# in an ordinary build, and the slowest measured is ~10s.
#
# **The net scales with the instrumentation** (issue #904). 60s is six times
# the slowest healthy test *uninstrumented*, which is thin once
# AddressSanitizer's documented ~2x or ThreadSanitizer's 5-15x is applied to
# it. The multipliers below keep roughly that same ratio rather than being
# tuned to any one runner.
#
# **This is headroom, not a fix for anything observed.** It is worth being
# exact about that, because the first `windows-asan` run looked like it
# needed a bigger net and did not. Every one of its 2368 tests reported
# `***Timeout`, including ones that only create a file - which no slowdown
# factor explains. The binary was not slow, it could not start: a /MTd
# binary still needs `clang_rt.asan_dynamic-x86_64.dll` at runtime, and the
# ctest step ran in neither a debugging session nor a developer command
# prompt, which is where Microsoft documents that DLL's directory as being
# on PATH. Raising the net made that failure slower, not better. The
# workflow now enters a developer environment (ilammy/msvc-dev-cmd) and
# smoke-loads the binary before running anything, so the same failure would
# now report in seconds. With that in place `windows-asan` runs all 2368
# tests in ~1018s with zero timeouts - the net was never the constraint.
#
# Measured, so the numbers here are not guesses: a full `linux-tsan` run in
# CI reported 70 failures out of 2367 and **zero** timeouts, finishing its
# test phase in 275s, with the slowest passing test around 10s. Nothing came
# close to even the ordinary 60s net.
#
# The direction of the trade-off is the one this block already argues for
# DISCOVERY_TIMEOUT - being too generous costs a slower failure, being too
# tight costs a red run over healthy code - with one correction the Windows
# run taught: when a hang is *systemic*, a generous net multiplies the cost
# by the number of tests, and only the job timeout saves you. So these are
# sized to cover a slow healthy test and no further.
#
# DISCOVERY_TIMEOUT bounds something else entirely, and the two are easy to
# confuse: `PROPERTIES TIMEOUT` is handed to CTest for each discovered test,
# while DISCOVERY_TIMEOUT caps each `--gtest_list_tests` run that *finds*
# them at build time (one per call below). It is not covered by the property
# above and defaults to **5 seconds**.
#
# Five seconds is not enough for the macOS x64 half of the release build.
# That binary is cross-compiled for x86_64 and runs under Rosetta on the
# arm64 runners, and enumerating ~1,600 tests through binary translation -
# cold, on the very first execution of a freshly linked binary - overruns
# it. v0.17.1 died exactly there: "Process terminated due to timeout" with
# empty output, `ninja: build stopped`, after the arm64 half had built and
# passed its whole suite. The release never published.
#
# It had been passing by luck. Until v0.17.1 the same job built every vcpkg
# dependency from source first, which runs x86_64 configure probes under
# Rosetta and leaves its translation cache warm by the time gtest discovery
# runs. Once the dependency cache started being reused (v0.17.1 was the
# first release to hit it - that build dropped from 10m35s to 5m45s), no
# x86_64 process ran ahead of the test binary any more and discovery paid
# the cold-start cost itself. The cache made the build faster and this
# slower; the 5s default was always too tight for a translated binary.
#
# 150s is deliberately generous. This bounds a hang, and a hang is already
# bounded by the job timeout - so the cost of being too high is a slower
# failure, while the cost of being too low is a red release tag, which is
# what we just paid. Set globally rather than per-preset: one number is
# easier to trust than a platform conditional, and no healthy configuration
# comes close to it. The x64 slice now registers shards instead
# (VAYU_TEST_SHARDS, below), so no release leg discovers under Rosetta any
# more; the number stays because a cold first start of a large binary is not
# a Rosetta-only event, and too high still only costs a slower failure.

# One filter, used positive and negated, so the two halves partition the
# suite exactly however the list changes - no test is discovered twice and
# none is lost. Both halves are discovered on every platform (only the
# property differs) so a broken partition shows up as a changed test count
# everywhere rather than on Windows alone.
set(vayu_scratch_database_patterns ${vayu_scratch_database_suites})
list(TRANSFORM vayu_scratch_database_patterns APPEND ".*")
list(JOIN vayu_scratch_database_patterns ":" vayu_scratch_database_filter)

set(vayu_test_timeout 60)
if(VAYU_USE_ASAN)
    set(vayu_test_timeout 180)
elseif(VAYU_USE_TSAN)
    set(vayu_test_timeout 300)
endif()
message(STATUS "Per-test CTest timeout: ${vayu_test_timeout}s")

set(vayu_scratch_database_properties TIMEOUT ${vayu_test_timeout})
if(WIN32)
    list(APPEND vayu_scratch_database_properties RESOURCE_LOCK vayu_scratch_database)
endif()

# **Sharded registration, for a binary whose process start dominates.**
# VAYU_TEST_SHARDS=N registers N CTest entries instead of one per test. Each
# runs the whole binary under gtest's own sharding protocol
# (GTEST_TOTAL_SHARDS / GTEST_SHARD_INDEX), so the suite runs as N processes,
# each in its own scratch directory (main.cpp), each running its share of the
# tests one after another - the model a bare `./vayu_tests` already uses.
#
# Only `macos-prod-x64` sets it. That slice is cross-compiled and its tests
# run under Rosetta on the arm64 runners, where starting a process costs about
# 0.22s of translation: the v0.44.0 release spent ~1,110s of a 1,302s x64
# suite starting ~4,100 one-test processes, 7m16s of wall time on three cores,
# against 200s for the same tests in the arm64 half of the same job.
#
# What it gives up, stated so nobody rediscovers it: the per-test net becomes
# a per-shard one, a failure is reported as its shard (gtest's output names
# the test), and a test shares its process with the ones before it in the
# shard - so a test that leaks global state into the next is a bug this mode
# can expose and per-test mode hides. The scratch-database RESOURCE_LOCK is
# moot here; it is Windows-only. No discovery runs at build time, either. A
# fourth entry, `vayu_tests_shard_coverage`, fails unless the shards ran every
# listed test once between them (check_shard_coverage.cmake).
#
# The shard timeout is the per-test reasoning above applied to a shard: one
# third of the suite runs in ~2-3 min under Rosetta, so 15 min covers a slow
# healthy shard several times over, and a hang still costs no more than that.
set(VAYU_TEST_SHARDS 0 CACHE STRING
    "Register the suite as this many gtest shards instead of one CTest entry per test (0 = one per test)")
if(NOT VAYU_TEST_SHARDS MATCHES "^[0-9]+$")
    message(FATAL_ERROR "VAYU_TEST_SHARDS must be a non-negative integer, got '${VAYU_TEST_SHARDS}'")
endif()

include(GoogleTest)
if(VAYU_TEST_SHARDS GREATER 0)
    message(STATUS "Registering vayu_tests as ${VAYU_TEST_SHARDS} gtest shards")
    math(EXPR vayu_last_shard "${VAYU_TEST_SHARDS} - 1")
    set(vayu_shard_dir "${CMAKE_CURRENT_BINARY_DIR}/shard-reports")
    set(vayu_shard_tests "")
    foreach(shard RANGE ${vayu_last_shard})
        add_test(NAME vayu_tests_shard_${shard}
            COMMAND vayu_tests "--gtest_output=json:${vayu_shard_dir}/shard_${shard}.json")
        set_tests_properties(vayu_tests_shard_${shard} PROPERTIES
            ENVIRONMENT "GTEST_TOTAL_SHARDS=${VAYU_TEST_SHARDS};GTEST_SHARD_INDEX=${shard}"
            TIMEOUT 900
        )
        list(APPEND vayu_shard_tests vayu_tests_shard_${shard})
    endforeach()
    # Each shard green is not the suite green: see check_shard_coverage.cmake.
    # DEPENDS orders this after every shard, pass or fail, and does not skip it
    # when one fails.
    add_test(NAME vayu_tests_shard_coverage
        COMMAND ${CMAKE_COMMAND}
            "-DTEST_BINARY=$<TARGET_FILE:vayu_tests>"
            "-DSHARD_DIR=${vayu_shard_dir}"
            "-DSHARDS=${VAYU_TEST_SHARDS}"
            -P "${CMAKE_CURRENT_SOURCE_DIR}/check_shard_coverage.cmake"
    )
    set_tests_properties(vayu_tests_shard_coverage PROPERTIES
        DEPENDS "${vayu_shard_tests}"
        TIMEOUT 300
    )
else()
    gtest_discover_tests(vayu_tests
        TEST_FILTER "${vayu_scratch_database_filter}"
        DISCOVERY_TIMEOUT 150
        PROPERTIES ${vayu_scratch_database_properties}
    )
    gtest_discover_tests(vayu_tests
        TEST_FILTER "-${vayu_scratch_database_filter}"
        DISCOVERY_TIMEOUT 150
        PROPERTIES TIMEOUT ${vayu_test_timeout}
    )
endif()
