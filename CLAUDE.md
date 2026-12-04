# Group Manager: LUNA Add On

A LUNA Add On for building, checking and using mix groups. Separate from Auto Sort on purpose
(it works on any session), but reads Auto Sort's per-track data when it's there. Built with
UA's LUNA Builder SDK (`@uaudio/luna-builder-sdk` 3.1.2 Update 2). Plan: `GROUP-MANAGER-SPEC.md`
(section numbers below refer to it).

Current version: **0.1.1** (2026-12-04): the ui-kit look. 0.1.0 (2026-12-03): milestones 1 and 2.
- **Milestone 1 built.** Checks 1 to 4 run in LUNA on 2026-12-03 (answers below).
- **Milestone 2 built** and first tried in LUNA. Rename fell back to recreate (as expected);
  the grid then kept the old name until an undo/redo. Fixed with `refreshGroup` (see SDK
  facts), not yet re-tried in LUNA.
- **Rename and links work in place in LUNA** (check 2 re-run, 2026-12-03) now that the raw
  write goes to the property path. Undo step count not yet confirmed.
- **Group on/off: read-only.** Headers show ON/OFF from `selection_groups`. Writing it broke
  LUNA's groups both ways tried (see SDK facts), so the writers and check 4b are gone.
  Troubleshooting > "List commands" dumps LUNA's commands to find its own switch.

**Next:** milestone 3 (what moves and overlap warnings). Group on/off from the Add On is
blocked by a LUNA bug (verify list 4b, check 5); report to UA.

## First-time setup

1. UA's plugin: `.claude/settings.json` enables `ua-luna-builder`. Use its skills:
   `add-feature` for the gaps in spec section 2, `test-add-on`, `verify-add-on` before calling
   a milestone done, `debug-connection` when the browser and LUNA disagree.
2. The SDK source for tests is expected at `../sdk/luna-builder-sdk` (same as Auto Sort).
   `npm install && npm test`.
3. `npx ua-builder install` links this folder into LUNA's Add Ons folder.

## Commands

```sh
npm test                         # vitest against Luna.MockEngine
npx ua-builder serve             # http://localhost:8790/
npx ua-builder probe "http://localhost:8790/" --mock tests/fixtures/mix.js \
  --wait "<js>" --expr "<js>" --settle 400 --screenshot out.png
npx ua-builder pack
npx ua-builder install
```

Probe tip: to run a script of clicks, start it from `--wait` and have the wait return
`window.__started ? window.__done === true : (window.__started = true, <start script>, false)`.
A wait that returns true once started reads the result before the script finishes.

## Files

