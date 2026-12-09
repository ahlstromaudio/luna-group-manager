import { describe, it, expect } from 'vitest';
import { Luna, F, G, S, mixSession, byName, groupNamed } from './helpers.js';

const setup = async (opts) => {
  const ctx = await mixSession(opts);
  const tree = Luna.folderTree(ctx.session);
  const autoSort = await F.readAutoSort(ctx.session);
  const facts = F.allFacts(ctx.session, { tree, autoSort });
  return { ...ctx, tree, facts };
};
const members = (session, name) => [...(groupNamed(session, name).members.value ?? [])].sort();

describe('smart rules', () => {
  it('matches a folder directly, or below it', async () => {
    const { tree, facts } = await setup();
    expect(S.wantedMembers({ rules: [S.folderRule(tree, 'fbgvs')] }, { tree, facts })).toEqual(['bgv1', 'bgv2', 'harm']);
    const direct = S.wantedMembers({ rules: [S.folderRule(tree, 'fvox')] }, { tree, facts });
    expect(direct).toEqual(['adlibs']);
    const below = S.wantedMembers({ rules: [S.folderRule(tree, 'fvox', true)] }, { tree, facts });
    expect(below.sort()).toEqual(['adlibs', 'bgv1', 'bgv2', 'harm', 'lead', 'leaddbl']);
  });

  it('finds a folder by its path when the uid is gone', async () => {
    const { tree, facts } = await setup();
    const rule = { folder: { uid: 'gone', path: 'Music/Drums' } };
    expect(S.wantedMembers({ rules: [rule] }, { tree, facts })).toEqual(['kick', 'snare', 'oh']);
    expect(S.wantedMembers({ rules: [{ folder: { uid: 'gone', path: 'Nope' } }] }, { tree, facts })).toEqual([]);
  });

  it('every condition of a rule must hold; any rule may match', async () => {
    const { tree, facts } = await setup();
    const vocalsNotBgv = { category: ['vocals'], subtype: ['Lead'] };
    expect(S.wantedMembers({ rules: [vocalsNotBgv] }, { tree, facts })).toEqual(['lead']);
    const two = { rules: [{ nameHas: ['gtr'] }, { lunaLabel: ['Electric Piano'] }] };
    expect(S.wantedMembers(two, { tree, facts }).sort()).toEqual(['gtrl', 'gtrr', 'rhodes']);
    expect(S.wantedMembers({ rules: [{}] }, { tree, facts })).toEqual([]);
  });

  it('name keywords match at the start of a word only', () => {
    expect(S.nameHasWord('Lead BGVs', 'bgv')).toBe(true);
    expect(S.nameHasWord('BGV 1', 'bgv')).toBe(true);
    expect(S.nameHasWord('abgv', 'bgv')).toBe(false);
    expect(S.nameHasWord('Harmony-Hi', 'hi')).toBe(true);
  });

  it('uses Auto Sort categories and colors', async () => {
    const { tree, facts } = await setup();
    // Auto Sort says Audio 12 is keys.
    expect(S.wantedMembers({ rules: [{ category: ['keys'] }] }, { tree, facts })).toContain('audio12');
    expect(S.wantedMembers({ rules: [{ color: 0xff8050d0 }] }, { tree, facts })).toEqual(['bass']);
  });

  it('pins override the rules', async () => {
    const { tree, facts } = await setup();
    let def = { rules: [S.folderRule(tree, 'fdrums')] };
    def = S.pin(def, ['bass'], true);
    def = S.pin(def, ['oh'], false);
    expect(S.wantedMembers(def, { tree, facts }).sort()).toEqual(['bass', 'kick', 'snare']);
    expect(S.pinOf(def, 'bass')).toBe('in');
    expect(S.pinOf(def, 'oh')).toBe('out');
    def = S.unpin(def, ['oh']);
    expect(S.pinOf(def, 'oh')).toBe(null);
    expect(S.wantedMembers(def, { tree, facts })).toContain('oh');
  });
});

