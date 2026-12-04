# Group Manager

A LUNA Add On for building, checking and using mix groups quickly. It works on any session,
sorted by hand or by any tool. When Auto Sort has sorted the session, Group Manager reads
Auto Sort's categories to tag tracks (and, later, to make smarter groups). It never writes
to Auto Sort's data, and each Add On installs and works on its own.

By Ahlstrom Audio. Needs LUNA 3.1.2 or later.

## What's in 0.1

- **Membership grid.** Tracks and buses down the side (folders open and close), groups
  across the top. Click a cell to add or remove a track. Drag down a column to change
  several at once (one undo step). Click a folder's cell to add or remove everything inside
  it; Option-click to add the folder bus itself. Each track carries a small tag with its
  category: green from Auto Sort, gold from LUNA's instrument detection, grey from the name.
- **Group headers.** Name, member count and the Edit / Mix / Plugin / Send links. Click a
  link letter to switch it. Click the header for rename, links, color, add or remove the
  selection, select members, move, delete. Drag headers to reorder.
- **New group** from the selection in the grid, or in LUNA when nothing is selected here.
  Default links are Edit and Mix (Settings).
- **Filter** rows by name, folder or category.
- **Live.** Groups added, removed, reordered or changed in LUNA show at once. The selection
  follows LUNA's both ways (Settings).
- **Group colors.** LUNA groups have none, so Group Manager keeps one per group in the
  session, for its own headers and dots.

Coming next (see `GROUP-MANAGER-SPEC.md`): what moves and overlap warnings, groups from
folders, smart groups, group trim and switches, copy plugins across a group, group sets, quick
link.

## Renaming and changing links

LUNA's add-on API doesn't rename groups or change their links yet. Group Manager first tries
writing the change directly. If LUNA refuses, and Settings allows it, it deletes the group and
makes it again with the same id, members and place in the list. That takes two undo steps
instead of one.

## Install

```sh
npm install
npm test                  # against the mock engine, no LUNA needed
npx ua-builder install    # link into LUNA's Add Ons folder: Add Ons > Windows > Group Manager
npx ua-builder pack       # luna-group-manager.lunaaddon
```

`npx ua-builder serve` runs it at http://localhost:8790/ against a running LUNA.
