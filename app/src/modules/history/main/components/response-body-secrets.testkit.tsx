/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * What the History cards' response-body suites share (#4147): the body editor's text and a base64
 * spelling. A suite mocks `@/components/shared/CodeEditor` with a `data-testid="code-editor"` element,
 * since Monaco does not run under jsdom and the body's text is the assertion, and spies on
 * `maskResponseBodyFields` in a `vi.mock` of its own (a mock factory is hoisted above this file's
 * imports, so it cannot call a helper from here).
 */

import { screen } from "@testing-library/react";

/** The body editor's text: the last editor on screen, after any request body's. */
export const drawnBody = () => screen.getAllByTestId("code-editor").pop()?.textContent;

export const base64Of = (text: string) => btoa(text);