describe('smart updates', () => {
  it('only plans groups that have a definition', async () => {
    const { session, tree, facts } = await setup();
    // Vox holds lead, leaddbl, bgv1, bgv2; as "everything in Vocals" it would gain the rest.
    const defs = { gvox: S.normalizeDef({ rules: [S.folderRule(tree, 'fvox', true)], confirmed: true }) };
    const plans = S.planUpdates(session, defs, { tree, facts });
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({ id: 'gvox', remove: [] });
    expect(plans[0].add.sort()).toEqual(['adlibs', 'harm']);
    expect(S.describePlan(plans[0])).toBe('Will add 2, remove 0');
  });

  it('applies every group in one transaction', async () => {
    const { engine, luna, session, tree, facts } = await setup();
    const defs = {
      gvox: S.normalizeDef({ rules: [S.folderRule(tree, 'flead')] }),
      gdrums: S.normalizeDef({ rules: [S.folderRule(tree, 'fdrums')], pinnedOut: ['oh'] }),
    };
    const plans = S.planUpdates(session, defs, { tree, facts });
    const r = await S.applyPlans(luna, session, plans);
    expect(r.applied).toBe(true);
    expect(engine.transactions).toEqual(['begin', 'commit']);
    expect(members(session, 'Vox')).toEqual(['lead', 'leaddbl']);
    expect(members(session, 'Drums')).toEqual(['kick', 'snare']);
    // Hand-made groups are untouched.
    expect(members(session, 'BGVs')).toEqual(['bgv1', 'bgv2', 'harm']);
  });

  it('holds back while playing', async () => {
    const { engine, luna, session, tree, facts } = await setup();
    await session.transport.playing.set(true);
    await engine.settled();
    const defs = { gvox: S.normalizeDef({ rules: [S.folderRule(tree, 'flead')] }) };
    const r = await S.applyPlans(luna, session, S.planUpdates(session, defs, { tree, facts }));
    expect(r).toMatchObject({ applied: false, playing: true });
    expect(members(session, 'Vox')).toEqual(['bgv1', 'bgv2', 'lead', 'leaddbl']);
  });

  it('splits unconfirmed definitions out for a preview', async () => {
    const plans = [
      { id: 'a', add: ['x'], remove: [], confirmed: true },
      { id: 'b', add: ['y'], remove: [], confirmed: false },
    ];
    const { apply, preview } = S.splitForPreview(plans);
    expect(apply.map((p) => p.id)).toEqual(['a']);
    expect(preview.map((p) => p.id)).toEqual(['b']);
  });

  it('stores definitions one field per part and reads them back', async () => {
    const { session, tree } = await setup();
    const def = { rules: [S.folderRule(tree, 'fbgvs')], pinnedIn: ['adlibs'], auto: false };
    await S.saveDef(session, 'gbgvs', def);
    const back = await S.loadDefs(session);
    expect(back.gbgvs).toEqual({ rules: [{ folder: { uid: 'fbgvs', path: 'Vocals/BGVs', below: false } }], pinnedIn: ['adlibs'], pinnedOut: [], auto: false, confirmed: false });
    await S.removeDef(session, 'gbgvs');
    expect((await S.loadDefs(session)).gbgvs).toBeUndefined();
  });

  it('a pin click changes the members and the definition', async () => {
    const { luna, session, tree, facts } = await setup();
    const g = groupNamed(session, 'Drums');
    const def = await S.saveDef(session, 'gdrums', { rules: [S.folderRule(tree, 'fdrums')], confirmed: true });
    const r = await S.setPinned(luna, session, g, def, ['bass'], true, { tree, facts });
    expect(r.def.pinnedIn).toEqual(['bass']);
    expect(members(session, 'Drums')).toEqual(['bass', 'kick', 'oh', 'snare']);
    const back = await S.removePins(luna, session, g, r.def, ['bass'], { tree, facts });
    expect(back.def.pinnedIn).toEqual([]);
    expect(members(session, 'Drums')).toEqual(['kick', 'oh', 'snare']);
  });

  it('forgets definitions of deleted groups', async () => {
    const { session, tree } = await setup();
    await S.saveDef(session, 'nogroup', { rules: [S.folderRule(tree, 'fbgvs')] });
    const gone = await S.pruneDefs(session, await S.loadDefs(session));
    expect(gone).toEqual(['nogroup']);
  });

  it('notices what the rules read changing', async () => {
    const { session, tree, facts } = await setup();
    const before = S.factsKey(tree, facts);
    await byName(session, 'Rhodes').name.set('Wurli');
    const tree2 = Luna.folderTree(session);
    expect(S.factsKey(tree2, F.allFacts(session, { tree: tree2 }))).not.toBe(before);
  });
});

