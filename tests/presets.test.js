import { describe, it, expect } from 'vitest';
import { Luna, F, G, M, S, P, mixSession, groupNamed } from './helpers.js';

const ID = 'com.ahlstromaudio.group_manager';
const empty = () => P.normalizeStore(null);
const membersOf = (session, name) => [...(groupNamed(session, name)?.members.value ?? [])].sort();
const build = async (session, opts = {}) => {
  const tree = Luna.folderTree(session);
  const choices = P.presetChoices(session, { tree, defs: await S.loadDefs(session), colors: await G.loadColors(session), ...opts });
  return { choices, preset: P.buildPreset('Mix', choices, tree) };
};
const undoNames = (engine) => engine.requests.filter((r) => JSON.stringify(r).includes(P.APPLY_NAME));

describe('building a preset', () => {
  it('turns every folder into a group with only a folder rule', async () => {
    const { session } = await mixSession();
    const { preset } = await build(session);
    expect(preset.groups.map((g) => g.name).sort()).toEqual(['BGVs', 'Bass', 'Drums', 'Guitars', 'Lead', 'Music', 'Vocals']);
    for (const g of preset.groups) {
      expect(g.rules).toHaveLength(1);
      expect(Object.keys(g.rules[0])).toEqual(['folder']);
      expect(g.rules[0].folder.below).toBe(false);
    }
    expect(preset.groups.find((g) => g.name === 'BGVs').rules[0].folder.path).toBe('Vocals/BGVs');
  });

  it('keeps the links and picked color of a group the folder already has, else the folder color', async () => {
    const { session, luna } = await mixSession();
    await G.setColor(session, 'gdrums', 0xff123456);
    await G.setGroupLinks(luna, session, groupNamed(session, 'Drums'), ['mix', 'send']);
    const { preset } = await build(session, { defaultLinks: ['edit'] });
    const g = (n) => preset.groups.find((x) => x.name === n);
    expect(g('Drums')).toMatchObject({ links: ['mix', 'send'], color: 0xff123456 });
    expect(g('Bass')).toMatchObject({ links: ['edit'], color: 0xff8e5bd9 });
  });

  it('offers smart groups that are not a folder, with their rules, and leaves plain groups out', async () => {
    const { session } = await mixSession();
    await S.saveDef(session, 'gvox', { rules: [{ category: ['vocals'] }] });
    const { choices, preset } = await build(session);
    expect(choices.filter((c) => c.kind === 'smart').map((c) => c.name)).toEqual(['Vox']);
    expect(preset.groups.find((g) => g.name === 'Vox').rules).toEqual([{ category: ['vocals'] }]);
    expect(preset.groups.some((g) => g.name === 'Drum Bus Feed')).toBe(false);
  });

  it('gives two folders with one name different group names', async () => {
    const { session, engine } = await mixSession();
    engine.setValue('/sessions/mix/buses/flead', 'name', 'Bass');
    await engine.settled();
    const { preset } = await build(session);
    const names = preset.groups.map((g) => g.name);
    expect(new Set(names).size).toBe(7);
    expect(names).toContain('Bass');
    expect(names.some((n) => n === 'Vocals Bass' || n === 'Music Bass')).toBe(true);
  });
});

