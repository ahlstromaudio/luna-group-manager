// Group Manager: the grid model, membership edits, group edits and the raw helpers for what
// the typed SDK can't do yet. No DOM, so tests run it against Luna.MockEngine.
//
// LUNA facts this leans on (SDK docs/EVIDENCE.md):
// - 215: groups live at <session>/groups/<uid> with name, group_attributes (CSV in the order
//   edit,mix,plugin,send) and order (from 1). new_group takes an optional `uid`.
// - 216: add_group_members / remove_group_members are one undo step each, and LUNA lets a
//   member in twice, so only uids not already there are ever added.
// - 217: group_change_order puts the dragged groups after `before_uid`.
// - 226 (unverified): name and group_attributes are writable with a plain raw `set`.

(() => {
  const ATTRS = ['edit', 'mix', 'plugin', 'send'];
  const LETTER = { edit: 'E', mix: 'M', plugin: 'P', send: 'S' };
  const ATTR_LABEL = { edit: 'Edit', mix: 'Mix', plugin: 'Plugin', send: 'Send' };
  const VIEW_CONTEXT = 'com.ahlstromaudio.group_manager.view';
  const QUICK_LINK_NAME = 'Quick Link';

  const idOf = (c) => (typeof c === 'string' ? c : c.id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** Resolve once `done()` is true, re-checking on every change of `props`; false after `timeoutMs`. */
  function waitUntil(done, props, timeoutMs = 4000) {
    if (done()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const offs = [];
      const finish = (ok) => {
        clearTimeout(timer);
        clearInterval(poll);
        for (const off of offs) off();
        resolve(ok);
      };
      const check = () => {
        if (done()) finish(true);
      };
      for (const p of props) offs.push(p.onChange(check));
      const poll = setInterval(check, 100);
      const timer = setTimeout(() => finish(done()), timeoutMs);
    });
  }

  /** The tracks and buses the grid shows: not LUNA's click/count-in tracks, master or cue buses. */
  function isGridChannel(ch) {
    if (ch instanceof Luna.Track) {
      const t = ch.trackType.value ?? '';
      return t !== 'click' && t !== 'count_in';
    }
    if (ch.isMaster) return false;
    // Cue buses are typed cue_0, cue_1, ... (seen in the mock; LUNA's own names).
    const bt = String(ch.busType?.value ?? '');
    return bt !== 'master' && !bt.startsWith('cue');
  }

  /**
   * The rows the grid draws, in session order.
   * - `collapsed`: folder ids whose contents are hidden.
   * - `filter`: text; a row shows when its name, folder path or category contains it. Folders
   *   above a match stay, so the match keeps its place.
   * - `facts`: Map id -> facts (facts.js), for the filter's category and the row tag.
   * -> [{ id, name, depth, isFolder, isBus, parentId, color, facts, hasChildren }]
   */
  function gridRows(session, { tree = Luna.folderTree(session), collapsed = new Set(), filter = '', facts = new Map() } = {}) {
    const q = String(filter ?? '').trim().toLowerCase();
    const keep = new Set();
    const included = tree.rows.filter((r) => isGridChannel(r.channel));
    if (q) {
      for (const r of included) {
        const f = facts.get(r.id);
        const hay = [r.channel.name.value ?? '', f?.folderPath ?? '', f?.category ?? '', f?.category ? GMFacts.CATEGORY_LABELS[f.category] ?? '' : ''].join(' ').toLowerCase();
        if (!hay.includes(q)) continue;
        keep.add(r.id);
        let p = r.parentId;
        while (p && !keep.has(p)) {
          keep.add(p);
          p = tree.row(p)?.parentId ?? null;
        }
      }
    }
    const out = [];
    let hideBelow = Infinity;
    for (const r of included) {
      if (r.depth >= hideBelow) continue;
      hideBelow = Infinity;
      // A filter shows matches even inside collapsed folders.
      if (!q && r.isFolder && collapsed.has(r.id)) hideBelow = r.depth + 1;
      if (q && !keep.has(r.id)) continue;
      out.push({
        id: r.id,
        name: r.channel.name.value ?? r.id,
        depth: r.depth,
        isFolder: r.isFolder,
        isBus: !(r.channel instanceof Luna.Track),
        parentId: r.parentId,
        color: GMFacts.colorKey(r.channel.color?.value),
        facts: facts.get(r.id) ?? null,
        hasChildren: r.childIds.length > 0,
      });
    }
    return out;
  }

  /** Everything a folder cell acts on: the tracks and non-folder buses inside it, at any depth. */
  function folderLeaves(tree, folderId) {
    return tree
      .descendants(folderId)
      .filter((r) => !r.isFolder && isGridChannel(r.channel))
      .map((r) => r.id);
  }

  /** The grid's columns: groups in LUNA's order. */
  function columns(session) {
    return session.groups.sorted.map((g) => ({
      id: g.id,
      name: g.name.value ?? '',
      attributes: [...(g.attributes.value ?? [])],
      order: g.order.value ?? 0,
      members: [...(g.members.value ?? [])],
    }));
  }

  /** "E M" for ['edit', 'mix']. */
  const linkLetters = (attributes) => ATTRS.filter((a) => attributes.includes(a)).map((a) => LETTER[a]).join(' ');

  /**
   * One cell. A track or plain bus: { kind: 'channel', in }. A folder: { kind: 'folder', self,
   * kids: 'all'|'some'|'none'|'empty', count, total }, where `self` is the folder bus itself
   * being a member and `kids` summarizes what is inside it.
   */
  function cellState(column, row, tree) {
    const members = column.memberSet ?? new Set(column.members);
    if (!row.isFolder) return { kind: 'channel', in: members.has(row.id) };
    const leaves = folderLeaves(tree, row.id);
    const count = leaves.filter((id) => members.has(id)).length;
    const kids = leaves.length === 0 ? 'empty' : count === 0 ? 'none' : count === leaves.length ? 'all' : 'some';
    return { kind: 'folder', self: members.has(row.id), kids, count, total: leaves.length };
  }

  /** What a membership change would do: only uids not in get added, only members get removed. */
  function planMembership(members, ids, want) {
    const have = new Set(members);
    const uniq = [...new Set(ids.map(idOf))];
    return want ? { add: uniq.filter((id) => !have.has(id)), remove: [] } : { add: [], remove: uniq.filter((id) => have.has(id)) };
  }

  /** Apply a planMembership() result: one undo step (LUNA's command is one step for the whole list). */
  async function applyMembership(group, plan) {
    if (plan.remove.length) await group.removeMembers(plan.remove);
    if (plan.add.length) await group.addMembers(plan.add);
    return plan;
  }

  /** Set the members of `ids` in or out of a group. -> the plan that ran */
  async function setMembership(group, ids, want) {
    return applyMembership(group, planMembership(group.members.value ?? [], ids, want));
  }

  /** "Drums" -> "Drums 2" when "Drums" is taken (case ignored). */
  function uniqueName(session, base) {
    const taken = new Set(session.groups.items.map((g) => (g.name.value ?? '').toLowerCase()));
    const name = String(base || 'Group').trim() || 'Group';
    if (!taken.has(name.toLowerCase())) return name;
    for (let n = 2; ; n++) if (!taken.has(`${name} ${n}`.toLowerCase())) return `${name} ${n}`;
  }

  /** A name for a group made from a selection: the folder all of it is in, else the first track's name. */
  function suggestName(session, ids, tree = Luna.folderTree(session)) {
    if (!ids.length) return uniqueName(session, 'Group');
    const parents = new Set(ids.map((id) => tree.row(id)?.parentId ?? null));
    if (parents.size === 1) {
      const [p] = parents;
      if (p) return uniqueName(session, tree.row(p)?.channel.name.value ?? 'Group');
    }
    const first = tree.row(ids[0])?.channel.name.value ?? 'Group';
    return uniqueName(session, ids.length === 1 ? first : `${first} +${ids.length - 1}`);
  }

  /** Characters LUNA stores wrongly in a text value written by an Add On (check 5). */
  const UNSAFE_TEXT = /["\\\n\r\t]/;

  /** Make a group in one undo step. -> Luna.Group */
  let emptyRefused = false;
  /**
   * `new_group` for use inside a transaction. No links: ask LUNA for that, and if it refuses, make
   * the group with Edit; `clearLinks` after the transaction takes it off. -> the group's uid
   */
  async function postNewGroup(luna, session, { links, ...payload }) {
    const post = (csv) => luna.raw.post(`/sessions/${session.uid}/new_group`, { group_attributes: csv, ...payload });
    let reply = null;
    if (links.length) reply = await post(links.join(','));
    else {
      if (!emptyRefused) reply = await post('').catch(() => void (emptyRefused = true));
      if (emptyRefused) reply = await post('edit');
    }
    return typeof reply?.uid === 'string' ? reply.uid : payload.uid ?? null;
  }

  /** Make sure these groups have no links (an undo step for each that had). -> names LUNA left linked */
  async function clearLinks(luna, session, ids) {
    const kept = [];
    for (const id of ids) {
      const g = session.groups.byId(id);
      if (!g?.attributes.value?.length) continue;
      const r = await setGroupLinks(luna, session, g, []);
      if (r.method === 'none') kept.push(g.name.value);
    }
    return kept;
  }

  async function createGroup(luna, session, { name, attributes, members = [] }) {
    const attrs = ATTRS.filter((a) => attributes.includes(a));
    // Untested whether a command body has the same problem as a set (check 5): play safe.
    if (UNSAFE_TEXT.test(String(name ?? ''))) throw new Error('Leave quotes, backslashes and line breaks out of group names: LUNA can store them with extra backslashes.');
    const g = await session.groups.add({ name: uniqueName(session, name), attributes: attrs.length ? attrs : ['edit'], members: [...new Set(members.map(idOf))] });
    // The SDK won't make a group without links: take the link off afterwards (a second undo step).
    if (!attrs.length) {
      const kept = await clearLinks(luna, session, [g.id]);
      if (kept.length) throw new Error(`made ${g.name.value}, but LUNA kept its Edit link. Switch the group off in LUNA instead.`);
    }
    return g;
  }

  // ---- Renaming and links (the gap in spec section 2) --------------------------------------------

  /**
   * Write one property of a group with a raw `set` (fact 226, unverified in LUNA) and wait for
   * LUNA to show it. -> { ok, error? }
   */
  async function rawSetGroup(luna, group, property, value, done) {
    try {
      // One value to the property's own path. (0.1 sent `{ name }` to the group's path, which
      // LUNA and the mock refuse as uasrv.invalid_property: check 2's first run tested that.)
      await luna.raw.set(`${group.path}/${property}`, value);
    } catch (e) {
      return { ok: false, error: e?.message ?? String(e) };
    }
    const prop = property === 'name' ? group.name : group.attributes;
    let ok = await waitUntil(done, [prop], 1000);
    if (!ok) {
      // No push came (the mock never pushes a plain set): read the group again.
      await luna.store?.load?.(group.path, { levels: 1 }).catch(() => undefined);
      ok = await waitUntil(done, [prop], 2000);
    }
    return ok ? { ok: true } : { ok: false, error: `LUNA accepted the ${property} write but the group did not change` };
  }

  /**
   * Delete and make again with the same uid, members and place in the order, with a new name
   * or links. Two undo steps (delete, then new group). Used when a raw `set` is refused.
   */
  async function recreateGroup(luna, session, group, { name, attributes }) {
    const uid = group.id;
    const members = [...(group.members.value ?? [])];
    const sorted = session.groups.sorted.map((g) => g.id);
    const before = sorted[sorted.indexOf(uid) - 1] ?? null;
    const links = ATTRS.filter((a) => attributes.includes(a));
    await group.delete();
    await postNewGroup(luna, session, { links, name, uid, tracks: members });
    // The group comes back at the same path. In LUNA the SDK's mirror can keep the old group's
    // properties there and skip reading the new one, so the grid shows the old name until
    // the next push (an undo/redo). Read it fresh: the node, the list, then its members.
    await refreshGroup(luna, session, uid);
    const made = await waitUntil(() => {
      const g = session.groups.byId(uid);
      return !!g && g.name.value === name && members.every((m) => (g.members.value ?? []).includes(m));
    }, [session.groups], 2000);
    if (!made) await refreshGroup(luna, session, uid);
    const g = session.groups.byId(uid);
    if (!g) throw new Error(`Couldn't make "${name}" again. Undo twice to get the old group back.`);
    // It comes back last: put it where it was.
    const now = session.groups.sorted.map((x) => x.id);
    if (now.indexOf(uid) !== sorted.indexOf(uid)) {
      await session.groups.reorder([uid], { after: before }).catch(() => undefined);
    }
    return g;
  }

  /** Read a group's properties and members from LUNA again, past the SDK's cache. */
  async function refreshGroup(luna, session, uid) {
    const path = `${session.groups.path}/${uid}`;
    await luna.store?.load?.(path, { levels: 3 }).catch(() => undefined);
    await session.groups.reload().catch(() => undefined);
    const g = session.groups.byId(uid);
    if (g?.rows) {
      await g.rows.reload().catch(() => undefined);
      await g.rows.membersReady?.().catch?.(() => undefined);
    }
  }

  // ---- Groups on and off (edit context `selection_groups`, checks 3 and 4) -----------------------
  //
  // LUNA keeps the uids of the groups that are on in the edit context's `selection_groups`, a
  // JSON array in a string (pretty-printed, 4 spaces), the same in `main` and `editor`.
  // Switching a group off in LUNA takes its uid out of both (LUNA writes main, then editor; not
  // an undo step). Writing it as text or as a plain list left LUNA unable to read it and
  // switched every group off (2026-12-03); writeGroupsOn tries a list inside a list.

  /**
   * LUNA's `selection_groups` -> list of uids, or null. Also reads the double-quoted form a
   * string write leaves behind (first try of check 4b: LUNA quoted the text again, the list
   * became unreadable and every group went off), so it can be repaired.
   */
  function parseGroupsOn(raw) {
    let v = raw;
    for (let i = 0; i < 4; i++) {
      // A list inside a list is the nested write (see writeGroupsOn) as a store that keeps
      // values as sent (the mock) shows it.
      if (Array.isArray(v) && v.length === 1 && Array.isArray(v[0])) v = v[0];
      if (Array.isArray(v)) return v.map(String);
      if (typeof v !== 'string' || !v.trim()) return null;
      try {
        v = JSON.parse(v);
        continue;
      } catch {
        /* not JSON: maybe the inside of a quoted string */
      }
      try {
        v = JSON.parse(`"${v}"`);
      } catch {
        return null;
      }
    }
    return null;
  }

  /** The live `selection_groups` prop of the main edit context (for following LUNA). */
  function groupsOnProp(session) {
    return session.context.property('selection_groups');
  }

  /** The set of group uids that are on, from the SDK's copy, or null when LUNA doesn't say. */
  function groupsOn(session) {
    const list = parseGroupsOn(groupsOnProp(session).value);
    return list ? new Set(list) : null;
  }

  /** Read `selection_groups` from LUNA (it isn't part of what the SDK loads). */
  async function loadGroupsOn(luna, session) {
    const ctx = session.context.path;
    await luna.store?.load?.(ctx, { children: false }).catch(() => undefined);
    return groupsOn(session);
  }

  /** `selection_groups` of one edit context, read from LUNA directly (not the SDK's cache). -> raw value */
  async function rawGroupsOn(luna, session, ctx) {
    const dump = await luna.raw.get(`/sessions/${session.uid}/contexts/${ctx}`, { properties: true, children: false, commands: false });
    const props = dump?.properties ?? dump ?? {};
    const v = props.selection_groups;
    return v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v;
  }

  /**
   * Check 5 (escapes): rename a group to a name with a quote and a backslash in it, read back
   * exactly what LUNA stored, then put the name back. Tests the guess that LUNA strips the
   * quotes of a text value without undoing its escapes (what the text write of
   * selection_groups looked like). Two undo steps, both renames.
   */
  async function checkEscapes(luna, session, group) {
    const name0 = group.name.value ?? '';
    if (/["\\\n]/.test(name0)) return { ok: false, note: 'Pick a group whose name has no quote or backslash in it.' };
    const sent = `${name0} "q" a\\b`;
    const path = `${group.path}/name`;
    const read = async () => {
      const r = await luna.raw.get(path).catch((e) => ({ error: e?.message ?? String(e) }));
      return r && typeof r === 'object' && 'value' in r ? r.value : r;
    };
    let error = null;
    await luna.raw.set(path, sent).catch((e) => (error = e?.message ?? String(e)));
    await sleep(300);
    const stored = await read();
    await luna.raw.set(path, name0).catch(() => undefined);
    await sleep(300);
    const restored = await read();
    const same = stored === sent;
    return {
      ok: !error,
      ...(error ? { error } : {}),
      sent,
      stored,
      storedAsSent: same,
      restored: restored === name0 ? 'yes' : restored,
      note: error
        ? 'Refused.'
        : same
          ? 'LUNA stored the name exactly as sent: it does undo escapes, so the guess is wrong.'
          : 'LUNA stored something different from what was sent. Compare sent and stored: backslashes before the quotes mean LUNA keeps the escapes.',
    };
  }

  /**
   * Write the list of groups that are on, both edit contexts, as LUNA does (Record for 10 s).
   * EXPERIMENT (2026-12-03): sends the list inside a list. Text and a plain list both broke
   * LUNA's list; the guess is that LUNA serializes what it gets and strips the first and last
   * character, so `[[a, b]]` leaves `[a, b]`. Sorted by uid, as LUNA keeps it. Not an undo
   * step in LUNA either. -> { ok, error?, main, editor } (raw values read back)
   */
  async function writeGroupsOn(luna, session, uids) {
    const base = `/sessions/${session.uid}/contexts`;
    const list = [...new Set(uids.map(String))].sort();
    const same = (raw) => (parseGroupsOn(raw) ?? ['\u0000']).slice().sort().join() === list.join();
    try {
      await luna.raw.set(`${base}/main/selection_groups`, [list]);
    } catch (e) {
      return { ok: false, error: e?.message ?? String(e) };
    }
    await sleep(200);
    const main = await rawGroupsOn(luna, session, 'main').catch(() => undefined);
    let editor = await rawGroupsOn(luna, session, 'editor').catch(() => undefined);
    // Only touch the editor once main has come out right, only if LUNA didn't copy it, and
    // only if there is one (undefined: no editor context, as in the mock).
    if (same(main) && editor !== undefined && !same(editor)) {
      await luna.raw.set(`${base}/editor/selection_groups`, [list]).catch(() => undefined);
      await sleep(200);
      editor = await rawGroupsOn(luna, session, 'editor').catch(() => undefined);
    }
    await luna.store?.load?.(session.context.path, { children: false }).catch(() => undefined);
    const ok = same(main) && (editor === undefined || same(editor));
    return ok ? { ok: true, main, editor } : { ok: false, error: "LUNA's list didn't come back as written", main, editor };
  }

  /** Switch some groups on or off, starting from LUNA's current list. -> as writeGroupsOn */
  async function setGroupsOn(luna, session, uids, on) {
    const current = parseGroupsOn(await rawGroupsOn(luna, session, 'main').catch(() => undefined));
    if (!current) return { ok: false, error: "LUNA's list of groups that are on can't be read, so it wasn't changed" };
    const now = new Set(current);
    for (const u of uids) on ? now.add(u) : now.delete(u);
    const live = new Set(session.groups.items.map((g) => g.id));
    return writeGroupsOn(luna, session, [...now].filter((u) => live.has(u)));
  }

  /**
   * The experiment button: flip one group with the nested write, then read LUNA back directly.
   * Leaves it flipped so LUNA's group list can be checked; run again to flip it back.
   */
  async function tryGroupSwitch(luna, session, group) {
    const before = { main: await rawGroupsOn(luna, session, 'main').catch(() => undefined), editor: await rawGroupsOn(luna, session, 'editor').catch(() => undefined) };
    const list = parseGroupsOn(before.main);
    if (!list) return { ok: false, group: group.name.value, before, note: "LUNA's list can't be read, so nothing was written. Switch the groups in LUNA first." };
    const was = list.includes(group.id);
    const r = await setGroupsOn(luna, session, [group.id], !was);
    return {
      ok: r.ok,
      group: group.name.value,
      was: was ? 'on' : 'off',
      now: r.ok ? (was ? 'off' : 'on') : 'see after',
      ...(r.error ? { error: r.error } : {}),
      before,
      after: { main: r.main, editor: r.editor },
      note: r.ok
        ? `Worked: LUNA has ${group.name.value} ${was ? 'off' : 'on'}. Is that all that changed in LUNA's group list? Run it again to switch it back. The header switches are on now.`
        : 'Didn\'t work. If LUNA\'s groups are all off, switch them back on in LUNA.',
    };
  }

  // ---- Hand-made text writes (on/off experiment, 2026-12-08) -----------------------------------
  // LUNA keeps the escapes of a text value an Add On sets (check 5): the SDK sends
  // `set <path> "a \"b\""` and LUNA stores `a \"b\"`, apparently dropping the first and last
  // character and nothing else. If so, sending `set <path> "a "b""` would store `a "b"`, and
  // selection_groups (JSON text) could be written. The SDK always escapes, so rawTextSet asks
  // it to write a quote-free placeholder and, for that one call, swaps the placeholder in the
  // outgoing WebSocket text for the hand-made value. Only browser API, no SDK internals.

  const SAFE_UID = /^[A-Za-z0-9_.:-]+$/;

  /**
   * Set a text property to `text` exactly, quotes unescaped. -> resolves as luna.raw.set does.
   * Throws if the line never went through a WebSocket (the mock, or a future SDK framing).
   */
  async function rawTextSet(luna, path, text, { socketProto = globalThis.WebSocket?.prototype } = {}) {
    if (typeof text !== 'string' || /[\u0000-\u001f]/.test(text)) throw new Error('rawTextSet: only single-line text');
    if (!socketProto || typeof socketProto.send !== 'function') throw new Error('rawTextSet: no WebSocket in this page');
    const marker = `GMRAW${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const original = socketProto.send;
    let hit = false;
    socketProto.send = function (data) {
      if (!hit && typeof data === 'string' && data.startsWith('set ') && data.includes(`"${marker}"`)) {
        hit = true;
        data = data.replace(`"${marker}"`, () => `"${text}"`);
      }
      return original.call(this, data);
    };
    try {
      await luna.raw.set(path, marker);
    } finally {
      socketProto.send = original;
    }
    if (!hit) throw new Error("rawTextSet: the SDK didn't send a WebSocket text line this Add On could adjust");
  }

  const readValue = async (luna, path) => {
    const r = await luna.raw.get(path).catch((e) => ({ error: e?.message ?? String(e) }));
    return r && typeof r === 'object' && 'value' in r ? r.value : r;
  };

  /**
   * Step 1, harmless: rename a group to `NAME "q"` with a hand-made line, read back what LUNA
   * stored, then put the name back with an ordinary write. Two undo steps, both renames.
   * -> { ok, model: 'as-sent'|'cut'|'other'|'refused', sent, stored, restored, note }
   */
  async function checkRawFrame(luna, session, group, opts = {}) {
    const name0 = group.name.value ?? '';
    if (UNSAFE_TEXT.test(name0)) return { ok: false, model: 'refused', note: 'Pick a group whose name has no quote or backslash in it.' };
    const sent = `${name0} "q"`;
    const path = `${group.path}/name`;
    let error = null;
    await rawTextSet(luna, path, sent, opts).catch((e) => (error = e?.message ?? String(e)));
    await sleep(opts.wait ?? 300);
    const stored = error ? undefined : await readValue(luna, path);
    await luna.raw.set(path, name0).catch(() => undefined);
    await sleep(opts.wait ?? 300);
    const restored = await readValue(luna, path);
    const model = error ? 'refused' : stored === sent ? 'as-sent' : typeof stored === 'string' && sent.startsWith(stored) ? 'cut' : 'other';
    return {
      ok: model === 'as-sent',
      model,
      sent,
      stored,
      ...(error ? { error } : {}),
      restored: restored === name0 ? 'yes' : restored,
      note: {
        'as-sent': 'LUNA stored it exactly as sent: a hand-made line can carry quotes. Step 2 is unlocked.',
        cut: 'LUNA stopped at the first quote. A hand-made line can\'t carry quotes, so stop here.',
        other: 'LUNA stored something else. Stop here and paste this back.',
        refused: 'The line was refused or couldn\'t be sent. Stop here and paste this back.',
      }[model],
    };
  }

  /**
   * Write the groups that are on as LUNA keeps them (JSON text of uids, sorted), with a hand-made
   * line: main, then editor (as LUNA does), each read back. Not an undo step, in LUNA either.
   * -> { ok, error?, sent, main, editor }
   */
  async function writeGroupsOnText(luna, session, uids, opts = {}) {
    const list = [...new Set(uids.map(String))].sort();
    if (!list.every((u) => SAFE_UID.test(u))) return { ok: false, error: 'a group uid has characters this write would not carry' };
    const sent = JSON.stringify(list);
    const base = `/sessions/${session.uid}/contexts`;
    const same = (raw) => (parseGroupsOn(raw) ?? ['\u0000']).slice().sort().join('\n') === list.join('\n');
    const results = {};
    for (const ctx of ['main', 'editor']) {
      const before = await rawGroupsOn(luna, session, ctx).catch(() => undefined);
      if (before === undefined && ctx === 'editor') break; // no editor context (the mock)
      try {
        await rawTextSet(luna, `${base}/${ctx}/selection_groups`, sent, opts);
      } catch (e) {
        return { ok: false, error: e?.message ?? String(e), sent, ...results };
      }
      await sleep(opts.wait ?? 200);
      results[ctx] = await rawGroupsOn(luna, session, ctx).catch(() => undefined);
      if (!same(results[ctx])) {
        await luna.store?.load?.(session.context.path, { children: false }).catch(() => undefined);
        return { ok: false, error: `LUNA's ${ctx} list didn't come back as written`, sent, ...results };
      }
    }
    await luna.store?.load?.(session.context.path, { children: false }).catch(() => undefined);
    return { ok: true, sent, ...results };
  }

  // ---- Hiding tracks (backlog 6 and 7): the main edit context's `hidden_tracks` -----------------
  // Seen in LUNA (2026-12-08, the hide recorder): hiding a group's tracks in LUNA pushes
  // `contexts/main/hidden_tracks` as a real JSON list (not text), one uid added per push, with
  // "000...0" first; showing them takes the uids out again and leaves the zeros. Never set it reads
  // as the text "[]". The editor context's copy stays "[]", and undo_uid doesn't change (not an undo
  // step). The first try wrote JSON text to main and editor with the hand-made line, which LUNA
  // ignored. Now it's a plain list write to main only, read back.

  const ZERO_UID = '00000000000000000000000000000000';

  /** One property of an edit context, read from LUNA directly. -> raw value (undefined if absent) */
  async function rawContextProp(luna, session, ctx, prop) {
    const dump = await luna.raw.get(`/sessions/${session.uid}/contexts/${ctx}`, { properties: true, children: false, commands: false });
    const props = dump?.properties ?? dump ?? {};
    const v = props[prop];
    return v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v;
  }

  /** `hidden_tracks` as a list of uids: [] when empty, null when its shape isn't known. */
  function parseHidden(raw) {
    if (raw === null || raw === undefined || raw === '' || raw === 'null') return [];
    return parseGroupsOn(raw);
  }

  /**
   * Follow LUNA's hidden list: fn(list) on every push of `contexts/main/hidden_tracks` (the SDK's
   * own copy of the property stayed at its first value in LUNA, 2026-12-08). -> unsubscribe
   */
  function watchHidden(luna, session, fn) {
    const ctx = `/sessions/${session.uid}/contexts/main`;
    const path = `${ctx}/hidden_tracks`;
    // The whole session, as the hide recorder did (that's where LUNA's pushes were seen).
    return luna.raw.subscribe(
      `/sessions/${session.uid}`,
      (e) => {
        if (e?.path !== path) return;
        const list = parseHidden(e.data);
        if (list) fn(list);
      },
      { recursive: true },
    );
  }

  async function readHidden(luna, session) {
    const raw = await rawContextProp(luna, session, 'main', 'hidden_tracks').catch(() => undefined);
    return { raw, list: parseHidden(raw) };
  }

  /**
   * The list to send: LUNA's current entries that stay, in their order (its zeros entry kept),
   * then the new ones. -> list of uids
   */
  function hiddenList(current, uids) {
    const want = new Set(uids.map(String));
    const out = [];
    for (const u of current ?? []) if ((u === ZERO_UID || want.has(u)) && !out.includes(u)) out.push(u);
    if (!out.includes(ZERO_UID) && (current ?? []).length) out.unshift(ZERO_UID);
    for (const u of want) if (!out.includes(u)) out.push(u);
    return out;
  }

  /** Make `uids` the hidden tracks: one list write to the main context, read back. */
  async function writeHidden(luna, session, uids, opts = {}) {
    const path = `/sessions/${session.uid}/contexts/main/hidden_tracks`;
    const before = await rawContextProp(luna, session, 'main', 'hidden_tracks').catch(() => undefined);
    const current = parseHidden(before);
    if (current === null) return { ok: false, error: "LUNA's hidden list has a shape this doesn't know, so it wasn't changed", before };
    const sent = hiddenList(current, uids);
    try {
      await luna.raw.set(path, sent);
    } catch (e) {
      return { ok: false, error: e?.message ?? String(e), before, sent };
    }
    await sleep(opts.wait ?? 200);
    const after = await rawContextProp(luna, session, 'main', 'hidden_tracks').catch(() => undefined);
    const key = (l) => [...new Set((l ?? []).filter((u) => u !== ZERO_UID))].sort().join('|');
    if (key(parseHidden(after)) !== key(sent)) {
      return { ok: false, error: `LUNA's hidden list came back as ${JSON.stringify(after)?.slice(0, 120)}`, before, sent, after };
    }
    return { ok: true, before, sent, after };
  }

  /** What "Hide group" hides: its members, folder rows included when the folder is a member. */
  function hideTargets(session, gid) {
    return [...(session.groups.byId(gid)?.members.value ?? [])].map(String);
  }

  /**
   * What "Solo focus" hides: every channel in the grid except the group's members, what's inside
   * member folders, and the folders above members (hiding a folder would hide them too).
   */
  function focusTargets(session, gid, tree = Luna.folderTree(session)) {
    const keep = new Set();
    for (const id of hideTargets(session, gid)) {
      keep.add(id);
      for (const d of tree.descendants(id) ?? []) keep.add(d.id);
      let p = tree.row(id)?.parentId ?? null;
      while (p) {
        keep.add(p);
        p = tree.row(p)?.parentId ?? null;
      }
    }
    return tree.rows.filter((r) => isGridChannel(r.channel) && !keep.has(r.id)).map((r) => r.id);
  }

  /** Step 2: write LUNA's current list back unchanged. -> { ok, before, ...writeGroupsOnText } */
  async function checkOnOffRewrite(luna, session, opts = {}) {
    const before = await rawGroupsOn(luna, session, 'main').catch(() => undefined);
    const list = parseGroupsOn(before);
    if (!list) return { ok: false, before, note: "LUNA's list can't be read, so nothing was written. Switch the groups in LUNA first." };
    const r = await writeGroupsOnText(luna, session, list, opts);
    return {
      ...r,
      before,
      note: r.ok
        ? 'Written and read back the same, in every context. Do all groups still show the same in LUNA? If so, step 3 is unlocked.'
        : 'Didn\'t come back as written. If LUNA\'s groups are all off, switch them back on in LUNA, and paste this back.',
    };
  }

  /** Switch groups on or off with the hand-made write, from LUNA's current list. */
  async function setGroupsOnText(luna, session, uids, on, opts = {}) {
    const current = parseGroupsOn(await rawGroupsOn(luna, session, 'main').catch(() => undefined));
    if (!current) return { ok: false, error: "LUNA's list of groups that are on can't be read, so it wasn't changed" };
    const now = new Set(current);
    for (const u of uids) on ? now.add(u) : now.delete(u);
    const live = new Set(session.groups.items.map((g) => g.id));
    return writeGroupsOnText(luna, session, [...now].filter((u) => live.has(u)), opts);
  }

  /** Step 3: flip one group (run again to flip it back). */
  async function checkGroupSwitchText(luna, session, group, opts = {}) {
    const list = parseGroupsOn(await rawGroupsOn(luna, session, 'main').catch(() => undefined));
    if (!list) return { ok: false, note: "LUNA's list can't be read, so nothing was written." };
    const was = list.includes(group.id);
    const r = await setGroupsOnText(luna, session, [group.id], !was, opts);
    return {
      ...r,
      group: group.name.value,
      was: was ? 'on' : 'off',
      now: r.ok ? (was ? 'off' : 'on') : 'see main/editor',
      note: r.ok
        ? `LUNA's list now has ${group.name.value} ${was ? 'off' : 'on'}. Check in LUNA that only it changed, and that it ${was ? "doesn't" : 'does'} move its tracks. Run again to switch it back.`
        : "Didn't work. If LUNA's groups are all off, switch them back on in LUNA, and paste this back.",
    };
  }

  /**
   * The commands LUNA lists on the edit contexts, the session, its groups folder and one group
   * (to find how LUNA switches a group on or off). -> { [where]: string[] }
   */
  async function inspectCommands(luna, session, group) {
    const base = `/sessions/${session.uid}`;
    const where = { main: `${base}/contexts/main`, editor: `${base}/contexts/editor`, session: base, groups: `${base}/groups` };
    if (group) where.group = group.path;
    const names = (list) => (list ?? []).map((c) => (typeof c === 'string' ? c : c.path ?? c.name)).filter(Boolean).map((n) => String(n).split('/').pop()).sort();
    const out = {};
    for (const [k, path] of Object.entries(where)) {
      try {
        const dump = await luna.raw.get(path, { properties: false, children: false, commands: true });
        out[k] = names(dump?.commands);
      } catch (e) {
        out[k] = { error: e?.message ?? String(e) };
      }
    }
    // Edit contexts keep their commands one level down, in a `commands` child (as the mock does).
    for (const ctx of ['main', 'editor']) {
      try {
        const dump = await luna.raw.get(`${where[ctx]}/commands`, { properties: false, children: true, commands: true });
        out[`${ctx}/commands`] = [...new Set([...names(dump?.children), ...names(dump?.commands)])].sort();
      } catch (e) {
        out[`${ctx}/commands`] = { error: e?.message ?? String(e) };
      }
    }
    return out;
  }

  /**
   * Read-only look at what might switch groups: the `force_enable_check` command's node (its
   * description and parameters, if LUNA gives them), the `selection_groups` and
   * `groups_suspended` properties read on their own paths (type, read-only flags, if any), and
   * one group's full node. -> { [what]: raw reply or { error } }
   */
  async function describeOnOff(luna, session, group) {
    const ctx = `/sessions/${session.uid}/contexts/main`;
    const all = { properties: true, children: true, commands: true };
    const reads = {
      force_enable_check: [`${ctx}/commands/force_enable_check`, all],
      'force_enable_check (editor)': [`/sessions/${session.uid}/contexts/editor/commands/force_enable_check`, all],
      selection_groups: [`${ctx}/selection_groups`, undefined],
      groups_suspended: [`${ctx}/groups_suspended`, undefined],
    };
    if (group) reads.group = [group.path, all];
    const out = {};
    for (const [k, [path, opts]] of Object.entries(reads)) {
      out[k] = await luna.raw.get(path, opts).catch((e) => ({ error: e?.message ?? String(e) }));
    }
    return out;
  }

  /**
   * Record every change LUNA pushes for the session for `ms` (subscribes to the whole session,
   * changes nothing). Meter and playhead noise is dropped. -> { events, dropped, noise }
   */
  async function recordChanges(luna, session, ms = 10000, { max = 400 } = {}) {
    const NOISE = /meter|level|peak|position|playhead|clock|cpu|transport_time|time_code|timecode/i;
    const events = [];
    let dropped = 0;
    let noise = 0;
    const t0 = Date.now();
    const off = luna.raw.subscribe(
      `/sessions/${session.uid}`,
      (e) => {
        const path = e?.path ?? '';
        if (NOISE.test(path)) return void noise++;
        if (events.length >= max) return void dropped++;
        const data = e?.data === undefined ? undefined : JSON.stringify(e.data);
        events.push({ ms: Date.now() - t0, path, ...(e?.operation ? { op: e.operation } : {}), ...(data !== undefined ? { data: data.length > 600 ? data.slice(0, 600) + '…' : JSON.parse(data) } : {}) });
      },
      { recursive: true },
    );
    await sleep(ms);
    off();
    return { events, dropped, noise };
  }

  /**
   * Rename a group: a raw `set` first; if LUNA refuses (`allowRecreate`), delete and make it
   * again under the same uid. -> { method: 'set'|'recreate'|'none', group, error? }
   */
  async function renameGroup(luna, session, group, name, { allowRecreate = true } = {}) {
    const clean = String(name ?? '').trim();
    if (!clean) throw new Error('A group needs a name.');
    // LUNA keeps the escapes of a text value written by an Add On (check 5, 2026-12-03):
    // `a"b` is stored as `a\"b`. Refuse what would come out wrong.
    if (UNSAFE_TEXT.test(clean)) throw new Error('LUNA would store a quote, backslash or line break in a group name with extra backslashes. Leave them out.');
    if (clean === group.name.value) return { method: 'none', group };
    const r = await rawSetGroup(luna, group, 'name', clean, () => group.name.value === clean);
    if (r.ok) return { method: 'set', group };
    if (!allowRecreate) return { method: 'none', group, error: r.error };
    const g = await recreateGroup(luna, session, group, { name: clean, attributes: group.attributes.value ?? [] });
    return { method: 'recreate', group: g, error: r.error };
  }

  /**
   * Change a group's links: raw `set` of group_attributes, else recreate. Same result shape as
   * renameGroup. To no links at all it never recreates: LUNA might refuse such a group, and the old
   * one would be gone.
   */
  async function setGroupLinks(luna, session, group, attributes, { allowRecreate = true } = {}) {
    const attrs = ATTRS.filter((a) => attributes.includes(a));
    const same = (group.attributes.value ?? []).join() === attrs.join();
    if (same) return { method: 'none', group };
    const r = await rawSetGroup(luna, group, 'group_attributes', attrs.join(','), () => (group.attributes.value ?? []).join() === attrs.join());
    if (r.ok) return { method: 'set', group };
    if (!allowRecreate || !attrs.length) return { method: 'none', group, error: r.error };
    const g = await recreateGroup(luna, session, group, { name: group.name.value ?? 'Group', attributes: attrs });
    return { method: 'recreate', group: g, error: r.error };
  }

  /** The links after toggling one. */
  function toggledLinks(attributes, attr) {
    const set = new Set(attributes);
    set.has(attr) ? set.delete(attr) : set.add(attr);
    return ATTRS.filter((a) => set.has(a));
  }

  /** Move one group to just after `afterId` (null: first). */
  async function moveGroup(session, id, afterId) {
    if (id === afterId) return;
    await session.groups.reorder([id], { after: afterId ?? null });
  }

  /** Where a header dropped on `targetId` goes: after the target when dropped on its right half. */
  function dropAfter(sortedIds, draggedId, targetId, rightHalf) {
    const rest = sortedIds.filter((id) => id !== draggedId);
    const i = rest.indexOf(targetId);
    if (i < 0) return undefined;
    if (rightHalf) return targetId;
    return i === 0 ? null : rest[i - 1];
  }

  // ---- Group colors (session storage; LUNA groups have none) ----------------------------------------

  async function viewStore(session) {
    const ctx = session.storage.context(VIEW_CONTEXT);
    await session.storage.load().catch(() => undefined);
    if ((session.storage.contexts.value ?? []).includes(VIEW_CONTEXT)) await ctx.load().catch(() => undefined);
    return ctx;
  }

  /** { [groupUid]: ARGB color } kept by this Add On. */
  async function loadColors(session) {
    const ctx = await viewStore(session);
    const out = {};
    for (const uid of ctx.records.value ?? []) {
      const c = ctx.value(uid, 'color').value;
      if (typeof c === 'number') out[uid] = c >>> 0;
    }
    return out;
  }

  /** Set (or with null, forget) a group's color. Not an undo step: it's view state. */
  async function setColor(session, uid, color) {
    const ctx = await viewStore(session);
    const prop = ctx.value(uid, 'color');
    if (color === null || color === undefined) {
      if (prop.value !== undefined) await ctx.remove(uid, 'color');
      return;
    }
    if (prop.value === undefined) await ctx.add(uid, 'color', color >>> 0);
    else if (prop.value !== color >>> 0) await ctx.set(uid, 'color', color >>> 0);
  }

  /** Forget colors of groups that no longer exist. */
  async function pruneColors(session, colors) {
    const live = new Set(session.groups.items.map((g) => g.id));
    for (const uid of Object.keys(colors)) if (!live.has(uid)) await setColor(session, uid, null).catch(() => undefined);
  }

  // A palette that reads on the dark UI, for groups without a color.
  const PALETTE = [0xffd9534f, 0xffe8884a, 0xffe0b341, 0xff5cb85c, 0xff3fc1b0, 0xff4aa3df, 0xff8e5bd9, 0xffd65db1, 0xffb08a5b, 0xff9a9a9a];
  /** A group's color: the stored one, else one picked from its order. */
  function colorOf(colors, column, index) {
    return colors[column.id] ?? PALETTE[index % PALETTE.length];
  }

  // ---- Troubleshooting: raw dumps and the milestone 1 LUNA checks ---------------------------------

  /** Every group as LUNA has it, raw, with member rows. */
  async function inspectGroups(luna, session) {
    const out = {};
    for (const g of session.groups.sorted) {
      out[g.id] = await luna.raw.get(g.path, { properties: true, children: true, levels: 3, commands: false }).catch((e) => ({ error: e.message }));
    }
    return out;
  }

  /** The edit contexts (main, editor), raw properties only. */
  async function inspectContexts(luna, session) {
    const out = {};
    for (const ctx of ['main', 'editor']) {
      out[ctx] = await luna.raw.get(`/sessions/${session.uid}/contexts/${ctx}`, { properties: true, children: false, commands: false }).catch((e) => ({ error: e.message }));
    }
    return out;
  }

  /** The properties of a raw context dump that look like they're about groups (checks 3 and 4). */
  function groupishProperties(dump) {
    const props = dump?.properties ?? dump ?? {};
    const out = {};
    for (const [k, v] of Object.entries(props)) if (/group|suspend/i.test(k)) out[k] = v;
    return out;
  }

  /**
   * Check 1: group commands inside one session.transaction. Raw posts only (the typed calls
   * wait for LUNA to show the group, which a batch holds back until commit, so they would
   * hang). Makes a group "GM Check" holding the first track, adds the second, all in one
   * transaction. -> { ok, hung, ms, uid, members, note }
   */
  async function checkTransaction(luna, session, trackIds, { timeoutMs = 8000 } = {}) {
    if (trackIds.length < 2) throw new Error('Select two tracks first.');
    const [a, b] = trackIds;
    const t0 = Date.now();
    let uid = null;
    let hung = false;
    const run = session.transaction('Group Manager check', async () => {
      const reply = await luna.raw.post(`/sessions/${session.uid}/new_group`, { group_attributes: 'edit', name: 'GM Check', tracks: [a], make_name_unique: true });
      uid = reply?.uid ?? null;
      if (uid) await luna.raw.post(`/sessions/${session.uid}/add_group_members`, { uid, tracks: [b] });
    });
    const timeout = sleep(timeoutMs).then(() => {
      hung = true;
    });
    let error = null;
    await Promise.race([run.catch((e) => (error = e)), timeout]);
    const ms = Date.now() - t0;
    if (hung) return { ok: false, hung: true, ms, uid, members: [], note: `No answer in ${timeoutMs / 1000} s. Group commands hang inside a transaction.` };
    if (error) return { ok: false, hung: false, ms, uid, members: [], note: `Refused: ${error.message ?? error}` };
    await session.groups.reload().catch(() => undefined);
    const g = uid ? session.groups.byId(uid) : null;
    if (g) await waitUntil(() => (g.members.value ?? []).length >= 2, [g.members], 3000);
    const members = [...(g?.members.value ?? [])];
    const ok = members.includes(a) && members.includes(b);
    return { ok, hung: false, ms, uid, members, note: ok ? 'Done. Now look at Edit > Undo: it should be ONE step, "Group Manager check". Undo it to remove the test group.' : 'The transaction finished, but the group did not end up with both tracks.' };
  }

  /**
   * Check 2: raw `set` of a group's name and links. Renames to "<name> (check)" and back, and
   * flips the plugin link and back. Four undo steps if it works. -> { name, links }
   */
  async function checkRawSet(luna, session, group) {
    const name0 = group.name.value ?? '';
    const attrs0 = [...(group.attributes.value ?? [])];
    const name = await rawSetGroup(luna, group, 'name', `${name0} (check)`, () => group.name.value === `${name0} (check)`);
    if (name.ok) await rawSetGroup(luna, group, 'name', name0, () => group.name.value === name0);
    const flipped = toggledLinks(attrs0, 'plugin');
    const links = await rawSetGroup(luna, group, 'group_attributes', flipped.join(','), () => (group.attributes.value ?? []).join() === flipped.join());
    if (links.ok) await rawSetGroup(luna, group, 'group_attributes', attrs0.join(','), () => (group.attributes.value ?? []).join() === attrs0.join());
    return { name, links };
  }

  /**
   * Follow LUNA's focused session. `onSession(session | undefined)` runs whenever the session
   * the SDK names as current is not the one last reported. LUNA doesn't always push
   * `focused_session` to other Add Ons (fact 245; seen after Session Prep's New Mix), so
   * `recheck()` asks LUNA again; call it when this window comes forward. It also runs whenever
   * the list of open sessions changes. -> { recheck, off }
   */
  function followSession(luna, onSession) {
    let last = luna.sessions.current();
    let checking = null;
    const report = () => {
      const now = luna.sessions.current();
      if (now === last) return;
      last = now;
      onSession(now);
    };
    const recheck = () => {
      if (!checking) {
        checking = luna.store
          .load('/sessions/focused_session')
          .catch(() => undefined)
          .then(() => {
            checking = null;
            report();
          });
      }
      return checking;
    };
    const offs = [luna.sessions.focused.onChange(report), luna.sessions.items.onChange(() => (report(), recheck()))];
    return { recheck, off: () => offs.forEach((off) => off()), current: () => last };
  }

  globalThis.GMGroups = {
    followSession,
    parseHidden,
    hiddenList,
    watchHidden,
    readHidden,
    writeHidden,
    hideTargets,
    focusTargets,
    ATTRS,
    LETTER,
    ATTR_LABEL,
    VIEW_CONTEXT,
    QUICK_LINK_NAME,
    PALETTE,
    waitUntil,
    isGridChannel,
    gridRows,
    folderLeaves,
    columns,
    linkLetters,
    cellState,
    planMembership,
    applyMembership,
    setMembership,
    uniqueName,
    suggestName,
    createGroup,
    rawSetGroup,
    recreateGroup,
    renameGroup,
    setGroupLinks,
    toggledLinks,
    postNewGroup,
    clearLinks,
    moveGroup,
    dropAfter,
    loadColors,
    setColor,
    pruneColors,
    colorOf,
    inspectGroups,
    inspectContexts,
    groupishProperties,
    checkTransaction,
    UNSAFE_TEXT,
    checkRawSet,
    refreshGroup,
    parseGroupsOn,
    groupsOnProp,
    groupsOn,
    loadGroupsOn,
    rawGroupsOn,
    inspectCommands,
    writeGroupsOn,
    setGroupsOn,
    tryGroupSwitch,
    checkEscapes,
    rawTextSet,
    checkRawFrame,
    writeGroupsOnText,
    checkOnOffRewrite,
    setGroupsOnText,
    checkGroupSwitchText,
    describeOnOff,
    recordChanges,
  };
})();