describe('groups from folders', () => {
  it('lists folders, picking the ones that hold tracks directly', async () => {
    const { session } = await setup();
    const list = S.folderChoices(session);
    const byId = Object.fromEntries(list.map((c) => [c.id, c]));
    expect(byId.fdrums).toMatchObject({ pick: true, direct: 3, groupName: 'Drums', existing: 'gdrums' });
    expect(byId.fmusic).toMatchObject({ pick: true, direct: 1 });
    expect(byId.fvox).toMatchObject({ pick: true, direct: 1, below: 6 });
    expect(byId.fgtrs).toMatchObject({ pick: true, existing: null });
    expect(S.folderChoices(session, { nameStyle: 'full' }).find((c) => c.id === 'fbgvs').groupName).toBe('Vocals BGVs');
  });

  it('makes new groups and fills existing ones in one transaction, kept in sync', async () => {
    const { engine, luna, session } = await setup();
    const r = await S.makeGroupsFromFolders(luna, session, [{ id: 'fgtrs' }, { id: 'fdrums' }, { id: 'fvox', below: true }], { attributes: ['edit', 'mix'] });
    expect(engine.transactions).toEqual(['begin', 'commit']);
    expect(r.skipped).toEqual([]);
    const gtrs = groupNamed(session, 'Guitars');
    expect(gtrs.attributes.value).toEqual(['edit', 'mix']);
    expect(members(session, 'Guitars')).toEqual(['gtrl', 'gtrr']);
    // Drums existed and already had all three.
    expect(r.made.find((m) => m.name === 'Drums')).toMatchObject({ existed: true, added: [] });
    expect(members(session, 'Vocals')).toEqual(['adlibs', 'bgv1', 'bgv2', 'harm', 'lead', 'leaddbl']);

    const defs = await S.loadDefs(session);
    expect(defs[gtrs.id]).toMatchObject({ auto: true, confirmed: true, rules: [{ folder: { uid: 'fgtrs', path: 'Music/Guitars', below: false } }] });
    expect(defs.gdrums.rules).toHaveLength(1);
    // Nothing to update right after.
    expect(S.planUpdates(session, defs)).toEqual([]);
  });

  it('pins in what an existing group held outside the folder', async () => {
    const { luna, session } = await setup();
    // Drum Bus Feed (snare, bass) renamed Bass: the Bass folder's group joins it.
    await G.renameGroup(luna, session, groupNamed(session, 'Drum Bus Feed'), 'Bass');
    const r = await S.makeGroupsFromFolders(luna, session, [{ id: 'fbass' }]);
    expect(r.made[0]).toMatchObject({ existed: true, extra: ['snare'] });
    const defs = await S.loadDefs(session);
    expect(defs[r.made[0].id].pinnedIn).toEqual(['snare']);
    expect(S.planUpdates(session, defs)).toEqual([]);
  });

  it('without Keep in sync, stores nothing', async () => {
    const { luna, session } = await setup();
    await S.makeGroupsFromFolders(luna, session, [{ id: 'fgtrs' }], { keepInSync: false });
    expect(Object.keys(await S.loadDefs(session))).toEqual([]);
  });

  it('a folder moved in later joins on the next update', async () => {
    const { engine, luna, session } = await setup();
    await S.makeGroupsFromFolders(luna, session, [{ id: 'fgtrs' }]);
    engine.moveToFolder('mix', ['rhodes'], 'fgtrs');
    await engine.settled();
    const tree = Luna.folderTree(session);
    const plans = S.planUpdates(session, await S.loadDefs(session), { tree });
    expect(plans).toHaveLength(1);
    expect(plans[0].add).toEqual(['rhodes']);
  });
});

