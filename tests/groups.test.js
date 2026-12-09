// Runs against Luna.MockEngine: no LUNA needed. `npm test`.
import { describe, expect, it } from 'vitest';
import { F, G, Luna, groupNamed, mixSession } from './helpers.js';

const names = (rows) => rows.map((r) => '  '.repeat(r.depth) + r.name);

describe('grid rows', () => {
  it('lists tracks and folders in session order, without master', async () => {
    const { session } = await mixSession();
    const rows = G.gridRows(session);
    expect(names(rows)).toEqual([
      'Audio 12',
      'Music', '  Rhodes', '  Guitars', '    Gtr L', '    Gtr R', '  Bass', '    Bass DI', '  Drums', '    Kick In', '    Snare Top', '    OH',
      'Vocals', '  Adlibs', '  BGVs', '    BGV 1', '    BGV 2', '    Harmony Hi', '  Lead', '    Lead Vox', '    Lead Vox Dbl',
    ]);
    expect(rows.find((r) => r.name === 'Drums')).toMatchObject({ isFolder: true, isBus: true });
  });

  it('hides what is inside a collapsed folder', async () => {
    const { session } = await mixSession();
    const rows = G.gridRows(session, { collapsed: new Set(['fmusic', 'fbgvs']) });
    expect(names(rows)).toEqual(['Audio 12', 'Music', 'Vocals', '  Adlibs', '  BGVs', '  Lead', '    Lead Vox', '    Lead Vox Dbl']);
  });

  it('filters by name, folder or category, keeping the folders above a match', async () => {
    const { session } = await mixSession();
    const facts = F.allFacts(session, { autoSort: await F.readAutoSort(session) });
    expect(names(G.gridRows(session, { filter: 'bgv', facts }))).toEqual(['Vocals', '  BGVs', '    BGV 1', '    BGV 2', '    Harmony Hi']);
    // "keys": Rhodes by LUNA, Audio 12 by Auto Sort.
    expect(names(G.gridRows(session, { filter: 'keys', facts }))).toEqual(['Audio 12', 'Music', '  Rhodes']);
    // A filter reaches into collapsed folders.
    expect(names(G.gridRows(session, { filter: 'snare', facts, collapsed: new Set(['fmusic']) }))).toEqual(['Music', '  Drums', '    Snare Top']);
  });
});

describe('columns and cells', () => {
  it('lists groups in order with their links', async () => {
    const { session } = await mixSession();
    const cols = G.columns(session);
    expect(cols.map((c) => `${c.name} ${G.linkLetters(c.attributes)}`)).toEqual(['Drums E M', 'Drum Bus Feed M', 'Vox M', 'BGVs E M', 'Empty P']);
  });

  it('summarizes folders', async () => {
    const { session } = await mixSession();
    const tree = Luna.folderTree(session);
    const rows = G.gridRows(session, { tree });
    const cols = G.columns(session);
    const cell = (col, row) => G.cellState(cols.find((c) => c.name === col), rows.find((r) => r.name === row), tree);
    expect(cell('Drums', 'Kick In')).toEqual({ kind: 'channel', in: true });
    expect(cell('Drums', 'Bass DI')).toEqual({ kind: 'channel', in: false });
    expect(cell('Drums', 'Drums')).toMatchObject({ kind: 'folder', kids: 'all', self: false, count: 3, total: 3 });
    expect(cell('Drums', 'Music')).toMatchObject({ kids: 'some', count: 3, total: 7 });
    expect(cell('Vox', 'BGVs')).toMatchObject({ kids: 'some', count: 2, total: 3 });
    expect(cell('Empty', 'Vocals')).toMatchObject({ kids: 'none' });
  });
});

