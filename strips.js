// Group strips (spec 8.1), no DOM: the trim, group mute and solo, the group's level, and the LUNA
// check they rest on (verify 7). LUNA carries a touched fader to the rest of a Mix group by itself,
// but with every member touched and written each lands where it's written, in one undo step.
(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const round = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);
  const VIEWS = { gain: 'normalized_value', mute: 'real_value', solo: 'real_value' };

  /** A value straight from LUNA: it doesn't push a client's own writes back (fact 6). */
  async function read(luna, path) {
    const r = await luna.raw.get(path);
    return r !== null && typeof r === 'object' && 'value' in r ? r.value : r;
  }

  /** A group's members as channels, each once, without any LUNA no longer has. */
  const channelsOf = (session, group) => [...new Set(group.members.value ?? [])].map((id) => session.tracks.byId(id) ?? session.buses.byId(id)).filter(Boolean);

  /** Read (and from then on follow) the faders, mutes and solos of these channels. */
  const loadChannels = (chans) => Promise.all(chans.map((ch) => Promise.all([ch.loadStrip(), ch.controls.load()])));

  const taperOf = (c) => c.taper.value ?? Luna.Taper.named('+12');

  const FLOOR = -144; // LUNA's -inf
  const NEAR = 0.02;
  const NO_TRIM = Object.freeze({ db: 0, held: Object.freeze({}) });

  /** A stored trim, whatever was stored: { db, held: { channel id: dB } }. */
  function normalizeTrim(v) {
    const db = typeof v?.db === 'number' && Number.isFinite(v.db) ? Math.min(12, Math.max(FLOOR, v.db)) : 0;
    const held = {};
    for (const [id, x] of Object.entries(v?.held ?? {})) if (typeof x === 'number' && Number.isFinite(x)) held[id] = x;
    return { db, held };
  }

  /**
   * Where each fader goes when the strip moves from `from` to `to` dB. `want` is where the member
   * would be if faders had no ends; it's kept (`held`) while the fader sits at an end, so the
   * balance comes back. A member that was at -inf by itself stays there.
   */
  function trimTargets(members, from, to) {
    return members.map(({ start, min, max, silent }) => {
      if (silent) return { db: min, want: null, limited: false };
      const want = start + (to - from);
      const db = to <= FLOOR ? min : Math.min(max, Math.max(min, want));
      return { db, want: Math.abs(db - want) > 1e-6 || db <= min ? want : null, limited: want > max + 1e-6 };
    });
  }

  /**
   * One trim drag over `chans`, from the strip's `state` ({ db, held }): every fader is touched,
   * `move(db)` writes each at its place for the strip at `db`, `end()` lets go. Moves are sent one
   * round at a time, the newest winning, and the last one always goes out before the release.
   * -> { move, end, limited }; end() -> { state, before, after } (levels by channel id)
   */
  function beginTrim(chans, state = NO_TRIM) {
    const members = chans
      .filter((ch) => typeof ch.gain.real.value === 'number')
      .map((ch) => {
        const real = ch.gain.real.value;
        const { minDb: min, maxDb: max } = taperOf(ch.gain);
        const held = state.held[ch.id];
        // Still at the end of the fader where the last trim left it? Else it was moved since.
        const keeps = held !== undefined && (held > max ? real >= max - NEAR : real <= min + NEAR);
        return { ch, control: ch.gain, real, start: keeps ? held : real, min, max, silent: !keeps && real <= min };
      });
    const from = state.db;
    let at = from;
    let sent = from;
    let busy = false;
    let open = true;
    let error = null;
    let last = Promise.resolve();
    for (const m of members) m.control.begin();
    const send = () => {
      sent = at;
      busy = true;
      const to = trimTargets(members, from, at);
      last = Promise.all(members.map((m, i) => m.control.real.set(to[i].db))).then(
        () => undefined,
        (e) => void (error ??= e),
      );
      last.then(() => {
        busy = false;
        if (open && sent !== at) send();
      });
    };
    return {
      move(db) {
        if (!open) return;
        at = db;
        if (!busy && sent !== at) send();
      },
      /** Channels that can't go as high as the strip asks. */
      get limited() {
        const to = trimTargets(members, from, at);
        return members.filter((_, i) => to[i].limited).map((m) => m.ch);
      },
      async end() {
        if (!open) return null;
        open = false;
        if (sent !== at) send();
        // LUNA takes messages in order, so the release can follow the last write at once.
        for (const m of members) m.control.end();
        await last;
        if (error) throw error;
        const to = trimTargets(members, from, at);
        const out = { state: { db: at, held: {} }, before: {}, after: {} };
        members.forEach((m, i) => {
          if (to[i].want !== null) out.state.held[m.ch.id] = to[i].want;
          out.before[m.ch.id] = m.real;
          out.after[m.ch.id] = to[i].db;
        });
        return out;
      },
    };
  }

  // ---- Undo. LUNA undoes the faders but knows nothing of the strip, so each trim is remembered with
  // the levels around it, and the strip goes back (or forward) when the faders are found there.

  const createLog = () => ({ list: [], at: 0 });
  function logTrim(log, from, { state, before, after }) {
    if (!Object.keys(after).some((id) => Math.abs(after[id] - before[id]) > NEAR)) return;
    log.list = [...log.list.slice(0, log.at), { from, to: state, before, after }].slice(-100);
    log.at = log.list.length;
  }
  /** The strip's state after an undo or redo in LUNA, or null when nothing of the kind happened. */
  function followUndo(log, chans) {
    const now = new Map(chans.map((ch) => [ch.id, ch.gain.real.value]));
    const matches = (levels) => {
      const ids = Object.keys(levels).filter((id) => now.has(id));
      return ids.length > 0 && ids.every((id) => Math.abs(now.get(id) - levels[id]) <= NEAR);
    };
    const here = (p) => (p > 0 && matches(log.list[p - 1].after)) || (p < log.list.length && matches(log.list[p].before));
    if (!log.list.length || here(log.at)) return null;
    for (let d = 1; d <= log.list.length; d++) {
      for (const p of [log.at - d, log.at + d]) {
        if (p < 0 || p > log.list.length || !here(p)) continue;
        log.at = p;
        return p > 0 ? log.list[p - 1].to : log.list[0].from;
      }
    }
    return null;
  }

  // ---- Stored with the session, next to the group's color (view state, not an undo step).

  async function viewContext(session) {
    const ctx = session.storage.context(GMGroups.VIEW_CONTEXT);
    await session.storage.load().catch(() => undefined);
    if ((session.storage.contexts.value ?? []).includes(GMGroups.VIEW_CONTEXT)) await ctx.load().catch(() => undefined);
    return ctx;
  }
  async function loadTrims(session) {
    const ctx = await viewContext(session);
    const out = {};
    for (const uid of ctx.records.value ?? []) {
      const v = ctx.value(uid, 'trim').value;
      if (v && typeof v === 'object') out[uid] = normalizeTrim(v);
    }
    return out;
  }
  async function saveTrim(session, uid, state) {
    const ctx = await viewContext(session);
    if (ctx.value(uid, 'trim').value === undefined) await ctx.add(uid, 'trim', state);
    else await ctx.set(uid, 'trim', state);
  }

  const switchOf = (ch, kind) => (kind === 'solo' ? ch.controls.byId('solo') : ch.mute);

  /** -> 'on' | 'off' | 'mixed' | 'none' (no member has the switch) */
  function switchState(chans, kind) {
    const list = chans.map((ch) => switchOf(ch, kind)).filter((c) => c && c.real.value !== undefined);
    if (!list.length) return 'none';
    const on = list.filter((c) => c.on).length;
    return on === 0 ? 'off' : on === list.length ? 'on' : 'mixed';
  }

  /** Mute or solo every member (mixed counts as off), in one undo step. -> what it set */
  async function toggleSwitch(session, chans, kind) {
    const list = chans.map((ch) => switchOf(ch, kind)).filter(Boolean);
    if (!list.length) return null;
    const to = switchState(chans, kind) !== 'on';
    const name = `${to ? '' : 'Un'}${kind} group`;
    await session.transaction(name[0].toUpperCase() + name.slice(1), async () => {
      list.forEach((c) => c.begin());
      try {
        await Promise.all(list.map((c) => c.real.set(to)));
      } finally {
        list.forEach((c) => c.end());
      }
    });
    return to;
  }

  /**
   * The loudest member's level, 0..1 as LUNA meters it. Not a sum: the SDK doesn't say how that
   * scale maps to dB.
   */
  const groupLevel = (chans) => chans.reduce((m, ch) => Math.max(m, ch.meter.max), 0);
  const groupClips = (chans) => chans.some((ch) => (ch.meter.clip.value ?? []).some(Boolean));

  /**
   * Verify 7. On up to four members of `group`, 1 dB down and the mutes flipped, each put back
   * with undo before the next:
   *   oneFader        touch and move only the first member: do the others follow?
   *   allFaders       touch all, move all in two steps, let go: does anything move twice?
   *   allInOneStep    the same inside one transaction
   *   unevenFaders    all down 1 dB, then the first holds while the rest go on to -2 dB: what a
   *                   member at the top of its fader does. Are they where they were written?
   *   allMutes, allMutesInOneStep, allSolosInOneStep
   * Undo is sent at most as often as LUNA recorded a step during that test, so it can't reach the
   * user's own edits. What undo leaves is written back without a touch (no group move, no undo
   * step, fact 85), and the checks stop there.
   */
  async function checkGroupFaders(luna, session, group, { wait = 400, timeoutMs = 8000 } = {}) {
    await session.transport.load?.().catch(() => undefined);
    if (session.transport.playing.value === true) throw new Error('Stop playback first.');
    const all = (group.members.value ?? []).map((id) => session.tracks.byId(id) ?? session.buses.byId(id)).filter(Boolean);
    await loadChannels(all);
    const busy = all.filter((ch) => ['write', 'touch', 'latch'].includes(ch.automationMode.value));
    if (busy.length) throw new Error(`Set automation to Read or Off first on ${busy.map((ch) => ch.name.value).join(', ')}.`);
    const chans = all.filter((ch) => typeof ch.gain.real.value === 'number' && ch.gain.real.value > -60).slice(0, 4);
    if (chans.length < 2) throw new Error('Pick a group with at least two members whose faders are above -60 dB.');

    const names = chans.map((ch) => ch.name.value ?? ch.id);
    const control = (ch, kind) => (kind === 'gain' ? ch.gain : switchOf(ch, kind));
    const snap = async (kind) => Promise.all(chans.map((ch) => read(luna, `${control(ch, kind).path}/real_value`)));
    const same = (a, b) => a.every((v, i) => (typeof v === 'number' ? Math.abs(v - b[i]) < 0.02 : v === b[i]));

    async function run(kind, act) {
      const before = await snap(kind);
      const raw = await Promise.all(chans.map((ch) => read(luna, `${control(ch, kind).path}/${VIEWS[kind]}`)));
      const uids = [];
      // LUNA's own messages, not session.undoUid: the SDK merges quick changes into one, and
      // several steps then count as one.
      const undoPath = `/sessions/${session.uid}/undo_uid`;
      const start = await read(luna, undoPath);
      const off = luna.raw.subscribe(
        `/sessions/${session.uid}`,
        (e) => {
          if (e?.path !== undoPath) return;
          const u = e.data !== null && typeof e.data === 'object' ? e.data.value : e.data;
          if (u && u !== start && !uids.includes(u)) uids.push(u);
        },
        { recursive: true },
      );
      let error = null;
      const work = act(before).catch((e) => (error = e?.message ?? String(e)));
      const hung = await Promise.race([work.then(() => false), sleep(timeoutMs).then(() => true)]);
      await sleep(wait); // LUNA records the undo step about 100 ms after the touch ends (fact 251)
      off();
      // Nothing more is sent into a transaction that never closed.
      if (hung) return { hung: true, restored: false, note: 'LUNA didn\'t answer. Close this session without saving.' };
      const after = await snap(kind);
      let undos = 0;
      let now = after;
      while (undos < uids.length && !same(now, before)) {
        await session.undo();
        undos++;
        await sleep(wait);
        now = await snap(kind);
      }
      const undone = same(now, before);
      if (!undone) {
        for (const [i, ch] of chans.entries()) await luna.raw.set(`${control(ch, kind).path}/${VIEWS[kind]}`, raw[i]).catch(() => undefined);
        await sleep(wait);
        now = await snap(kind);
      }
      const members = {};
      names.forEach((n, i) => {
        const key = n in members ? `${n} (${i + 1})` : n;
        members[key] = kind === 'gain' ? { from: round(before[i]), to: round(after[i]), moved: round(after[i] - before[i]) } : { from: before[i], to: after[i] };
      });
      return { ...(error ? { error } : {}), members, undoSteps: uids.length, undosToRestore: undone ? undos : 'undo did not restore it', restored: same(now, before) };
    }

    const together = async (controls, write) => {
      controls.forEach((c) => c.begin());
      try {
        await write();
      } finally {
        controls.forEach((c) => c.end());
      }
      await luna.settled?.();
    };
    const gains = chans.map((ch) => ch.gain);
    const mutes = chans.map((ch) => ch.mute);
    const drag = (from) =>
      together(gains, async () => {
        for (const step of [0.5, 1]) {
          await Promise.all(gains.map((c, i) => c.real.set(from[i] - step)));
          await sleep(30);
        }
      });
    const uneven = (from) =>
      together(gains, async () => {
        await Promise.all(gains.map((c, i) => c.real.set(from[i] - 1)));
        await sleep(30);
        await Promise.all(gains.map((c, i) => c.real.set(from[i] - (i ? 2 : 1))));
      });
    const flip = (list) => (from) => {
      const to = !from.every(Boolean);
      return together(list, () => Promise.all(list.map((c) => c.real.set(to))));
    };
    const solos = chans.map((ch) => switchOf(ch, 'solo'));
    const steps = [
      ['oneFader', 'gain', (from) => together([gains[0]], () => gains[0].real.set(from[0] - 1))],
      ['allFaders', 'gain', drag],
      ['allInOneStep', 'gain', (from) => session.transaction('Group trim check', () => drag(from))],
      ['unevenFaders', 'gain', uneven],
      ['allMutes', 'mute', flip(mutes)],
      ['allMutesInOneStep', 'mute', (from) => session.transaction('Group mute check', () => flip(mutes)(from))],
      ...(solos.every(Boolean) ? [['allSolosInOneStep', 'solo', (from) => session.transaction('Group solo check', () => flip(solos)(from))]] : []),
    ];
    const tests = {};
    let restored = true;
    for (const [key, kind, act] of steps) {
      tests[key] = await run(kind, act);
      if (!tests[key].restored) {
        restored = false;
        break;
      }
    }
    return {
      group: group.name.value,
      links: [...(group.attributes.value ?? [])],
      soloMode: session.soloMode.value,
      selectionGrouping: session.context.selectionGrouping.value,
      tests,
      restored,
      note: restored ? 'Every fader and mute is back where it was. Copy this and paste it back.' : 'Stopped: something did not go back. Check the faders and mutes of this group, then paste this back.',
    };
  }

  globalThis.GMStrips = { channelsOf, loadChannels, FLOOR, NO_TRIM, normalizeTrim, trimTargets, beginTrim, createLog, logTrim, followUndo, loadTrims, saveTrim, switchState, toggleSwitch, groupLevel, groupClips, checkGroupFaders };
})();
