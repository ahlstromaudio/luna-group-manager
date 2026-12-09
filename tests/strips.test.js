import { describe, expect, it } from 'vitest';
import { G, T, byName, groupNamed, mixSession } from './helpers.js';

const quick = { wait: 150 };
const levels = (engine, session, g) => g.members.value.map((id) => {
  const ch = session.tracks.byId(id) ?? session.buses.byId(id);
  return [engine.value(ch.gain.path, 'real_value'), engine.value(ch.mute.path, 'real_value')];
});

describe('the group fader check (verify 7)', () => {
  it('moves members, reports the undo steps, and puts everything back', async () => {
    const { engine, luna, session } = await mixSession();
    const g = groupNamed(session, 'Drums');
    const before = levels(engine, session, g);
    const r = await T.checkGroupFaders(luna, session, g, quick);
    expect(Object.keys(r.tests)).toEqual(['oneFader', 'allFaders', 'allInOneStep', 'unevenFaders', 'allMutes', 'allMutesInOneStep', 'allSolosInOneStep']);
    expect(Object.values(r.tests.allFaders.members).every((m) => m.moved === -1)).toBe(true);
    expect(Object.values(r.tests.oneFader.members).map((m) => m.moved).filter((d) => d !== 0)).toEqual([-1]);
    expect(Object.values(r.tests.unevenFaders.members).map((m) => m.moved)).toEqual([-1, -2, -2]);
    // The mock records a step per touched control, and none for a transaction (LUNA may differ).
    expect([r.tests.oneFader.undoSteps, r.tests.oneFader.undosToRestore]).toEqual([1, 1]);
    expect([r.tests.allFaders.undoSteps, r.tests.allFaders.undosToRestore]).toEqual([3, 3]);
    expect([r.tests.allMutes.undoSteps, r.tests.allMutes.undosToRestore]).toEqual([3, 3]);
    expect(r.restored).toBe(true);
    expect(levels(engine, session, g)).toEqual(before);
    const on = engine.touches.filter((t) => t.endsWith(':on')).length;
    expect(engine.touches.length).toBe(on * 2);
  });

  it('never undoes an edit made before it', async () => {
    const { engine, luna, session } = await mixSession();
    const other = byName(session, 'Bass DI') ?? session.tracks.items.find((t) => !groupNamed(session, 'Drums').members.value.includes(t.id));
    await other.loadStrip();
    await other.gain.real.set(-7);
    await new Promise((r) => setTimeout(r, 200));
    await T.checkGroupFaders(luna, session, groupNamed(session, 'Drums'), quick);
    expect(engine.value(other.gain.path, 'real_value')).toBeCloseTo(-7, 2);
  });

  it('refuses an empty group', async () => {
    const { luna, session } = await mixSession();
    await expect(T.checkGroupFaders(luna, session, groupNamed(session, 'Empty'), quick)).rejects.toThrow('at least two');
  });

  it('refuses during automation writing and changes nothing', async () => {
    const { engine, luna, session } = await mixSession();
    const g = groupNamed(session, 'Drums');
    const ch = session.tracks.byId(g.members.value[0]) ?? session.buses.byId(g.members.value[0]);
    engine.setValue(ch.path, 'automation_mode', 'touch');
    await engine.settled();
    await expect(T.checkGroupFaders(luna, session, g, quick)).rejects.toThrow('automation');
    expect(engine.touches).toEqual([]);
  });
});

