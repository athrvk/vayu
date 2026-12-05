#pragma once

/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @brief The `VAYU_PLATFORM_*` macros and nothing else (#4187). A header that
 * needs only the conditionals includes this, not `platform.hpp`, so it does
 * not pull in that header's standard includes. Carries no `#include`;
 * `version_isolation_test.cpp` holds that and the `constants.hpp` side.
 */

// Macros, not an enum: every consumer is a preprocessor conditional
// (`#if VAYU_PLATFORM_WINDOWS`), which an enum cannot serve.
// NOLINTBEGIN(modernize-macro-to-enum)
#ifdef _WIN32
#define VAYU_PLATFORM_WINDOWS 1
#define VAYU_PLATFORM_UNIX 0
#define VAYU_PLATFORM_MACOS 0
#define VAYU_PLATFORM_LINUX 0
#elif defined(__APPLE__)
#define VAYU_PLATFORM_WINDOWS 0
#define VAYU_PLATFORM_UNIX 1
#define VAYU_PLATFORM_MACOS 1
#define VAYU_PLATFORM_LINUX 0
#elif defined(__linux__)
#define VAYU_PLATFORM_WINDOWS 0
#define VAYU_PLATFORM_UNIX 1
#define VAYU_PLATFORM_MACOS 0
#define VAYU_PLATFORM_LINUX 1
#else
#define VAYU_PLATFORM_WINDOWS 0
#define VAYU_PLATFORM_UNIX 1
#define VAYU_PLATFORM_MACOS 0
#define VAYU_PLATFORM_LINUX 0
#endif
// NOLINTEND(modernize-macro-to-enum)
