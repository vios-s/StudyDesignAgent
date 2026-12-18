// js/viz/funnel.js · panel `evidence` (real run 2 of 5), four steps.
//
// What it explains: a large pile of papers is narrowed in two passes by two
// reviewer agents, and the reasons are kept.
//   1. Marks flood in (one mark = one paper) while the counter runs to the
//      number retrieved; two labelled routes feed the pile.
//   2. Two reviewers screen the abstracts: a sweep passes over the field,
//      papers left out thin to --mark-faint hairlines, the kept stay as full
//      marks in --ok; the counter follows the sweep.
//   3. Full texts: those without one turn hollow ("no full text", neutral),
//      then the full-text pass leaves the kept studies, ringed in --ok.
//   4. Three real included studies slide in as rows, "kept, with reasons".
//
// One progress value for the counter and the field: st.t on [0, 4]
//   0..1 flood (0 → retrieved), 1..2 abstract pass (→ abstract_included),
//   2..3 full-text availability (→ fulltext_retrievable), 3..4 full-text
//   pass (→ fulltext_included). The number shown is computed exactly from the
//   marks the sweep has passed. st.v (0..1) drives the study list.
// Flow mode (phone): the same four steps, stepped by the shared swipe strip
// (goToStep). Counter, slot, field and legend share one box of
// fixed height (.fn__fig, see the CSS); the field takes what is left, so the
// geometry never changes between steps. The caption list follows the box as
// the mount's last child and is built once per language, never per step.
// Performance: the 2,457 marks are eight <path> elements (one per state
// layer) revealed through clip rectangles; nothing per mark is animated.

import data from '../data/sda.js';

const STEPS = 4;
const W = data.walkthrough;
const F = W.funnel;
const N = F.retrieved;
const N_ABS = F.abstract_included;
const N_FT = F.fulltext_retrievable;
const N_NOFT = F.fulltext_unavailable;
const N_KEEP = F.fulltext_included;
const GROUP_N = { A: N - N_ABS, U: N_NOFT, F: N_FT - N_KEEP, K: N_KEEP };
// Three real included studies: both full-text reviewers said yes and the
// population matched exactly; first three in the published file's order
const STUDIES = (() => {
  const all = W.included_studies || [];
  const strong = all.filter((s) => (s.fulltext_votes || []).every((v) => v === 'INCLUDE') && s.population_match === 'exact');
  return (strong.length >= 3 ? strong : all).slice(0, 3);
})();

const fmt = (n) => Math.round(n).toLocaleString('en-US');

