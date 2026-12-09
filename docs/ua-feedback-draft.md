# Draft: feedback to Universal Audio (not sent)

Status: **ready to send** (updated 2026-12-08: workaround found and confirmed in LUNA). Send with:

```sh
npx ua-builder feedback improvement --title "Group on/off: LUNA keeps JSON escapes in text sets; no API to switch a group" --body-file docs/ua-feedback-draft.md
```

It opens a prefilled GitHub issue in the browser to check and submit (needs a GitHub
account). Trim this header first. The evidence behind each point is in `CLAUDE.md`, "Verify
in LUNA", items 2, 3, 4, 4b and 4c.

---

LUNA BUILDER SDK IMPROVEMENT: 3.1.2

**What I was doing.** Building a group manager Add On: a grid of groups with rename, link
changes and an on/off switch per group.

**LUNA bug: a text value written with `set` keeps its JSON escapes.**

- Sent `GUITAR BUS "q" a\b` with `luna.raw.set(group.path + '/name', …)`. LUNA stored
  `GUITAR BUS \"q\" a\\b`.
- So the edit context's `selection_groups` (JSON text of the uids of the groups that are on)
  can't be written. Text comes out with backslashes. A list or a nested list becomes `null`.
- Every time, LUNA could no longer read its list and switched **every** group off, in `main`
  and `editor` (`[]`).
- LUNA itself switches a group by writing that same text to `main`, then `editor`. It's not
  an undo step.
- Confirmed model: LUNA drops the first and last character of the value and keeps the rest.
  A hand-made line `set <path> "A "q""` (quotes not escaped) stores `A "q"`, and
  `set <ctx>/selection_groups "["a","b"]"` stores a list LUNA reads correctly: groups switch
  on and off as expected. Group Manager does this by swapping a placeholder in the outgoing
  WebSocket text, which only works because of the bug and will break once it's fixed (so
  please say when it is).

**No API to switch a group on or off.**

- No command does it: not on the session, the groups, a group, or `contexts/<ctx>/commands`.
- A group node has no enabled flag.

**SDK.**

- `raw.set` must go to the property path. Sending `{ name }` to the node path is refused with
  `uasrv.invalid_property`, which reads as "can't rename". The docs or the error could say
  so.
- `MockEngine` doesn't push a plain property set, so SDK props stay stale. LUNA does push.
- `MockEngine` refuses an array written over a text property.
- A group deleted and re-created with the same uid keeps its old properties in the mirror
  (`store.wasRead`), so it isn't read again until LUNA pushes a change.

**Wished for.**

- Unescape text values on `set`.
- `group.enabled: WritableProp<boolean>`.
- `session.groupsSuspended: WritableProp<boolean>`.
- Typed `group.name.set()` and `group.attributes.set()`. Each is already one undo step
  through the property-path write.
- A `Collection` that forgets a removed member's cached properties.