describe('applying a preset', () => {
  it('makes the groups in one transaction and stores them as smart groups', async () => {
    const { session, luna, engine } = await mixSession();
    const { preset } = await build(session);
    const r = await P.applyPreset(luna, session, preset, { defs: {} });
    expect(r.made.sort()).toEqual(['Bass', 'Guitars', 'Lead', 'Music', 'Vocals']);
    expect(r.updated.sort()).toEqual(['BGVs', 'Drums']);
    expect(r.skipped).toEqual([]);
    expect(membersOf(session, 'Lead')).toEqual(['lead', 'leaddbl']);
    expect(membersOf(session, 'Music')).toEqual(['rhodes']); // not what's in its subfolders
    expect(undoNames(engine).length).toBeGreaterThan(0);
    const defs = await S.loadDefs(session);
    for (const n of [...r.made, ...r.updated]) expect(defs[groupNamed(session, n).id]).toMatchObject({ auto: true, confirmed: true });
    expect(S.planUpdates(session, defs)).toEqual([]); // nothing left for the updater
  });

  it('applied twice changes nothing the second time', async () => {
    const { session, luna, engine } = await mixSession();
    const { preset } = await build(session);
    await P.applyPreset(luna, session, preset, { defs: {} });
    const count = session.groups.items.length;
    const before = undoNames(engine).length;
    const r = await P.applyPreset(luna, session, preset, { defs: await S.loadDefs(session) });
    expect(r).toMatchObject({ made: [], relinked: [], members: 0 });
    expect(session.groups.items.length).toBe(count);
    expect(undoNames(engine).length).toBe(before);
  });

  it('takes over a plain group: its links follow the preset and its extra members stay', async () => {
    const { session, luna } = await mixSession();
    const preset = P.normalizePreset({ name: 'x', groups: [{ name: 'drum bus feed', links: ['edit', 'mix'], rules: [{ folder: { path: 'Music/Drums' } }] }] });
    const r = await P.applyPreset(luna, session, preset, { defs: {} });
    expect(r).toMatchObject({ made: [], updated: ['drum bus feed'], relinked: ['drum bus feed'] });
    expect(membersOf(session, 'Drum Bus Feed')).toEqual(['bass', 'kick', 'oh', 'snare']);
    expect([...groupNamed(session, 'Drum Bus Feed').attributes.value]).toEqual(['edit', 'mix']);
    expect((await S.loadDefs(session)).gfeed.pinnedIn).toEqual(['bass']);
  });

  it('finds a folder by path in another session, and skips a group whose folder is missing', async () => {
    const { session } = await mixSession();
    const preset = P.normalizePreset({
      name: 'x',
      groups: [
        { name: 'A', links: ['mix'], rules: [{ folder: { uid: 'other', path: 'Vocals/BGVs' } }] },
        { name: 'B', links: ['mix'], rules: [{ folder: { uid: 'other2', path: 'Strings' } }] },
      ],
    });
    const { jobs, skipped } = P.planPreset(session, preset);
    expect(jobs.map((j) => j.name)).toEqual(['A']);
    expect(jobs[0].def.rules[0].folder.uid).toBe('fbgvs');
    expect(jobs[0].add.sort()).toEqual(['bgv1', 'bgv2', 'harm']);
    expect(skipped).toEqual([{ name: 'B', reason: 'no folder Strings here' }]);
  });

  it('stores a color only when the folder would not give the same one', async () => {
    const { session, luna } = await mixSession();
    const { preset } = await build(session);
    preset.groups.find((g) => g.name === 'Bass').color = 0xff010203;
    await P.applyPreset(luna, session, preset, { defs: {} });
    const colors = await G.loadColors(session);
    expect(colors[groupNamed(session, 'Bass').id]).toBe(0xff010203);
    expect(colors[groupNamed(session, 'Guitars').id]).toBeUndefined();
  });

  it('refuses during playback', async () => {
    const { session, luna } = await mixSession();
    const { preset } = await build(session);
    const playing = { ...session, uid: session.uid, transport: { playing: { value: true } } };
    await expect(P.applyPreset(luna, playing, preset)).rejects.toThrow('Stop playback');
  });

  it('an empty group that fills itself is not a warning', async () => {
    const { session } = await mixSession();
    const empties = (smart) => M.overlaps(session, { smart }).filter((w) => w.kind === 'empty').length;
    expect(empties({})).toBe(1);
    expect(empties({ gempty: { auto: true } })).toBe(0);
    expect(empties({ gempty: { auto: false } })).toBe(1);
  });
});

describe('the preset list', () => {
  const one = (name) => ({ name, groups: [{ name: 'A', links: ['mix'], rules: [{ category: ['drums'] }] }] });

  it('attaches, renames and removes, templates following', () => {
    let st = P.putPreset(empty(), one('Rock'), 'AB-CD');
    expect(P.presetFor(st, 'abcd').name).toBe('Rock');
    st = P.renamePreset(st, 'Rock', 'Pop');
    expect(P.presetFor(st, 'ab-cd').name).toBe('Pop');
    st = P.putPreset(st, one('pop')); // replaced, still attached
    expect(st.presets).toHaveLength(1);
    expect(P.presetFor(st, 'abcd')).not.toBe(null);
    st = P.putPreset(st, one('Jazz'));
    expect(() => P.renamePreset(st, 'Jazz', 'POP')).toThrow('already');
    expect(P.removePreset(st, 'pop').byTemplate).toEqual({});
  });

  it('survives a trip through LUNA preferences, and junk', async () => {
    const { luna } = await mixSession();
    expect(await P.loadStore(luna, ID)).toEqual({ presets: [], byTemplate: {} });
    const st = P.putPreset(empty(), one('Rock'), 't1');
    await P.saveStore(luna, ID, st);
    expect(await P.loadStore(luna, ID)).toEqual(st);
    expect(P.normalizeStore({ presets: [null, { name: 'x' }, 3], byTemplate: { t: 'gone' } })).toEqual({ presets: [], byTemplate: {} });
  });
});