const STRINGS = {
  en: {
    summary: `A PubMed search in two routes found ${fmt(N)} papers. Two reviewer agents screened every abstract and kept ${fmt(N_ABS)}; a paper stays if either says yes. Full text was found for ${fmt(N_FT)} of them (${fmt(N_NOFT)} had none), and the two reviewers kept ${fmt(N_KEEP)} studies. Every decision is saved with the reviewers' reasons.`,
    units: ['papers found', 'kept after the abstracts', 'with full text', 'studies kept'],
    routesLabel: 'PubMed, two routes',
    routes: ['From the reference lists of reviews', 'Direct search'],
    reviewer: (x) => `Reviewer ${x}`,
    rule: ['Abstracts: stays if either says yes', 'Full texts: stays if either says yes'],
    legend: { mark: '1 mark = 1 paper', kept: 'kept', out: 'left out', noft: 'no full text' },
    listHead: (k, n) => `${fmt(k)} studies kept · ${n} shown`,
    reasons: 'kept, with reasons',
    steps: [
      { title: 'Search PubMed two ways', text: 'One route follows the reference lists of existing reviews, the other searches directly. Duplicates are removed.' },
      { title: 'Screen the abstracts', text: 'Two reviewers vote. A paper stays if either says yes.' },
      { title: 'Read the full text', text: `Full text was found for ${fmt(N_FT)} of them. The two reviewers kept ${fmt(N_KEEP)}.` },
      { title: 'Every decision is saved', text: "Each paper keeps the reviewers' reasons in a table you can audit." },
    ],
  },
  zh: {
    summary: `在 PubMed 上分两路检索，共找到 ${fmt(N)} 篇论文。两个审稿智能体筛读每一篇摘要，留下 ${fmt(N_ABS)} 篇：只要有一个说留，论文就留下。其中 ${fmt(N_FT)} 篇拿到了全文（${fmt(N_NOFT)} 篇没有全文），两个审稿智能体最终留下 ${fmt(N_KEEP)} 项研究。每个决定都连同理由一起保存。`,
    units: ['检索到的论文', '通过摘要筛选', '拿到全文', '最终留下的研究'],
    routesLabel: 'PubMed 两路检索',
    routes: ['顺着综述的参考文献找', '直接检索'],
    reviewer: (x) => `审稿智能体 ${x}`,
    rule: ['摘要：任一说留，就留下', '全文：任一说留，就留下'],
    legend: { mark: '1 个小块 = 1 篇论文', kept: '留下', out: '未入选', noft: '无全文' },
    listHead: (k, n) => `留下 ${fmt(k)} 项研究 · 这里列出 ${n} 项`,
    reasons: '已留下，附理由',
    steps: [
      { title: '两路检索 PubMed', text: '一路顺着已有综述的参考文献找，另一路直接检索，再去掉重复的论文。' },
      { title: '筛摘要', text: '两个审稿智能体投票，只要有一个说留，论文就留下。' },
      { title: '读全文', text: `其中 ${fmt(N_FT)} 篇拿到了全文，两个审稿智能体最终留下 ${fmt(N_KEEP)} 篇。` },
      { title: '每个决定都有记录', text: '每篇论文都附有审稿智能体给出的理由，存在一张可以核查的表里。' },
    ],
  },
};

