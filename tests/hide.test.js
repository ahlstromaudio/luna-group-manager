import { describe, it, expect } from 'vitest';
import { Luna, G, mixSession } from './helpers.js';

describe('hide group and solo focus', () => {
  it('hides the members of a group', async () => {
    const { session } = await mixSession();
    expect(G.hideTargets(session, 'gdrums').sort()).toEqual(['kick', 'oh', 'snare']);
  });

  it('solo focus keeps the members and the folders above them', async () => {
    const { session } = await mixSession();
    const tree = Luna.folderTree(session);
    const hidden = new Set(G.focusTargets(session, 'gdrums', tree));
    for (const id of ['kick', 'snare', 'oh']) expect(hidden.has(id)).toBe(false);
    for (const id of ['kick', 'snare', 'oh']) {
      let p = tree.row(id).parentId;
      while (p) {
        expect(hidden.has(p)).toBe(false);
        p = tree.row(p).parentId;
      }
    }
    expect(hidden.has('lead')).toBe(true);
    expect(hidden.has('bass')).toBe(true);
  });

  it('reads the hidden list in the shapes LUNA might use', () => {
    expect(G.parseHidden(undefined)).toEqual([]);
    expect(G.parseHidden('[]')).toEqual([]);
    expect(G.parseHidden('[\n  "a",\n  "b"\n]')).toEqual(['a', 'b']);
    expect(G.parseHidden('{"x":1}')).toBe(null);
  });
});

describe('LUNA hidden-track list', () => {
  const Z = '00000000000000000000000000000000';

  it('keeps LUNA\'s zeros entry first and its order', () => {
    expect(G.hiddenList([Z, 'b', 'a'], ['a', 'b', 'c'])).toEqual([Z, 'b', 'a', 'c']);
    expect(G.hiddenList([Z, 'b', 'a'], [])).toEqual([Z]);
    expect(G.hiddenList([], ['a'])).toEqual(['a']);
    expect(G.hiddenList(['a'], ['a', 'b'])).toEqual([Z, 'a', 'b']);
  });

  it('reads the list as LUNA pushes it (a real list) and as text', () => {
    expect(G.parseHidden([Z, 'a'])).toEqual([Z, 'a']);
    expect(G.parseHidden('[]')).toEqual([]);
  });

  it('writes a plain list to the main context only', async () => {
    const { session, luna, engine } = await mixSession();
    engine.setValue(`/sessions/${session.uid}/contexts/main`, 'hidden_tracks', '[]');
    const r = await G.writeHidden(luna, session, ['kick', 'snare'], { wait: 0 });
    const sets = engine.requests.filter((q) => String(q.path ?? '').includes('hidden_tracks'));
    expect(sets.every((q) => !String(q.path).includes('/editor/'))).toBe(true);
    expect(r.sent).toEqual(['kick', 'snare']);
    expect(r.ok).toBe(true);
    expect(G.parseHidden(engine.value(`/sessions/${session.uid}/contexts/main`, 'hidden_tracks'))).toEqual(['kick', 'snare']);
  });
});

describe('following LUNA\'s hidden list', () => {
  it('hears a push of the main context\'s hidden_tracks', async () => {
    const { session, luna } = await mixSession();
    const heard = [];
    let handler;
    const fake = { raw: { subscribe: (path, fn) => ((handler = fn), () => {}) } };
    const off = G.watchHidden(fake, session, (l) => heard.push(l));
    handler({ path: `/sessions/${session.uid}/contexts/main/hidden_tracks`, data: ['0000', 'kick'] });
    handler({ path: `/sessions/${session.uid}/contexts/editor/hidden_tracks`, data: ['x'] });
    handler({ path: `/sessions/${session.uid}/device_sample`, data: {} });
    expect(heard).toEqual([['0000', 'kick']]);
    expect(typeof off).toBe('function');
    expect(luna).toBeTruthy();
  });
});