describe('membership', () => {
  it('adds only what is missing, in one undo step', async () => {
    const { engine, session } = await mixSession();
    const vox = groupNamed(session, 'Vox');
    const plan = G.planMembership(vox.members.value, ['lead', 'harm', 'adlibs'], true);
    expect(plan).toEqual({ add: ['harm', 'adlibs'], remove: [] });
    const before = engine.requests.length;
    await G.applyMembership(vox, plan);
    expect(vox.members.value).toEqual(['lead', 'leaddbl', 'bgv1', 'bgv2', 'harm', 'adlibs']);
    const commands = engine.requests.slice(before).map((r) => r.path.split('/').pop()).filter((c) => /group/.test(c));
    expect(commands).toEqual(['add_group_members']);
  });

  it('removes a folder of tracks at once', async () => {
    const { session } = await mixSession();
    const tree = Luna.folderTree(session);
    const vox = groupNamed(session, 'Vox');
    await G.setMembership(vox, G.folderLeaves(tree, 'fvox'), false);
    expect(vox.members.value).toEqual([]);
  });

  it('suggests names', async () => {
    const { session } = await mixSession();
    expect(G.suggestName(session, ['bgv1', 'bgv2'])).toBe('BGVs 2'); // "BGVs" is taken
    expect(G.suggestName(session, ['gtrl', 'gtrr'])).toBe('Guitars');
    expect(G.suggestName(session, ['gtrl', 'lead'])).toBe('Gtr L +1');
    expect(G.uniqueName(session, 'drums')).toBe('drums 2');
  });

  it('creates a group with the chosen links', async () => {
    const { luna, session } = await mixSession();
    const g = await G.createGroup(luna, session, { name: 'Guitars', attributes: ['mix', 'edit'], members: ['gtrl', 'gtrr', 'gtrl'] });
    expect(g.name.value).toBe('Guitars');
    expect(g.attributes.value).toEqual(['edit', 'mix']);
    expect(g.members.value).toEqual(['gtrl', 'gtrr']);
    const bare = await G.createGroup(luna, session, { name: 'VCA', attributes: [], members: ['gtrl'] });
    expect([bare.attributes.value ?? [], bare.members.value]).toEqual([[], ['gtrl']]);
  });
});

// Stand in for a LUNA that refuses writing a group property (as 0.1's wrong-shaped write was).
function refuseGroupSets(luna) {
  const set = luna.raw.set.bind(luna.raw);
  luna.raw.set = (path, ...rest) =>
    /\/groups\/[^/]+\/(name|group_attributes)$/.test(path) ? Promise.reject(new Error(`set ${path}: uasrv.invalid_property`)) : set(path, ...rest);
}

