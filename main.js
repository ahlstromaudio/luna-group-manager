// Group Manager: the window. Connects to LUNA, follows the focused session, and draws what
// facts.js and groups.js compute. Logic lives in those files (no DOM, tested); this one only
// wires the page. Every onChange listener is kept and released when the session changes.

const $ = (id) => document.getElementById(id);
const ADDON_ID = 'com.ahlstromaudio.group_manager';
const CACHE_KEY = `${ADDON_ID}.settings`;
const G = GMGroups;
const M = GMMoves;
const F = GMFacts;
const S = GMSmart;
const P = GMPresets;
const T = GMStrips;

let luna;
let session;
let releases = [];
const keep = (u) => releases.push(u);
const release = () => {
  for (const u of releases) {
    try {
      u();
    } catch {
      /* already gone */
    }
  }
  releases = [];
};

const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
// Messages show in the grid's corner, whose height is fixed by the column headers, so a message
// never pushes the grid down. Settings has its own line. Plain and ok messages clear themselves.
let message = { text: '', kind: '' };
let messageTimer = null;
function say(text, kind = '') {
  message = { text: text ?? '', kind };
  clearTimeout(messageTimer);
  if (message.text && (kind === '' || kind === 'ok')) messageTimer = setTimeout(() => say(''), 8000);
  paintMessage();
}
function paintMessage() {
  const m = $('message');
  m.textContent = message.text;
  m.className = message.kind;
  const c = $('cmsg');
  if (c) {
    c.textContent = message.text;
    c.className = `cmsg ${message.kind}`;
    c.title = message.text;
  }
}

// ---- Settings (LUNA's preferences; web storage is only a cache before LUNA answers) ----------

// groupSwitch: header switches write LUNA's on/off list; on only after the experiment worked.
// folderNames and keepInSync: the Groups from folders panel's last choices.
const DEFAULT_SETTINGS = { syncSelection: true, defaultLinks: ['edit', 'mix'], allowRecreate: true, groupSwitch: false, showMoves: true, folderNames: 'short', keepInSync: true, templates: [], folderColors: true, autoPreset: true, headHeight: null, tutorialSeen: false };
let settings = { ...DEFAULT_SETTINGS };

function normalizeSettings(s) {
  const out = { ...DEFAULT_SETTINGS, ...(s && typeof s === 'object' ? s : {}) };
  out.defaultLinks = G.ATTRS.filter((a) => (Array.isArray(out.defaultLinks) ? out.defaultLinks : DEFAULT_SETTINGS.defaultLinks).includes(a));
  out.syncSelection = out.syncSelection !== false;
  out.allowRecreate = out.allowRecreate !== false;
  out.groupSwitch = out.groupSwitch === true;
  out.showMoves = out.showMoves !== false;
  out.folderNames = out.folderNames === 'full' ? 'full' : 'short';
  out.keepInSync = out.keepInSync !== false;
  out.folderColors = out.folderColors !== false;
  out.autoPreset = out.autoPreset !== false;
  out.tutorialSeen = out.tutorialSeen === true;
  out.headHeight = Number.isFinite(out.headHeight) ? Math.round(out.headHeight) : null;
  out.templates = S.normalizeTemplates(out.templates);
  return out;
}

try {
  settings = normalizeSettings(JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null'));
} catch {
  settings = { ...DEFAULT_SETTINGS };
}

async function loadPreferences() {
  try {
    const stored = await luna.preferences.context(ADDON_ID).get('settings');
    if (stored) settings = normalizeSettings(stored);
  } catch {
    /* preferences unavailable: keep the cache */
  }
}

let saveTimer = null;
function saveSettings() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(settings));
  } catch {
    /* no web storage */
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    luna?.preferences
      .context(ADDON_ID)
      .set('settings', settings)
      .catch((e) => say(`Couldn't save settings: ${e.message}`, 'warn'));
  }, 300);
}

function bindSettingsControls() {
  $('replayTour').onclick = () => tour().start();
  $('syncSelection').checked = settings.syncSelection;
  $('syncSelection').onchange = () => {
    settings.syncSelection = $('syncSelection').checked;
    saveSettings();
  };
  fillLinkToggle($('defaultLinks'), settings.defaultLinks, (on) => {
    settings.defaultLinks = on;
    saveSettings();
  });
  $('folderColors').checked = settings.folderColors;
  $('folderColors').onchange = () => {
    settings.folderColors = $('folderColors').checked;
    saveSettings();
    render();
  };
  $('autoPreset').checked = settings.autoPreset;
  $('autoPreset').onchange = () => {
    settings.autoPreset = $('autoPreset').checked;
    saveSettings();
  };
  $('allowRecreate').checked = settings.allowRecreate;
  $('allowRecreate').onchange = () => {
    settings.allowRecreate = $('allowRecreate').checked;
    saveSettings();
  };
}

/** Edit / Mix / Plugin / Send as the kit's toggle: one button per link, aria-pressed, never all off. */
function fillLinkToggle(box, on, onChange) {
  box.replaceChildren();
  for (const a of G.ATTRS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.link = a;
    b.textContent = G.ATTR_LABEL[a];
    b.setAttribute('aria-pressed', String(on.includes(a)));
    b.onclick = () => {
      const pressed = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(pressed));
      onChange?.(linksIn(box));
    };
    box.appendChild(b);
  }
}
const linksIn = (box) => [...box.querySelectorAll('button[data-link]')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.link);

// ---- Views: the grid, or Settings in its place (from the ••• menu) ---------------------------------------

let mainView = 'grid'; // grid or strips: where Settings goes back to
function showView(name) {
  if (name !== 'settings') mainView = name;
  document.body.dataset.view = name;
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== `view-${name}`;
  if (name === 'settings') {
    renderSettings();
    refreshPresets();
    $('settingsDone').focus();
  } else $('more').focus();
  for (const b of $('viewToggle').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === name));
  render();
}
const viewing = (name) => !$(`view-${name}`).hidden;

// What the corner shows when there's no session: connecting, waiting, no session.
let statusText = 'connecting…';
function setStatus(text) {
  statusText = text;
  render();
}

// ---- Per-session view state -------------------------------------------------------------------------

let autoSort = { status: 'none', tracks: {} };
let colors = {};
const collapsedBySession = new Map();
const collapsed = () => {
  if (!collapsedBySession.has(session?.uid)) collapsedBySession.set(session?.uid, new Set());
  return collapsedBySession.get(session?.uid);
};
let selected = new Set();
let anchor = null;
let displayOrder = [];
let focusGroup = null; // the column whose header menu is open

// ---- Dialogs (LUNA's web view has no window.prompt/confirm) ------------------------------------------

// A real modal: titled, focus starts in it and stays in it (Tab wraps), the window behind is hidden
// from assistive tech, Escape cancels, and focus goes back where it was. (inert and <dialog> are
// unverified in LUNA's web views, so this does it by hand.)
let dialogOpen = false;
let onoffStep = 0; // how far the hand-made line ladder got in this session (Troubleshooting)
function ask(title, { text = '', input = null, ok = 'OK' } = {}) {
  return new Promise((resolve) => {
    const back = document.activeElement;
    const backKey = back?.dataset?.focus;
    const box = $('dialog');
    const field = $('dlgInput');
    let composing = false;
    $('dlgTitle').textContent = title;
    $('dlgText').textContent = text;
    field.hidden = input === null;
    field.value = input ?? '';
    $('dlgOk').textContent = ok;
    $('app').setAttribute('aria-hidden', 'true');
    box.hidden = false;
    dialogOpen = true;
    if (input !== null) {
      field.focus();
      field.select();
    } else $('dlgOk').focus();
    const done = (v) => {
      box.hidden = true;
      dialogOpen = false;
      $('app').removeAttribute('aria-hidden');
      $('dlgOk').onclick = $('dlgCancel').onclick = box.onkeydown = field.oncompositionstart = field.oncompositionend = null;
      refocusEl(back, backKey);
      resolve(v);
    };
    const cancel = () => done(input === null ? false : null);
    $('dlgOk').onclick = () => done(input === null ? true : field.value);
    $('dlgCancel').onclick = cancel;
    field.oncompositionstart = () => (composing = true);
    field.oncompositionend = () => (composing = false);
    box.onkeydown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      } else if (e.key === 'Enter' && e.target === field && !composing && !e.isComposing) {
        e.preventDefault();
        done(field.value);
      } else if (e.key === 'Tab') {
        const stops = [field, $('dlgCancel'), $('dlgOk')].filter((el) => !el.hidden);
        const i = stops.indexOf(document.activeElement);
        e.preventDefault();
        stops[(i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
      }
    };
    box.onpointerdown = (e) => {
      if (e.target === box) e.preventDefault(); // a click on the backdrop keeps focus in the dialog
    };
  });
}

// ---- Rendering --------------------------------------------------------------------------------------

let renderQueued = false;
function render() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    if (paint) return; // never rebuild mid-drag; the drag ends with a render
    renderGrid();
    applyHead();
    maybeFirstTour();
    if (tourRunner?.running) tourRunner.place();
    renderStrips();
  });
}

let cache = { tree: null, rows: [], cols: [] };

function renderGrid() {
  const table = $('grid');
  const empty = $('empty');
  if (!session) {
    table.replaceChildren();
    empty.hidden = false;
    empty.textContent = luna ? 'Open a session in LUNA.' : `Group Manager is ${statusText}`;
    return;
  }
  const tree = Luna.folderTree(session);
  const facts = F.allFacts(session, { tree, autoSort });
  const rows = G.gridRows(session, { tree, collapsed: collapsed(), filter: $('filter').value, facts });
  smartFactsChanged(tree, facts);
  const cols = G.columns(session).map((c) => ({ ...c, memberSet: new Set(c.members) }));
  cache = { tree, rows, cols };
  displayOrder = rows.map((r) => r.id);
  const mv = currentMoves();
  updateWarnings();
  const warned = warnMarks(rows);
  // The grid is rebuilt on every change LUNA sends: put keyboard focus back on the same control.
  const focusKey = document.activeElement?.closest?.('#grid') ? document.activeElement.dataset.focus : null;

  const thead = document.createElement('thead');
  const hr = document.createElement('tr');
  const corner = document.createElement('th');
  corner.className = 'corner';
  const cw = document.createElement('div');
  cw.className = 'cwrap';
  const line = (cls, text) => {
    const d = document.createElement('div');
    d.className = `${cls} truncate`;
    d.textContent = text;
    cw.appendChild(d);
    return d;
  };
  const msg = line('cmsg', '');
  msg.id = 'cmsg';
  msg.setAttribute('role', 'status');
  msg.setAttribute('aria-live', 'polite');
  line('session', statusText);
  line('counts', cols.length ? `${plural(rows.length, 'row')} · ${plural(cols.length, 'group')}` : 'No groups yet. Select tracks, then + Group.');
  line('sel', '').id = 'selCount';
  const mline = movesLine(mv);
  if (mline) cw.appendChild(mline);
  corner.appendChild(cw);
  hr.appendChild(corner);
  cols.forEach((c, i) => hr.appendChild(headerCell(c, i)));
  hr.appendChild(filler('th'));
  for (const th of hr.children) th.appendChild(headGrip(th === corner));
  thead.appendChild(hr);

  const tbody = document.createElement('tbody');
  for (const r of rows) {
    const tr = document.createElement('tr');
    tr.dataset.id = r.id;
    if (r.isFolder) tr.classList.add('folder');
    if (selected.has(r.id)) tr.classList.add('sel');
    tr.appendChild(rowHead(r, mv, warned));
    if (movesOf(r, mv)?.inside === false) tr.classList.add('moved');
    const w = warned.rows.get(r.id);
    if (w) tr.classList.add(w.inside ? 'warned-inside' : 'warned');
    cols.forEach((c, i) => tr.appendChild(cell(c, i, r, tree)));
    tr.appendChild(filler('td'));
    tbody.appendChild(tr);
  }
  table.replaceChildren(thead, tbody);
  empty.hidden = rows.length > 0;
  if (!rows.length) empty.textContent = $('filter').value ? 'Nothing matches the filter.' : 'This session has no tracks yet.';
  renderSelCount();
  paintMessage();
  if (focusKey) table.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`)?.focus();
  if (pendingShow) revealShown();
  if (editor) updateRulePreview();
}

// Takes the width the columns don't, so the header band and row lines run to the right edge.
function filler(tag) {
  const el = document.createElement(tag);
  el.className = 'fill';
  el.setAttribute('aria-hidden', 'true');
  return el;
}

/** A picked color, else the folder's (Settings), else the palette's. -> ARGB number */
function groupColorValue(gid, index) {
  if (colors[gid] !== undefined) return colors[gid];
  if (settings.folderColors && session && cache.tree) {
    const g = session.groups.byId(gid);
    const c = S.folderColorFor(cache.tree, { name: g?.name.value ?? '' }, smartDefs[gid]);
    if (c !== null) return c;
  }
  return G.colorOf(colors, { id: gid }, index);
}
function groupColor(c, i) {
  return F.hex(groupColorValue(c.id, i));
}

function headerCell(c, i) {
  const th = document.createElement('th');
  th.className = 'col';
  if (focusGroup === c.id) th.classList.add('focus');
  if (groupSel.has(c.id)) th.classList.add('gsel');
  if (showWarn && warnedGroups.has(c.id)) th.classList.add('warned');
  th.dataset.gid = c.id;
  th.draggable = true;
  th.title = `${c.name}\n${plural(c.members.length, 'member')}\nLinks: ${c.attributes.map((a) => G.ATTR_LABEL[a]).join(', ') || 'none'}\nClick: select its tracks. Shift-click: select more groups, then change links or on/off for all. Right-click: options. Drag to reorder.`;
  const head = document.createElement('div');
  head.className = 'colhead';
  const chip = document.createElement('div');
  chip.className = 'gchip';
  chip.style.background = groupColor(c, i);
  // The name is the header's button: Enter or Space opens the group's menu.
  const name = document.createElement('button');
  name.type = 'button';
  name.className = 'gname';
  name.dataset.focus = `g:${c.id}`;
  name.setAttribute('aria-label', `${c.name}, ${plural(c.members.length, 'member')}: select its tracks (Shift+F10 for options)`);
  name.setAttribute('aria-pressed', String(groupSel.has(c.id)));
  const label = document.createElement('span');
  label.textContent = c.name;
  name.appendChild(label);
  name.onclick = (e) => {
    e.stopPropagation();
    clickGroup(c.id, e);
  };
  name.onkeydown = (e) => {
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      const r = name.getBoundingClientRect();
      openGroupMenu(c.id, r.right + 2, r.top, name);
    }
  };
  const count = document.createElement('div');
  count.className = 'gcount';
  count.textContent = String(c.members.length);
  head.append(chip, name, count);
  const def = smartDefs[c.id];
  if (def) {
    const mark = document.createElement('div');
    mark.className = 'gsmart' + (def.auto ? '' : ' manual');
    mark.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M10 4.5A4.2 4.2 0 0 0 2.3 3.6M2 7.5a4.2 4.2 0 0 0 7.7.9" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2 1v3h3M10 11V8H7" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>';
    mark.title = `Smart group: ${def.rules.map(S.describeRule).join('; or ') || 'pins only'}.\n${def.auto ? 'Updates by itself' : 'Updates only on Update now'}. A click on a cell pins it.`;
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', def.auto ? 'Smart group' : 'Smart group, manual updates');
    head.appendChild(mark);
    th.title += `\nSmart: ${def.rules.map(S.describeRule).join('; or ') || 'pins only'}`;
    const waiting = previews.find((p) => p.id === c.id);
    if (waiting) {
      mark.classList.add('pending');
      mark.setAttribute('aria-label', 'Smart group, first update waiting');
      th.classList.add('pending');
      th.title += `\nFirst update waiting: ${S.describePlan(waiting)}. Click to apply it or keep the group as it is.`;
    }
  }
  // On or off in LUNA, shown read-only (switch it in LUNA). Hidden when LUNA's list can't be read.
  const on = session ? G.groupsOn(session) : null;
  if (on) {
    const isOn = on.has(c.id);
    if (!isOn) th.classList.add('off');
    const badge = document.createElement(settings.groupSwitch ? 'button' : 'div');
    badge.className = 'gpower' + (isOn ? ' on' : '');
    badge.textContent = isOn ? 'ON' : 'OFF';
    if (settings.groupSwitch) {
      badge.type = 'button';
      badge.dataset.focus = `p:${c.id}`;
      badge.setAttribute('aria-pressed', String(isOn));
      badge.setAttribute('aria-label', `${c.name} on`);
      badge.classList.add('live');
      badge.title = `Group ${isOn ? 'on' : 'off'}. Click to switch it ${isOn ? 'off' : 'on'} (not an undo step, as in LUNA).`;
      badge.onclick = (e) => {
        e.stopPropagation();
        switchGroup(groupSel.size > 1 && groupSel.has(c.id) ? [...groupSel] : [c.id], !isOn);
      };
    } else {
      badge.title = `Group ${isOn ? 'on' : 'off'} in LUNA. Switch it in LUNA.`;
    }
    head.appendChild(badge);
  }
  const links = document.createElement('div');
  links.className = 'links';
  links.setAttribute('role', 'group');
  links.setAttribute('aria-label', `${c.name} links`);
  for (const a of G.ATTRS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.focus = `l:${c.id}:${a}`;
    b.textContent = G.LETTER[a];
    b.setAttribute('aria-label', `${G.ATTR_LABEL[a]} link`);
    b.setAttribute('aria-pressed', String(c.attributes.includes(a)));
    b.title = `${G.ATTR_LABEL[a]} link: ${c.attributes.includes(a) ? 'on' : 'off'}. Click to switch.`;
    b.onclick = (e) => {
      e.stopPropagation();
      if (groupSel.size > 1 && groupSel.has(c.id)) setLinkForGroups([...groupSel], a, !c.attributes.includes(a));
      else changeLinks(c.id, G.toggledLinks(c.attributes, a));
    };
    links.appendChild(b);
  }
  head.appendChild(links);
  head.appendChild(viewButtons(c));
  th.appendChild(head);
  th.onclick = (e) => clickGroup(c.id, e);
  th.oncontextmenu = (e) => {
    e.preventDefault();
    openGroupMenu(c.id, e.clientX, e.clientY, name);
  };
  // Drag to reorder.
  th.ondragstart = (e) => {
    if (resizingHead) return e.preventDefault(); // the bottom edge resizes the header, it doesn't move the group
    e.dataTransfer.setData('text/plain', c.id);
    e.dataTransfer.effectAllowed = 'move';
    dragGroup = c.id;
  };
  th.ondragend = () => {
    dragGroup = null;
    clearDragMarks();
  };
  th.ondragover = (e) => {
    if (!dragGroup || dragGroup === c.id) return;
    e.preventDefault();
    const right = e.offsetX > th.clientWidth / 2;
    clearDragMarks();
    th.classList.add(right ? 'dragover-r' : 'dragover-l');
  };
  th.ondragleave = () => th.classList.remove('dragover-l', 'dragover-r');
  th.ondrop = async (e) => {
    e.preventDefault();
    const dragged = dragGroup ?? e.dataTransfer.getData('text/plain');
    const right = th.classList.contains('dragover-r');
    clearDragMarks();
    dragGroup = null;
    if (!dragged || dragged === c.id) return;
    const after = G.dropAfter(cache.cols.map((x) => x.id), dragged, c.id, right);
    if (after === undefined) return;
    try {
      await G.moveGroup(session, dragged, after);
    } catch (err) {
      say(`Couldn't move the group: ${err.message}`, 'err');
    }
  };
  return th;
}