| File | What it is |
| --- | --- |
| `manifest.json` | id `com.ahlstromaudio.group_manager`, `targets: ["window", "editor"]` (window default, 900 × 560, `min_width` 480), floating, `run_hidden: true`, `unload_on_close: false`, `show_with_session: false` |
| `facts.js` | `GMFacts`, no DOM: category ids (Auto Sort's), `INSTRUMENT_MAP`, name and subtype rules, `folderPath`, the Auto Sort reader (`readAutoSort`, `watchAutoSort`), `channelFacts`/`allFacts`, `createQuietTimer` (for spec 3.2, not wired yet) |
| `groups.js` | `GMGroups`, no DOM: grid rows and columns, cell states, membership plans, create, rename/links (raw set, else recreate), reorder, group colors, raw dumps, checks 1 and 2 |
| `main.js` | The window: Grid and Settings tabs, painting, header menu, dialogs, selection sync, troubleshooting |
| `index.html` | Layout and styles: the LUNA look from UA's ui-kit (luna style, list window pattern), every value from `vendor/ua-ui-kit/list-window-tokens.css` |
| `tests/helpers.js` | Sets the `Luna` global, loads the logic files, connects the mix fixture |
| `tests/fixtures/mix.js` | Mix-template session: nested folders, 5 groups (an overlap on Mix, an empty one), LUNA labels on 3 tracks, Auto Sort data. `autoSort` option: `'schema1'` (default), `'categories'`, `'schema2'`, `null` |
| `tests/facts.test.js`, `tests/groups.test.js` | 77 tests |

Classic `<script>` globals and a vendored `vendor/luna.global.js`, like Auto Sort.

**Look** (2026-12-04): UA's ui-kit (`../luna-ui-kit`, commit 214be42), luna style, list window
pattern, its `tokens.css` copied to `vendor/ua-ui-kit/`. Pure LUNA look, no gold accent. Top
tools = + GROUP (light primary), search, ••• (Expand/Collapse all, Settings). The grid's header
band is the column header; rows 26 px with color chips; New group is the tools footer; menus
are the kit's menu. Not covered by a pattern (kit surfaces reused): the membership grid and
group headers, the dialog, the Settings page. `inert`, `<details>` and `<dialog>` are
unverified in LUNA's web views, so the dialog traps focus by hand and Troubleshooting is a
button disclosure. Space on a focused button is claimed and clicks on release (the kit's
rule), so it doesn't also start LUNA's transport. To restyle, use the kit's `apply-style`
skill (plugin `ua-ui-kit@luna-ui-kit`) or read its `styles/luna/STYLE.md`. Strips,
Smart and Sets tabs come with their milestones (`smart.js`, `strips.js`, `sets.js`).

## How it works

**Facts** (spec 3). Category: Auto Sort's per-track `category` → LUNA's `instrumentDetermined`
through `INSTRUMENT_MAP` → name keywords → none. `factsSource` is `autosort`, `luna` or `name`
and shows as the row tag's color. Subtype: Auto Sort's, else name rules (BGVs, Harmonies,
Adlibs, Doubles, Lead, Kick, Snare, Toms, OH, Rooms, Hats, Acoustic, Electric; first match
wins, so "Lead Vox Dbl" is Doubles). Folder path from `Luna.folderTree`. Facts are recomputed
on every render, so folder moves and renames show at once.

**Auto Sort's data** (spec 3.1), read-only:
- `found`: `lastRun.schema === 1`. `unsupported`: any other schema, and then nothing of Auto
  Sort's is used. `none`: neither context exists (no error, no nag).
- `categories`: per-track `category` fields but no `lastRun` record. **This is what Auto Sort
  0.5 actually writes today** (only `category`, in `com.ahlstromaudio.auto_sort.tracks`; no
  `lastRun`, `subtype`, `schema` or `sortedAt`). Group Manager uses those categories. For
  the rest, Auto Sort has to start publishing spec 3.1's fields.
- `watchAutoSort` follows `lastRun.at` and the contexts appearing, then re-reads.

**Grid** (spec 4). Rows: `Luna.folderTree(session)` without click/count-in tracks, master and
cue buses (typed `cue_0`, `cue_1`, ...). Folder cells summarize the tracks and plain buses
inside, at any depth: full dot = all, ring = some. A dashed square = the folder bus itself
is a member (Option-click toggles it). Collapsed folders are this window's own state, not
LUNA's `collapsedFolders`.
- A click or a paint down a column is **one** `add_group_members` or `remove_group_members`
  call, so one undo step without needing a transaction. Only uids not already in are added
  (fact 216).
- Rebuilds are coalesced per animation frame and held back during a paint.
- New group: grid selection, else LUNA's; a selected folder brings what's inside it. Name
  suggestion: the shared folder, else the first track's name. Names are made unique here.
- Dialogs are drawn in the page: LUNA's web view can't be relied on for `prompt`/`confirm`.

**Rename and links** (spec 2 gap). `luna.raw.set(group.path + '/name', name)` /
`(group.path + '/group_attributes', 'edit,mix')`: works in LUNA (check 2). If refused and Settings allows:
`delete_group`, then raw `new_group` with **the same uid**, members and links, then
`reorder` back to its old place. Two undo steps. Keeping the uid means stored colors (and
later smart definitions) need no remapping.

**Settings** live in `luna.preferences.context('com.ahlstromaudio.group_manager')`, key
`settings` (`syncSelection`, `defaultLinks`, `allowRecreate`), with a web-storage cache.
Group colors: session storage `com.ahlstromaudio.group_manager.view`, record = group uid,
field `color` (not undoable; view state).

## SDK facts learned the hard way

- **A group remade under the same uid keeps its old properties in the SDK's mirror** (LUNA,
  not the mock). The collection reuses the path, `store.wasRead` is still true, so the new
  node is never read and the grid shows the old name until a push (undo/redo). `refreshGroup`
  reads the node (`luna.store.load(path, { levels: 3 })`), the list and the member rows again.
  Test: "shows the new name even when the cache still holds the old one".
