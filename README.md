# Group Manager

A LUNA Add On for building, checking and using mix groups, by Ahlstrom Audio.

![Group Manager's grid: tracks and folders down the side, groups across the top, dots for members](docs/grid.png)

**[Download the latest release](https://github.com/ahlstromaudio/luna-group-manager/releases/latest)**
(`luna-group-manager.lunaaddon`) and double-click it to install in LUNA 3.1.2 or later. It
opens from Add Ons > Windows > Group Manager.

## About

Universal Audio's LUNA is a recording and mixing app. Its mix groups link tracks so that
edits, volume and pan, plugins or sends move together. LUNA's own group list shows one
group at a time. Group Manager shows every group against every track in one grid, so you can
see at a glance what's in each group, what overlaps and what's missing, and change it by
clicking or painting down a column.

It is built on UA's [LUNA Builder SDK](https://github.com/uaudio-labs/luna-builder-sdk), which
lets a web page talk to LUNA's engine over a local connection. It works on any session. When
the session was sorted by Ahlstrom Audio's other Add On, Auto Sort, Group Manager reads its
track categories; otherwise it uses LUNA's instrument detection and the track names.

The plan is in [GROUP-MANAGER-SPEC.md](GROUP-MANAGER-SPEC.md). Version 0.1 covers milestones
1 and 2 of 7.

## What it does

- **Membership grid.** Tracks and buses down the side (folders open and close), groups
  across the top. Click a cell to add or remove a track. Drag down a column to change
  several at once, as one undo step. Click a folder's cell to add or remove everything
  inside it; Option-click to add the folder bus itself.
- **Category tags.** Each track shows its category: green from Auto Sort, ochre from LUNA's
  instrument detection, grey from the name.
- **Group headers.** Name, member count, whether the group is on in LUNA (switchable from
  the header once turned on in Settings > Troubleshooting), and the Edit /
  Mix / Plugin / Send links. Click a link letter to switch it. Click the header to rename,
  change links or color, add or remove the selection, select members, move or delete (it
  asks first). Drag headers to reorder.
- **New group** from the selection in the grid, or LUNA's when nothing is selected here,
  with a suggested name.
- **Header height.** Drag the bottom edge of the group headers to show longer names; double-click
  it for the standard height.
- **Filter** rows by name, folder or category. Expand or collapse every folder, and Settings,
  are in the ••• menu.
- **Live.** Changes made in LUNA show at once, and the selection follows LUNA's both ways.
- **Every change is one undo step** in LUNA.
- **LUNA's look.** Styled with UA's [LUNA ui-kit](https://github.com/uaudio-labs/luna-ui-kit)
  (the luna style's list window pattern): its surfaces, type, top tools, tools footer and menu.
  Headers, links, menus and the dialog work from the keyboard.

- **What moves.** Select a track and see everything that moves with it, per link: a line
  in the grid's corner (how many tracks, through which groups) and a tint on each row that
  moves; its tooltip names the links. It's LUNA's own answer, so it counts selection grouping, groups that are off and
  suspended groups.
- **Overlap warnings.** A ⚠ count in the toolbar lists tracks in two groups that share a link
  (and how many tracks moving one reaches), Mix groups holding a folder and what's inside it (heard
  twice: on the track and the folder bus), and empty groups. Show jumps to each in the grid.

- **Groups from folders.** ••• > Groups from folders: tick folders (those holding tracks are
  ticked), pick links and group names (folder name, or with parent folders: `BGVs` or `Vocals BGVs`), and make them in one undo step. A
  group of the same name gets only what it's missing.
- **Smart groups.** With Keep in sync on, a folder's group follows its folder: tracks moved in
  join it, tracks moved out leave it, a few seconds after you stop moving things (never during
  playback; one undo step each time). Smart groups show ↻ in the header. Clicking a cell in a
  smart group pins the track in or out; right-click a pinned cell to let the folder decide
  again. The group's menu has Update now, Update by itself and Make it a plain group.

- **Rules and templates.** Make any group smart (its menu > Make smart…) or start a new one
  (••• > New smart group): rules on category, subtype, folder, name words, track color or
  LUNA's label, with a live preview of who's in and out before you save. Start from a template
  (Drums, All vocals, BGVs, Guitars, Keys and synths) or save your own for every session.

- **Presets from templates.** Open your mix template, then ••• > Build preset from template:
  every folder becomes a smart group (untick any), with its links and color. When
  [Session Prep](https://github.com/ahlstromaudio/session-prep)'s New Mix makes a mix from that
  template, its groups are made by themselves once the stems are sorted. Any preset can also be
  applied by hand in Settings. Needs a Session Prep version that records the template.

- **Strips.** Switch from Grid to Strips for a fader per group: drag it to move every member by the
  same dB, keeping their balance. The fader holds its place and is saved with the session, like a VCA.
  Switch off all of a group's links and only its strip moves it. It says which members reached the top of their
  fader and how many tracks outside the group LUNA moves along. Mute and solo the whole group with
  one click, and see the level of its loudest member.

Coming next: copying plugins across a group, group sets and quick link.

## How it was checked

- **168 tests** run against the SDK's mock engine (`npm test`), covering the grid model,
  membership changes, rename and links, colors, what moves, overlap warnings, smart
  groups, presets, strips and the facts layer.
- **Checks in real LUNA.** Settings > Troubleshooting has tools that ask LUNA questions the
  SDK's documentation doesn't answer: whether group commands undo as one step inside a
  transaction, whether a group can be renamed in place, where LUNA keeps which groups are on,
  and a recorder that lists every change LUNA makes while you work. The answers are recorded
  in [CLAUDE.md](CLAUDE.md) under "Verify in LUNA".

Some things learned that way:

- A raw write must go to a property's own path (`…/groups/<id>/name`). An object sent to the
  group's path is refused, which looks like "can't rename" but isn't.
- When a group is deleted and made again with the same id, the SDK's cache keeps the old
  one's properties. Group Manager re-reads it.
- LUNA keeps the escape characters in text that an Add On writes (`a"b` is stored as
  `a\"b`): it drops the first and last character of the value and keeps the rest. Through the
  SDK that makes LUNA's list of groups that are on impossible to write, and group names with
  quotes or backslashes are refused. Group Manager switches groups anyway by adjusting that
  one outgoing line itself (a placeholder swapped for the unescaped text as it leaves the
  page), tested step by step in LUNA before it was used. A report to UA is drafted in
  [docs/ua-feedback-draft.md](docs/ua-feedback-draft.md).

## Build from source

Needs Node.js 22 or later, and the LUNA Builder SDK checked out next to this folder at
`../sdk/luna-builder-sdk` (the tests load it from there; the page itself uses the copy in
`vendor/`).

```sh
npm install
npm test                  # against the mock engine, no LUNA needed
npx ua-builder serve      # http://localhost:8790/, against a running LUNA
npx ua-builder install    # link this folder into LUNA's Add Ons folder
npm run pack              # build luna-group-manager.lunaaddon (only the shipping files)
```

| File | What it is |
| --- | --- |
| `facts.js` | Track facts with no page code: categories, subtypes, folder paths, reading Auto Sort's data |
| `moves.js` | What moves and overlap warnings, with no page code |
| `groups.js` | Groups with no page code: the grid model, membership, create, rename and links, order, colors, the LUNA checks |
| `main.js`, `index.html` | The window: grid, settings, menus, dialogs, troubleshooting |
| `tests/` | Vitest tests and the mock session they run against |
| `vendor/` | UA's LUNA Builder SDK, bundled, and the ui-kit's list window tokens in `vendor/ua-ui-kit/` (both Apache-2.0) |

## License

MIT, see [LICENSE](LICENSE). The bundled SDK and ui-kit tokens in `vendor/` are Universal
Audio's, under the Apache License 2.0.
