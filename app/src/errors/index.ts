/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/** Central export for the error-handling utilities. */

export { ErrorBoundary, type BoundaryFallbackProps } from "./ErrorBoundary";
export { logError, logApiError, type ErrorContext, type ErrorSeverity } from "./error-logger";
