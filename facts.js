// Group Manager: track facts. No DOM, so tests run it against Luna.MockEngine.
//
// Every row of the grid (a track or a bus) resolves to a set of facts that groups from folders
// and smart groups match on: category, subtype, folder path, name, color, LUNA's label, and
// where the category came from (`factsSource`).
//
// The category ids are Auto Sort's (drums, perc, bass, guitars, keys, synths, strings, vocals,
// fx) so the two Add Ons agree, but none of Auto Sort's code is imported: each installs and
// works on its own. When Auto Sort's per-track data is in the session, it wins.

(() => {
  const CATEGORY_IDS = ['drums', 'perc', 'bass', 'guitars', 'keys', 'synths', 'strings', 'vocals', 'fx'];
  const CATEGORY_LABELS = { drums: 'Drums', perc: 'Perc', bass: 'Bass', guitars: 'Guitars', keys: 'Keys', synths: 'Synths', strings: 'Strings', vocals: 'Vocals', fx: 'FX' };

  // LUNA's instrument detection labels (measured in LUNA 3.1.2 by Auto Sort, 2026-12-02), lower
  // case. `null`: LUNA had no useful answer, so the name decides.
  const INSTRUMENT_MAP = {
    bass: 'bass',
    drums: 'drums',
    'acoustic guitar': 'guitars',
    'electric guitar': 'guitars',
    guitar: 'guitars',
    organ: 'keys',
    'acoustic piano': 'keys',
    'electric piano': 'keys',
    keys: 'keys',
    strings: 'strings',
    synths: 'synths',
    vocal: 'vocals',
    misc: null,
    undefined: null,
  };

  // Name keywords per category, checked in order, first match wins. Patterns run on a
  // normalized name (camelCase and digits split, punctuation to spaces, lower case).
  const NAME_RULES = [
    ['drums', /\b(kick|kik|bd|snare|snr|sn|hi ?hats?|hh|hat|toms?|floor ?tom|rack ?tom|ft|oh|overheads?|ohs|rooms?|cymbals?|ride|crash|drums?|kit|clap|rim|trash|break)\b/],
    ['perc', /\b(perc(ussion)?|shakers?|tamb(ourine)?|congas?|bongos?|cowbell|claves?|triangle|cabasa|timbales?|guiro|woodblock|djembe|cajon)\b/],
    ['bass', /\b(bass|bs|sub|808|upright)\b/],
    ['guitars', /\b(gtrs?|guitars?|ac gtr|egtr|agtr|strat|tele|les ?paul|nylon|banjo|mandolin|uke|ukulele|pedal ?steel)\b/],
    ['keys', /\b(keys?|piano|pno|pn|rhodes|wurli(tzer)?|organ|b3|hammond|epiano|ep|clav|celeste|harpsichord|mellotron)\b/],
    ['synths', /\b(synths?|syn|pads?|arps?|arpeggio|plucks?|saw|juno|prophet|moog|poly)\b/],
    ['strings', /\b(strings?|str|violins?|vln|viola|cello|vc|orch|orchestra|brass|horns?|trumpets?|tpt|trombones?|tbn|sax|saxophone|flutes?|clarinet|woodwinds?|harp)\b/],
    ['vocals', /\b(vox|vocals?|voc|vx|lv|lead vocal|bgvs?|bvs?|backing|background|harm(ony|onies|s)?|adlibs?|ad libs?|dbl|double|doubles|choir|talkbox|vocoder|oohs?|aahs?)\b/],
    ['fx', /\b(fx|sfx|risers?|impacts?|sweeps?|downlifters?|uplifters?|whoosh|reverse|noise|atmos|atmosphere|ambience|foley|vinyl)\b/],
  ];

  // Subtypes, from the name. Order matters: the first match wins ("Lead Vox Dbl" is a Double).
  const SUBTYPE_RULES = [
    ['BGVs', /\b(bgvs?|bvs?|bg|backing|background|bkg|oohs?|aahs?)\b/],
    ['Harmonies', /\bharm/],
    ['Adlibs', /\bad ?libs?\b/],
    ['Doubles', /\b(dbl|dbls|doubles?|dubs?)\b/],
    ['Lead', /\b(lead|ld|lv|main)\b/],
    ['Kick', /\b(kicks?|kik|bd)\b/],
    ['Snare', /\b(snares?|snr|sn)\b/],
    ['Toms', /\b(toms?|ft|floor ?tom|rack ?tom)\b/],
    ['OH', /\b(oh|ohs|overheads?|cymbals?|ride|crash)\b/],
    ['Rooms', /\brooms?\b/],
    ['Hats', /\b(hats?|hh|hi ?hats?)\b/],
    ['Acoustic', /\b(acoustic|ac|agtr|nylon)\b/],
    ['Electric', /\b(electric|elec|egtr|amp)\b/],
  ];

  const AUTO_SORT_CONTEXT = 'com.ahlstromaudio.auto_sort';
  const AUTO_SORT_TRACKS = 'com.ahlstromaudio.auto_sort.tracks';
  const AUTO_SORT_FIELDS = ['category', 'subtype', 'categorySource', 'lunaLabel', 'dest', 'sortedAt'];
  const AUTO_SORT_RUN_FIELDS = ['schema', 'at', 'preset', 'trackIds', 'createdFolders'];

  /** "KickIn_02" -> "kick in 02" */
  function normalizeName(name) {
    return String(name ?? '')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/([A-Za-z])(\d)/g, '$1 $2')
      .replace(/(\d)([A-Za-z])/g, '$1 $2')
      .replace(/[^A-Za-z0-9]+/g, ' ')
      .trim()
      .toLowerCase();
  }

  /**
   * Does the name contain the keyword at the start of a word? "harm" finds "Harmony 2", "bgv"
   * finds "BGVs", "harm" does not find "Charm". Keywords of 4+ letters also match with spaces
   * ignored, so "adlib" finds "Ad Lib".
   */
  function nameHasKeyword(name, keyword) {
    const n = normalizeName(name);
    const k = normalizeName(keyword);
    if (!n || !k) return false;
    const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${esc}`).test(n)) return true;
    const compact = k.replace(/ /g, '');
    if (compact.length < 4) return false;
    for (let i = 0; i < n.length; i++) {
      if ((i === 0 || n[i - 1] === ' ') && n.slice(i).replace(/ /g, '').startsWith(compact)) return true;
    }
    return false;
  }

  function categoryFromName(name) {
    const n = normalizeName(name);
    if (!n) return null;
    for (const [id, re] of NAME_RULES) if (re.test(n)) return id;
    return null;
  }

  function subtypeFromName(name) {
    const n = normalizeName(name);
    if (!n) return null;
    for (const [id, re] of SUBTYPE_RULES) if (re.test(n)) return id;
    return null;
  }

  /** LUNA's label -> category id, or null. */
  function categoryFromLabel(label) {
    const k = typeof label === 'string' ? label.trim().toLowerCase() : '';
    if (!k || !Object.prototype.hasOwnProperty.call(INSTRUMENT_MAP, k)) return null;
    return INSTRUMENT_MAP[k];
  }

  /** ARGB int -> unsigned, so equal colors compare equal. */
  const colorKey = (c) => (typeof c === 'number' ? c >>> 0 : null);

  /** ARGB int -> "#rrggbb". */
  function hex(color) {
    if (typeof color !== 'number') return '';
    return '#' + ((color >>> 0) & 0xffffff).toString(16).padStart(6, '0');
  }

  /** "Vocals/BGVs" for a channel inside BGVs inside Vocals; '' at the root. Folder names come from the tree's channels. */
  function folderPath(tree, id) {
    const names = [];
    const seen = new Set();
    let row = tree.row(id);
    let parent = row?.parentId ?? null;
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      const p = tree.row(parent);
      if (!p) break;
      names.unshift(p.channel.name.value ?? '');
      parent = p.parentId;
    }
    return names.join('/');
  }

  /** The path of a folder itself, its own name included ("Vocals/BGVs"). */
  function ownPath(tree, id) {
    const row = tree.row(id);
    if (!row) return '';
    const above = folderPath(tree, id);
    const name = row.channel.name.value ?? '';
    return above ? `${above}/${name}` : name;
  }

  // ---- Auto Sort's data (optional) -------------------------------------------------------------

  /**
   * Read Auto Sort's per-track data and last run from the session, read-only.
   *
   * - `found`: the `lastRun` record says `schema: 1`.
   * - `categories`: no `lastRun` record yet, but per-track `category` fields are there (what
   *   Auto Sort 0.5 itself writes as of 2026-12-03). Used, with nothing else assumed.
   * - `unsupported`: `lastRun.schema` is something other than 1. Ignored entirely.
   * - `none`: neither context is in the session.
   *
   * -> { status, schema, lastRun, tracks: { [uid]: { category, subtype, categorySource, lunaLabel, dest, sortedAt } } }
   */
  async function readAutoSort(session) {
    const empty = { status: 'none', schema: null, lastRun: null, tracks: {} };
    let names;
    try {
      await session.storage.load();
      names = session.storage.contexts.value ?? [];
    } catch {
      return empty;
    }
    const hasRun = names.includes(AUTO_SORT_CONTEXT);
    const hasTracks = names.includes(AUTO_SORT_TRACKS);
    if (!hasRun && !hasTracks) return empty;

    let lastRun = null;
    if (hasRun) {
      const ctx = session.storage.context(AUTO_SORT_CONTEXT);
      await ctx.load().catch(() => undefined);
      if ((ctx.records.value ?? []).includes('lastRun')) {
        lastRun = {};
        for (const f of AUTO_SORT_RUN_FIELDS) {
          const v = ctx.value('lastRun', f).value;
          if (v !== undefined) lastRun[f] = v;
        }
      }
    }
    if (lastRun && lastRun.schema !== undefined && lastRun.schema !== 1) {
      return { status: 'unsupported', schema: lastRun.schema ?? null, lastRun: null, tracks: {} };
    }

    const tracks = {};
    if (hasTracks) {
      const ctx = session.storage.context(AUTO_SORT_TRACKS);
      await ctx.load().catch(() => undefined);
      for (const uid of ctx.records.value ?? []) {
        const rec = {};
        for (const f of AUTO_SORT_FIELDS) {
          const v = ctx.value(uid, f).value;
          if (v !== undefined && v !== null) rec[f] = v;
        }
        if (rec.category && !CATEGORY_IDS.includes(rec.category)) delete rec.category;
        if (Object.keys(rec).length) tracks[uid] = rec;
      }
    }
    if (lastRun?.schema === 1) return { status: 'found', schema: 1, lastRun, tracks };
    if (Object.keys(tracks).length) return { status: 'categories', schema: null, lastRun: null, tracks };
    return empty;
  }

  /** The Settings line for a readAutoSort() result. */
  function autoSortStatusText(data) {
    switch (data?.status) {
      case 'found':
        return 'Auto Sort data: found (schema 1)';
      case 'categories':
        return 'Auto Sort data: found (categories only, no last-run record)';
      case 'unsupported':
        return `Auto Sort data: unsupported version (schema ${data.schema})`;
      default:
        return 'Auto Sort data: not found';
    }
  }

  /**
   * Follow Auto Sort's last run: `onRun(trackIds | null)` when `lastRun.at` changes, and when
   * Auto Sort's contexts first appear in the session. Never writes. -> unsubscribe
   */
  function watchAutoSort(session, onRun) {
    const offs = [];
    let atOff = null;
    let lastAt;
    const ctx = session.storage.context(AUTO_SORT_CONTEXT);
    const follow = async () => {
      if (atOff || !(session.storage.contexts.value ?? []).includes(AUTO_SORT_CONTEXT)) return;
      await ctx.load().catch(() => undefined);
      const at = ctx.value('lastRun', 'at');
      lastAt = at.value;
      atOff = at.onChange(() => {
        if (at.value === lastAt) return;
        lastAt = at.value;
        const ids = ctx.value('lastRun', 'trackIds').value;
        onRun(Array.isArray(ids) ? ids : null);
      });
    };
    let known = (session.storage.contexts.value ?? []).filter((n) => n === AUTO_SORT_CONTEXT || n === AUTO_SORT_TRACKS).join();
    offs.push(
      session.storage.contexts.onChange(() => {
        const now = (session.storage.contexts.value ?? []).filter((n) => n === AUTO_SORT_CONTEXT || n === AUTO_SORT_TRACKS).join();
        if (now !== known) {
          known = now;
          onRun(null);
        }
        follow();
      }),
    );
    follow();
    return () => {
      for (const off of offs) off();
      atOff?.();
    };
  }

  // ---- Facts --------------------------------------------------------------------------------------

  /**
   * Facts for one channel (track or bus).
   * `autoSort` is a readAutoSort() result (its `tracks` are used only when status is found or categories).
   */
  function channelFacts(channel, { tree, autoSort } = {}) {
    const name = channel.name?.value ?? '';
    const lunaLabel = channel.instrumentDetermined?.value ?? null;
    const usable = autoSort && (autoSort.status === 'found' || autoSort.status === 'categories');
    const as = usable ? autoSort.tracks[channel.id] : undefined;

    let category = null;
    let factsSource = null;
    if (as?.category) {
      category = as.category;
      factsSource = 'autosort';
    } else if (categoryFromLabel(lunaLabel)) {
      category = categoryFromLabel(lunaLabel);
      factsSource = 'luna';
    } else if (categoryFromName(name)) {
      category = categoryFromName(name);
      factsSource = 'name';
    }

    let subtype = null;
    if (as?.subtype) subtype = as.subtype;
    else subtype = subtypeFromName(name);

    return {
      id: channel.id,
      name,
      color: colorKey(channel.color?.value),
      category,
      subtype,
      folderPath: tree ? folderPath(tree, channel.id) : '',
      lunaLabel,
      factsSource,
    };
  }

  /** Facts for every channel in the tree, by id. */
  function allFacts(session, { tree = Luna.folderTree(session), autoSort = null } = {}) {
    const out = new Map();
    for (const row of tree.rows) out.set(row.id, channelFacts(row.channel, { tree, autoSort }));
    return out;
  }

  /**
   * Calls `fn` once `quietMs` pass with no further `poke()`, and never while `isPlaying()`;
   * then it waits for `whenStopped` to fire. Used for "refresh facts after folder moves" (spec 3.2).
   */
  function createQuietTimer(fn, { quietMs = 3000, isPlaying = () => false, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    let timer = null;
    let waiting = false;
    const fire = () => {
      timer = null;
      if (isPlaying()) {
        waiting = true;
        return;
      }
      waiting = false;
      fn();
    };
    return {
      poke() {
        if (timer) clearTimer(timer);
        timer = setTimer(fire, quietMs);
      },
      /** Call when playback stops: runs a refresh held back by playback. */
      stopped() {
        if (waiting && !timer) fire();
      },
      get pending() {
        return timer !== null || waiting;
      },
      cancel() {
        if (timer) clearTimer(timer);
        timer = null;
        waiting = false;
      },
    };
  }

  globalThis.GMFacts = {
    CATEGORY_IDS,
    CATEGORY_LABELS,
    INSTRUMENT_MAP,
    NAME_RULES,
    SUBTYPE_RULES,
    AUTO_SORT_CONTEXT,
    AUTO_SORT_TRACKS,
    normalizeName,
    nameHasKeyword,
    categoryFromName,
    subtypeFromName,
    categoryFromLabel,
    colorKey,
    hex,
    folderPath,
    ownPath,
    readAutoSort,
    autoSortStatusText,
    watchAutoSort,
    channelFacts,
    allFacts,
    createQuietTimer,
  };
})();