const EYE = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M1 6s1.8-3.3 5-3.3S11 6 11 6 9.2 9.3 6 9.3 1 6 1 6z" fill="none" stroke="currentColor" stroke-width="1.1"/><circle cx="6" cy="6" r="1.5" fill="currentColor"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M1 6s1.8-3.3 5-3.3S11 6 11 6 9.2 9.3 6 9.3 1 6 1 6z" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M2 10.5 10 1.5" stroke="currentColor" stroke-width="1.2"/></svg>';
const TARGET = '<svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.2" fill="none" stroke="currentColor" stroke-width="1.1"/><circle cx="6" cy="6" r="1.6" fill="currentColor"/></svg>';

/** The header's Hide and Focus toggles. */
function viewButtons(c) {
  const box = document.createElement('div');
  box.className = 'gview';
  const hidden = hiddenNow();
  const hid = groupHidden(c.id, hidden);
  const foc = focusedGroups(hidden).has(c.id);
  const many = groupSel.size > 1 && groupSel.has(c.id) ? ` (all ${groupSel.size} selected groups)` : '';
  const mk = (key, pressed, html, label, title, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.focus = `${key}:${c.id}`;
    b.innerHTML = html;
    b.setAttribute('aria-pressed', String(pressed));
    b.setAttribute('aria-label', `${label} ${c.name}`);
    b.title = title + many;
    b.disabled = !c.members.length;
    b.onclick = (e) => {
      e.stopPropagation();
      fn(c.id);
    };
    box.appendChild(b);
  };
  mk('h', hid, hid ? EYE_OFF : EYE, 'Hide', hid ? 'Hidden in LUNA. Click to show its tracks' : 'Hide its tracks in LUNA (and its folders when they are members)', toggleHide);
  mk('f', foc, TARGET, 'Focus', foc ? 'In focus. Click to show the other tracks again' : 'Focus: hide every track that isn\'t in the group', toggleFocus);
  return box;
}

let dragGroup = null;
function clearDragMarks() {
  for (const el of document.querySelectorAll('.dragover-l, .dragover-r')) el.classList.remove('dragover-l', 'dragover-r');
}

function rowHead(r, mv, warned) {
  const td = document.createElement('td');
  td.className = 'rowhead';
  td.style.paddingLeft = `${4 + r.depth * 16}px`;
  const rh = document.createElement('div');
  rh.className = 'rh';
  const tw = document.createElement(r.isFolder && r.hasChildren ? 'button' : 'span');
  tw.className = 'twisty';
  if (r.isFolder && r.hasChildren) {
    const open = !(collapsed().has(r.id) && !$('filter').value);
    tw.type = 'button';
    tw.dataset.focus = `t:${r.id}`;
    tw.setAttribute('aria-expanded', String(open));
    tw.setAttribute('aria-label', `${r.name} folder`);
    tw.innerHTML = '<svg viewBox="0 0 8 8" aria-hidden="true"><path d="M0 1.5h8L4 7z" fill="currentColor"/></svg>';
    tw.onclick = (e) => {
      e.stopPropagation();
      const set = collapsed();
      set.has(r.id) ? set.delete(r.id) : set.add(r.id);
      render();
    };
  }
  const sw = document.createElement('span');
  sw.className = 'rchip';
  sw.style.background = r.color != null ? F.hex(r.color) : 'var(--luna-list-tools-field)';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = r.name;
  rh.append(tw, sw, name);
  const f = r.facts;
  if (f?.category && !r.isFolder) {
    const tag = document.createElement('span');
    tag.className = `tag ${f.factsSource ?? ''}`;
    tag.textContent = F.CATEGORY_LABELS[f.category] ?? f.category;
    tag.title = { autosort: "Session Prep's category", luna: `LUNA heard: ${f.lunaLabel}`, name: 'From the name' }[f.factsSource] ?? '';
    rh.appendChild(tag);
  }
  td.appendChild(rh);
  td.title = [r.name, f?.folderPath ? `in ${f.folderPath}` : '', f?.subtype ? `subtype ${f.subtype}` : ''].filter(Boolean).join(' · ');
  const m = movesOf(r, mv);
  if (m) td.title += `\n${m.text}`;
  const w = warned?.rows.get(r.id);
  if (w) td.title += `\n${w.inside ? 'Inside: ' : ''}${w.texts.join('\n')}`;
  td.onclick = (e) => clickRow(r.id, e);
  return td;
}

function cell(c, i, r, tree) {
  const td = document.createElement('td');
  td.className = 'cell';
  td.dataset.gid = c.id;
  td.dataset.rid = r.id;
  const st = G.cellState(c, r, tree);
  const color = groupColor(c, i);
  if (st.kind === 'channel') {
    if (st.in) td.appendChild(dot(color));
    td.title = `${r.name}: ${st.in ? 'in' : 'not in'} ${c.name}`;
  } else {
    if (st.kids === 'all') td.appendChild(dot(color));
    else if (st.kids === 'some') td.appendChild(dot(color, 'some'));
    if (st.self) {
      const ring = document.createElement('span');
      ring.className = 'ring';
      ring.style.borderColor = color;
      td.appendChild(ring);
    }
    const kids = st.kids === 'empty' ? 'no tracks inside' : `${st.count} of ${st.total} inside in ${c.name}`;
    td.title = `${r.name}: ${kids}${st.self ? '; the folder itself is a member' : ''}.\nClick: add or remove everything inside. Option-click: the folder itself.`;
  }
  const def = smartDefs[c.id];
  if (def) {
    const p = pinState(def, r, tree);
    if (p) {
      const pin = document.createElement('span');
      pin.className = `pin ${p}`;
      pin.style.setProperty('--pin', color);
      td.appendChild(pin);
      td.title += `\nPinned ${p === 'out' ? 'out of' : p === 'in' ? 'into' : 'in or out of'} ${c.name}: the rules don't decide this. Right-click: Remove pin.`;
      td.title += '\nCmd-click: remove the pin.';
    } else td.title += `\n${c.name} is a smart group: a click pins it.`;
    td.oncontextmenu = (e) => {
      e.preventDefault();
      openCellMenu(c.id, r, e.clientX, e.clientY);
    };
  }
  td.onpointerdown = (e) => startPaint(e, c, r, st);
  td.onpointerenter = () => extendPaint(c.id, r.id, td);
  return td;
}

function dot(color, kind = '') {
  const d = document.createElement('span');
  d.className = `dot ${kind}`;
  if (kind === 'some') d.style.borderColor = color;
  else d.style.background = color;
  return d;
}

function renderSelCount() {
  const n = selected.size;
  const el = $('selCount');
  if (el) el.textContent = n ? `${plural(n, 'row')} selected` : '';
}

// ---- What moves (spec 5) ------------------------------------------------------------------------------
// The selected row's reach, asked of LUNA per link (GMMoves.whatMoves). Asked again only when
// something it depends on changes: the row, LUNA's selection, grouping, suspended, which groups
// are on, or any group's links and members.

let moves = null;
let movesKey = '';
let movesGen = 0;

/** The row what-moves is about: the last row clicked, else the first selected one. */
function focusRowId() {
  if (!session || !settings.showMoves || !selected.size) return null;
  if (anchor && selected.has(anchor)) return anchor;
  return displayOrder.find((id) => selected.has(id)) ?? [...selected][0];
}

function currentMoves() {
  const id = focusRowId();
  if (!id) {
    moves = null;
    movesKey = '';
    return null;
  }
  const st = M.contextState(session);
  const key = [
    id,
    st.selection.join(','),
    st.grouping,
    st.suspended,
    st.on ? [...st.on].sort().join(',') : '-',
    cache.cols.map((c) => `${c.id}:${c.attributes.join('')}:${c.members.join(',')}`).join('|'),
  ].join('#');
  if (key !== movesKey) {
    movesKey = key;
    const gen = ++movesGen;
    const s = session;
    M.whatMoves(session, id)
      .then((m) => {
        if (gen !== movesGen || s !== session) return; // stale: something changed since
        moves = m;
        render();
      })
      .catch(() => undefined);
  }
  return moves && moves.id === id ? moves : null;
}

function linkBadge(attr) {
  const b = document.createElement('span');
  b.className = `mvl ${attr}`;
  b.textContent = G.LETTER[attr];
  b.setAttribute('aria-hidden', 'true');
  return b;
}

/**
 * The links a row moves with, for its tint and tooltip (no badges: they changed the name column's
 * width). A collapsed folder stands for what moves inside it. -> { inside, text } or null
 */
function movesOf(r, mv) {
  if (!mv || r.id === mv.id) return null;
  let attrs = mv.rows.get(r.id);
  let inside = false;
  if (!attrs && r.isFolder && collapsed().has(r.id) && !$('filter').value) {
    attrs = new Set();
    for (const d of cache.tree.descendants(r.id)) for (const a of mv.rows.get(d.id) ?? []) attrs.add(a);
    inside = true;
  }
  if (!attrs?.size) return null;
  const on = G.ATTRS.filter((a) => attrs.has(a));
  return { inside, text: `${inside ? 'Something inside moves' : 'Moves'} with ${M.list(on.map((a) => G.ATTR_LABEL[a]))} when ${cache.tree.row(mv.id)?.channel.name.value ?? 'the selected row'} does.` };
}

/** One line in the corner: what moves with the row, per link. Detail and notes in its tooltip. */
function movesLine(mv) {
  if (!mv) return null;
  const d = M.describe(session, mv);
  const el = document.createElement('div');
  el.className = 'cmoves';
  const title = document.createElement('span');
  title.className = 'truncate';
  title.textContent = 'Moves with it';
  el.appendChild(title);
  for (const l of d.links) {
    const part = document.createElement('span');
    part.className = `mvlink${l.count ? '' : ' none'}`;
    const n = document.createElement('span');
    n.textContent = String(l.count);
    const sr = document.createElement('span');
    sr.className = 'vh';
    sr.textContent = `${G.ATTR_LABEL[l.attr]}: `;
    part.append(linkBadge(l.attr), sr, n);
    el.appendChild(part);
  }
  el.title = [
    `When ${d.title} moves:`,
    ...d.links.map((l) => `${G.ATTR_LABEL[l.attr]}: ${l.count ? `${plural(l.count, 'more row')}${l.groups.length ? ` (${l.groups.join(', ')})` : ''}` : 'nothing else'}`),
    ...d.notes,
    'The rows that move are tinted.',
  ].join('\n');
  return el;
}

// ---- Overlap warnings (spec 5) ------------------------------------------------------------------------

let warnings = [];
let warningsKey = null;
let showWarn = false; // the ⚠ button: tint the rows and groups the warnings are about
let warnedGroups = new Set();
let pendingShow = null;

function updateWarnings() {
  warnings = session ? M.overlaps(session, { tree: cache.tree, smart: smartDefs }) : [];
  const key = warnings.map((w) => `${w.key}=${w.text}`).join('|');
  if (key === warningsKey) return;
  warningsKey = key;
  if (!warnings.length) showWarn = false;
  $('warnCount').textContent = String(warnings.length);
  $('warnBtn').classList.toggle('has', warnings.length > 0);
  paintWarnButton();
}

function paintWarnButton() {
  const n = warnings.length;
  const b = $('warnBtn');
  b.setAttribute('aria-pressed', String(showWarn));
  b.setAttribute('aria-label', n ? `${plural(n, 'warning')}: ${showWarn ? 'shown' : 'show them'} in the grid` : 'No warnings');
  b.title = n
    ? `${plural(n, 'warning')}: tracks in groups that share a link, folders held with what's inside them, empty groups.\n${showWarn ? 'Click to stop showing them.' : 'Click to tint them in the grid (hover a tinted row for why).'}`
    : 'No overlaps or empty groups';
}

/** Rows and groups to tint while warnings are shown: { rows: Map(id -> { texts, inside }) }. */
function warnMarks(rows) {
  const out = new Map();
  warnedGroups = new Set();
  if (!showWarn) return { rows: out };
  for (const w of warnings) {
    for (const g of w.groups) warnedGroups.add(g);
    for (const id of w.rows) {
      if (!out.has(id)) out.set(id, { texts: [], inside: false });
      out.get(id).texts.push(w.text);
    }
  }
  // A collapsed folder stands for what's inside it.
  if (!$('filter').value) {
    for (const r of rows) {
      if (!r.isFolder || out.has(r.id) || !collapsed().has(r.id)) continue;
      const texts = new Set();
      for (const d of cache.tree.descendants(r.id)) for (const t of out.get(d.id)?.texts ?? []) texts.add(t);
      if (texts.size) out.set(r.id, { texts: [...texts], inside: true });
    }
  }
  return { rows: out };
}

function toggleWarnings(on = !showWarn) {
  showWarn = on && warnings.length > 0;
  paintWarnButton();
  if (showWarn) {
    // Bring the first warning into view: open the folders above it and scroll to it.
    const w = warnings[0];
    const tree = cache.tree;
    for (const id of w.rows) {
      let p = tree.row(id)?.parentId ?? null;
      while (p) {
        collapsed().delete(p);
        p = tree.row(p)?.parentId ?? null;
      }
    }
    pendingShow = { row: w.rows[0] ?? null, gid: w.groups[0] ?? null };
    say(`${plural(warnings.length, 'warning')} tinted. Hover a tinted row or group for why.`, 'warn');
  } else if (message.kind === 'warn' && /tinted/.test(message.text)) say('');
  render();
}

function revealShown() {
  const { row, gid } = pendingShow;
  pendingShow = null;
  const wrap = $('gridWrap');
  const head = $('grid').tHead?.offsetHeight ?? 0;
  const tr = row ? $('grid').querySelector(`tr[data-id="${CSS.escape(row)}"]`) : null;
  if (tr && (tr.offsetTop - head < wrap.scrollTop || tr.offsetTop + tr.offsetHeight > wrap.scrollTop + wrap.clientHeight)) {
    wrap.scrollTop = Math.max(0, tr.offsetTop - head - tr.offsetHeight * 2);
  }
  const th = gid ? $('grid').querySelector(`th.col[data-gid="${CSS.escape(gid)}"]`) : null;
  const corner = $('grid').querySelector('th.corner')?.offsetWidth ?? 0;
  if (th && (th.offsetLeft - corner < wrap.scrollLeft || th.offsetLeft + th.offsetWidth > wrap.scrollLeft + wrap.clientWidth)) {
    wrap.scrollLeft = Math.max(0, th.offsetLeft - corner - th.offsetWidth * 2);
  }
}

// ---- Painting: click a cell, or drag down a column --------------------------------------------------

let paint = null; // { gid, want, self, rows: Map(rid -> td) }

function startPaint(e, c, r, st) {
  if (e.button !== 0) return;
  e.preventDefault();
  const def = smartDefs[c.id];
  if (def && (e.metaKey || e.ctrlKey)) {
    // Cmd-click: hand the row back to the rules.
    const ids = r.isFolder && cache.tree ? [r.id, ...G.folderLeaves(cache.tree, r.id)] : [r.id];
    const pinned = ids.filter((id) => S.pinOf(def, id));
    if (pinned.length) removePinsFlow(c.id, pinned);
    else say(`${r.name} isn't pinned in ${c.name}: its rules decide it.`);
    return;
  }
  const self = r.isFolder && e.altKey;
  const want = st.kind === 'channel' ? !st.in : self ? !st.self : st.kids !== 'all';
  if (r.isFolder && !self && st.kids === 'empty') return say(`${r.name} has nothing inside to add. Option-click to add the folder itself.`, 'warn');
  paint = { gid: c.id, want, self, rows: new Map() };
  extendPaint(c.id, r.id, e.currentTarget);
}

