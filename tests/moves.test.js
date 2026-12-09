// What moves and overlap warnings (spec 5), against Luna.MockEngine.
import { describe, expect, it } from 'vitest';
import { G, M, byName, groupNamed, mixSession } from './helpers.js';

const id = (session, name) => byName(session, name).id;
const names = (session, uids) => uids.map((u) => byName(session, u)?.name.value ?? session.tracks.byId(u)?.name.value ?? session.buses.byId(u)?.name.value ?? u).sort();
const nameOf = (session, uid) => (session.tracks.byId(uid) ?? session.buses.byId(uid))?.name.value;

describe('what moves', () => {
  it('asks LUNA per link and says which groups carry it', async () => {
    const { engine, session } = await mixSession();
    const snare = id(session, 'Snare Top');
    const m = await M.whatMoves(session, snare);
    expect(m.source).toBe('luna');
    expect(names(session, m.links.mix.map((u) => nameOf(session, u)))).toEqual(['Bass DI', 'Kick In', 'OH', 'Snare Top']);
    expect(names(session, m.links.edit.map((u) => nameOf(session, u)))).toEqual(['Kick In', 'OH', 'Snare Top']);
    expect(m.links.plugin).toEqual([snare]);
    expect(m.via.mix).toEqual(['gdrums', 'gfeed']);
    expect(m.via.edit).toEqual(['gdrums']);
    const rows = Object.fromEntries([...m.rows].map(([u, a]) => [nameOf(session, u), [...a].sort()]));
    expect(rows).toEqual({ 'Kick In': ['edit', 'mix'], OH: ['edit', 'mix'], 'Bass DI': ['mix'] });
    // It only reads: one group_affected_tracks per link, nothing else.
    const posts = engine.requests.filter((r) => /group_affected_tracks/.test(r.path ?? ''));
    expect(posts).toHaveLength(4);
  });

  it('describes it in a line', async () => {
    const { session } = await mixSession();
    const d = M.describe(session, await M.whatMoves(session, id(session, 'Snare Top')));
    expect(d.title).toBe('Snare Top');
    expect(d.links).toEqual([
      { attr: 'edit', count: 2, groups: ['Drums'] },
      { attr: 'mix', count: 3, groups: ['Drums', 'Drum Bus Feed'] },
      { attr: 'plugin', count: 0, groups: [] },
      { attr: 'send', count: 0, groups: [] },
    ]);
    expect(d.notes).toEqual([]);
  });

  it('counts LUNA selection grouping', async () => {
    const { engine, session } = await mixSession();
    const snare = id(session, 'Snare Top');
    const lead = id(session, 'Lead Vox');
    await session.context.selectionTracks.set([snare, lead]);
    await engine.settled();
    const m = await M.whatMoves(session, snare);
    expect(m.selection).toEqual([lead]);
    expect(m.links.plugin.sort()).toEqual([lead, snare].sort());
    expect(M.describe(session, m).notes).toContain('Selection grouping is on: 1 other selected track also moves.');

    await session.context.selectionGrouping.set(false);
    await engine.settled();
    const off = await M.whatMoves(session, snare);
    expect(off.selection).toEqual([]);
    expect(off.links.plugin).toEqual([snare]);
  });

  it('knows when groups are suspended', async () => {
    const { engine, luna, session } = await mixSession();
    engine.setValue('/sessions/mix/contexts/main', 'groups_suspended', true);
    await G.loadGroupsOn(luna, session);
    const m = await M.whatMoves(session, id(session, 'Snare Top'));
    expect(m.suspended).toBe(true);
    expect(m.links.mix).toEqual([id(session, 'Snare Top')]);
    expect(m.via.mix).toEqual([]);
    expect(M.describe(session, m).notes[0]).toMatch(/suspended/);
  });

  it("works it out locally when LUNA can't be asked, leaving out groups that are off", async () => {
    const { engine, luna, session } = await mixSession();
    // Drum Bus Feed off in LUNA.
    engine.setValue('/sessions/mix/contexts/main', 'selection_groups', JSON.stringify(['gbgvs', 'gdrums', 'gvox'], null, 4));
    await G.loadGroupsOn(luna, session);
    session.groups.affectedTracks = () => Promise.reject(new Error('no'));
    const m = await M.whatMoves(session, id(session, 'Snare Top'));
    expect(m.source).toBe('local');
    expect(names(session, m.links.mix.map((u) => nameOf(session, u)))).toEqual(['Kick In', 'OH', 'Snare Top']);
    expect(m.off).toEqual(['gfeed']);
    expect(M.describe(session, m).notes).toEqual(['Off in LUNA, so not moving: Drum Bus Feed.', "LUNA couldn't be asked, so this is worked out from the groups."]);
  });
});

describe('overlap warnings', () => {
  it('lists shared links per track, then empty groups', async () => {
    const { session } = await mixSession();
    const w = M.overlaps(session);
    expect(w.map((x) => x.text)).toEqual([
      'Snare Top: in Drums (E M) and Drum Bus Feed (M). Moving it (Mix) moves 4 tracks.',
      'BGV 1: in Vox (M) and BGVs (E M). Moving it (Mix) moves 5 tracks.',
      'BGV 2: in Vox (M) and BGVs (E M). Moving it (Mix) moves 5 tracks.',
      'Empty has no members.',
    ]);
    expect(w[0]).toMatchObject({ kind: 'shared', groups: ['gdrums', 'gfeed'], links: ['mix'], reach: 4 });
    expect(w[3]).toMatchObject({ kind: 'empty', groups: ['gempty'], rows: [] });
  });

  it("doesn't warn when two groups share a track but no link", async () => {
    const { session } = await mixSession();
    const kick = byName(session, 'Kick In');
    await session.groups.add({ name: 'Kick FX', attributes: ['plugin'], members: [kick] });
    expect(M.overlaps(session).some((x) => x.rows[0] === kick.id)).toBe(false);
  });

  it('marks groups that are off', async () => {
    const { engine, luna, session } = await mixSession();
    engine.setValue('/sessions/mix/contexts/main', 'selection_groups', JSON.stringify(['gbgvs', 'gdrums', 'gvox'], null, 4));
    await G.loadGroupsOn(luna, session);
    expect(M.overlaps(session)[0].text).toBe('Snare Top: in Drums (E M) and Drum Bus Feed (M) [off]. Moving it (Mix) moves 4 tracks.');
  });

  it('finds a group holding a folder and what is inside it', async () => {
    const { session } = await mixSession();
    const drums = byName(session, 'Drums');
    const kick = byName(session, 'Kick In');
    await session.groups.add({ name: 'Drum Bus', attributes: ['mix'], members: [drums, kick] });
    const w = M.overlaps(session).find((x) => x.kind === 'folder');
    expect(w.text).toBe('Drum Bus: holds the folder Drums and 1 channel inside it. A Mix move changes it twice in what you hear: on its own fader and again on the folder.');
    expect(w.rows).toEqual([drums.id, kick.id]);
    expect(w.groups).toEqual([groupNamed(session, 'Drum Bus').id]);
  });

  it("doesn't warn about a folder and its tracks without Mix (LUNA changes each once)", async () => {
    const { session } = await mixSession();
    await session.groups.add({ name: 'Drum Edits', attributes: ['edit'], members: [byName(session, 'Drums'), byName(session, 'Kick In')] });
    expect(M.overlaps(session).some((x) => x.kind === 'folder')).toBe(false);
  });
});
