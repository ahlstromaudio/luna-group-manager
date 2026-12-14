# Group Manager

A LUNA Add On by Ahlstrom Audio for building, checking and using mix groups. It shows every
group against every track in one grid, so you can see what's in each group, what overlaps and
what's missing, and change it with a click.

![Group Manager's grid: tracks and folders down the side, groups across the top, dots for members](screenshot.png)

## Install

**[Download the latest release](https://github.com/ahlstromaudio/luna-group-manager/releases/latest)**
(`luna-group-manager.lunaaddon`) and double-click it. Needs LUNA 3.1.2 or newer. Open it from
**Add Ons > Windows > Group Manager**.

## What it does

- **The grid.** Click a cell to add or remove a track; drag down a column to change several at
  once. A folder's cell adds or removes everything inside it. Click a group's link letters
  (Edit, Mix, Plugin, Send) to switch them; right-click a header for rename, color, delete and
  more.
- **What moves.** Select a track to see everything that moves with it, through which groups.
- **Overlap warnings.** The ⚠ button lists tracks in two groups that share a link, groups holding
  a folder and what's inside it, and empty groups.
- **Groups from folders.** ••• > Groups from folders makes a group per folder in one step. With
  Keep in sync on, each group follows its folder as you move tracks.
- **Smart groups.** Groups that follow rules: folder, name, category, track color or LUNA's
  instrument label. Start from a template (Drums, All vocals, BGVs...) or save your own.
- **Presets from templates.** In your mix template, ••• > Build preset from template. With
  [Session Prep](https://github.com/ahlstromaudio/session-prep), a New Mix from that template
  gets its groups by itself.
- **Strips.** Switch to Strips for a fader per group that works like a VCA, with group mute and
  solo. Turn off all of a group's links and only its strip moves it.
- **Hide and focus** a group's tracks from its header.

Every change is one undo step in LUNA, and changes made in LUNA show at once. A one-minute tour
shows the window the first time it opens; take it again from ••• > Take the tour.

## Works with Session Prep

Group Manager works on any session. When Session Prep sorted the session, Group Manager uses
its track categories; otherwise it uses LUNA's instrument detection and the track names.

## Build from source

Needs Node.js 22 or newer and the [LUNA Builder SDK](https://github.com/uaudio-labs/luna-builder-sdk)
checked out at `../sdk/luna-builder-sdk`.

```sh
npm install
npm test                  # against the SDK's mock engine
npx ua-builder install    # link this folder into LUNA's Add Ons folder
npm run pack              # build luna-group-manager.lunaaddon
```

## License

MIT, see [LICENSE](LICENSE). The bundled SDK and UI kit tokens in `vendor/` are Universal
Audio's, under the Apache License 2.0.