function extendPaint(gid, rid, td) {
  if (!paint || paint.gid !== gid || paint.rows.has(rid)) return;
  paint.rows.set(rid, td);
  td.classList.add('paint');
  if (!paint.want) td.classList.add('out');
}

window.addEventListener('pointerup', () => finishPaint());
window.addEventListener('blur', () => finishPaint(true));

async function finishPaint(cancel = false) {
  if (!paint) return;
  const p = paint;
  paint = null;
  for (const td of p.rows.values()) td.classList.remove('paint', 'out');
  if (cancel || !session) return render();
  const group = session.groups.byId(p.gid);
  if (!group) return render();
  const ids = [];
  for (const rid of p.rows.keys()) {
    const row = cache.rows.find((r) => r.id === rid);
    if (!row) continue;
    if (row.isFolder && !p.self) ids.push(...G.folderLeaves(cache.tree, rid));
    else ids.push(rid);
  }
  try {
    if (smartDefs[group.id]) {
      await pinFlow(group, ids, p.want);
      return render();
    }
    const plan = await G.setMembership(group, ids, p.want);
    const n = plan.add.length + plan.remove.length;
    if (n) say(`${p.want ? 'Added' : 'Removed'} ${plural(n, 'member')} ${p.want ? 'to' : 'from'} ${group.name.value}.`, 'ok');
  } catch (e) {
    say(`Couldn't change ${group.name.value}: ${e.message}`, 'err');
  }
  render();
}

// ---- Selection ----------------------------------------------------------------------------------------

function clickRow(id, e) {
  groupSel = new Set();
  if (e.shiftKey && anchor && displayOrder.includes(anchor)) {
    const [a, b] = [displayOrder.indexOf(anchor), displayOrder.indexOf(id)].sort((x, y) => x - y);
    if (!(e.metaKey || e.ctrlKey)) selected.clear();
    for (const t of displayOrder.slice(a, b + 1)) selected.add(t);
  } else if (e.metaKey || e.ctrlKey) {
    selected.has(id) ? selected.delete(id) : selected.add(id);
    anchor = id;
  } else {
    selected = new Set([id]);
    anchor = id;
  }
  selectionChanged();
}

let pushedSelection = '';
let pushTimer = null;
function selectionChanged() {
  render();
  if (!settings.syncSelection || !session) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    const ids = displayOrder.filter((id) => selected.has(id));
    if (!ids.length) return;
    pushedSelection = ids.slice().sort().join('|');
    try {
      await session.selectTimeline({ tracks: ids });
    } catch {
      /* the selection is a convenience */
    }
  }, 150);
}

function followLunaSelection() {
  if (!settings.syncSelection || !session) return;
  const ids = (session.context.selectionTracks.value ?? []).filter((id) => session.tracks.byId(id) || session.buses.byId(id));
  const key = ids.slice().sort().join('|');
  if (!ids.length || key === pushedSelection || key === [...selected].sort().join('|')) return;
  selected = new Set(ids);
  anchor = ids[0];
  render();
}

/**
 * A click on empty space (the corner, past the last column, below the rows) resets the window:
 * no rows or groups selected, no warning tints, and LUNA's selection cleared too when the two
 * are kept in step.
 */
function clearAll() {
  const had = selected.size || groupSel.size || showWarn;
  selected = new Set();
  groupSel = new Set();
  anchor = null;
  focusGroup = null;
  if (showWarn) toggleWarnings(false);
  if (!had) return;
  render();
  if (settings.syncSelection && session) {
    pushedSelection = '';
    session.selectTimeline({ tracks: [] }).catch(() => undefined);
  }
}

/** What a new group is made from: the grid's selection, else LUNA's. Folders bring what's inside them. */
function selectionForGroup() {
  const tree = cache.tree ?? Luna.folderTree(session);
  let ids = [...selected];
  let from = 'grid';
  if (!ids.length) {
    ids = (session.context.selectionTracks.value ?? []).filter((id) => tree.row(id));
    from = 'LUNA';
  }
  const out = [];
  for (const id of ids) {
    const row = tree.row(id);
    if (!row) continue;
    if (row.isFolder) out.push(...G.folderLeaves(tree, id));
    else out.push(id);
  }
  const order = new Map(tree.rows.map((r, i) => [r.id, i]));
  return { ids: [...new Set(out)].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)), from };
}

// ---- New group ----------------------------------------------------------------------------------------

let newIds = [];
function openNewPanel() {
  if (!session) return;
  $('foldersPanel').hidden = true;
  $('rulesPanel').hidden = true;
  $('presetPanel').hidden = true;
  const { ids, from } = selectionForGroup();
  newIds = ids;
  $('newName').value = G.suggestName(session, ids, cache.tree ?? undefined);
  fillLinkToggle($('newLinks'), settings.defaultLinks);
  $('newWho').textContent = ids.length ? `${plural(ids.length, 'track')} from the ${from} selection` : 'Empty: no tracks selected';
  $('newPanel').hidden = false;
  $('newName').focus();
  $('newName').select();
}

function closeNewPanel() {
  $('newPanel').hidden = true;
  $('newGroup').focus();
}

async function createFromPanel() {
  const attributes = linksIn($('newLinks'));
  const name = $('newName').value.trim() || 'Group';
  $('newCreate').disabled = true;
  try {
    const g = await G.createGroup(luna, session, { name, attributes, members: newIds });
    closeNewPanel();
    say(`Made ${g.name.value} with ${plural(newIds.length, 'member')}.`, 'ok');
  } catch (e) {
    say(`Couldn't make the group: ${e.message}`, 'err');
  } finally {
    $('newCreate').disabled = false;
  }
}

// ---- Group menu: rename, links, color, delete ------------------------------------------------------

// ---- The page's menu: one popup for a group's options and for ••• -----------------------------------
// Positioned at its trigger and kept inside the window. Up/Down, Home/End move between its
// buttons; Escape closes it and focus goes back to the trigger; Tab or a click outside closes it.

let menuTrigger = null;

function closeMenu({ refocus = false } = {}) {
  if ($('menu').hidden) return;
  $('menu').hidden = true;
  menuTrigger?.setAttribute('aria-expanded', 'false');
  const focusKey = menuTrigger?.dataset.focus;
  const trigger = menuTrigger;
  menuTrigger = null;
  if (focusGroup) {
    focusGroup = null;
    render();
  }
  if (refocus) refocusEl(trigger, focusKey);
}

/** Focus an element again, or the grid control that replaced it (the grid is rebuilt often). */
function refocusEl(el, key = el?.dataset?.focus) {
  if (el?.isConnected) return el.focus();
  if (key) $('grid').querySelector(`[data-focus="${CSS.escape(key)}"]`)?.focus();
}

/** Fill and show the menu. build(m, item, label) adds the contents. */
function openMenu({ x, y, trigger, label: aria, build }) {
  closeMenu();
  const m = $('menu');
  m.replaceChildren();
  m.setAttribute('aria-label', aria);
  const item = (text, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'mi';
    b.textContent = text;
    b.onclick = () => {
      closeMenu({ refocus: true });
      fn();
    };
    m.appendChild(b);
    return b;
  };
  const label = (text, cls = '') => {
    const d = document.createElement('div');
    d.className = `mlabel truncate ${cls}`;
    d.textContent = text;
    m.appendChild(d);
    return d;
  };
  build(m, item, label);
  menuTrigger = trigger ?? null;
  menuTrigger?.setAttribute('aria-expanded', 'true');
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 6))}px`;
  m.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 6))}px`;
  m.querySelector('button:not(:disabled)')?.focus();
}

$('menu').addEventListener('keydown', (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
  const items = [...$('menu').querySelectorAll('button:not(:disabled)')];
  const i = items.indexOf(document.activeElement);
  const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: items.length - 1 }[e.key];
  if (to !== undefined && items.length) {
    e.preventDefault();
    items[(to + items.length) % items.length].focus();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeMenu({ refocus: true });
  } else if (e.key === 'Tab') closeMenu({ refocus: true });
});

function openGroupMenu(gid, x, y, trigger) {
  const group = session?.groups.byId(gid);
  if (!group) return;
  if (!$('menu').hidden && focusGroup === gid) return closeMenu({ refocus: true });
  const name = group.name.value ?? '';
  const members = group.members.value ?? [];
  openMenu({
    x,
    y,
    trigger,
    label: `${name} options`,
    build: (m, item, label) => {
      label(`${name} · ${plural(members.length, 'member')}`, 'title');
      item('Rename…', () => renameFlow(gid));

      label('Links').id = 'menuLinks';
      const lrow = document.createElement('div');
      lrow.className = 'mrow';
      const links = document.createElement('div');
      links.className = 'toggle';
      links.setAttribute('role', 'group');
      links.setAttribute('aria-labelledby', 'menuLinks');
      for (const a of G.ATTRS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = G.ATTR_LABEL[a];
        b.setAttribute('aria-pressed', String((group.attributes.value ?? []).includes(a)));
        b.onclick = () => {
          closeMenu({ refocus: true });
          changeLinks(gid, G.toggledLinks(group.attributes.value ?? [], a));
        };
        links.appendChild(b);
      }
      lrow.appendChild(links);
      m.appendChild(lrow);

      label('Color').id = 'menuColor';
      const pal = document.createElement('div');
      pal.className = 'mrow swatches';
      pal.setAttribute('role', 'group');
      pal.setAttribute('aria-labelledby', 'menuColor');
      const index = session.groups.sorted.findIndex((g) => g.id === gid);
      const current = groupColorValue(gid, index);
      for (const c of G.PALETTE) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'pal';
        b.style.background = F.hex(c);
        b.title = F.hex(c);
        b.setAttribute('aria-label', `Color ${F.hex(c)}`);
        b.setAttribute('aria-pressed', String(c >>> 0 === current >>> 0 && colors[gid] !== undefined));
        b.onclick = () => {
          closeMenu({ refocus: true });
          setGroupColor(gid, c);
        };
        pal.appendChild(b);
      }
      m.appendChild(pal);
      if (colors[gid] !== undefined) item('Automatic color', () => setGroupColor(gid, null));

      label('Members');
      const sel = selectionForGroup().ids;
      item(`Add selected (${sel.length})`, () => memberFlow(gid, sel, true)).disabled = !sel.length;
      item(`Remove selected (${sel.length})`, () => memberFlow(gid, sel, false)).disabled = !sel.length;
      item('Select members', () => selectMembers(gid)).disabled = !members.length;
      const def = smartDefs[gid];
      if (def) {
        label(`Smart: ${def.rules.map(S.describeRule).join('; or ') || 'pins only'}`).title = 'A track is in when any rule matches, plus pins in, minus pins out.';
        const waiting = previews.find((p) => p.id === gid);
        if (waiting) {
          item(`Apply waiting update (+${waiting.add.length} −${waiting.remove.length})`, () => updateSmart({ only: [gid], manual: true }));
          item('Keep it as is (turn off Update by itself)', () => setAuto(gid, false));
        } else item('Update now', () => updateSmart({ only: [gid], manual: true }));
        item(`${def.auto ? '✓' : '   '} Update by itself`, () => setAuto(gid, !def.auto)).setAttribute('aria-label', `Update by itself: ${def.auto ? 'on' : 'off'}`);
        const pins = def.pinnedIn.length + def.pinnedOut.length;
        item(`Remove all pins (${pins})`, () => removePinsFlow(gid, [...def.pinnedIn, ...def.pinnedOut])).disabled = !pins;
        item('Edit rules…', () => openRulesPanel(gid));
        item('Make it a plain group', () => makePlain(gid));
      } else {
        label('Smart');
        item('Make smart…', () => openRulesPanel(gid)).title = 'Let rules decide the members: category, subtype, folder, name, color or LUNA\'s label.';
      }
      const many = groupSel.size > 1 && groupSel.has(gid) ? [...groupSel] : [gid];
      const these = many.length > 1 ? ` (${many.length} groups)` : '';
      label('View in LUNA');
      const hid = groupHidden(gid);
      item(`${hid ? 'Show' : 'Hide'} group${these}`, () => toggleHide(gid)).title = 'Hide its tracks in LUNA, and its folders when they are members.';
      item(`${focusedGroups().has(gid) ? 'End focus' : 'Focus'}${these}`, () => toggleFocus(gid)).title = 'Hide every track that isn\'t in the group (folders above its tracks stay).';
      item('Show all tracks', () => showAllHidden()).disabled = hiddenKey(hiddenNow()) === '';
      label('Group');
      const order = session.groups.sorted.map((g) => g.id);
      const at = order.indexOf(gid);
      item('Move left', () => G.moveGroup(session, gid, at >= 2 ? order[at - 2] : null).catch((e) => say(e.message, 'err'))).disabled = at <= 0;
      item('Move right', () => G.moveGroup(session, gid, order[at + 1]).catch((e) => say(e.message, 'err'))).disabled = at >= order.length - 1;
      item('Delete group…', () => deleteFlow(gid));
    },
  });
  focusGroup = gid;
  render();
}

function openMoreMenu() {
  const t = $('more');
  if (menuTrigger === t) return closeMenu({ refocus: true });
  const r = t.getBoundingClientRect();
  openMenu({
    x: r.right - 200,
    y: r.bottom + 4,
    trigger: t,
    label: 'More',
    build: (m, item) => {
      const inGrid = viewing('grid');
      item('Expand all folders', () => {
        collapsed().clear();
        render();
      }).disabled = !inGrid || !session;
      item('Collapse all folders', () => {
        if (!session) return;
        for (const row of Luna.folderTree(session).rows) if (row.isFolder) collapsed().add(row.id);
        render();
      }).disabled = !inGrid || !session;
      item('Groups from folders…', openFoldersPanel).disabled = !inGrid || !session;
      item('Build preset from template…', openPresetPanel).disabled = !inGrid || !session;
      const mine = session ? P.presetFor(presetStore, sessionTemplate()) : null;
      if (mine) item(`Apply preset ${mine.name}…`, () => applyPresetByHand(mine.name));
      item('New smart group…', () => openRulesPanel()).disabled = !inGrid || !session;
      const smartCount = Object.keys(smartDefs).filter((id) => session?.groups.byId(id)).length;
      item(`Update smart groups now (${smartCount})`, () => updateSmart({ manual: true })).disabled = !session || !smartCount;
      item(`${settings.showMoves ? '✓' : '   '} Show what moves`, () => {
        settings.showMoves = !settings.showMoves;
        saveSettings();
        render();
      }).setAttribute('aria-label', `Show what moves: ${settings.showMoves ? 'on' : 'off'}`);
      item('Show all tracks', () => showAllHidden()).disabled = !session || hiddenKey(hiddenNow()) === '';
      item('Take the tour', () => tour().start());
      if (!viewing('settings')) item('Settings…', () => showView('settings'));
      else item(mainView === 'strips' ? 'Back to the strips' : 'Back to the grid', () => showView(mainView));
    },
  });
}

document.addEventListener('pointerdown', (e) => {
  if ($('menu').hidden || $('menu').contains(e.target)) return;
  // A click on the menu's own trigger toggles it (its click handler closes it).
  const key = menuTrigger?.dataset.focus;
  if (menuTrigger?.contains(e.target) || (key && e.target.closest?.(`[data-focus="${CSS.escape(key)}"]`))) return;
  closeMenu();
});
document.addEventListener('keydown', (e) => {
  // Escape is LUNA's unless something of ours is open.
  if (e.key !== 'Escape' || dialogOpen) return;
  if (!$('menu').hidden) closeMenu({ refocus: true });
  else if (showWarn) toggleWarnings(false);
  else if (groupSel.size) (groupSel = new Set()), render();
  else if (!$('newPanel').hidden && $('newPanel').contains(document.activeElement)) closeNewPanel();
  else if (!$('foldersPanel').hidden && $('foldersPanel').contains(document.activeElement)) closeFoldersPanel();
  else if (!$('rulesPanel').hidden && $('rulesPanel').contains(document.activeElement)) closeRulesPanel();
  else if (!$('presetPanel').hidden && $('presetPanel').contains(document.activeElement)) closePresetPanel();
  else if (viewing('settings')) showView(mainView);
  else return;
  e.preventDefault();
});

// Space is LUNA's transport. A focused button would also take it, so on a button claim every Space
// (any modifiers, down and up) and click the button once on release; elsewhere Space goes to LUNA.
let spaceButton = null;
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.isComposing || e.code !== 'Space') return;
  if (!(e.target instanceof HTMLButtonElement) || e.target.disabled) return;
  e.preventDefault();
  if (!e.repeat) spaceButton = e.target;
});
document.addEventListener('keyup', (e) => {
  if (e.code !== 'Space' || !(e.target instanceof HTMLButtonElement)) return;
  e.preventDefault();
  const b = spaceButton;
  spaceButton = null;
  if (b === e.target && !b.disabled) b.click();
});
document.addEventListener('focusout', () => (spaceButton = null));

function explainEdit(r, what) {
  if (r.method === 'recreate') say(`${what}. LUNA wouldn't change it in place, so the group was made again (two undo steps).`, 'warn');
  else if (r.method === 'set') say(`${what}.`, 'ok');
  else if (r.error) say(`LUNA refused: ${r.error}. Turn on "delete it and make it again" in Settings to allow the workaround.`, 'err');
}