describe('rename and links', () => {
  it('renames in place with one write to the name property', async () => {
    const { engine, luna, session } = await mixSession();
    const g = groupNamed(session, 'Vox');
    const before = engine.requests.length;
    const r = await G.renameGroup(luna, session, g, 'Vocals');
    expect(r.method).toBe('set');
    expect(g.name.value).toBe('Vocals');
    const writes = engine.requests.slice(before).filter((q) => /set/i.test(q.verb));
    expect(writes.map((q) => [q.path, q.data])).toEqual([['/sessions/mix/groups/gvox/name', 'Vocals']]);
  });

  it('changes links in place', async () => {
    const { luna, session } = await mixSession();
    const g = groupNamed(session, 'Vox');
    const r = await G.setGroupLinks(luna, session, g, G.toggledLinks(g.attributes.value, 'edit'));
    expect(r.method).toBe('set');
    expect(g.attributes.value).toEqual(['edit', 'mix']);
  });

  it('renames by remaking the group under the same uid, in the same place, when a write is refused', async () => {
    const { luna, session } = await mixSession();
    refuseGroupSets(luna);
    const g = groupNamed(session, 'Vox');
    const r = await G.renameGroup(luna, session, g, 'Vocals');
    expect(r.method).toBe('recreate');
    expect(r.error).toMatch(/invalid_property/);
    expect(r.group.id).toBe('gvox');
    expect(r.group.name.value).toBe('Vocals');
    expect(r.group.members.value).toEqual(['lead', 'leaddbl', 'bgv1', 'bgv2']);
    expect(r.group.attributes.value).toEqual(['mix']);
    expect(session.groups.sorted.map((x) => x.name.value)).toEqual(['Drums', 'Drum Bus Feed', 'Vocals', 'BGVs', 'Empty']);
  });

  it('takes every link off in place, and puts one back', async () => {
    const { luna, session } = await mixSession();
    const g = groupNamed(session, 'Vox');
    expect((await G.setGroupLinks(luna, session, g, [])).method).toBe('set');
    expect(g.attributes.value ?? []).toEqual([]);
    expect((await G.setGroupLinks(luna, session, g, ['mix'])).method).toBe('set');
    expect(g.attributes.value).toEqual(['mix']);
  });

  it('changes links by remaking when a write is refused', async () => {
    const { luna, session } = await mixSession();
    refuseGroupSets(luna);
    const g = groupNamed(session, 'Vox');
    const r = await G.setGroupLinks(luna, session, g, G.toggledLinks(g.attributes.value, 'edit'));
    expect(r.method).toBe('recreate');
    expect(r.group.attributes.value).toEqual(['edit', 'mix']);
    expect(r.group.name.value).toBe('Vox');
    // No links: never by deleting the group.
    const none = await G.setGroupLinks(luna, session, r.group, []);
    expect([none.method, !!none.error]).toEqual(['none', true]);
    expect(session.groups.byId(r.group.id).attributes.value).toEqual(['edit', 'mix']);
  });

  it('does nothing without recreate permission when the write is refused', async () => {
    const { luna, session } = await mixSession();
    refuseGroupSets(luna);
    const g = groupNamed(session, 'Vox');
    const r = await G.renameGroup(luna, session, g, 'Vocals', { allowRecreate: false });
    expect(r.method).toBe('none');
    expect(g.name.value).toBe('Vox');
  });

  it('refuses names LUNA would store with stray backslashes (check 5)', async () => {
    const { luna, session } = await mixSession();
    const g = groupNamed(session, 'Vox');
    await expect(G.renameGroup(luna, session, g, 'Vox "lead"')).rejects.toThrow(/backslash/);
    await expect(G.renameGroup(luna, session, g, 'A\\B')).rejects.toThrow(/backslash/);
    expect(g.name.value).toBe('Vox');
  });

  it('skips a rename to the same name', async () => {
    const { luna, session } = await mixSession();
    expect((await G.renameGroup(luna, session, groupNamed(session, 'Vox'), 'Vox')).method).toBe('none');
  });
});

describe('order', () => {
  it('works out where a dropped header goes', () => {
    const ids = ['a', 'b', 'c', 'd'];
    expect(G.dropAfter(ids, 'd', 'b', false)).toBe('a');
    expect(G.dropAfter(ids, 'd', 'a', false)).toBe(null);
    expect(G.dropAfter(ids, 'a', 'c', true)).toBe('c');
  });

  it('moves a group', async () => {
    const { session } = await mixSession();
    await G.moveGroup(session, 'gempty', null);
    await G.moveGroup(session, 'gdrums', 'gbgvs');
    expect(session.groups.sorted.map((g) => g.name.value)).toEqual(['Empty', 'Drum Bus Feed', 'Vox', 'BGVs', 'Drums']);
  });
});

describe('group colors', () => {
  it('keeps a color per group in session storage', async () => {
    const { session } = await mixSession();
    expect(await G.loadColors(session)).toEqual({});
    await G.setColor(session, 'gvox', 0xff5cb85c);
    await G.setColor(session, 'gvox', 0xff4aa3df);
    expect(await G.loadColors(session)).toEqual({ gvox: 0xff4aa3df });
    await G.setColor(session, 'gvox', null);
    expect(await G.loadColors(session)).toEqual({});
  });
});

