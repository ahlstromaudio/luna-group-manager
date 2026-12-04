// A mix-template session for tests and `ua-builder serve ?engine=mock` / `probe --mock`:
// nested folders, a few groups (with an overlap and an empty one), LUNA labels on some tracks,
// and Auto Sort's per-track data and last run (schema 1).
//
// In session order (the mock puts a new folder or moved track first in its parent):
//   Audio 12
//   Music (container)
//     Rhodes
//     Guitars: Gtr L, Gtr R
//     Bass:  Bass DI
//     Drums: Kick In, Snare Top, OH
//   Vocals
//     Adlibs
//     BGVs: BGV 1, BGV 2, Harmony Hi
//     Lead: Lead Vox, Lead Vox Dbl
//
// Groups: Drums (E M), Drum Bus Feed (M; Snare overlaps Drums on M), Vox (M), BGVs (E M), Empty (P).

globalThis.LunaMockSetup = (engine, { autoSort = 'schema1' } = {}) => {
  const S = 'mix';
  const base = `/sessions/${S}`;
  const tracks = {
    kick: 'Kick In', snare: 'Snare Top', oh: 'OH', bass: 'Bass DI', gtrl: 'Gtr L', gtrr: 'Gtr R', rhodes: 'Rhodes',
    lead: 'Lead Vox', leaddbl: 'Lead Vox Dbl', bgv1: 'BGV 1', bgv2: 'BGV 2', harm: 'Harmony Hi', adlibs: 'Adlibs', audio12: 'Audio 12',
  };
  engine.addSession(S, { name: 'Mix Template', tracks: Object.keys(tracks) });
  for (const [id, name] of Object.entries(tracks)) engine.setValue(`${base}/tracks/${id}`, 'name', name);

  const folder = (id, name, parent, color, mode = 'summing') => {
    engine.addBus(S, id, { name, busType: 'aux', stemFormat: 'stereo' });
    engine.setValue(`${base}/buses/${id}`, 'folder_mode', mode);
    if (color) engine.setValue(`${base}/buses/${id}`, 'color', color);
    engine.rerouteFolderSubtree(S, [id]);
    if (parent) engine.moveToFolder(S, [id], parent);
  };
  folder('fmusic', 'Music', null, 0xff777777, 'container');
  folder('fdrums', 'Drums', 'fmusic', 0xffd9534f);
  folder('fbass', 'Bass', 'fmusic', 0xff8e5bd9);
  folder('fgtrs', 'Guitars', 'fmusic', 0xffe0b341);
  folder('fvox', 'Vocals', null, 0xff5cb85c);
  folder('flead', 'Lead', 'fvox', 0xff6bcb6b);
  folder('fbgvs', 'BGVs', 'fvox', 0xff2bb5a0);

  engine.moveToFolder(S, ['kick', 'snare', 'oh'], 'fdrums');
  engine.moveToFolder(S, ['bass'], 'fbass');
  engine.moveToFolder(S, ['gtrl', 'gtrr'], 'fgtrs');
  engine.moveToFolder(S, ['rhodes'], 'fmusic');
  engine.moveToFolder(S, ['lead', 'leaddbl'], 'flead');
  engine.moveToFolder(S, ['bgv1', 'bgv2', 'harm'], 'fbgvs');
  engine.moveToFolder(S, ['adlibs'], 'fvox');

  const colors = { kick: 0xffe04040, snare: 0xffe04040, oh: 0xffe04040, bass: 0xff8050d0, gtrl: 0xffe0b341, gtrr: 0xffe0b341, rhodes: 0xff4090e0, lead: 0xff40b040, leaddbl: 0xff40b040, bgv1: 0xff40b040, bgv2: 0xff40b040, harm: 0xff40b040, adlibs: 0xff40b040, audio12: 0xff808080 };
  for (const [id, c] of Object.entries(colors)) engine.setValue(`${base}/tracks/${id}`, 'color', c);
  // LUNA's detection on a few (as on tracks that came in through LUNA's import).
  engine.setValue(`${base}/tracks/rhodes`, 'instrument_determined', 'Electric Piano');
  engine.setValue(`${base}/tracks/gtrl`, 'instrument_determined', 'Electric Guitar');
  engine.setValue(`${base}/tracks/audio12`, 'instrument_determined', 'Synths');

  const group = (uid, name, attrs, members, order) => {
    engine.addNode(`${base}/groups/${uid}`, { properties: { uid, name, group_attributes: attrs, order } });
    engine.addNode(`${base}/groups/${uid}/members`);
    for (const m of members) {
      const isBus = m.startsWith('f');
      engine.addNode(`${base}/groups/${uid}/members/${engine.nextRow()}`, { properties: { track_uid: isBus ? null : m, bus_uid: isBus ? m : null } });
    }
  };
  group('gdrums', 'Drums', 'edit,mix', ['kick', 'snare', 'oh'], 1);
  group('gfeed', 'Drum Bus Feed', 'mix', ['snare', 'bass'], 2);
  group('gvox', 'Vox', 'mix', ['lead', 'leaddbl', 'bgv1', 'bgv2'], 3);
  group('gbgvs', 'BGVs', 'edit,mix', ['bgv1', 'bgv2', 'harm'], 4);
  group('gempty', 'Empty', 'plugin', [], 5);

  // The groups that are on, in both edit contexts, as LUNA shows it (JSON text, sorted by uid).
  // Empty is off.
  const on = JSON.stringify(['gbgvs', 'gdrums', 'gfeed', 'gvox'], null, 4);
  for (const ctx of ['main', 'editor']) if (engine.has(`${base}/contexts/${ctx}`)) engine.setValue(`${base}/contexts/${ctx}`, 'selection_groups', on);

  if (autoSort) {
    const T = `${base}/storage/com.ahlstromaudio.auto_sort.tracks`;
    const rec = (id, fields) => engine.addNode(`${T}/${id}`, { properties: fields });
    rec('kick', { category: 'drums', subtype: 'Kick', categorySource: 'name', lunaLabel: null, dest: 'Music/Drums', sortedAt: 1764750000000 });
    rec('bgv1', { category: 'vocals', subtype: 'BGVs', categorySource: 'name', lunaLabel: 'Vocal', dest: 'Vocals/BGVs', sortedAt: 1764750000000 });
    // Auto Sort says Audio 12 is keys, though LUNA said Synths: Auto Sort wins.
    rec('audio12', { category: 'keys', subtype: null, categorySource: 'saved', lunaLabel: 'Synths', dest: null, sortedAt: 1764750000000 });
    if (autoSort === 'schema1' || autoSort === 'schema2') {
      engine.addNode(`${base}/storage/com.ahlstromaudio.auto_sort/lastRun`, {
        properties: { schema: autoSort === 'schema2' ? 2 : 1, preset: 'Mix Template', trackIds: ['kick', 'bgv1', 'audio12'], createdFolders: [], at: 1764750000000 },
      });
    }
  }
};