describe('after New Mix', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  const mix = { templateUid: 't1', templateName: 'T', at: '2026-12-09T11:59:00.000Z' };
  const st = P.putPreset(empty(), { name: 'Rock', groups: [{ name: 'A', links: ['mix'], rules: [{ category: ['drums'] }] }] }, 't1');

  it('picks the template\'s preset once, only for a mix just made', () => {
    expect(P.autoPreset(st, { mix, mark: null, now })?.name).toBe('Rock');
    expect(P.autoPreset(st, { mix, mark: mix.at, now })).toBe(null); // done already
    expect(P.autoPreset(st, { mix, mark: null, now, enabled: false })).toBe(null);
    expect(P.autoPreset(st, { mix, mark: null, now, packageUid: 'T1' })).toBe(null); // the template itself
    expect(P.autoPreset(st, { mix: { ...mix, templateUid: 't2' }, mark: null, now })).toBe(null);
    expect(P.autoPreset(st, { mix: { ...mix, at: null }, mark: null, now })).toBe(null); // still running
    expect(P.autoPreset(st, { mix: { ...mix, at: '2026-12-08T12:00:00Z' }, mark: null, now })).toBe(null);
    expect(P.autoPreset(st, { mix: { ...mix, at: 'junk' }, mark: null, now })).toBe(null);
  });

  it('hears Session Prep finish, also when its data did not exist yet', async () => {
    for (const autoSort of ['schema1', null]) {
      const { session } = await mixSession({ autoSort });
      let n = 0;
      const off = P.watchNewMix(session, () => n++);
      await new Promise((r) => setTimeout(r, 20));
      const prep = session.storage.context('com.ahlstromaudio.auto_sort');
      await prep.add('newMix', 'templateUid', 't1');
      await new Promise((r) => setTimeout(r, 20));
      expect(n).toBe(0);
      await prep.add('newMix', 'at', mix.at);
      await new Promise((r) => setTimeout(r, 20));
      expect(n).toBeGreaterThan(0);
      expect(await P.readNewMix(session)).toEqual({ templateUid: 't1', templateName: null, at: mix.at });
      off();
    }
  });

  it('remembers the run it was applied for', async () => {
    const { session } = await mixSession();
    expect(await P.readMark(session)).toBe(null);
    await P.writeMark(session, mix.at);
    expect(await P.readMark(session)).toBe(mix.at);
    await P.writeMark(session, null);
    expect(await P.readMark(session)).toBe(null);
  });

  it('still reads Session Prep\'s categories next to the new record', async () => {
    const { session } = await mixSession({ autoSort: 'categories' });
    await session.storage.context('com.ahlstromaudio.auto_sort').add('newMix', 'templateUid', 't1');
    expect((await F.readAutoSort(session)).status).toBe('categories');
  });
});

describe('groups without links (strips as VCAs)', () => {
  const bare = P.normalizePreset({ name: 'VCAs', groups: [{ name: 'Low end', links: [], rules: [{ nameHas: ['bass'] }] }, { name: 'Old', rules: [{ nameHas: ['x'] }] }] });

  it('a preset keeps an empty list of links, and drops a group with none stored', () => {
    expect(bare?.groups.map((g) => [g.name, g.links])).toEqual([['Low end', []]]);
  });

  it.each([false, true])('makes them, also when LUNA refuses to (refused: %s)', async (refuse) => {
    const { luna, session } = await mixSession();
    if (refuse) {
      const post = luna.raw.post.bind(luna.raw);
      luna.raw.post = (path, data, ...rest) => (path.endsWith('/new_group') && data.group_attributes === '' ? Promise.reject(new Error('uasrv.invalid_property')) : post(path, data, ...rest));
    }
    const r = await P.applyPreset(luna, session, bare);
    expect(r.made).toEqual(['Low end']);
    expect(session.groups.items.find((g) => g.name.value === 'Low end').attributes.value ?? []).toEqual([]);
  });
});
