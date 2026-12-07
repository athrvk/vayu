cmake_minimum_required(VERSION 3.25)

# ============================================================================
# macOS deployment target
# ============================================================================
# Must be set before project(): CMake bakes it into the compiler probe, and an
# LC_BUILD_VERSION written by the probe cannot be changed afterwards.
#
# Apple's clang defaults the deployment target to the *host* OS version. A
# release built on GitHub's macos-latest (macOS 26 since 2026) therefore
# targets macOS 26, and libc++ hands it symbols that only exist in that
# release's dylib - v0.26.0 shipped a binary referencing
# std::exception_ptr::__from_native_exception_pointer, which dyld cannot
# resolve against an older /usr/lib/libc++.1.dylib, so the engine aborted at
# launch on every Mac older than the runner. Pinning it here makes the floor a
# property of the source tree rather than of whatever machine built it.
#
# 13.3, not the 13.0 Electron sets app-side, and the extra .3 is not a
# preference: libc++ ships `std::to_chars` for floating-point types in the
# dylib and marks it introduced in macOS 13.3. Every `std::format` call
# instantiates the floating-point formatter for `long double` whatever it is
# actually formatting, so a deployment target below 13.3 fails to *compile*
# any translation unit that formats anything at all ("'to_chars' is
# unavailable: introduced in macOS 13.3"). 13.3 is therefore the lowest macOS
# a C++23 engine can target, and README.md and docs/index.md state it.
# Raising it further is a user-visible support change: update those two pages
# and engine/triplets/*.cmake in the same commit.
set(VAYU_MACOS_DEPLOYMENT_TARGET "13.3" CACHE STRING
    "Minimum macOS version the engine supports")
if(CMAKE_HOST_APPLE AND NOT CMAKE_OSX_DEPLOYMENT_TARGET)
    set(CMAKE_OSX_DEPLOYMENT_TARGET "${VAYU_MACOS_DEPLOYMENT_TARGET}" CACHE STRING
        "Minimum macOS version to target" FORCE)
endif()

# ============================================================================
# MSVC debug information format
# ============================================================================
# Embedded (/Z7) puts each object's debug information in the object itself;
# the link of a Debug executable still writes the one .pdb a debugger reads.
# CMake's default for Debug and RelWithDebInfo is ProgramDatabase (/Zi), where
# every compile of a target writes into one shared PDB, and sccache refuses
# to cache any compile that does ("shared pdb"). Release carries no debug
# information either way.
#
# Must be set before project(): every try_compile - the compiler probe that
# project() runs and each check_*() after it - builds in the Debug
# configuration by default and inherits this variable. Under the /Zi default,
# the Windows CI configure sent 41 such probes past sccache on every run.
if(NOT DEFINED CMAKE_MSVC_DEBUG_INFORMATION_FORMAT)
    set(CMAKE_MSVC_DEBUG_INFORMATION_FORMAT
        "$<$<CONFIG:Debug,RelWithDebInfo>:Embedded>")
endif()

project(vayu-engine
    VERSION 0.53.0
    DESCRIPTION "High-performance API execution engine"
    LANGUAGES C CXX
)

# ============================================================================
# Build Options
# ============================================================================

option(VAYU_BUILD_TESTS "Build test suite" ON)
option(VAYU_BUILD_CLI "Build CLI tool" ON)
option(VAYU_BUILD_ENGINE "Build daemon" ON)
option(VAYU_USE_ASAN "Enable AddressSanitizer" OFF)
option(VAYU_USE_TSAN "Enable ThreadSanitizer" OFF)

# Treat compiler warnings as errors. Off for local dev so a work-in-progress
# build is not blocked by a warning, on in CI so a warning cannot merge - the
# warning set below is only a gate if something fails on it. #900 took the
# inventory to zero; this is what keeps it there. CI passes -DVAYU_WERROR=ON;
# the legacy VAYU_STRICT_BUILD environment variable still turns it on (default
# only - an explicit -DVAYU_WERROR wins) so an existing local workflow keeps
# working. See docs/engine/building.md.
set(_vayu_werror_default OFF)
if(DEFINED ENV{VAYU_STRICT_BUILD}
   AND NOT "$ENV{VAYU_STRICT_BUILD}" STREQUAL ""
   AND NOT "$ENV{VAYU_STRICT_BUILD}" STREQUAL "0")
    set(_vayu_werror_default ON)
endif()
option(VAYU_WERROR "Treat compiler warnings as errors (CI gate)" ${_vayu_werror_default})

# ============================================================================
# C++ Standard and Compiler Settings
# ============================================================================

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

# CMAKE_MSVC_RUNTIME_LIBRARY (set by the windows-* presets to link the MSVC
# runtime statically) is only honoured where policy CMP0091 is NEW. This
# project's cmake_minimum_required(3.25) makes it NEW here - but vendored
# quickjs-ng declares its own cmake_minimum_required(3.10), which resets
# policies to 3.10 defaults inside that subdirectory and would leave the `qjs`
# target on the dynamic runtime (/MD) while everything else is static (/MT).
# Two CRTs in one process is not a build error; it corrupts the heap at
# runtime. Forcing the default for subprojects keeps the whole tree on one
# runtime. Must be set before any add_subdirectory().
set(CMAKE_POLICY_DEFAULT_CMP0091 NEW)

# Position independent code (required for shared libraries)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

# ============================================================================
# Static Analysis
# ============================================================================