async function drums() {
  const ctx = await mixSession();
  const chans = T.channelsOf(ctx.session, groupNamed(ctx.session, 'Drums'));
  await T.loadChannels(chans);
  const db = () => chans.map((ch) => Math.round(ctx.engine.value(ch.gain.path, 'real_value') * 100) / 100);
  const setDb = async (list) => {
    for (const [i, v] of list.entries()) await chans[i].gain.real.set(v);
    await ctx.engine.settled();
    ctx.engine.touches.length = 0;
  };
  return { ...ctx, chans, db, setDb };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function trimTo(chans, state, db) {
  const t = T.beginTrim(chans, state);
  t.move(db);
  return t.end();
}

describe('group trim', () => {
  it('keeps the balance, with one touch per fader for the whole drag', async () => {
    const { engine, chans, db, setDb } = await drums();
    await setDb([-3, -10, -6]);
    const t = T.beginTrim(chans);
    for (const o of [-0.5, -1, -1.5, -2]) t.move(o);
    const r = await t.end();
    await wait(30);
    expect(db()).toEqual([-5, -12, -8]);
    expect(r.state).toEqual({ db: -2, held: {} });
    expect(engine.touches.map((x) => x.split(':').pop())).toEqual(['on', 'on', 'on', 'off', 'off', 'off']);
  });

  it('goes on from where the strip stands, over a member moved by hand in between', async () => {
    const { chans, db, setDb } = await drums();
    await setDb([-3, -10, -6]);
    const { state } = await trimTo(chans, T.NO_TRIM, -2);
    await chans[1].gain.real.set(-9); // was -12
    const r = await trimTo(chans, state, 0);
    await wait(30);
    expect(db()).toEqual([-3, -7, -6]);
    expect(r.state.db).toBe(0);
  });

  it('a member at the top keeps its place in the balance into the next drag', async () => {
    const { chans, db, setDb } = await drums();
    await setDb([11, 0, -6]);
    const t = T.beginTrim(chans);
    t.move(3);
    expect(t.limited.map((ch) => ch.id)).toEqual([chans[0].id]);
    const { state } = await t.end();
    await wait(30);
    expect(db()).toEqual([12, 3, -3]);
    expect(state.held).toEqual({ [chans[0].id]: 14 });
    const r = await trimTo(chans, state, 0);
    await wait(30);
    expect(db()).toEqual([11, 0, -6]);
    expect(r.state).toEqual({ db: 0, held: {} });
  });

  it('forgets that place when the member was moved away from the top', async () => {
    const { chans, db, setDb } = await drums();
    await setDb([11, 0, -6]);
    const { state } = await trimTo(chans, T.NO_TRIM, 3);
    await chans[0].gain.real.set(5);
    await trimTo(chans, state, 0);
    await wait(30);
    expect(db()).toEqual([2, 0, -6]);
  });

  it('pulled to -inf and back, everything returns, and a member at -inf by itself stays there', async () => {
    const { chans, db, setDb } = await drums();
    await setDb([6, -20, -144]);
    const { state } = await trimTo(chans, T.NO_TRIM, T.FLOOR);
    await wait(30);
    expect(db()).toEqual([-144, -144, -144]);
    await trimTo(chans, state, 0);
    await wait(30);
    expect(db()).toEqual([6, -20, -144]);
  });

  it('a press without a move writes nothing, and nothing follows the release', async () => {
    const { engine, chans, db } = await drums();
    const before = db();
    const t = T.beginTrim(chans);
    await t.end();
    t.move(-5);
    expect(await t.end()).toBe(null);
    await wait(30);
    expect(db()).toEqual(before);
    expect(engine.touches.length).toBe(6);
  });

  it('follows undo and redo in LUNA, also past a fader moved by hand', async () => {
    const { chans } = await drums();
    const log = T.createLog();
    const a = await trimTo(chans, T.NO_TRIM, -2);
    T.logTrim(log, T.NO_TRIM, a);
    const b = await trimTo(chans, a.state, -5);
    T.logTrim(log, a.state, b);
    const put = async (levels) => {
      for (const ch of chans) await ch.gain.real.set(levels[ch.id]);
    };
    expect(T.followUndo(log, chans)).toBe(null);
    await chans[0].gain.real.set(-1);
    expect(T.followUndo(log, chans)).toBe(null);
    await put(b.before);
    expect(T.followUndo(log, chans)).toEqual(a.state);
    await put(a.before);
    expect(T.followUndo(log, chans)).toEqual(T.NO_TRIM);
    await put(b.after); // redo twice
    expect(T.followUndo(log, chans)).toEqual(b.state);
  });

  it('is stored with the session next to the color', async () => {
    const { session } = await drums();
    const g = groupNamed(session, 'Drums');
    await G.setColor(session, g.id, 0xff112233);
    await T.saveTrim(session, g.id, { db: -2.5, held: { x: 14 } });
    await T.saveTrim(session, g.id, { db: -3, held: {} });
    expect((await T.loadTrims(session))[g.id]).toEqual({ db: -3, held: {} });
    expect((await G.loadColors(session))[g.id]).toBe(0xff112233);
    expect(T.normalizeTrim({ db: 'x', held: { a: null } })).toEqual({ db: 0, held: {} });
  });
});

describe('group mute and solo', () => {
  it.each(['mute', 'solo'])('%s: mixed turns all on, then all off, one transaction each', async (kind) => {
    const { engine, session, chans } = await drums();
    expect(T.switchState(chans, kind)).toBe('off');
    await (kind === 'mute' ? chans[0].mute : chans[0].controls.get('solo')).real.set(true);
    expect(T.switchState(chans, kind)).toBe('mixed');
    engine.transactions.length = 0;
    expect(await T.toggleSwitch(session, chans, kind)).toBe(true);
    await engine.settled();
    expect(T.switchState(chans, kind)).toBe('on');
    expect(await T.toggleSwitch(session, chans, kind)).toBe(false);
    await engine.settled();
    expect(T.switchState(chans, kind)).toBe('off');
    expect(engine.transactions.filter((t) => t === 'commit').length).toBe(2);
  });

  it('an empty group has no switches', async () => {
    const { session } = await mixSession();
    expect(T.switchState([], 'mute')).toBe('none');
    expect(await T.toggleSwitch(session, [], 'mute')).toBe(null);
  });
});

it('the group level is the loudest member', async () => {
  const { engine, chans } = await drums();
  const offs = chans.map((ch) => ch.meter.onChange(() => {}));
  engine.setValue(chans[1].meter.path, 'level', [0.4, 0.7]);
  engine.setValue(chans[2].meter.path, 'clip', [1]);
  await engine.settled();
  await new Promise((r) => setTimeout(r, 30));
  expect(T.groupLevel(chans)).toBe(0.7);
  expect(T.groupClips(chans)).toBe(true);
  offs.forEach((off) => off());
});
