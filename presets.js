// Group Manager: presets from session templates (spec 7.4). No DOM.
//
// A preset is a list of smart groups ({ name, links, color, rules }) built from a template's
// folders and attached to that template. Session Prep's New Mix records which template a mix was
// made from; when it's done, the template's preset is applied once.

(() => {
  const PREF_KEY = 'presets'; // in LUNA's preferences, next to `settings`
  const MARK_CONTEXT = 'com.ahlstromaudio.group_manager.preset';
  const PREP_CONTEXT = 'com.ahlstromaudio.auto_sort'; // Session Prep's: read only
  const APPLY_NAME = 'Group preset';
  const FRESH_MS = 60 * 60 * 1000;

  const lower = (s) => String(s ?? '').trim().toLowerCase();
  const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  /** Package uids come with and without dashes. */
  const uidKey = (uid) => lower(uid).replaceAll('-', '');
  const isFolderOnly = (rule) => Object.keys(rule).length === 1 && !!rule.folder;

  // ---- The stored list ----------------------------------------------------------------------------

  function normalizePreset(p) {
    const name = text(p?.name);
    if (!name) return null;
    const groups = [];
    for (const g of Array.isArray(p.groups) ? p.groups : []) {
      const gname = text(g?.name);
      const links = GMGroups.ATTRS.filter((a) => (Array.isArray(g?.links) ? g.links : []).includes(a));
      const rules = (Array.isArray(g?.rules) ? g.rules : []).map(GMSmart.normalizeRule).filter((r) => Object.keys(r).length);
      if (!gname || !Array.isArray(g?.links) || !rules.length || groups.some((x) => lower(x.name) === lower(gname))) continue;
      groups.push({ name: gname, links, color: typeof g.color === 'number' ? g.color >>> 0 : null, rules });
    }
    return groups.length ? { name, groups } : null;
  }

  /** { presets: [preset], byTemplate: { templateUid: preset name } }, whatever was stored. */
  function normalizeStore(v) {
    const presets = [];
    for (const p of (Array.isArray(v?.presets) ? v.presets : []).map(normalizePreset)) {
      if (p && !find({ presets }, p.name)) presets.push(p);
    }
    const byTemplate = {};
    for (const [uid, name] of Object.entries(v?.byTemplate ?? {})) {
      const p = find({ presets }, name);
      if (p && uidKey(uid)) byTemplate[uidKey(uid)] = p.name;
    }
    return { presets, byTemplate };
  }

  const find = (store, name) => store.presets.find((p) => lower(p.name) === lower(name)) ?? null;

  /** The preset attached to a template, or null. */
  function presetFor(store, templateUid) {
    const name = templateUid ? store.byTemplate[uidKey(templateUid)] : null;
    return name ? find(store, name) : null;
  }

  /** Attach a preset to a template (null: detach whatever is there). -> new store */
  function attach(store, templateUid, name) {
    const byTemplate = { ...store.byTemplate };
    if (name) byTemplate[uidKey(templateUid)] = name;
    else delete byTemplate[uidKey(templateUid)];
    return normalizeStore({ ...store, byTemplate });
  }

  /** Add a preset, replacing one of the same name (its templates stay attached). -> new store */
  function putPreset(store, preset, templateUid = null) {
    const p = normalizePreset(preset);
    if (!p) throw new Error('Give the preset a name and at least one group.');
    const i = store.presets.findIndex((x) => lower(x.name) === lower(p.name));
    const presets = i < 0 ? [...store.presets, p] : store.presets.map((x, n) => (n === i ? p : x));
    const next = normalizeStore({ ...store, presets });
    return templateUid ? attach(next, templateUid, p.name) : next;
  }

  function renamePreset(store, from, to) {
    const name = text(to);
    if (!name) throw new Error('Give the preset a name.');
    if (lower(name) !== lower(from) && find(store, name)) throw new Error(`There is already a preset named ${name}.`);
    return normalizeStore({
      presets: store.presets.map((p) => (lower(p.name) === lower(from) ? { ...p, name } : p)),
      byTemplate: Object.fromEntries(Object.entries(store.byTemplate).map(([u, n]) => [u, lower(n) === lower(from) ? name : n])),
    });
  }

  const removePreset = (store, name) => normalizeStore({ ...store, presets: store.presets.filter((p) => lower(p.name) !== lower(name)) });

  async function loadStore(luna, addOnId) {
    return normalizeStore(await luna.preferences.context(addOnId).get(PREF_KEY));
  }
  async function saveStore(luna, addOnId, store) {
    await luna.preferences.context(addOnId).set(PREF_KEY, normalizeStore(store));
  }

  // ---- Building -----------------------------------------------------------------------------------

  /**
   * What a preset built from this session could hold: every folder in session order, then the
   * smart groups that aren't one of those folders'. A folder that has a group takes over its
   * links, its picked color and, when it's smart in some other way, its rules.
   * -> [{ key, kind: 'folder'|'smart', name, depth, hasSubfolders, direct, groupName, links, color, rules }]
   *    (a folder's `rules` is null while it's the plain folder rule)
   */
  function presetChoices(session, { tree = Luna.folderTree(session), defs = {}, colors = {}, nameStyle = 'short', defaultLinks = ['edit', 'mix'] } = {}) {
    const groups = session.groups.sorted;
    const used = new Set();
    const names = new Set();
    const out = [];
    const folders = tree.rows.filter((r) => r.isFolder && GMGroups.isGridChannel(r.channel));
    const folderOfDef = (g) => {
      const rules = defs[g.id]?.rules ?? [];
      return rules.length === 1 && rules[0].folder ? GMSmart.resolveFolder(tree, rules[0].folder) : null;
    };
    for (const r of folders) {
      let groupName = GMSmart.folderGroupName(tree, r.id, nameStyle);
      // Two folders with one name ("Doubles" in Lead and in BGVs): the second gets its parents.
      if (names.has(lower(groupName))) groupName = GMSmart.folderGroupName(tree, r.id, 'full');
      for (let n = 2, base = groupName; names.has(lower(groupName)); n++) groupName = `${base} ${n}`;
      const group =
        groups.find((g) => !used.has(g.id) && folderOfDef(g) === r.id) ??
        groups.find((g) => !used.has(g.id) && !folderOfDef(g) && lower(g.name.value) === lower(groupName)) ??
        null;
      if (group) {
        used.add(group.id);
        const own = text(group.name.value);
        if (own && !names.has(lower(own))) groupName = own;
      }
      names.add(lower(groupName));
      const rules = group ? defs[group.id]?.rules ?? [] : [];
      const plain = !rules.length || (rules.length === 1 && isFolderOnly(rules[0]));
      const folderColor = r.channel.color?.value;
      out.push({
        key: r.id,
        kind: 'folder',
        name: r.channel.name.value ?? '',
        depth: r.depth,
        hasSubfolders: folders.some((f) => f.parentId === r.id),
        direct: GMSmart.folderMembers(tree, r.id, false).length,
        below: plain && rules[0]?.folder?.below === true,
        groupName,
        links: group ? [...(group.attributes.value ?? [])] : [...defaultLinks],
        color: (group ? colors[group.id] : undefined) ?? (typeof folderColor === 'number' ? folderColor >>> 0 : null),
        rules: plain ? null : rules,
      });
    }
    for (const g of groups) {
      const rules = defs[g.id]?.rules ?? [];
      const name = text(g.name.value);
      if (used.has(g.id) || !rules.length || !name || names.has(lower(name))) continue;
      names.add(lower(name));
      out.push({ key: g.id, kind: 'smart', name, depth: 0, hasSubfolders: false, direct: 0, below: false, groupName: name, links: [...(g.attributes.value ?? [])], color: colors[g.id] ?? null, rules });
    }
    return out;
  }

  /** A preset from picked choices (each may carry changed `links` and `below`). */
  function buildPreset(name, picks, tree) {
    return normalizePreset({
      name,
      groups: picks.map((c) => ({ name: c.groupName, links: c.links, color: c.color, rules: c.rules ?? [GMSmart.folderRule(tree, c.key, c.below)] })),
    });
  }

  // ---- Applying -----------------------------------------------------------------------------------

  /**
   * What applying a preset here would do. A rule's folder is found by uid, else by path, and then
   * stored with this session's uid. A group none of whose rules can work here (its folders are
   * missing) is skipped. A group with the same name is taken over; its pins stay, and what a plain
   * group holds beyond the rules is pinned in.
   * -> { jobs: [{ name, links, color, def, existing, add, remove, relink }], skipped: [{ name, reason }] }
   */
  function planPreset(session, preset, { tree = Luna.folderTree(session), facts = GMFacts.allFacts(session, { tree }), defs = {} } = {}) {
    const byName = new Map(session.groups.sorted.map((g) => [lower(g.name.value), g]).reverse());
    const jobs = [];
    const skipped = [];
    for (const g of preset.groups) {
      if (GMGroups.UNSAFE_TEXT.test(g.name)) {
        skipped.push({ name: g.name, reason: 'its name has quotes, backslashes or line breaks' });
        continue;
      }
      let usable = false;
      const rules = g.rules.map((rule) => {
        if (!rule.folder) {
          usable = true;
          return rule;
        }
        const uid = GMSmart.resolveFolder(tree, rule.folder);
        if (!uid) return rule;
        usable = true;
        return { ...rule, folder: { ...rule.folder, uid, path: GMFacts.ownPath(tree, uid) } };
      });
      if (!usable) {
        skipped.push({ name: g.name, reason: `no folder ${g.rules.map((r) => r.folder?.path).filter(Boolean).join(' or ')} here` });
        continue;
      }
      const existing = byName.get(lower(g.name)) ?? null;
      const old = existing ? defs[existing.id] : null;
      const base = { rules, pinnedIn: old?.pinnedIn ?? [], pinnedOut: old?.pinnedOut ?? [], auto: true, confirmed: true };
      if (existing && !old) {
        const want = new Set(GMSmart.wantedMembers(base, { tree, facts }));
        base.pinnedIn = [...(existing.members.value ?? [])].filter((id) => !want.has(id) && tree.row(id));
      }
      const def = GMSmart.normalizeDef(base);
      const plan = existing ? GMSmart.planGroup(existing, def, { tree, facts }) : { add: GMSmart.wantedMembers(def, { tree, facts }), remove: [] };
      const relink = !!existing && [...(existing.attributes.value ?? [])].sort().join() !== [...g.links].sort().join();
      jobs.push({ name: g.name, links: g.links, color: g.color, def, existing, add: plan.add, remove: plan.remove, relink });
    }
    return { jobs, skipped };
  }

  /**
   * Apply a preset: new groups and member changes in one transaction "Group preset", then links
   * of groups that were already there (LUNA makes each its own undo step), then the smart
   * definitions and colors (stored, not undo steps). A color is stored only when the group
   * wouldn't show it anyway from its folder.
   * -> { made: [names], updated: [names], relinked: [names], skipped, members }
   */
  async function applyPreset(luna, session, preset, { tree = Luna.folderTree(session), facts, defs = {}, folderColors = true, allowRecreate = true } = {}) {
    if (session.transport?.playing?.value === true) throw new Error('Stop playback first.');
    const { jobs, skipped } = planPreset(session, preset, { tree, facts: facts ?? GMFacts.allFacts(session, { tree }), defs });
    const base = `/sessions/${session.uid}`;
    const work = jobs.filter((j) => !j.existing || j.add.length || j.remove.length);
    for (const j of jobs) j.id = j.existing?.id ?? null;
    if (work.length) {
      await session.transaction(APPLY_NAME, async () => {
        for (const j of work) {
          if (j.existing) {
            if (j.remove.length) await luna.raw.post(`${base}/remove_group_members`, { uid: j.id, tracks: j.remove });
            if (j.add.length) await luna.raw.post(`${base}/add_group_members`, { uid: j.id, tracks: j.add });
            continue;
          }
          j.id = await GMGroups.postNewGroup(luna, session, { links: j.links, name: j.name, ...(j.add.length ? { tracks: j.add } : {}) });
          if (!j.id) throw new Error(`LUNA did not make the group "${j.name}".`);
        }
      });
      await session.groups.reload().catch(() => undefined);
      await GMSmart.settleMembers(session, work);
    }
    // LUNA may have refused to make a group without links, and given it one.
    for (const j of jobs) if (!j.existing && !j.links.length && session.groups.byId(j.id)?.attributes.value?.length) j.relink = true;
    for (const j of jobs) {
      await GMSmart.saveDef(session, j.id, j.def);
      if (j.color === null) continue;
      const shown = folderColors ? GMSmart.folderColorFor(tree, { name: j.name }, j.def) : null;
      await GMGroups.setColor(session, j.id, shown !== null && shown >>> 0 === j.color ? null : j.color);
    }
    const relinked = [];
    for (const j of jobs.filter((x) => x.relink)) {
      const r = await GMGroups.setGroupLinks(luna, session, session.groups.byId(j.id) ?? j.existing, j.links, { allowRecreate });
      if (r.method !== 'none') relinked.push(j.name);
      else skipped.push({ name: j.name, reason: 'LUNA kept its old links' });
    }
    return {
      made: jobs.filter((j) => !j.existing).map((j) => j.name),
      updated: jobs.filter((j) => j.existing).map((j) => j.name),
      relinked,
      skipped,
      members: jobs.reduce((n, j) => n + j.add.length, 0),
    };
  }

  // ---- Which template, and applying once ------------------------------------------------------------

  async function openContext(session, name) {
    const ctx = session.storage.context(name);
    await session.storage.load().catch(() => undefined);
    if ((session.storage.contexts.value ?? []).includes(name)) await ctx.load().catch(() => undefined);
    return ctx;
  }

  /** Session Prep's record of the template: { templateUid, templateName, at } (null where unknown). */
  async function readNewMix(session) {
    const ctx = await openContext(session, PREP_CONTEXT);
    const get = (f) => text(ctx.value('newMix', f).value);
    return { templateUid: get('templateUid'), templateName: get('templateName'), at: get('at') };
  }

  /** Call `fn` whenever Session Prep finishes a New Mix in this session. -> unsubscribe */
  function watchNewMix(session, fn) {
    const ctx = session.storage.context(PREP_CONTEXT);
    let atOff = null;
    let dead = false;
    let starting = false;
    const follow = async () => {
      if (atOff || dead || starting || !(session.storage.contexts.value ?? []).includes(PREP_CONTEXT)) return;
      starting = true;
      const at = ctx.value('newMix', 'at');
      const before = at.value;
      await ctx.load().catch(() => undefined);
      starting = false;
      if (dead) return;
      atOff = at.onChange(() => at.value && fn());
      if (at.value && at.value !== before) fn();
    };
    const off = session.storage.contexts.onChange(follow);
    follow();
    return () => {
      dead = true;
      off();
      atOff?.();
    };
  }

  /** The New Mix run (`at`) this session's preset was settled for, or null. */
  async function readMark(session) {
    return text((await openContext(session, MARK_CONTEXT)).value('applied', 'at').value);
  }

  /** Remember that this New Mix run is settled (null: forget it again). */
  async function writeMark(session, at) {
    const ctx = await openContext(session, MARK_CONTEXT);
    const prop = ctx.value('applied', 'at');
    if (prop.value === undefined) await ctx.add('applied', 'at', at ?? '');
    else if (prop.value !== (at ?? '')) await ctx.set('applied', 'at', at ?? '');
  }

  /** The preset to apply by itself now, or null (see spec 7.4). `packageUid`: the open session's own. */
  function autoPreset(store, { mix, mark, packageUid = null, enabled = true, now = Date.now() }) {
    if (!enabled || !mix?.at || !mix.templateUid || mix.at === mark) return null;
    if (packageUid && uidKey(packageUid) === uidKey(mix.templateUid)) return null;
    const age = now - Date.parse(mix.at);
    if (!(age < FRESH_MS) || age < -FRESH_MS) return null;
    return presetFor(store, mix.templateUid);
  }

  globalThis.GMPresets = {
    APPLY_NAME,
    MARK_CONTEXT,
    uidKey,
    normalizePreset,
    normalizeStore,
    find,
    presetFor,
    attach,
    putPreset,
    renamePreset,
    removePreset,
    loadStore,
    saveStore,
    presetChoices,
    buildPreset,
    planPreset,
    applyPreset,
    readNewMix,
    watchNewMix,
    readMark,
    writeMark,
    autoPreset,
  };
})();
