# Group Manager: LUNA Add On

A LUNA Add On for building, checking and using mix groups. Separate from Auto Sort on purpose
(it works on any session), but reads Auto Sort's per-track data when it's there. Built with
UA's LUNA Builder SDK (`@uaudio/luna-builder-sdk` 3.1.2 Update 2). Plan: `GROUP-MANAGER-SPEC.md`
(section numbers below refer to it).

Current version: **0.4.2** (2026-12-14): first-run tour. 0.4.1 (2026-12-13): header height. 0.4.0 (2026-12-09): strips that work like VCAs,
groups without links. 0.3.0
(2026-12-09): presets from templates. 0.2.0 (2026-12-09): milestones 3, 4a and 4b, the backlog below. 0.1.1
(2026-12-04): the ui-kit look. 0.1.0 (2026-12-03): milestones 1 and 2.
- **Milestone 1 built.** Checks 1 to 4 run in LUNA on 2026-12-03 (answers below).
- **Milestone 2 built** and first tried in LUNA. Rename fell back to recreate (as expected);
  the grid then kept the old name until an undo/redo. Fixed with `refreshGroup` (see SDK
  facts), not yet re-tried in LUNA.
- **Rename and links work in place in LUNA** (check 2 re-run, 2026-12-03) now that the raw
  write goes to the property path. Undo step count not yet confirmed.
- **Group on/off works from the Add On** (2026-12-08) with a hand-made line (verify 4c): steps 1
  to 3 passed in LUNA and the header switches work. Still opt-in: Troubleshooting > "Switch
  groups with a hand-made line" > "Use for header switches" (`settings.groupSwitch`; header
  ON/OFF becomes a button using `setGroupsOnText`). A plain SDK write still breaks LUNA's list
  (see SDK facts).

- **Milestone 3 built and tried in LUNA** (2026-12-04): what moves and overlap warnings
  (`moves.js`). Off groups drop out of the moves line, Mix carries mute and solo (verify 5),
  and a group holding a folder and its tracks moves each member once (verify 6).

- **Milestone 4a built** (2026-12-08), mock only so far: the smart group engine (`smart.js`),
  groups from folders with Keep in sync, pins, the updater and its preview bar. Not yet tried in
  LUNA (verify 11).

