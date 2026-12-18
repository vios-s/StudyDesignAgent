// flow-backdrop.js: the page's living backdrop.
// A generated cause-and-effect graph in the vocabulary of the graph panel
// (js/viz/dag.js): small round nodes, curves that leave and arrive along the
// causal axis, open arrowheads, everything flowing left (treatment side) to
// right (result side). Atmosphere only: no labels, no numbers, no data.
//
// One layer and one loop for the whole deck: the mount sits in main.deck,
// behind every panel, so turning a panel neither restarts nor duplicates it.
// The hero gets the most of it. On every other panel a veil (a feathered
// wash of --bg-veil inside this layer, so it can never tint a figure) covers
// the central content and the backdrop lives in the margins. Flow mode
// (phones): no backdrop.
//
// Motion: on first sight the arrows draw themselves left to right; then the
// nodes drift a few pixels, a few accent pulses travel along chains of arrows
// (lighting each node they pass), and extra arrows draw in, stay a while and
// fade. Under html.reduced-motion it is one static frame and no loop runs.
//
// SVG, not canvas: strokes take the colour tokens through CSS, so a theme
// switch restyles it with no redraw, and ~80 elements stay cheap.
//
// Cost: the loop runs only while the tab is visible, motion is on and (flow
// mode) the hero is on screen. Layout is seeded (the same on every load for a
// given size) and rebuilt on resize, debounced.

const NS = 'http://www.w3.org/2000/svg';
const SEED = 20260518;
const HEAD_D = 'M-5 -3.1 L0 0 L-5 3.1';
const FEATHER = 56; // soft edge of the veil, px

// Per panel: how much of the layer shows (--hf-show) and the veil over its
// text and photograph. Only the first two panels have the backdrop; every
// later panel has none (show 0: the layer fades out with the panel
// transition and the loop stops).
//   top       a lighter veil per text block (headline, text, scroll cue)
//   question  a full veil over the text column, the "In full" note and the
//             scales photograph: threads only in the space around them
const PANEL = {
  top: { show: 1, veil: 0.9, blocks: [['.hero__eyebrow', '.hero__title'], ['.hero__sub', '.hero__actions', '.hero__byline'], ['.scroll-cue']] },
  question: { show: 0.7, veil: 1, blocks: [['.rq__text'], ['.tagline__full'], ['.rq__photo']] },
};
const DEFAULT = { show: 0 };
const FADE_MS = 950; // the layer's opacity transition (css) plus a frame

// mulberry32: small seeded generator
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
const easeOut = (t) => 1 - (1 - clamp(t)) ** 3;
const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS(NS, tag);
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  return el;
};
const bez = (p, t) => {
  const u = 1 - t;
  return {
    x: u * u * u * p[0] + 3 * u * u * t * p[2] + 3 * u * t * t * p[4] + t * t * t * p[6],
    y: u * u * u * p[1] + 3 * u * u * t * p[3] + 3 * u * t * t * p[5] + t * t * t * p[7],
  };
};

