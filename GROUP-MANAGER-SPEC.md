# Group Manager: Build Spec

A LUNA Add On for building, checking and using mix groups quickly. Separate from Auto Sort
on purpose: it works on any session, sorted by hand or by any tool, and when Auto Sort is
installed it reads Auto Sort's per-track data to make smarter groups.

- Add On id: `com.ahlstromaudio.group_manager`
- Manufacturer: Ahlstrom Audio
- Target: LUNA 3.1.2 or later, `@uaudio/luna-builder-sdk` 3.1.2 Update 2 (2026-12-01) or later
- Language: American English in UI, docs and code comments (same as Auto Sort)

---

## 1. Features

| # | Feature | One line |
|---|---|---|
| 1 | Membership grid | Tracks down the side, groups across the top, click to add or remove |
| 2 | What moves | Pick a track, see every track that would follow it, and overlap warnings |
| 3 | Groups from folders | One click: a group per folder, kept in sync |
| 4 | Smart groups | Membership by rules (category, folder, name, color, LUNA label), auto-updating |
| 5 | Group trim and switches | A trim fader per group, plus group mute and solo |
| 6 | Copy plugins across a group | Copy an insert chain from one member to the rest |
| 7 | Group sets | Save and recall a whole set of groups and their links |
| 8 | Quick link | Temporarily link selected tracks, then unlink |

Build in that order (section 10).

---

## 2. SDK surface

| SDK | Use |
|---|---|
| `session.groups` (`load`, `items`, `onChange`, `add`, `reorder`, `affectedTracks`) | List, create, order, query groups (SDK facts 215-218) |
| `group.name`, `attributes`, `order`, `members` (props), `addMembers`, `removeMembers`, `delete` | Read and edit one group |
| `Luna.GROUP_ATTRIBUTES` = `edit`, `mix`, `plugin`, `send` | Group links |
| `Luna.folderTree(session)` | Tracks and buses as a folder tree, for the grid rows |
| `session.tracksInOrder`, `session.buses`, `channel.folderUid`, `channel.color`, `channel.name` | Rows and facts |
| `track.instrumentDetermined` | LUNA's detected instrument, a fallback category source |
| `channel.controls` (gain, mute, solo), `control.begin()` / `end()`, `Luna.bindGesture` | Group trim fader and switches, touch-bracketed |
| `session.transaction(name, fn)` | One undo step per user action |
| `effect.copyTo(destination)`, `channel.effects` | Copy plugins across members |
| `session.storage.context(...)` | Smart group rules, group sets for this session; read Auto Sort's data |
| `luna.preferences.context('com.ahlstromaudio.group_manager')` | Settings and group set templates across sessions |
| `session.context.selectionTracks`, `session.selectTimeline({ tracks })` | Selection sync, quick link |
| `luna.raw` | Gaps below |

**Gaps in the typed SDK** (use the UA plugin's `add-feature` skill, verify each in LUNA):

- **Rename a group and change its links.** `group.name` and `group.attributes` are read-only
  props. Try a raw `set` on the group node's `name` and `group_attributes` (CSV in the order
  `edit,mix,plugin,send`, fact 215). If LUNA refuses, fall back to delete and recreate with
  the same members inside one transaction, and update any stored references to the old uid.
- **Turn a group on or off** without deleting it. LUNA keeps the enabled groups per edit
  context (`selection_groups`, fact 215). Read it with `luna.raw.get` on the context; test
  whether a raw `set` works. Until verified, hide the on/off switch.