const SVGNS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS(SVGNS, tag);
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  return el;
};
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
// Small deterministic PRNG: the field looks the same on every visit
const mulberry32 = (a) => () => {
  a |= 0; a = (a + 0x6D2B79F5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const shuffle = (arr, rnd) => {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
};
let UID = 0;

export default {
  init(root, ctx) {
    const gsap = ctx.gsap;
    const flow = ctx.mode === 'flow';
    const rm = ctx.reducedMotion;
    let lang = ctx.lang;
    let step = 0;
    let tl = null;
    const uid = `fn${(UID += 1)}`;

    /* ------------------------------ DOM ------------------------------ */
    root.setAttribute('role', 'group');
    root.innerHTML = `
      <div class="fn__head">
        <div class="fn__count"><span class="fn__num" data-num></span><span class="fn__unit" data-unit></span></div>
        <div class="fn__slot">
          <div class="fn__routes" data-routes>
            <span class="fn__routes-label" data-routes-label></span>
            <ul class="fn__route-list">
              <li class="fn__route"><svg viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M6 1.5 V10 M2.5 6.8 L6 10.3 L9.5 6.8"/></svg><span data-route="0"></span></li>
              <li class="fn__route"><svg viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M6 1.5 V10 M2.5 6.8 L6 10.3 L9.5 6.8"/></svg><span data-route="1"></span></li>
            </ul>
          </div>
          <div class="fn__reviewers" data-reviewers>
            <div class="fn__badges">
              <span class="fn__badge"><span class="fn__badge-dot" aria-hidden="true">A</span><span data-rev="A"></span></span>
              <span class="fn__badge"><span class="fn__badge-dot" aria-hidden="true">B</span><span data-rev="B"></span></span>
            </div>
            <span class="fn__rule" data-rule></span>
          </div>
        </div>
      </div>
      <div class="fn__field">
        <div class="fn__svgwrap"></div>
        <div class="fn__studies" data-studies>
          <p class="fn__studies-head" data-list-head></p>
          <ol class="fn__rows"></ol>
        </div>
      </div>
      <ul class="fn__legend">
        <li data-lg="mark"><svg viewBox="0 0 10 12" aria-hidden="true" focusable="false"><rect class="fn__sw fn__sw--paper" x="2" y="1.5" width="6" height="9"/></svg><span></span></li>
        <li data-lg="kept"><svg viewBox="0 0 10 12" aria-hidden="true" focusable="false"><rect class="fn__sw fn__sw--ok" x="2" y="1.5" width="6" height="9"/></svg><span></span></li>
        <li data-lg="out"><svg viewBox="0 0 10 12" aria-hidden="true" focusable="false"><rect class="fn__sw fn__sw--out" x="4.25" y="1.5" width="1.5" height="9"/></svg><span></span></li>
        <li data-lg="noft"><svg viewBox="0 0 10 12" aria-hidden="true" focusable="false"><rect class="fn__sw fn__sw--hollow" x="2.5" y="2" width="5" height="8"/></svg><span></span></li>
      </ul>
      <div class="fn__caption"></div>`;
    const $ = (s) => root.querySelector(s);
    const num = $('[data-num]');
    const unit = $('[data-unit]');
    const routes = $('[data-routes]');
    const reviewers = $('[data-reviewers]');
    const fieldBox = $('.fn__field');
    const wrap = $('.fn__svgwrap');
    const studies = $('[data-studies]');
    const rowsBox = $('.fn__rows');
    let textBox = $('.fn__caption');
    if (flow) {
      // One fixed-height box for everything but the caption list
      const fig = document.createElement('div');
      fig.className = 'fn__fig';
      fig.append($('.fn__head'), $('.fn__field'), $('.fn__legend'));
      textBox.replaceWith(fig);
      textBox = null;
    }
    const lg = Object.fromEntries([...root.querySelectorAll('[data-lg]')].map((el) => [el.dataset.lg, el]));

    // Study rows (real titles, English in both languages)
    const rows = STUDIES.map((s) => {
      const li = document.createElement('li');
      li.className = 'fn__row';
      li.innerHTML = `
        <svg class="fn__row-mark" viewBox="0 0 10 12" aria-hidden="true" focusable="false"><rect x="2" y="1.5" width="6" height="9"/></svg>
        <span class="fn__row-title" lang="en"></span>
        <span class="fn__row-year"></span>
        <span class="fn__row-tag"><svg viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M3 1.5 H7.5 L9.5 3.5 V10.5 H3 Z M4.6 5.5 H8 M4.6 7.5 H8"/></svg><span data-reasons></span></span>`;
      li.querySelector('.fn__row-title').textContent = s.title;
      li.querySelector('.fn__row-title').title = s.title;
      li.querySelector('.fn__row-year').textContent = String(s.year);
      rowsBox.append(li);
      return li;
    });

    // Field: one SVG in pixel units, rebuilt when the mount changes size
    const svg = svgEl('svg', { 'aria-hidden': 'true', focusable: 'false' });
    const defs = svgEl('defs');
    const clip = (name, n = 1) => {
      const cp = svgEl('clipPath', { id: `${uid}-${name}` });
      const rects = Array.from({ length: n }, () => cp.appendChild(svgEl('rect', { x: 0, y: 0, width: 0, height: 0 })));
      defs.append(cp);
      return rects;
    };
    const cFlood = clip('flood', 2);
    const cL = { a: clip('la')[0], b: clip('lb')[0], c: clip('lc')[0] };
    const cR = { a: clip('ra')[0], b: clip('rb')[0], c: clip('rc')[0] };
    const url = (n) => `url(#${uid}-${n})`;
    const P = (cls, clipName) => svgEl('path', { class: `fn__m ${cls}`, d: '', ...(clipName ? { 'clip-path': url(clipName) } : {}) });
    const layer = {
      neutral: P('fn__m--paper', 'ra'),
      thinA: P('fn__m--out'),
      okU: P('fn__m--ok', 'rb'),
      hollowU: P('fn__m--hollow', 'lb'),
      okF: P('fn__m--ok', 'rc'),
      thinF: P('fn__m--out', 'lc'),
      okK: P('fn__m--ok'),
      ringK: P('fn__m--ring', 'lc'),
    };
    const marks = svgEl('g', { 'clip-path': url('flood') });
    const passed = svgEl('g', { 'clip-path': url('la') });
    passed.append(layer.thinA, layer.okU, layer.hollowU, layer.okF, layer.thinF, layer.okK, layer.ringK);
    marks.append(layer.neutral, passed);
    const sweep = svgEl('line', { class: 'fn__sweep' });
    svg.append(defs, marks, sweep);
    wrap.append(svg);

    /* ----------------------------- geometry ----------------------------- */
    let G = null; // { cols, rowsUsed, cw, ch, x0, y0, gw, gh, colCount }
    const build = () => {
      const r = wrap.getBoundingClientRect();
      const fw = Math.floor(r.width);
      const fh = Math.floor(r.height);
      if (fw < 40 || fh < 40) return false;
      if (G && G.fw === fw && G.fh === fh) return false;
      // Portrait cells (papers); the largest cell that holds every paper
      const ASPECT = 1.25;
      let cols = 8;
      for (; cols < 600; cols += 1) {
        const cw = fw / cols;
        const rowsFit = Math.floor(fh / (cw * ASPECT));
        if (cols * rowsFit >= N) break;
      }
      const cw = fw / cols;
      const ch = cw * ASPECT;
      const rowsUsed = Math.ceil(N / cols);
      const gw = cols * cw;
      const gh = rowsUsed * ch;
      const x0 = (fw - gw) / 2;
      const y0 = Math.max(0, (fh - gh) / 2);
      const mw = cw * 0.56;
      const mh = ch * 0.74;
      const tw = Math.max(1, mw * 0.2);
      // Room the study list will cover in step 4: keep the ringed studies
      // above it so they stay visible
      const cover = studies.offsetHeight + 10;
      const pos = Array.from({ length: N }, (_, i) => {
        const fromBottom = Math.floor(i / cols);
        return { r: rowsUsed - 1 - fromBottom, c: i % cols };
      });
      const rnd = mulberry32(N * 31 + N_KEEP);
      const order = shuffle(pos.map((_, i) => i), rnd);
      const limitY = fh - cover;
      const okRow = (p) => y0 + (p.r + 1) * ch <= limitY;
      const fate = new Array(N);
      let k = 0;
      for (const i of order) { if (k < GROUP_N.K && okRow(pos[i])) { fate[i] = 'K'; k += 1; } }
      for (const i of order) { if (k < GROUP_N.K && !fate[i]) { fate[i] = 'K'; k += 1; } } // fallback
      let u = 0; let f = 0;
      for (const i of order) {
        if (fate[i]) continue;
        if (u < GROUP_N.U) { fate[i] = 'U'; u += 1; } else if (f < GROUP_N.F) { fate[i] = 'F'; f += 1; } else fate[i] = 'A';
      }
      const d = { neutral: [], A: [], U: [], Uh: [], F: [], Ft: [], K: [], Kr: [] };
      const colCount = { A: new Array(cols).fill(0), U: new Array(cols).fill(0), F: new Array(cols).fill(0) };
      const n2 = (v) => v.toFixed(2);
      const rect = (x, y, w, h) => `M${n2(x)} ${n2(y)}h${n2(w)}v${n2(h)}h${n2(-w)}z`;
      pos.forEach((p, i) => {
        const x = x0 + p.c * cw + (cw - mw) / 2;
        const y = y0 + p.r * ch + (ch - mh) / 2;
        const full = rect(x, y, mw, mh);
        const thin = rect(x + (mw - tw) / 2, y, tw, mh);
        d.neutral.push(full);
        const g = fate[i];
        if (g === 'A') { d.A.push(thin); colCount.A[p.c] += 1; }
        if (g === 'U') { d.U.push(full); d.Uh.push(rect(x + 0.5, y + 0.5, mw - 1, mh - 1)); colCount.U[p.c] += 1; }
        if (g === 'F') { d.F.push(full); d.Ft.push(thin); colCount.F[p.c] += 1; }
        if (g === 'K') { d.K.push(full); d.Kr.push(rect(x - 2.5, y - 2.5, mw + 5, mh + 5)); }
      });
      layer.neutral.setAttribute('d', d.neutral.join(''));
      layer.thinA.setAttribute('d', d.A.join(''));
      layer.okU.setAttribute('d', d.U.join(''));
      layer.hollowU.setAttribute('d', d.Uh.join(''));
      layer.okF.setAttribute('d', d.F.join(''));
      layer.thinF.setAttribute('d', d.Ft.join(''));
      layer.okK.setAttribute('d', d.K.join(''));
      layer.ringK.setAttribute('d', d.Kr.join(''));
      svg.setAttribute('viewBox', `0 0 ${fw} ${fh}`);
      svg.setAttribute('width', fw);
      svg.setAttribute('height', fh);
      // cumulative counts per column, for the exact counter under the sweep
      const cum = {};
      Object.keys(colCount).forEach((g) => {
        const a = [0];
        colCount[g].forEach((v, i) => { a[i + 1] = a[i] + v; });
        cum[g] = a;
      });
      G = { fw, fh, cols, rowsUsed, cw, ch, x0, y0, gw, gh, colCount, cum };
      return true;
    };
    const passedCount = (g, s) => {
      const k = Math.floor(s);
      if (k >= G.cols) return G.cum[g][G.cols];
      return G.cum[g][k] + (s - k) * G.colCount[g][k];
    };

    /* --------------------- one progress value per object ------------------ */
    const st = { t: 1, v: 0 };
    let lastUnit = -1;
    const setRect = (el, x, y, w, h) => {
      el.setAttribute('x', x.toFixed(2)); el.setAttribute('y', y.toFixed(2));
      el.setAttribute('width', Math.max(0, w).toFixed(2)); el.setAttribute('height', Math.max(0, h).toFixed(2));
    };
    const apply = () => {
      const s = STRINGS[lang] || STRINGS.en;
      const t = Math.max(0, Math.min(4, st.t));
      let count;
      if (G) {
        const { cols, cw, ch, x0, y0, fw, fh, rowsUsed, gh } = G;
        // Flood: exactly floor(t * N) marks shown, filling from the bottom
        const shown = t >= 1 ? N : Math.floor(t * N);
        const full = Math.floor(shown / cols);
        const part = shown - full * cols;
        if (t >= 1) {
          setRect(cFlood[0], 0, 0, fw, fh);
          setRect(cFlood[1], 0, 0, 0, 0);
        } else {
          setRect(cFlood[0], 0, y0 + (rowsUsed - full) * ch, fw, full * ch);
          setRect(cFlood[1], x0, y0 + (rowsUsed - full - 1) * ch, part * cw, ch);
        }
        // Sweeps, one per pass, left to right over the columns
        const sw = { a: clamp01(t - 1) * cols, b: clamp01(t - 2) * cols, c: clamp01(t - 3) * cols };
        ['a', 'b', 'c'].forEach((k) => {
          const xs = x0 + sw[k] * cw;
          setRect(cL[k], -2, -2, xs + 2, fh + 4);
          setRect(cR[k], xs, -2, fw - xs + 2, fh + 4);
        });
        const active = t > 1 && t < 4 && Math.abs(t - Math.round(t)) > 0.0005 ? (t < 2 ? sw.a : t < 3 ? sw.b : sw.c) : -1;
        if (active > 0 && active < cols) {
          const xs = x0 + active * cw;
          sweep.setAttribute('x1', xs.toFixed(2)); sweep.setAttribute('x2', xs.toFixed(2));
          sweep.setAttribute('y1', (y0 - 3).toFixed(2)); sweep.setAttribute('y2', (y0 + gh + 3).toFixed(2));
          sweep.style.opacity = 1;
        } else sweep.style.opacity = 0;
        if (t <= 1) count = shown;
        else if (t <= 2) count = N - passedCount('A', sw.a);
        else if (t <= 3) count = N_ABS - passedCount('U', sw.b);
        else count = N_FT - passedCount('F', sw.c);
      } else {
        count = t <= 1 ? t * N : t <= 2 ? N_ABS : t <= 3 ? N_FT : N_KEEP;
      }
      num.textContent = fmt(count);
      const u = t <= 1 ? 0 : t <= 2 ? 1 : t <= 3 ? 2 : 3;
      if (u !== lastUnit) { unit.textContent = s.units[u]; lastUnit = u; }
      // Study list: the card and its rows from one value
      const v = clamp01(st.v);
      studies.style.opacity = smooth(0, 0.35, v);
      studies.style.transform = rm ? '' : `translateY(${((1 - v) * 18).toFixed(2)}px)`;
      studies.style.visibility = v > 0.001 ? 'visible' : 'hidden';
      rows.forEach((row, k) => {
        const rp = smooth(0.2 + k * 0.14, 0.62 + k * 0.14, v);
        row.style.opacity = rp;
        row.style.transform = rm ? '' : `translateX(${((1 - rp) * -12).toFixed(2)}px)`;
      });
    };

    /* ------------------------------ text ------------------------------ */
    const captionEl = (s, k) => {
      const el = document.createElement(flow ? 'li' : 'div');
      el.className = 'viz-caption';
      el.innerHTML = '<span class="viz-caption__step"></span><span class="viz-caption__title"></span><span class="viz-caption__text"></span>';
      el.children[0].textContent = `${k + 1} / ${STEPS}`;
      el.children[1].textContent = s.steps[k].title;
      el.children[2].textContent = s.steps[k].text;
      return el;
    };
    const writeText = () => {
      const s = STRINGS[lang] || STRINGS.en;
      root.setAttribute('aria-label', s.summary);
      $('[data-routes-label]').textContent = s.routesLabel;
      root.querySelectorAll('[data-route]').forEach((el) => { el.textContent = s.routes[Number(el.dataset.route)]; });
      root.querySelectorAll('[data-rev]').forEach((el) => { el.textContent = s.reviewer(el.dataset.rev); });
      $('[data-rule]').textContent = s.rule[step >= 2 ? 1 : 0];
      Object.entries(lg).forEach(([k, el]) => { el.querySelector('span').textContent = s.legend[k]; });
      $('[data-list-head]').textContent = s.listHead(N_KEEP, rows.length);
      root.querySelectorAll('[data-reasons]').forEach((el) => { el.textContent = s.reasons; });
      lastUnit = -1;
      if (flow) return;
      const cap = captionEl(s, step);
      cap.setAttribute('aria-live', 'polite');
      textBox.replaceChildren(cap);
    };

    // Flow: every caption in order, as the mount's last child. Rebuilt only
    // when the language changes (the swipe strip keeps its place otherwise)
    const writeSteps = () => {
      if (!flow) return;
      const s = STRINGS[lang] || STRINGS.en;
      const ol = document.createElement('ol');
      ol.className = 'viz-steps';
      s.steps.forEach((_, k) => ol.append(captionEl(s, k)));
      const old = root.querySelector(':scope > ol.viz-steps');
      if (old) old.replaceWith(ol); else root.append(ol);
    };

    /* ----------------------------- render ----------------------------- */
    const T_OF = [1, 2, 4, 4];
    // Elements shown per step (opacity 0 or 1 when settled)
    const VIS = (i) => new Map([
      [routes, i === 0 ? 1 : 0],
      [reviewers, i >= 1 ? 1 : 0],
      [lg.mark, 1],
      [lg.kept, i >= 1 ? 1 : 0],
      [lg.out, i >= 1 ? 1 : 0],
      [lg.noft, i >= 2 ? 1 : 0],
    ]);
    const setOpacity = (el, o) => { if (gsap) gsap.set(el, { opacity: o }); else el.style.opacity = o; };

    const render = (i, { animate = false, fromStart = false } = {}) => {
      const prevStep = step;
      step = i;
      writeText();
      tl?.kill();
      tl = null;
      const T = T_OF[i];
      const V = i >= 3 ? 1 : 0;
      const vis = VIS(i);
      setOpacity(wrap, 1);
      root.dataset.step = String(i);
      routes.inert = i !== 0;
      reviewers.inert = i === 0;

      if (!gsap || !animate) {
        st.t = T; st.v = V;
        apply();
        vis.forEach((o, el) => setOpacity(el, o));
        return;
      }
      if (rm) {
        st.t = T; st.v = V;
        apply();
        vis.forEach((o, el) => setOpacity(el, o));
        tl = gsap.timeline();
        if (prevStep !== i) tl.fromTo(wrap, { opacity: 0.35 }, { opacity: 1, duration: 0.35, ease: 'none' }, 0);
        if (V) tl.fromTo(studies, { opacity: 0 }, { opacity: 1, duration: 0.35, ease: 'none' }, 0);
        return;
      }
      tl = gsap.timeline();
      if (fromStart) {
        st.t = 0; st.v = 0;
        apply();
        tl.to(st, { t: 1, duration: 1.6, ease: 'power2.out', onUpdate: apply }, 0.1);
      } else if (st.t < 2.0005 && T === 4) {
        // Full text: availability first, a beat, then the reviewers' pass
        tl.to(st, { t: 3, duration: 0.95, ease: 'power2.inOut', onUpdate: apply }, 0);
        tl.to(st, { t: 4, duration: 0.95, ease: 'power2.inOut', onUpdate: apply }, 1.3);
      } else if (Math.abs(st.t - T) > 0.0005) {
        tl.to(st, { t: T, duration: Math.abs(st.t - T) > 1.5 ? 1.2 : 1.0, ease: 'power2.inOut', onUpdate: apply }, 0);
      }
      if (Math.abs(st.v - V) > 0.0005) {
        tl.to(st, { v: V, duration: V ? 1.1 : 0.5, ease: V ? 'power3.out' : 'power2.out', onUpdate: apply }, 0);
      }
      vis.forEach((o, el) => {
        const cur = Number(gsap.getProperty(el, 'opacity'));
        if (Math.abs(cur - o) < 0.001) return;
        tl.to(el, { opacity: o, duration: 0.5, ease: 'power2.out' }, o > cur ? 0.3 : 0);
      });
    };

    let roPending = false;
    const onResize = () => {
      if (roPending) return;
      roPending = true;
      requestAnimationFrame(() => { roPending = false; if (build()) apply(); });
    };
    const ro = 'ResizeObserver' in window ? new ResizeObserver(onResize) : null;
    ro?.observe(wrap);

    writeText();
    writeSteps();
    build();
    render(step);

    return {
      steps: STEPS,
      enter({ direction, step: s, immediate }) {
        build();
        const fromStart = !immediate && direction > 0 && gsap && !rm && s === 0;
        if (fromStart) render(0, { animate: true, fromStart: true });
        else render(s);
      },
      goToStep(i, { immediate, animate } = {}) {
        if (i === step && tl?.isActive()) return; // already heading there
        render(i, { animate: animate !== false && !immediate && Math.abs(i - step) === 1 });
      },
      leave() {
        tl?.progress(1);
      },
      setLang(next) {
        lang = next;
        writeText();
        writeSteps();
        apply();
      },
      destroy() {
        tl?.kill();
        ro?.disconnect();
        root.replaceChildren();
      },
    };
  },
};