export default {
  init(root, ctx) {
    const html = document.documentElement;
    const flowMode = ctx.mode !== 'deck';
    root.setAttribute('aria-hidden', 'true');
    root.setAttribute('inert', '');
    // Phones: no backdrop. The hero's text fills the width there, so only two
    // edges and a few stray nodes found room beside it, which read as specks.
    const hero = document.querySelector('.panel--hero');
    if (flowMode) {
      root.hidden = true;
      return { steps: 1 };
    }
    root.hidden = false;

    const svg = svgEl('svg', { class: 'hf__svg', focusable: 'false', 'aria-hidden': 'true' });
    const gEdges = svgEl('g', { class: 'hf__edges' });
    const gPulses = svgEl('g', { class: 'hf__pulses' });
    const gNodes = svgEl('g', { class: 'hf__nodes' });
    svg.append(gEdges, gPulses, gNodes);
    const veils = []; // one per content block, made on demand
    root.append(svg);

    let W = 0, H = 0, small = false;
    let nodes = [], edges = [], candidates = [], transients = [], pulses = [];
    let rects = [];          // veiled boxes on the current panel, with their strength
    let occluders = [];      // photographs on the current panel (they cover the layer)
    let panelId = '';
    const rand = rng(SEED + 7); // runtime choices (pulses, transient arrows)
    let reduced = html.classList.contains('reduced-motion');
    let active = !flowMode;  // flow: the hero is on screen
    let raf = 0, last = 0, clock = 0, introAt = -1, introDone = false;
    let nextPulse = 0.8, nextTransient = 3.5;
    const stats = { frames: 0, running: false, layouts: 0, panel: '' };
    root.__flowBackdrop = stats; // dev: scripted checks read the frame counter

    /* ------------------------- veil per panel -------------------------- */
    // Layout box of an element relative to the layer, ignoring transforms
    // (deck panels slide in with a transform; the veil must not follow that)
    const r0 = () => root.getBoundingClientRect();
    function boxOf(el, panel) {
      if (!el || !el.offsetWidth || !el.offsetHeight) return null;
      if (flowMode) {
        const r = el.getBoundingClientRect(); const o = r0();
        return { x0: r.left - o.left, y0: r.top - o.top, x1: r.right - o.left, y1: r.bottom - o.top };
      }
      let x = 0, y = 0, n = el;
      while (n && n !== panel) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent; }
      if (n !== panel) { // offsetParent chain left the panel: fall back
        const r = el.getBoundingClientRect(); const pr = panel.getBoundingClientRect();
        x = r.left - pr.left; y = r.top - pr.top;
      }
      x += panel.offsetLeft; y += panel.offsetTop;
      return { x0: x, y0: y, x1: x + el.offsetWidth, y1: y + el.offsetHeight };
    }
    const union = (bs) => bs.filter(Boolean).reduce((u, b) => (u
      ? { x0: Math.min(u.x0, b.x0), y0: Math.min(u.y0, b.y0), x1: Math.max(u.x1, b.x1), y1: Math.max(u.y1, b.y1) }
      : { ...b }), null);
    // the ink extent of a box's text (a block element may be wider than its
    // lines); for flex / grid containers the children
    const inkBox = (el, panel) => {
      const b = boxOf(el, panel);
      if (!b) return null;
      if (el.matches('.hero__title, .hero__sub, .hero__byline, .hero__eyebrow')) {
        let right = -Infinity;
        const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let t = tw.nextNode(); t; t = tw.nextNode()) {
          if (!t.data.trim()) continue;
          const rg = document.createRange(); rg.selectNodeContents(t);
          [...rg.getClientRects()].forEach((r) => { if (r.width) right = Math.max(right, r.right); });
        }
        if (right > -Infinity) b.x1 = Math.min(b.x1, b.x0 + (right - el.getBoundingClientRect().left));
      }
      return b;
    };

    function measurePanel() {
      const panel = flowMode ? hero : document.getElementById(panelId);
      if (!panel) return;
      const cfg = { ...DEFAULT, ...(PANEL[panel.id] || {}) };
      root.style.setProperty('--hf-show', String(cfg.show));
      stats.panel = panel.id;
      // no backdrop here: the layer fades out as it is, veils included, so no
      // thread shows unveiled over the outgoing text while it fades
      if (!cfg.show) { setShown(false); return; }
      rects = []; occluders = [];
      const pad = 20;
      (cfg.blocks || []).forEach((sels) => {
        const b = union(sels.map((sel) => inkBox(panel.querySelector(sel), panel)));
        if (b) rects.push({ ...b, a: cfg.veil });
      });
      rects = rects.map((r) => ({ ...r, x0: r.x0 - pad, y0: r.y0 - pad, x1: r.x1 + pad, y1: r.y1 + pad }));
      panel.querySelectorAll('.photo-frame').forEach((f) => {
        if (!f.querySelector('img')) return;
        const b = boxOf(f, panel);
        if (b) occluders.push(b);
      });
      // veil boxes: the content box grown by the feather, the feather drawn
      // by the element's own mask (css), so the wash is full over the content
      while (veils.length < rects.length) {
        const v = document.createElement('div');
        v.className = 'hf__veil';
        root.append(v);
        veils.push(v);
      }
      veils.forEach((v, i) => {
        const r = rects[i];
        if (!r) { v.style.opacity = '0'; return; }
        // a veil that was off takes its new box at once and only fades in
        const jump = !v.style.opacity || v.style.opacity === '0';
        if (jump) v.style.transition = 'opacity 800ms';
        v.style.left = `${Math.round(r.x0 - FEATHER)}px`;
        v.style.top = `${Math.round(r.y0 - FEATHER)}px`;
        v.style.width = `${Math.round(r.x1 - r.x0 + 2 * FEATHER)}px`;
        v.style.height = `${Math.round(r.y1 - r.y0 + 2 * FEATHER)}px`;
        v.style.opacity = String(r.a);
        if (jump) { v.getBoundingClientRect(); v.style.transition = ''; }
      });
      stats.panel = panel.id;
      setShown(cfg.show > 0);
      if (reduced) pickChain();
    }

    // How much of the layer can be seen at a point on the current panel
    // (veils and photographs), for choosing where pulses run
    const visAt = (x, y) => {
      let v = flowMode ? 1 : smooth(48, 120, y);
      for (const r of rects) {
        const dx = Math.max(r.x0 - x, 0, x - r.x1), dy = Math.max(r.y0 - y, 0, y - r.y1);
        const inside = 1 - smooth(0, FEATHER, Math.max(dx, dy));
        v *= 1 - 0.94 * r.a * inside;
      }
      for (const o of occluders) if (x > o.x0 && x < o.x1 && y > o.y0 && y < o.y1) v *= 0.15;
      return v;
    };
    const edgeVis = (e) => {
      let s = 0;
      for (let i = 0; i <= 6; i += 1) { const q = bez(e.p, i / 6); s += visAt(q.x, q.y); }
      return s / 7;
    };

    /* ----------------------------- layout ----------------------------- */
    const build = () => {
      const r = r0();
      W = Math.round(r.width); H = Math.round(r.height);
      if (!W || !H) return false;
      small = W < 768;
      const R = rng(SEED);
      gEdges.replaceChildren(); gNodes.replaceChildren(); gPulses.replaceChildren();
      transients = []; pulses = [];
      const cols = clamp(Math.round(W / (small ? 120 : 175)), 4, 12);
      const span = W + 80;
      const top = small ? 40 : 64;
      const bottom = 36;
      nodes = [];
      const byCol = [];
      for (let c = 0; c < cols; c += 1) {
        const n = small ? 1 + Math.floor(R() * 2.4) : 2 + Math.floor(R() * (H > 960 ? 2.6 : 2.2));
        const col = [];
        for (let i = 0; i < n; i += 1) {
          const x = -40 + ((c + 0.5 + (R() - 0.5) * 0.5) / cols) * span;
          const y = top + ((i + 0.5 + (R() - 0.5) * 0.7) / n) * (H - top - bottom);
          const hub = R() < 0.18;
          col.push({
            c, x, y, r: hub ? 5.5 : 3.2 + R() * 1.3,
            ax: 3 + R() * (small ? 2 : 4), ay: 3 + R() * (small ? 2 : 5),
            fx: 0.05 + R() * 0.07, fy: 0.04 + R() * 0.06, px: R() * 6.28, py: R() * 6.28,
            out: [], inn: 0, litUntil: 0, dx: 0, dy: 0,
          });
        }
        col.sort((a, b) => a.y - b.y);
        nodes.push(...col);
        byCol.push(col);
      }
      // arrows: forward only, to the nearest nodes one or two columns on
      const keys = new Set();
      const key = (a, b) => `${nodes.indexOf(a)}>${nodes.indexOf(b)}`;
      const addEdge = (a, b) => {
        const k = key(a, b);
        if (keys.has(k) || b.x - a.x < 50) return;
        keys.add(k);
        const e = { a, b };
        edges.push(e); a.out.push(e); b.inn += 1;
      };
      edges = [];
      const near = (list, y) => [...list].sort((p, q) => Math.abs(p.y - y) - Math.abs(q.y - y));
      byCol.forEach((col, c) => {
        if (c >= cols - 1) return;
        col.forEach((a) => {
          // gentle slopes only: a steep arrow reads as noise
          const pool = near([...byCol[c + 1], ...(c + 2 < cols && R() < 0.35 ? byCol[c + 2] : [])], a.y)
            .filter((b) => Math.abs(b.y - a.y) < Math.max(140, (b.x - a.x) * 1.3));
          pool.slice(0, 1 + (R() < 0.45 ? 1 : 0)).forEach((b) => addEdge(a, b));
        });
      });
      byCol.forEach((col, c) => {
        if (c) col.forEach((b) => {
          const a = near(byCol[c - 1], b.y)[0];
          if (!b.inn && a && Math.abs(b.y - a.y) < Math.max(140, (b.x - a.x) * 1.6)) addEdge(a, b);
        });
      });
      candidates = [];
      byCol.forEach((col, c) => col.forEach((a) => {
        [byCol[c + 1], byCol[c + 2]].filter(Boolean).flat().forEach((b) => {
          if (!keys.has(key(a, b)) && b.x - a.x >= 50 && Math.abs(b.y - a.y) < Math.max(140, (b.x - a.x) * 1.3)) candidates.push({ a, b });
        });
      }));
      edges.forEach((e) => makeEdge(e));
      nodes.forEach((n) => {
        n.g = svgEl('g', { class: 'hf__node' });
        n.g.append(svgEl('circle', { class: 'hf__dot', r: n.r.toFixed(1) }));
        gNodes.append(n.g);
      });
      stats.layouts += 1;
      return true;
    };

    function makeEdge(e) {
      e.g = svgEl('g', { class: 'hf__edge' });
      e.line = svgEl('path', { class: 'hf__line', pathLength: '1' });
      e.head = svgEl('path', { class: 'hf__head', d: HEAD_D });
      e.g.append(e.line, e.head);
      gEdges.append(e.g);
      e.p = new Array(8).fill(0);
      geometry(e);
      let L = 0, q = bez(e.p, 0);
      for (let i = 1; i <= 12; i += 1) { const r = bez(e.p, i / 12); L += Math.hypot(r.x - q.x, r.y - q.y); q = r; }
      e.len = L || 1;
    }

    // Edge geometry (as dag.js "flowing forwards"): leave the right of the
    // cause, arrive at the left of the effect, both along the causal axis
    function geometry(e) {
      const { a, b } = e;
      const ay = a.y + a.dy, by = b.y + b.dy;
      const sx = a.x + a.dx + a.r + 2, ex = b.x + b.dx - b.r - 2.5;
      const k = (ex - sx) * 0.5;
      const p = e.p;
      p[0] = sx; p[1] = ay; p[2] = sx + k; p[3] = ay; p[4] = ex - k; p[5] = by; p[6] = ex; p[7] = by;
      e.line.setAttribute('d', `M${sx.toFixed(1)} ${ay.toFixed(1)}C${(sx + k).toFixed(1)} ${ay.toFixed(1)} ${(ex - k).toFixed(1)} ${by.toFixed(1)} ${ex.toFixed(1)} ${by.toFixed(1)}`);
      e.head.setAttribute('transform', `translate(${ex.toFixed(1)} ${by.toFixed(1)})`);
    }

    // A chain of arrows from node n to a sink; pick(k, node) picks among node.out
    function walk(n, pick) {
      const out = [];
      for (let cur = n, guard = 0; cur && cur.out.length && guard < 30; guard += 1) {
        const e = cur.out[Math.min(cur.out.length - 1, pick(cur.out.length, cur))];
        out.push(e);
        cur = e.b;
      }
      return out;
    }

    // Motion off: one chain picked out in the accent, the most visible one
    // on the current panel
    function pickChain() {
      edges.forEach((e) => e.g.classList.remove('is-chain'));
      edges.forEach((e) => { e.vis = edgeVis(e); });
      let chain = [], best = -1;
      nodes.filter((n) => n.c === 0).forEach((n) => {
        const c = walk(n, (k, cur) => cur.out.reduce((bi, e, i, a) => (e.vis > a[bi].vis ? i : bi), 0));
        const score = c.reduce((s, e) => s + e.vis, 0);
        if (score > best) { best = score; chain = c; }
      });
      chain.forEach((e) => e.g.classList.add('is-chain'));
    }

    /* --------------------------- drawing ----------------------------- */
    const setDraw = (e, t) => {
      e.line.style.strokeDasharray = '1 1';
      e.line.style.strokeDashoffset = String(1 - t);
      e.head.style.opacity = t > 0.97 ? '1' : '0';
    };
    const clearDraw = (e) => {
      e.line.style.strokeDasharray = '';
      e.line.style.strokeDashoffset = '';
      e.head.style.opacity = '';
    };
    const place = (n) => n.g.setAttribute('transform', `translate(${(n.x + n.dx).toFixed(1)} ${(n.y + n.dy).toFixed(1)})`);

    function staticFrame() {
      nodes.forEach((n) => { n.dx = 0; n.dy = 0; place(n); n.litUntil = 0; n.g.classList.remove('is-lit'); n.g.firstChild.setAttribute('r', n.r.toFixed(1)); n.g.firstChild.style.opacity = ''; });
      edges.forEach((e) => { geometry(e); clearDraw(e); });
      transients.forEach((t) => t.e.g.remove());
      transients = [];
      pulses.forEach((p) => p.g.remove());
      pulses = [];
      pickChain();
      root.classList.add('is-static');
    }

    function spawnPulse() {
      // a few random chains; keep the one that runs most in open space
      const starts = nodes.filter((n) => n.out.length && n.x < W * 0.6);
      if (!starts.length) return;
      let chain = null, best = -1;
      for (let k = 0; k < 6; k += 1) {
        const c = walk(starts[Math.floor(rand() * starts.length)], (m) => Math.floor(rand() * m));
        if (c.length < 2) continue;
        const score = c.reduce((s, e) => s + edgeVis(e), 0) / c.length + rand() * 0.1;
        if (score > best) { best = score; chain = c; }
      }
      if (!chain || pulses.some((p) => p.chain[0] === chain[0])) return;
      const g = svgEl('g', { class: 'hf__pulse' });
      const tail = svgEl('path', { class: 'hf__comet hf__comet--tail', pathLength: '1' });
      const head = svgEl('path', { class: 'hf__comet', pathLength: '1' });
      g.append(tail, head);
      gPulses.append(g);
      pulses.push({ g, tail, head, chain, i: 0, s: 0, speed: small ? 70 : 92 });
    }

    function spawnTransient() {
      if (!candidates.length) return;
      const c = candidates[Math.floor(rand() * candidates.length)];
      if (transients.some((t) => t.e.a === c.a && t.e.b === c.b)) return;
      const e = { a: c.a, b: c.b };
      makeEdge(e);
      e.g.classList.add('is-transient');
      setDraw(e, 0);
      transients.push({ e, t: 0, hold: 7 + rand() * 6 });
    }

    function frame(now) {
      raf = 0;
      if (!stats.running) return;
      const dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016);
      last = now;
      clock += dt;
      stats.frames += 1;

      // intro: arrows draw in from left to right, nodes appear just before
      if (!introDone) {
        const ti = clock - introAt;
        nodes.forEach((n) => {
          const t = easeOut((ti - 1.4 * (n.x / W)) / 0.6);
          n.g.firstChild.setAttribute('r', (n.r * (0.5 + 0.5 * t)).toFixed(2));
          n.g.firstChild.style.opacity = t.toFixed(3);
        });
        edges.forEach((e) => setDraw(e, easeOut((ti - 0.25 - 1.5 * (e.a.x / W)) / 1.3)));
        if (ti > 3.4) {
          introDone = true;
          nodes.forEach((n) => { n.g.firstChild.setAttribute('r', n.r.toFixed(1)); n.g.firstChild.style.opacity = ''; });
          edges.forEach(clearDraw);
        }
      }

      // drift
      for (const n of nodes) {
        n.dx = n.ax * Math.sin(clock * n.fx * 6.283 + n.px);
        n.dy = n.ay * Math.cos(clock * n.fy * 6.283 + n.py);
        place(n);
        if (n.litUntil && clock > n.litUntil) { n.litUntil = 0; n.g.classList.remove('is-lit'); }
      }
      for (const e of edges) geometry(e);

      // extra arrows: draw in, hold, fade out
      if (introDone) {
        nextTransient -= dt;
        if (nextTransient <= 0 && transients.length < (small ? 1 : 3)) { spawnTransient(); nextTransient = 4 + rand() * 4; }
      }
      transients = transients.filter((tr) => {
        tr.t += dt;
        geometry(tr.e);
        if (tr.t < 2.2) setDraw(tr.e, easeOut(tr.t / 2.2));
        else if (tr.t < 2.3) clearDraw(tr.e);
        const fade = 1 - smooth(2.2 + tr.hold, 2.2 + tr.hold + 2.5, tr.t);
        tr.e.g.style.setProperty('--hf-fade', fade.toFixed(3));
        if (fade <= 0) { tr.e.g.remove(); return false; }
        return true;
      });

      // pulses along chains of arrows
      if (introDone) {
        nextPulse -= dt;
        if (nextPulse <= 0 && pulses.length < (small ? 2 : 3)) { spawnPulse(); nextPulse = 2.6 + rand() * 3; }
      }
      pulses = pulses.filter((p) => {
        let e = p.chain[p.i];
        p.s += (p.speed * dt) / e.len;
        if (p.s >= 1) {
          e.b.g.classList.add('is-lit');
          e.b.litUntil = clock + 1.1;
          p.i += 1;
          if (p.i >= p.chain.length) { p.g.remove(); return false; }
          p.s = ((p.s - 1) * e.len) / p.chain[p.i].len;
          e = p.chain[p.i];
        }
        const d = e.line.getAttribute('d');
        p.head.setAttribute('d', d);
        p.tail.setAttribute('d', d);
        const seg = Math.min(0.5, 26 / e.len);
        const tail = Math.min(0.9, 84 / e.len);
        p.head.style.strokeDasharray = `${seg.toFixed(4)} 3`;
        p.head.style.strokeDashoffset = (seg - p.s).toFixed(4);
        p.tail.style.strokeDasharray = `${tail.toFixed(4)} 3`;
        p.tail.style.strokeDashoffset = (tail - p.s).toFixed(4);
        // fade in on the first arrow, out on the last
        const total = p.chain.length;
        const prog = (p.i + p.s) / total;
        const env = smooth(0, 0.6 / total, prog) * (1 - smooth(1 - 0.5 / total, 1, prog));
        p.g.style.setProperty('--hf-pw', env.toFixed(3));
        return true;
      });

      raf = requestAnimationFrame(frame);
    }

    /* ------------------------- run / pause ---------------------------- */
    const canRun = () => active && shown && !reduced && document.visibilityState === 'visible' && W > 0;
    // On a panel without the backdrop the loop stops once the fade is over;
    // back on one with it, it resumes at once (under the fade in)
    let shown = true, st = 0;
    function setShown(on) {
      clearTimeout(st);
      if (on) { shown = true; sync(); return; }
      // once the layer has faded, the veils go too: nothing of the backdrop
      // stays in the page under a panel without it
      const off = () => { shown = false; veils.forEach((v) => { v.style.opacity = '0'; }); sync(); };
      if (!stats.running) { off(); return; } // nothing moving to fade out
      st = setTimeout(off, FADE_MS);
    }
    function stop() {
      stats.running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }
    function sync() {
      if (canRun() && !stats.running) {
        stats.running = true;
        root.classList.remove('is-static');
        if (introAt < 0) { introAt = clock; introDone = false; }
        last = 0;
        raf = requestAnimationFrame(frame);
      } else if (!canRun() && stats.running) stop();
    }
    const setReduced = (on) => {
      reduced = on;
      if (on) { stop(); introDone = true; introAt = 0; staticFrame(); } else root.classList.remove('is-static');
      sync();
    };

    const layout = () => {
      stop();
      if (!build()) return;
      measurePanel();
      if (reduced) staticFrame();
      else if (introDone) nodes.forEach(place); // a later relayout lands settled
      else {
        nodes.forEach((n) => { place(n); n.g.firstChild.setAttribute('r', (n.r * 0.5).toFixed(2)); n.g.firstChild.style.opacity = '0'; });
        edges.forEach((e) => setDraw(e, 0));
      }
      sync();
    };

    // current panel
    panelId = (window.deck && window.deck.panel && window.deck.panel.id)
      || (document.querySelector('.panel.is-active') || hero || {}).id || 'top';
    layout();
    let mt = 0;
    const remeasure = () => { clearTimeout(mt); mt = setTimeout(measurePanel, 60); };
    const onDeck = (e) => {
      if (flowMode || !e.detail || e.detail.panel === panelId) return;
      panelId = e.detail.panel;
      measurePanel();
    };
    window.addEventListener('deck:change', onDeck);

    // resize: debounced relayout
    let rt = 0;
    const ro = 'ResizeObserver' in window ? new ResizeObserver(() => {
      clearTimeout(rt);
      rt = setTimeout(() => {
        const r = r0();
        if (Math.round(r.width) === W && Math.round(r.height) === H) { measurePanel(); return; }
        layout();
      }, 220);
    }) : null;
    ro?.observe(root);

    // text moves with the language and the fonts: the veil follows
    ctx.onLangChange(remeasure);
    if (document.fonts) document.fonts.ready.then(remeasure);
    window.addEventListener('load', remeasure, { once: true });

    const onVis = () => sync();
    document.addEventListener('visibilitychange', onVis);
    const mo = new MutationObserver(() => {
      const on = html.classList.contains('reduced-motion');
      if (on !== reduced) setReduced(on);
    });
    mo.observe(html, { attributes: true, attributeFilter: ['class'] });
    if (reduced) setReduced(true);

    // flow mode: run while the hero is on screen
    let io = null;
    if (flowMode && 'IntersectionObserver' in window) {
      io = new IntersectionObserver((entries) => {
        entries.forEach((en) => { active = en.isIntersecting; });
        sync();
      }, { threshold: 0 });
      io.observe(root);
    } else if (flowMode) { active = true; sync(); }

    return {
      steps: 1,
      destroy() {
        active = false;
        stop();
        clearTimeout(rt); clearTimeout(mt);
        ro?.disconnect();
        io?.disconnect();
        mo.disconnect();
        window.removeEventListener('deck:change', onDeck);
        document.removeEventListener('visibilitychange', onVis);
        delete root.__flowBackdrop;
      },
    };
  },
};