- **Suspend all groups** (fact 218 mentions the context's groups being suspended). Find the
  property with "Inspect context" (section 9) before building anything on it.

---

## 3. Track facts

Every row resolves to a set of facts that features 3 and 4 use:

| Fact | Source, in order |
|---|---|
| `category` | Auto Sort per-track data (if present) → `INSTRUMENT_MAP`-style mapping of `instrumentDetermined` → name keywords → none |
| `subtype` | Auto Sort per-track data → name keywords (BGVs, Lead, Kick, ...) → none |
| `folderPath` | the folder tree (`Vocals/BGVs`) |
| `name`, `color` | the channel |
| `lunaLabel` | `track.instrumentDetermined` |
| `factsSource` | `autosort`, `luna`, `name` (shown as a small tag in the grid) |

Keep the mapping and name keywords in `facts.js`. Copy Auto Sort's category ids
(`drums`, `perc`, `bass`, `guitars`, `keys`, `synths`, `strings`, `vocals`, `fx`) so the two
add-ons agree, but **do not import Auto Sort's code**. The add-ons must install and work
independently.

### 3.1 Reading Auto Sort (optional)

Auto Sort 0.5 publishes this in session storage (its spec section 5.5, schema 1):

- Context `com.ahlstromaudio.auto_sort.tracks`, record = track uid, fields `category`,
  `subtype`, `categorySource`, `lunaLabel`, `dest`, `sortedAt`.
- Context `com.ahlstromaudio.auto_sort`, record `lastRun`, fields `schema`, `at`, `preset`,
  `trackIds`, `createdFolders`. `at` is written last.

Rules:

- Load both contexts on session bind. If they don't exist, run without them. No error, no
  nag. Settings show "Auto Sort data: found (schema 1) / not found".
- Accept only `schema === 1`. On any other value, ignore Auto Sort data and show
  "Auto Sort data: unsupported version".
- Follow `lastRun.at` with `onChange`. When it changes, refresh facts and run smart group
  updates (feature 4) for `trackIds`, or for every track if `trackIds` is missing.
- Never write to Auto Sort's contexts.

### 3.2 Without Auto Sort

After any change to `folderUid`, `order` or the track list, wait for `quietSec` (default 3)
of no further changes, then refresh facts and run smart group updates. Never during playback.

---

## 4. Feature 1: membership grid

```
                 [+ Group]                Drums   Vox    BGVs   Gtrs
                                          E M     M      E M    M P
 ▾ Music
   ▾ Drums       (folder)
       Kick                                ●
       Snare                               ●
 ▾ Vocals
       Lead Vox                                   ●
       BGV 1                                      ●      ●
       Gtr L                                                     ●
```

- Rows: `Luna.folderTree(session)` in session order, folders collapsible, buses included
  (groups can hold buses). Folder rows show a summary dot when all or some children are in a
  group; clicking a folder's cell adds or removes all its children.
- Columns: groups by `order`. Header shows name, the E/M/P/S link toggles, member count.
  Drag headers to reorder (`session.groups.reorder`).
- Click a cell: add or remove that member, one undo step. Click and drag down a column to
  paint several cells; that is one undo step if group commands work inside a transaction
  (verify, section 9), otherwise one per cell.
- **New group**: from the current selection in the grid or in LUNA. Name, links (default
  `mix` + `edit`, a setting).
- Rename, change links, delete from a header menu (see the gaps in section 2). Delete asks
  first and says how many members it has.
- Group colors: LUNA groups have no color. Keep an optional color per group uid in session
  storage (`com.ahlstromaudio.group_manager.view`) for the header and cell dots.
- Filter box: show only rows whose name, folder or category match.
- Two-way selection sync with LUNA (setting, default on), as Auto Sort does it.
- Follow every change made in LUNA live: groups added, removed, reordered, members changed.

Window: `targets: ["window", "editor"]`. The grid is wide, and docked under the timeline
(editor) is a good fit for it. Default `window`, about 900 × 560, `min_width` 480.

---

## 5. Feature 2: what moves

- Select a track (in the grid or in LUNA). For each link (edit, mix, plugin, send), ask
  `session.groups.affectedTracks(track, attribute)` and highlight the answer in the grid with
  one color per link.
- `affectedTracks` also counts LUNA's selection grouping (selected tracks move together) and
  skips groups that are switched off or suspended (fact 218). Show that in a line above the
  grid: "Selection grouping is on: 4 selected tracks also move".
- **Overlap warnings**, computed locally from `members` and `attributes`:
  - a track in two or more groups that share a link (both have `mix`), listed per track:
    "Snare: in Drums (M) and Drum Bus Feed (M). Moving it moves 11 tracks."
  - a group whose members include a folder and that folder's children (possible
    double-moves; verify what LUNA does)
  - empty groups
- Warnings panel with "Show in grid" per item.

---

## 6. Feature 3: groups from folders

- Button: **Make groups from folders**. Opens a list of folders with checkboxes (default:
  every folder that holds tracks directly), the group name (default: folder name; nested
  folders `Vocals BGVs` or just `BGVs`, a setting), and links.
- Creates the groups, or adds missing members to an existing group of the same name.
- Option **Keep in sync** (default on): stores the group as a smart group whose rule is
  "folder is X" (feature 4), so new tracks landing in the folder join it, and tracks moved
  out leave it.
- Include subfolders: per folder, off by default.

---

## 7. Feature 4: smart groups

### 7.1 Definition

Stored in session storage, context `com.ahlstromaudio.group_manager.smart`, record = group
uid:

| Field | Value |
|---|---|
| `rules` | list of rules; a track is a member if **any** rule matches |
| `pinnedIn` | track uids always in, whatever the rules say |
| `pinnedOut` | track uids never in |
| `auto` | `true` = update by itself, `false` = only when "Update now" is clicked |

