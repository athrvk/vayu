---
description: >-
  The Vayu desktop app's one Monaco wrapper: loading, shared options, keyboard, labels, models and theme.
---

# Shared Code Editor (`components/shared/CodeEditor.tsx`)

The single wrapper around Monaco. Every shared editor setting lives here so it
changes in one place, and it is also where Monaco is *loaded* - `ensureMonaco()`
on first mount, a skeleton until it resolves (`lib/monaco-setup.ts`, described
under [GraphQL Library](graphql-library.md)).
The other half of its job is making an editor behave like the rest of the app,
because Monaco's defaults are not this app's and there are a dozen mount sites
to keep from each answering that separately (#938, #1213).

It reads the editor preferences from the client settings store and draws the
shared `{{variable}}` and time cards, so it is a composite rather than a
`components/ui` primitive: it is imported by its own path,
`@/components/shared/CodeEditor`, and no barrel re-exports it, which keeps the
stores off the graph of every file that imports a `Button`
([Import layering](../architecture.md#import-layering)). A test that renders a
consumer replaces it with `vi.mock("@/components/shared/CodeEditor")`.

**Keyboard.** `lib/editor-chords.ts` binds the first four on every instance, and
`useEditorVariableTokens` the last on the editors that paint variable tokens:

- **The two send chords** (⌘↵, ⇧⌘↵), re-dispatched on `document.body` for the
  one window handler to decide. Monaco owns Enter and `ownsEnterKey` excludes
  editors from that handler on purpose, so without the bridge ⌘↵ inserted a
  newline in the body, GraphQL and script panes.
- **⌘I**, the context-bar toggle, for the opposite reason: Monaco binds
  CtrlCmd+I as a secondary `triggerSuggest` keybinding on every platform and its
  keybinding service stops what it resolves, so the chord died at the editor
  instead of reaching `Shell`'s bubble-phase listener. S, W, B, `,`, the digits
  and the ⇧ view chords really are unbound in the standalone editor and arrive
  on their own.
- **⇧⌘M, the way out.** Monaco's Tab indents, which is right for a code editor
  and a keyboard trap for anyone who reached one by tabbing (WCAG 2.1.2).
  Monaco's own exit, `editor.action.toggleTabFocusMode`, cannot simply be
  advertised: it is Ctrl+M, which on macOS means ⌃⇧M - a modifier `Chord` has no
  word for - while the ⌘M this registry *would* render is Minimize. So the app
  declares `LEAVE_EDITOR_CHORD` and the Keyboard Shortcuts panel lists it like
  any other. It moves focus to the first focusable element after the editor's
  container, walking backwards when the editor is the last thing on the page -
  never to the container itself, whose textarea the next Tab would walk straight
  back into.
- **⇧⌘D, the variable under the cursor** (issue #1220). A `{{token}}` in a
  Monaco editor is painted text, not a `role="button"` a Tab can reach, so the
  mouse route into its popover (⌘/Ctrl-click) has no keyboard twin to inherit.
  `EDIT_VARIABLE_CHORD` is that twin: it reads the caret's own position, and it
  is bound where the token decorations are - per editor, in
  `useEditorVariableTokens` - because which variable to open is a question only
  the editor holding the caret can answer. Registered only where variables are
  painted, so a read-only viewer never carries it - not even one whose times
  are underlined, which have nothing for a chord to open. A script editor does (issue
  #1220 script support): the caret on a `pm.<accessor>.get(...)` argument or a
  `replaceIn(...)` template opens the popover the same way a body token does;
  on a bare `{{name}}` it does nothing, the same guard that keeps a plain click
  from opening one - there is no stored variable behind a mention the script
  never reads.

**A read-only editor has no trap to escape**: `tabFocusMode` is simply on for
it, Tab having nothing to indent in text nobody can type into, so it shows no
hint. The binding is still registered there, redundantly - one `addCommand` on
every instance is cheaper to keep true than a `readOnly` branch threaded through
the bridge. Editable editors keep Tab and show a `Kbd` hint naming the chord
*while they hold focus* - at the moment it is wanted, rather than as a standing
badge over a dozen panes. The hint is the app's one surface floating over
Monaco's own canvas rather than a declared app surface, so it carries
`border-border-strong` explicitly: there is no `--rule` for `border-rule` to
inherit, and neither theme's `--popover` separates from the editor background on
its own.

**A read-only editor draws every column** (#3140). It passes
`stopRenderingLineAfter: -1`; Monaco's default of 10,000 columns leaves the rest
of a line undrawn, which cut a minified response off mid-token. An editable
editor keeps the default, and a caller's `options` override either.
`CodeEditor.long-lines.test.tsx`.

⌘K is not bound here at all. It belongs to `CommandPalette`, on the capture
phase, which both prevents **and stops** it: preventing alone left the event in
flight, and Monaco - which treats ⌘K as a chord *leader* - entered chord mode
behind the open palette, so the next keystroke answered "not a command" in its
status bar.

**`ariaLabel` is required.** Monaco's default accessible name is "Editor
content", so a dozen unlabelled panes are one control to a screen reader. It is
per call site rather than derived from `language`, because two editors can share
a language and never a job (the GraphQL variables pane and a JSON body are both
`json`). The type holds the prop present; `CodeEditor.aria-label.test.tsx`
holds the labels non-empty and distinct, with a floor under the mount count so a
broken scan cannot pass vacuously. The two script panels take theirs from
`SCRIPT_VARIANTS`, the collection script tab from its `kind` - a scan cannot
follow either, which is the same limit that applies to class names arriving in
a variable.

**`path` is optional, and a shared editor needs one** (#3136). It names the
Monaco model the editor shows, with that model's undo stack, cursor and scroll.
An editor that serves several documents in turn (the request builder's body and
GraphQL panes, across request tabs) gives each its own, because a changed
`value` is applied to the model in hand as an undoable edit and undo would
otherwise restore another document's text. The library never disposes a model on
a path change, so whoever picks the paths ends them
(`useRequestModelLifecycle`). The request builder's paths are built by
`requestModelPath` in `modules/request-builder/utils/editor-models.ts`.

**Themed, not Monaco's default.** `theme` is `vayu-light` or `vayu-dark`
(#1321), never Monaco's own `vs` / `vs-dark` - both are defined once in
`lib/monaco-theme.ts`, inheriting the built-in theme's syntax colours and
repainting only the chrome (suggest list, find widget, hover card, context
menu) from the app's own tokens. Registration happens as Monaco composes
(`lib/monaco-setup.ts`), because an editor created before the app's
theme is defined falls back to `vs` and never revisits it; `useMonacoTheme`
then redefines the active theme whenever the mode or accent scheme changes,
from a `MutationObserver` on `<html>` rather than a React effect - `<Editor>`
is this component's child, and a child's effects run before its parent's.
`lib/monaco-theme.test.ts`, `CodeEditor.theme.test.tsx`, and the sixth case in
`monaco-setup.contributions.test.ts` guard it.
