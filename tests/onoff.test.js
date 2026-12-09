// The hand-made text write for switching groups on and off (experiment, 2026-12-08).
// LUNA's mock doesn't use a WebSocket, so this runs against a stand-in socket that stores text
// values the way LUNA was seen to (check 5): `set <path> "<x>"` keeps x as it is, escapes and all.
import { describe, expect, it } from 'vitest';
import { G } from './helpers.js';

/** model: 'strip' (LUNA as seen), 'cut' (stops at the first quote), 'null' (stores nothing). */
function fakeLuna(model = 'strip') {
  const store = new Map();
  const lines = [];
  class Socket {}
  Socket.prototype.send = function (line) {
    lines.push(line);
    const m = /^set (\S+?)(\?\S*)? (.*)$/s.exec(line);
    let v = m[3];
    if (model === 'null' || !v.startsWith('"')) v = null;
    else if (model === 'cut') v = v.slice(1, v.indexOf('"', 1));
    else v = v.slice(1, -1);
    store.set(m[1], v);
  };
  const socket = new Socket();
  const luna = {
    raw: {
      set: async (path, value) => socket.send(`set ${path}?ua_id=r1 ${JSON.stringify(value)}`),
      get: async (path, opts) => {
        if (!opts?.properties) return { value: store.get(path) };
        const properties = {};
        for (const [k, v] of store) if (k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes('/')) properties[k.slice(path.length + 1)] = v;
        if (!Object.keys(properties).length) throw new Error('no such node');
        return { properties };
      },
    },
    store: { load: async () => undefined },
  };
  const ctx = (c) => `/sessions/s/contexts/${c}/selection_groups`;
  const on = JSON.stringify(['ga', 'gb'], null, 4);
  store.set(ctx('main'), on);
  store.set(ctx('editor'), on);
  store.set('/sessions/s/groups/ga/name', 'Drums');
  const session = { uid: 's', groups: { items: [{ id: 'ga' }, { id: 'gb' }] }, context: { path: '/sessions/s/contexts/main' } };
  const group = { id: 'ga', path: '/sessions/s/groups/ga', name: { value: 'Drums' } };
  return { luna, store, lines, proto: Socket.prototype, session, group, ctx, opts: { socketProto: Socket.prototype, wait: 0 } };
}

describe('hand-made text write', () => {
  it('swaps the placeholder for the text, quotes unescaped, in that one line only', async () => {
    const f = fakeLuna();
    const send = f.proto.send;
    await G.rawTextSet(f.luna, '/sessions/s/groups/ga/name', 'a "b"', f.opts);
    expect(f.lines.at(-1)).toBe('set /sessions/s/groups/ga/name?ua_id=r1 "a "b""');
    expect(f.store.get('/sessions/s/groups/ga/name')).toBe('a "b"');
    expect(f.proto.send).toBe(send);
    // Later sets go out untouched.
    await f.luna.raw.set('/sessions/s/groups/ga/name', 'Drums');
    expect(f.lines.at(-1)).toBe('set /sessions/s/groups/ga/name?ua_id=r1 "Drums"');
  });

  it('fails, and puts send back, when no WebSocket line went out', async () => {
    const f = fakeLuna();
    const send = f.proto.send;
    const luna = { raw: { set: async () => undefined } };
    await expect(G.rawTextSet(luna, '/x', 'y', f.opts)).rejects.toThrow(/didn't send/);
    expect(f.proto.send).toBe(send);
    await expect(G.rawTextSet(luna, '/x', 'y', { socketProto: null })).rejects.toThrow(/no WebSocket/);
  });

  it('refuses line breaks', async () => {
    const f = fakeLuna();
    await expect(G.rawTextSet(f.luna, '/x', 'a\nb', f.opts)).rejects.toThrow(/single-line/);
    expect(f.lines).toEqual([]);
  });
});

describe('step 1: a name with quotes', () => {
  it('passes when LUNA keeps the text as sent, and puts the name back', async () => {
    const f = fakeLuna();
    const r = await G.checkRawFrame(f.luna, f.session, f.group, f.opts);
    expect(r).toMatchObject({ ok: true, model: 'as-sent', sent: 'Drums "q"', stored: 'Drums "q"', restored: 'yes' });
  });

  it('stops when LUNA cuts at the first quote', async () => {
    const f = fakeLuna('cut');
    const r = await G.checkRawFrame(f.luna, f.session, f.group, f.opts);
    expect(r).toMatchObject({ ok: false, model: 'cut', stored: 'Drums ' });
  });
});

describe('steps 2 and 3: the on/off list', () => {
  it('rewrites the list unchanged, main then editor, as JSON text', async () => {
    const f = fakeLuna();
    const r = await G.checkOnOffRewrite(f.luna, f.session, f.opts);
    expect(r.ok).toBe(true);
    expect(f.lines.map((l) => l.split(' ')[1].split('?')[0])).toEqual([f.ctx('main'), f.ctx('editor')]);
    expect(f.store.get(f.ctx('main'))).toBe('["ga","gb"]');
    expect(f.store.get(f.ctx('editor'))).toBe('["ga","gb"]');
  });

  it('switches one group off and on again', async () => {
    const f = fakeLuna();
    const off = await G.checkGroupSwitchText(f.luna, f.session, f.group, f.opts);
    expect(off).toMatchObject({ ok: true, was: 'on', now: 'off' });
    expect(G.parseGroupsOn(f.store.get(f.ctx('main')))).toEqual(['gb']);
    expect(G.parseGroupsOn(f.store.get(f.ctx('editor')))).toEqual(['gb']);
    const on = await G.checkGroupSwitchText(f.luna, f.session, f.group, f.opts);
    expect(on).toMatchObject({ ok: true, was: 'off', now: 'on' });
    expect(G.parseGroupsOn(f.store.get(f.ctx('main')))).toEqual(['ga', 'gb']);
  });

  it("stops after main when main doesn't come back as written, leaving editor alone", async () => {
    const f = fakeLuna('null');
    const r = await G.checkOnOffRewrite(f.luna, f.session, f.opts);
    expect(r).toMatchObject({ ok: false, error: "LUNA's main list didn't come back as written" });
    expect(f.lines).toHaveLength(1);
    expect(G.parseGroupsOn(f.store.get(f.ctx('editor')))).toEqual(['ga', 'gb']);
  });

  it("writes nothing when LUNA's list can't be read", async () => {
    const f = fakeLuna();
    f.store.set(f.ctx('main'), null);
    const r = await G.checkOnOffRewrite(f.luna, f.session, f.opts);
    expect(r.ok).toBe(false);
    expect(f.lines).toEqual([]);
  });
});
