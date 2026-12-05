# Modules Directory

This directory contains feature-based modules organized by domain, each with its own components, types, and logic. What a module may import from another and from the shared layers is [Import layering](../../../docs/app/architecture.md#import-layering).

## Module Organization

**A module's main surface is imported from its own file, not from a barrel, by
anything that loads it lazily.** `Shell` mounts every surface but
`RequestBuilder` through `React.lazy` (#1146), and a barrel is one module: while
it imported `SettingsMain` from `@/modules/settings`, the Drawer's
`SettingsCategoryTree` - alive on every tab - came from that same file and put
the settings surface back in the startup chunk. The barrels below are still the
right import for anything already inside a surface; the deep path is what a lazy
boundary needs. The same reasoning is why `settings/main/app-panels.ts` and
`settings/engine-categories.ts` hold no components: whatever the always-mounted
chrome reads, it loads.

### Modules with Both Sidebar and Main Components

Some modules have components displayed in both the sidebar and main content area. These are organized into subdirectories:

#### `history/`

- **Location:** Both sidebar and main
- **Sidebar:** `sidebar/HistoryList.tsx` - List of runs
- **Main:** `main/HistoryDetail.tsx`, `main/LoadTestDetail.tsx`, `main/DesignRunView.tsx` - Run detail views
- **A design run opens as an editable copy, not a viewer.** `DesignRunView`
  renders the request builder itself, seeded from the stored run by
  `main/design-run-seed.ts`. The copy is detached: `id: null` and no `onSave`,
  so nothing typed in it can reach the saved request. Writing values back is a
  separate button that asks first.
- **Usage:**

    ```tsx
    // Sidebar
    import { HistoryList } from "@/modules/history/sidebar";

    // Main
    import { HistoryDetail } from "@/modules/history/main";
    ```

#### `variables/`

- **Location:** Both sidebar and main
- **Sidebar:** `sidebar/VariablesCategoryTree.tsx` - Tree navigation for variable scopes
- **Main:** `main/VariablesMain.tsx` - Variable editing interface, exported as
  `VariablesEditor`; the grid itself is `main/VariableTableEditor.tsx`
- **Usage:**

    ```tsx
    // Sidebar
    import { VariablesCategoryTree } from "@/modules/variables/sidebar";

    // Main
    import { VariablesEditor } from "@/modules/variables/main";
    ```

### Sidebar-Only Modules

#### `collections/`

- **Location:** Sidebar only
- **Components:** `CollectionTree.tsx` - Hierarchical tree of collections and requests
- **Usage:**
    ```tsx
    import CollectionTree from "@/modules/collections/CollectionTree";
    ```

#### `services/`

- **Location:** Sidebar only - the `services` drawer view (issue #502)
- **Components:** `ServicesPanel.tsx` - the local services (webhook inboxes, OAuth issuers, mock
  servers): status, copy-URL, start/stop, and the issuer's start dialog. A mock-servers row opens
  the `mock-server` tab (`modules/mock-server/`) rather than expanding in place, the same shape the
  inbox row already used. While Vayu's engine is down (`useEngineServing`, the same gate as the
  Dock's count) the cached rows read as stopped, since every service lived in its process
  (issue #3493). The inbox and
  mock-server tabs read the same gate (issue #3506).
- **Also exports** `useRunningServices()` and the `useRunningServiceCount()` derived from it, which
  the Dock's ambient indicator reads - one list over all three sources, because they disagree on
  their own terms (a stopped inbox stays listed, a stopped issuer or mock server does not), and
  `useRunningServicesPublisher()`, which pushes that list to the main process so a close can name
  what it is about to stop (issue #1363), and `useLiveRunPublisher()`, which pushes the run the
  app shows live (`stores/run-gate.ts`) beside it, so the same close names that run first. Both
  are gated on `useEngineServing`: a dead engine is running nothing (issue #3604)
- **Usage:**
    ```tsx
    import { ServicesPanel, useRunningServiceCount } from "@/modules/services";
    ```

#### `trash/`

- **Location:** Sidebar only - the `trash` drawer view (issue #989, over the engine's soft delete in #988)
- **Components:** `sidebar/TrashList.tsx` - deleted collections, requests, environments, saved examples and client certificates,
  newest first, each with restore and purge-for-good actions; `sidebar/TrashItem.tsx` - one row
- **Also exports** `retentionCopy()` and `retentionDaysFrom()` (`retention.ts`), which turn the
  engine's `trashRetentionDays` config entry into the sentence the view puts under its title; it
  says the sweep runs at the next start of Vayu, because the engine sweeps once at start (#3449)
- **A row shows what a purge destroys, not what a restore brings back:** a collection reads the
  engine's `purgeCollections` / `purgeRequests`, and a request or example names its owner
  (`parentName`) so same-named entries tell apart
- **Usage:**
    ```tsx
    import {
    	TrashList,
    	retentionCopy,
    	retentionDaysFrom,
    } from "@/modules/trash";
    ```

### Main-Only Modules

#### `request-builder/`

- **Location:** Main content area only
- **Component:** Main request builder interface for creating/editing HTTP requests
- **Usage:**
    ```tsx
    import RequestBuilder from "@/modules/request-builder";
    ```

#### `dashboard/`

- **Location:** Main content area only
- **Component:** Real-time load test metrics dashboard. A finished run (one
  whose report has arrived) renders History's `LoadTestDetail` instead, so the
  dashboard and History never draw the same run two ways (#2220)
- **Usage:**
    ```tsx
    import LoadTestDashboard from "@/modules/dashboard";
    ```

#### `welcome/`

- **Location:** Main content area only
- **Component:** Welcome screen shown when no request is selected
- **Usage:**
    ```tsx
    import WelcomeScreen from "@/modules/welcome/WelcomeScreen";
    ```

#### `mock-server/`

- **Location:** Main content area only - the `mock-server` singleton tab (issue #481 phase 3)
- **Component:** `MockServerView` - one running mock's route table (mode, hits, serving example) and
  live activity feed, plus copy-URL and stop. Opened from the Services drawer's mock-servers group,
  which used to expand this in place; a growing activity log needed the width the inbox tab already
  claimed for the same reason.
- **Usage:**
    ```tsx
    import MockServerView from "@/modules/mock-server";
    ```

### Bottom Panel Modules

The bottom panel (`components/layout/BottomPanel.tsx`) mounts one tab body per
entry of `BOTTOM_PANEL_TABS`, eagerly imported from the module barrel: the panel
is closed by default and renders nothing then, so a body is mounted only while
its tab is on screen.

#### `console/`

- **Location:** the bottom panel's first tab, Console (issue #3634)
- **Components:** `ConsoleTab` - everything this window sent, newest last, from the session
  ring (`stores/console-store.ts`): each Send, each collection-run step, and their scripts'
  requests and console lines, with type, level and text filters, Follow, Clear and Copy as cURL. The
  module also builds the rows both Send completions append (`appendSendToConsole`) and a
  collection run's step row (`step-row.ts`, imported by its own path from the run service).
- **A Send row names its request and offers "Open request"** (#4008): the saved name is copied onto
  the row when it is appended (a record, so a rename or trash leaves it alone), drawn before the
  method, matched by the search, and the button opens the request by `requestId`.
- **A Send row offers "Open run" when it knows its run**: a recorded buffered Send's `/execute`
  answer carries `runId` (#3679), a stream's comes from its finalized run, and a transient or
  unanswered Send has none.
- **A step row reads its exchange from History.** A `step` frame is constant-size, so the row's
  expansion asks for the run's report (`useRunReportQuery`, the query History's run view reads)
  only while it is open.
- **Usage:**
    ```tsx
    import { ConsoleTab } from "@/modules/console";
    ```

#### `logs/`

- **Location:** the bottom panel's second tab, Logs (issue #3635)
- **Components:** `LogsTab` - the files under `<data-dir>/logs/`, read and tailed through the main
  process while the tab is mounted
- **Usage:**
    ```tsx
    import { LogsTab } from "@/modules/logs";
    ```

### Overlay Modules

#### `palette/`

- **Location:** neither sidebar nor main - a dialog mounted once by `Shell`, like `ImportModal`.
- **Components:** `CommandPalette.tsx` (dialog, ⌘K chord, focus restoration), `PaletteResults.tsx`
  (grouping and rendering, mounted only while open), `sources/` (one hook per result family).
- **Extending it:** add a `sources/use*Items.ts` returning `PaletteItem[]` and list it in
  `PaletteResults`. Nothing else changes - the dialog knows nothing about where a result came
  from. Perform the action through the same call the sidebar makes rather than a new one.
- **Usage:**
    ```tsx
    import { CommandPalette } from "@/modules/palette";
    ```

## Import Guidelines

1. **For modules with sidebar/main split:** Use explicit paths (`/sidebar` or `/main`) for clarity
2. **For single-location modules:** Import directly from module root
3. **For convenience:** Modules with splits also export commonly used components from root index

## Structure Pattern

```
modules/
├── [module-name]/
│   ├── sidebar/          # Sidebar components (if applicable)
│   ├── main/             # Main content components (if applicable)
│   ├── components/       # Shared sub-components
│   ├── types.ts          # Type definitions
│   ├── index.ts          # Main exports with documentation
│   └── README.md         # Module documentation (for complex modules)
```
