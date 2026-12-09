// Group Manager: smart groups (spec 7) and groups from folders (spec 6). No DOM, so tests run
// it against Luna.MockEngine.
//
// A smart group is a LUNA group with a definition stored in session storage, context
// `com.ahlstromaudio.group_manager.smart`, one record per group uid, one field per part:
//   rules      [rule]   a channel is wanted when ANY rule matches
//   pinnedIn   [uid]    always in, whatever the rules say
//   pinnedOut  [uid]    never in
//   auto       boolean  update by itself (else only on "Update now")
//   confirmed  boolean  the user has seen (or caused) its first update; until then an
//                       automatic update is offered as a preview, not applied
// A rule sets any of: category [ids], subtype [ids], folder { uid, path, below }, nameHas
// [words], color (ARGB), lunaLabel [labels]. Every condition it sets must hold.
//
// Groups without a definition are never touched by an update.

(() => {
  const SMART_CONTEXT = 'com.ahlstromaudio.group_manager.smart';
  const FIELDS = ['rules', 'pinnedIn', 'pinnedOut', 'auto', 'confirmed'];
  const UPDATE_NAME = 'Update smart groups';
  const FROM_FOLDERS_NAME = 'Groups from folders';
  const idOf = (c) => (typeof c === 'string' ? c : c.id);
  const lower = (s) => String(s ?? '').toLowerCase();
  const list = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);

  // ---- Definitions ------------------------------------------------------------------------------

  /** A definition with every field present and well formed. */
  function normalizeDef(def = {}) {
    return {
      rules: list(def.rules).filter((r) => r && typeof r === 'object').map(normalizeRule),
      pinnedIn: [...new Set(list(def.pinnedIn).filter((x) => typeof x === 'string'))],
      pinnedOut: [...new Set(list(def.pinnedOut).filter((x) => typeof x === 'string'))],
      auto: def.auto !== false,
      confirmed: def.confirmed === true,
    };
  }

  /** A rule with only the conditions it sets, in a fixed shape. */
  function normalizeRule(rule = {}) {
    const out = {};
    const cat = list(rule.category).map(lower).filter(Boolean);
    if (cat.length) out.category = cat;
    const sub = list(rule.subtype).map(String).filter(Boolean);
    if (sub.length) out.subtype = sub;
    if (rule.folder && (rule.folder.uid || rule.folder.path)) {
      out.folder = { uid: rule.folder.uid ?? null, path: String(rule.folder.path ?? ''), below: rule.folder.below === true };
    }
    const words = list(rule.nameHas).map((w) => lower(w).trim()).filter(Boolean);
    if (words.length) out.nameHas = words;
    if (typeof rule.color === 'number') out.color = rule.color >>> 0;
    const labels = list(rule.lunaLabel).map(String).filter(Boolean);
    if (labels.length) out.lunaLabel = labels;
    return out;
  }

  /** "folder is Vocals/BGVs" (and below). A rule that reaches a folder by uid, with its path as a fallback. */
  function folderRule(tree, folderId, below = false) {
    return { folder: { uid: folderId, path: GMFacts.ownPath(tree, folderId), below: below === true } };
  }

  // ---- Matching ---------------------------------------------------------------------------------

  /** The folder a rule means: by uid while it exists, else the first folder with that path. -> id | null */
  function resolveFolder(tree, folder) {
    if (folder.uid) {
      const row = tree.row(folder.uid);
      if (row?.isFolder) return folder.uid;
    }
    if (!folder.path) return null;
    const hit = tree.rows.find((r) => r.isFolder && GMFacts.ownPath(tree, r.id) === folder.path);
    return hit ? hit.id : null;
  }

  /** `word` at the start of a word in `name` ("bgv" matches "BGV 1" and "Lead BGVs", not "abgv"). */
  function nameHasWord(name, word) {
    const n = lower(name);
    let at = n.indexOf(word);
    while (at !== -1) {
      if (at === 0 || !/[a-z0-9]/.test(n[at - 1])) return true;
      at = n.indexOf(word, at + 1);
    }
    return false;
  }

  /** Does one channel's facts satisfy every condition `rule` sets? A rule that sets none matches nothing. */
  function matchRule(rule, facts, { tree, folderIds = new Map() } = {}) {
    const keys = Object.keys(rule);
    if (!keys.length || !facts) return false;
    if (rule.category && !rule.category.includes(lower(facts.category))) return false;
    if (rule.subtype && !rule.subtype.some((s) => lower(s) === lower(facts.subtype))) return false;
    if (rule.nameHas && !rule.nameHas.some((w) => nameHasWord(facts.name, w))) return false;
    if (rule.color !== undefined && facts.color !== rule.color) return false;
    if (rule.lunaLabel && !rule.lunaLabel.some((l) => lower(l) === lower(facts.lunaLabel))) return false;
    if (rule.folder) {
      const folderId = folderIds.has(rule.folder) ? folderIds.get(rule.folder) : resolveFolder(tree, rule.folder);
      if (!folderId) return false;
      const row = tree.row(facts.id);
      if (!row) return false;
      if (rule.folder.below) {
        let p = row.parentId;
        const seen = new Set();
        while (p && p !== folderId && !seen.has(p)) {
          seen.add(p);
          p = tree.row(p)?.parentId ?? null;
        }
        if (p !== folderId) return false;
      } else if (row.parentId !== folderId) return false;
    }
    return true;
  }

  /** The channels rules can reach: tracks and plain buses the grid shows (no folder buses). */
  function candidates(tree) {
    return tree.rows.filter((r) => !r.isFolder && GMGroups.isGridChannel(r.channel)).map((r) => r.id);
  }

  /**
   * The members a definition wants, in session order: what any rule matches, plus pinnedIn,
   * minus pinnedOut. Pins to channels that no longer exist are ignored.
   */
  function wantedMembers(def, { tree, facts }) {
    const d = normalizeDef(def);
    const folderIds = new Map(d.rules.filter((r) => r.folder).map((r) => [r.folder, resolveFolder(tree, r.folder)]));
    const want = new Set();
    for (const id of candidates(tree)) if (d.rules.some((r) => matchRule(r, facts.get(id), { tree, folderIds }))) want.add(id);
    for (const id of d.pinnedIn) if (tree.row(id)) want.add(id);
    for (const id of d.pinnedOut) want.delete(id);
    const order = new Map(tree.rows.map((r, i) => [r.id, i]));
    return [...want].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  }

  // ---- Plans ------------------------------------------------------------------------------------

  /**
   * What an update would do to one group. Only channels that still exist are removed (LUNA drops
   * deleted ones itself). -> { id, name, add, remove, auto, confirmed }
   */
  function planGroup(group, def, { tree, facts }) {
    const want = new Set(wantedMembers(def, { tree, facts }));
    const have = [...(group.members.value ?? [])];
    const haveSet = new Set(have);
    const d = normalizeDef(def);
    return {
      id: group.id,
      name: group.name.value ?? '',
      add: [...want].filter((id) => !haveSet.has(id)),
      remove: have.filter((id) => !want.has(id) && tree.row(id)),
      auto: d.auto,
      confirmed: d.confirmed,
    };
  }

  const changes = (plan) => plan.add.length + plan.remove.length > 0;

  /**
   * Plans for every smart group that still exists. `only`: group ids to limit it to. `auto`:
   * true = only groups that update by themselves. -> [plan] (unchanged groups left out)
   */
  function planUpdates(session, defs, { tree = Luna.folderTree(session), facts, only = null, auto = false } = {}) {
    const f = facts ?? GMFacts.allFacts(session, { tree });
    const out = [];
    for (const g of session.groups.sorted) {
      const def = defs[g.id];
      if (!def) continue;
      if (only && !only.includes(g.id)) continue;
      if (auto && normalizeDef(def).auto === false) continue;
      const plan = planGroup(g, def, { tree, facts: f });
      if (changes(plan)) out.push(plan);
    }
    return out;
  }

  /** "Will add 6, remove 0" (the preview line, spec 7.2). */
  const describePlan = (plan) => `Will add ${plan.add.length}, remove ${plan.remove.length}`;

  /**
   * Apply plans in one transaction (one undo step, "Update smart groups"), with raw posts
   * inside it like check 1 (the typed calls would wait for pushes LUNA holds until commit).
   * Never during playback: -> { applied: false, playing: true } and nothing changes.
   * -> { applied, playing, groups: [plan] }
   */
  async function applyPlans(luna, session, plans, { name = UPDATE_NAME } = {}) {
    const todo = plans.filter(changes);
    if (!todo.length) return { applied: false, playing: false, groups: [] };
    if (session.transport?.playing?.value === true) return { applied: false, playing: true, groups: todo };
    const base = `/sessions/${session.uid}`;
    await session.transaction(name, async () => {
      for (const p of todo) {
        if (p.remove.length) await luna.raw.post(`${base}/remove_group_members`, { uid: p.id, tracks: p.remove });
        if (p.add.length) await luna.raw.post(`${base}/add_group_members`, { uid: p.id, tracks: p.add });
      }
    });
    await settleMembers(session, todo);
    return { applied: true, playing: false, groups: todo };
  }

  /** Wait (a little) until LUNA shows the planned members, re-reading the groups once if not. */
  async function settleMembers(session, plans, timeoutMs = 3000) {
    const ok = () =>
      plans.every((p) => {
        const m = new Set(session.groups.byId(p.id)?.members.value ?? []);
        return p.add.every((id) => m.has(id)) && !p.remove.some((id) => m.has(id));
      });
    if (ok()) return true;
    const props = plans.map((p) => session.groups.byId(p.id)?.members).filter(Boolean);
    const done = await GMGroups.waitUntil(ok, props, timeoutMs / 2);
    if (done) return true;
    await session.groups.reload().catch(() => undefined);
    for (const p of plans) await session.groups.byId(p.id)?.membersLoaded?.().catch(() => undefined);
    return GMGroups.waitUntil(ok, props, timeoutMs / 2);
  }

  // ---- Storage ----------------------------------------------------------------------------------

  async function smartStore(session) {
    const ctx = session.storage.context(SMART_CONTEXT);
    await session.storage.load().catch(() => undefined);
    if ((session.storage.contexts.value ?? []).includes(SMART_CONTEXT)) await ctx.load().catch(() => undefined);
    return ctx;
  }

  /** { [groupUid]: definition } for every stored definition (groups that are gone included). */
  async function loadDefs(session) {
    const ctx = await smartStore(session);
    return readDefs(ctx);
  }

  /** The definitions in an already loaded context. */
  function readDefs(ctx) {
    const out = {};
    for (const uid of ctx.records.value ?? []) {
      const raw = {};
      for (const f of FIELDS) raw[f] = ctx.value(uid, f).value;
      if (raw.rules === undefined && raw.pinnedIn === undefined && raw.pinnedOut === undefined) continue;
      out[uid] = normalizeDef(raw);
    }
    return out;
  }

  /**
   * Store a definition, one field per part, writing only the parts that changed. Not an undo
   * step (storage edits here are plain writes, like settings). -> the stored definition
   */
  async function saveDef(session, uid, def) {
    const ctx = await smartStore(session);
    const d = normalizeDef(def);
    for (const f of FIELDS) {
      const prop = ctx.value(uid, f);
      if (prop.value === undefined) await ctx.add(uid, f, d[f]);
      else if (JSON.stringify(prop.value) !== JSON.stringify(d[f])) await ctx.set(uid, f, d[f]);
    }
    return d;
  }

  /** Make a group plain again: forget its definition (its members stay as they are). */
  async function removeDef(session, uid) {
    const ctx = await smartStore(session);
    if ((ctx.records.value ?? []).includes(uid)) await ctx.remove(uid);
  }

  /** Forget definitions of groups that no longer exist. -> uids removed */
  async function pruneDefs(session, defs) {
    const live = new Set(session.groups.items.map((g) => g.id));
    const gone = Object.keys(defs).filter((uid) => !live.has(uid));
    for (const uid of gone) await removeDef(session, uid).catch(() => undefined);
    return gone;
  }

  // ---- Pins (a manual click on a smart group, spec 7.2) -----------------------------------------

  /** The definition after pinning `ids` in (want) or out. */
  function pin(def, ids, want) {
    const d = normalizeDef(def);
    const set = new Set(ids.map(idOf));
    const inn = new Set(d.pinnedIn);
    const out = new Set(d.pinnedOut);
    for (const id of set) {
      if (want) {
        inn.add(id);
        out.delete(id);
      } else {
        out.add(id);
        inn.delete(id);
      }
    }
    return { ...d, pinnedIn: [...inn], pinnedOut: [...out] };
  }

  /** The definition with any pin on `ids` removed. */
  function unpin(def, ids) {
    const d = normalizeDef(def);
    const set = new Set(ids.map(idOf));
    return { ...d, pinnedIn: d.pinnedIn.filter((id) => !set.has(id)), pinnedOut: d.pinnedOut.filter((id) => !set.has(id)) };
  }

  /** 'in' | 'out' | null: the pin on one channel. */
  function pinOf(def, id) {
    if (!def) return null;
    if ((def.pinnedIn ?? []).includes(id)) return 'in';
    if ((def.pinnedOut ?? []).includes(id)) return 'out';
    return null;
  }

  /**
   * A grid click on a smart group: pin the channels, then bring the group's members in line,
   * one undo step for the members (the pin is a plain storage write). -> { def, plan }
   */
  async function setPinned(luna, session, group, def, ids, want, { tree = Luna.folderTree(session), facts } = {}) {
    const next = await saveDef(session, group.id, pin(def, ids, want));
    const f = facts ?? GMFacts.allFacts(session, { tree });
    const plan = planGroup(group, next, { tree, facts: f });
    const name = want ? 'Pin into smart group' : 'Pin out of smart group';
    if (changes(plan)) await applyPlans(luna, session, [plan], { name });
    return { def: next, plan };
  }

  /** "Remove pin": forget the pins on `ids` and let the rules decide again. -> { def, plan } */
  async function removePins(luna, session, group, def, ids, { tree = Luna.folderTree(session), facts } = {}) {
    const next = await saveDef(session, group.id, unpin(def, ids));
    const f = facts ?? GMFacts.allFacts(session, { tree });
    const plan = planGroup(group, next, { tree, facts: f });
    if (changes(plan)) await applyPlans(luna, session, [plan], { name: 'Remove pin' });
    return { def: next, plan };
  }

  // ---- Groups from folders (spec 6) -------------------------------------------------------------

  /** The channels a folder group holds: what sits in the folder itself, or everything below it. */
  function folderMembers(tree, folderId, below = false) {
    if (below) return GMGroups.folderLeaves(tree, folderId);
    const row = tree.row(folderId);
    return (row?.childIds ?? []).filter((id) => {
      const r = tree.row(id);
      return r && !r.isFolder && GMGroups.isGridChannel(r.channel);
    });
  }

  /** "BGVs" (style 'short') or "Vocals BGVs" (style 'full': every folder above, then its own name). */
  function folderGroupName(tree, folderId, style = 'short') {
    const name = tree.row(folderId)?.channel.name.value ?? 'Group';
    if (style !== 'full') return name;
    return GMFacts.ownPath(tree, folderId).split('/').filter(Boolean).join(' ') || name;
  }

  /**
   * The folder a group is built from, or matches by name, for its color: a smart group whose one
   * rule is about one folder, else a folder named like the group ("BGVs", or "Vocals BGVs" with
   * the parent folders), case ignored. -> folder id or null
   */
  function matchingFolder(tree, group, def) {
    if (def?.rules?.length === 1 && def.rules[0].folder) {
      const id = resolveFolder(tree, def.rules[0].folder);
      if (id) return id;
    }
    const want = lower(group?.name ?? '').trim();
    if (!want) return null;
    const folders = tree.rows.filter((r) => r.isFolder);
    const hit =
      folders.find((r) => lower(r.channel.name.value).trim() === want) ??
      folders.find((r) => lower(folderGroupName(tree, r.id, 'full')).trim() === want);
    return hit ? hit.id : null;
  }

  /** That folder's LUNA color (ARGB number), or null. */
  function folderColorFor(tree, group, def) {
    const id = matchingFolder(tree, group, def);
    const c = id ? tree.row(id)?.channel.color?.value : null;
    return typeof c === 'number' ? c : null;
  }

  /**
   * The folder list for the dialog, in session order. `pick` is the default (folders holding
   * tracks directly). `existing` is the group a folder would join (same name, case ignored).
   * -> [{ id, name, path, depth, direct, below, pick, groupName, existing }]
   */
  function folderChoices(session, { tree = Luna.folderTree(session), nameStyle = 'short' } = {}) {
    const byName = new Map(session.groups.items.map((g) => [lower(g.name.value), g.id]));
    return tree.rows
      .filter((r) => r.isFolder && GMGroups.isGridChannel(r.channel))
      .map((r) => {
        const direct = folderMembers(tree, r.id, false).length;
        const groupName = folderGroupName(tree, r.id, nameStyle);
        return {
          id: r.id,
          name: r.channel.name.value ?? '',
          path: GMFacts.ownPath(tree, r.id),
          depth: r.depth,
          direct,
          below: GMGroups.folderLeaves(tree, r.id).length,
          pick: direct > 0,
          groupName,
          existing: byName.get(lower(groupName)) ?? null,
        };
      });
  }

  /**
   * Make (or fill) one group per picked folder, in one transaction "Groups from folders".
   * - picks: [{ id, below }] (folder ids; below = include subfolders).
   * - A group with the folder's name already there gets only the missing members; anything else
   *   in it stays (and is pinned in when it becomes smart, so Keep in sync never drops it).
   * - keepInSync: store each as a smart group whose rule is "folder is X" (already confirmed:
   *   it starts out matching its folder, so there is nothing to preview).
   * -> { made: [{ id, name, folderId, added, existed }], skipped: [{ folderId, reason }] }
   */
  async function makeGroupsFromFolders(luna, session, picks, { attributes = ['edit', 'mix'], nameStyle = 'short', keepInSync = true, tree = Luna.folderTree(session) } = {}) {
    const attrs = GMGroups.ATTRS.filter((a) => attributes.includes(a));
    if (!attrs.length) throw new Error('Pick at least one link (Edit, Mix, Plugin or Send).');
    if (session.transport?.playing?.value === true) throw new Error('Stop playback first.');
    const byName = new Map(session.groups.items.map((g) => [lower(g.name.value), g]));
    const taken = new Set(byName.keys());
    const jobs = [];
    const skipped = [];
    for (const p of picks) {
      const folderId = idOf(p.id ?? p);
      const row = tree.row(folderId);
      if (!row?.isFolder) {
        skipped.push({ folderId, reason: 'not a folder' });
        continue;
      }
      const below = p.below === true;
      const members = folderMembers(tree, folderId, below);
      let name = folderGroupName(tree, folderId, nameStyle);
      if (GMGroups.UNSAFE_TEXT.test(name)) {
        skipped.push({ folderId, reason: 'name has quotes, backslashes or line breaks' });
        continue;
      }
      const existing = byName.get(lower(name));
      if (!existing && jobs.some((j) => !j.existing && lower(j.name) === lower(name))) {
        // Two picks with the same name in one run: the second gets a number.
        let n = 2;
        while (taken.has(lower(`${name} ${n}`))) n++;
        name = `${name} ${n}`;
      }
      taken.add(lower(name));
      jobs.push({ folderId, below, name, members, existing });
    }

    const base = `/sessions/${session.uid}`;
    const made = [];
    if (jobs.length) {
      await session.transaction(FROM_FOLDERS_NAME, async () => {
        for (const j of jobs) {
          if (j.existing) {
            const have = new Set(j.existing.members.value ?? []);
            const add = j.members.filter((id) => !have.has(id));
            if (add.length) await luna.raw.post(`${base}/add_group_members`, { uid: j.existing.id, tracks: add });
            made.push({ id: j.existing.id, name: j.existing.name.value ?? j.name, folderId: j.folderId, below: j.below, added: add, existed: true, extra: [...have].filter((id) => !j.members.includes(id)) });
          } else {
            const payload = { group_attributes: attrs.join(','), name: j.name };
            if (j.members.length) payload.tracks = j.members;
            const reply = await luna.raw.post(`${base}/new_group`, payload);
            const uid = typeof reply?.uid === 'string' ? reply.uid : null;
            if (!uid) throw new Error(`LUNA did not make the group "${j.name}".`);
            made.push({ id: uid, name: j.name, folderId: j.folderId, below: j.below, added: j.members, existed: false, extra: [] });
          }
        }
      });
      await session.groups.reload().catch(() => undefined);
      await settleMembers(
        session,
        made.map((m) => ({ id: m.id, add: m.added, remove: [] })),
      );
    }

    if (keepInSync) {
      const defs = await loadDefs(session);
      for (const m of made) {
        const rule = folderRule(tree, m.folderId, m.below);
        const old = defs[m.id];
        const def = old
          ? { ...old, rules: [...old.rules, rule] }
          : { rules: [rule], pinnedIn: m.extra, pinnedOut: [], auto: true, confirmed: true };
        await saveDef(session, m.id, def);
      }
    }
    return { made, skipped };
  }

  // ---- The updater (spec 7.2 triggers) ----------------------------------------------------------

  /**
   * A signature of what smart rules read, so the page can tell when to poke the quiet timer:
   * per channel its parent, name, color, category, subtype and LUNA label.
   */
  function factsKey(tree, facts) {
    return tree.rows
      .map((r) => {
        const f = facts.get(r.id) ?? {};
        return [r.id, r.parentId ?? '', f.name ?? '', f.color ?? '', f.category ?? '', f.subtype ?? '', f.lunaLabel ?? ''].join('\u0001');
      })
      .join('\u0002');
  }

  /**
   * Split auto plans into the ones to apply now and the ones to preview first (definitions not
   * yet confirmed). -> { apply: [plan], preview: [plan] }
   */
  function splitForPreview(plans) {
    return { apply: plans.filter((p) => p.confirmed), preview: plans.filter((p) => !p.confirmed) };
  }

  /** Mark definitions confirmed (after the user accepted a preview, or ran Update now). */
  async function confirmDefs(session, defs, ids) {
    for (const id of ids) if (defs[id] && !defs[id].confirmed) await saveDef(session, id, { ...defs[id], confirmed: true });
  }

  /** One line for a rule, for tooltips and the panel: "folder Vocals/BGVs (and below)". */
  function describeRule(rule) {
    const parts = [];
    if (rule.category) parts.push(`category ${rule.category.map((c) => GMFacts.CATEGORY_LABELS[c] ?? c).join(' or ')}`);
    if (rule.subtype) parts.push(`subtype ${rule.subtype.join(' or ')}`);
    if (rule.folder) parts.push(`folder ${rule.folder.path || '?'}${rule.folder.below ? ' (and below)' : ''}`);
    if (rule.nameHas) parts.push(`name has ${rule.nameHas.join(', ')}`);
    if (rule.color !== undefined) parts.push(`color ${GMFacts.hex(rule.color)}`);
    if (rule.lunaLabel) parts.push(`LUNA label ${rule.lunaLabel.join(' or ')}`);
    return parts.join(' and ') || 'nothing';
  }

  // ---- The rule editor (spec 7.1) and templates (spec 7.3) --------------------------------------

  const EDIT_NAME = 'Smart group rules';
  const NEW_NAME = 'New smart group';

  /** Ready-made definitions (spec 7.3). Folder-free, so they work in any session. */
  const TEMPLATES = [
    { name: 'Drums', rules: [{ category: ['drums'] }] },
    { name: 'All vocals', rules: [{ category: ['vocals'] }] },
    { name: 'BGVs', rules: [{ subtype: ['BGVs'] }, { nameHas: ['bgv', 'harm', 'oohs'] }] },
    { name: 'Guitars', rules: [{ category: ['guitars'] }] },
    { name: 'Keys and synths', rules: [{ category: ['keys', 'synths'] }] },
  ];

  /** A template list as stored in preferences: [{ name, rules }], rules normalized, empty ones dropped. */
  function normalizeTemplates(list) {
    return (Array.isArray(list) ? list : [])
      .filter((t) => t && typeof t.name === 'string' && t.name.trim())
      .map((t) => ({ name: t.name.trim(), rules: (Array.isArray(t.rules) ? t.rules : []).map(normalizeRule).filter((r) => Object.keys(r).length) }))
      .filter((t) => t.rules.length);
  }

  /** Save a definition's rules as a template (replacing one of the same name). -> the new list */
  function addTemplate(list, name, rules) {
    const n = String(name ?? '').trim();
    if (!n) throw new Error('Give the template a name.');
    const clean = rules.map(normalizeRule).filter((r) => Object.keys(r).length);
    if (!clean.length) throw new Error('Add at least one condition first.');
    return normalizeTemplates(list).filter((t) => lower(t.name) !== lower(n)).concat([{ name: n, rules: clean }]);
  }

  /** "Vox, Lead" from "Vox,  lead ,," for the Name has field. */
  const parseWords = (text) => [...new Set(String(text ?? '').split(/[,;]/).map((w) => w.trim().toLowerCase()).filter(Boolean))];

  /**
   * What the editor offers to pick from in this session: categories, subtypes, LUNA labels and
   * colors, the ones in use first. -> { categories, subtypes, labels, colors, folders }
   */
  function choices(session, { tree = Luna.folderTree(session), facts } = {}) {
    const f = facts ?? GMFacts.allFacts(session, { tree });
    const ids = candidates(tree);
    const used = (key) => new Set(ids.map((id) => f.get(id)?.[key]).filter((v) => v !== null && v !== undefined && v !== ''));
    const usedCat = used('category');
    const usedSub = used('subtype');
    const allCats = Object.keys(GMFacts.CATEGORY_LABELS);
    const allSubs = GMFacts.SUBTYPE_RULES.map(([id]) => id);
    const count = (key, v) => ids.filter((id) => f.get(id)?.[key] === v).length;
    return {
      categories: allCats.map((id) => ({ id, label: GMFacts.CATEGORY_LABELS[id], count: count('category', id) })).sort((a, b) => Number(!usedCat.has(a.id)) - Number(!usedCat.has(b.id))),
      subtypes: [...new Set([...allSubs, ...usedSub])].map((id) => ({ id, count: count('subtype', id) })).sort((a, b) => Number(!usedSub.has(a.id)) - Number(!usedSub.has(b.id))),
      labels: [...used('lunaLabel')].sort().map((id) => ({ id, count: count('lunaLabel', id) })),
      colors: [...used('color')].map((c) => ({ color: c, count: count('color', c) })),
      folders: tree.rows.filter((r) => r.isFolder && GMGroups.isGridChannel(r.channel)).map((r) => ({ id: r.id, path: GMFacts.ownPath(tree, r.id), depth: r.depth })),
    };
  }

  /**
   * What saving `def` would do to a group (or, with no group, the members a new one would
   * get). -> { members, add, remove }
   */
  function previewDef(session, groupId, def, { tree = Luna.folderTree(session), facts } = {}) {
    const f = facts ?? GMFacts.allFacts(session, { tree });
    const group = groupId ? session.groups.byId(groupId) : null;
    const members = wantedMembers(def, { tree, facts: f });
    if (!group) return { members, add: members, remove: [] };
    const plan = planGroup(group, def, { tree, facts: f });
    return { members, add: plan.add, remove: plan.remove };
  }

  /**
   * Save rules for an existing group (plain or smart) and bring its members in line: the members
   * are one undo step "Smart group rules"; the definition is a plain write. Counts as confirmed
   * (the editor showed the preview). -> { def, plan }
   */
  async function saveRules(luna, session, group, def, { tree = Luna.folderTree(session), facts } = {}) {
    const old = (await loadDefs(session))[group.id];
    const next = await saveDef(session, group.id, { ...normalizeDef(old ?? {}), ...def, confirmed: true });
    const f = facts ?? GMFacts.allFacts(session, { tree });
    const plan = planGroup(group, next, { tree, facts: f });
    if (changes(plan)) {
      const r = await applyPlans(luna, session, [plan], { name: EDIT_NAME });
      if (r.playing) throw new Error('Saved. The members change when playback stops (Update now).');
    }
    return { def: next, plan };
  }

  /**
   * Make a new group from a definition: one undo step "New smart group" (the group with its
   * members), then the definition. -> { id, name, members, def }
   */
  async function createSmartGroup(luna, session, { name, attributes, def }, { tree = Luna.folderTree(session), facts } = {}) {
    const attrs = GMGroups.ATTRS.filter((a) => (attributes ?? []).includes(a));
    if (!attrs.length) throw new Error('Pick at least one link (Edit, Mix, Plugin or Send).');
    const base = String(name ?? '').trim() || 'Smart group';
    if (GMGroups.UNSAFE_TEXT.test(base)) throw new Error('Leave quotes, backslashes and line breaks out of group names: LUNA can store them with extra backslashes.');
    if (session.transport?.playing?.value === true) throw new Error('Stop playback first.');
    const n = GMGroups.uniqueName(session, base);
    const f = facts ?? GMFacts.allFacts(session, { tree });
    const members = wantedMembers(def, { tree, facts: f });
    let uid = null;
    await session.transaction(NEW_NAME, async () => {
      const payload = { group_attributes: attrs.join(','), name: n };
      if (members.length) payload.tracks = members;
      const reply = await luna.raw.post(`/sessions/${session.uid}/new_group`, payload);
      uid = typeof reply?.uid === 'string' ? reply.uid : null;
    });
    if (!uid) throw new Error(`LUNA did not make the group "${n}".`);
    await session.groups.reload().catch(() => undefined);
    await settleMembers(session, [{ id: uid, add: members, remove: [] }]);
    const saved = await saveDef(session, uid, { ...normalizeDef(def), confirmed: true });
    return { id: uid, name: n, members, def: saved };
  }

  globalThis.GMSmart = {
    SMART_CONTEXT,
    UPDATE_NAME,
    FROM_FOLDERS_NAME,
    normalizeDef,
    normalizeRule,
    folderRule,
    resolveFolder,
    nameHasWord,
    matchRule,
    wantedMembers,
    planGroup,
    planUpdates,
    describePlan,
    matchingFolder,
    folderColorFor,
    applyPlans,
    settleMembers,
    loadDefs,
    readDefs,
    saveDef,
    removeDef,
    pruneDefs,
    pin,
    unpin,
    pinOf,
    setPinned,
    removePins,
    folderMembers,
    folderGroupName,
    folderChoices,
    makeGroupsFromFolders,
    factsKey,
    splitForPreview,
    confirmDefs,
    describeRule,
    EDIT_NAME,
    NEW_NAME,
    TEMPLATES,
    normalizeTemplates,
    addTemplate,
    parseWords,
    choices,
    previewDef,
    saveRules,
    createSmartGroup,
  };
})();
