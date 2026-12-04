// Group Manager: the window. Connects to LUNA, follows the focused session, and draws what
// facts.js and groups.js compute. Logic lives in those files (no DOM, tested); this one only
// wires the page. Every onChange listener is kept and released when the session changes.

const $ = (id) => document.getElementById(id);
const ADDON_ID = 'com.ahlstromaudio.group_manager';
const CACHE_KEY = `${ADDON_ID}.settings`;
const G = GMGroups;
const F = GMFacts;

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
function say(text, kind = '') {
  const m = $('message');
  m.textContent = text ?? '';
  m.className = kind;
}

// ---- Settings (LUNA's preferences; web storage is only a cache before LUNA answers) ----------

// groupSwitch: header switches write LUNA's on/off list; on only after the experiment worked.
const DEFAULT_SETTINGS = { syncSelection: true, defaultLinks: ['edit', 'mix'], allowRecreate: true, groupSwitch: false };
let settings = { ...DEFAULT_SETTINGS };

function normalizeSettings(s) {
  const out = { ...DEFAULT_SETTINGS, ...(s && typeof s === 'object' ? s : {}) };
  out.defaultLinks = G.ATTRS.filter((a) => (Array.isArray(out.defaultLinks) ? out.defaultLinks : []).includes(a));
  if (!out.defaultLinks.length) out.defaultLinks = [...DEFAULT_SETTINGS.defaultLinks];
  out.syncSelection = out.syncSelection !== false;
  out.allowRecreate = out.allowRecreate !== false;
  out.groupSwitch = out.groupSwitch === true;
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
  $('syncSelection').checked = settings.syncSelection;
  $('syncSelection').onchange = () => {
    settings.syncSelection = $('syncSelection').checked;
    saveSettings();
  };
  fillLinkToggle($('defaultLinks'), settings.defaultLinks, (on) => {
    settings.defaultLinks = on;
    saveSettings();
  });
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
      const next = linksIn(box).filter((x) => x !== a).concat(pressed ? [a] : []);
      if (!next.length) return say('A group needs at least one link.', 'warn');
      b.setAttribute('aria-pressed', String(pressed));
      onChange?.(linksIn(box));
    };
    box.appendChild(b);
  }
}
const linksIn = (box) => [...box.querySelectorAll('button[data-link]')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.link);

// ---- Views: the grid, or Settings in its place (from the ••• menu) ---------------------------------------

