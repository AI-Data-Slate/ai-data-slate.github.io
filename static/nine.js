/* Nine (Os Capitis IX), the archive's cyber-skull, floating around the edges of the page.

   Wide windows: he patrols the side gutters and crosses along the bottom edge.
   Narrow windows have no gutter, so he keeps to the bottom corners and ducks below the edge while you scroll.
   With a gutter, he never rests over the reading column.

   art/nine-sheet.webp is rows 0, 1, 3, 4 and 8 of pets/nine/spritesheet.webp in the episodes repo
   (idle, fly right, wave, hop, scan; 8 frames each). Facing left is a CSS flip. */
(() => {
  const KEY = 'sk-nine';
  const LINES = [
    'Every claim gets a source. Even mine.',
    "I'm not hovering. I'm auditing.",
    'Check the receipts. I did. Twice.',
    'Read the transcript. My lines are better.',
    'Mind the candles. They are load-bearing.',
    'No hype past this point.',
    'Ferrum says hello. He did not, but he should.',
    'We run the code. Then we argue about it.',
  ];
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const toggle = document.querySelector('.sk-nine-toggle');
  const shell = document.querySelector('.sk-shell');
  if (!toggle || !shell) return;

  // Private windows can block storage. The choice then lasts for this page only.
  let off = false;
  try { off = localStorage.getItem(KEY) === 'off'; } catch {}
  const setOff = (value) => {
    off = value;
    try { value ? localStorage.setItem(KEY, 'off') : localStorage.removeItem(KEY); } catch {}
  };
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const between = (low, high) => low + Math.random() * (high - low);

  let pet, bubble;
  let run = 0;            // bumps on every start or stop, so an old patrol ends itself
  let at = { x: 0, y: 0, side: 'right' };
  let line = Math.floor(Math.random() * LINES.length);
  let hush;

  function build() {
    // Decorative and mouse or touch only; the footer button is the accessible control.
    const part = (name, parent) => {
      const node = document.createElement('div');
      node.className = name;
      parent.append(node);
      return node;
    };
    pet = part('sk-nine', document.body);
    pet.setAttribute('aria-hidden', 'true');
    part('sk-nine-sprite', part('sk-nine-bob', pet));
    const hit = part('sk-nine-hit', pet);
    bubble = part('sk-nine-say', pet);
    const close = part('sk-nine-x', pet);
    close.textContent = '\u00d7';
    close.title = 'Hide Nine';
    hit.addEventListener('pointerenter', () => { if (pet.dataset.act === 'idle') act('wave'); });
    hit.addEventListener('pointerleave', () => { if (pet.dataset.act === 'wave') act('idle'); });
    hit.addEventListener('click', speak);
    close.addEventListener('click', () => { setOff(true); stop(); });
  }

  const act = (name) => { pet.dataset.act = name; };

  function speak() {
    line = (line + 1) % LINES.length;
    bubble.textContent = LINES[line];
    pet.classList.add('is-talking');
    act('hop');
    setTimeout(() => { if (pet.dataset.act === 'hop') act('idle'); }, 800);
    clearTimeout(hush);
    hush = setTimeout(() => pet.classList.remove('is-talking'), 4200);
  }

  /* Where he may rest. The sprite cell has clear margins, so the visible skull is about 0.7 of its width. */
  function lanes() {
    const view = document.documentElement.clientWidth;
    const { offsetWidth: w, offsetHeight: h } = pet;
    const gutter = shell.getBoundingClientRect().left;
    const roomy = gutter >= w * 0.7 + 12;
    const left = roomy ? (gutter - w) / 2 : -w * 0.08;
    const floor = innerHeight - h - 4;
    return { roomy, left, right: view - w - left, floor, top: roomy ? Math.max(130, innerHeight * 0.3) : floor };
  }

  function place(x, y, seconds) {
    pet.style.transitionDuration = `${seconds}s`;
    pet.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    at.x = x;
    at.y = y;
  }

  async function fly(x, y, mine) {
    const far = Math.hypot(x - at.x, y - at.y);
    if (far < 2) return;
    const seconds = Math.max(1.6, far / 170);
    const across = Math.abs(x - at.x) > 60;
    if (across) pet.dataset.face = x > at.x ? 'right' : 'left';
    pet.classList.toggle('is-crossing', across);      // clicks pass through him on the way over
    act(across ? 'fly' : 'idle');
    place(x, y, seconds);
    await wait(seconds * 1000);
    if (mine !== run) return;
    pet.classList.remove('is-crossing');
    act('idle');
  }

  // He looks in at the page from whichever side he is on.
  const settle = () => { pet.dataset.face = at.side === 'left' ? 'right' : 'left'; };

  async function patrol(mine) {
    while (mine === run) {
      await wait(between(4500, 9500));
      if (mine !== run) return;
      if (document.hidden || pet.matches(':hover') || pet.classList.contains('is-talking')) continue;
      const lane = lanes();
      const roll = Math.random();
      if (roll < 0.22) {
        act('scan');
        await wait(2600);
        if (mine === run && pet.dataset.act === 'scan') act('idle');
      } else if (lane.roomy && roll < 0.72) {
        await fly(at.x, between(lane.top, lane.floor), mine);
      } else {
        const side = at.side === 'left' ? 'right' : 'left';
        await fly(at.x, lane.floor, mine);
        if (mine !== run) return;
        await fly(lane[side], lane.floor, mine);
        if (mine !== run) return;
        at.side = side;
        settle();
        if (lane.roomy) await fly(at.x, between(lane.top, lane.floor), mine);
      }
    }
  }

  function start() {
    if (!pet) build();
    const mine = ++run;
    toggle.textContent = 'Hide Nine';
    at.side = 'right';
    settle();
    act('idle');
    const lane = lanes();
    pet.classList.remove('is-crossing', 'is-talking');
    if (still.matches) {
      place(lane.right, lane.floor, 0);
      pet.classList.add('is-here');
      return;
    }
    place(lane.right, innerHeight + 20, 0);           // starts just below the fold and floats up
    pet.offsetWidth;                                  // commit that position before the first move
    pet.classList.add('is-here');
    fly(lane.right, lane.floor, mine).then(() => patrol(mine));
  }

  function stop() {
    run++;
    toggle.textContent = 'Show Nine';
    if (pet) pet.classList.remove('is-here', 'is-talking');
  }

  let surface;
  function duck() {
    if (!pet || lanes().roomy) return;
    pet.classList.add('is-ducking');
    clearTimeout(surface);
    surface = setTimeout(() => pet.classList.remove('is-ducking'), 900);
  }

  function rehome() {
    if (!pet || off) return;
    const mine = ++run;      // a flight across the old width no longer makes sense
    const lane = lanes();
    pet.classList.remove('is-crossing');
    act('idle');
    settle();
    place(lane[at.side], Math.min(Math.max(at.y, lane.top), lane.floor), 0);
    if (!still.matches) patrol(mine);
  }

  toggle.parentElement.hidden = false;
  toggle.addEventListener('click', () => { setOff(!off); off ? stop() : start(); });
  addEventListener('resize', rehome);
  addEventListener('scroll', duck, { passive: true });
  still.addEventListener('change', () => { if (!off) start(); });

  if (off) stop();
  else if (document.readyState === 'complete') start();
  else addEventListener('load', start, { once: true });
})();