describe('troubleshooting', () => {
  it('dumps groups and contexts', async () => {
    const { luna, session } = await mixSession();
    const groups = await G.inspectGroups(luna, session);
    expect(Object.keys(groups)).toEqual(['gdrums', 'gfeed', 'gvox', 'gbgvs', 'gempty']);
    const ctx = await G.inspectContexts(luna, session);
    expect(ctx.main).toBeTruthy();
    expect(G.groupishProperties({ properties: { selection_grouping: true, selection_tracks: [], groups_suspended: false } })).toEqual({ selection_grouping: true, groups_suspended: false });
  });

  it('check 1: group commands in one transaction', async () => {
    const { engine, luna, session } = await mixSession();
    const r = await G.checkTransaction(luna, session, ['gtrl', 'gtrr']);
    expect(r).toMatchObject({ ok: true, hung: false });
    expect(r.members).toEqual(['gtrl', 'gtrr']);
    expect(engine.transactions).toEqual(['begin', 'commit']);
  });

  it('check 2: renames and flips a link in place, then puts both back', async () => {
    const { luna, session } = await mixSession();
    const g = groupNamed(session, 'Vox');
    const r = await G.checkRawSet(luna, session, g);
    expect(r.name).toMatchObject({ ok: true });
    expect(r.links).toMatchObject({ ok: true });
    expect(g.name.value).toBe('Vox');
    expect(g.attributes.value).toEqual(['mix']);
  });

  it('check 2: reports a refused write and leaves the group alone', async () => {
    const { luna, session } = await mixSession();
    refuseGroupSets(luna);
    const g = groupNamed(session, 'Vox');
    const r = await G.checkRawSet(luna, session, g);
    expect(r.name).toMatchObject({ ok: false });
    expect(r.links).toMatchObject({ ok: false });
    expect(g.name.value).toBe('Vox');
  });
});

describe('remade groups read fresh (LUNA keeps the old properties at a reused path)', () => {
  it('reads the group node again after making it under the same uid', async () => {
    const { engine, luna, session } = await mixSession();
    refuseGroupSets(luna);
    const g = groupNamed(session, 'Vox');
    const before = engine.requests.length;
    const r = await G.renameGroup(luna, session, g, 'Vocals');
    const gets = engine.requests.slice(before).filter((q) => /get/i.test(q.verb) && q.path.split('?')[0].endsWith('/groups/gvox'));
    expect(gets.length).toBeGreaterThan(0);
    expect(r.group.name.value).toBe('Vocals');
  });

  it('shows the new name even when the cache still holds the old one', async () => {
    const { luna, session } = await mixSession();
    refuseGroupSets(luna);
    const g = groupNamed(session, 'Vox');
    const path = `${session.groups.path}/gvox`;
    // Stand in for LUNA: after the remake, put the old name back in the mirror, as if no push came.
    const post = luna.raw.post.bind(luna.raw);
    luna.raw.post = async (p, body) => {
      const reply = await post(p, body);
      if (p.endsWith('/new_group')) luna.store.cell(path, 'name').update('Vox');
      return reply;
    };
    const r = await G.renameGroup(luna, session, g, 'Vocals');
    expect(r.method).toBe('recreate');
    expect(r.group.name.value).toBe('Vocals');
  });
});

