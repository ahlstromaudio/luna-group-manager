// Runs against Luna.MockEngine: no LUNA needed. `npm test`.
import { describe, expect, it, vi } from 'vitest';
import { F, Luna, mixSession } from './helpers.js';

describe('names', () => {
  it.each([
    ['Kick In', 'drums'], ['SnrTop', 'drums'], ['OH L', 'drums'], ['Shaker', 'perc'], ['Bass DI', 'bass'], ['808', 'bass'],
    ['Gtr L', 'guitars'], ['Rhodes', 'keys'], ['Pad', 'synths'], ['Cello', 'strings'], ['Lead Vox', 'vocals'], ['BGV 3', 'vocals'],
    ['Harmony Hi', 'vocals'], ['Riser', 'fx'], ['Audio 7', null],
  ])('%s -> %s', (name, want) => expect(F.categoryFromName(name)).toBe(want));

  it.each([
    ['BGV 1', 'BGVs'], ['Oohs', 'BGVs'], ['Harmony Hi', 'Harmonies'], ['Ad Lib 2', 'Adlibs'], ['Lead Vox Dbl', 'Doubles'],
    ['Lead Vox', 'Lead'], ['Kick In', 'Kick'], ['Snare Top', 'Snare'], ['OH', 'OH'], ['Room L', 'Rooms'], ['HiHat', 'Hats'],
    ['Acoustic Gtr', 'Acoustic'], ['Rhodes', null],
  ])('subtype of %s is %s', (name, want) => expect(F.subtypeFromName(name)).toBe(want));

  it.each([
    ['Harmony 2', 'harm', true], ['BGVs L', 'bgv', true], ['AdLib 3', 'adlib', true], ['Ad Lib', 'adlib', true], ['Charm Vox', 'harm', false],
  ])('%s has keyword %s: %s', (name, kw, want) => expect(F.nameHasKeyword(name, kw)).toBe(want));

  it("maps LUNA's labels", () => {
    expect(F.categoryFromLabel('Electric Piano')).toBe('keys');
    expect(F.categoryFromLabel('Vocal')).toBe('vocals');
    expect(F.categoryFromLabel('Misc')).toBe(null);
    expect(F.categoryFromLabel('Kazoo')).toBe(null);
  });

  it('uses the same category ids as Auto Sort', () => {
    expect(F.CATEGORY_IDS).toEqual(['drums', 'perc', 'bass', 'guitars', 'keys', 'synths', 'strings', 'vocals', 'fx']);
  });
});

describe('folder paths', () => {
  it('names nested folders', async () => {
    const { session } = await mixSession();
    const tree = Luna.folderTree(session);
    expect(F.folderPath(tree, 'bgv1')).toBe('Vocals/BGVs');
    expect(F.folderPath(tree, 'rhodes')).toBe('Music');
    expect(F.folderPath(tree, 'audio12')).toBe('');
    expect(F.ownPath(tree, 'fbgvs')).toBe('Vocals/BGVs');
  });
});

describe("Auto Sort's data", () => {
  it('reads schema 1', async () => {
    const { session } = await mixSession();
    const as = await F.readAutoSort(session);
    expect(as.status).toBe('found');
    expect(as.lastRun).toMatchObject({ schema: 1, preset: 'Mix Template', trackIds: ['kick', 'bgv1', 'audio12'] });
    expect(as.tracks.kick).toMatchObject({ category: 'drums', subtype: 'Kick', dest: 'Music/Drums' });
    expect(F.autoSortStatusText(as)).toBe('Auto Sort data: found (schema 1)');
  });

  it('runs without it, with no error', async () => {
    const { session } = await mixSession({ autoSort: null });
    const as = await F.readAutoSort(session);
    expect(as).toEqual({ status: 'none', schema: null, lastRun: null, tracks: {} });
    expect(F.autoSortStatusText(as)).toBe('Auto Sort data: not found');
  });

  it('ignores an unsupported schema', async () => {
    const { session } = await mixSession({ autoSort: 'schema2' });
    const as = await F.readAutoSort(session);
    expect(as.status).toBe('unsupported');
    expect(as.tracks).toEqual({});
    expect(F.autoSortStatusText(as)).toBe('Auto Sort data: unsupported version (schema 2)');
    const facts = F.allFacts(session, { autoSort: as });
    expect(facts.get('audio12').factsSource).toBe('luna'); // Auto Sort's "keys" is not used
  });

  it("uses Auto Sort 0.5's per-track categories when there is no last-run record", async () => {
    const { session } = await mixSession({ autoSort: 'categories' });
    const as = await F.readAutoSort(session);
    expect(as.status).toBe('categories');
    expect(as.tracks.audio12.category).toBe('keys');
  });

  it('follows lastRun.at, and never writes', async () => {
    const { engine, session } = await mixSession();
    await F.readAutoSort(session);
    const runs = [];
    const off = F.watchAutoSort(session, (ids) => runs.push(ids));
    await engine.settled();
    const before = engine.requests.length;
    engine.setValue('/sessions/mix/storage/com.ahlstromaudio.auto_sort/lastRun', 'trackIds', ['bgv2']);
    engine.setValue('/sessions/mix/storage/com.ahlstromaudio.auto_sort/lastRun', 'at', 1764760000000);
    await engine.settled();
    await vi.waitFor(() => expect(runs).toEqual([['bgv2']]));
    off();
    const writes = engine.requests.slice(before).filter((r) => /_field$/.test(r.path));
    expect(writes).toEqual([]);
  });
});

describe('facts', () => {
  it('takes the category from Auto Sort, then LUNA, then the name', async () => {
    const { session } = await mixSession();
    const facts = F.allFacts(session, { autoSort: await F.readAutoSort(session) });
    expect(facts.get('kick')).toMatchObject({ category: 'drums', subtype: 'Kick', factsSource: 'autosort', folderPath: 'Music/Drums' });
    expect(facts.get('audio12')).toMatchObject({ category: 'keys', factsSource: 'autosort', lunaLabel: 'Synths' });
    expect(facts.get('rhodes')).toMatchObject({ category: 'keys', factsSource: 'luna', lunaLabel: 'Electric Piano' });
    expect(facts.get('bgv2')).toMatchObject({ category: 'vocals', subtype: 'BGVs', factsSource: 'name', folderPath: 'Vocals/BGVs' });
    expect(facts.get('fdrums')).toMatchObject({ category: 'drums', factsSource: 'name', folderPath: 'Music' });
  });

  it('works without Auto Sort', async () => {
    const { session } = await mixSession({ autoSort: null });
    const facts = F.allFacts(session);
    expect(facts.get('kick')).toMatchObject({ category: 'drums', subtype: 'Kick', factsSource: 'name' });
    expect(facts.get('audio12')).toMatchObject({ category: 'synths', factsSource: 'luna' });
  });
});

describe('quiet timer', () => {
  it('waits for quiet, and holds back during playback', () => {
    vi.useFakeTimers();
    let playing = false;
    const fn = vi.fn();
    const q = F.createQuietTimer(fn, { quietMs: 3000, isPlaying: () => playing });
    q.poke();
    vi.advanceTimersByTime(2000);
    q.poke();
    vi.advanceTimersByTime(2999);
    expect(fn).not.toHaveBeenCalled();
    playing = true;
    vi.advanceTimersByTime(1);
    expect(fn).not.toHaveBeenCalled();
    expect(q.pending).toBe(true);
    playing = false;
    q.stopped();
    expect(fn).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