- **4a tried in LUNA** (2026-12-08): working, pins too.
- **Milestone 4b built** (2026-12-08), mock only so far: the rule editor (••• > New smart
  group, group menu > Make smart… / Edit rules…) with a live preview, built-in templates and
  your own (`settings.templates`, in LUNA's preferences).

- **Presets from templates built** (2026-12-09, backlog 8, spec 7.4) and **working in LUNA**. Needs the
  matching Session Prep change (`rememberTemplate`, `markMixDone`).

- **Milestone 5 built** (2026-12-09): the Strips view. Works in LUNA, with
  holding faders and groups without links (verify 15, 16).

**Milestone 6 skipped** (2026-12-13, the user's call): copying plugins is LUNA's own (spec 8.2);
group sets overlap presets and quick link overlaps LUNA's selection grouping.
- **Header height** (2026-12-13, the user's ask; works in LUNA): drag the bottom edge of the grid's header
  band (`.headgrip` on every header cell; the corner's takes arrow keys). Double-click: standard
  222 px. Saved as `settings.headHeight` (null = standard). At least what the header needs plus 40 px
  for the name (`headMin`, measured), at most 480 px and the window's height minus 160 px.

**Next:** nothing planned. Open: automation with strips (verify 15), Session Prep 0.7.1's release.
Report the text-value bug (verify 4b, check 5) to UA.

## Backlog (the user's notes, 2026-12-08; to talk through before building)

Built 2026-12-08 (mock only), the user's answers in brackets:
1. [Keep click = pin in/out] **Cmd-click** a smart group's cell removes the pin (folder: every pin
   inside). The right-click cell menu stays.
2. **Click a group header**: select its members here and in LUNA (`selectTimeline`), open the
   folders above them, scroll to the first. The group menu is now right-click (Shift+F10 on the
   name). LUNA's track list can't be scrolled from the SDK (only the timeline's time).
3. Done: corner messages never widen the corner.
4/5. **Shift-click headers** builds a group selection (`groupSel`, top stroke). A link button or
   ON/OFF on any selected header applies to all of them: links one undo step per group (raw
   sets can't share a transaction), on/off one write (`setGroupsOnText`, needs the opt-in).
6/7. **Hide and Focus** (2026-12-08). The first version (group menu items, a plain list write)
   **works in LUNA**. Now each group header has two toggles under the links: an eye (hide its
   members, folder rows too when members; again to show them) and a focus target (hide every grid
   channel except members, what's inside member folders and the folders above members; again to
   put back the list from before the focus). With several groups selected they act on all. State:
   `hiddenLive`, read with `G.readHidden` on bind and on window focus, then followed by
   `G.watchHidden` (a raw subscribe on the session, filtered to `contexts/main/hidden_tracks`).
   **The SDK's `session.context.property('hidden_tracks')` never changed in LUNA** (2026-12-08: no
   lit buttons, Focus couldn't be ended, Show all stayed grayed out). Focus is page state
   (`focusState`), kept until ended here or until something it hid is shown again. The group menu has the same two (Hide/Show, Focus/End focus) and Show all
   tracks (also in •••). No confirmation, not undo steps (LUNA's own hide isn't either).
   Recorder facts (Troubleshooting > "Watch LUNA hide a track"): LUNA pushes
   `contexts/main/hidden_tracks` as a **real JSON list**, `"000…0"` (32 zeros) first, then one uid
   per push; showing removes them and leaves the zeros. Never set, it reads as the text `"[]"`. The
   editor context's copy stays `"[]"`. `G.writeHidden` sends a plain list (`luna.raw.set`) to main
   only, built by `G.hiddenList` (LUNA's order and zeros kept), and reads it back.
- **Stable grid** (2026-12-08, the user's ask): the name column is a fixed `--names` (260 px), and
  the E/M/P/S badges beside track names are gone (they changed its width and didn't always match).
  What moves still tints the row and says why in its tooltip; the corner line keeps the counts.
- **Click on empty space** in the grid (corner, past the last column, below the rows) clears the
  row and group selections and the warning tints, and LUNA's selection when kept in step
  (`selectTimeline({ tracks: [] })`, untried in LUNA).
- **Group colors from folders** (Settings, `settings.folderColors`, default on): a group with no
  picked color takes the color of its folder (`S.folderColorFor`: a smart group with one folder
  rule, else a folder named like the group, short or with parents).
8. **Build preset from template**: built 2026-12-09, see Presets below. [Applied automatically]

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
npm run pack                     # -> luna-group-manager.lunaaddon, only the shipping files (scripts/pack.mjs: add a new script file to its SHIP list)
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
| `moves.js` | `GMMoves`, no DOM: `whatMoves` (LUNA's `affectedTracks` per link, else the same rule worked out locally), `describe` (the moves line), `overlaps` (shared links, folder + its contents, empty groups) |
| `smart.js` | `GMSmart`, no DOM: smart group definitions (storage), rule matching, `wantedMembers`, plans and `applyPlans` (one transaction), pins, groups from folders (`folderChoices`, `makeGroupsFromFolders`), `factsKey` for the updater |
| `presets.js` | `GMPresets`, no DOM: presets from session templates: the stored list, building, planning and applying, Session Prep's `newMix` record, when to apply by itself |
| `strips.js` | `GMStrips`, no DOM: group trim (`beginTrim`), mute and solo, group level, and the group fader check (verify 7) |
| `groups.js` | `GMGroups`, no DOM: grid rows and columns, cell states, membership plans, create, rename/links (raw set, else recreate), reorder, group colors, raw dumps, checks 1 and 2 |
| `tutorial.js` | `GMTour`, the first-run tour (2026-12-14, the user's ask, like Session Prep's; works in LUNA): `STEPS` (`target` CSS selector, none or off screen = centered card; title, text) and `create({ before, onDone })`. Shown once on the first grid with a session after LUNA's preferences load (`settings.tutorialSeen`); replay from ••• > Take the tour and Settings > Help. No ? button, so the top tools keep their size |
| `main.js` | The window: Grid, Strips and Settings views, painting, header menu, dialogs, selection sync, troubleshooting |
| `index.html` | Layout and styles: the LUNA look from UA's ui-kit (luna style, list window pattern), every value from `vendor/ua-ui-kit/list-window-tokens.css` |
| `icon.png`, `icon.svg` | The Add On's icon (manifest `icon`, 512 px, transparent corners), made 2026-12-13 from `icon.svg` with headless Chrome: the membership grid, three group chips in Session Prep's icon colors, tracks in its gold. LUNA stores it but doesn't draw it in its menus yet |
| `tests/helpers.js` | Sets the `Luna` global, loads the logic files, connects the mix fixture |
| `tests/fixtures/mix.js` | Mix-template session: nested folders, 5 groups (an overlap on Mix, an empty one), LUNA labels on 3 tracks, Auto Sort data. `autoSort` option: `'schema1'` (default), `'categories'`, `'schema2'`, `null` |
| `tests/facts.test.js`, `tests/groups.test.js`, `tests/moves.test.js`, `tests/onoff.test.js`, `tests/smart.test.js`, `tests/session.test.js`, `tests/hide.test.js`, `tests/presets.test.js`, `tests/strips.test.js`, `tests/tutorial.test.js` | 171 tests |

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

**What moves** (spec 5). The row it's about: the last row clicked, else the first selected.
`whatMoves` asks `session.groups.affectedTracks(id, link)` for each of the four links (fact
218: LUNA's answer already counts selection grouping, groups that are off and suspended), and
explains it: the groups that carry each link (on, holding it, with that link), other selected
tracks (selection grouping), groups holding it that are off. If LUNA refuses, `localAffected`
applies the same rule. Shown as a line in the grid's corner (per link: count; groups and notes in its tooltip) and as
a tint (`--moved-row`) and a tooltip line on every row that moves (no badges, so the name column keeps its width);
moved rows get a left stroke. Asked again only when its inputs change (row, LUNA's selection,
grouping, suspended, groups on, any group's links or members): a key in `currentMoves`, and a
generation number drops stale answers. ••• > Show what moves (`settings.showMoves`). The mock
doesn't model groups that are off (LUNA does).

**Overlap warnings** (spec 5), local: a channel in two or more groups sharing a link (with how
many tracks a Mix move on it reaches, off groups marked `[off]`), a group holding a folder and
something inside it when the group has Mix (verify 6: LUNA moves each member once, but the
level change is heard twice, on the track and on the folder bus), empty groups. The ⚠ button in the tools shows the count and toggles
tints (`--warn-row`, amber stroke) on the rows and group headers the warnings are about; a
tinted row's tooltip says why, a collapsed folder stands for what's inside, and it scrolls to
the first. Nothing above the grid changes size (2026-12-08, the user's ask): messages show in
the grid's corner (Settings keeps its own line), and a smart group's waiting first update shows
on its header (amber ↻) with Apply / Keep it as is in its menu.

**Rename and links** (spec 2 gap). `luna.raw.set(group.path + '/name', name)` /
`(group.path + '/group_attributes', 'edit,mix')`: works in LUNA (check 2). If refused and Settings allows:
`delete_group`, then raw `new_group` with **the same uid**, members and links, then
`reorder` back to its old place. Two undo steps. Keeping the uid means stored colors (and
later smart definitions) need no remapping.

**Settings** live in `luna.preferences.context('com.ahlstromaudio.group_manager')`, key
`settings` (`syncSelection`, `defaultLinks`, `allowRecreate`), with a web-storage cache.
Group colors: session storage `com.ahlstromaudio.group_manager.view`, record = group uid,
field `color` (not undoable; view state).

**Smart groups** (spec 7). Session storage context `com.ahlstromaudio.group_manager.smart`,
record = group uid, one field per part: `rules`, `pinnedIn`, `pinnedOut`, `auto`, `confirmed`.
Plain writes, not undo steps (like settings). A rule's conditions all hold; any rule matches. A
folder rule keeps the folder's uid and its path (`Vocals/BGVs`), so it survives the folder being
remade with the same name. Rules reach tracks and plain buses, never folder buses (pins can).
- Only groups with a definition are ever changed. An update is one transaction "Update smart
  groups" with raw posts inside (check 1's pattern); never during playback (held until stop).
- Triggers: `S.factsKey` (parent, name, color, category, subtype, LUNA label per channel) changes
  on a render → `createQuietTimer` (3 s); Auto Sort's `lastRun.at` → at once; Update now (group
  menu, ••• menu, cell menu). Opening the window counts as a change, so edits made while it was
  closed are caught up.
- First automatic change of an unconfirmed definition goes to the group header (amber ↻) and its menu (Apply / Keep it as is, which turns off
  auto). Groups from folders start confirmed (they match their folder when made).
- A click, paint or Add/Remove selected on a smart group writes a pin and then brings the members
  in line. Pins show as a corner mark (a folder: anything inside pinned). Right-click: Remove pin.
- A smart group that's gone keeps its definition until the session is next opened (`pruneDefs`),
  so undoing a delete, or a rename that remakes the group under the same uid, keeps it smart.

**Rule editor** (spec 7.1, 7.3): the `#rulesPanel` footer, state in `editor` (`{ gid, rules }`,
plain rule objects edited in place; condition edits only refresh the preview, add/remove rule or
a template rebuild the boxes). Choices come from `S.choices` (the session's categories,
subtypes, LUNA labels and colors, used ones first; unused dimmed). Save on a group:
`S.saveRules` (members one undo step "Smart group rules", pins kept, confirmed). New:
`S.createSmartGroup` (one undo step "New smart group"). Templates: `S.TEMPLATES` (Drums, All
vocals, BGVs, Guitars, Keys and synths) plus the user's, `{ name, rules }` replaced by name;
a folder condition in a template finds the folder by path in another session.

**Groups from folders** (spec 6). ••• > Groups from folders. Folders that hold tracks directly are
picked; subfolders per folder; group names "Folder name" (`BGVs`) or "With parent folders" (`Vocals BGVs`) (`settings.folderNames`); links;
Keep in sync (`settings.keepInSync`). One transaction "Groups from folders". A group with the
same name gets only the missing members; when it becomes smart, what it held outside the folder
is pinned in, so syncing never drops it. Folder names with `"`, `\` or line breaks are skipped.

**Presets** (spec 7.4, `presets.js`). Stored in LUNA's preferences, key `presets`:
`{ presets: [{ name, groups: [{ name, links, color, rules }] }], byTemplate: { uid: name } }`
(template package uids without dashes; the name is the identity). `changePresets` starts from what
LUNA holds, so two pages don't overwrite each other's list.
- Build panel (`#presetPanel`, `P.presetChoices`): every folder ticked, direct tracks only; a folder
  that already has a group gives its links, picked color and (if smart in another way) rules.
  Non-folder smart groups are offered too; plain groups aren't.
- Apply (`P.applyPreset`): one transaction "Group preset", then links of taken-over groups (an undo
  step each, raw sets), definitions and colors. Same-named groups are taken over, extras of plain
  ones pinned in.
- By itself (`autoApplyPreset`, `settings.autoPreset`): Session Prep writes record `newMix`
  (`templateUid`, `templateName`, then `at` when the run is over) in `com.ahlstromaudio.auto_sort`.
  `P.autoPreset` decides: `at` under an hour old, not the template itself, and `at` not equal to the
  mark in session storage `com.ahlstromaudio.group_manager.preset`. The mark is written before
  applying, so the window and editor pages don't both do it; a failure isn't retried.
- An empty smart group that updates by itself is no longer an overlap warning.

**Groups without links** (2026-12-09, the user's ask: then only the strip moves the members, like a
VCA). `setGroupLinks(…, [])` is a raw set of `''`, read back; if LUNA refuses it's reported, **never
done by recreating** (the new group could be refused too and the old one is gone). New groups:
`G.postNewGroup` tries `new_group` with `''`, else makes it with Edit, and `G.clearLinks` takes that
off after the transaction (an undo step each). The SDK's `groups.add` refuses an empty list.

**Strips** (spec 8.1, `strips.js`, the `#strips` view; GRID / STRIPS in the tools). One strip per
group, in LUNA's order; the search field filters them by name.
- **The fader holds its place, like a VCA** (2026-12-09, the user's ask; it first sprang back to 0):
  it shows how far the strip has moved its members. State per group `{ db, held }`, stored in
  `com.ahlstromaudio.group_manager.view`, field `trim` (not an undo step). Travel: LUNA's +12 taper,
  down to -inf. Double-click: back to 0. Right-click: the same, or Call this 0 dB (tracks stay).
- `T.beginTrim(chans, state)` touches every member, `move(db)` writes each at its start plus the
  strip's change, `end()` sends the last move, then releases, and gives the new state. `held`: where a
  member at an end of its fader would be, so the balance comes back in a later drag; dropped once it
  was moved off that end. A member at -inf by itself stays. Arrow keys: 0.5 dB (Shift 0.1).
- Undo: LUNA undoes the faders only. Each trim is logged with the levels before and after
  (`logTrim`, in memory), and the strip follows when the faders are found at one (`followUndo`).
  After a reload the log is gone: an undo then leaves the strip where it was.
- A track that joins a group isn't moved by the strip's current dB, only by later moves.
- "+N also move": tracks outside the group that LUNA carries along (other Mix groups that are on,
  selection grouping), worked out with `M.localAffected`.
- Mute and solo: `T.toggleSwitch`, all members in one transaction; mixed goes to on.
- The meter is the **loudest member** (0..1 as LUNA sends it), not spec 8.1's sum: the SDK doesn't
  say how that scale maps to dB. Followed only while the view shows and the page is visible.
- Strips are rebuilt only when `stripKey` changes, never during a drag (`trimming`); a smart update
  waits for the drag. Messages go to a fixed line at the bottom.

## SDK facts learned the hard way

- **After Session Prep's New Mix, the window stayed on the old session** (2026-12-08, LUNA):
  LUNA didn't tell this page that the new session came forward. `G.followSession` rebinds when
  the SDK's current session changes, re-reads `/sessions/focused_session` whenever the session
  list changes, and `main.js` asks again on window focus, becoming visible and (at most every
  2 s) a click. `bindSession` also waits for `buses.membersReady()`: a folder not read yet has
  no folder mode, so its tracks showed at the top with no folder rows.
  Second try (same day): LUNA **dropped this page's connection** during the swap; the SDK
  reconnected but nothing rebound, so the window sat on "reconnecting…" with no tracks and
  "data not found". Now a reconnect re-reads the focused session and binds from scratch, and a
  session bound while `loaded` is false is bound again when it turns true. The mock can't drop a
  connection, so this is untested until LUNA.
- **Session Prep is Auto Sort renamed** (0.7, same id `com.ahlstromaudio.auto_sort`, same
  storage contexts). The UI says Session Prep; code names stay `autoSort`.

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
- **Never write `selection_groups` through the SDK** (only with `rawTextSet`, verify 4c). As text (`store.set` on the property) LUNA quoted it
  again; as a list (`raw.set(ctx + '/selection_groups', [uids])`) LUNA set it to `null`.
  Both times LUNA switched **every** group off and the editor context became `[]`; the user
  had to switch them back on in LUNA. `parseGroupsOn` still reads the double-quoted form.
- **`session.undoUid.onChange` merges quick changes** (seen on the mock): three undo steps in one
  frame call it once. To count steps, use `luna.raw.subscribe` on the session, filtered to `undo_uid`.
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
4c. Hand-made line (2026-12-08). **Works in LUNA** (all three steps, then the header switches):
   step 1 stored `A "q"` exactly as sent (`as-sent`); step 2 wrote the list of 3 uids back and
   main and editor read back the same, groups unchanged in LUNA; step 3 switched group A off
   (main and editor both without its uid). LUNA reads compact JSON (`["a","b"]`) fine; it
   needn't be pretty-printed. **Confirms the bug model: LUNA drops a text value's first and last
   character and keeps the rest, escapes included.** `rawTextSet(luna, path,
   text)` asks the SDK to `raw.set` a quote-free placeholder and, for that one call only, wraps
   `WebSocket.prototype.send` to swap `"placeholder"` for `"text"` with the quotes left as they
   are (browser API only, no SDK internals; the SDK calls `socket.send` synchronously in
   `request`, `luna.raw` is the port and caches nothing). If LUNA drops the first and last
   character and keeps the rest (check 5), `set <ctx>/selection_groups "["a","b"]"` stores
   `["a","b"]`. Ladder, each step unlocking the next per session:
   1. `checkRawFrame`: rename to `NAME "q"`, read back (`as-sent` / `cut` / `other` /
      `refused`), rename back. Harmless.
   2. `checkOnOffRewrite`: write the current list back unchanged (compact JSON, sorted), main
      then editor, each read back; stops after main if main is wrong. Can switch every group off.
   3. `checkGroupSwitchText`: flip the picked group. Then check in LUNA that only it changed
      and that it stops moving its tracks (the moves line shows it).
   Tests: `tests/onoff.test.js` against a stand-in socket modelling LUNA's strip (and `cut`,
   `null` failures). The mock doesn't use a WebSocket, so on the mock step 1 says `refused`.
5. Does the `mix` link carry mute and solo, or only gain and pan? **Yes, mute and solo too**: with
   an active group linked on Mix, muting or soloing one member mutes or solos them all (2026-12-04).
   Also (milestone 3): switching a group off in LUNA drops its tracks from the moves line, so
   `affectedTracks` leaves out groups that are off, as fact 218 says.
6. A group holding a folder and its children: what moves? **Each member once** (2026-12-04,
   group Edit + Mix with the Drums folder bus, Kick inside it and Bass outside): Bass −3 dB moved
   Kick and the Drums bus −3 dB each (not Kick twice); the Drums bus −3 dB moved Kick −3 dB;
   nudging Bass's clip one step moved Kick's one step; cut and trim likewise; every undo one
   step. So LUNA doesn't double anything, but on Mix the folder's tracks are heard twice as far
   (their fader and the bus). The folder warning is only for groups with Mix, and says that.
7. Simultaneous `begin`/write/`end` on several gains: undo steps and automation.
   **Run in LUNA 2026-12-09** (Troubleshooting > "Run fader check", `T.checkGroupFaders`; group on,
   Edit + Mix, four members all at 0 dB):
   - Touching and writing **one** member moves the others too: LUNA's grouping applies to an Add
     On's touched writes.
   - Touching **all** and writing all: each lands where written (-1 dB, not more), **one undo step**
     for the drag. In a transaction: the same. Mutes: the same, with and without a transaction.
   - Not measured: a group that is off or has no Mix link (one undo step?), members at different
     levels, one holding while the rest move (`unevenFaders`, added since: what a member at the top
     of its fader does), solos (`allSolosInOneStep`, added since), automation in Write/Touch/Latch.
8. `effect.copyTo` in a transaction: not needed (copying plugins dropped, spec 8.2).
9. Reading `com.ahlstromaudio.auto_sort.tracks` in real LUNA, and `onChange` for `lastRun.at` while Auto Sort runs (needs Auto Sort to write `lastRun`).
10. Window and editor targets both work; `run_hidden` keeps the page alive while hidden.
11. Milestone 4a in LUNA: groups from folders is one undo step and the new groups come out on
    (raw `new_group` inside a transaction; the mock leaves them off). Move a track into a
    synced folder: it joins about 3 s later, one undo step "Update smart groups". Not during
    playback; it happens at stop. A pin click is one undo step for the members. Does
    `session.transport.playing` read right without loading anything?
13. Hide and focus: **work in LUNA** (2026-12-08): the plain list write hides tracks, the header
    toggles light up, Focus ends with a second click, Show all tracks enables. Still to try: folder
    rows hiding when the folder is a member.
12. Milestone 4b in LUNA: **works** (2026-12-09): Make smart… on a plain group (preview matches,
    one undo step), New smart group from a template (one undo step, group on), a saved template
    showing up after restarting LUNA (preferences). Also working: folder rows hide when the folder
    is a member, the empty-space click clears LUNA's selection, header drag to reorder.
14. Presets in LUNA: **work** (2026-12-09, the user's test): built from the template, then applied
    by itself after a New Mix from it.
15. Strips in LUNA: **work** (2026-12-09, the user's test): trim, mute, solo, faders that hold, the
    strip following Cmd+Z; a trim on a group without links is **one undo step**. Still open: the
    fader check's newer tests, automation in Touch or Latch.
16. Groups without links: **LUNA accepts them** by raw set of `''`, and they survive saving and
    reopening (2026-12-09). Still open: `new_group` with `''` (undo steps for a preset of them).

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