async function renameFlow(gid) {
  const group = session.groups.byId(gid);
  if (!group) return;
  const name = await ask('Rename group', { input: group.name.value ?? '', ok: 'Rename' });
  if (name === null || !name.trim() || name.trim() === group.name.value) return;
  try {
    const r = await G.renameGroup(luna, session, group, name, { allowRecreate: settings.allowRecreate });
    explainEdit(r, `Renamed to ${name.trim()}`);
    render();
  } catch (e) {
    say(`Couldn't rename: ${e.message}`, 'err');
  }
}

const NO_LINKS_REFUSED = 'LUNA wouldn\'t take the last link off. Switch the group off in LUNA instead: its strip still works.';

async function changeLinks(gid, attributes) {
  const group = session?.groups.byId(gid);
  if (!group) return;
  try {
    const r = await G.setGroupLinks(luna, session, group, attributes, { allowRecreate: settings.allowRecreate });
    if (!attributes.length && r.error) say(NO_LINKS_REFUSED, 'err');
    else explainEdit(r, attributes.length ? `${group.name.value ?? 'Group'} links: ${G.linkLetters(attributes)}` : `${group.name.value ?? 'Group'} has no links: only its strip moves it`);
    render();
  } catch (e) {
    say(`Couldn't change the links: ${e.message}`, 'err');
  }
}

async function switchGroup(gids, on) {
  const r = await G.setGroupsOnText(luna, session, gids, on);
  if (!r.ok) {
    settings.groupSwitch = false;
    saveSettings();
    say(`Couldn't switch the group: ${r.error}. The header switches are off again; if LUNA's groups look wrong, switch them in LUNA.`, 'err');
  }
  render();
}

async function setGroupColor(gid, color) {
  try {
    await G.setColor(session, gid, color);
    if (color === null) delete colors[gid];
    else colors[gid] = color >>> 0;
    render();
  } catch (e) {
    say(`Couldn't save the color: ${e.message}`, 'warn');
  }
}

async function memberFlow(gid, ids, want) {
  const group = session.groups.byId(gid);
  if (!group) return;
  try {
    if (smartDefs[gid]) return await pinFlow(group, ids, want);
    const plan = await G.setMembership(group, ids, want);
    const n = plan.add.length + plan.remove.length;
    say(n ? `${want ? 'Added' : 'Removed'} ${plural(n, 'member')} ${want ? 'to' : 'from'} ${group.name.value}.` : `Nothing to change in ${group.name.value}.`, n ? 'ok' : '');
  } catch (e) {
    say(`Couldn't change ${group.name.value}: ${e.message}`, 'err');
  }
}

// ---- Group header clicks: select members; Shift adds groups for changing several at once ----------

let groupSel = new Set();

function clickGroup(gid, e) {
  closeMenu();
  if (e.shiftKey) groupSel.has(gid) ? groupSel.delete(gid) : groupSel.add(gid);
  else groupSel = new Set([gid]);
  const ids = new Set();
  for (const g of groupSel) for (const m of session.groups.byId(g)?.members.value ?? []) ids.add(String(m));
  selectRows([...ids], gid);
  if (groupSel.size > 1) say(`${plural(groupSel.size, 'group')} selected: a link or ON/OFF on any of them changes them all.`);
}

/** Select rows here and in LUNA, open the folders above them and scroll to the first. */
function selectRows(ids, gid = null) {
  const tree = cache.tree;
  for (const id of ids) {
    let p = tree?.row(id)?.parentId ?? null;
    while (p) {
      collapsed().delete(p);
      p = tree.row(p)?.parentId ?? null;
    }
  }
  selected = new Set(ids);
  anchor = displayOrder.find((id) => selected.has(id)) ?? ids[0] ?? null;
  pendingShow = { row: tree ? tree.rows.find((r) => selected.has(r.id))?.id ?? null : null, gid };
  render();
  pushedSelection = ids.slice().sort().join('|');
  session.selectTimeline({ tracks: ids }).catch(() => undefined);
}

/** Switch one link on or off for several groups. Each group is its own undo step. */
async function setLinkForGroups(gids, attr, on) {
  let changed = 0;
  const skipped = [];
  for (const gid of gids) {
    const group = session?.groups.byId(gid);
    if (!group) continue;
    const now = group.attributes.value ?? [];
    const next = on ? G.ATTRS.filter((a) => a === attr || now.includes(a)) : now.filter((a) => a !== attr);
    if (next.join() === now.join()) continue;
    try {
      const r = await G.setGroupLinks(luna, session, group, next, { allowRecreate: settings.allowRecreate });
      if (r.error && r.method === 'none') skipped.push(group.name.value);
      else changed++;
    } catch (e) {
      say(`Couldn't change ${group.name.value}: ${e.message}`, 'err');
      return render();
    }
  }
  say(`${G.ATTR_LABEL[attr]} ${on ? 'on' : 'off'} for ${plural(changed, 'group')}${changed > 1 ? ` (${changed} undo steps)` : ''}.${skipped.length ? ` LUNA refused it for ${M.list(skipped)}.` : ''}`, skipped.length ? 'warn' : 'ok');
  render();
}

// ---- Hide and focus (LUNA's main hidden_tracks list, works in LUNA 2026-12-08) ---------------------
// Not undo steps (LUNA's own hide isn't either). The header's eye and focus buttons are toggles;
// with several groups selected they act on all of them.

let hiddenLive = null; // LUNA's hidden list: read on bind and on focus, then followed by its pushes
let focusState = null; // { gids, before, sent }: the list before a focus, and what the focus hid

function hiddenNow() {
  return new Set(hiddenLive ?? []);
}

/** Read LUNA's hidden list again; repaint when it changed. */
async function refreshHidden() {
  if (!session) return;
  const s0 = session;
  const { list } = await G.readHidden(luna, session).catch(() => ({ list: null }));
  if (s0 !== session || !list) return;
  setHidden(list);
}
function setHidden(list) {
  const changed = hiddenKey(new Set(list)) !== hiddenKey(hiddenNow());
  hiddenLive = list;
  if (changed) render();
}
const hiddenKey = (set) => [...set].filter((u) => !/^0+$/.test(u)).sort().join('|');

/** Every channel a group hides is hidden (and it has some). */
function groupHidden(gid, hidden = hiddenNow()) {
  const t = G.hideTargets(session, gid);
  return t.length > 0 && t.every((u) => hidden.has(u));
}

/** The groups in focus: until it's ended here, or something it hid is shown again. */
function focusedGroups(hidden = hiddenNow()) {
  if (focusState && !focusState.sent.every((u) => hidden.has(u))) focusState = null;
  return new Set(focusState?.gids ?? []);
}

async function writeHiddenList(next) {
  const r = await G.writeHidden(luna, session, [...next]);
  if (!r.ok) {
    say(`Couldn't change LUNA's hidden tracks: ${r.error}.`, 'err');
    return false;
  }
  hiddenLive = G.parseHidden(r.after) ?? r.sent;
  return true;
}

const viewTargets = (gid) => (groupSel.size > 1 && groupSel.has(gid) ? [...groupSel] : [gid]);
const groupNames = (gids) => M.list(gids.map((g) => session.groups.byId(g)?.name.value ?? g));

/** Eye button: hide the group's tracks (folder rows too when members), or show them again. */
async function toggleHide(gid) {
  if (!session) return;
  const gids = viewTargets(gid);
  const { list } = await G.readHidden(luna, session);
  if (list === null) return say("LUNA's hidden-track list has a shape this doesn't know, so nothing changed.", 'err');
  const hidden = new Set(list);
  const show = groupHidden(gid, hidden);
  const targets = gids.flatMap((g) => G.hideTargets(session, g));
  for (const u of targets) show ? hidden.delete(u) : hidden.add(u);
  if (await writeHiddenList(hidden)) say(`${show ? 'Showing' : 'Hid'} ${groupNames(gids)} in LUNA.`, 'ok');
  render();
}

/** Focus button: hide everything but the group (folders above its tracks stay); again to undo. */
async function toggleFocus(gid) {
  if (!session) return;
  const gids = viewTargets(gid);
  const { list } = await G.readHidden(luna, session);
  if (list === null) return say("LUNA's hidden-track list has a shape this doesn't know, so nothing changed.", 'err');
  const focused = focusedGroups(new Set(list));
  if (focused.has(gid)) {
    const before = focusState.before;
    focusState = null;
    if (await writeHiddenList(before)) say('Focus off: tracks shown as before.', 'ok');
    return render();
  }
  const before = focusState?.before ?? list;
  const sets = gids.map((g) => new Set(G.focusTargets(session, g, cache.tree)));
  const next = [...sets[0]].filter((id) => sets.every((s) => s.has(id)));
  if (await writeHiddenList(next)) {
    focusState = { gids, before, sent: next.filter((u) => !/^0+$/.test(u)) };
    say(`Focus on ${groupNames(gids)} in LUNA.`, 'ok');
  }
  render();
}

/** Show every hidden track (••• menu and group menu). */
async function showAllHidden() {
  if (!session) return;
  focusState = null;
  if (await writeHiddenList([])) say('All tracks shown in LUNA.', 'ok');
  render();
}

async function selectMembers(gid) {
  const group = session.groups.byId(gid);
  const ids = [...(group?.members.value ?? [])];
  selected = new Set(ids);
  anchor = ids[0] ?? null;
  render();
  pushedSelection = ids.slice().sort().join('|');
  try {
    await session.selectTimeline({ tracks: ids });
  } catch {
    /* convenience */
  }
}

async function deleteFlow(gid) {
  const group = session.groups.byId(gid);
  if (!group) return;
  const n = (group.members.value ?? []).length;
  const ok = await ask(`Delete ${group.name.value}?`, { text: `It has ${plural(n, 'member')}. The tracks stay; only the group goes. Undo brings it back.`, ok: 'Delete' });
  if (!ok) return;
  try {
    const name = group.name.value;
    await group.delete();
    await G.setColor(session, gid, null).catch(() => undefined);
    delete colors[gid];

    say(`Deleted ${name}.`, 'ok');
  } catch (e) {
    say(`Couldn't delete: ${e.message}`, 'err');
  }
}

// ---- Smart groups (spec 7) ------------------------------------------------------------------------------
// Definitions live in session storage (smart.js). The page updates auto groups 3 s after what their
// rules read stops changing (names, folders, colors, categories), right after Auto Sort runs, and on
// Update now; never during playback (held until it stops). A definition's first automatic change
// is shown as a preview to apply or turn off.

let smartDefs = {}; // { groupUid: definition }
let smartKey = null; // S.factsKey of the last render
let smartTimer = null;
let smartBusy = false;
let smartAgain = false;
let heldForPlayback = false;
let previews = []; // plans waiting for the user's OK (first automatic update)

const smartFacts = (tree) => F.allFacts(session, { tree, autoSort });

/** 'in' | 'out' | 'mixed' | null: the pins on a row (a folder: on anything inside, or itself). */
function pinState(def, r, tree) {
  if (!r.isFolder) return S.pinOf(def, r.id);
  const kinds = new Set([r.id, ...G.folderLeaves(tree, r.id)].map((id) => S.pinOf(def, id)).filter(Boolean));
  return kinds.size === 0 ? null : kinds.size === 1 ? [...kinds][0] : 'mixed';
}

/** Called on every render: poke the quiet timer when what the rules read has changed. */
function smartFactsChanged(tree, facts) {
  if (!smartTimer || !Object.values(smartDefs).some((d) => d.auto)) return;
  const key = S.factsKey(tree, facts);
  if (key === smartKey) return;
  // The first render after opening counts as a change too: catch up with edits made while closed.
  smartKey = key;
  smartTimer.poke();
}

function bindSmartUpdates() {
  smartTimer = F.createQuietTimer(() => updateSmart(), { isPlaying: () => session?.transport.playing.value === true });
  const timer = smartTimer;
  keep(() => {
    timer.cancel();
    if (smartTimer === timer) smartTimer = null;
  });
  keep(
    session.transport.playing.onChange(() => {
      if (session.transport.playing.value === true) return;
      timer.stopped();
      if (heldForPlayback) {
        heldForPlayback = false;
        updateSmart();
      }
    }),
  );
}

/**
 * Bring smart groups in line with their rules. Automatic: groups that update by themselves;
 * confirmed ones are applied, new ones previewed. Manual (Update now, or Apply on a preview):
 * every group asked for, and they count as confirmed.
 */
async function updateSmart({ only = null, manual = false } = {}) {
  if (!session) return;
  if (trimming && !manual) return void smartTimer?.poke(); // not in the middle of a fader drag
  if (smartBusy) {
    smartAgain = true;
    return;
  }
  if (session.transport.playing.value === true) {
    heldForPlayback = true;
    if (manual) say('Smart groups update when playback stops.', 'warn');
    return;
  }
  smartBusy = true;
  const s = session;
  try {
    const tree = Luna.folderTree(session);
    const plans = S.planUpdates(session, smartDefs, { tree, facts: smartFacts(tree), only, auto: !manual });
    const { apply, preview } = manual ? { apply: plans, preview: [] } : S.splitForPreview(plans);
    previews = only ? previews.filter((p) => !only.includes(p.id)).concat(preview) : preview;
    renderSmartBar();
    if (manual) {
      const ids = only ?? Object.keys(smartDefs);
      await S.confirmDefs(session, smartDefs, ids);
      for (const id of ids) if (smartDefs[id]) smartDefs[id].confirmed = true;
    }
    if (!apply.length) {
      if (manual) say(only ? 'Nothing to change: the group already matches its rules.' : 'Nothing to change: every smart group matches its rules.');
      return;
    }
    const r = await S.applyPlans(luna, session, apply);
    if (s !== session) return;
    if (r.playing) {
      heldForPlayback = true;
      return;
    }
    const add = apply.reduce((n, p) => n + p.add.length, 0);
    const rem = apply.reduce((n, p) => n + p.remove.length, 0);
    const names = apply.map((p) => p.name).join(', ');
    say(`Updated ${names}: ${add} in, ${rem} out. One undo step ("${S.UPDATE_NAME}").`, 'ok');
  } catch (e) {
    say(`Couldn't update smart groups: ${e.message}`, 'err');
  } finally {
    smartBusy = false;
    render();
    if (smartAgain) {
      smartAgain = false;
      smartTimer?.poke();
    }
  }
}

/** Previews waiting for the user show on the group's header and in its menu; this only tells. */
let previewsTold = '';
function renderSmartBar() {
  const live = previews.filter((p) => session?.groups.byId(p.id));
  const key = live.map((p) => `${p.id}:${p.add.join()}:${p.remove.join()}`).join('|');
  if (key && key !== previewsTold) say(`${M.list(live.map((p) => p.name))}: first update waiting (${live.map(S.describePlan).join('; ')}). Click the group's name to apply it.`, 'warn');
  previewsTold = key;
  render();
}

async function saveSmart(gid, def) {
  smartDefs[gid] = await S.saveDef(session, gid, def);
  return smartDefs[gid];
}

async function setAuto(gid, auto) {
  const def = smartDefs[gid];
  if (!def) return;
  try {
    await saveSmart(gid, { ...def, auto });
    previews = previews.filter((p) => p.id !== gid);
    renderSmartBar();
    const name = session.groups.byId(gid)?.name.value ?? 'The group';
    say(auto ? `${name} updates by itself again.` : `${name} now updates only on Update now.`, 'ok');
    if (auto) smartTimer?.poke();
  } catch (e) {
    say(`Couldn't save: ${e.message}`, 'err');
  }
  render();
}

async function makePlain(gid) {
  const name = session.groups.byId(gid)?.name.value ?? 'The group';
  try {
    await S.removeDef(session, gid);
    delete smartDefs[gid];
    previews = previews.filter((p) => p.id !== gid);
    renderSmartBar();
    say(`${name} is a plain group now. Its members stay as they are.`, 'ok');
  } catch (e) {
    say(`Couldn't change ${name}: ${e.message}`, 'err');
  }
  render();
}

/** A click (or paint, or Add/Remove selected) on a smart group pins instead of fighting the rules. */
async function pinFlow(group, ids, want) {
  const tree = Luna.folderTree(session);
  const r = await S.setPinned(luna, session, group, smartDefs[group.id], ids, want, { tree, facts: smartFacts(tree) });
  smartDefs[group.id] = r.def;
  const n = r.plan.add.length + r.plan.remove.length;
  const what = `Pinned ${plural(new Set(ids).size, 'row')} ${want ? 'into' : 'out of'} ${group.name.value}`;
  say(n ? `${what}: ${n} changed. Right-click a pinned cell to remove the pin.` : `${what}. Right-click a pinned cell to remove the pin.`, 'ok');
}

async function removePinsFlow(gid, ids) {
  const group = session.groups.byId(gid);
  if (!group || !smartDefs[gid]) return;
  try {
    const tree = Luna.folderTree(session);
    const r = await S.removePins(luna, session, group, smartDefs[gid], ids, { tree, facts: smartFacts(tree) });
    smartDefs[gid] = r.def;
    const n = r.plan.add.length + r.plan.remove.length;
    say(`Removed the pin${ids.length === 1 ? '' : 's'}: the rules decide again${n ? ` (${n} changed)` : ''}.`, 'ok');
  } catch (e) {
    say(`Couldn't remove the pin: ${e.message}`, 'err');
  }
  render();
}