function showView(name) {
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== `view-${name}`;
  if (name === 'settings') {
    renderSettings();
    $('settingsDone').focus();
  } else $('more').focus();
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
  const cols = G.columns(session).map((c) => ({ ...c, memberSet: new Set(c.members) }));
  cache = { tree, rows, cols };
  displayOrder = rows.map((r) => r.id);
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
  line('session', statusText);
  line('counts', cols.length ? `${plural(rows.length, 'row')} · ${plural(cols.length, 'group')}` : 'No groups yet. Select tracks, then + Group.');
  line('sel', '').id = 'selCount';
  corner.appendChild(cw);
  hr.appendChild(corner);
  cols.forEach((c, i) => hr.appendChild(headerCell(c, i)));
  hr.appendChild(filler('th'));
  thead.appendChild(hr);

  const tbody = document.createElement('tbody');
  for (const r of rows) {
    const tr = document.createElement('tr');
    tr.dataset.id = r.id;
    if (r.isFolder) tr.classList.add('folder');
    if (selected.has(r.id)) tr.classList.add('sel');
    tr.appendChild(rowHead(r));
    cols.forEach((c, i) => tr.appendChild(cell(c, i, r, tree)));
    tr.appendChild(filler('td'));
    tbody.appendChild(tr);
  }
  table.replaceChildren(thead, tbody);
  empty.hidden = rows.length > 0;
  if (!rows.length) empty.textContent = $('filter').value ? 'Nothing matches the filter.' : 'This session has no tracks yet.';
  renderSelCount();
  if (focusKey) table.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`)?.focus();
}

// Takes the width the columns don't, so the header band and row lines run to the right edge.
function filler(tag) {
  const el = document.createElement(tag);
  el.className = 'fill';
  el.setAttribute('aria-hidden', 'true');
  return el;
}

function groupColor(c, i) {
  return F.hex(G.colorOf(colors, c, i));
}

function headerCell(c, i) {
  const th = document.createElement('th');
  th.className = 'col';
  if (focusGroup === c.id) th.classList.add('focus');
  th.dataset.gid = c.id;
  th.draggable = true;
  th.title = `${c.name}\n${plural(c.members.length, 'member')}\nLinks: ${c.attributes.map((a) => G.ATTR_LABEL[a]).join(', ') || 'none'}\nClick for options, drag to reorder.`;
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
  name.setAttribute('aria-label', `${c.name}, ${plural(c.members.length, 'member')}: options`);
  name.setAttribute('aria-expanded', String(focusGroup === c.id));
  name.setAttribute('aria-controls', 'menu');
  const label = document.createElement('span');
  label.textContent = c.name;
  name.appendChild(label);
  name.onclick = (e) => {
    e.stopPropagation();
    const r = name.getBoundingClientRect();
    openGroupMenu(c.id, r.right + 2, r.top, name);
  };
  const count = document.createElement('div');
  count.className = 'gcount';
  count.textContent = String(c.members.length);
  head.append(chip, name, count);
  // On or off in LUNA, shown read-only (switch it in LUNA). Hidden when LUNA's list can't be read.
  const on = session ? G.groupsOn(session) : null;
  if (on) {
    const isOn = on.has(c.id);
    if (!isOn) th.classList.add('off');
    const badge = document.createElement('div');
    badge.className = 'gpower' + (isOn ? ' on' : '');
    badge.textContent = isOn ? 'ON' : 'OFF';
    if (settings.groupSwitch) {
      badge.classList.add('live');
      badge.title = `Group ${isOn ? 'on' : 'off'}. Click to switch it ${isOn ? 'off' : 'on'} (not an undo step, as in LUNA).`;
      badge.onclick = (e) => {
        e.stopPropagation();
        switchGroup(c.id, !isOn);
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
      changeLinks(c.id, G.toggledLinks(c.attributes, a));
    };
    links.appendChild(b);
  }
  head.appendChild(links);
  th.appendChild(head);
  th.onclick = (e) => openGroupMenu(c.id, e.clientX, e.clientY, name);
  th.oncontextmenu = (e) => {
    e.preventDefault();
    openGroupMenu(c.id, e.clientX, e.clientY, name);
  };
  // Drag to reorder.
  th.ondragstart = (e) => {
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

let dragGroup = null;
function clearDragMarks() {
  for (const el of document.querySelectorAll('.dragover-l, .dragover-r')) el.classList.remove('dragover-l', 'dragover-r');
}

function rowHead(r) {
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
    tag.title = { autosort: "Auto Sort's category", luna: `LUNA heard: ${f.lunaLabel}`, name: 'From the name' }[f.factsSource] ?? '';
    rh.appendChild(tag);
  }
  td.appendChild(rh);
  td.title = [r.name, f?.folderPath ? `in ${f.folderPath}` : '', f?.subtype ? `subtype ${f.subtype}` : ''].filter(Boolean).join(' · ');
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

// ---- Painting: click a cell, or drag down a column --------------------------------------------------

let paint = null; // { gid, want, self, rows: Map(rid -> td) }

function startPaint(e, c, r, st) {
  if (e.button !== 0) return;
  e.preventDefault();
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
    const g = await G.createGroup(session, { name, attributes, members: newIds });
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
      const current = G.colorOf(colors, { id: gid }, index);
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
      if (inGrid) item('Settings…', () => showView('settings'));
      else item('Back to the grid', () => showView('grid'));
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
  else if (!$('newPanel').hidden && $('newPanel').contains(document.activeElement)) closeNewPanel();
  else if (viewing('settings')) showView('grid');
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

async function changeLinks(gid, attributes) {
  const group = session?.groups.byId(gid);
  if (!group) return;
  if (!attributes.length) return say('A group needs at least one link. Use Delete group to remove it.', 'warn');
  try {
    const r = await G.setGroupLinks(luna, session, group, attributes, { allowRecreate: settings.allowRecreate });
    explainEdit(r, `${group.name.value ?? 'Group'} links: ${G.linkLetters(attributes)}`);
    render();
  } catch (e) {
    say(`Couldn't change the links: ${e.message}`, 'err');
  }
}

async function switchGroup(gid, on) {
  const r = await G.setGroupsOn(luna, session, [gid], on);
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
    const plan = await G.setMembership(group, ids, want);
    const n = plan.add.length + plan.remove.length;
    say(n ? `${want ? 'Added' : 'Removed'} ${plural(n, 'member')} ${want ? 'to' : 'from'} ${group.name.value}.` : `Nothing to change in ${group.name.value}.`, n ? 'ok' : '');
  } catch (e) {
    say(`Couldn't change ${group.name.value}: ${e.message}`, 'err');
  }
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

async function bindSession() {
  release();
  selected = new Set();
  anchor = null;
  focusGroup = null;
  autoSort = { status: 'none', tracks: {} };
  colors = {};
  $('newPanel').hidden = true;
  session = luna.sessions.current();
  if (!session) {
    setStatus('no session open');
    say('');
    render();
    return;
  }
  const bound = session;
  await session.ready();
  await session.buses.load();
  await session.groups.load();
  if (session !== bound) return;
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
  if (session !== bound) return;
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
  keep(F.watchAutoSort(session, async () => {
    autoSort = await F.readAutoSort(session).catch(() => autoSort);
    render();
    if (!$('view-settings').hidden) renderSettings();
  }));
}

function bindControls() {
  $('newGroup').onclick = openNewPanel;
  $('more').onclick = openMoreMenu;
  $('settingsDone').onclick = () => showView('grid');
  $('newCancel').onclick = closeNewPanel;
  $('newCreate').onclick = createFromPanel;
  let composing = false;
  $('newName').addEventListener('compositionstart', () => (composing = true));
  $('newName').addEventListener('compositionend', () => (composing = false));
  $('newName').onkeydown = (e) => {
    if (e.key === 'Enter' && !composing && !e.isComposing) createFromPanel();
  };
  $('filter').oninput = render;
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
  bindSettingsControls();
  await luna.sessions.ready();
  luna.sessions.focused.onChange(bindSession);
  luna.status.onChange(() => {
    if (luna.status.value === 'disconnected') setStatus('reconnecting…');
  });
  await bindSession();
}

connect();
