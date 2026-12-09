// Group Manager: what moves (spec 5). No DOM; tested on Luna.MockEngine.
//
// whatMoves asks LUNA (session.groups.affectedTracks, fact 218) what an edit on one track or bus
// reaches, per link, and explains it: which groups carry it, LUNA's selection grouping, groups
// that are off or suspended. overlaps lists the warnings worked out locally from the groups:
// a track in two groups sharing a link, a group holding a folder and what's inside it, empty
// groups.

(() => {
  const G = globalThis.GMGroups;
  const ATTRS = G.ATTRS;

  const channel = (session, id) => session.tracks.byId(id) ?? session.buses.byId(id) ?? null;
  const nameOf = (session, id) => channel(session, id)?.name.value ?? id;
  const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

  /** "A", "A and B", "A, B and C". */
  function list(items) {
    if (items.length <= 1) return items.join('');
    return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
  }

  /** LUNA's edit context state that decides what moves (main context, as LUNA's own default). */
  function contextState(session) {
    const ctx = session.context;
    return {
      selection: [...(ctx.selectionTracks.value ?? [])],
      grouping: ctx.selectionGrouping.value !== false,
      suspended: ctx.property('groups_suspended').value === true,
      on: G.groupsOn(session), // null: LUNA didn't say, so every group counts as on
    };
  }

  const isOn = (on, gid) => !on || on.has(gid);

  /**
   * LUNA's rule (fact 218), worked out here: the selection when selection grouping is on and it
   * holds the track, else the track; then, unless groups are suspended, every member of each group
   * that is on, holds the track and has the link. Used when LUNA can't be asked.
   */
  function localAffected(session, id, attr, state = contextState(session)) {
    const out = new Set(state.grouping && state.selection.includes(id) ? state.selection : [id]);
    if (!state.suspended) {
      for (const g of session.groups.items) {
        if (!isOn(state.on, g.id) || !(g.attributes.value ?? []).includes(attr)) continue;
        const members = g.members.value ?? [];
        if (members.includes(id)) for (const m of members) out.add(m);
      }
    }
    return [...out];
  }

  /**
   * What an edit on `id` moves. -> {
   *   id, source: 'luna'|'local',
   *   links: { edit: [uid], ... }         everything that moves, per link (with `id`)
   *   via: { edit: [gid], ... }           the groups that carry it, per link
   *   rows: Map(uid -> Set(attr))         every other channel that moves, and with which links
   *   selection: [uid]                    other selected channels that move with every link
   *   off: [gid]                          groups holding it that are off, so don't move anything
   *   grouping, suspended
   * }
   */
  async function whatMoves(session, id, { ask = true } = {}) {
    const state = contextState(session);
    const holding = session.groups.sorted.filter((g) => (g.members.value ?? []).includes(id));
    const links = {};
    const via = {};
    let source = 'luna';
    for (const attr of ATTRS) {
      let uids = null;
      if (ask) {
        try {
          uids = await session.groups.affectedTracks(id, attr);
        } catch {
          uids = null;
        }
      }
      if (!uids) {
        source = 'local';
        uids = localAffected(session, id, attr, state);
      }
      links[attr] = [...new Set(uids)];
      via[attr] = state.suspended ? [] : holding.filter((g) => isOn(state.on, g.id) && (g.attributes.value ?? []).includes(attr)).map((g) => g.id);
    }
    const rows = new Map();
    for (const attr of ATTRS) {
      for (const uid of links[attr]) {
        if (uid === id) continue;
        if (!rows.has(uid)) rows.set(uid, new Set());
        rows.get(uid).add(attr);
      }
    }
    return {
      id,
      source,
      links,
      via,
      rows,
      selection: state.grouping && state.selection.includes(id) ? state.selection.filter((u) => u !== id) : [],
      off: state.on ? holding.filter((g) => !state.on.has(g.id)).map((g) => g.id) : [],
      grouping: state.grouping,
      suspended: state.suspended,
    };
  }

  /**
   * The line above the grid, as plain parts: { title, links: [{ attr, count, groups }], notes }.
   * `count` is how many other channels move with that link.
   */
  function describe(session, moves) {
    const groupName = (gid) => session.groups.byId(gid)?.name.value ?? gid;
    const links = ATTRS.map((attr) => ({
      attr,
      count: moves.links[attr].filter((u) => u !== moves.id).length,
      groups: moves.via[attr].map(groupName),
    }));
    const notes = [];
    if (moves.suspended) notes.push('Groups are suspended in LUNA, so no group moves anything.');
    if (moves.selection.length) notes.push(`Selection grouping is on: ${plural(moves.selection.length, 'other selected track')} also ${moves.selection.length === 1 ? 'moves' : 'move'}.`);
    if (moves.off.length) notes.push(`Off in LUNA, so not moving: ${list(moves.off.map(groupName))}.`);
    if (moves.source === 'local') notes.push("LUNA couldn't be asked, so this is worked out from the groups.");
    return { title: nameOf(session, moves.id), links, notes };
  }

  /**
   * Warnings, most important first. Each: { key, kind, text, rows: [uid], groups: [gid] }.
   * - shared: a channel in two or more groups that share a link (moving it moves both groups)
   * - folder: a group linked on Mix holding a folder and something inside it. LUNA moves each
   *   member once (verify 6), but those tracks are heard through the folder bus too, so a level
   *   change reaches them twice. Other links change each member once and nothing stacks.
   * - empty: a group with no members
   */
  function overlaps(session, { tree = Luna.folderTree(session), on = G.groupsOn(session), smart = {} } = {}) {
    const cols = G.columns(session);
    const groupLabel = (c) => `${c.name} (${G.linkLetters(c.attributes)})${on && !on.has(c.id) ? ' [off]' : ''}`;
    const order = new Map(tree.rows.map((r, i) => [r.id, i]));
    const out = [];

    const holding = new Map();
    for (const c of cols) {
      for (const m of c.members) {
        if (!holding.has(m)) holding.set(m, []);
        holding.get(m).push(c);
      }
    }
    const shared = [];
    for (const [uid, groups] of holding) {
      if (groups.length < 2) continue;
      const links = ATTRS.filter((a) => groups.filter((c) => c.attributes.includes(a)).length >= 2);
      if (!links.length) continue;
      const involved = groups.filter((c) => c.attributes.some((a) => links.includes(a)));
      const link = links.includes('mix') ? 'mix' : links[0];
      const reach = new Set();
      for (const c of involved) if (c.attributes.includes(link)) for (const m of c.members) reach.add(m);
      shared.push({
        key: `shared:${uid}`,
        kind: 'shared',
        text: `${nameOf(session, uid)}: in ${list(involved.map(groupLabel))}. Moving it (${G.ATTR_LABEL[link]}) moves ${plural(reach.size, 'track')}.`,
        rows: [uid],
        groups: involved.map((c) => c.id),
        links,
        reach: reach.size,
      });
    }
    shared.sort((a, b) => (order.get(a.rows[0]) ?? 1e9) - (order.get(b.rows[0]) ?? 1e9));
    out.push(...shared);

    for (const c of cols) {
      if (!c.attributes.includes('mix')) continue;
      const members = new Set(c.members);
      for (const m of c.members) {
        const row = tree.row(m);
        if (!row?.isFolder) continue;
        const inside = tree.descendants(m).map((r) => r.id).filter((id) => members.has(id));
        if (!inside.length) continue;
        out.push({
          key: `folder:${c.id}:${m}`,
          kind: 'folder',
          text: `${c.name}: holds the folder ${nameOf(session, m)} and ${plural(inside.length, 'channel')} inside it. A Mix move changes ${inside.length === 1 ? 'it' : 'them'} twice in what you hear: on ${inside.length === 1 ? 'its own fader' : 'their own faders'} and again on the folder.`,
          rows: [m, ...inside],
          groups: [c.id],
        });
      }
    }

    for (const c of cols) {
      // A smart group that updates by itself is only waiting for tracks (a preset's unused folder).
      if (!c.members.length && !smart[c.id]?.auto) out.push({ key: `empty:${c.id}`, kind: 'empty', text: `${c.name} has no members.`, rows: [], groups: [c.id] });
    }
    return out;
  }

  globalThis.GMMoves = { contextState, localAffected, whatMoves, describe, overlaps, list };
})();
