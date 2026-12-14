// Group Manager: the first-run tour, like Session Prep's. A few steps, each pointing at one part of
// the window, with Back, Next and Skip. Shown once (settings.tutorialSeen), and again from
// ••• > Take the tour or Settings > Help. The steps are plain data (tested against index.html);
// `create` draws them.
(() => {
  /**
   * Each step: `target` is a CSS selector (none: a centered card). A target that isn't on screen,
   * such as a group header in a session with no groups, also gets a centered card.
   */
  const STEPS = [
    {
      title: 'Welcome to Group Manager',
      text: "Group Manager shows every group in the session against every track, so you can see what's in each group, what overlaps and what's missing, and change it with a click. Here is a one-minute tour.",
    },
    {
      target: '#grid tbody',
      title: 'The grid',
      text: 'Tracks and folders down the side, groups across the top. A dot means the track is in that group. Click a cell to add or remove it, or drag down a column to change several at once. A folder\'s cell adds or removes everything inside it.',
    },
    {
      target: '#grid th.col',
      title: 'Group headers',
      text: 'Each group shows its members, whether it is on, and its links: Edit, Mix, Plugin and Send. Click a letter to switch it. The eye hides the group\'s tracks and the target focuses on them. Click the header to select its tracks in LUNA; right-click it to rename, color, delete and more.',
    },
    {
      target: '#newGroup',
      title: 'New group',
      text: 'Select tracks here or in LUNA, then press + Group. It suggests a name from their folder.',
    },
    {
      target: '#grid th.corner',
      title: 'What moves',
      text: 'Select a track and this corner shows everything that moves with it, link by link, and through which groups. Rows that move are tinted.',
    },
    {
      target: '#warnBtn',
      title: 'Warnings',
      text: 'Tracks in two groups that share a link, Mix groups holding a folder and what is inside it, and empty groups. Press it to mark them in the grid.',
    },
    {
      target: '#viewToggle',
      title: 'Strips',
      text: 'Switch to Strips for a fader per group that works like a VCA: it moves every member and keeps their balance. Mute and solo the whole group there too. Turn off all of a group\'s links and only its strip moves it.',
    },
    {
      target: '#more',
      title: 'More',
      text: 'Groups from folders, smart groups that follow rules, presets for your mix template, and Settings.',
    },
    {
      target: '#more',
      title: "That's it",
      text: 'Take this tour again from ••• > Take the tour, or Settings > Help.',
    },
  ];

  /**
   * The tour over the page. `before()` runs when it starts (show the grid); `onDone()` when it
   * ends, finished or skipped. -> { start(), stop(), running }.
   */
  function create({ before = () => {}, onDone = () => {}, doc = document } = {}) {
    let i = 0;
    let root = null;
    let ring = null;
    let card = null;
    const keys = (e) => {
      if (e.key === 'Escape') stop();
      else if (e.key === 'ArrowRight' || e.key === 'Enter') go(i + 1);
      else if (e.key === 'ArrowLeft') go(i - 1);
      else if (e.key === 'Tab') {
        // Keep focus on the card's buttons.
        const btns = [...card.querySelectorAll('button')].filter((b) => !b.hidden);
        const at = btns.indexOf(doc.activeElement);
        btns[(at + (e.shiftKey ? -1 : 1) + btns.length) % btns.length]?.focus();
      } else return;
      e.preventDefault();
      e.stopPropagation(); // not LUNA's, and not the page's own Escape
    };
    const place = () => {
      if (!root) return;
      const step = STEPS[i];
      const el = step.target ? doc.querySelector(step.target) : null;
      const W = doc.documentElement.clientWidth;
      const H = doc.documentElement.clientHeight;
      card.style.maxWidth = `${Math.min(360, W - 24)}px`;
      const r = el?.getClientRects().length ? el.getBoundingClientRect() : null;
      if (!r || r.width === 0 || r.height === 0) {
        ring.hidden = true;
        root.classList.add('dim');
        card.style.left = `${Math.max(12, (W - card.offsetWidth) / 2)}px`;
        card.style.top = `${Math.max(12, (H - card.offsetHeight) / 2)}px`;
        return;
      }
      root.classList.remove('dim');
      const pad = 3;
      const box = { left: Math.max(2, r.left - pad), top: Math.max(2, r.top - pad), right: Math.min(W - 2, r.right + pad), bottom: Math.min(H - 2, r.bottom + pad) };
      ring.hidden = false;
      Object.assign(ring.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.right - box.left}px`, height: `${box.bottom - box.top}px` });
      const ch = card.offsetHeight;
      const cw = card.offsetWidth;
      let top;
      if (box.bottom + 10 + ch <= H - 8) top = box.bottom + 10; // below
      else if (box.top - 10 - ch >= 8) top = box.top - 10 - ch; // above
      else top = H - ch - 12; // over a tall target: at the bottom of the window
      card.style.top = `${Math.max(8, top)}px`;
      card.style.left = `${Math.min(Math.max(12, box.left), W - cw - 12)}px`;
    };
    function go(n) {
      if (n >= STEPS.length) return stop();
      i = Math.max(0, n);
      const step = STEPS[i];
      card.querySelector('.tour-count').textContent = `${i + 1} of ${STEPS.length}`;
      card.querySelector('.tour-title').textContent = step.title;
      card.querySelector('.tour-text').textContent = step.text;
      card.querySelector('.tour-back').hidden = i === 0;
      card.querySelector('.tour-skip').hidden = i === STEPS.length - 1;
      const next = card.querySelector('.tour-next');
      next.textContent = i === STEPS.length - 1 ? 'Done' : i === 0 ? 'Show me' : 'Next';
      place();
      next.focus();
    }
    function start() {
      before();
      if (root) return go(0);
      root = doc.createElement('div');
      root.id = 'tour';
      root.setAttribute('role', 'dialog');
      root.setAttribute('aria-modal', 'true');
      root.setAttribute('aria-labelledby', 'tourTitle');
      ring = doc.createElement('div');
      ring.className = 'tour-ring';
      card = doc.createElement('div');
      card.className = 'tour-card';
      card.innerHTML = '<div class="tour-count"></div><div class="tour-title" id="tourTitle"></div><p class="tour-text"></p>' +
        '<div class="tour-row"><button type="button" class="abtn quiet tour-skip">Skip tour</button><span class="tour-gap"></span><button type="button" class="abtn quiet tour-back">Back</button><button type="button" class="abtn tour-next">Next</button></div>';
      card.querySelector('.tour-skip').onclick = () => stop();
      card.querySelector('.tour-back').onclick = () => go(i - 1);
      card.querySelector('.tour-next').onclick = () => go(i + 1);
      const shade = doc.createElement('div');
      shade.className = 'tour-shade';
      root.append(shade, ring, card);
      doc.body.appendChild(root);
      doc.addEventListener('keydown', keys, true);
      addEventListener('resize', place);
      go(0);
    }
    function stop() {
      if (!root) return;
      doc.removeEventListener('keydown', keys, true);
      removeEventListener('resize', place);
      root.remove();
      root = null;
      onDone();
    }
    return { start, stop, place, get running() { return !!root; } };
  }

  globalThis.GMTour = { STEPS, create };
})();