- **`selection_groups`** (edit contexts `main` and `editor`) is the list of group uids that
  are on, as a pretty-printed JSON **string**. Switching a group off in LUNA removes its uid
  from both. `session.context.property('selection_groups')` reads, watches and writes it; the
  SDK doesn't load it, so `loadGroupsOn` reads the context first.
- **`luna.raw.set(path, value)` writes ONE value to a PROPERTY path**
  (`/sessions/s/groups/g/name`, `'Vocals'`). Sending `{ name }` to the node path is refused
  as `uasrv.invalid_property` by LUNA and the mock alike: 0.1's check 2 "refusal" was this.
  The mock stores a plain property set but **doesn't push it**, so `rawSetGroup` re-reads
  the group when no push comes within a second.
- **Never write `selection_groups`.** As text (`store.set` on the property) LUNA quoted it
  again; as a list (`raw.set(ctx + '/selection_groups', [uids])`) LUNA set it to `null`.
  Both times LUNA switched **every** group off and the editor context became `[]`; the user
  had to switch them back on in LUNA. `parseGroupsOn` still reads the double-quoted form.
- Mock cue buses have `busType` `cue_0` ... `cue_3` (not `cue`).
- The mock puts a new folder, and a track moved into a folder, **first** in its parent, so
  the fixture's session order is not the order it was built in.
- Group member order is by member row id. A fixture that adds rows by hand must use
  `engine.nextRow()`, or rows the mock adds later sort before them.
- `engine.requests` entries have `path` (no `cmd: 'post'`); filter on the command name.
- The typed group calls (`groups.add`, `addMembers`) wait for LUNA to show the result. In a
  batch transaction LUNA holds pushes until commit, so they would wait it out. Check 1 uses
  raw posts inside the transaction for that reason.

## Verify in LUNA (spec 9)

Settings > Troubleshooting has the tools. Record each answer here.

1. Group commands in one `session.transaction`: one undo step, no hang? **Yes: one undo
   step, 9 ms, no hang** (2026-12-03). Raw posts inside the transaction.
2. Raw `set` of `name` and `group_attributes`: **accepted** with the property-path write
   (`raw.set(group.path + '/name', 'X')`), 2026-12-03. (The first run's refusal was the wrong
   shape: an object to the node path.) **Each write is its own undo step** (the check showed
   four). So a rename or a link change from the grid is one undo step.
3. The edit context's `selection_groups`: **a JSON array string of the uids that are on**,
   same in `main` and `editor`; switching GUITAR BUS off in LUNA removed its uid from both
   (2026-12-03). Whether a write switches a group: **check 4b** (see 4b below). The header
   switch shows once it has worked (`settings.groupSwitch`).
4. Where "groups suspended" lives: `groups_suspended` (false) is in both contexts, also
   `selection_grouping` (true), `all_group`, `mix_group_override` (false), `show_hide_groups`
   and `before_group_show_hide` (null). **Suspending groups in LUNA sets `groups_suspended`
   to `true` in both contexts**; nothing else changes, `selection_groups` keeps every uid
   (2026-12-03).