# clang-tidy is deliberately not wired into the build (#885). There used to be a
# commented-out `CMAKE_CXX_CLANG_TIDY` block here, and it was the third of three
# layers that could not stop anything: a lint that runs only when someone
# uncomments it is a lint that never runs, and uncommenting it re-lints the whole
# tree on every build, including the vendored sources the configs exclude. The
# `CMAKE_PROGRAM_PATH` append that pointed `find_program` at Homebrew's LLVM on
# macOS went with it - nothing here looks for a program any more, and the hook
# does its own PATH prepend.
#
# The two layers that do bind are the `scripts/pre-push` hook, which lints the
# files a push changes and refuses the push on a finding, and the `Lint changed
# engine sources` step in .github/workflows/pr-tests.yml, which lints the sources a pull
# request changes before it can merge. `CMAKE_EXPORT_COMPILE_COMMANDS` above is
# what both of them read the compile flags from. See docs/engine/building.md.

# ============================================================================
# Compiler Warnings
# ============================================================================

add_library(vayu_warnings INTERFACE)

if(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
    target_compile_options(vayu_warnings INTERFACE
        -Wall
        -Wextra
        -Wpedantic
        $<$<BOOL:${VAYU_WERROR}>:-Werror>
        -Wno-unused-parameter
        -Wconversion
        -Wsign-conversion
        -Wdouble-promotion
        -Wformat=2
        -Wnull-dereference
    )
elseif(CMAKE_CXX_COMPILER_ID STREQUAL "MSVC")
    target_compile_options(vayu_warnings INTERFACE
        /W4
        # /WX is unconditional on MSVC and predates VAYU_WERROR: Windows CI has
        # always built warnings-as-errors, so what keeps it green is the list
        # below rather than a strict/lax toggle.
        /WX
        /permissive-
        # The conforming preprocessor. VS 2022's toolset (14.44) still defaults
        # to the traditional one, which mis-splits a raw string literal passed
        # as a macro argument (`EXPECT_EQ (x, R"({"a":"b"})")` -> C2017/C2187);
        # Windows CI's newer toolset does not, so only a local build failed.
        /Zc:preprocessor
        /FS
        # Not a warning flag, and here for the same reason /FS is: it is MSVC
        # build hygiene the whole tree needs. `database.cpp` instantiates
        # enough of sqlite_orm's templates to exceed the COFF section limit -
        # `fatal error C1128` - as soon as inlining is off, which is every
        # Debug configuration. Release never hit it (/O2 folds the sections
        # away) and windows-dev has no CI leg, so the first build to fail on it
        # was windows-asan, where /Od plus ASan instrumentation makes it
        # unmissable. /bigobj only raises that limit; it costs nothing where it
        # is not needed.
        /bigobj
        # 4324: 'structure was padded due to alignas' - deliberate, on the
        # cache-line-aligned SPSC queue members (spsc_queue.hpp); the padding
        # is the point. Permanent.
        /wd4324
        # 4100: 'unreferenced formal parameter' - the -Wno-unused-parameter
        # counterpart above; interface signatures keep named parameters for
        # documentation even where one leg does not use them. Permanent.
        /wd4100
        # 4101 ('unreferenced local variable'), 4456 ('declaration hides
        # previous local') and 4244 ('conversion, possible loss of data') used
        # to be suppressed here and are not any more (issue #884). Each hid a
        # real defect class - 4244 is precisely what -Wconversion catches on the
        # GCC/Clang legs - and removing them found one: the `data` shadow in
        # event_loop_worker.cpp, which no warning we enable elsewhere reports.
    )
endif()

if(CMAKE_CXX_COMPILER_ID MATCHES "Clang" AND CMAKE_SYSTEM_NAME MATCHES "Linux")
    target_compile_options(vayu_warnings INTERFACE
        -Wno-deprecated-declarations
        -Wno-implicit-int-float-conversion
    )
    # -Wno-missing-designated-field-initializers landed in Clang 19. Passing it
    # to an older Clang is a -Wunknown-warning-option warning, which VAYU_WERROR
    # turns into a build failure - so the suppression itself would break every
    # strict build on Clang 18 (Ubuntu 24.04's default) rather than quieten it.
    if(CMAKE_CXX_COMPILER_VERSION VERSION_GREATER_EQUAL 19)
        target_compile_options(vayu_warnings INTERFACE
            -Wno-missing-designated-field-initializers
        )
    endif()
endif()

# ============================================================================
# Sanitizers
# ============================================================================

add_library(vayu_sanitizers INTERFACE)

if(VAYU_USE_ASAN)
    message(STATUS "AddressSanitizer enabled")
    if(MSVC)
        # MSVC spells it with a slash and links the ASan runtime itself, so
        # there is no link option to match - passing `-fsanitize=address` here
        # would be swallowed as an unknown flag and the build would come out
        # unsanitized while looking green.
        #
        # Two MSVC features are incompatible with it, and both are on by
        # default in the configurations this repo builds: `/RTC1`, which CMake
        # puts in CMAKE_<LANG>_FLAGS_DEBUG, and incremental linking. Neither is
        # load-bearing - /RTC1's stack checks are a strict subset of what ASan
        # reports - so they are removed rather than made the caller's problem.
        # ASan against the static CRT this repo links (CMAKE_MSVC_RUNTIME_LIBRARY
        # MultiThreaded... in the windows-* presets) is supported from VS 2019
        # 16.9 on.
        target_compile_options(vayu_sanitizers INTERFACE /fsanitize=address)
        target_link_options(vayu_sanitizers INTERFACE /INCREMENTAL:NO)
        # The vcpkg dependencies are prebuilt without ASan, and MSVC's STL
        # makes that a *link* error rather than a silent mismatch: under
        # /fsanitize=address it turns on container overflow annotations for
        # string, vector and optional, and stamps each translation unit with a
        # `detect_mismatch` record. Ours say 1, ryml's and c4core's say 0, and
        # the linker refuses - `LNK2038 ... annotate_string`, 18 of them,
        # ending in LNK1319.
        #
        # Turning the annotations off on our side is Microsoft's documented
        # answer for linking against libraries that were not built with ASan,
        # and it is the only one available here: instrumenting the dependencies
        # would need a custom triplet, and their archives are shared byte for
        # byte with every other workflow's vcpkg cache.
        #
        # `_DISABLE_STL_ANNOTATION` is the STL's own umbrella switch: it
        # defines _DISABLE_STRING_ANNOTATION, _DISABLE_VECTOR_ANNOTATION and
        # _DISABLE_OPTIONAL_ANNOTATION itself
        # (stl/inc/__msvc_sanitizer_annotate_container.hpp). Naming the three
        # individually would work today and rot the day Microsoft annotates a
        # fourth container - the link would fail again on a record nobody
        # listed. It must also be all or nothing: microsoft/STL#6186 documents
        # that disabling *some* annotations leaves the runtime's
        # `_Asan_..._should_annotate` flags true against uninstrumented code,
        # which is a genuine memory-safety hazard, while disabling all of them
        # is benign.
        #
        # What it costs is bounded and worth naming: ASan on Windows no longer
        # catches an overflow that stays inside a container's *spare capacity*
        # - writing past `size()` but within `capacity()` of a vector, string
        # or optional. Every other check is untouched: heap, stack and global
        # overflow, use-after-free, double-free, use-after-return. The Linux
        # and macOS legs keep container annotations, so nothing is lost from
        # the matrix as a whole - only from the Windows leg alone.
        target_compile_definitions(vayu_sanitizers INTERFACE _DISABLE_STL_ANNOTATION)
        foreach(_vayu_rtc_flags
                CMAKE_C_FLAGS_DEBUG CMAKE_CXX_FLAGS_DEBUG
                CMAKE_C_FLAGS_RELWITHDEBINFO CMAKE_CXX_FLAGS_RELWITHDEBINFO)
            string(REGEX REPLACE "/RTC[1csu]+" "" ${_vayu_rtc_flags} "${${_vayu_rtc_flags}}")
        endforeach()
    else()
        target_compile_options(vayu_sanitizers INTERFACE -fsanitize=address -fno-omit-frame-pointer)
        target_link_options(vayu_sanitizers INTERFACE -fsanitize=address)
    endif()
endif()

if(VAYU_USE_TSAN)
    # ThreadSanitizer does not exist on MSVC, and clang-cl does not implement it
    # on Windows either. Without this the flags below would be dropped as
    # unknown and the build would report "ThreadSanitizer enabled" while
    # producing an ordinary binary - a green run that proves nothing. Fail at
    # configure instead.
    if(MSVC)
        message(FATAL_ERROR
            "VAYU_USE_TSAN is not supported on MSVC - ThreadSanitizer has no "
            "Windows implementation. Use VAYU_USE_ASAN on Windows, and run TSan "
            "on Linux or macOS (presets linux-tsan / macos-tsan).")
    endif()
    message(STATUS "ThreadSanitizer enabled")
    target_compile_options(vayu_sanitizers INTERFACE -fsanitize=thread -fno-omit-frame-pointer)
    target_link_options(vayu_sanitizers INTERFACE -fsanitize=thread)
endif()

# ============================================================================
# C++ runtime (Linux)
# ============================================================================

# On Linux every binary carries its own copy of the GCC C++ runtime, so the
# only shared libraries it asks the system for are glibc's. libstdc++ versions
# its symbols by compiler release (GLIBCXX_3.4.32 is GCC 13's), and the engine
# needs a newer GCC than the oldest supported distribution ships, so a
# dynamically linked engine fails to start there with "GLIBCXX_3.4.32 not
# found". glibc cannot be bundled the same way; its floor comes from building
# the release on the oldest supported Ubuntu LTS instead, and
# scripts/check-linux-glibc.sh asserts both halves on the built binary. See
# docs/engine/building.md.
#
# Not under the sanitizers: ASan and TSan replace operator new and delete by
# interposing the shared runtime's symbols, and definitions linked into the
# executable itself would win over them.
add_library(vayu_runtime INTERFACE)
if(CMAKE_SYSTEM_NAME STREQUAL "Linux" AND NOT VAYU_USE_ASAN AND NOT VAYU_USE_TSAN)
    target_link_options(vayu_runtime INTERFACE -static-libstdc++ -static-libgcc)
endif()

# ============================================================================
# Dependencies (via vcpkg)
# ============================================================================

find_package(CURL REQUIRED)
find_package(unofficial-sodium CONFIG REQUIRED)
find_package(nlohmann_json CONFIG REQUIRED)
find_package(httplib CONFIG REQUIRED)
# cpp-httplib resolves names on its plain synchronous `getaddrinfo` branch in
# every build (#2667). vcpkg's port puts CPPHTTPLIB_USE_NON_BLOCKING_GETADDRINFO
# on this interface, which on glibc selects `getaddrinfo_a()` with the request
# (`struct gaicb`) on the caller's stack. glibc finds a request by that
# address, so a client's next resolve from the same frame can be woken by the
# previous request's completion; httplib then reports the still-running one
# as a failure and returns, and glibc's resolver thread goes on to read and
# write the dead frame. The symptom is a request that fails without reaching
# the server and then a SIGSEGV no sanitizer can see, since glibc is not
# instrumented. That thread is also created where ThreadSanitizer's
# `pthread_create` interceptor never sees it, which crashed every
# socket-opening test on linux-tsan (#957). All the branch buys is a timeout
# on resolving for an httplib *client*, and the engine's one such client is
# vayu-cli dialling its daemon URL, a loopback literal unless told otherwise.
# `httplib_resolver_test.cpp` fails if the definition comes back.
get_target_property(_httplib_definitions httplib::httplib INTERFACE_COMPILE_DEFINITIONS)
if(_httplib_definitions)
    list(FILTER _httplib_definitions EXCLUDE REGEX "CPPHTTPLIB_USE_NON_BLOCKING_GETADDRINFO")
    set_target_properties(httplib::httplib PROPERTIES
        INTERFACE_COMPILE_DEFINITIONS "${_httplib_definitions}")
endif()
find_package(unofficial-sqlite3 CONFIG REQUIRED)
find_package(SqliteOrm CONFIG REQUIRED)
find_package(valijson CONFIG REQUIRED)
if(APPLE)
    # valijson's own detection asks whether libc++ is new enough
    # (`_LIBCPP_VERSION >= 200000`) and concludes std::from_chars is usable.
    # On Apple that is the wrong question: the header is there, but libc++
    # marks the *floating-point* overloads introduced in macOS 26.0, so
    # `parseDouble` fails to compile for any deployment target below it
    # ("'from_chars' is unavailable: introduced in macOS 26.0"). Since the
    # engine targets 13.3, take valijson's documented third path - the
    # std::istringstream fallback it already ships for standard libraries
    # without floating-point from_chars. It parses under the classic locale
    # and rejects trailing input exactly as the from_chars path does, and it
    # runs at schema-validation time rather than on the request path.
    #
    # On the interface target rather than on each consumer: two targets link
    # valijson today, and a third would otherwise inherit a build that only
    # breaks on macOS. Revisit when macOS 26 is the floor - never before, or
    # the engine stops building for everyone still on Ventura.
    set_property(TARGET valijson APPEND PROPERTY
        INTERFACE_COMPILE_DEFINITIONS VALIJSON_HAS_STD_FROM_CHARS=0)
endif()
# The one YAML reader in the engine (issue #853). A stored OpenAPI document is
# YAML as often as JSON, and core/openapi_document.cpp is the only translation
# unit that includes it - everything else reads the nlohmann DOM it produces.
find_package(ryml CONFIG REQUIRED)
# The one XML reader in the engine (issue #1518). A `.jmx` file is JMeter's own
# hashTree/testElement XML dialect; core/jmeter_import.cpp is the only
# translation unit that includes it.
find_package(pugixml CONFIG REQUIRED)
# The one regular-expression engine for a pattern a user wrote (issue #1874).
# Linear time with its state on the heap, where std::regex recursed once per
# character and overflowed the stack on a large response body;
# core/elements/user_regex.cpp is the only translation unit that includes it.
find_package(re2 CONFIG REQUIRED)
# WHATWG URL host processing (UTS #46 IDNA), the library Node's
# `url.domainToASCII` is built on: a non-ASCII host is sent by the punycode
# name Postman sends it by (http/url_parts.cpp, `ascii_host`).
find_package(ada CONFIG REQUIRED)
# Already in every binary as libcurl's TLS backend; named here because
# utils/digest.cpp calls libcrypto itself (issue #2578: the digests libsodium
# does not have, for the script sandbox's crypto-js).
find_package(OpenSSL REQUIRED)

if(VAYU_BUILD_TESTS)
    find_package(GTest CONFIG REQUIRED)
    enable_testing()
endif()

# ============================================================================
# QuickJS (Vendored) - Platform Dependent
# ============================================================================

# One engine on every platform: QuickJS-NG (the actively maintained fork).
# Until issue #226's review, Windows used NG (the original does not compile
# under MSVC) while Linux/macOS used Bellard's original - two interpreters
# behind one pm.* surface, so an engine-level behaviour difference was a
# Windows-vs-Unix script divergence. The original copy is deleted; the API
# shim (QJS_IsArray/QJS_NewClassID) went with it.
set(QUICKJS_DIR ${CMAKE_CURRENT_SOURCE_DIR}/vendor/quickjs-ng)

if(EXISTS ${QUICKJS_DIR}/CMakeLists.txt)
    # Configure QuickJS-NG
    set(QJS_BUILD_EXAMPLES OFF CACHE BOOL "Disable QuickJS examples" FORCE)
    set(QJS_BUILD_LIBC OFF CACHE BOOL "Disable QuickJS libc build in library" FORCE)

    # Add QuickJS-NG as a subdirectory
    add_subdirectory(${QUICKJS_DIR} ${CMAKE_BINARY_DIR}/quickjs-ng EXCLUDE_FROM_ALL)

    if(TARGET qjs)
        add_library(quickjs ALIAS qjs)
        # Vendored code builds with its own flags: no vayu warnings, no
        # clang-tidy (same treatment the old in-tree QuickJS build had).
        set_target_properties(qjs PROPERTIES C_CLANG_TIDY "" CXX_CLANG_TIDY "")
        # ...and its *headers* are system headers to whoever includes them.
        # Building the vendored sources quietly is only half the exemption: on
        # a plain -I, a diagnostic inside quickjs.h is attributed to our
        # translation unit and, under VAYU_WERROR, fails our build for third
        # party code we do not maintain. macOS is where this bites - the SDK
        # spells NAN as __builtin_nanf, so `v.u.float64 = NAN` in quickjs.h is
        # a -Wdouble-promotion error there and nowhere else.
        get_target_property(_qjs_include_dirs qjs INTERFACE_INCLUDE_DIRECTORIES)
        if(_qjs_include_dirs)
            set_target_properties(qjs PROPERTIES
                INTERFACE_SYSTEM_INCLUDE_DIRECTORIES "${_qjs_include_dirs}")
        endif()
        set(QUICKJS_FOUND TRUE)
        message(STATUS "Found and configured QuickJS-NG at ${QUICKJS_DIR}")
    else()
        message(WARNING "QuickJS-NG target 'qjs' not found after add_subdirectory")
        set(QUICKJS_FOUND FALSE)
    endif()
else()
    message(WARNING "QuickJS-NG not found in vendor/quickjs-ng. Scripting will be disabled.")
    set(QUICKJS_FOUND FALSE)
endif()

# ============================================================================
# HdrHistogram (Vendored) - Lock-free latency histogram
# ============================================================================

set(HDRHISTOGRAM_DIR ${CMAKE_CURRENT_SOURCE_DIR}/vendor/hdrhistogram)

if(EXISTS ${HDRHISTOGRAM_DIR}/src/hdr_histogram.c)
    add_library(hdrhistogram STATIC
        ${HDRHISTOGRAM_DIR}/src/hdr_histogram.c
        ${HDRHISTOGRAM_DIR}/src/hdr_encoding.c
        ${HDRHISTOGRAM_DIR}/src/hdr_interval_recorder.c
        ${HDRHISTOGRAM_DIR}/src/hdr_thread.c
        ${HDRHISTOGRAM_DIR}/src/hdr_time.c
        ${HDRHISTOGRAM_DIR}/src/hdr_writer_reader_phaser.c
        ${HDRHISTOGRAM_DIR}/src/hdr_histogram_log_no_op.c
    )
    # SYSTEM for the same reason as quickjs above: vendored headers must not
    # fail a consumer's build under VAYU_WERROR.
    target_include_directories(hdrhistogram SYSTEM PUBLIC ${HDRHISTOGRAM_DIR}/include)
    
    # Platform-specific threading
    if(NOT WIN32)
        find_package(Threads REQUIRED)
        target_link_libraries(hdrhistogram PRIVATE Threads::Threads)
    endif()
    
    # Disable warnings for vendored code
    if(MSVC)
        target_compile_options(hdrhistogram PRIVATE /W0)
    else()
        target_compile_options(hdrhistogram PRIVATE -w)
    endif()
    
    # Disable clang-tidy for vendored code
    set_target_properties(hdrhistogram PROPERTIES C_CLANG_TIDY "" CXX_CLANG_TIDY "")
    
    set(HDRHISTOGRAM_FOUND TRUE)
    message(STATUS "Found and configured HdrHistogram at ${HDRHISTOGRAM_DIR}")
else()
    message(FATAL_ERROR "HdrHistogram not found in vendor/hdrhistogram. Required for metrics collection.")
endif()

# ============================================================================
# Windows application manifest
# ============================================================================

# Embed engine/res/vayu-windows.manifest into an executable.
#
# Every executable that links libcurl needs this, and the reason is not
# discoverable from the flag: without the manifest's `supportedOS` ids,
# `VerifyVersionInfoW` reports Windows 8 to the process, curl's Schannel
# backend concludes the OS is too old for ALPN, and HTTP/2 can never be
# negotiated - silently, with a 200 and an `httpVersion` of "HTTP/1.1"
# (issue #215). The engine selects OpenSSL at startup, so that path is dormant
# rather than gone: Schannel is still compiled into this build (MultiSSL) and
# leaves it with #858, which is when this function and both its guards retire.
# The full chain and the enumeration behind that decision (#856) are written
# out in the manifest file itself; read that before removing any of this.
#
# The mechanism is a plain `.manifest` source, not a linker flag. CMake feeds
# any `.manifest` source through `mt` and merges it into the one manifest it
# already generates for the target. Passing `/MANIFEST:EMBED /MANIFESTINPUT:`
# through target_link_options instead *looks* equivalent and does not link:
# CMake's vs_link_exe wrapper still appends its own `/MANIFEST` and
# `manifest.res`, and the two collide with
# `CVT1100: duplicate resource. type:MANIFEST, name:1`. So do not "simplify"
# this into linker flags.
#
# The manifest is located from **this file's** directory, not the caller's.
# Inside a function `CMAKE_CURRENT_SOURCE_DIR` is whichever directory scope
# called it, so once vayu_tests moved to `tests/CMakeLists.txt` (#970) the same
# call resolved to `engine/tests/res/vayu-windows.manifest` and failed the
# generate step - on Windows only, since the guard above returns first
# everywhere else. `CMAKE_CURRENT_FUNCTION_LIST_DIR` is the definition site and
# is the same answer from any caller.
function(vayu_embed_windows_manifest target)
    if(NOT MSVC)
        return()
    endif()
    target_sources(${target} PRIVATE
        "${CMAKE_CURRENT_FUNCTION_LIST_DIR}/res/vayu-windows.manifest")
endfunction()

# ============================================================================
# Core Library
# ============================================================================

# Platform-specific source files
if(WIN32)
    set(PLATFORM_SOURCES src/platform/platform_windows.cpp)
else()
    set(PLATFORM_SOURCES src/platform/platform_unix.cpp)
endif()

add_library(vayu_core STATIC
    src/http/client.cpp
    src/http/auth_resolver.cpp
    src/http/request_builder.cpp
    src/http/request_composer.cpp
    src/http/oauth_client.cpp
    src/http/oauth_discovery.cpp
    src/http/oauth_registration.cpp
    src/http/redirect_policy.cpp
    src/http/retry_after.cpp
    src/http/event_loop.cpp
    src/http/event_loop/curl_callbacks.cpp
    src/http/event_loop/transfer_context.cpp
    src/http/event_loop/curl_utils.cpp
    src/http/event_loop/event_loop_worker.cpp
    src/http/event_loop/event_loop_impl.cpp
    src/http/script_parts.cpp
    src/http/request_exchange.cpp
    src/http/snapshot_page_send.cpp
    src/http/set_cookie.cpp
    src/http/cookie_warnings.cpp
    src/http/sse_event_counter.cpp
    src/http/sse_parser.cpp
    src/http/sse_stream.cpp
    src/http/transport_policy.cpp
    src/http/cookie_jar.cpp
    src/http/default_headers.cpp
    src/http/form_body.cpp
    src/http/file_access_policy.cpp
    src/http/file_ref.cpp
    src/http/grant_secret.cpp
    src/http/header_text.cpp
    src/http/header_names.cpp
    src/http/graphql_body.cpp
    src/http/jsonrpc_body.cpp
    src/http/mcp_body.cpp
    src/http/mcp_reply.cpp
    src/http/loopback_guard.cpp
    src/http/list_page.cpp
    src/http/target_policy.cpp
    src/http/url_parts.cpp
    src/utils/json.cpp
    src/utils/logger.cpp
    src/utils/metrics_helper.cpp
    src/utils/ordered_json.cpp
    src/utils/id.cpp
    src/utils/digest.cpp
    src/utils/jwt.cpp
    src/db/change_feed.cpp
    src/db/database.cpp
    src/db/db_collections.cpp
    src/db/db_requests.cpp
    src/db/db_environments.cpp
    src/db/db_runs.cpp
    src/db/db_specs.cpp
    src/db/db_credentials.cpp
    src/db/db_config.cpp
    src/db/db_maintenance.cpp
    src/db/config_seeds/general.cpp
    src/db/config_seeds/network.cpp
    src/db/config_seeds/services.cpp
    src/db/config_seeds/observability.cpp
    src/db/config_seeds/data_retention.cpp
    src/db/config_seeds/limits.cpp
    src/db/config_seeds/scripting.cpp
    src/db/recovery.cpp
    src/core/auth_refresh.cpp
    src/core/load_strategy.cpp
    src/core/scenario_data.cpp
    src/core/scenario_load.cpp
    src/core/scenario_plan.cpp
    src/core/scenario_runner.cpp
    src/core/operation_match.cpp
    src/core/import_document.cpp
    src/core/jmeter_import.cpp
    src/core/mcp_diff.cpp
    src/core/mcp_import.cpp
    src/core/mcp_list_pages.cpp
    src/core/script_api_scan.cpp
    src/core/script_config.cpp
    src/core/openapi_document.cpp
    src/core/openapi_drafts.cpp
    src/core/openapi_export.cpp
    src/core/postman_export.cpp
    src/core/run_compare.cpp
    src/core/run_export.cpp
    src/core/run_export_html.cpp
    src/core/run_export_markdown.cpp
    src/core/run_export_view.cpp
    src/core/run_result_summary.cpp
    src/core/svg_chart.cpp
    src/core/vayu_extensions.cpp
    src/core/path_template.cpp
    src/core/query_encoding.cpp
    src/core/url_encoding.cpp
    src/core/spec_binding.cpp
    src/core/spec_diff.cpp
    src/core/spec_coverage.cpp
    src/core/schema_validation.cpp
    src/core/schema_error_text.cpp
    src/core/schema_format.cpp
    src/core/run_manager.cpp
    src/core/metrics_collector.cpp
    src/core/sample_capture.cpp
    src/core/threshold_eval.cpp
    src/core/capacity_controller.cpp
    src/core/monitor.cpp
    src/core/worker_count.cpp
    src/core/elements/registry.cpp
    src/core/elements/inherit_disable.cpp
    src/core/elements/script_kinds.cpp
    src/core/elements/pipeline.cpp
    src/core/elements/json_path.cpp
    src/core/elements/user_regex.cpp
    src/core/elements/extract_kinds.cpp
    src/core/elements/assert_kinds.cpp
    src/core/elements/list_snapshot.cpp
    src/core/elements/snapshot_pages.cpp
    src/core/elements/timer_think.cpp
    src/core/elements/timer_pacing.cpp
    src/core/elements/timer_throughput.cpp
    src/core/elements/controller_kinds.cpp
    src/core/elements/control_loop.cpp
    src/core/elements/control_transaction.cpp
    src/core/transaction_histograms.cpp
    src/core/pass_duration.cpp
    src/core/elements/metric_kinds.cpp
    # The only TU that sees VAYU_VERSION_STRING for the User-Agent - keep it
    # that way, or a version bump invalidates the whole compile cache (#659).
    src/core/user_agent.cpp
    # Beside PLATFORM_SOURCES rather than in it: the refcount and the scope
    # compile everywhere, only the two timeapi calls inside are Windows' (#1161).
    src/platform/high_resolution_timer.cpp
    ${PLATFORM_SOURCES}
)

target_include_directories(vayu_core PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/include
)

target_link_libraries(vayu_core PUBLIC
    CURL::libcurl
    # PUBLIC because utils/sha256.hpp and utils/encoding.hpp include <sodium.h>
    # in their interface, so every consumer of vayu_core needs it too.
    unofficial-sodium::sodium
    nlohmann_json::nlohmann_json
    valijson
    # PRIVATE would do for the linker - only openapi_document.cpp includes it -
    # but vayu_core is linked into three binaries and the static lib carries the
    # symbols, so it rides with the rest.
    ryml::ryml
    # Same reasoning: only jmeter_import.cpp includes pugixml.hpp.
    pugixml::pugixml
    # Same reasoning: only core/elements/user_regex.cpp includes re2.h.
    re2::re2
    ada::ada
    OpenSSL::Crypto
    unofficial::sqlite3::sqlite3
    sqlite_orm::sqlite_orm
    hdrhistogram
    vayu_warnings
    vayu_sanitizers
    vayu_runtime
)

# sqlite_orm hides its json_extract/json_valid wrappers behind this macro, which
# describes the *library* build rather than being defined by it. Our sqlite3
# comes from vcpkg with the json1 feature on (declared in vcpkg.json, and built
# in unconditionally by SQLite itself since 3.38), so the functions are there -
# the header just will not declare them until it is told. PUBLIC so every
# translation unit that pulls in sqlite_orm sees the same header.
# Reader: GET /runs?collectionId= (db/db_runs.cpp, run_filter_where).
target_compile_definitions(vayu_core PUBLIC SQLITE_ENABLE_JSON1)

# Windows-specific libraries
if(WIN32)
    target_link_libraries(vayu_core PUBLIC ws2_32 winmm advapi32 iphlpapi)
    # MSVC-specific options for vayu_core
    if(MSVC)
        target_compile_definitions(vayu_core PRIVATE
            _CRT_SECURE_NO_WARNINGS
            _CRT_NONSTDC_NO_DEPRECATE
            NOMINMAX
            WIN32_LEAN_AND_MEAN
        )
    endif()
endif()

# Add QuickJS if available
if(QUICKJS_FOUND)
    # The pm/ files are the `pm` object's surfaces, split out of
    # script_engine.cpp (issue #2092); they share pm/pm_internal.hpp.
    set(VAYU_QUICKJS_SOURCES
        src/runtime/script_engine.cpp
        src/runtime/require_shelf.cpp
        src/runtime/pm/pm_cookies.cpp
        src/runtime/pm/pm_execution_metrics.cpp
        src/runtime/pm/pm_expect.cpp
        src/runtime/pm/pm_legacy.cpp
        src/runtime/pm/pm_request_url.cpp
        src/runtime/pm/pm_response.cpp
        src/runtime/pm/pm_scopes.cpp
        src/runtime/pm/pm_send_request.cpp
        src/runtime/pm/pm_visualizer.cpp
    )
    target_sources(vayu_core PRIVATE ${VAYU_QUICKJS_SOURCES})
    target_link_libraries(vayu_core PUBLIC quickjs)
    target_compile_definitions(vayu_core PUBLIC VAYU_HAS_QUICKJS)

    # The vendored libraries `require()` hands out (#2650): one row each.
    include(cmake/embed_js.cmake)
    vayu_embed_js(vayu_core UUID_JS vendor/uuid/uuid.min.js)
    vayu_embed_js(vayu_core LODASH_JS vendor/lodash/lodash.min.js)
    vayu_embed_js(vayu_core MOMENT_JS vendor/moment/moment.min.js)
    vayu_embed_js(vayu_core CSV_PARSE_SYNC_JS vendor/csv-parse/csv-parse-sync.min.js)
    vayu_embed_js(vayu_core XML2JS_JS vendor/xml2js/xml2js.min.js)
    vayu_embed_js(vayu_core CHAI_JS vendor/chai/chai.min.js)
    vayu_embed_js(vayu_core AJV_JS vendor/ajv/ajv.min.js)
    vayu_embed_js(vayu_core TV4_JS vendor/tv4/tv4.min.js)

    # Disable C99 extension warnings for the QuickJS glue (QuickJS macros use
    # compound literals). One list for both, so a file added to the glue cannot
    # miss the flag.
    if(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
        set_source_files_properties(${VAYU_QUICKJS_SOURCES} PROPERTIES
            COMPILE_FLAGS "-Wno-c99-extensions"
        )
    endif()
endif()

# ============================================================================
# Precompiled Header
# ============================================================================

# nlohmann/json.hpp is included in over half the engine's translation units
# (93 of 174 .cpp files) and is expensive to parse on every one of them -
# heavy template metaprogramming that gains nothing from being reparsed
# identically each time. Each target below precompiles it independently
# (paying that parse cost once per target rather than once per TU) rather
# than sharing one PCH via REUSE_FROM: REUSE_FROM requires every reusing
# target's compiler invocation to match the PCH-owning target's exactly -
# same macros, same linked libraries - and vayu_core is not: it does not
# link httplib::httplib (only vayu-cli/vayu-engine/vayu_tests do, so a
# shared PCH would compile httplib.h without vcpkg's CPPHTTPLIB_OPENSSL_SUPPORT
# and silently drop httplib::SSLServer for every consumer), and its Windows
# CRT/NOMINMAX defines are PRIVATE, so MSVC's own /Yu macro-parity check
# (C4651, fatal under /WX) rejects reuse from vayu-cli/vayu-engine outright.
# httplib.h itself (24 files) is left out of the PCH for the same reason -
# it is not something vayu_core's own compile settings actually cover.
#
# NOT MSVC, not NOT WIN32 - the exclusion is about the compiler's /Yu
# interacting with sccache, not the platform (a clang-cl build would not
# have this problem). sccache logged the large majority of Windows compile
# requests (200 of 257 in the measured run) as non-cacheable because of the
# /Fp flag, identical in a cold run and the run right after it - so the
# "warm" run (19m21s) was slower than the cold one (18m06s), both far worse
# than the no-PCH warm baseline (~2m). This is not a CI win on ubuntu/macOS
# either, in the steady state #700's cache warming already produces: their
# PCH-warm numbers are a wash against their own no-PCH warm baseline, and
# macOS is a little slower (recurring PCH-creation cache misses each run).
# Full measurements and the warm-vs-warm comparison that corrected the
# original cold-vs-warm framing are on
# https://github.com/athrvk/vayu/issues/805. Whatever value this PCH has is
# in regimes CI's steady state does not exercise - a cold cache, or a local
# build without sccache - not the PR pipeline itself.
#
# The same exclusivity holds for local ccache, one step worse: GCC's .gch is
# not byte-reproducible, and ccache hashes it into every consuming TU's key,
# so any rebuild of the PCH invalidates the entire local cache. build.py
# therefore configures with CMAKE_DISABLE_PRECOMPILE_HEADERS=ON whenever it
# detects a compiler launcher - this PCH is for builds with no cache at all.
if(NOT MSVC)
    target_precompile_headers(vayu_core PRIVATE <nlohmann/json.hpp>)
endif()

# ============================================================================
# CLI Executable
# ============================================================================

if(VAYU_BUILD_CLI)
    add_executable(vayu-cli
        src/cli.cpp
    )

    target_include_directories(vayu-cli PRIVATE
        ${CMAKE_CURRENT_SOURCE_DIR}/include
    )

    target_link_libraries(vayu-cli PRIVATE
        vayu_core
        httplib::httplib
        nlohmann_json::nlohmann_json
    valijson
        vayu_warnings
        vayu_sanitizers
    )
    if(NOT MSVC)
        target_precompile_headers(vayu-cli PRIVATE <nlohmann/json.hpp>)
    endif()

    # Not optional on Windows - see vayu_embed_windows_manifest above.
    vayu_embed_windows_manifest(vayu-cli)

    install(TARGETS vayu-cli RUNTIME DESTINATION bin)
endif()

# ============================================================================
# Engine Daemon Executable
# ============================================================================

if(VAYU_BUILD_ENGINE)
    add_executable(vayu-engine
        src/daemon.cpp
        src/http/server.cpp
        src/http/managed_listener.cpp
        src/http/request_log.cpp
        src/http/mock_activity.cpp
        src/http/routes/health.cpp
        src/http/routes/config.cpp
        src/http/routes/workspace.cpp
        src/http/routes/collections.cpp
        src/http/routes/requests.cpp
        src/http/routes/examples.cpp
        src/http/routes/trash.cpp
        src/http/routes/specs.cpp
        src/http/routes/spec_sync.cpp
        src/http/routes/spec_match.cpp
        src/http/routes/spec_diff.cpp
        src/http/routes/spec_describe.cpp
        src/http/routes/spec_bind.cpp
        src/http/routes/spec_export.cpp
        src/http/routes/postman_export.cpp
        src/http/routes/run_export.cpp
        src/http/routes/reorder.cpp
        src/http/routes/environments.cpp
        src/http/routes/client_certificates.cpp
        src/http/routes/file_roots.cpp
        src/http/routes/file_grants.cpp
        src/http/routes/globals.cpp
        src/http/routes/runs.cpp
        src/http/routes/execution.cpp
        src/http/routes/compose.cpp
        src/http/routes/metrics.cpp
        src/http/routes/scripting.cpp
        src/http/routes/script_types.cpp
        src/http/routes/import.cpp
        src/http/routes/import_mcp.cpp
        src/http/routes/diagnostics.cpp
        src/http/routes/oauth.cpp
        src/http/routes/oauth_authorize.cpp
        src/http/routes/cookies.cpp
        src/http/routes/mock_issuer.cpp
        src/http/routes/inbox.cpp
        src/http/routes/events.cpp
        src/http/routes/changes.cpp
        src/http/routes/mock_server.cpp
        src/http/routes/elements.cpp
    )

    target_link_libraries(vayu-engine PRIVATE
        vayu_core
        httplib::httplib
        vayu_warnings
        vayu_sanitizers
    )
    if(NOT MSVC)
        target_precompile_headers(vayu-engine PRIVATE <nlohmann/json.hpp>)
    endif()

    # Not optional on Windows - see vayu_embed_windows_manifest above. This is
    # the binary the installer ships, so .github/check-windows-deps.py verifies
    # the manifest actually survived into the artifact.
    vayu_embed_windows_manifest(vayu-engine)

    install(TARGETS vayu-engine RUNTIME DESTINATION bin)
endif()

# ============================================================================
# Tests
# ============================================================================

# The suite's source list, its registration guards and its CTest discovery live
# in `tests/CMakeLists.txt` - see the note at the top of that file for why they
# are not here (#970: this file is a sanitizer-workflow trigger path, and the
# test list was the one tenant of it that every ordinary test-adding pull
# request touched).
if(VAYU_BUILD_TESTS)
    add_subdirectory(tests)
endif()

# ============================================================================
# Summary
# ============================================================================

message(STATUS "")
message(STATUS "Vayu Engine Configuration Summary")
message(STATUS "==================================")
message(STATUS "Version:        ${PROJECT_VERSION}")
message(STATUS "Build type:     ${CMAKE_BUILD_TYPE}")
message(STATUS "C++ Standard:   ${CMAKE_CXX_STANDARD}")
message(STATUS "Compiler:       ${CMAKE_CXX_COMPILER_ID} ${CMAKE_CXX_COMPILER_VERSION}")
message(STATUS "")
message(STATUS "Options:")
message(STATUS "  Build CLI:    ${VAYU_BUILD_CLI}")
message(STATUS "  Build Engine: ${VAYU_BUILD_ENGINE}")
message(STATUS "  Build Tests:  ${VAYU_BUILD_TESTS}")
message(STATUS "  ASan:         ${VAYU_USE_ASAN}")
message(STATUS "  TSan:         ${VAYU_USE_TSAN}")
message(STATUS "")
message(STATUS "Dependencies:")
message(STATUS "  CURL:         ${CURL_VERSION_STRING}")
message(STATUS "  QuickJS:      ${QUICKJS_FOUND}")
message(STATUS "")