/** Right-click on a smart group's cell. */
function openCellMenu(gid, r, x, y) {
  const group = session?.groups.byId(gid);
  const def = smartDefs[gid];
  if (!group || !def) return;
  const ids = r.isFolder && cache.tree ? [r.id, ...G.folderLeaves(cache.tree, r.id)] : [r.id];
  const pinned = ids.filter((id) => S.pinOf(def, id));
  openMenu({
    x,
    y,
    trigger: null,
    label: `${group.name.value} and ${r.name}`,
    build: (m, item, label) => {
      label(`${group.name.value} · ${r.name}`, 'title');
      item(pinned.length > 1 ? `Remove pins (${pinned.length})` : 'Remove pin', () => removePinsFlow(gid, pinned)).disabled = !pinned.length;
      item('Update now', () => updateSmart({ only: [gid], manual: true }));
    },
  });
}

// ---- Smart group rule editor (spec 7.1) and templates (spec 7.3) ---------------------------------------
// One panel for a new smart group, for making a plain group smart and for editing rules. Rules are
// edited as plain objects in `editor.rules` and checked live against the session (the preview).

let editor = null; // { gid, rules: [rule], tplName }

function openRulesPanel(gid = null) {
  if (!session) return;
  $('newPanel').hidden = true;
  $('foldersPanel').hidden = true;
  $('presetPanel').hidden = true;
  const group = gid ? session.groups.byId(gid) : null;
  const def = gid ? smartDefs[gid] : null;
  editor = { gid, rules: def ? def.rules.map((r) => structuredClone(r)) : [{}], tplName: null };
  $('rulesHeading').textContent = group ? `${def ? 'Smart group rules' : 'Make smart'}: ${group.name.value}` : 'New smart group';
  $('ruleNameRow').hidden = !!group;
  $('ruleLinksRow').hidden = !!group;
  if (!group) {
    $('ruleName').value = '';
    fillLinkToggle($('ruleLinks'), settings.defaultLinks);
  }
  $('ruleAuto').checked = def ? def.auto : true;
  fillTemplateChips();
  fillRuleList();
  $('rulesPanel').hidden = false;
  (group ? $('tplChips').querySelector('button') : $('ruleName'))?.focus();
}

function closeRulesPanel() {
  $('rulesPanel').hidden = true;
  editor = null;
  $('more').focus();
}

function chipButton(text, pressed, onToggle, { title = '', cls = '' } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  if (cls) b.className = cls;
  if (title) b.title = title;
  if (pressed !== null) b.setAttribute('aria-pressed', String(pressed));
  b.onclick = () => onToggle(b);
  return b;
}

function fillTemplateChips() {
  const box = $('tplChips');
  box.replaceChildren();
  const use = (t) => {
    editor.rules = t.rules.map((r) => structuredClone(r));
    if (!editor.gid && (!$('ruleName').value.trim() || $('ruleName').value === editor.tplName)) $('ruleName').value = t.name;
    editor.tplName = t.name;
    fillRuleList();
  };
  for (const t of S.TEMPLATES) box.appendChild(chipButton(t.name, null, () => use(t), { title: t.rules.map(S.describeRule).join('; or ') }));
  for (const t of settings.templates) {
    const wrap = document.createElement('span');
    wrap.className = 'tpl';
    wrap.appendChild(chipButton(t.name, null, () => use(t), { title: `Your template: ${t.rules.map(S.describeRule).join('; or ')}` }));
    const x = chipButton('×', null, async () => {
      const ok = await ask(`Delete the template ${t.name}?`, { text: 'Groups made from it stay as they are.', ok: 'Delete' });
      if (!ok) return;
      settings.templates = settings.templates.filter((u) => u !== t);
      saveSettings();
      fillTemplateChips();
    });
    x.setAttribute('aria-label', `Delete template ${t.name}`);
    x.title = 'Delete this template';
    wrap.appendChild(x);
    box.appendChild(wrap);
  }
}

/** The rule boxes. Rebuilt on add/remove/template; condition edits only refresh the preview. */
function fillRuleList() {
  const box = $('ruleList');
  box.replaceChildren();
  const tree = Luna.folderTree(session);
  const ch = S.choices(session, { tree, facts: smartFacts(tree) });
  editor.rules.forEach((rule, i) => {
    if (i) {
      const or = document.createElement('div');
      or.className = 'ror';
      or.textContent = 'or';
      box.appendChild(or);
    }
    box.appendChild(ruleBox(rule, i, ch, tree));
  });
  updateRulePreview();
}

function ruleBox(rule, i, ch, tree) {
  const el = document.createElement('div');
  el.className = 'rule';
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', `Rule ${i + 1}`);
  const head = document.createElement('div');
  head.className = 'rhead';
  head.textContent = editor.rules.length > 1 ? `Rule ${i + 1}: every condition set must hold` : 'Every condition set must hold';
  if (editor.rules.length > 1) {
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'tbtn';
    rm.textContent = 'Remove';
    rm.onclick = () => {
      editor.rules.splice(i, 1);
      fillRuleList();
    };
    head.appendChild(rm);
  }
  el.appendChild(head);
  const row = (labelText, control) => {
    const r = document.createElement('div');
    r.className = 'frow';
    const l = document.createElement('span');
    l.textContent = labelText;
    r.append(l, control);
    el.appendChild(r);
  };
  const listToggle = (key, items, label) => {
    const box = document.createElement('div');
    box.className = 'chips';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', label);
    for (const it of items) {
      const on = (rule[key] ?? []).some((v) => v.toLowerCase() === String(it.id).toLowerCase());
      box.appendChild(
        chipButton(it.label ?? it.id, on, (b) => {
          const now = b.getAttribute('aria-pressed') !== 'true';
          b.setAttribute('aria-pressed', String(now));
          const cur = (rule[key] ?? []).filter((v) => v.toLowerCase() !== String(it.id).toLowerCase());
          if (now) cur.push(key === 'category' ? it.id.toLowerCase() : it.id);
          if (cur.length) rule[key] = cur;
          else delete rule[key];
          updateRulePreview();
        }, { title: `${plural(it.count, 'track')} in this session`, cls: it.count ? '' : 'unused' }),
      );
    }
    return box;
  };
  row('Category', listToggle('category', ch.categories, 'Category'));
  row('Subtype', listToggle('subtype', ch.subtypes, 'Subtype'));

  const fp = document.createElement('div');
  fp.className = 'folderpick';
  const sel = document.createElement('select');
  sel.className = 'field';
  sel.setAttribute('aria-label', 'Folder');
  const any = document.createElement('option');
  any.value = '';
  any.textContent = 'Any folder';
  sel.appendChild(any);
  const current = rule.folder ? S.resolveFolder(tree, rule.folder) : null;
  for (const f of ch.folders) {
    const o = document.createElement('option');
    o.value = f.id;
    o.textContent = f.path;
    sel.appendChild(o);
  }
  if (rule.folder && !current) {
    const o = document.createElement('option');
    o.value = '__missing';
    o.textContent = `${rule.folder.path} (not in this session)`;
    sel.appendChild(o);
  }
  sel.value = current ?? (rule.folder ? '__missing' : '');
  const belowLab = document.createElement('label');
  const below = document.createElement('input');
  below.type = 'checkbox';
  below.checked = rule.folder?.below === true;
  below.disabled = !rule.folder;
  belowLab.append(below, document.createTextNode(' and its subfolders'));
  const setFolder = () => {
    if (!sel.value) delete rule.folder;
    else if (sel.value !== '__missing') rule.folder = S.folderRule(tree, sel.value, below.checked).folder;
    else if (rule.folder) rule.folder.below = below.checked;
    below.disabled = !rule.folder;
    updateRulePreview();
  };
  sel.onchange = setFolder;
  below.onchange = setFolder;
  fp.append(sel, belowLab);
  row('Folder', fp);

  const name = document.createElement('input');
  name.className = 'field';
  name.type = 'text';
  name.spellcheck = false;
  name.placeholder = 'e.g. bgv, harm, oohs';
  name.setAttribute('aria-label', 'Name has any of these words (comma between)');
  name.title = 'Matches at the start of a word: "bgv" finds "BGV 1" and "Lead BGVs". Commas between words; any one is enough.';
  name.value = (rule.nameHas ?? []).join(', ');
  name.oninput = () => {
    const w = S.parseWords(name.value);
    if (w.length) rule.nameHas = w;
    else delete rule.nameHas;
    updateRulePreview();
  };
  row('Name has', name);

  const colors = document.createElement('div');
  colors.className = 'chips';
  colors.setAttribute('role', 'group');
  colors.setAttribute('aria-label', 'Track color');
  if (!ch.colors.length) colors.textContent = 'No track colors in this session.';
  for (const c of ch.colors) {
    const b = chipButton('', rule.color === c.color, () => {
      if (rule.color === c.color) delete rule.color;
      else rule.color = c.color;
      for (const x of colors.querySelectorAll('button')) x.setAttribute('aria-pressed', String(Number(x.dataset.c) === rule.color));
      updateRulePreview();
    }, { title: `${F.hex(c.color)}: ${plural(c.count, 'track')}`, cls: 'sw' });
    b.dataset.c = String(c.color);
    b.style.background = F.hex(c.color);
    b.setAttribute('aria-label', `Color ${F.hex(c.color)}, ${plural(c.count, 'track')}`);
    colors.appendChild(b);
  }
  row('Color', colors);

  if (ch.labels.length || rule.lunaLabel) {
    const labels = [...ch.labels];
    for (const l of rule.lunaLabel ?? []) if (!labels.some((x) => x.id === l)) labels.push({ id: l, count: 0 });
    row("LUNA's label", listToggle('lunaLabel', labels, "LUNA's label"));
  }
  return el;
}

/** The rules as they'd be saved: conditions only, empty rules dropped. */
const editorRules = () => editor.rules.map(S.normalizeRule).filter((r) => Object.keys(r).length);

function updateRulePreview() {
  if (!editor || !session) return;
  const out = $('rulePreview');
  const rules = editorRules();
  const def = { ...(smartDefs[editor.gid] ?? {}), rules };
  const tree = Luna.folderTree(session);
  const p = S.previewDef(session, editor.gid, def, { tree, facts: smartFacts(tree) });
  const name = (id) => tree.row(id)?.channel.name.value ?? id;
  const list = (ids) => (ids.length > 8 ? `${ids.slice(0, 8).map(name).join(', ')} and ${ids.length - 8} more` : ids.map(name).join(', '));
  out.replaceChildren();
  const line = document.createElement('span');
  if (!rules.length) line.textContent = 'Pick at least one condition.';
  else if (editor.gid) line.textContent = `${plural(p.members.length, 'member')}. ${S.describePlan(p)}.`;
  else line.textContent = `${plural(p.members.length, 'member')}.`;
  out.appendChild(line);
  const detail = (text) => {
    const d = document.createElement('span');
    d.className = 'detail';
    d.textContent = text;
    out.appendChild(d);
  };
  if (editor.gid) {
    if (p.add.length) detail(`In: ${list(p.add)}`);
    if (p.remove.length) detail(`Out: ${list(p.remove)}`);
  } else if (p.members.length) detail(list(p.members));
  $('ruleSave').disabled = !rules.length;
  $('ruleTemplate').disabled = !rules.length;
}

async function saveRulesFlow() {
  const rules = editorRules();
  if (!rules.length) return;
  const auto = $('ruleAuto').checked;
  $('ruleSave').disabled = true;
  try {
    const tree = Luna.folderTree(session);
    if (editor.gid) {
      const group = session.groups.byId(editor.gid);
      if (!group) throw new Error('The group is gone.');
      const r = await S.saveRules(luna, session, group, { rules, auto }, { tree, facts: smartFacts(tree) });
      smartDefs[group.id] = r.def;
      previews = previews.filter((p) => p.id !== group.id);
      renderSmartBar();
      const n = r.plan.add.length + r.plan.remove.length;
      say(`${group.name.value} is smart: ${r.plan.add.length} in, ${r.plan.remove.length} out${n ? ' (one undo step)' : ''}.`, 'ok');
    } else {
      const r = await S.createSmartGroup(luna, session, { name: $('ruleName').value, attributes: linksIn($('ruleLinks')), def: { rules, auto } }, { tree, facts: smartFacts(tree) });
      smartDefs[r.id] = r.def;
      say(`Made the smart group ${r.name} with ${plural(r.members.length, 'member')}. One undo step ("${S.NEW_NAME}").`, 'ok');
    }
    closeRulesPanel();
  } catch (e) {
    say(e.message.startsWith('Saved.') ? e.message : `Couldn't save: ${e.message}`, e.message.startsWith('Saved.') ? 'warn' : 'err');
    if (e.message.startsWith('Saved.')) {
      smartDefs = await S.loadDefs(session).catch(() => smartDefs);
      closeRulesPanel();
    }
  } finally {
    $('ruleSave').disabled = false;
  }
  render();
}

async function saveTemplateFlow() {
  const rules = editorRules();
  if (!rules.length) return;
  const suggest = editor.gid ? session.groups.byId(editor.gid)?.name.value : $('ruleName').value.trim() || editor.tplName || '';
  const name = await ask('Save as template', { text: 'Templates are kept in your LUNA preferences and work in every session. Folder conditions find the folder by its path there.', input: suggest ?? '', ok: 'Save' });
  if (name === null || !name.trim()) return;
  try {
    const exists = settings.templates.some((t) => t.name.toLowerCase() === name.trim().toLowerCase());
    settings.templates = S.addTemplate(settings.templates, name, rules);
    saveSettings();
    fillTemplateChips();
    say(`${exists ? 'Replaced' : 'Saved'} the template ${name.trim()}.`, 'ok');
  } catch (e) {
    say(e.message, 'warn');
  }
}

// ---- Groups from folders (spec 6) ---------------------------------------------------------------------

let folderPicks = new Map(); // folder id -> { pick, below }

function openFoldersPanel() {
  if (!session) return;
  $('newPanel').hidden = true;
  $('rulesPanel').hidden = true;
  $('presetPanel').hidden = true;
  folderPicks = new Map();
  fillLinkToggle($('folderLinks'), settings.defaultLinks);
  $('keepInSync').checked = settings.keepInSync;
  fillFolderList();
  $('foldersPanel').hidden = false;
  $('folderList').querySelector('input')?.focus();
}

function closeFoldersPanel() {
  $('foldersPanel').hidden = true;
  $('more').focus();
}

function fillFolderList() {
  for (const b of $('folderNames').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === settings.folderNames));
  const choices = S.folderChoices(session, { nameStyle: settings.folderNames });
  const box = $('folderList');
  box.replaceChildren();
  if (!choices.length) {
    const d = document.createElement('div');
    d.className = 'fl detail';
    d.textContent = 'This session has no folders.';
    box.appendChild(d);
  }
  for (const c of choices) {
    if (!folderPicks.has(c.id)) folderPicks.set(c.id, { pick: c.pick, below: false });
    const st = folderPicks.get(c.id);
    const row = document.createElement('div');
    row.className = 'fl';
    row.style.paddingLeft = `${c.depth * 16}px`;
    const lab = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = st.pick;
    cb.onchange = () => {
      st.pick = cb.checked;
      countPicks();
    };
    const nm = document.createElement('span');
    nm.className = 'fname';
    nm.textContent = c.name;
    lab.append(cb, nm);
    const det = document.createElement('span');
    det.className = 'fdet';
    const n = st.below ? c.below : c.direct;
    det.textContent = `${plural(n, 'track')} · ${c.existing ? `adds to ${c.groupName}` : `new group ${c.groupName}`}`;
    row.append(lab, det);
    if (c.below > c.direct) {
      const sub = document.createElement('label');
      sub.className = 'fsub';
      const sb = document.createElement('input');
      sb.type = 'checkbox';
      sb.checked = st.below;
      sb.onchange = () => {
        st.below = sb.checked;
        fillFolderList();
      };
      sub.append(sb, document.createTextNode(` subfolders (${c.below})`));
      sub.title = 'Also take in the tracks in its subfolders';
      row.appendChild(sub);
    }
    box.appendChild(row);
  }
  countPicks();
}

function countPicks() {
  const n = [...folderPicks.values()].filter((p) => p.pick).length;
  $('foldersWho').textContent = n ? plural(n, 'folder') : 'No folders picked';
  $('foldersMake').disabled = !n;
}

async function makeFromFolders() {
  const picks = [...folderPicks].filter(([, p]) => p.pick).map(([id, p]) => ({ id, below: p.below }));
  if (!picks.length) return;
  $('foldersMake').disabled = true;
  try {
    const r = await S.makeGroupsFromFolders(luna, session, picks, {
      attributes: linksIn($('folderLinks')),
      nameStyle: settings.folderNames,
      keepInSync: $('keepInSync').checked,
    });
    smartDefs = await S.loadDefs(session);
    closeFoldersPanel();
    const made = r.made.filter((m) => !m.existed);
    const filled = r.made.filter((m) => m.existed);
    const parts = [];
    if (made.length) parts.push(`Made ${made.map((m) => m.name).join(', ')}`);
    const grew = filled.filter((m) => m.added.length);
    const same = filled.filter((m) => !m.added.length);
    if (grew.length) parts.push(`added to ${grew.map((m) => `${m.name} (${m.added.length})`).join(', ')}`);
    if (same.length) parts.push(`${same.map((m) => m.name).join(', ')} already had ${same.length === 1 ? 'its' : 'their'} tracks`);
    if ($('keepInSync').checked && r.made.length) parts.push('kept in sync with their folders');
    if (r.skipped.length) parts.push(`skipped ${plural(r.skipped.length, 'folder')} (${r.skipped.map((x) => x.reason).join('; ')})`);
    say(`${parts.join('; ')}. One undo step ("${S.FROM_FOLDERS_NAME}").`, r.skipped.length ? 'warn' : 'ok');
  } catch (e) {
    say(`Couldn't make the groups: ${e.message}`, 'err');
  } finally {
    $('foldersMake').disabled = false;
  }
  render();
}