describe('groups on and off (selection_groups)', () => {
  const ON = (ids) => JSON.stringify(ids, null, 4);
  const mainOf = (session) => `/sessions/${session.uid}/contexts/main`;
  const onIn = (engine, session) => G.parseGroupsOn(engine.value(mainOf(session), 'selection_groups'));

  it("parses LUNA's string form", () => {
    expect(G.parseGroupsOn('[\n    "a",\n    "b"\n]')).toEqual(['a', 'b']);
    expect(G.parseGroupsOn(['a'])).toEqual(['a']);
    expect(G.parseGroupsOn(null)).toBe(null);
    expect(G.parseGroupsOn('nope')).toBe(null);
  });

  it('reads the double-quoted text a string write left in LUNA', () => {
    // Exactly what LUNA held after the first check 4b (as the output showed it, unescaped once).
    const raw = '[\\n    \\"78fa\\",\\n    \\"3e62\\"\\n]';
    expect(G.parseGroupsOn(raw)).toEqual(['78fa', '3e62']);
    expect(G.parseGroupsOn(JSON.stringify(ON(['x', 'y'])))).toEqual(['x', 'y']);
  });

  it('reads which groups are on, without writing', async () => {
    const { engine, luna, session } = await mixSession();
    const before = engine.requests.length;
    expect([...(await G.loadGroupsOn(luna, session))].sort()).toEqual(['gbgvs', 'gdrums', 'gfeed', 'gvox']);
    expect(G.parseGroupsOn(await G.rawGroupsOn(luna, session, 'main'))).toEqual(['gbgvs', 'gdrums', 'gfeed', 'gvox']);
    expect(engine.requests.slice(before).filter((q) => /set|post/i.test(q.verb))).toEqual([]);
  });

  it('lists commands without changing anything', async () => {
    const { engine, luna, session } = await mixSession();
    const before = engine.requests.length;
    const cmds = await G.inspectCommands(luna, session, groupNamed(session, 'Vox'));
    expect(Object.keys(cmds)).toEqual(['main', 'editor', 'session', 'groups', 'group', 'main/commands', 'editor/commands']);
    expect(cmds['main/commands']).toContain('set_midi_output_assignments');
    expect(cmds.session).toContain('new_group');
    expect(engine.requests.slice(before).filter((q) => /set|post/i.test(q.verb))).toEqual([]);
  });

  it('describes without changing anything', async () => {
    const { engine, luna, session } = await mixSession();
    const before = engine.requests.length;
    const d = await G.describeOnOff(luna, session, groupNamed(session, 'Vox'));
    expect(Object.keys(d)).toEqual(['force_enable_check', 'force_enable_check (editor)', 'selection_groups', 'groups_suspended', 'group']);
    expect(engine.requests.slice(before).filter((q) => /set|post/i.test(q.verb))).toEqual([]);
  });

  it('records what LUNA changes while it listens', async () => {
    const { engine, luna, session } = await mixSession();
    const main = `/sessions/${session.uid}/contexts/main`;
    const run = G.recordChanges(luna, session, 300);
    await new Promise((r) => setTimeout(r, 50));
    engine.setValue(main, 'selection_groups', JSON.stringify(['gdrums'], null, 4));
    const r = await run;
    expect(r.events.some((e) => e.path.includes('/contexts/main'))).toBe(true);
  });

  it('switches one group with a list inside a list, and refuses when the list is unreadable', async () => {
    const { engine, luna, session } = await mixSession();
    const main = `/sessions/${session.uid}/contexts/main`;
    const sets = () => engine.requests.filter((q) => /set/i.test(q.verb) && q.path.endsWith('/selection_groups'));
    // The mock types a property by its value and refuses a list over text (LUNA takes one), so
    // it starts as a list here. (The mock has no editor context.)
    engine.setValue(main, 'selection_groups', ['gbgvs', 'gdrums', 'gfeed', 'gvox']);
    const r = await G.tryGroupSwitch(luna, session, groupNamed(session, 'Vox'));
    expect(r).toMatchObject({ ok: true, was: 'on', now: 'off' });
    expect(sets()[0].data).toEqual([['gbgvs', 'gdrums', 'gfeed']]);
    expect(G.parseGroupsOn(engine.value(main, 'selection_groups'))).toEqual(['gbgvs', 'gdrums', 'gfeed']);
    const back = await G.tryGroupSwitch(luna, session, groupNamed(session, 'Vox'));
    expect(back).toMatchObject({ ok: true, was: 'off', now: 'on' });
    engine.setValue(main, 'selection_groups', null);
    const n = sets().length;
    expect(await G.setGroupsOn(luna, session, ['gvox'], false)).toMatchObject({ ok: false });
    expect(sets().length).toBe(n); // nothing written over an unreadable list
  });

  it('check 5 renames with a quote and a backslash, reads it back, and restores the name', async () => {
    const { luna, session } = await mixSession();
    const g = groupNamed(session, 'Vox');
    const r = await G.checkEscapes(luna, session, g);
    expect(r).toMatchObject({ ok: true, sent: 'Vox "q" a\\b', stored: 'Vox "q" a\\b', storedAsSent: true, restored: 'yes' });
  });
});
