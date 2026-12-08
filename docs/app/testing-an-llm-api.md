---
description: >-
  Testing an LLM API in Vayu - start from a streaming chat completion or messages template, read the reply as it streams, assert on it, load test it, and record token counts and cost as metrics.
---

# Testing an LLM API

Most LLM APIs speak one of two wire shapes: an OpenAI-compatible **chat
completion** or an Anthropic-style **messages** call, both answered as a
`text/event-stream`. Vayu ships a template for each, so the first send is
already a streaming request with the auth, headers, body and reply text set up.

The path is short: start from a template, set three variables, send and read the
reply, assert on it, then load test it.

## 1. Start from a template

Two entry points create the same request:

- The chevron beside **+** in the Collections sidebar, **New request from a
  template**.
- The command palette: **New request: Chat completion (OpenAI-compatible)** and
  **New request: Messages (Anthropic-style)**.

Either lands in the collection the **+** button would use, and opens the new
request.

| | Chat completion (OpenAI-compatible) | Messages (Anthropic-style) |
|---|---|---|
| Request | `POST {{baseUrl}}/v1/chat/completions` | `POST {{baseUrl}}/v1/messages` |
| Auth | Bearer token `{{apiKey}}` | API key in the `x-api-key` header, `{{apiKey}}` |
| Other headers | `Content-Type: application/json`, `Accept: text/event-stream` | `anthropic-version: 2023-06-01`, `Content-Type: application/json`, `Accept: text/event-stream` |
| Body | `model`, `stream: true`, `stream_options.include_usage`, `messages` | `model`, `max_tokens`, `stream: true`, `messages` |
| Event stream | on | on |
| Stream text path | `$.choices[0].delta.content` | `$.delta.text` |
| First content marker | none | `content_block_delta` |
| Assertion | the body contains `[DONE]` | the body contains `message_stop` (Anthropic sends no `[DONE]`) |

A template carries no host, key or model name. Anything provider-specific
beyond the table, such as a `system` prompt, a different `max_tokens`, or an
OpenAI-compatible server that mounts its API somewhere other than `/v1`, is an
edit to the request.

## 2. Set the variables

The templates read three variables. Define them as collection variables or in an
environment (see [Variables](variable-resolution.md)):

| Variable | Example |
|---|---|
| `baseUrl` | the host alone: `https://api.openai.com`, `https://api.anthropic.com`, or the address of a local server. The `/v1/...` path is the template's |
| `apiKey` | your key |
| `model` | a model your account can call |

Without them the URL, the auth and the body show `{{baseUrl}}`, `{{apiKey}}` and
`{{model}}` unresolved. Pointing `baseUrl` at a local or mock server is a way to
build a test without spending anything.

Both templates read the same three names, so two providers in one collection want
an environment each, with `baseUrl`, `apiKey` and `model` defined in both.

## 3. Send and read the reply

Press Send. The request returns as soon as the stream opens, and the events
arrive in the response's **Events** tab. Its **Text** view joins what the
**Stream text path** (Settings tab, under **Event stream**) reads from each
event, so the reply reads as a sentence instead of a column of JSON chunks.

The path is a JSONPath read on each event's JSON data, in the same subset
`assert.jsonpath` reads (see [Elements](../engine/elements.md)). The two presets in the Settings tab are the two templates' paths. An event the
path does not match, such as a role-only chunk, a ping or the `[DONE]` sentinel,
is skipped. For a provider that streams a different shape, set the path to
wherever the text sits in one event; leave it empty to see rows only. A path that
matches no event leaves the Events tab on its rows, with a note naming the path
once the stream has ended, in a History sample or a collection step as in the builder.
A path outside the subset, such as one with no leading `$`,
is flagged under the field and left out of the save until it is fixed; the rest of the
request still saves.

A server that fails partway through a reply often says so inside the stream, as
an `event: error` frame or as a data object carrying an `error` member, with a
`200` status. The engine marks such an event, the Text view then shows a callout
above the reply, the Rows view puts an **error** chip on the row, and the
strip's header counts them ("2 errors"). The Events tab itself carries a red
dot in place of its event count, so a failure shows while another tab is
selected, and a finished response's spoken summary adds "1 stream error" or
"N stream errors". In the Text view the "closed by the server" note is left out
beside an error callout; the Rows view keeps it. The count comes from the
engine, which counts every event it received, so a long reply whose error came
after the stored events were cut still shows the dot, and the Text view then
says an error event was not kept, in place of the "closed by the server" note. The
[execute reference](../engine/api-reference/execute.md) states what counts.

## 4. Assert

