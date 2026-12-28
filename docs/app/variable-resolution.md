---
description: >-
  How {{variables}} resolve in Vayu - the globals, collection chain and environment layers, precedence, and when resolution happens.
---

# Variable Resolution

Vayu resolves `{{variableName}}` placeholders at request-execution time using a layered
priority system. Higher-priority layers override lower ones; within each layer the last
write wins.

**Where resolution runs (since issue #226):** the **engine** owns
execution-time resolution - `POST /compose` interpolates and resolves
`inherit` auth, and every client executes the composed result
(`engine/src/http/request_composer.cpp`). The renderer keeps a **preview-only**
copy of the same rules (`app/src/lib/variable-resolution.ts`, consumed by
`useVariableResolver`) for tab titles, previews and the unresolved-token
painting. The rules on this page are the contract both implement, pinned by
the shared conformance fixture
(`engine/tests/fixtures/variable-resolution-conformance.json`), which the
engine's gtest suite and the renderer's vitest suite both drive.

**When a name resolves (decision D1 of #226, as amended by #2521).** A
`{{name}}` is resolved at compose, **except where a pre-request script can
change its value**: then it is resolved after that script runs, against the
scopes as the script left them, and before the send - Postman's order. A
pre-request script is an enabled, non-blank `script.pre` on the request or on a
folder or collection above it (`script.pre` only; a `script.setup` does not
count). `POST /compose` decides that from the composed `elements`, with no flag
from the caller. For such a request it leaves every name a scope answers
written as `{{name}}` and lists the names in the response field
`deferredVariables` (sorted, omitted when empty); the send resolves them in
`resolve_residual_tokens`, one pass, the same resolver. A request no
pre-request script runs before is composed exactly as it always was: resolved
once, at compose, and the value is finished text. **A collection run widens the
rule to the whole plan**: when any step carries an enabled, non-blank element
that writes a variable before some send (`script.pre`, `script.post`,
`script.setup` or any `extract.*`, on the request, a folder or the collection;
not `script.teardown`, which runs after the last send), every step defers its
scope names the same way, scripted or not, so a later step's `Bearer {{token}}`
sends the token an earlier step's test script or extractor stored in this run.
A plan with no such element resolves at compose. Whatever a script does, these
resolve at compose exactly once: `{{data.*}}` and a bound row's bare column
names (the bind owns them), `$` names (a generator is generated once, the
iteration identity is bound), a name whose value reaches one of those, and a
file path (a script can never choose which file is sent). The rest of this page
says what each case means in detail; the engine's `POST /compose` contract is
[`deferredVariables`](../engine/api-reference/compose.md#deferredvariables).

**A third reader, MCP (issue #1207):** the same rule set is served as the MCP
resource `vayu://variables/resolution`, and the `resolve_variables` tool
answers which definition wins for a given collection/environment context and
every definition it shadowed. See
[MCP - Variables](../engine/mcp/saved-data.md#variables).

**One matcher in the renderer.** `{{name}}` is recognised by
`VARIABLE_PATTERN` in `app/src/constants/variables.ts` and nowhere else -
import it (or `containsVariableToken` / `isVariableToken`, which wrap the two
boolean questions) rather than writing the literal again. The app had four
identical copies before issue #227, and copies are how a preview drifts from
what `/compose` will substitute without anything failing. The C++ side is the
one legitimate other copy, and the conformance fixture is what holds it to
this one. `constants/variable-pattern-single-source.test.ts` fails on a fifth.

**Malformed stored data (the D17 rules, decided in #226).** A definition whose
`enabled` is **absent** (or not a boolean) counts as **enabled** - only an
explicit `enabled: false` disables. A stored `value` that is not a string reads as
its JSON text (#3245): a number or boolean as `5` / `true`, an object or array
as compact JSON (`{"a":1}`), and `null` as the empty string. The Postman
environment export writes the same text. One rule, both sides: the engine enforces it in
`parse_variables`, the renderer in `lib/variable-resolution.ts`, and the
fixture varies both fields so a divergence cannot hide.

**A variable's name is what the token spells, trimmed (#3251).** `{{ host }}`
looks up `host`: the engine cuts spaces, tabs, CR and LF from both ends of the
token's text before the lookup (`trim_variable_name`,
`engine/src/http/request_composer.cpp`). A stored name that is blank or differs
from its trim - `" host"`, `"host "` - could therefore never be referenced, so
the engine refuses to store one: `POST`/`PUT /environments`, `POST /globals` and
`POST`/`PUT /collections` answer `400` naming the key
([accepted field shapes](../engine/api-reference/resource-writes.md#accepted-field-shapes)). A
space or dot *inside* a name (`my var`, `a.b`) is a name like any other. An
import trims the names it reads and skips a row whose name trims to nothing, so
a padded row in a document never fails the import. The variables table trims a
name when it is saved and holds back a row that has no name or repeats one, so
it never sends the engine a key it would refuse (`variableRowNames.ts`).
Variables a script writes (`pm.environment.set`) are not checked here.

## Priority order (lowest → highest)

```
Globals  <  Collection chain (root → leaf)  <  Active environment  <  Bound data row (bare column names)
```

A variable set in the active environment always wins over a collection variable, which
always wins over a global. The fourth tier exists only **while a data row is
bound** - a data-driven collection run, a load run given rows, or a single send
bound to one row (issue #1007). With no dataset the ladder is the three-tier
one it has always been; a bare name resolves exactly as it did before this
tier existed.

The Variables pane's info banners (`EDITOR_CONFIGS` in
`app/src/modules/variables/main/VariableTableEditor.tsx`) state this ladder for
each scope, and the sidebar's section order (Globals, Environments, Collections)
is not precedence; check an edit to either against the other (issue #1880).

### `data.*` is reserved, and sits outside this order

`{{data.column}}` addresses a column of a collection run's data file (issue
#402), and it is **not a fourth tier above the three**. It is a reserved
namespace, disjoint from them: `{{data.id}}` and `{{id}}` are different names,
so a data set can neither shadow nor be shadowed by a variable, and attaching a
data file to a collection cannot change what its other tokens resolve to. That
is what dissolves the precedence question rather than answering it, and
nothing about it changed.

**A bound row's bare column names are a different rule, and they *are* a
tier** (issue #1007). Postman binds a dataset's columns to bare names -
`{{username}}`, not `{{data.username}}` - so an imported data-driven
collection is written that way, and Vayu answering `{{username}}` from the
scopes (or from nowhere) sent a request the file's author never wrote. While a
row is bound, that row's own column names answer a bare `{{username}}` **above
the active environment** - the ladder in the section above. A column the row
does not carry is not a bind failure: the name falls through to the scopes
exactly as it would with no dataset at all, which is what lets one script or
one request work both with and without a data file.

**Mechanically, neither spelling is substituted by composition.** A plan is
composed once, before any row exists to bind - so composition can no more
substitute a bare bound column than it can substitute `{{data.username}}`. It
**defers** the token instead, leaving it written exactly as it stands, and the
per-row bind (`core::apply_data_template`) is what joins *both* spellings
against the row, through the same walk. That is what makes the two rules cost
nothing extra to keep consistent: a bare column gets the identical JSON/XML
escaping, the identical missing-column refusal, the identical null-cell
refusal, and the identical header CRLF/NUL and header-collision refusals that
`{{data.column}}` has always had. There is no second, looser substitution path
for the bare spelling - see [Data-Driven Runs](data-driven-runs.md) for what
those refusals say.

**Which bare names a bind owns travels as a set of names, never values** - the
engine fills it wherever a dataset is known (a collection or scenario run's
plan, a single-request load run, a single send carrying one row), and a client
composing ahead of a run of its own states it explicitly as the `dataColumns`
field of [`POST /compose`](../engine/api-reference/compose.md#post-compose): an array
of the data file's column names, absent or `null` meaning no dataset and
composition exactly as before.

Nothing in the tables above resolves a `{{data.column}}` token. Both resolvers
- the engine's `resolve_template` and the renderer's `resolveTemplate` - leave
it written exactly as it stands, because only a scenario run's iteration knows
which row is bound; the run's worker substitutes it immediately before each
send. A `data.*` token in an ordinary Send therefore reaches the wire as
written: there is no row. `{{data.}}` with nothing after the dot names no column
and follows the ordinary unknown-name rule instead - which since #1009 also
leaves it written as it stands, for a different reason.

**The UI paints it as its own state, not as a broken variable.** Unresolved is
the accurate word for what the resolvers do with the token, but it is the wrong
thing to *show*: the builder does not render `{{data.email}}` red, hover it to
"not defined", or offer to create a variable of that name - which, the
namespace being disjoint, can never answer for the column. So a `data.*` token
gets the muted run-time treatment (`RuntimeToken`) and a tooltip naming the run's
data file, and no surface offers to create one. See
[Shared Variable Input](COMPONENTS/shared-variable-input.md#shared-variable-input-componentssharedvariableinput)
for the token states.

A **collection run** is the one place that reading is not left to the user: a
run started without a data file whose plan still carries a `data.*` token is
refused with a `400` naming the step and the token, rather than sending the
literal text once per iteration (issue #415). The single Send above keeps its
behaviour - a token someone typed into a request they are editing is not yet a
run.

The conformance fixture pins all three cases, so the two resolvers cannot
drift on them. See
[api-reference/scenario-runs.md](../engine/api-reference/scenario-runs.md#scenario-runs) for what the
engine does with the token once a row exists.

### `$vu` and `$iteration` are reserved too, for the same reason

`{{$vu}}` and `{{$iteration}}` name the run that is executing - which virtual
user this request belongs to, and which of that user's iterations it is (issue
#994). They are spelled like a dynamic variable and behave like `data.*`: both
compose-time resolvers leave them written exactly as they stand, and the
executor substitutes them immediately before each send, because the value
belongs to the iteration rather than to the request. A *script* resolves them
(issue #1057): `pm.variables.replaceIn("{{$vu}}")` renders the number the
request beside it was bound with, since by then the send has one - see
[the scripting docs](../engine/scripting/index.md).

Being reserved is what makes them bindable at all. A variable someone happens
to name `$vu` does **not** answer for the identity - unlike `$guid`, where a
scope of that name wins (rule 1 below) - because a scope that could answer would
substitute one value at composition and leave every iteration of the run sending
it. That is the one thing these names exist to prevent. The two names are
matched exactly, so `{{$vus}}` is an ordinary unknown `$name` and keeps its
braces.

**The UI paints them as their own state too** (issue #1101), for the reason the
`data.*` paragraph above gives and one more. Painting
`{{$vu}}` red, hovering it to "not defined" and offering to create a variable of
that name would be the one offer that is guaranteed to change nothing, since the
resolver answers the identity ahead of every scope. So they get the same muted
`RuntimeToken` treatment, noted `not generated here` to tell them from the
generator beside them, and no surface offers to create one. `{{$vus}}` keeps the
red paint, which is what makes the near-miss visible.

What they resolve to depends on the shape of the run, and every shape has an
answer:

| Where | `{{$vu}}` | `{{$iteration}}` |
|---|---|---|
| A collection load run | the virtual user's own number, 1-based | that user's iteration, 0-based |
| A single request under load | `1` | the submission's index, 0-based |
| A collection run in design mode | `1` | the pass, 0-based |
| A single Send | `1` | `0` |

**A single request repeated is one user's iterations**, however many are in
flight: `concurrency` says how many of them overlap, which is a different
question from how many users there are. Virtual users that differ from one
another are a collection load run's shape, and that is the run where `{{$vu}}`
spans more than `1`. A run that needs distinct values per request without a
collection uses `{{$iteration}}`, which is unique per submission - and is the
same counter the data-row cursor claims from, so iteration *i* binds row
*i % rows* and a script cannot be told it is on iteration 3 while holding row
1's values.

**Every bindable field binds, credentials included** (issue #1055): the URL,
header names and values, the body and both halves of every form field, each
escaped for the document it lands in - and a basic-auth username, a bearer
token or an api key. A credential is encoded when the request is built, so one
carrying either name defers that build and is bound before `apply_auth`
encodes it, which is the same order a `{{data.*}}` credential has always taken.
A credential holding a name only a variable scope answers defers the build
too, and is applied after the pre-request script (issue #2473) - on a Send, on
each step of a collection run (design or load), and on a single-request load
run that declares `requestElements` - with any row bound into it first.
A run does not need a data set for it: the identity comes from the iteration
rather than from a row, so `user-{{$vu}}` binds on a plain load run exactly as
it does on a data-driven one. OAuth 2.0 is the exception for a row or the
identity, and it is refused by name rather than sent wrong - its token is
acquired against the token endpoint, never bound per iteration.

### D18 - a bound row's bare column names outrank the environment

This repo labels the decisions #226 recorded D1, D2, D16, D17. This one is
new, and it is not from #226: recorded here as **D18** (issue #1007).

**What it costs.** #402 deliberately bought the property that attaching a data
file to a collection cannot change what any existing token resolves to -
`{{id}}` and `{{data.id}}` were guaranteed different names, full stop. D18
trades part of that away: a collection whose data file happens to have a
column sharing a variable's name now resolves that name differently while a
row is bound than it does on a plain Send. That is a real, deliberate
narrowing of #402's guarantee.

**Why it is worth it anyway.** The owner's standing direction prefers Postman
compatibility here: Postman binds a dataset's columns bare, so every imported
data-driven collection is already written `{{username}}`, and #402's guarantee
was making every one of those requests send the literal token instead of the
row's value (see [`{{data.*}}` puts the row into the request
itself](../engine/api-reference/scenario-runs.md#scenario-runs)). A collection that never
attaches a data file, or whose columns share no variable's name, pays nothing.

**Why the reserved `data.*` spelling is kept too.** `{{data.username}}` still
addresses the column even where no row is bound, still refuses a header a
value would forge with the same message, and can never collide with a
same-named variable - it is the collision-proof spelling for a request written
by hand, or shared with people who are not relying on Postman muscle memory.
D18 does not replace it; it adds the bare spelling beside it, at Postman's
position in the ladder.

**Why the deferral is what makes both work at once.** Composition already had
to leave `{{data.*}}` unresolved, because a plan is composed once and a row is
bound per iteration - D18 gives a bare bound column the identical treatment,
so both spellings reach the same bind-time join and the same refusal rules.
Nothing about the two rules can drift, because there is only the one path that
substitutes either of them.

**What the builder's preview shows now (issue #1062).** With a row picked, a
Send previews the bind as well as the composition: a bare `{{username}}` and
the reserved `{{data.username}}` both show the row's own cell - the URL bar's
preview line, the params and body previews, every key-value row, and resolved
auth - above the environment, the tier this section names. That is what the
send is about to put on the wire, not composition's guess at it.

**A pick lasts until a Send that does not carry it.** Send and the send chord
both send *without* a row, so the pick is cleared by one: a row left standing
across a plain Send would put the file's value in every preview beside a request
that had just gone out with the environment's, which is this same disagreement
arrived at from the other side. Nothing else *clears* it - the picker's memory
still survives a tab switch and a return (issue #659), because neither of those
is a send. Closing the request's tab does drop it, which is not the same act: it
ends the memory rather than unbinding the row, and it is what bounds a map the
provider would otherwise hold for the life of the session (issue #1271, see
[`state-management/request-builder-context.md`](state-management/request-builder-context.md#requestbuildercontext---the-headers-a-setting-added)).

**Why the renderer can show this and composition cannot.** A plan is composed
once, before any row exists to bind, so composition still defers both
spellings exactly as above. The preview goes further only because it holds
something composition never does: the picked row itself, threaded from
`RequestBuilderProvider`'s per-request row memory into
`useVariableResolver({ boundRow })`. With it, `resolveString` reads
`resolveTemplateWithRow` (`app/src/lib/variable-resolution.ts`) instead of
`resolveTemplate` - the send's own three passes restated (composition with the
row's columns kept, the bind, and the pass that answers a token a cell's text
carried), not a second rule invented for the preview. A collection run, a load
run and a scenario step still bind their row during the run itself, so nothing
about them changes: this is the one caller, a single Send, that now happens to
hold the row before the request goes out.

**A cell previews escaped for its field, exactly as the bind writes it (issue
#2639).** The bind does not substitute a cell raw: inside a JSON string it is
escaped, in an XML body it is escaped for the position it lands in, in a URL it
is encoded for the component it lands in, and a cell inside an XML comment or
processing instruction, or a line break bound into a header, refuses the row.
The preview applies the same rule (`lib/data-bind-escaping.ts`, held to the
engine's bind by `engine/tests/fixtures/data-bind-escaping-conformance.json`):
each panel says what kind of field it previews - `bodyFieldContext` maps the
body mode the way the engine's `body_context` does, and the Headers table
passes `header` - through `resolveField`. A refused token previews as itself,
with the reason beside it: a warning above the Body tab's Resolved view, a line
under the key/value peek. **A token a scope answers is not escaped.**
Composition writes an environment's value as typed in every field, so
`{{greeting}}` holding `say "hi"` previews, and is sent, as `say "hi"` inside a
JSON string; only what the row supplies is written for its field.

**The paint stays the accent; the popover now says why (issue #1064).** The
token *state* `VariableInput` paints is unchanged: a bare name still paints as
a bound column only where no scope defines it, and a shadowed bare name still
paints as the variable, in the same accent it always has. The accent stays,
and the explanation is what moves.
Opening `VariablePopover` on a shadowed name while a row is picked names
the row as the origin - unstruck, above the definitions it beat, which render
struck beneath it exactly as any other shadowed definition does - so the
popover states plainly that the row's cell, not the environment's value, is
what the send will use. The hover tooltip reads the same way, from the same
origins list, because hovering and clicking are two readings of one token and a
token that answers them differently is worse than one that answers both
wrongly. Enter and Space on a focused token are a third way into the same
popover rather than a fourth reading of the origins (issue #1215): the token is
a `role="button"` in the field's roving Tab strip, and what opens is the control
this paragraph describes, unchanged. The body and GraphQL editors answer the
same way over their own tokens - a third reading of one answer, not a second
one, so a token means the same thing whether it sits in a single-line field or
in the body beneath it - but no longer through a Monaco hover provider. Since
issue #1320, `EditorVariableTokensProvider` draws the app's own tooltip card
there instead, over the token's rectangle, from the same `getVariableOrigins`.
That provider is mounted inside the builder rather than registered per
language outside it, so the bound row reaches it the ordinary way, through
`useVariableSupport`, with nothing left to read from `bound-row-store`
directly the way the tab strip still does (issue #1074); without that the
editor would rank the scopes while the field one line above ranks the row over
them, which is the disagreement this paragraph exists to forbid.

A name that **no** scope defines but the row does is the same claim in the other
direction, and it stops being reported as undefined: the destructive red (with
its wavy underline) states a token that reaches the server with its braces still
on, and this one does not. The chip reads `row`, the popover names the column,
and a create offer - still worth making, since the variable answers every
row-less send - says what the row already answers rather than implying the token
is unanswered.

**What the tab strip shows, and how the row reaches it (issue #1074).** A tab's
title resolves through one list-wide `useVariableResolver()` in
`app/src/components/layout/tab-descriptors.ts` - the strip has to know each
label before it can decide how many fit, and a hook inside a map is a variable
number of hooks - so the strip is the one preview surface that is not below the
builder's provider and cannot take the row off its context. Left alone it
labelled a tab from the environment while the bar one row beneath it showed the
file's value, which is the same one-bind-two-answers split as above wearing a
different coat.

A tab titled from its URL resolves it as the Params panel's **Sends** line does
(issue #2637): `modules/request-builder/utils/sends-url.ts` is the one function
both call, so a `:name` path row's value fills its segment, a value is encoded
by the part of the URL it lands in, and `disableUrlEncoding` leaves it as typed.
The function returns the URL that reaches the server (#3425): the fragment is
cut, since libcurl never sends it (a `#` inside a `{{token}}` is not one), and
the auth's query parameter, then a GraphQL GET's document, are appended in the
engine's order (#3437). The parameter is an API key placed in the query, the
request's own or an inherited one, as the engine's `append_query_param` writes
it, or an OAuth 2.0 token placed there (`tokenPlacement: "query"`, named by the
config's `queryParamName`, `access_token` when that is empty, read from the
nested `config`), drawn as a fixed stand-in because the token is fetched at
send. The document is the body of a GET in the GraphQL mode, which the engine
sends as query parameters and no body; its `{{token}}`s are resolved before it
is encoded, as the engine resolves them before it builds the query. The `auth`,
`method` and `body` inputs are the Sends line's alone: the tab title omits them
so a title never carries a key, a token or a query, and keeps the fragment cut.
The `{{token}}`s in the key, its value, the token's name and the document resolve like the URL's, and a name a script defers stays written.
The resolution also answers the secret it appended (`SendsResolved.secret`: the key's value, or the token's stand-in), which the line masks whatever its variable's secret flag, so a key is never resolved twice and a generator in it does not reroll.
The title then shows only the path, through `pathLabel`, which decodes it, so `a%20b` still reads `a b`.

A secret variable's value is hidden wherever the app draws an exchange, by value and whatever the name of the field that holds it, by one masker over `collectSecrets` (`utils/secret-display.ts`, #4016, #4057); `ResponseState` and a stored trace keep the true text. A failed Send's error text is a plain string (no cut flag), and `ClientErrorView` draws no URL (#4154).
The one rule covers the request half (URL, header values, body), the response body (below), every header value the server sent back (the final response's and each followed hop's, a hop's URL too: a server that redirects to a URL carrying the value has echoed it) and the text a script printed (a `console` line, the error it threw), which has no exception for being the script's own.
Surfaces: the Params SENDS line, the Body tab's Resolved view, the Response pane's Body, Raw, Headers, Cookies and Console tabs and a failed Send's error text, script request rows, History's step cards (headers, body, error) and a load run's sampled responses (headers, body), all as `••••`; the Console's rows (bodies too) as `<redacted>`; a step's script lines and errors are the pane's sections.
A script's and an assertion's own words are masked wherever they are drawn (#4170): a run's tally messages and console sample (the Elements card, the Test validation card's replay console, the Steps tab), the Setup / teardown row's reason and a script request's error.
So are test, element and schema messages (the Tests tab, a step card, a load report's failed tests and sampled schema failures) and a refused stream's toast, whose response keeps the true text for the pane to mask.
A step card (History), a step row (Console), a collection load run's sample card (by its stamped `requestId`, #4178) and a Steps tab step whose rows carry script text mask against the step's request's collection chain through `StepScope` (#4175), so a nested collection's secret is hidden.
Else they mask against the run's collection (loading, gone or unstamped). A lifecycle row, its collection; a single-request load run, its request's (#4177). A load sample's and a Console step row's error text, the live-region text and `AUTH_FAILED` toast are masked too (#4158).
The inbox draws a capture's URL, headers, body and Raw text (with Copy and Download), each list row's path and query, and the path Copy capture for agent copies and the capture notification names (#4180) as `••••` as well, against the globals and the active environment: a capture names no collection (#4016). A stored run's since-rotated value is not masked.

**A response body is masked too** (#4147): a server that echoes a token in its reply has disclosed it. The Response pane masks it once (`useMaskedResponseBody`, `request-builder/hooks/`) with `maskStoredText(masker, text, bodyCapped || bodyTruncated)`, so a body a cap went through is masked at its tail like a stored frame. The pane's eye [shows it](COMPONENTS/request-builder.md).
`body` and `bodyRaw` are masked as text, a base64 body's `rawBytes` bytewise (`maskStoredBytes`: each spelling as its UTF-8 and Latin-1 bytes, the placeholder written as UTF-8). That one derivation feeds the Body tab (Pretty, Raw, the HTML preview, an image drawn from its bytes, the MCP result view), the Raw tab's `<` half, and Copy and Download.
So a copied text or a saved file holds no value the pane hides. It is taken before the `LARGE_BODY_BYTES` cut and every length read, so a value straddling the cut leaves no prefix. A script request row masks its response body the same way, cut by `bodyCapped || bodyTruncated`; the session Console does too (`console-rows.ts`: a Send's and a script request's body, before the ring cuts it).
The memo is keyed on the field identities, the cut flag and the masker, so a 2 MB body is searched once, no size threshold leaves a large one unmasked. Save as example, a baseline and a replay read `ResponseState`, which keeps the true body. The Examples tab masks a saved example's body and headers when drawn; Save as example warns when it stores one (#4167), a stream's body by its rule (#4232).

**A stream's events are masked too** (#4166): a server that echoes a token in an SSE `data:` line has disclosed it, as one that echoes it in a body has. The Events tab's rows (`data`, `event`, `id`, `text`) and its Text view's reply and error callouts, live and stored, and the Events tab of a History step card and a load run's sampled response, draw it as `••••`.
Each event is masked by the same masker, then by the MCP server's rule for a secret split across events, from the same code (`maskSplitSecrets`, `lib/split-secret-mask.ts`): through the joined text where the events carry `text` (a stream text path), by each run of four or more of its characters where they do not ([secrets](../engine/mcp/secrets.md#secret-values) states the rule).
The reply, and a stored list's last event, are masked as cut text when the stream did not end whole: the server did not close it (`completed`), the list is a prefix (`eventsTruncated`) or a cap cut the body it is parsed from. The pane masks a live list once per batch and only as far back as a new event reaches (`useShownStreamEvents`); `ResponseState` and the store keep the true events.
A stored stream's body, the text its events are parsed from, takes their rule with their masking (#4174, `maskStreamBody`) in the pane's Body and Raw tabs, a History card's body and a Console Send row: a frame whose `data:` line an event maps to reads as that event's masked `data`.
The rest, a body whose events do not map, its bytes, and the Examples tab's body of a saved `text/event-stream` example, which keeps no events, are masked by each run of four or more characters; any other example body by whole values.

**A stored frame the engine cut is masked at its tail too** (#4060). The engine caps the body half of `request.rawRequest` at `maxTraceBodyBytes` and marks a cut `request.rawRequestTruncated` (a script request's `request.body` has `bodyTruncated`), so the app carries it as `ResponseState.rawRequestTruncated`.
A secret straddling the cut leaves a prefix of itself that no whole-value match finds, so `applyCut` (`createSecretMasker`) also masks the longest tail of the text that is a non-empty prefix of any spelling of a secret (raw, percent-encoded, JSON-escaped, a cut inside `%20` included).
It scans after and before the whole-value masking and keeps the result that shows fewer characters (a secret that is a prefix of another defeats one scan, a straddling one the other). One character is enough, with no minimum length: over-masking an ordinary character that equals a secret's first, at a cut, is accepted; showing part of a secret is not.
A cut ending in anything else is drawn as stored, a text that was not cut is never touched, and the stored text stays raw. The restore funnel also sets the flag from `bodyTruncated` for a row that stored no frame (the Raw tab rebuilds one from the cut body) or predates the marker.
A row from before the marker is covered only when its `body` was cut too: a legacy multipart row whose wire frame was cut with no `bodyTruncated` still shows its prefix. The Raw tab, the Console's request body and a script request's body read it (`maskStoredText`, `utils/secret-display.ts`); the MCP server masks the same tail ([secrets](../engine/mcp/secrets.md#secret-values), #4142).
The MCP server masks a stored `body` cut by `bodyTruncated` or by `bodyCapped` (the engine stopped reading at `maxDesignResponseBodyBytes`, #4144) alike.
A text the engine cut in band ends with its marker, not with the prefix: a script's tally message or console line ends `...[truncated]`, a schema failure message `...`. `maskDrawnText` (`utils/secret-display.ts`) masks the text before the marker with `applyCut` and keeps the marker (#4170).

The row crosses that boundary through `bound-row-store.ts`: one slot, holding the row the open builder is bound to **and the id of the request it is bound for**. One slot, not a map: the builder binds a row only for the request it is showing, and publishing a row per remembered index would publish rows out of a file that is no longer the one loaded.
The id makes a reader check rather than assume, so a slot left standing cannot relabel the next tab. It is never persisted and is cleared when the builder unmounts: rows must not outlive the send that uses them (#601).

`resolveString` takes the row as an optional second argument for this one caller. Every other caller names its row once, as `useVariableResolver`'s `boundRow` option, because it resolves for a single request; the strip resolves for all of them at once and so has to say which row per call.

The same holds for the collection scope: an optional third argument, `resolveString(input, row, collectionId)`, resolves that one call in a collection chain other than the hook's own (none, for the strip). The strip passes each request's own collection, so an unnamed request under a collection-scoped base URL is titled by its path (#3686).

### Which contract answers for a request: nearest declared ancestor

A collection can **declare** the columns its data files carry (the Data tab,
issue #599). Which declaration applies to a given request is a chain answer, and
the rule is the variable chain's own read backwards: **the nearest declared
ancestor, leaf to root** (`resolveDataContract` in `lib/data-contract.ts`). A
request in a sub-collection run recursively under a parent binds the parent's
data, so when the sub-collection declares nothing the walk finds the parent's
contract - and when it declares its own, its own wins, exactly as a leaf
variable shadows an ancestor's.

A collection that declared a contract and then cleared it holds `{}`, which is
how "no contract" is spelled, so the walk treats it as transparent rather than
as a contract of zero columns - an empty declaration cannot shadow a working one
above it.

This is what makes the token states possible: with a contract in scope,
`{{data.email}}` is *checkable*. A declared column paints informationally, a
column no contract in scope declares paints **amber** (double-underlined, so it
stays apart from a close accent, #3499) with the declared list in its tooltip,
and a chain that declares nothing keeps the neutral token above. It is
authoring-time advice in every case - the run's file is the authority, and a run
with a mismatched file is still the user's to start. Declared columns are also
completed: `{{data.` offers them in the request fields and the body editors, and
`pm.iterationData.get("` offers them in the script editors (see below). The body
editors also colour and explain these tokens on hover, the same three states as
the request fields; the script editors do not, for the same interpolation reason
as everywhere else in this document (D16).

The script panel's **"Names mentioned:" chips** read the same three states
(issue #604). They do not paint a name red whenever no scope defines it, which
for a `data.*` name is always - a reading that would make a working column look
broken in a row whose whole job is to say whether a name resolves. A column
reached by its **bare** name gets that same paint (issue #1063): a script reads
one through `pm.iterationData.get("email")`, or through `pm.variables.get("email")`
while no scope defines `email`, and both are the column `{{data.email}}` names.
The accessor is what decides, not the spelling - `pm.environment.get("email")`
cannot see the row whatever the collection declares, so it stays an ordinary
variable chip.

The **audit** in the Data tab is the same comparison in the other direction -
the declared columns against the tokens the collection's requests actually
carry.

Every surface that acts on a contract resolves it this way, including the **Run
dialog**: running a sub-collection under a declaring parent offers the parent's
declared file as the pre-fill and diffs the chosen file against the parent's
columns, the same answer Send-with-row and the token painter give. See
[Shared Variable Input](COMPONENTS/shared-variable-input.md#shared-variable-input-componentssharedvariableinput)
for the paint and
[Data-Driven Runs](data-driven-runs.md) for the file itself.

---

## Layers

### 1. Globals

App-wide variables stored in the singleton `globals` table. Edited via the Globals panel.
These form the base layer - any layer above can override them.

### 2. Collection chain

Each collection can define its own variables. When a request belongs to a nested
collection (e.g. `Root → API → Users`), variables are merged walking **root-first**:

```
Root.variables   →  applied first
API.variables    →  overrides Root
Users.variables  →  overrides API  ←  request's direct parent
```

This means a child collection's variable always takes precedence over an ancestor's
variable of the same name.

### 3. Active environment

The environment marked active, held in the session store as `activeEnvironmentId`
(`app/src/stores/session-store.ts`). It mirrors the engine's `isActive` flag:
`useActiveEnvironmentRestore` adopts the engine's answer on start, and
`useSetActiveEnvironmentMutation` writes a switch through to it. The person switches it
from the `EnvSwitcher` in the title bar (`app/src/components/layout/TitleBar.tsx`).
Environment variables override everything else. This is the intended override point for
per-environment values like base URLs and API keys.

---

## Implementation

`useVariableResolver` (`app/src/hooks/useVariableResolver.ts`) collects **every**
definition of every name on every render via `useMemo`, keyed by
`(collectionId, environmentId)`, in precedence order (lowest first):

```typescript
// 1. Globals - a singleton, so no source name
for ([key, val] of globalsData.variables) push(key, val, "global");

// 2. Collection chain - root first so leaf overrides parent. Each collection is
//    its own origin: two in one chain both have scope "collection".
const chain = walkAncestors(activeCollectionId, collections); // root-first array
for (const col of chain)
  for ([key, val] of col.variables)
    push(key, val, "collection", { id: col.id, name: col.name });

// 3. Environment - highest priority
for ([key, val] of env.variables)
  push(key, val, "environment", { id: env.id, name: env.name });

// The winner is the last *enabled* definition.
```

`walkAncestors(startId, nodes)` (`app/src/modules/collections/tree-utils.ts`)
is the one place every `parentId` walk lives; the resolver, the data-contract
lookup and `isDescendantOf` all call it. It walks `parentId` links upward and returns the
chain with the root at index 0. It keeps a `seen` set and stops on
a revisit: the engine rejects parent cycles on write (issue #79), so a cycle
means the database already went bad, and the walk runs inside a `useMemo` -
an unterminated one is a frozen window, not a wrong preview.

**Collection scope is explicit only.** It comes from the `collectionId` option
and nothing else; a caller that passes none resolves against globals +
environment. There is no session-store fallback (`activeCollectionId`):
nothing writes that field, so it could only hold a value
rehydrated from an old build - scoping a preview to a collection the user had
left, or deleted, versions ago. The `vayu.session` v2
migration drops it.

The resolved `Record<string, ResolvedVariable>` is **derived** from that list
(the origin carrying `winner: true`) rather than built beside it, so the two
cannot disagree about which definition won. A name whose every definition is
disabled is absent from the map, not present-and-empty - the red token keys off
absence, so a present-and-empty entry would paint it resolved and send "".

### `getScopeVariables(scope)`

Returns what **one** scope answers on its own: the names it defines through
enabled rows, each valued as `pm.<scope>.get` would read it, independent of
which scope wins the whole ladder (issue #1302).

A different question from `getAllVariables`, and the difference is the point.
`pm.collectionVariables.get` reads the collection chain and answers from it
whether or not the environment defines the name too, so a caller that wants
"what does this scope hold?" cannot get it by filtering the winners: a
collection's own `shop_domain` disappears from that filter the moment an
environment shadows it, which is the one configuration where the scoped read
and the `{{name}}` beside it disagree. The completion list inside a
single-scope accessor is built from this (below).

Derived from the same origins as `variableMap`, through the same "last enabled
wins" rule - `scopeAnswer` in `lib/referenced-variables.ts`, which
`describeScopedRead` reads as well, so what a list offers and what the chip
above the editor says about it cannot drift apart. A name whose definitions in
that scope are all disabled is absent rather than present-and-empty, for the
reason it is absent from `variableMap`: `get` reads enabled rows only.

Display-only, like `getVariableOrigins`. The bound row never appears here - it
is not a scope, and no accessor reads a single scope through it.

### `getVariableOrigins(name)`

Returns every definition of a name, lowest precedence first, **including the
disabled ones that never resolve**. Empty array for a name nothing defines.

Display-only; nothing about execution reads it. It exists because the winner
alone cannot answer "why is this the value?" - and the two cases that need
answering are exactly the ones a flat map destroys:

- the same name defined at several scopes, where the losers were overwritten;
- a name whose highest-scope definition is **disabled**, which is the more
  common surprise. The old loop skipped those with `if (v.enabled)`, so nothing
  could report that the value you set is being *skipped* rather than missing.

The variable popover renders this as its "also defined" list. `VariableOrigin`
carries `enabled` and an explicit `winner` flag - once disabled definitions are
in the list, "last" and "wins" are different things.

**Since issue #1064, the bound row is layered on top of this list, not into
the scope ladder it is built from.** While a row is picked and its column
answers the name, `getVariableOrigins` appends a `{ scope: "row" }` origin
after the scope-derived ones and takes `winner` away from whichever of them
had it - the row is what the send will use, so only it may claim the flag. The
layering happens in this accessor alone: `originsByName`, the ladder
`variableMap` and therefore `getVariable` / `getAllVariables` resolve from, is
untouched, so a picked row still cannot make `ResolvedVariable.scope` report
anything but a scope someone could actually write to.

`ResolvedVariable.sourceId` / `sourceName` name the specific environment or
collection the winning value came from (absent for `global`), so the popover can
say *which* environment rather than just "Environment".

**An edit writes back to that source, never to one re-derived.** The context bar
commits against `sourceId`, so the definition that receives the value is the one
the bar displayed. A token's popover does the same: its edit passes the
`sourceId` of the definition it showed to `updateVariable`, and
`useVariableWriter` writes to the collection or environment with that id, keeping
the definition's `secret`, `type` and `createdAt` (a write still sets
`enabled: true`). It does not write to the request's own collection whatever the winner is:
that would put a copy of an edited root value in the leaf and leave the root
untouched (#3683). A `sourceId` naming a collection or environment that no longer
exists is a no-op, never a fall back to the request's collection; only a *create*,
which has no definition and so no `sourceId`, lands in the request's own
collection or the active environment. Both writers name their target through
`lib/variable-target.ts`'s `variableTargetOf`.

**A create can mark the new entry secret.** The popover's create form carries the Variables editor's key toggle ("Mark as secret"), off by default, and while it is on the value field is a `SecretInput`: masked, editable, with the eye.
A create then calls `updateVariable(name, value, scope, undefined, { secret })` (`VariableCreateOptions`, `types/domain.ts`), and `useVariableWriter`'s `mergeVariable` writes `secret: true` into the entry; with the flag off the stored entry is exactly what it was, and no path un-secrets one.
The option comes only from a create, so an edit passes none and keeps the mark its definition has.
A create can still land on a name that exists: the popover offers one while the name's only definition is switched off, and the write then re-enables that entry and marks it too.
The flag is held by the popover with the typed value, so a re-open does not show the value unmasked.
Toggling it hands focus back to the value field, whichever way the popover was opened.
It exists for the cases that need a secret from the first write, such as the OAuth 2.0 JWT bearer grant's signing key, whose field warns when the variable it names is not marked secret.

The bar once walked the collection chain itself for the first definition with a
truthy `enabled`, which disagrees with the resolver's `isEnabledDefinition` on
every definition where `enabled` is *absent* (D17 counts absent as enabled) - so
a leaf definition without the key displayed while an ancestor's took the write. Any second implementation of "which definition wins"
can drift from this one; there is only meant to be the one, and `sourceId` is how
it is carried.

### The engine implementation

`engine/src/http/request_composer.cpp` is the execution-time implementation of
this page (`build_variable_values` + `resolve_template`), reached through
`POST /compose`. It has no `getVariableOrigins` analogue - the origins list is
display metadata, and execution has no use for losers. MCP has no copy (#226).

The resolved map is then used by `resolveString(input)` (preview) and
`resolve_template` (engine) which replace all `{{name}}` occurrences.

**A name nothing defines keeps its braces** (#1009), plain and `{{$name}}`
alike. The token goes out on the wire, where it becomes a DNS or a `4xx`
failure naming the thing that was never set; resolving it to the empty
string would send `https://{{host}}/x` as `https:///x` - a different request,
made silently. A definition that *exists* and holds an empty value still
substitutes empty: the rule is about a name nothing answers, not about a blank
answer. There is no way to escape a literal `{{`.

**A value that itself holds `{{tokens}}` resolves through them** (#1009), which
is how `baseUrl = "{{protocol}}://{{host}}"` - the shape most imported
environments are written in - composes as the URL it spells. Two rules bound
the walk, because the values come from a user's environment and nothing there
promises to terminate: a name already being expanded is a **cycle** and its
token is left written as it stands (`a = "{{b}}"` with `b = "{{a}}"` resolves
to the literal `{{a}}`), and expansion stops after **8 levels**, keeping what
it resolved and leaving the rest literal. Text that a substitution did *not*
put there is never rescanned, and a value holding no `{{` costs one search - so
everything composition resolves does so in a single pass, at compose time.

A name still written after composition gets one more chance, in two cases: a
name composition could not answer keeps its braces (#1009's rule above), and so
does every name a scope answers in a request that a pre-request script runs
before (D1 above, #2521).
`vayu::http::routes::resolve_residual_tokens` (#1008) runs the *same* resolver
again, after the pre-request script and before the send, against the scopes as
the script left them - so a token only the script can answer (a freshly fetched
auth token, typically), and a value the script replaced, reach the wire. It
reads the request, not composition's decisions, so a value composition
substituted is not touched a second time. A scripted request's header
text is checked on this pass by the rule composition uses (the next sections),
before anything is rewritten. The renderer's previews resolve against the stored
scopes and cannot know what a script will set, so a preview can show a value
other than the wire's. Two surfaces do not leave it at that: the Code section,
which composes through the engine, shows `{{token}}` as written and names those
tokens, and the Params tab's **Sends** line (with an unnamed request's tab
title) leaves the same names written and names them in the same sentence - see
[Script composition](#script-composition). The renderer never decides whether a
script runs; the names are the engine's `deferredVariables`. Variable token
painting reads those names too (#2741), outside script editors; the other
previews still resolve against the stored scopes. See
[pm API compatibility](./pm-api-compatibility.md) for what that changes for a
script.

### One value composition refuses: a header a variable would forge

Substitution is textual everywhere, which is exactly right for a URL, a body and
a form field - and wrong for one field, because a header line ends at CRLF and
has no escape for it (#738). A variable holding `ok\r\nX-Admin: true` written into
`X-Note: {{note}}` would not put that text in `X-Note`: it would end the line
and make `X-Admin: true` a header nobody wrote.

So a header is the one place `POST /compose` rejects a payload over a *value*
rather than over its shape - a header row, and a credential the engine writes
into a header line as it stands (a bearer token, an api key sent in a header;
basic auth and a query api key are encoded first) - with a `400` with code
`unsendable_header`, whose message names the variable - composition is the last
layer that still knows which one carried the byte. A NUL is refused with it,
because the engine hands the header line to `curl_slist_append`, which reads to
the first NUL and would send the rest of it missing.

Refusal rather than repair, for the same reason a `-->` in an XML comment is
refused: there is no encoding for a line break in a header, so stripping the
bytes would send a header holding something the author did not write. The rule
is scoped to the field, not to the value - the same variable resolves unchanged
into a URL, a body and a form field's value.

Composition is one of three layers holding the same rule, one definition
(`engine/include/vayu/http/header_text.hpp`): a bound `{{data.column}}` is
refused earlier, at bind time, naming the column and the row
([data-driven runs](./data-driven-runs.md)); everything else - a script
assigning to `pm.request.headers`, a credential typed with the byte in it, an
import, a payload posted straight to `POST /execute` - is refused before the
transfer starts, naming the header instead of a variable.

**A scripted request is refused at the send, not at compose** (#2521). A
request a pre-request script runs before keeps its variables written (D1
above), so composition has no value to inspect; the pass after the script
checks the same rule on the value it resolves, refusing in the same words and
under the same code, before anything is rewritten. The same goes for the three
header-name rules below. A buffered `POST /execute` answers `statusCode: 0`
with the code as `refusalCode`; a streaming send answers a `400`.

### The other one: a header a variable would repeat

A header *name* is substituted like anything else, so two names can come out of
resolution as one (#1051): `{{tenant_header}}: acme` beside a literal
`X-Tenant: legacy` would send `X-Tenant` twice once the variable answers
`X-Tenant`, where the request's rows show two different headers. Names are
compared without case, so a `{{h}}` resolving to `authorization` would send a
second credential beside an `Authorization` typed next to it.

That is the same quiet wrong request as the one above with the fault reversed -
there a value forges a header, here a name repeats one the author did not
repeat - so it gets the same answer: a `400` with code
`colliding_header_names`, naming both spellings as written. It never repeats the
name they produced, which can be a secret. Repair is not on offer for the reason it is not offered above: the two
names are equally the author's, so choosing one is inventing an intention.

**Only a collision resolution made is refused.** Two names *written* alike -
`X-Dup` and `x-dup` typed on two rows, or one `{{h}}` typed twice - are lines
visible side by side, and every one of them is sent, in order and in its own
spelling (issue #2466); what this refuses is the repeat that is invisible until
the request comes back wrong. The distinction is the one [data-driven
runs](./data-driven-runs.md) already draw for a bound row.

The rule is layered too, one definition
(`engine/include/vayu/http/header_names.hpp`): the bind-time one naming the
column and the row, composition's `400`, the execute-time residual pass - which
resolves names again after a pre-request script has run, and so can meet a
collision composition never saw, refusing in the same words as a failed send
rather than a rejected payload - and a script's own `pm.sendRequest` (#1067),
which resolves names of its own and throws those same words with the call named
in front of them. The pre-send gate is deliberately *not* the
backstop here, and cannot be: by the time it sees a request the names are
resolved, and a produced repeat looks exactly like a typed one.

### And the name that resolves to nothing

The same file holds a second rule about a header *name*, one step further along:
a name that resolves to the empty string (#1084). `{{blank}}: acme` with `blank` holding
`""` - which is what an enabled row with a blank value is, an ordinary value
rather than an exotic one - leaves a key with nothing in it, and the line that
reaches the wire is `": acme"`, under no name at all. A strict server answers
`400` and the run reads as the endpoint being broken; a lenient one ignores the
line, and the header being set is simply absent.

So it gets the answer the two above get: a `400` with code `empty_header_name`,
naming the name as written - which is all there is to name, since what it
produced is nothing. The pre-send gate is no backstop for this one either, and
for a sharper reason than before: it reads a header's text for the bytes that
end a line early, and an absent name ends nothing, so a nameless line passes
every check between composition and libcurl.

One difference from the collision. That one is refused only where resolution
made it, because two names typed side by side are two lines the author can see;
composition refuses this one however the name got there, a name that is not
there being nothing to see whoever wrote it. In practice both flattenings that
feed composition drop such a row first - a stored request's headers, and the
app's - so what that catches beyond a produced name is a payload built by hand.
The three layers are the ones above: composition's `400`, the residual pass as a
failed send, and `pm.sendRequest`, which met this first because a script writes
header names of its own.

**A fourth binds rather than resolves** (#1095): a data row whose header-name
column is blank - `{{data.header_name}}: acme` against a row that has nothing in
that column - is refused at bind time, in the same wording with the row in front
of it, and the load path needs that layer because it runs no residual pass over
what it binds. A name a bind only *shortens* is not this rule: `X-{{data.h}}`
with a blank cell binds to `X-`, which is a name a request can carry.

And the residual pass reads **every** header name for this rule (#1095), not
only the ones that still held a `{{token}}` - so a name a script has just
emptied, and an empty key in a payload posted straight to `POST /execute`, are
refused there rather than sent. The collision rule keeps the narrower reach and
loses nothing by it: a request that arrives already resolved cannot carry a
collision to find, since two names that are already equal are already one key.

### And the name that is not a name

A header name pasted with a trailing blank - `Authorization ` - is a name no one
meant (#2467), and sent as written it is the wire line `Authorization : Bearer x`, with a
space before the colon: a strict server answers `400` and a lenient one reads it
as a header of another name. So every layer that reads a name does two things, in
this order. It **trims** the spaces and tabs around it (SP and HTAB, nothing
else), an obvious paste error with one reading; then it requires what is left to
be an RFC 9110 token, and **refuses** anything that is not - an interior space,
a colon, a byte outside ASCII - with a `400` and code `invalid_header_name` whose
message quotes the name as written (`{{h}}`, never what the variable held) and
says which character cannot appear in one. That is
the line this page draws throughout: repair what has one reading, refuse what
has none, never guess.

A name of only spaces and tabs trims to nothing, so it is the empty name above,
however it got there. A `{{token}}` nothing answered is not judged, since an
unanswered token is sent as written, but the text around it is (`X-{{a}}-b`
passes, `X Bad {{x}}` and a stray `{{` are refused); a name a variable
*produces* is trimmed and judged after substitution, so `{{h}}` answering
` X-Trace` sends `X-Trace` and answering `X Trace` is refused. Two lines written
`X-A` and ` X-A` are a repeat the author typed, not a collision. The layers are
the ones above: composition's `400`, the headers of a `POST /execute` or
`POST /runs` payload, the residual pass (which also meets the name a script
defined), the bind of a data cell, and `pm.sendRequest`. An auth credential gets
the same trim - a bearer token and an API key's name and value, not a basic
pair - so a pasted token's trailing blank does not end up inside the header
value.

---

## Dynamic variables

A name starting with `$` is not looked up in any scope. It names a **generator**
in `app/src/lib/dynamic-variables.ts`, called where it is written:

| Name | Value |
|---|---|
| `$guid`, `$randomUUID` | UUID v4 |
| `$timestamp` | Unix time in seconds |
| `$isoTimestamp` | ISO 8601 UTC timestamp |
| `$randomInt` | integer 0 - 1000 |
| `$randomAlphaNumeric` | one alphanumeric character |
| `$randomBoolean` | `"true"` or `"false"` |
| `$randomEmail` | email address |
| `$randomFirstName`, `$randomLastName`, `$randomFullName` | person name |
| `$randomCompanyName` | company name |
| `$randomUrl` | absolute `https://` URL |
| `$randomIP` | IPv4 address |
| `$randomPassword` | 15-character password |
| `$randomPhoneNumber` | ten-digit phone number, `700-008-5275` |
| `$randomCity` | city name |
| `$randomStreetAddress` | street address, `5742 Harvey Streets` |
| `$randomCountry` | country name |
| `$randomCountryCode` | ISO 3166-1 alpha-2 country code |
| `$randomDatePast`, `$randomDateFuture`, `$randomDateRecent` | datetime in the past year, the next year, the past week |
| `$randomWord`, `$randomWords` | one word, three to five words |
| `$randomLoremWord`, `$randomLoremWords` | one lorem ipsum word, three of them |
| `$randomLoremSentence`, `$randomLoremSentences` | one lorem ipsum sentence, two to six |
| `$randomLoremParagraph` | a lorem ipsum paragraph |
| `$randomColor` | color name |
| `$randomHexColor` | hex color, `#47594a` |
| `$randomUserAgent` | browser user-agent string |
| `$randomDomainName` | domain under a reserved example domain |
| `$randomAbbreviation` | abbreviation, `SQL` |
| `$randomPrice` | price 0.00 - 1000.00 |
| `$randomCurrencyCode` | ISO 4217 currency code |
| `$randomProductName` | product name |
| `$randomJobTitle` | job title |

They resolve anywhere `{{name}}` does - URL, headers, body, form fields - and the
`{{` autocomplete offers them under a **Dynamic** heading in both the plain
fields and the body editors.

The three date generators write what JavaScript's `Date.prototype.toString`
writes, which is the shape Postman documents them in, and always in UTC:
`Sat Mar 02 2019 09:09:26 GMT+0000 (Coordinated Universal Time)`. The engine has
no user's zone to read, and the two sides have to spell the same string.

`$randomDomainName` draws from the reserved example space (RFC 2606) rather than
Postman's live-looking `gracie.biz`, as `$randomUrl` and `$randomEmail` already
do: a generated hostname reaches DNS the moment someone writes it into a URL.

Three rules decide what happens at a token:

1. **Scopes win.** A workspace that defines a variable literally named `$guid`
   keeps that value; only a name nothing defines reaches a generator. So adding
   this table cannot change what an existing request sends.
2. **One value per occurrence.** Two `{{$guid}}` in one body are two different
   ids, which is the reason to write them. The table holds functions, not
   precomputed values. The two reserved identity names above are the deliberate
   exception and are not in this table: two `{{$iteration}}` in one request are
   one iteration, because they name a fact about the send rather than generate a
   value for it.
3. **An unknown `$name` keeps its braces.** `{{$randomInteger}}` (not a name
   Vayu has) is sent as that literal text rather than resolving to `""`. The `$`
   is a declaration of intent, and a typo that silently emptied a field is the
   defect this feature was added to fix - so it is left where it can be seen, and
   the token stays marked unresolved in the UI.

### A preview holds the value it showed

Rule 2 is right for resolution and wrong for a preview of it. A line that says
what one field resolves to - the Params tab's "Sends" URL, a request tab's
label, the Body tab's resolved pane, a key/value row's Σ peek - describes a
single occurrence, so it must show the same value until something about that
occurrence changes. Resolving it inline in a React component body meant a new
value on every render, and on every *remount*: Radix unmounts the tab panel you
are not looking at, so Params → Headers → Params rebuilt the panel and rerolled
the number (#1739).

**A resolved value that feeds a cache key is the same defect one level
removed.** The GraphQL schema cache (`BodyPanel`) and the OAuth 2.0 token cache
(`OAuth2Form`, `AuthContextSection` → `TokenStatusRow`) both key on resolved
text, so an unstable resolution changed the key on every render: a refetch loop
rather than a flicker, and for the token row a cached token reading as "No token
cached" after a tab switch.

Two tools, and which one applies depends on where the resolver comes from:

- **`useMemo`** where the component that resolves also outlives the resolution -
  `BodyPanel`, force-mounted from its first visit - or where it builds its own
  resolver, so a remount would invalidate any cache anyway: `useHostCookies`,
  and the context bar's `AuthContextSection`.
- **`lib/dynamic-variable-cache.ts`'s `createStableResolve`** where the
  component is torn down but its resolver is not (`resolveString`, or
  `resolveField` with the table's field context fixed in `KeyValueRow`),
  because that function comes from a provider above it (`ParamsPanel`, `KeyValueRow`, the builder's
  `OAuth2Form`) - or where the caller resolves a variable-length list and so
  cannot call a hook per item (`useTabDescriptors`, and `KeyValueRow` again,
  which is one component per row). Entries are keyed by the id of the *field*
  being previewed - a request id, or a row id plus `key`/`value`, or a request
  id plus the OAuth field name - and never by the template text: two fields
  holding an identical `{{$guid}}` must still differ, which is rule 2. They are
  invalidated when the text changes or when the resolver changes identity,
  which is exactly a variable edit, an environment switch or a bound-row change.
  A name the engine reports as deferred ([Script composition](#script-composition))
  is part of the Sends cache's input text, so a changed answer re-resolves and
  nothing else rerolls.

Fresh-per-call stays right where the value is not a preview at all: the send
path (`POST /compose` resolves engine-side, and `buildExecBody` is handed an
identity resolver), and a variable token's own popover, which answers for the
stored variable rather than for a generated one.

### The Postman generators Vayu deliberately does not carry

Postman ships around 120 dynamic variables. The table above is the tier imported
collections actually use; everything outside it keeps its braces by rule 3 rather
than resolving to something invented. The categories deliberately left out,
wholesale: finance (`$randomBankAccount`, `$randomCreditCardMask`, IBAN and BIC),
images (`$randomImageUrl` and its per-category siblings), files and directories
(`$randomFileName`, `$randomMimeType`, `$randomFileExt`), databases
(`$randomDatabaseColumn`, `$randomDatabaseType`), catchphrases and business
buzz-phrases, stores and products beyond `$randomProductName`, grammar
(`$randomNoun`, `$randomVerb`, `$randomAdjective`), and the remaining
name/profession/location detail (`$randomNamePrefix`, `$randomJobArea`,
`$randomLatitude`, `$randomLongitude`). A collection using one of those sends the
literal `{{$randomBankAccount}}`, visibly, rather than a plausible wrong value.

`$randomRgbColor` is on neither list because Postman does not ship it - only
`$randomColor` and `$randomHexColor` are documented.

### What this does not cover

**Script text.** A `{{…}}` written directly in script *code* does not resolve
and never will - it is user JavaScript, and rewriting it could not tell a
string literal from code (#226, D16). What a script uses instead is
**`pm.variables.replaceIn("{{$guid}}")`**: the same engine resolver, run at
call time over a string the script opts in - dynamic variables included, one
value per occurrence. `pm.variables.get("$guid")` (getter fall-through to the
generators) is deliberately not wired. See
[pm API compatibility](./pm-api-compatibility.md).

**Load runs generate per iteration, not once** (issue #995). A run's request
half is composed once (`POST /compose`) and then handed to the engine, which
repeats it - so a value generated at composition would be the *same* `{{$guid}}`
on every request of every virtual user, which is the opposite of what a
unique-id token is written for. A composition made for a run therefore says so
(`deferDynamicVariables`), and the family is left written as it stands, exactly
as `{{data.column}}` and the two identity names are: the run's executor
generates a fresh value per occurrence, immediately before each send.

The hot path is what shaped the fix rather than what blocked it. A generator has
to *run* per occurrence per iteration, where `{{$vu}}` and `{{$iteration}}`
(issue #994) substitute two integers the executor is already holding - so the
cost is not made free, it is made *conditional*: a request spelling no generator
has nothing left for the compose-time scan to find, its template is empty, and
the executor tests that before doing anything. A run that does not use the
family pays what it always did. What a run that uses it pays is one table call
per token per iteration, on the same walk that binds a data row.

Two things this does not change. A **Send** composes once and sends once, so it
still generates at composition - `POST /compose` defers only when the caller
asks. And a generator inside an **auth credential** is still generated once, at
composition: `apply_auth` encodes a credential when the request is built - basic
auth collapses into one base64 value - so a token left for the bind would go out
as base64 of its own text. (A credential still holding a name no scope answered,
or any name of a request a pre-request script runs before, is the other
deferral: it is applied after the pre-request script, #2473 and #2521.)
A `{{$vu}}` in a credential is no longer the same case: a credential carrying
one defers the build and binds before `apply_auth` runs (issue #1055), where a generator has nothing to wait for - its value is
knowable at composition, so deferring it would buy a different id per iteration
rather than a correct one.

### The engine copy of the table

`engine/src/http/request_composer.cpp` carries the C++ generator table that
actually executes; the renderer's `lib/dynamic-variables.ts` drives
autocomplete and preview. **The two must list the same names**: the
conformance fixture pins the name set, and both suites compare their table
against it, so a name added to one side fails the other side's suite. (MCP's
`dynamic-variables.ts` copy is deleted - MCP composes via the engine.)

`$vu` and `$iteration` are deliberately in neither table - they generate
nothing, and a renderer entry that produced a value would make the preview show
a number the engine will not send. They are reserved names on both sides
instead, and the fixture pins that too: a case asserts each stays written as it
stands, and another that a variable of the same name does not answer for it.

---

## Auth inheritance

When a request's auth mode is `"inherit"`, Vayu walks the collection ancestor chain
**leaf-first** (most specific wins) and uses the first collection that defines auth.
The walk that decides what is *sent* lives in the engine
(`request_composer.cpp::resolve_inherited_auth`, reached via `POST /compose`);
the renderer keeps `resolveAuthSource`
(`modules/request-builder/utils/auth-resolution.ts`) for the UI that *explains*
inheritance (`InheritanceChain`, `AuthInheritBanner`, the load dialog's OAuth
guard) - the two must agree on this walk:

```
Users auth  →  checked first  (leaf, most specific)
API auth    →  checked second
Root auth   →  checked last   (root, least specific)
```

Two collection modes mean "no credentials here" and the walk treats them
differently:

| Collection `auth.mode` | Meaning | Effect on the walk |
|---|---|---|
| `none` | nothing configured at this level | stepped over - keep climbing |
| `noauth` | configured to send nothing | **stops the walk** - the request sends no auth |

`noauth` exists because Postman's folder-level *No Auth* terminates inheritance,
and collapsing it into `none` meant an imported No Auth folder's requests silently
regained the parent collection's credentials. A collection *below* a `noauth` one
may still define its own auth - termination is about what is inherited, not a lock
on the subtree. Engine gtest (`request_composer_test.cpp`) covers the
terminator; an unresolved `inherit` that somehow reaches `POST /execute`
directly is treated as no auth and logged as a warning.

If no ancestor defines auth the request executes without auth.

Auth variable placeholders (e.g. `{{bearer_token}}`) are resolved through the
same variable map inside the winning block - at compose time, or after the
pre-request script for a request one runs before (D1 above) - and always
**before** any OAuth 2.0 token cache key is derived from the config, so two
environments whose configs differ only through `{{vars}}` never share a token.
An OAuth 2.0 config on a Send or a sequential collection run's step defers with
the rest: every string of it is resolved after the script, and then the token is
acquired, so the key is computed from the resolved config. A load run acquires
its token once, before any script, and resolves the config at compose.

**A JWT bearer `privateKey` is the one string that is not resolved by the renderer
(#3632).** It is exactly one `{{variable}}` naming a secret variable that holds the
PEM, and only the engine resolves it, where the token is acquired, so the PEM never
passes through a config the renderer builds, logs or caches. `OAuth2Form`'s
`resolvedConfig` carries it as written, and the hosts that resolve a whole config
(`AuthContextSection`, the builder's load dialog, `runOAuth2Configs.ts`) put it back
with `keepSigningKeyReference`, and the request builder's `resolvedAuth` preview,
which is the GraphQL schema cache's identity, with `keepSigningKeyReferenceInAuth`. `POST /oauth2/token` resolves it from the
`environmentId` and `collectionId` the request names (the active environment and the
request's collection), and the token cache key never reads it. The preview resolver
therefore never shows the key, and the hint under the field becomes a warning (announced with the field) when the variable it
names is not marked secret. A bare name typed into the field (`my_key`) is stored as `{{my_key}}` on blur.

---

## Script composition

Pre-request and post-request scripts run as one script assembled from the
collection chain plus the request's own, in order **root → leaf → request**:

```
Root.preRequestScript
API.preRequestScript
Users.preRequestScript
request.preRequestScript    ←  runs last
```

This lets a parent collection set up shared variables or auth tokens that child
requests and their own scripts can rely on.

The app builds the ordered list of script parts (empty or whitespace-only
scripts are dropped); the **engine** joins the surviving parts with a blank
line and runs the result. See `docs/engine/architecture.md` → *Request
composition boundary* for the wire shape.

### Reading a variable from a script

A script reads variables through the `pm` accessors, and the dynamic variables
above are not a thing it can ask for: `pm.variables.get("$guid")` is not
supported. What reaches the request depends on whether a
pre-request script runs before the send (D1 above, #2521). In a request **with**
one, composition leaves every name a scope answers written, so the script's
`pm.environment.set("token", …)` reaches `Bearer {{token}}` in the same send on
every run, not only the first, and a script that replaces a stored token sends
the new one. In the script, `pm.request.url`, `pm.request.headers` and the body
hold the `{{token}}` as written; it resolves when the script ends, and the test
script reads the request as sent. In a request **without** one, composition
resolves the name once, as it always did, and a value composition substituted
is finished text - except in a collection run whose plan holds an element that
writes a variable, where every step defers (D1 above).

A name nothing answers at compose keeps its braces in either case (#1009) and is
resolved after the script as well (#1008), so a token only a script can answer
reaches the wire. The same holds when `token` exists as an **unticked** row:
composition looks past it, and the `set` ticks the row again (#2479), so the
pass after the script finds it. An Auth tab credential is covered too (#2473,
#2521): a basic-auth username or password, a bearer token or an api key name or
value that holds a name nothing answered, or any name in a request a
pre-request script runs before, is applied **after** the pre-request script
rather than when the request is built - Postman's order - so
`pm.environment.set("password", …)` reaches a basic pair before it is
base64-encoded. Until then the script's `pm.request.headers` does not hold that
header, and a header the script sets still wins over it. A credential
composition fully resolved is applied when the request is built, as before, so
the script sees it. An OAuth 2.0 config follows the same order on a Send and on
a collection run's steps (design mode): it is resolved after the script and its
token is acquired then, so a script can set a client id or a scope; the cache
key comes from the resolved config. A collection run's steps take the same
order, on the design run and under load (where the script is an `inline`
`script.pre`), and so does a single-request load run that declares
`requestElements`; under load a name nothing answers is sent as written rather
than refused, as every residual token there is, and an OAuth 2.0 token is still
acquired once, before any script, from the stored values: a script that sets an
OAuth 2.0 variable has no effect under load, and nothing is re-acquired per
iteration (#2742).
The load dialog says so: when `deferredVariables` names a variable the
as-written OAuth 2.0 config uses (the request's own or an inherited one), an
info notice states that the run's token is fetched once, before any script, from
the stored values, and `OAuth2LoadTestGuard` words its verdict as being about
that token. The cache key it looks up comes from the preview-resolved config, so
a script that would have changed the key on a Send does not change it here.
The Run Collection dialog's guards (#3199) resolve the same way, from stored values only, but
through each request's own collection chain, globals and the active environment
(`modules/collections/runOAuth2Configs.ts`, which calls `resolveTemplate` over
`buildVariableValues` because a hook cannot run once per collection); they draw no
deferred-names notice, which would mean one `/compose` per request.
`deferredVariables` lists every name a scope answers whenever a pre-request
script runs, not the names the script writes, so the copy says a script *may*
change them. The token status row, which does key on the preview-resolved
config, is the opposite case: a Send resolves after the script, so with such a
name it reports no token state and says the token is fetched at send, after the
script, while Get token and Clear stay live and act on the stored settings (an
Authorization Code grant has no other place to sign in) - in the request's Auth
tab and the context bar's Auth section, both from the as-written config
(`useOAuth2DeferredNames`, #2742). The collection's own auth editor has no
request to compose and keeps the ordinary row: a collection has no request to
ask the engine about, and the renderer holds no rule of its own for which
requests are scripted.

The Code section of the request pane composes through the engine, so for a
scripted request its Resolved mode shows the names left written, and says so
under the snippet: "`{{token}}` is set by a pre-request script at send." (or
"... are set ..." for several). Templated mode shows the request as written.

The Params tab's **Sends** line says the same, in the same words
(`deferredNote`), for the names its URL, enabled path rows, query-placed API key or token name and
GraphQL GET document use, and draws
those names as written instead of as their stored values (#2741). It reads the
`POST /compose` entry the Code section shares (`compositionOptions` in
`code-composition.ts`), fetches it only for a URL, path row, query-placed API
key or token name, or GraphQL GET document holding a `{{token}}`, and
holds no rule of its own for which requests are scripted: a request whose
folder's pre-request script sets `{{token}}` is scripted because the engine says
so. An unnamed request's tab title leaves the names written too, but only reads
the cache and never fetches, so a tab nobody has opened keeps the stored URL.
A name just typed shows its stored value until the autosave PUT's invalidation
recomposes. A request with no id yet (an unsaved draft, a past run's detached
copy) has nothing to compose by and keeps the plain preview.

The request builder's `{{token}}` painting says the same (#2741): a name in
`deferredVariables` is not painted as resolved in the URL, header, body or
auth fields, nor offered as the value that will be sent, but drawn muted with a
dashed underline and, in its popover, the same sentence. The two views that
print a resolved value say it too (#2762): the key/value rows' Σ peek (Headers,
Params and path variables, form-data, urlencoded, the OAuth 2.0 token-request
rows) and the Body tab's Resolved pane leave the name written and carry the
sentence, in the peek's hint line and under the pane's text. The builder hands
both a `resolveField` that leaves the names written (`leaveDeferredField` in
`utils/sends-url.ts`, the rule `resolveSendsUrl` applies to the URL), and
resolves every other token as before; a row whose only token is deferred keeps
its Σ marker, since the sentence is what the peek then says. A picked data row
still escapes its cells by the text around them, because the field is resolved
whole rather than cut around the deferred token. It reads the same
`POST /compose` entry (`useDeferredVariables`), fetched once per builder and
only while the request holds a `{{token}}` anywhere the composer interpolates
(`requestHasTokens`), so a builder holding such a request asks `/compose` on
open and again after each invalidation (every autosave), a deliberate cost of
painting these tokens that only an open Code section paid before. The
classifier receives the engine's names and decides nothing about scripts, so an
unscripted request paints exactly as before. The script editors are the
exception: a token inside a pre-request script is not deferred (that script is
what sets the name), and a post-request script reads the value after the
pre-request one ran, so a script's reads paint from the stored scopes as before.

A script can also change a value composition already resolved (a name no
pre-request script runs before) by editing `pm.request` directly; the
write-back is applied to the outgoing request.

A script reads a scope by name (`pm.environment.get`,
`pm.collectionVariables.get`, `pm.globals.get`) or reads across every tier with
`pm.variables.get`. Its first tier is the script-only local scope
`pm.variables.set` writes (issue #2564): never stored, so nothing on this page's
ladder or in the Variables panel shows it, but every script read and the
residual pass after the pre-request script answer from it first. Below it,
while a row is bound, come that row's bare column names - the same D18 tier the
ladder above adds, reached from a script - and then **environment → collection
→ global**, stopping at the first scope that has the name enabled: this page's
priority order, read from the top down. See
[scripting/variables.md](../engine/scripting/variables.md#variables-pmvariables) and
[pm API compatibility](./pm-api-compatibility.md) for the details.

The collection scope a script reads is the **whole chain**, the same one
`{{name}}` merges (issue #234; `load_script_variable_scopes` in
`engine/src/http/request_exchange.cpp` builds it from `collection_chain`). On a
Send the chain is that of the linked request's collection, else of the
`collectionId` `POST /compose` wrote on its answer for an inline request
(`scope_collection_id`, issue #3461), so a scripted inline send that links no
saved request (MCP's ad-hoc `run_request` with a `collectionId`) reads, and
resolves its deferred names against, the collection it was composed in. The
app's Send links its `requestId`, whose row names the same collection. A
variable defined on an ancestor collection therefore reads the same in
`pm.collectionVariables.get`, `pm.variables.get` and
`pm.variables.replaceIn("{{name}}")` as it substitutes in the URL (and
`pm.collectionVariables.replaceIn`, which reads that scope alone). A step of a
collection run reads the chain of its own request's folder, exactly as a Send
of that request does, even when the run was started on a parent (#3248,
`RunVariableScopes` for a sequential run, `LoadScopeBases` for a load run);
each `script.setup` and `script.teardown` of the run reads the chain of the
collection that declares it, which can be an ancestor of the collection being
run or a folder beneath it (#3456).

**Reads walk the chain; writes stay on the leaf.** `set`, `unset` and `clear`
only ever touch the request's own collection - the one
`persist_script_variables` writes back. So the rule for an inherited name is
CSS-like:

- `pm.collectionVariables.set("token", x)` on a descendant **shadows** the
  ancestor's `token`; the ancestor's stored value is untouched.
- `pm.collectionVariables.unset("token")` removes the descendant's copy, and
  `get("token")` then finds the ancestor's value again.
- `pm.collectionVariables.clear()` empties the request's own collection only.

Inheritance can be shadowed from below, never deleted from below. That
asymmetry is the point rather than an oversight: #226 (decision D2) originally
kept the whole chain out of scripts precisely because a single merged,
writable map would have let one `set()` copy every ancestor's variables down
into the leaf collection on the next persist. Read-only ancestors make that
impossible while still answering the read. A disabled row is looked past
wherever it sits, so unticking an inherited name in a descendant falls through
to the ancestor's value rather than hiding it. See
[pm API compatibility](./pm-api-compatibility.md) and
[scripting/variables.md](../engine/scripting/variables.md#variables-pmvariables).

#### Autocomplete inside the accessors

The script editors complete variable **names** inside the string argument of a
`pm.*` accessor - `pm.environment.get("…")`, and the `set` / `has` / `unset`
spellings beside it (`useScriptVariableCompletionProvider`). The `{{name}}`
list is deliberately *not* registered for `javascript`: braces are not the
syntax in a script, so offering them there would teach the wrong thing. The
names are the same names; only the place you type them differs.

These rules make the offered set match what the call can actually read:

- **The accessor picks the scope.** `pm.environment.get` lists environment
  variables only, because that is the one scope it reads - a collection
  variable offered there would be a name that returns `undefined`. Only the
  merged `pm.variables.get` lists all three, and it alone also lists the
  declared columns (below), because it alone reads both.
- **And the scope answers for itself.** A single-scope list is the names that
  scope *defines*, through enabled rows - `getScopeVariables` (above) - not the
  names whose ladder-winner happens to sit there (issue #1302). The two are
  different lists wherever a name is defined twice: a collection `shop_domain`
  shadowed by the active environment is still a name
  `pm.collectionVariables.get` reads and answers, so withholding it would hide
  the very case the list is worth opening for. `detail` is that scope's own
  answer for the same reason - its value, `(empty)` for an enabled empty row,
  or `secret` for a masked one - rather than the winner's value, which the call
  will not return. Where that answer is an empty row while another scope holds
  a value, `detail` carries `describeScopedRead`'s sentence (*Empty at
  collection scope - this read returns ""*) and the documentation names the
  scope that holds it - the same words the chip above the editor uses, from the
  same function.
- **Collection variables come from the active tab.** Collection scope is
  explicit-only (see *Collection scope is explicit only* above) and a Monaco
  completion provider is registered once per *language*, not per editor, so it
  has no request builder context to take a `collectionId` from. Both providers
  get one from `useActiveCollectionId` instead - the active tab's request's
  collection, or a collection tab itself - so the list is globals + the
  collection chain + the active environment, the same set every other surface
  offers.
- **The script list carries the same chain.** The engine walks the collection
  chain for scripts too (#234), so an ancestor's variable is offered inside
  `pm.collectionVariables.get()` and the merged `pm.variables.get()` - it is a
  name the call can read. This list narrowed to the immediate collection while
  the engine did; the rule underneath is unchanged, which is that the list
  offers exactly what the call reads.
- **`pm.iterationData` completes columns, not variables.** The row it reads is
  bound from the collection's data file, so the names offered inside
  `pm.iterationData.get("…")` and `.has("…")` are the declared columns of the
  contract in scope (issue #600) - the same list the `{{data.*}}` tokens are
  painted against, so an editor and the builder cannot disagree. Optional
  chaining counts as the dot it is (`pm.iterationData?.get("`), because the
  surface is `undefined` outside a data-driven run or a send-with-row, and its own documentation
  tells scripts to guard before calling. Nothing is offered when the chain
  declares no contract.
- **`pm.variables` completes both, because it reads both.** A bound row answers
  bare column names through the merged accessor, above every scope (issue
  #1007), so the declared columns are blended into its list beside the
  variables (issue #1063) - as bare names inside `get("…")` / `has("…")`, and
  as `{{column}}` tokens inside `replaceIn`, which resolves them from the same
  row. They carry the field icon and name their declaring collection, so a
  column is distinguishable from a variable at a glance, and a name that is
  both is offered twice on purpose: the row wins while one is bound and the
  scope answers when none is. The single-scope `get` / `has` never see the row,
  so no column is offered there (the scoped `replaceIn` does, see below).
  **The prefixed `{{data.column}}` spelling is offered to `replaceIn` and to
  nothing else** (issue #1077): `replaceIn` resolves both spellings from the
  same row, so withholding one of two that work would be the same gap, while
  `pm.variables.get("data.email")` reads no column at all - the namespace is
  disjoint from the scopes there - and offering it in a name argument would
  teach a call that returns `undefined`.
  The bare entry says `(bare)` only where the prefixed one sits beside it,
  since that word exists to tell two adjacent spellings apart.
- **Generators belong to `replaceIn` alone.** `pm.variables.replaceIn` takes a
  template and interpolates it, so it gets brace-style completion including
  `{{$guid}}`; `pm.variables.get("$guid")` is not a lookup that resolves, so no
  generator is offered there.
- **The scoped `replaceIn` calls complete the same braces, narrowed to their
  scope** (issue #3147). `pm.environment.replaceIn`, `pm.globals.replaceIn` and
  `pm.collectionVariables.replaceIn` (issue #3133) resolve against that scope
  alone, so `{{` inside them offers that scope's variables, as their `get("…")`
  does, plus the generators and the identity that every `replaceIn` resolves.
  A bound row's columns are offered there too, in both spellings, because the
  scoped call resolves them from the same row; only the `get("…")` / `has("…")`
  of a single scope withhold them. `pm.iterationData` has no `replaceIn`, so it
  offers nothing.
- **So does the identity** (issue #1057). `{{$vu}}` and `{{$iteration}}` are
  offered inside `replaceIn`, from the same `ITERATION_VARIABLES` table the URL
  and body editors read, because that is where they resolve - the script
  resolver answers them with the numbers the request beside the script was
  bound with. They are offered in no other script list, since neither is a name
  any lookup answers. Unlike a generator, the identity is never withheld for a
  same-named scope variable: the engine resolves these two names ahead of every
  scope, so a variable called `$vu` shadows nothing.

The dotted `pm.*` completions (served by the engine, see
[the scripting docs](../engine/scripting/index.md)) yield inside a string literal so
the two lists never appear together.

---

## Scope labels

`ResolvedVariable.scope` is a display hint used by the variable inspector:

| Value         | Meaning                        |
|---------------|--------------------------------|
| `"global"`    | Came from globals              |
| `"collection"`| Came from any collection layer |
| `"environment"`| Came from the active environment |

The variables table's "Copy for agent" line (`variableReference`) names the scope the resolver would pick for editing that definition - the environment, collection or globals the row is stored in, the one a commit targets by `sourceId` - not the resolved value, which is never in the line.

`VariableOrigin.scope` is wider - a `VariableOriginScope` (`VariableScope |
"row"`), as the origins list can carry a bound row. Nothing can edit a row's
cell, so it is never a value `ResolvedVariable.scope` reports or a target
`updateVariable` writes to.