A rule has up to five conditions; every condition it sets must hold (same as Auto Sort's
rules, so it feels familiar):

| Condition | Matches when |
|---|---|
| `category` | the track's category (section 3) is one of these |
| `subtype` | the track's subtype is one of these |
| `folder` | the track is in this folder path (option: or below it) |
| `nameHas` | the name contains any keyword, at the start of a word |
| `color` | exact color |
| `lunaLabel` | LUNA's detected instrument is one of these |

### 7.2 Updating

- Triggers: Auto Sort's `lastRun.at` (3.1), the quiet-period watch (3.2), and "Update now".
- Compute the wanted members, diff against `group.members`, then `addMembers` /
  `removeMembers` in one transaction named "Update smart groups" (or one step per group if
  transactions don't work with group commands).
- **Only manage groups that are smart.** Groups made by hand in LUNA or in the grid are never
  changed by an update.
- A manual cell click on a smart group writes a pin (`pinnedIn`/`pinnedOut`) instead of
  fighting the rules. The cell shows a pin icon. Right-click: "Remove pin".
- Never update during playback; queue it until stop.
- A preview before the first auto update of a new smart group: "Will add 6, remove 0".

### 7.3 Smart group templates

Ready-made definitions in preferences, applied with one click: "Drums (category drums)",
"All vocals", "BGVs (subtype BGVs or name has bgv, harm, oohs)", "Guitars", "Keys and synths".
Users can save their own from any smart group.

### 7.4 Presets from session templates (agreed 2026-12-09)

**Why:** set a template's groups up once; every mix made from it gets them without more work.

- **Build:** open the template, ••• > Build preset from template. Every folder is ticked and
  becomes a smart group with only a folder rule; untick any. Each takes the tracks directly in
  its folder unless "subfolders" is ticked (so parents and children don't overlap). Smart groups
  already in the session can go in too, with their own rules. A preset keeps each group's name,
  links, color and rules, and is attached to a template.
- **Apply by itself** (setting, on by default) when Session Prep's New Mix has finished and the
  mix's template has a preset: members in one undo step, with a message naming the preset. Once
  per mix. Never during playback, never in the template itself, and never in an older mix that
  is only being opened again (more than an hour after New Mix finished).
- **By hand:** any preset, in any session.
- A group with a preset group's name is taken over, not duplicated: what it held beyond the rules
  is pinned in. Groups not in the preset are never touched.
- **Session Prep** writes record `newMix` in `com.ahlstromaudio.auto_sort`: `templateUid` and
  `templateName` when the session is made, `at` (ISO text) last, when the run is over.

Approaches considered: match on Session Prep's sorting preset (no change there, but two templates
can share one); save the groups in the template itself (nothing to match, but every change means
opening and saving the template); record the template (picked: exact, and presets change without
touching the template). Offering instead of applying was the alternative to "by itself".

---

## 8. Features 5 to 8

### 8.1 Group trim and switches (feature 5)

Per group, in a strip view (a second tab, "Strips"):

- **Trim fader**, a VCA-style offset in dB, starting at 0 on press. Moving it adds the same dB
  to every member's gain, keeping the balance inside the group. Members already near the
  top of their fader travel stop at their max; show which ones hit the limit.
- Implementation: on pointer down `control.begin()` on every member's gain, on move write each
  member's `start + offset` (in dB through the taper), on pointer up `end()` on all. This
  writes automation on each member in Write/Touch/Latch, which is the point.
- Undo: aim for one undo step per drag. **Verify** how LUNA records simultaneous touches on
  several controls; `session.transaction(..., { continuous: true })` keeps only the last
  command, so it does not suit several controls at once.
- Group **mute** and **solo** buttons: set all members, one undo step. Show mixed state when
  members differ.
- A summed peak readout per group from members' meters (subscribed only while the tab is
  visible).