describe('rule editor and templates', () => {
  it('offers what the session uses first', async () => {
    const { session, tree, facts } = await setup();
    const c = S.choices(session, { tree, facts });
    expect(c.categories[0].count).toBeGreaterThan(0);
    expect(c.categories.find((x) => x.id === 'vocals').count).toBeGreaterThan(0);
    expect(c.labels.map((l) => l.id)).toContain('Electric Piano');
    expect(c.colors.find((x) => x.color === 0xff40b040).count).toBe(6);
    expect(c.folders.map((f) => f.path)).toContain('Vocals/BGVs');
  });

  it('previews a definition against a group, or for a new one', async () => {
    const { session, tree, facts } = await setup();
    const def = { rules: [{ category: ['vocals'] }] };
    const p = S.previewDef(session, 'gvox', def, { tree, facts });
    expect(p.remove).toEqual([]);
    expect(p.add.sort()).toEqual(['adlibs', 'harm']);
    const fresh = S.previewDef(session, null, def, { tree, facts });
    expect(fresh.add).toEqual(fresh.members);
    expect(fresh.members).toHaveLength(6);
  });

  it('saves rules on a plain group in one undo step, confirmed', async () => {
    const { engine, luna, session, tree, facts } = await setup();
    const r = await S.saveRules(luna, session, groupNamed(session, 'Vox'), { rules: [{ category: ['vocals'] }], auto: true }, { tree, facts });
    expect(engine.transactions).toEqual(['begin', 'commit']);
    expect(members(session, 'Vox')).toEqual(['adlibs', 'bgv1', 'bgv2', 'harm', 'lead', 'leaddbl']);
    expect(r.def).toMatchObject({ confirmed: true, auto: true });
    expect((await S.loadDefs(session)).gvox.rules).toEqual([{ category: ['vocals'] }]);
  });

  it('keeps pins when the rules change', async () => {
    const { luna, session, tree, facts } = await setup();
    await S.saveDef(session, 'gvox', { rules: [{ category: ['vocals'] }], pinnedOut: ['adlibs'] });
    const r = await S.saveRules(luna, session, groupNamed(session, 'Vox'), { rules: [{ subtype: ['Lead', 'Doubles'] }] }, { tree, facts });
    expect(r.def.pinnedOut).toEqual(['adlibs']);
    expect(members(session, 'Vox')).toEqual(['lead', 'leaddbl']);
  });

  it('makes a new smart group from a template in one undo step', async () => {
    const { engine, luna, session, tree, facts } = await setup();
    const t = S.TEMPLATES.find((x) => x.name === 'BGVs');
    const r = await S.createSmartGroup(luna, session, { name: t.name, attributes: ['mix'], def: { rules: t.rules } }, { tree, facts });
    expect(engine.transactions).toEqual(['begin', 'commit']);
    expect(r.name).toBe('BGVs 2');
    expect(members(session, 'BGVs 2')).toEqual(['bgv1', 'bgv2', 'harm']);
    expect((await S.loadDefs(session))[r.id]).toMatchObject({ confirmed: true, auto: true });
  });

  it('keeps user templates by name', () => {
    let list = S.addTemplate([], 'Room mics', [{ nameHas: ['room'] }]);
    list = S.addTemplate(list, 'room MICS', [{ nameHas: ['rm'] }]);
    expect(list).toEqual([{ name: 'room MICS', rules: [{ nameHas: ['rm'] }] }]);
    expect(() => S.addTemplate(list, 'Empty', [{}])).toThrow();
    expect(S.normalizeTemplates([{ name: 'x', rules: [{}] }, null, { name: 'ok', rules: [{ color: 1 }] }])).toEqual([{ name: 'ok', rules: [{ color: 1 }] }]);
    expect(S.parseWords(' Vox,  lead ,,vox')).toEqual(['vox', 'lead']);
  });
});

describe('group colors from folders', () => {
  it('takes the color of the folder a group is built from or named after', async () => {
    const { session } = await mixSession();
    const tree = Luna.folderTree(session);
    const drums = tree.rows.find((r) => r.isFolder && r.channel.name.value === 'Drums');
    expect(S.matchingFolder(tree, { name: 'drums' }, null)).toBe(drums.id);
    expect(S.folderColorFor(tree, { name: 'Drums' }, null)).toBe(drums.channel.color.value);
    const bgvs = tree.rows.find((r) => r.isFolder && r.channel.name.value === 'BGVs');
    expect(S.matchingFolder(tree, { name: 'Vocals BGVs' }, null)).toBe(bgvs.id);
    const def = { rules: [{ folder: { uid: bgvs.id, path: 'Vocals/BGVs' } }] };
    expect(S.matchingFolder(tree, { name: 'Anything' }, def)).toBe(bgvs.id);
    expect(S.matchingFolder(tree, { name: 'Nothing like it' }, null)).toBe(null);
  });
});