// ---- Presets from session templates (spec 7.4) ---------------------------------------------------------

let presetStore = P.normalizeStore(null); // { presets, byTemplate }, in LUNA's preferences
let templates = []; // LUNA's session templates: [{ uid, name }]
let mixInfo = { templateUid: null, templateName: null, at: null }; // what Session Prep recorded here
let presetBusy = false;
let presetAgain = false; // New Mix finished while something else was going on
let presetRows = []; // the build panel's choices, each with `pick`
let presetNameTyped = false;

async function loadPresets() {
  presetStore = await P.loadStore(luna, ADDON_ID).catch(() => presetStore);
}
/** Change the stored list, starting from what LUNA holds now. Throws when it can't be saved. */
async function changePresets(fn) {
  const next = fn(await P.loadStore(luna, ADDON_ID));
  await P.saveStore(luna, ADDON_ID, next);
  presetStore = next;
}
async function loadTemplates() {
  const rows = await luna.workspace.templates().catch(() => []);
  templates = rows.map((r) => ({ uid: P.uidKey(r.uid), name: r.name })).sort((a, b) => a.name.localeCompare(b.name));
}
const templateName = (uid) => templates.find((t) => t.uid === P.uidKey(uid))?.name ?? null;

/** The template this session is, or was made from (as far as anyone recorded it). -> uid | null */
function sessionTemplate() {
  const own = P.uidKey(session?.sessionPackageUid.value);
  if (own && templates.some((t) => t.uid === own)) return own;
  return mixInfo.templateUid ? P.uidKey(mixInfo.templateUid) : null;
}

/** Template choices for a menu: none, LUNA's templates, and `uid` even when LUNA doesn't list it. */
function fillTemplates(sel, uid) {
  sel.replaceChildren(new Option('No template', ''));
  for (const t of templates) sel.appendChild(new Option(t.name, t.uid));
  if (uid && !templates.some((t) => t.uid === uid)) sel.appendChild(new Option(uid === P.uidKey(mixInfo.templateUid) && mixInfo.templateName ? mixInfo.templateName : 'A template LUNA can\'t find', uid));
  sel.value = uid ?? '';
}

async function openPresetPanel() {
  if (!session) return;
  const s = session;
  await Promise.all([loadTemplates(), loadPresets()]);
  if (s !== session) return;
  for (const id of ['newPanel', 'rulesPanel', 'foldersPanel']) $(id).hidden = true;
  const uid = sessionTemplate();
  fillTemplates($('presetTemplate'), uid);
  presetNameTyped = false;
  suggestPresetName();
  presetRows = [];
  fillPresetList({ fresh: true });
  $('presetPanel').hidden = false;
  $('presetName').focus();
}

function suggestPresetName() {
  if (presetNameTyped) return;
  const uid = $('presetTemplate').value;
  $('presetName').value = P.presetFor(presetStore, uid)?.name ?? (uid ? $('presetTemplate').selectedOptions[0].textContent : session.name.value ?? '');
  countPreset();
}

function closePresetPanel() {
  $('presetPanel').hidden = true;
  $('more').focus();
}

/** Read the session's folders again, keeping ticks, links and subfolders already changed. */
function fillPresetList({ fresh = false } = {}) {
  const was = new Map(fresh ? [] : presetRows.map((c) => [c.key, c]));
  presetRows = P.presetChoices(session, { defs: smartDefs, colors, nameStyle: settings.folderNames, defaultLinks: settings.defaultLinks }).map((c) => {
    const old = was.get(c.key);
    return { ...c, pick: old?.pick ?? true, links: old?.links ?? c.links, below: old?.below ?? c.below };
  });
  for (const b of $('presetNames').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === settings.folderNames));
  const box = $('presetList');
  box.replaceChildren();
  if (!presetRows.length) {
    const d = document.createElement('div');
    d.className = 'fl detail';
    d.textContent = 'This session has no folders or smart groups.';
    box.appendChild(d);
  }
  for (const c of presetRows) box.appendChild(presetRow(c));
  countPreset();
}

function presetRow(c) {
  const row = document.createElement('div');
  row.className = 'fl';
  row.style.paddingLeft = `${c.depth * 16}px`;
  const lab = document.createElement('label');
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = c.pick;
  cb.onchange = () => {
    c.pick = cb.checked;
    countPreset();
  };
  const chip = document.createElement('span');
  chip.className = 'pchip';
  chip.style.background = c.color === null ? 'var(--luna-list-tools-field)' : F.hex(c.color);
  const nm = document.createElement('span');
  nm.className = 'fname';
  nm.textContent = c.name;
  lab.append(cb, chip, nm);
  const det = document.createElement('span');
  det.className = 'fdet';
  const describe = () => {
    const parts = [];
    if (c.kind === 'smart') parts.push('smart group');
    else if (c.groupName !== c.name) parts.push(`group ${c.groupName}`);
    if (c.rules) parts.push(c.rules.map(S.describeRule).join('; or '));
    else if (c.hasSubfolders && !c.below && !c.direct) parts.push('only holds folders: stays empty without subfolders');
    det.textContent = parts.join(' · ');
    det.title = det.textContent;
  };
  describe();
  row.append(lab, det);
  if (c.hasSubfolders && !c.rules) {
    const sub = document.createElement('label');
    sub.className = 'fsub';
    sub.title = 'Also take in the tracks in its subfolders';
    const sb = document.createElement('input');
    sb.type = 'checkbox';
    sb.checked = c.below;
    sb.onchange = () => {
      c.below = sb.checked;
      describe();
    };
    sub.append(sb, document.createTextNode(' subfolders'));
    row.appendChild(sub);
  }
  const links = document.createElement('div');
  links.className = 'links flat';
  links.setAttribute('role', 'group');
  links.setAttribute('aria-label', `${c.groupName} links`);
  for (const a of G.ATTRS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = G.LETTER[a];
    b.title = `${G.ATTR_LABEL[a]} link`;
    b.setAttribute('aria-label', `${G.ATTR_LABEL[a]} link`);
    b.setAttribute('aria-pressed', String(c.links.includes(a)));
    b.onclick = () => {
      const next = G.toggledLinks(c.links, a);
      c.links = next;
      b.setAttribute('aria-pressed', String(next.includes(a)));
    };
    links.appendChild(b);
  }
  row.appendChild(links);
  return row;
}

function countPreset() {
  const n = presetRows.filter((c) => c.pick).length;
  const name = $('presetName').value.trim();
  const replaces = name && P.find(presetStore, name);
  $('presetWho').textContent = `${n ? plural(n, 'group') : 'No groups picked'}${replaces ? ` · replaces the preset ${replaces.name}` : ''}`;
  $('presetSave').disabled = !n || !name;
}

function pickAllPresets(on) {
  for (const c of presetRows) c.pick = on;
  for (const cb of $('presetList').querySelectorAll('.fl > label:first-child input')) cb.checked = on;
  countPreset();
}

async function savePreset() {
  const name = $('presetName').value.trim();
  const uid = $('presetTemplate').value || null;
  $('presetSave').disabled = true;
  try {
    const preset = P.buildPreset(name, presetRows.filter((c) => c.pick), Luna.folderTree(session));
    if (!preset) throw new Error('pick at least one folder');
    await changePresets((st) => P.putPreset(st, preset, uid));
    // Built in a mix that was just made: that mix is settled, it's only for the next ones.
    if (mixInfo.at) await P.writeMark(session, mixInfo.at).catch(() => undefined);
    closePresetPanel();
    const where = uid ? `New mixes from ${$('presetTemplate').selectedOptions[0].textContent} ${settings.autoPreset ? 'get it by themselves' : 'can use it (••• > Apply preset)'}.` : 'Apply it from Settings; pick a template there to have new mixes get it.';
    say(`Saved preset ${preset.name} with ${plural(preset.groups.length, 'group')}. ${where}`, 'ok');
  } catch (e) {
    say(`Couldn't save the preset: ${e.message}`, 'err');
    countPreset();
  }
  renderPresets();
}

function presetReport(name, r) {
  const parts = [];
  if (r.made.length) parts.push(`made ${plural(r.made.length, 'group')}`);
  if (r.updated.length) parts.push(`took over ${r.updated.length}`);
  if (r.skipped.length) parts.push(`skipped ${r.skipped.map((x) => `${x.name} (${x.reason})`).join(', ')}`);
  const steps = r.relinked.length ? ` Changed links on ${M.list(r.relinked)} (an undo step each).` : '';
  return `Preset ${name}: ${parts.join(', ') || 'nothing to do'}.${steps}`;
}

/** The work of applying, with the smart updater held off meanwhile. */
async function runPreset(preset) {
  const s = session;
  smartBusy = true;
  try {
    const tree = Luna.folderTree(s);
    const defs = await S.loadDefs(s);
    return await P.applyPreset(luna, s, preset, { tree, facts: F.allFacts(s, { tree, autoSort }), defs, folderColors: settings.folderColors, allowRecreate: settings.allowRecreate });
  } finally {
    smartBusy = false;
    if (s === session) {
      smartDefs = await S.loadDefs(s).catch(() => smartDefs);
      colors = await G.loadColors(s).catch(() => colors);
      warningsKey = null;
      render();
    }
  }
}

async function applyPresetByHand(name) {
  const preset = P.find(presetStore, name);
  if (!session || !preset) return;
  if (presetBusy || smartBusy) return say('Still updating groups. Try again in a moment.', 'warn');
  const tree = Luna.folderTree(session);
  const { jobs, skipped } = P.planPreset(session, preset, { tree, facts: smartFacts(tree), defs: smartDefs });
  const taken = jobs.filter((j) => j.existing).map((j) => j.existing.name.value);
  const text = [
    `Makes ${plural(jobs.length - taken.length, 'smart group')}.`,
    taken.length ? `Takes over ${M.list(taken)}: rules, links and color from the preset; extra tracks in plain groups stay.` : '',
    skipped.length ? `Skips ${M.list(skipped.map((x) => x.name))} (no matching folder here).` : '',
  ].filter(Boolean).join(' ');
  const s = session;
  if (!jobs.length) return say(`Preset ${preset.name}: none of its folders are in this session.`, 'warn');
  if (!(await ask(`Apply preset ${preset.name}?`, { text, ok: 'Apply' })) || s !== session) return;
  presetBusy = true;
  try {
    const r = await runPreset(preset);
    if (s !== session) return;
    if (mixInfo.at) await P.writeMark(s, mixInfo.at).catch(() => undefined);
    say(presetReport(preset.name, r), r.skipped.length ? 'warn' : 'ok');
  } catch (e) {
    say(`Couldn't apply ${preset.name}: ${e.message}`, 'err');
  } finally {
    presetBusy = false;
    if (presetAgain) autoApplyPreset();
  }
}

/**
 * New Mix finished here (or this session was just bound): apply its template's preset, once. The
 * mark is written first, so a second Group Manager page (window and editor) leaves it alone.
 */
async function autoApplyPreset() {
  const s = session;
  if (!s) return;
  if (presetBusy) {
    presetAgain = true;
    return;
  }
  presetBusy = true;
  presetAgain = false;
  let marked = false;
  let preset = null;
  try {
    const mix = await P.readNewMix(s);
    if (s !== session) return;
    mixInfo = mix;
    if (!mix.at) return;
    await loadPresets();
    const pick = async () => P.autoPreset(presetStore, { mix, mark: await P.readMark(s), packageUid: s.sessionPackageUid.value, enabled: settings.autoPreset });
    if (!(await pick())) return;
    // Wait for the smart updater and for playback to stop (bindPresets asks again then).
    for (let i = 0; smartBusy && i < 100; i++) await new Promise((r) => setTimeout(r, 100));
    if (s !== session || s.transport.playing.value === true) return;
    await s.buses.membersReady?.();
    await s.tracks.membersReady?.();
    preset = await pick();
    if (!preset || s !== session) return;
    await P.writeMark(s, mix.at);
    marked = true;
    autoSort = await F.readAutoSort(s).catch(() => autoSort);
    const r = await runPreset(preset);
    if (s === session) {
      say(`New mix${mix.templateName ? ` from ${mix.templateName}` : ''}. ${presetReport(preset.name, r)}`, r.skipped.length ? 'warn' : 'ok');
      clearTimeout(messageTimer); // nobody may be looking yet: it stays until the next message
    }
  } catch (e) {
    // Not tried again by itself (it may be half done): the menu applies it by hand.
    if (s === session && (marked || preset)) say(`Couldn't apply the template's preset: ${e.message}. Try ••• > Apply preset.`, 'err');
  } finally {
    presetBusy = false;
    if (presetAgain) autoApplyPreset();
  }
}

function bindPresets() {
  keep(P.watchNewMix(session, autoApplyPreset));
  keep(session.transport.playing.onChange(() => session.transport.playing.value === false && autoApplyPreset()));
  autoApplyPreset();
}

/** Settings > Presets: one row per preset with its template, Apply, Rename and Delete. */
function renderPresets() {
  $('autoPreset').checked = settings.autoPreset;
  const box = $('presetRows');
  box.replaceChildren();
  if (!presetStore.presets.length) {
    const p = document.createElement('p');
    p.className = 'note';
    p.textContent = 'No presets yet. Open your template, then ••• > Build preset from template.';
    box.appendChild(p);
  }
  const change = async (fn, done) => {
    try {
      await changePresets(fn);
      say(done, 'ok');
    } catch (e) {
      say(`Couldn't change the preset: ${e.message}`, 'err');
    }
    renderPresets();
  };
  for (const p of presetStore.presets) {
    const row = document.createElement('div');
    row.className = 'prow';
    const nm = document.createElement('span');
    nm.className = 'pname';
    nm.textContent = p.name;
    nm.title = p.groups.map((g) => `${g.name} (${G.linkLetters(g.links)})`).join('\n');
    const n = document.createElement('span');
    n.className = 'detail';
    n.textContent = plural(p.groups.length, 'group');
    row.append(nm, n);
    // A preset can serve several templates; each shows as a button that detaches it.
    const tpl = document.createElement('div');
    tpl.className = 'chips';
    const mine = Object.keys(presetStore.byTemplate).filter((u) => presetStore.byTemplate[u] === p.name);
    for (const u of mine) {
      const b = document.createElement('button');
      b.type = 'button';
      const t = templateName(u) ?? (u === P.uidKey(mixInfo.templateUid) ? mixInfo.templateName : null) ?? 'Missing template';
      b.textContent = `${t} ×`;
      b.setAttribute('aria-label', `Detach ${p.name} from ${t}`);
      b.title = `New mixes from ${t} get this preset. Click to detach.`;
      b.onclick = () => change((st) => P.attach(st, u, null), `${p.name} is no longer attached to ${t}.`);
      tpl.appendChild(b);
    }
    const free = templates.filter((t) => !mine.includes(t.uid));
    if (free.length) {
      const sel = document.createElement('select');
      sel.className = 'field';
      sel.setAttribute('aria-label', `Attach ${p.name} to a template`);
      sel.appendChild(new Option('Attach to template…', ''));
      for (const t of free) sel.appendChild(new Option(presetStore.byTemplate[t.uid] ? `${t.name} (now ${presetStore.byTemplate[t.uid]})` : t.name, t.uid));
      sel.onchange = () => sel.value && change((st) => P.attach(st, sel.value, p.name), `${p.name} is attached to ${templateName(sel.value)}.`);
      tpl.appendChild(sel);
    }
    row.appendChild(tpl);
    const btn = (label, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tbtn';
      b.textContent = label;
      b.setAttribute('aria-label', `${label} ${p.name}`);
      b.onclick = fn;
      row.appendChild(b);
      return b;
    };
    btn('Apply', () => applyPresetByHand(p.name)).disabled = !session;
    btn('Rename', async () => {
      const to = await ask('Rename preset', { input: p.name, ok: 'Rename' });
      if (to) change((st) => P.renamePreset(st, p.name, to), `Renamed to ${to}.`);
    });
    btn('Delete', async () => {
      if (await ask(`Delete preset ${p.name}?`, { text: 'Groups already made from it stay.', ok: 'Delete' })) change((st) => P.removePreset(st, p.name), `Deleted preset ${p.name}.`);
    });
    box.appendChild(row);
  }
}

async function refreshPresets() {
  if (!luna) return renderPresets();
  await Promise.all([loadTemplates(), loadPresets()]);
  renderPresets();
}

// ---- The first-run tour (tutorial.js) -----------------------------------------------------------

let tourRunner = null;
let tourReady = false; // preferences are loaded, so tutorialSeen is LUNA's answer, not the cache's
/** ••• > Take the tour and Settings > Help start it again. */
function tour() {
  tourRunner ??= GMTour.create({
    before: () => {
      closeMenu();
      if (viewing('settings') || mainView !== 'grid') showView('grid');
    },
    onDone: () => {
      if (settings.tutorialSeen) return;
      settings.tutorialSeen = true;
      saveSettings();
    },
  });
  return tourRunner;
}
/** The first time the window shows a session's grid. */
function maybeFirstTour() {
  if (!tourReady || settings.tutorialSeen || tourRunner?.running || !session || dialogOpen) return;
  tourReady = false;
  requestAnimationFrame(() => tour().start());
}