Each template's closing assertion is an **Assert text** element on the Elements
tab: it checks that the stream finished rather than being cut off. A streamed
step's body is the stream's `event:` and `data:` lines, so a word one event
carried is in the body the assertion searches.

Add more elements the same way. Common checks for an LLM endpoint:

- **Assert text** on the body for a string the answer must contain.
- A post-request script that fails the step on an error the stream reported
  mid-reply, which the `200` status hides:

  ```javascript
  pm.test('the stream reported no error', function () {
      pm.expect((pm.response.events || []).some((e) => e.isError)).to.be.false;
  });
  ```

- A post-request script that reads the assembled reply, which exists whenever a
  stream text path is set:

  ```javascript
  pm.test('the model answered in French', function () {
      pm.expect(pm.response.streamText || '').to.include('Bonjour');
  });
  ```

The script runs once, after the stream has ended. See
[`pm.response.events`](../engine/scripting/response.md#pmresponseevents---a-streamed-runs-events)
for the event list, `pm.response.streamText` and the markers that say whether
the stored list was cut.

## 5. Load test

The **Load Test** button next to Send runs the request under load. A streaming
request gets four stream-only budgets in the dialog's **Pass/fail budgets**,
which are the numbers that matter for an LLM: how long until the first token,
how fast tokens arrive, and how many streams failed in band. The dialog also sets the caps a stream ends at.

| Budget | What it measures |
|---|---|
| **Time to first event p95 at most** | From sending to the first frame. A preamble event (Anthropic's `message_start`, an OpenAI role-only chunk) makes it near zero, so it is not time to first token. |
| **Time to first match p95 at most** | From sending to the first appearance of the request's first content marker, which is the first token. It needs the marker set on the request; a run with no marker has no figure, and the budget fails. |
| **Events per second at least** | How fast events arrive once the stream is flowing. |
| **Stream errors at most** | How many streams carried an error event after a `200`, which the error rate does not count. `0` means no stream may fail. |

### Set the first content marker

The marker is the request's **First content marker** field, in the Settings tab
under **Event stream** (shown when Event stream is on). It is a literal string,
matched against the raw stream bytes, not against parsed JSON. Two presets fill
it:

| Preset | Marker | For |
|---|---|---|
| `content_block_delta` | `content_block_delta` | Anthropic-style streams, where that event carries the first text |
| `"delta":{"content":"` | `"delta":{"content":"` | OpenAI-compatible streams |

The messages template sets `content_block_delta`, so a load run of a request
created from it reports a **first match** row. The chat completion template
leaves the field empty: the OpenAI-compatible preset depends on the server's JSON
spacing, and a marker that never matches fails the budget. Set it on that request
once you have seen your server's stream.

Pick the string that first appears with the first token of the provider you
call. The **Stream text path** field above it has its own two presets,
**OpenAI-compatible** (`$.choices[0].delta.content`) and **Anthropic**
(`$.delta.text`), and a different job: it reads the reply text, where the
marker only timestamps its first byte.

### Read the stream card

A load run's Performance tab and a sequential run's tab both show the report's
stream card, which opens with three tiles, **events/s**, **events** and
**streams**, then rows of the percentiles p50, p95, p99 and max across the run's
streams: **first event**, **first match**, **max gap** (the longest pause
between two events inside one stream) and **events/s**. A row appears only when
the run measured it, so **first match** is missing for a request with no first
content marker. The fields and their units are in the
[load runs reference](../engine/api-reference/load-runs.md#streaming-under-load-stream).

### Wait out Retry-After

A provider under load answers `429` or `503`, usually with a `Retry-After`
header naming how long to back off. The **Wait out Retry-After** switch, in the
Load test dialog and the collection run dialog, makes a virtual user wait that
long before its next request. The response that carried the header still counts
as a response. In the Load test dialog it sits under the load profile, not in
Recording & limits. It applies in every mode except Constant RPS, whose schedule
does not wait on a response; there the dialog shows a note in its place.
**Longest Retry-After wait** (ms) caps one wait.
The [reference](../engine/api-reference/load-runs.md#retry-after-back-off-retryafterbackoff)
has the field names and the cap.

The report says which case a run was in, by warning title:

- **Most responses were rate limited**: back-off was off and over half of the
  responses were `429`. The run measured the provider's limit, not its speed.
  The callout tells you to turn on **Wait out Retry-After**, or, for a Constant
  RPS run, that the switch does not apply there.
- **Virtual users waited out Retry-After**: back-off was on and waits happened,
  so the run's rate is lower than the one you set.
- **Retry-After back-off skipped on a constant-rate run**: the switch was on in
  Constant RPS mode, where it has no effect.

Every request in a load test is a real call to the provider. It is billed, and
it counts against your rate limit, so start with a short run and a low rate, and
keep the template's `max_tokens` or an equivalent cap on the body.

## Recipes: tokens and cost

Vayu has no price table and no model list. Prices change and differ by account,
so cost is something you compute from the usage the API reports, with the price
as a variable you own.

Both recipes record a custom metric, and a custom metric belongs to a run: use
a **Load test** on the request, or put it in a collection and use **Run
collection**, sequential or load. A single Send has no run to record into.
A `metric.record` element records on either kind of load run. A `pm.metrics`
call in a post-request script works on a single-request load run only when the
script runs inline ([Record cost](#record-cost)).

### Record token counts

Add a **Record a custom metric** element (`metric.record`) to the request, with
the counter type so the run reports a total, and run a load test of the request
or of the collection that holds it:

| Reply | Source | Path |
|---|---|---|
| Non-streaming, OpenAI-compatible | JSONPath | `$.usage.completion_tokens` |
| Non-streaming, Anthropic-style | JSONPath | `$.usage.output_tokens` |
| Streaming, OpenAI-compatible | Stream event JSONPath | `$.usage.completion_tokens` |
| Streaming, Anthropic-style | Stream event JSONPath | `$.usage.output_tokens` |

A JSONPath source reads the response body, which is only the body of a reply
that was not streamed. A **Stream event JSONPath** source reads the last event of a
stream whose JSON data has a match, one value per stream, which is where a
stream puts its final usage. That is why the chat completion template sets
`stream_options.include_usage`: without it an OpenAI-compatible stream carries
no usage at all. The run reports the metric under its name in
`customMetrics`, and shows it in a **Custom metrics** card: on a load run's
Overview tab, and on a sequential run's tab above the step list. The field names are the provider's, so check them against a
real reply. See [`metric.record`](../engine/elements.md#kinds) for the full
source list.

### Record cost

Cost is the usage times a price. Keep the price in variables, so it is one edit
when it changes. This post-request script is for a non-streaming step; the
prices are variables `priceInMicroUsd` and `priceOutMicroUsd`, in millionths of
a dollar per token, and the usage fields are OpenAI-compatible (an Anthropic-style
reply names them `input_tokens` and `output_tokens`):

```javascript
const usage = pm.response.json().usage;
const priceIn = Number(pm.variables.get('priceInMicroUsd'));
const priceOut = Number(pm.variables.get('priceOutMicroUsd'));

pm.metrics.counter('cost_microusd',
    usage.prompt_tokens * priceIn + usage.completion_tokens * priceOut);
```

Counting in millionths of a dollar keeps the counter a whole number of the
smallest unit you care about. `pm.metrics.counter` adds to a running total and
throws a `TypeError` for a negative or non-finite increment, so a price
variable that is not set (`NaN`) fails the script loudly rather than recording
nothing. The same call for a streamed OpenAI-compatible step reads the usage off the
events:

```javascript
const events = pm.response.events || [];
const usages = events
    .map(function (e) { try { return JSON.parse(e.data).usage; } catch (_) { return null; } })
    .filter(Boolean);
const usage = usages[usages.length - 1];

if (usage && !pm.response.eventsTruncated) {
    pm.metrics.counter('cost_microusd',
        usage.prompt_tokens * Number(pm.variables.get('priceInMicroUsd')) +
        usage.completion_tokens * Number(pm.variables.get('priceOutMicroUsd')));
}
```

A script runs after the run, on a sample, unless it is marked to run inline,
and `pm.metrics` throws in that deferred replay. That holds for a load run of a
single request as well as a scenario load run. For a single-request load run,
turn the element's **Run inline** switch on, or set the dialog's **Scripts**
toggle to **All inline**; an unmarked script is deferred and throws. See
[Custom metrics](../engine/scripting/execution-metrics-data.md#custom-metrics-pmmetrics)
and [where it throws](../engine/scripting/execution-metrics-data.md#where-it-throws_1)
for where `pm.metrics` is available.

### Budget the cost

A counter is reported as `value`, so a run can be failed on it. In the load
dialog or the collection run dialog, **Pass/fail budgets** has a **Custom metric
budgets** list: add `cost_microusd`, the stat `value` and a ceiling, which is
the threshold `custom.cost_microusd.value`. A run that spent more than the
ceiling fails that budget.

`value` is the stat a counter has: a counter is a running total with no
distribution, so `p50`, `p95`, `p99` and `max` have nothing to read. A budget on
one of those is reported as not evaluated and counts as missed, never as a pass
(`rate` reads the same total as `value`).

The metric has to be recorded for the budget to judge it: a `metric.record`
element records on any load run, and a script on a single-request load run
records only when it runs inline (see [Record cost](#record-cost)).