**Built 2026-12-09.** LUNA carries a touched write to the rest of a Mix group, but with every member
touched and written each moves once, in one undo step (verify 7), so it works as described above.
**Changed the same day (the user's ask):** the fader holds its place like a VCA instead of starting at
0 on each press, and a group may have no links at all, so only its strip moves it.
The level shown is the loudest member's, not a sum: LUNA's meter scale isn't documented in dB.

### 8.2 Copy plugins across a group (feature 6)

**Dropped 2026-12-13 (the user's call):** LUNA already copies plugins and plugin strips, and a copy
here would be less intuitive (LUNA's `move_insert` carries the plugin's automation and shuffles an
occupied slot down instead of replacing it). The plan below is kept for reference.


- Pick a source member and which of its insert slots to copy.
- For each other member: `effect.copyTo` into the same slot index, or the first empty slot
  (setting). A slot already holding a plugin is skipped unless "Replace" is ticked.
- Confirm list first ("Copy 3 plugins to 5 tracks; 2 slots will be replaced"), then one
  transaction. Verify `copyTo` inside a transaction; the SDK notes insert calls no longer time
  out inside a batch since Update 2.

### 8.3 Group sets (feature 7)

- **Save set**: every group's name, links, members (as uids, plus name and folder path to
  rematch in other sessions), smart definitions and on/off state (once 2's gap is verified).
- Saved per session in session storage, and as templates in preferences.
- **Recall**: preview the diff, then apply in one transaction: create missing groups, fix
  links and members, optionally delete groups not in the set (off by default, asks).
- Applying a template in another session matches tracks by smart rules first, then by
  folder path + name, then by name; unmatched entries are listed.
- Typical sets: "Editing" (edit links on), "Mixing" (mix only), "Stems" (by deliverable).

### 8.4 Quick link (feature 8)

- Button or shortcut: link the selected tracks with chosen links as a temporary group named
  `Quick Link`. Toggle off deletes it. One per session; making a new one replaces the old.
- Mark it in session storage so a crash or reload can find and offer to remove a leftover.

---

## 9. Verify in LUNA

Add Settings > Troubleshooting: "Inspect groups", "Inspect edit context" (raw dumps).

1. Group commands (`new_group`, `add_group_members`, `remove_group_members`) inside a
   `session.transaction`: one undo step, no hang?
2. Raw `set` of a group's `name` and `group_attributes`: accepted? undoable?
3. The edit context's `selection_groups`: shape, and does a raw `set` turn a group off?
4. Where "groups suspended" lives, if anywhere.
5. Does the `mix` link carry mute and solo, or only gain and pan?
6. A group holding a folder and its children: what moves?
7. Simultaneous `begin`/write/`end` on several gains: undo steps and automation result.
8. `effect.copyTo` in a transaction: one undo step?
9. Reading `com.ahlstromaudio.auto_sort.tracks` from this add-on in real LUNA, and getting
   `onChange` for `lastRun.at` while Auto Sort runs.
10. Window and editor targets both work; `run_hidden` keeps smart groups updating while
    hidden.

Record every answer in this add-on's `CLAUDE.md` under "SDK facts learned the hard way".

---

## 10. Milestones

1. Scaffold, manifest, facts layer (with and without Auto Sort data), Troubleshooting dumps.
   Install and run checks 1 to 4.
2. Feature 1: grid, create, membership, reorder, live follow, selection sync.
3. Feature 2: what moves and overlap warnings.
4. Features 3 and 4: groups from folders and smart groups.
5. Feature 5: strips with trim, mute, solo.
6. Features 6 to 8.
7. README, `CLAUDE.md`, `ua-builder pack`.

---

## 11. Project setup

```sh
npx ua-builder new luna-group-manager --name "Group Manager" --categories "Workflow,Mixing & Mastering"
```

- `manifest.json`: id above, `targets: ["window", "editor"]`, `floating: true`,
  `run_hidden: true`, `unload_on_close: false`, `show_with_session: false` (setting the user
  can flip later), width/height per 4.
- Classic `<script>` globals and a vendored `luna.global.js`, same as Auto Sort, so the two
  projects look alike.

Code layout:

```
facts.js        track facts, category mapping, Auto Sort reader (no DOM)
groups.js       grid model, overlap analysis, membership diffs, raw gap helpers (no DOM)
smart.js        smart group rules, matching, pins, update planner (no DOM)
strips.js       trim math, limits, switch states (no DOM)
sets.js         save, diff, recall, cross-session matching (no DOM)
main.js         window, tabs: Grid / Strips / Smart / Sets / Settings
index.html      layout and styles, matching Auto Sort's look (dark UI, accent #F7C449)
tests/          vitest on Luna.MockEngine for every module
tests/fixtures/ a mix-template session with folders, groups, and Auto Sort data (schema 1)
CLAUDE.md       project notes, conventions, facts learned
```

Conventions (copied from Auto Sort): logic files have no DOM and are tested there; every
change to the session is one undo step where the SDK allows; never delete a group the user
made without asking; never delete a track.

Install UA's plugin in Claude Code before starting:

```sh
claude plugin marketplace add uaudio-labs/luna-builder-sdk
claude plugin install ua-luna-builder@luna-builder-sdk
```

Use its skills: `create-add-on` to scaffold, `add-feature` for the gaps in section 2,
`test-add-on`, `verify-add-on` before calling a milestone done, `debug-connection` when the
browser and LUNA disagree.