// ---- Header height: drag the bottom edge of the header band (the user's ask, 2026-12-13) -----------

const HEAD_DEFAULT = 222;
const HEAD_MAX = 480;
let resizingHead = false;
let headMin = 200; // what the header needs besides the name; measured once a header is drawn

/** Kept within what the header needs and HEAD_MAX, and a third of the window at least for the rows. */
function clampHead(h) {
  const room = Math.max(headMin, Math.min(HEAD_MAX, window.innerHeight - 160));
  return Math.round(Math.min(room, Math.max(headMin, h)));
}
function applyHead() {
  const th = $('grid').querySelector('th.col');
  const name = th?.querySelector('.gname');
  // Everything but the name has a fixed size: the name keeps at least 40 px.
  if (name && th.offsetHeight) headMin = Math.max(160, th.offsetHeight - name.offsetHeight + 40);
  const h = clampHead(settings.headHeight ?? HEAD_DEFAULT);
  document.documentElement.style.setProperty('--head', `${h}px`);
  return h;
}

function headGrip(inCorner) {
  const g = document.createElement('div');
  g.className = 'headgrip';
  g.title = 'Drag to make the group names taller or shorter. Double-click: back to the standard height.';
  if (inCorner) {
    g.tabIndex = 0;
    g.dataset.focus = 'headgrip';
    g.setAttribute('role', 'separator');
    g.setAttribute('aria-orientation', 'horizontal');
    g.setAttribute('aria-label', 'Header height');
    g.setAttribute('aria-valuenow', String(parseInt(getComputedStyle(document.documentElement).getPropertyValue('--head'), 10) || HEAD_DEFAULT));
    g.onkeydown = (e) => {
      const step = { ArrowDown: 10, ArrowUp: -10 }[e.key];
      if (!step) return;
      e.preventDefault();
      setHead(applyHead() + step * (e.shiftKey ? 3 : 1));
    };
  }
  g.ondblclick = (e) => {
    e.stopPropagation();
    setHead(null);
  };
  g.onclick = (e) => e.stopPropagation(); // not a click on the group
  g.onpointerdown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    resizingHead = true;
    const y0 = e.clientY;
    const h0 = applyHead();
    document.body.classList.add('resizing-head');
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      const h = clampHead(h0 + ev.clientY - y0);
      settings.headHeight = h;
      document.documentElement.style.setProperty('--head', `${h}px`);
    };
    const stop = (ev) => {
      if (ev?.pointerId !== undefined && ev.pointerId !== e.pointerId) return;
      window.removeEventListener('pointermove', move);
      for (const t of ['pointerup', 'pointercancel', 'blur']) window.removeEventListener(t, stop);
      document.body.classList.remove('resizing-head');
      // Let a click that follows the release land before the headers can be dragged again.
      setTimeout(() => (resizingHead = false));
      setHead(settings.headHeight);
    };
    window.addEventListener('pointermove', move);
    for (const t of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(t, stop);
  };
  return g;
}

/** null: the standard height. Saved in LUNA's preferences, like the other settings. */
function setHead(h) {
  settings.headHeight = h === null ? null : clampHead(h);
  if (settings.headHeight === HEAD_DEFAULT) settings.headHeight = null;
  saveSettings();
  const now = applyHead();
  $('grid').querySelector('.headgrip[role="separator"]')?.setAttribute('aria-valuenow', String(now));
}

// ---- Strips (spec 8.1): trim, mute, solo and level per group ----------------------------------------------

const TRIM_TAPER = Luna.Taper.named('+12'); // the strip's fader travels like LUNA's
let trims = {}; // group id -> { db, held }: where each strip stands, stored with the session
let trimLogs = new Map(); // group id -> its trims, to follow LUNA's undo and redo
const trimOf = (gid) => trims[gid] ?? T.NO_TRIM;
let stripOffs = []; // listeners of the strips on screen; meters are only followed while they show
let stripKey = null; // what the strips were built from
let stripGen = 0;
let trimming = null; // the drag under way: { trim, cancel }
const stripsLoaded = new WeakSet(); // channels whose controls have been read

const stripsShowing = () => viewing('strips') && document.visibilityState !== 'hidden';
const dbText = (v) => v <= -90 ? '−∞' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`;

function clearStrips() {
  trimming?.cancel();
  stripGen++;
  stripKey = null;
  for (const off of stripOffs) off();
  stripOffs = [];
}

/** Tracks outside the group that LUNA moves along (other Mix groups, selection grouping). */
function alsoMoves(g) {
  const members = new Set(g.members.value ?? []);
  const state = M.contextState(session);
  const out = new Set();
  for (const id of members) for (const x of M.localAffected(session, id, 'mix', state)) if (!members.has(x)) out.add(x);
  return [...out].map((id) => (session.tracks.byId(id) ?? session.buses.byId(id))?.name.value).filter(Boolean);
}

async function renderStrips() {
  if (trimming) return; // never rebuild under a drag; it ends with a render
  if (!session || !stripsShowing()) {
    if (stripKey !== null || stripOffs.length) clearStrips();
    if (!session) {
      $('strips').replaceChildren();
      $('stripsEmpty').hidden = false;
      $('stripsEmpty').textContent = luna ? 'Open a session in LUNA.' : `Group Manager is ${statusText}`;
    }
    return;
  }
  const filter = $('filter').value.trim().toLowerCase();
  const on = G.groupsOn(session);
  const list = cache.cols
    .map((c, i) => ({ id: c.id, g: session.groups.byId(c.id), name: c.name, color: groupColorValue(c.id, i), on: on ? on.has(c.id) : null }))
    .filter((x) => x.g && (!filter || x.name.toLowerCase().includes(filter)))
    .map((x) => ({ ...x, chans: T.channelsOf(session, x.g), also: alsoMoves(x.g) }));
  const key = JSON.stringify([session.uid, list.map((x) => [x.id, x.name, x.color, x.on, x.chans.map((ch) => [ch.id, ch.name.value]), x.also])]);
  if (key === stripKey) return;
  clearStrips();
  stripKey = key;
  const gen = stripGen;
  const fresh = [...new Set(list.flatMap((x) => x.chans))].filter((ch) => !stripsLoaded.has(ch));
  if (fresh.length) {
    try {
      await T.loadChannels(fresh);
      fresh.forEach((ch) => stripsLoaded.add(ch));
    } catch (e) {
      if (gen === stripGen) {
        stripKey = null;
        say(`Couldn't read the faders: ${e.message}`, 'err');
      }
      return;
    }
    if (gen !== stripGen) return;
  }
  const focusKey = document.activeElement?.closest?.('#strips') ? document.activeElement.dataset.focus : null;
  const left = $('strips').scrollLeft;
  $('strips').replaceChildren(...list.map(strip));
  $('strips').scrollLeft = left;
  $('stripsEmpty').hidden = list.length > 0;
  $('stripsEmpty').textContent = filter ? 'No group matches the filter.' : 'No groups yet. Make one with + Group.';
  if (focusKey) $('strips').querySelector(`[data-focus="${CSS.escape(focusKey)}"]`)?.focus();
}

function strip(x) {
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const box = el('div', `strip${x.on === false ? ' off' : ''}`);
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', x.name);
  const bar = el('div', 'sbar');
  bar.style.background = F.hex(x.color);
  const name = el('div', 'sname', x.name);
  name.title = `${x.name}\n${x.chans.map((ch) => ch.name.value).join('\n')}`;
  const count = el('div', 'scount', x.on === false ? `${x.chans.length} · off` : plural(x.chans.length, 'member'));
  const read = el('div', 'sread', '0.0');
  read.title = 'How far this strip has moved its members, in dB';

  // The fader holds its place, like a VCA: it says how far it has moved its members.
  const row = el('div', 'sfader');
  const track = el('div', 'strack');
  track.tabIndex = x.chans.length ? 0 : -1;
  track.dataset.focus = `trim:${x.id}`;
  track.setAttribute('role', 'slider');
  track.setAttribute('aria-orientation', 'vertical');
  track.setAttribute('aria-label', `${x.name} trim, dB`);
  track.setAttribute('aria-valuemin', String(T.FLOOR));
  track.setAttribute('aria-valuemax', String(TRIM_TAPER.maxDb));
  track.setAttribute('aria-disabled', String(!x.chans.length));
  track.title = 'Drag to move every member by the same dB (Shift: fine). Arrow keys: 0.5 dB, with Shift 0.1 dB. Double-click: back to 0. Right-click: more.';
  const thumb = el('div', 'sthumb');
  const zero = el('div', 'szero');
  zero.style.top = `calc(9px + (100% - 18px) * ${1 - TRIM_TAPER.toNormalized(0)})`;
  track.append(zero, thumb);
  const meter = el('div', 'smeter');
  const fill = el('div', 'sfill');
  meter.appendChild(fill);
  meter.title = 'Level of the loudest member. Click to clear the clip light.';
  row.append(track, meter);

  // Always there, so nothing shifts when it has something to say.
  const note = el('div', 'snote');
  const idleNote = () => {
    note.textContent = x.also.length ? `+${x.also.length} also move` : '';
    note.title = x.also.length ? `LUNA moves these along, through other groups or the selection:\n${x.also.join('\n')}` : '';
  };
  idleNote();
  const show = (db, limited = []) => {
    thumb.style.top = `calc((100% - 18px) * ${1 - TRIM_TAPER.toNormalized(db)})`;
    read.textContent = dbText(db);
    track.setAttribute('aria-valuenow', String(db));
    track.setAttribute('aria-valuetext', `${dbText(db)} dB`);
    if (limited.length) {
      note.textContent = `${limited.length} at max`;
      note.title = `At the top of the fader: ${limited.map((ch) => ch.name.value).join(', ')}`;
    } else idleNote();
  };
  const rest = () => show(trimOf(x.id).db);
  rest();
  const s = session;
  const keepTrim = (state) => {
    trims[x.id] = state;
    T.saveTrim(s, x.id, state).catch((e) => say(`Couldn't store where ${x.name}'s fader is: ${e.message}`, 'err'));
  };
  let nudging = false; // a trim is being finished: no new one until the strip knows where it is
  const finish = async (trim, db) => {
    const from = trimOf(x.id);
    nudging = true;
    const limited = trim.limited.map((ch) => ch.name.value);
    try {
      const r = await trim.end();
      if (s !== session || !r || db === from.db) return;
      if (!trimLogs.has(x.id)) trimLogs.set(x.id, T.createLog());
      T.logTrim(trimLogs.get(x.id), from, r);
      keepTrim(r.state);
      say(`${x.name} at ${dbText(db)} dB.${limited.length ? ` At the top of the fader: ${M.list(limited)}.` : ''}`, limited.length ? 'warn' : 'ok');
    } catch (e) {
      say(`Couldn't trim ${x.name}: ${e.message}`, 'err');
    } finally {
      nudging = false;
      rest();
    }
  };
  const goTo = async (db) => {
    if (nudging || trimming || !x.chans.length || db === trimOf(x.id).db) return;
    const trim = T.beginTrim(x.chans, trimOf(x.id));
    trim.move(db);
    show(db, trim.limited);
    await finish(trim, db);
  };
  track.ondblclick = () => goTo(0);
  const stripMenu = (px, py) =>
    openMenu({
      x: px,
      y: py,
      trigger: track,
      label: `${x.name} strip`,
      build: (m, item) => {
        const at0 = trimOf(x.id).db === 0;
        item('Back to 0 dB (moves the tracks)', () => goTo(0)).disabled = at0 || !x.chans.length;
        item('Call this 0 dB (tracks stay)', () => {
          trimLogs.delete(x.id); // an undo from here on is about levels measured from the new 0
          keepTrim(T.NO_TRIM);
          rest();
          say(`${x.name}'s fader is at 0 again. Nothing moved.`, 'ok');
        }).disabled = at0;
      },
    });
  row.oncontextmenu = (e) => {
    e.preventDefault();
    if (!trimming) stripMenu(e.clientX, e.clientY);
  };
  track.onpointerdown = (e) => {
    if (e.button !== 0 || e.ctrlKey || trimming || nudging || !x.chans.length) return;
    e.preventDefault();
    track.focus();
    const trim = T.beginTrim(x.chans, trimOf(x.id));
    const h = Math.max(40, track.clientHeight - thumb.offsetHeight);
    let y = e.clientY;
    let db = trimOf(x.id).db;
    let pos = TRIM_TAPER.toNormalized(db);
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      if (ev.clientY === y) return;
      pos = Math.max(0, Math.min(1, pos + ((y - ev.clientY) / h) * (ev.shiftKey ? 0.2 : 1)));
      y = ev.clientY;
      const raw = TRIM_TAPER.toDb(pos);
      const next = raw <= -90 ? T.FLOOR : Math.round(raw * 10) / 10 || 0;
      if (next === db) return;
      db = next;
      trim.move(db);
      show(db, trim.limited);
    };
    const stop = (ev) => {
      if (!trimming || (ev?.pointerId !== undefined && ev.pointerId !== e.pointerId)) return;
      trimming = null;
      window.removeEventListener('pointermove', move);
      for (const t of ['pointerup', 'pointercancel', 'blur']) window.removeEventListener(t, stop);
      track.removeEventListener('lostpointercapture', stop);
      box.classList.remove('active');
      finish(trim, db);
      render();
    };
    trimming = { trim, cancel: () => stop() };
    box.classList.add('active');
    window.addEventListener('pointermove', move);
    for (const t of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(t, stop);
    track.addEventListener('lostpointercapture', stop);
    try {
      track.setPointerCapture(e.pointerId);
    } catch {
      /* the pointer is already gone; the window listeners end the drag */
    }
  };
  track.onkeydown = (e) => {
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      const r = track.getBoundingClientRect();
      return stripMenu(r.right, r.top);
    }
    const dir = { ArrowUp: 1, ArrowDown: -1 }[e.key];
    if (!dir || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const now = trimOf(x.id).db;
    const next = now <= -90 ? (dir > 0 ? -90 + 0.5 : now) : now + dir * (e.shiftKey ? 0.1 : 0.5);
    goTo(next <= -90 ? T.FLOOR : Math.min(TRIM_TAPER.maxDb, Math.round(next * 10) / 10 || 0));
  };

  // LUNA's undo and redo move the faders; the strip goes with them. A moment's wait, so every
  // member has arrived.
  let checkTimer = null;
  const checkUndo = () => {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(() => {
      if (trimming || nudging) return checkUndo();
      const state = trimLogs.has(x.id) ? T.followUndo(trimLogs.get(x.id), x.chans) : null;
      if (!state) return;
      keepTrim(state);
      rest();
    }, 80);
  };
  stripOffs.push(() => clearTimeout(checkTimer));
  for (const ch of x.chans) stripOffs.push(ch.gain.real.onChange(checkUndo));
  checkUndo(); // an undo while the grid was showing
  // The other Group Manager page (window or editor) moved it.
  const stored = s.storage.context(G.VIEW_CONTEXT).value(x.id, 'trim');
  stripOffs.push(
    stored.onChange(() => {
      if (trimming || nudging || !stored.value) return;
      trims[x.id] = T.normalizeTrim(stored.value);
      rest();
    }),
  );

  const btns = el('div', 'sbtns');
  const paints = [];
  for (const [kind, letter, label] of [['mute', 'M', 'Mute'], ['solo', 'S', 'Solo']]) {
    const b = el('button', kind, letter);
    b.type = 'button';
    b.dataset.focus = `${kind}:${x.id}`;
    b.setAttribute('aria-label', `${label} ${x.name}`);
    let busy = false;
    const paintBtn = () => {
      const st = T.switchState(x.chans, kind);
      b.disabled = st === 'none';
      b.setAttribute('aria-pressed', st === 'mixed' ? 'mixed' : String(st === 'on'));
      b.title = st === 'mixed' ? `Some members are ${kind === 'mute' ? 'muted' : 'soloed'}. Click to ${kind} them all.` : `${label} every member`;
    };
    b.onclick = async () => {
      if (busy || trimming) return;
      busy = true;
      try {
        await T.toggleSwitch(session, x.chans, kind);
      } catch (e) {
        say(`Couldn't ${kind} ${x.name}: ${e.message}`, 'err');
      }
      busy = false;
      paintBtn();
    };
    paintBtn();
    paints.push(paintBtn);
    btns.appendChild(b);
  }
  for (const ch of x.chans) {
    stripOffs.push(ch.mute.real.onChange(paints[0]));
    const solo = ch.controls.byId('solo');
    if (solo) stripOffs.push(solo.real.onChange(paints[1]));
  }

  // Meters push about 30 times a second each: draw at most once a frame, only with transforms.
  let queued = false;
  const draw = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      fill.style.transform = `translateY(${((1 - Math.min(1, T.groupLevel(x.chans))) * 100).toFixed(1)}%)`;
      if (T.groupClips(x.chans)) meter.classList.add('clip');
    });
  };
  meter.onclick = () => meter.classList.remove('clip');
  for (const ch of x.chans) stripOffs.push(ch.meter.onChange(draw), ch.meter.clip.onChange(draw));

  box.append(bar, name, count, read, row, note, btns);
  return box;
}

// ---- Settings tab and troubleshooting -----------------------------------------------------------------