4b. Writing `selection_groups` (2026-12-03): as text → double-quoted; as a list → `null`.
   Both switched every group off. Not writable this way. "List commands" (2026-12-03): the
   session's commands have nothing for on/off (only new/delete/members/order/affected); the
   contexts and groups list none at their own level. `contexts/<ctx>/commands` (about 70
   edit commands) has nothing for groups either (`force_enable_check` is unrelated).
   - Describe (2026-12-03): `force_enable_check` is a command node with one property,
     `enabled: true`, and no parameters: command availability, **not groups**. A group node
     has only `type`, `rowid`, `uid`, `name`, `group_attributes`, `order` and `members`:
     no enabled flag.
   - Record for 10 s while switching GUITAR BUS off and on in LUNA: LUNA writes
     `contexts/main/selection_groups` then `contexts/editor/selection_groups`, the same
     pretty-printed JSON text, and re-sends `main/selection_controls`. **`undo_uid` doesn't
     change: switching a group is not an undo step.**
   - Hypothesis for both broken writes: LUNA serializes the value sent to JSON text and
     strips the first and last character (expecting quotes). Text → escaped text with
     backslashes (seen). A list `["a","b"]` → `"a","b"` → invalid → `null` (seen). So a list
     inside a list, `[["a","b"]]`, would leave `["a","b"]`. **Tried: also `null`, every
     group off.** Guess wrong; the button is gone (`tryGroupSwitch` kept in groups.js).
   - The SDK sends `set <path> <JSON.stringify(value)>`. LUNA's stored text had the quotes
     removed but `\"` and `\n` kept, so the new guess is that LUNA strips a text value's
     quotes without undoing its escapes. Check 5 tests that safely with a group name
     holding a quote and a backslash. If it holds, it's a LUNA bug for UA, and the only
     way to write the list would be a raw frame outside the SDK.
   - Any non-text value (list, nested list) → `null`. Only text is accepted.
   - **Check 5 (2026-12-03) confirmed it:** sent `GUITAR BUS "q" a\b`, LUNA stored
     `GUITAR BUS \"q\" a\\b`. **LUNA bug: a text value set by an Add On keeps its JSON
     escapes.** So `selection_groups` (JSON text, full of quotes) can't be written through
     the SDK at all, and names with `"`, `\` or line breaks come out wrong. `renameGroup`
     and `createGroup` refuse those characters (`UNSAFE_TEXT`). ON/OFF stays read-only.
5. Does the `mix` link carry mute and solo, or only gain and pan?
6. A group holding a folder and its children: what moves?
7. Simultaneous `begin`/write/`end` on several gains: undo steps and automation.
8. `effect.copyTo` in a transaction: one undo step?
9. Reading `com.ahlstromaudio.auto_sort.tracks` in real LUNA, and `onChange` for `lastRun.at` while Auto Sort runs (needs Auto Sort to write `lastRun`).
10. Window and editor targets both work; `run_hidden` keeps the page alive while hidden.

Also to try in LUNA for milestone 2: painting with a real pointer, header drag and drop in
LUNA's web view (the menu has Move left / Move right as a fallback), selection sync both ways
with folders selected.

For the ui-kit look (2026-12-04, only checked in Chrome on the mock): sticky header and row
names while scrolling, grid layout of the top tools, keyboard focus rings, Space on a focused
button not starting playback, Escape closing our menu/panel/dialog and otherwise reaching LUNA,
the dialog keeping focus.

## Conventions (from Auto Sort)

- American English in UI, docs and comments.
- Logic files have no DOM and are tested on `Luna.MockEngine`; `main.js` only wires the page.
- Every change to the session is one undo step where the SDK allows.
- Never delete a group the user made without asking; never delete a track.
- Don't import Auto Sort's code; copy the category ids. Never write Auto Sort's contexts.