function renderSettings() {
  bindSettingsControls();
  $('asStatus').textContent = F.autoSortStatusText(autoSort);
  const sel = $('check2Group');
  const was = sel.value;
  sel.innerHTML = '';
  for (const g of session?.groups.sorted ?? []) {
    const o = document.createElement('option');
    o.value = g.id;
    o.textContent = g.name.value ?? g.id;
    sel.appendChild(o);
  }
  if (was) sel.value = was;
  $('check2').disabled = !sel.options.length;
}

function out(title, data) {
  $('out').value = `${title}\n${typeof data === 'string' ? data : JSON.stringify(data, null, 2)}`;
}

async function troubleshoot(title, fn) {
  if (!session) return out(title, 'No session open.');
  out(title, 'working…');
  try {
    out(title, await fn());
  } catch (e) {
    out(title, `Error: ${e.code ?? ''} ${e.message}`);
  }
}

function bindTroubleshooting() {
  $('inspectGroups').onclick = () => troubleshoot('Groups (raw)', () => G.inspectGroups(luna, session));
  $('inspectContext').onclick = () => troubleshoot('Edit contexts (raw)', () => G.inspectContexts(luna, session));
  $('inspectTracks').onclick = () =>
    troubleshoot('Selected tracks (raw)', async () => {
      const ids = [...selected].length ? [...selected] : session.context.selectionTracks.value ?? [];
      if (!ids.length) return 'Select tracks first (here or in LUNA).';
      const res = {};
      for (const id of ids) {
        const ch = session.tracks.byId(id) ?? session.buses.byId(id);
        if (ch) res[ch.name.value ?? id] = await luna.raw.get(ch.path, { properties: true, children: false, commands: false }).catch((e) => ({ error: e.message }));
      }
      return res;
    });
  $('copyOut').onclick = async () => {
    try {
      await navigator.clipboard.writeText($('out').value);
    } catch {
      $('out').select();
      document.execCommand('copy');
    }
  };
  $('check1').onclick = () =>
    troubleshoot('Check 1: group commands in one transaction', async () => {
      const ids = selectionForGroup().ids;
      if (ids.length < 2) return 'Select two tracks first (here or in LUNA).';
      return G.checkTransaction(luna, session, ids);
    });
  $('check2').onclick = () =>
    troubleshoot('Check 2: raw set of name and links', async () => {
      const g = session.groups.byId($('check2Group').value);
      if (!g) return 'Pick a group.';
      const r = await G.checkRawSet(luna, session, g);
      return { ...r, note: r.name.ok && r.links.ok ? 'Both accepted. Look at Edit > Undo: four steps (rename, rename back, links, links back)?' : 'Refused: Group Manager will use the delete-and-recreate fallback.' };
    });
  $('checkFaders').onclick = async () => {
    $('checkFaders').disabled = true;
    await troubleshoot('Fader check: moving every member of a group', async () => {
      const g = session.groups.byId($('check2Group').value);
      if (!g) return 'Pick a group in check 2.';
      if (smartBusy || presetBusy) return 'Still updating groups. Try again in a moment.';
      smartBusy = true; // no smart update may add an undo step in between
      try {
        const on = G.groupsOn(session);
        return { groupOn: on ? on.has(g.id) : 'unknown', ...(await T.checkGroupFaders(luna, session, g)) };
      } finally {
        smartBusy = false;
        if (smartAgain) {
          smartAgain = false;
          smartTimer?.poke();
        }
      }
    });
    $('checkFaders').disabled = false;
  };
  $('checkEscapes').onclick = () =>
    troubleshoot('Check 5: does LUNA undo the escapes in a text value?', async () => {
      const g = session.groups.byId($('check2Group').value);
      if (!g) return 'Pick a group (the list in check 2).';
      return G.checkEscapes(luna, session, g);
    });
  $('describeOnOff').onclick = () =>
    troubleshoot('Describe: force_enable_check, selection_groups, groups_suspended, a group', async () => {
      const g = session.groups.byId($('check2Group').value);
      return { ...(await G.describeOnOff(luna, session, g)), note: 'Paste this back. Nothing was changed.' };
    });
  $('recordHide').onclick = () =>
    troubleshoot('Watch LUNA hide a track', async () => {
      const ctxProps = async () => {
        const out = {};
        for (const ctx of ['main', 'editor']) {
          const dump = await luna.raw.get(`/sessions/${session.uid}/contexts/${ctx}`, { properties: true, children: false, commands: false }).catch(() => null);
          const props = dump?.properties ?? dump ?? {};
          out[ctx] = Object.fromEntries(Object.entries(props).filter(([k]) => /hid|show|visib/i.test(k)).map(([k, v]) => [k, v && typeof v === 'object' && 'value' in v ? v.value : v]));
        }
        return out;
      };
      const before = await ctxProps();
      out('Watch LUNA hide a track', 'Recording for 10 s: hide a track in LUNA now, then show it again…');
      const r = await G.recordChanges(luna, session, 10000);
      return { before, after: await ctxProps(), ...r, note: 'Paste this back. It shows which property LUNA changes when it hides a track.' };
    });
  $('recordChanges').onclick = () =>
    troubleshoot('LUNA changes over 10 seconds', async () => {
      let left = 10;
      $('out').value = `Recording: switch a group off (and on) in LUNA now. ${left} s`;
      const tick = setInterval(() => {
        left = Math.max(0, left - 1);
        $('out').value = `Recording: switch a group off (and on) in LUNA now. ${left} s`;
      }, 1000);
      try {
        const r = await G.recordChanges(luna, session, 10000);
        return { ...r, note: 'Paste this back. Nothing was changed.' };
      } finally {
        clearInterval(tick);
      }
    });
  // The hand-made line ladder: each step unlocks the next, for this session only.
  const ladder = () => {
    $('onoff2').disabled = onoffStep < 1;
    $('onoff3').disabled = onoffStep < 2;
    $('onoffUse').disabled = onoffStep < 3 && !settings.groupSwitch;
    $('onoffUse').textContent = settings.groupSwitch ? 'Stop using header switches' : 'Use for header switches';
  };
  ladder();
  const picked = () => session.groups.byId($('check2Group').value);
  $('onoff1').onclick = () =>
    troubleshoot('Step 1: does LUNA keep quotes in a hand-made line?', async () => {
      const g = picked();
      if (!g) return 'Pick a group (the list in check 2).';
      const r = await G.checkRawFrame(luna, session, g);
      onoffStep = r.ok ? Math.max(onoffStep, 1) : 0;
      ladder();
      return r;
    });
  $('onoff2').onclick = async () => {
    const go = await ask('Rewrite the on/off list?', {
      text: "This writes LUNA's list of groups that are on back unchanged, with a hand-made line. If LUNA can't read it, every group switches off and you'll need to switch them back on in LUNA (it isn't an undo step). Best tried on a copy of a session.",
      ok: 'Write it',
    });
    if (!go) return;
    troubleshoot('Step 2: rewrite the on/off list unchanged', async () => {
      const r = await G.checkOnOffRewrite(luna, session);
      onoffStep = r.ok ? Math.max(onoffStep, 2) : 0;
      ladder();
      return r;
    });
  };
  $('onoff3').onclick = () =>
    troubleshoot('Step 3: switch the picked group', async () => {
      const g = picked();
      if (!g) return 'Pick a group (the list in check 2).';
      const r = await G.checkGroupSwitchText(luna, session, g);
      onoffStep = r.ok ? Math.max(onoffStep, 3) : 0;
      ladder();
      render();
      return r;
    });
  $('onoffUse').onclick = () => {
    settings.groupSwitch = !settings.groupSwitch;
    saveSettings();
    ladder();
    render();
    say(settings.groupSwitch ? 'Header switches on: click ON/OFF in a group header to switch it in LUNA (not an undo step).' : 'Header switches off: ON/OFF is shown read-only again.', 'ok');
  };
  $('listCommands').onclick = () =>
    troubleshoot('Commands LUNA offers (for switching groups)', async () => {
      const g = session.groups.byId($('check2Group').value);
      const all = await G.inspectCommands(luna, session, g);
      const groupish = {};
      for (const [k, v] of Object.entries(all)) if (Array.isArray(v)) groupish[k] = v.filter((c) => /group|suspend|enable|activ|toggle/i.test(c));
      return { groupish, all, note: 'Paste this back. Nothing was changed.' };
    });
  $('check34').onclick = () =>
    troubleshoot('Checks 3 and 4: group properties of the edit contexts', async () => {
      const dumps = await G.inspectContexts(luna, session);
      return {
        main: G.groupishProperties(dumps.main),
        editor: G.groupishProperties(dumps.editor),
        groups: session.groups.sorted.map((g) => ({ uid: g.id, name: g.name.value })),
        note: 'Look for selection_groups (the groups that are on) and anything like suspended. Switch a group off in LUNA and run again.',
      };
    });
}

// ---- Session wiring ---------------------------------------------------------------------------------

let bindGen = 0;
let follower = null;

async function bindSession() {
  const gen = ++bindGen;
  clearStrips();
  release();
  onoffStep = 0;
  selected = new Set();
  anchor = null;
  focusGroup = null;
  autoSort = { status: 'none', tracks: {} };
  mixInfo = { templateUid: null, templateName: null, at: null };
  moves = null;
  movesKey = '';
  warningsKey = null;
  showWarn = false;
  groupSel = new Set();
  hiddenLive = null;
  focusState = null;
  pendingShow = null;
  colors = {};
  trims = {};
  trimLogs = new Map();
  smartDefs = {};
  smartKey = null;
  previews = [];
  renderSmartBar();
  $('newPanel').hidden = true;
  $('foldersPanel').hidden = true;
  $('rulesPanel').hidden = true;
  $('presetPanel').hidden = true;
  editor = null;
  session = follower?.current() ?? luna.sessions.current();
  if (!session) {
    setStatus('no session open');
    say('');
    render();
    return;
  }
  const bound = session;
  const stale = () => gen !== bindGen || session !== bound;
  await session.ready();
  await session.buses.load();
  await session.groups.load();
  // Folders listed but not read yet have no folder mode, and their tracks would show at the top.
  await session.buses.membersReady?.();
  await session.tracks.membersReady?.();
  if (stale()) return;
  statusText = session.name.value ?? session.uid;
  say('');

  try {
    autoSort = await F.readAutoSort(session);
  } catch {
    autoSort = { status: 'none', tracks: {} };
  }
  await G.loadGroupsOn(luna, session).catch(() => null);
  try {
    colors = await G.loadColors(session);
    G.pruneColors(session, colors).catch(() => undefined);
  } catch {
    colors = {};
  }
  const stored = await T.loadTrims(session).catch(() => ({}));
  if (stale()) return;
  trims = stored;
  stripKey = null; // strips drawn before this show 0: build them again
  try {
    smartDefs = await S.loadDefs(session);
    if (Object.keys(smartDefs).length) S.pruneDefs(session, smartDefs).then((gone) => gone.forEach((id) => delete smartDefs[id])).catch(() => undefined);
  } catch {
    smartDefs = {};
  }
  if (stale()) return;
  // A session still loading (a new mix from a template) is bound again once LUNA says it's loaded.
  if (session.loaded?.value === false) {
    keep(session.loaded.onChange(() => session.loaded.value === true && gen === bindGen && bindSession()));
  }
  bindSmartUpdates();
  bindPresets();
  render();
  renderSettings();

  // Follow everything LUNA changes: groups, members, links, order, tracks, folders, names, colors.
  const watched = new Set();
  const watchGroup = (g) => {
    for (const p of [g.name, g.attributes, g.order, g.members]) keep(p.onChange(render));
  };
  const watchChannel = (ch) => {
    for (const p of [ch.name, ch.color, ch.folderUid, ch.order, ch.folderMode, ch.instrumentDetermined]) if (p) keep(p.onChange(render));
  };
  const watchAll = () => {
    for (const g of session.groups.items) if (!watched.has(g)) (watched.add(g), watchGroup(g));
    for (const ch of [...session.tracks.items, ...session.buses.items]) if (!watched.has(ch)) (watched.add(ch), watchChannel(ch));
  };
  watchAll();
  keep(session.groups.onChange(() => {
    watchAll();
    // A smart group that's gone keeps its definition until the session is next opened, so an
    // undo (or a rename that remakes the group under the same uid) brings it back smart.
    render();
    if (!$('view-settings').hidden) renderSettings();
  }));
  keep(session.tracks.onChange(() => {
    watchAll();
    for (const id of [...selected]) if (!session.tracks.byId(id) && !session.buses.byId(id)) selected.delete(id);
    render();
  }));
  keep(session.buses.onChange(() => {
    watchAll();
    render();
  }));
  keep(session.context.selectionTracks.onChange(followLunaSelection));
  keep(G.groupsOnProp(session).onChange(render));
  keep(G.watchHidden(luna, session, setHidden));
  refreshHidden();
  // What moves also depends on LUNA's selection grouping and suspended groups.
  keep(session.context.selectionGrouping.onChange(render));
  keep(session.context.property('groups_suspended').onChange(render));
  keep(F.watchAutoSort(session, async () => {
    autoSort = await F.readAutoSort(session).catch(() => autoSort);
    // Auto Sort just ran: update smart groups now (spec 7.2), not after the quiet period.
    smartTimer?.cancel();
    updateSmart();
    render();
    if (!$('view-settings').hidden) renderSettings();
  }));
}

function bindControls() {
  // The new group panel and the warning tints are in the grid.
  $('newGroup').onclick = () => {
    if (!viewing('grid')) showView('grid');
    openNewPanel();
  };
  $('more').onclick = openMoreMenu;
  $('warnBtn').onclick = () => {
    if (viewing('grid')) return toggleWarnings();
    showView('grid');
    toggleWarnings(true);
  };
  $('settingsDone').onclick = () => showView(mainView);
  for (const b of $('viewToggle').querySelectorAll('button')) {
    b.onclick = () => {
      showView(b.dataset.v);
      b.focus();
    };
  }
  $('newCancel').onclick = closeNewPanel;
  $('newCreate').onclick = createFromPanel;
  $('foldersCancel').onclick = closeFoldersPanel;
  $('ruleCancel').onclick = closeRulesPanel;
  $('ruleSave').onclick = saveRulesFlow;
  $('ruleTemplate').onclick = saveTemplateFlow;
  $('ruleAdd').onclick = () => {
    editor?.rules.push({});
    fillRuleList();
  };
  $('ruleName').onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) saveRulesFlow();
  };
  $('foldersMake').onclick = makeFromFolders;
  $('presetSave').onclick = savePreset;
  $('presetCancel').onclick = closePresetPanel;
  $('presetAll').onclick = () => pickAllPresets(true);
  $('presetNone').onclick = () => pickAllPresets(false);
  $('presetTemplate').onchange = suggestPresetName;
  $('presetName').oninput = () => {
    presetNameTyped = true;
    countPreset();
  };
  for (const b of $('presetNames').querySelectorAll('button')) {
    b.onclick = () => {
      settings.folderNames = b.dataset.v;
      saveSettings();
      fillPresetList();
    };
  }
  for (const b of $('folderNames').querySelectorAll('button')) {
    b.onclick = () => {
      settings.folderNames = b.dataset.v;
      saveSettings();
      fillFolderList();
    };
  }
  $('keepInSync').onchange = () => {
    settings.keepInSync = $('keepInSync').checked;
    saveSettings();
  };
  let composing = false;
  $('newName').addEventListener('compositionstart', () => (composing = true));
  $('newName').addEventListener('compositionend', () => (composing = false));
  $('newName').onkeydown = (e) => {
    if (e.key === 'Enter' && !composing && !e.isComposing) createFromPanel();
  };
  $('filter').oninput = render;
  $('gridWrap').addEventListener('click', (e) => {
    if (paint || e.target.closest('td.rowhead, td.cell, th.col, button, input, select, a')) return;
    clearAll();
  });
  $('troubleToggle').onclick = () => {
    const open = $('troubleToggle').getAttribute('aria-expanded') !== 'true';
    $('troubleToggle').setAttribute('aria-expanded', String(open));
    $('trouble').hidden = !open;
  };
  bindSettingsControls();
  bindTroubleshooting();
}

async function connect() {
  bindControls();
  render();
  for (;;) {
    try {
      luna = await Luna.connect();
      break;
    } catch (e) {
      setStatus(e instanceof Luna.NotRunning ? 'waiting for LUNA…' : e.message);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  Luna.bindShortcuts(luna);
  await loadPreferences();
  tourReady = true;
  await Promise.all([loadPresets(), loadTemplates()]);
  bindSettingsControls();
  await luna.sessions.ready();
  follower = G.followSession(luna, () => bindSession());
  // LUNA doesn't always tell this page that another session came forward: ask when it's shown.
  let lastCheck = 0;
  const recheck = () => {
    if (Date.now() - lastCheck < 2000) return;
    lastCheck = Date.now();
    follower.recheck();
    refreshHidden();
  };
  window.addEventListener('focus', recheck);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && recheck());
  document.addEventListener('visibilitychange', renderStrips); // no meters while hidden
  window.addEventListener('resize', () => resizingHead || applyHead());
  document.addEventListener('pointerdown', recheck, { capture: true, passive: true });
  // LUNA can drop this page's connection while it swaps sessions (Session Prep's New Mix). The SDK
  // reconnects by itself; then ask which session is open and bind it again from scratch.
  let dropped = false;
  luna.status.onChange(() => {
    if (luna.status.value === 'disconnected') {
      dropped = true;
      setStatus('reconnecting…');
    } else if (luna.status.value === 'connected' && dropped) {
      dropped = false;
      follower.recheck().then(() => bindSession());
    }
  });
  await bindSession();
}

connect();
