// js/viz/ablation.js
// Panel `ablation` (4 steps). What it explains: taking away structured
// reading makes the list miss things, taking away the cause-and-effect
// graph makes it bloat, so the full system gives the best balance.
//
// A small-multiples grid: three columns (case studies) by four rows
// (versions), one measure at a time in the same layout. When the measure
// changes, the same bars morph to the new values and the axis crossfades.
// Every number is read from js/data/sda.js and formatted here. The SVG
// viewBox equals the rendered pixel size, so font sizes are rendered px.
//
// One value per object: f<c><r> is the length of the bar in column c,
// row r (fraction of its axis). Layers (title, ticks, numbers of one
// measure) fade as groups.

import data from '../data/sda.js';

const STEPS = 4;
const SYS = ['gpt54_baseline', 'retrieval_matched', 'no_dag', 'sda'];
const SDA_ROW = 3;
const MEASURES = ['recall', 'size_concepts', 'f1'];
const STEP_MEASURE = [null, 0, 1, 2];

const STRINGS = {
  en: {
    summary: 'Small charts: four versions of the system on three case studies, one measure at a time. Handed the same papers, the model finds less of the human list than SDA. Without the cause-and-effect graph, SDA\u2019s list grows longer than the human list. Full SDA has the highest overlap in all three cases.',
    cases: ['Preventive antibiotics and resistance', 'Breastfeeding and thinking skills', 'Blood transfusion in intensive care'],
    rows: [
      { name: 'Asked directly', desc: 'The AI model, given only the question' },
      { name: 'Handed the same papers', desc: 'The same model, also given the papers SDA found' },
      { name: 'SDA without the graph', desc: 'Structured reading of the papers, no cause-and-effect graph' },
      { name: 'SDA', desc: 'Structured reading and the cause-and-effect graph' },
    ],
    measures: [
      { title: 'share of the human list found', term: 'recall' },
      { title: 'size of the list (variables)', term: 'concepts' },
      { title: 'overlap with the human list', term: 'F1' },
    ],
    versions: 'What each version is given',
    human: (n) => `human list ${n}`,
    humanRow: 'Human list',
    best: 'highest',
    tableRecall: 'Share of the human list found (recall)',
    tableSize: 'Size of the list, in variables',
    version: 'Version',
    steps: [
      { title: 'Four versions', text: 'Each version gets a different amount of help. All four answer the same three questions, five times each.' },
      { title: 'Papers alone still miss things', text: 'Bars show the share of the human list each version found. Handed the same papers, the model still finds less than SDA.' },
      { title: 'No graph, a bloated list', text: 'Bars now show how long each list is. Without the graph, SDA\u2019s list grows longer than the human list; with it, the list stays much closer.' },
      { title: 'The best balance', text: 'Overlap rewards finding the human list\u2019s variables without adding extra ones. Full SDA scores highest in all three cases.' },
    ],
  },
  zh: {
    summary: '一组小图：四个版本在三个案例上的表现，每次只看一个指标。只给同样的论文，模型找到的人类清单变量仍比 SDA 少；去掉因果图，SDA 的清单比人类清单更长；完整的 SDA 在三个案例中重合度都最高。',
    cases: ['预防性抗生素与耐药', '母乳喂养与认知能力', '重症监护中的输血'],
    rows: [
      { name: '直接提问', desc: '只给 AI 模型研究问题' },
      { name: '给同样的论文', desc: '同一个模型，另外给它 SDA 找到的论文' },
      { name: '去掉因果图的 SDA', desc: '结构化地读论文，但不画因果图' },
      { name: 'SDA', desc: '结构化地读论文，再画因果图' },
    ],
    measures: [
      { title: '找到的人类清单比例', term: 'recall' },
      { title: '清单长度（变量数）', term: 'concepts' },
      { title: '与人类清单的重合度', term: 'F1' },
    ],
    versions: '每个版本得到什么',
    human: (n) => `人类清单 ${n}`,
    humanRow: '人类清单',
    best: '最高',
    tableRecall: '找到的人类清单比例（recall）',
    tableSize: '清单长度（变量数）',
    version: '版本',
    steps: [
      { title: '四个版本', text: '四个版本得到的帮助各不相同。它们回答同样三个问题，每个问题运行五次。' },
      { title: '只给论文，仍会遗漏', text: '条形表示每个版本找到了人类清单中的多大比例。即使拿到同样的论文，模型找到的仍比 SDA 少。' },
      { title: '没有因果图，清单臃肿', text: '条形现在表示清单的长度。去掉因果图，SDA 的清单比人类清单更长；有了因果图，长度接近得多。' },
      { title: '兼顾得最好', text: '重合度既看找得全不全，也看有没有多列。完整的 SDA 在三个案例中都得分最高。' },
    ],
  },
};

/* ------------------------------ data ------------------------------ */
const CASES = data.cases.slice(0, 3);
const HUES = ['var(--hue-a)', 'var(--hue-b)', 'var(--hue-c)'];
const val = (c, r, m) => CASES[c].systems[SYS[r]][MEASURES[m]].mean;
const SIZE_MAX = Math.ceil(Math.max(...CASES.flatMap((c, ci) => [c.reference_size, ...SYS.map((_, r) => val(ci, r, 1))])) / 10) * 10;
const AXIS_MAX = [1, SIZE_MAX, 1];
const BEST_F1 = CASES.map((_, c) => SYS.reduce((best, _s, r) => (val(c, r, 2) > val(c, best, 2) ? r : best), 0));

/* ----------------------------- helpers ----------------------------- */
const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}, parent) => {
  const el = document.createElementNS(NS, tag);
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  if (parent) parent.append(el);
  return el;
};
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const easeOut = (x) => 1 - Math.pow(1 - x, 3);
const round = (x, d) => { const m = 10 ** d; return Math.round((x + Number.EPSILON) * m) / m; };
const fmt = (x, m) => (m === 1 ? round(x, 1).toFixed(1) : round(x, 2).toFixed(2));
const setAttrs = (el, attrs) => { Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v)); };
const TOKEN_RE = /[\u2E80-\u9FFF\uFF00-\uFFEF]|[^\s\u2E80-\u9FFF\uFF00-\uFFEF]+\s*|\s+/g;
// Wrap text into tspans no wider than maxW; returns the number of lines
const wrap = (el, str, maxW, lh, x) => {
  el.replaceChildren();
  const tokens = String(str).match(TOKEN_RE) || [];
  let line = '';
  let n = 0;
  let span = svgEl('tspan', { x, dy: 0 }, el);
  tokens.forEach((tok) => {
    const next = line + tok;
    span.textContent = next.trimEnd();
    let w = 0;
    try { w = span.getComputedTextLength(); } catch (e) { w = 0; }
    if (w > maxW && line.trim()) {
      span.textContent = line.trimEnd();
      n += 1;
      span = svgEl('tspan', { x, dy: lh }, el);
      line = tok.trimStart();
      span.textContent = line;
    } else {
      line = next;
    }
  });
  return n + 1;
};

/* --------------------------- step states --------------------------- */
const CELLS = [];
for (let c = 0; c < 3; c += 1) for (let r = 0; r < 4; r += 1) CELLS.push([c, r]);
const fk = (c, r) => `f${c}${r}`;
// desc: the version descriptions (phone only: they share the bar area)
const KEYS = ['frame', 'm0', 'm1', 'm2', 'axS', 'axZ', 'human', 'gap', 'best', 'desc', ...CELLS.map(([c, r]) => fk(c, r))];
const TARGET = (i) => {
  const m = STEP_MEASURE[i];
  const t = {
    frame: 1,
    m0: m === 0 ? 1 : 0,
    m1: m === 1 ? 1 : 0,
    m2: m === 2 ? 1 : 0,
    axS: m === 0 || m === 2 ? 1 : 0,
    axZ: m === 1 ? 1 : 0,
    human: m === 1 ? 1 : 0,
    gap: m === 0 ? 1 : 0,
    best: m === 2 ? 1 : 0,
    desc: m === null ? 1 : 0,
  };
  CELLS.forEach(([c, r]) => { t[fk(c, r)] = m === null ? 0 : val(c, r, m) / AXIS_MAX[m]; });
  return t;
};
const WINDOW = (k, up) => {
  if (/^f\d\d$/.test(k)) { const c = Number(k[1]); return [0.08 + c * 0.06, 0.8 + c * 0.06]; }
  switch (k) {
    case 'frame': return [0, 0.6];
    case 'm0': case 'm1': case 'm2': case 'axS': case 'axZ': return up ? [0.42, 0.85] : [0, 0.38];
    case 'desc': return up ? [0.68, 1] : [0, 0.12];
    default: return up ? [0.7, 1] : [0, 0.3]; // human, gap, best
  }
};
// Emphasis of each row per step: 'sda' | 'strong' | 'faint' | 'plain'
const EMPH = (i, r) => {
  if (r === SDA_ROW) return i === 0 ? 'plain' : 'sda';
  if (i === 1) return r === 1 ? 'strong' : 'faint';
  if (i === 2) return r === 2 ? 'strong' : 'faint';
  return 'plain';
};

export default {
  init(root, ctx) {
    const gsap = ctx.gsap;
    const flow = ctx.mode === 'flow';
    const rm = ctx.reducedMotion;
    let lang = ctx.lang;
    let step = 0;
    let tl = null;
    const view = Object.fromEntries(KEYS.map((k) => [k, 0]));

    /* ------------------------------ DOM ------------------------------ */
    // Deck: the grid, then a caption strip. Flow (phone): a fixed-height
    // figure (the compact grid), then the caption list as the
    // mount's last child
    root.setAttribute('role', 'img');
    if (flow) {
      root.classList.add('abl--flow');
      root.innerHTML = `
        <div class="abl__fig">
          <div class="abl__chart"></div>
        </div>`;
    } else {
      root.innerHTML = `
        <div class="abl__chart"></div>
        <div class="abl__tables"></div>
        <div class="abl__foot">
          <div class="abl__text"></div>
        </div>`;
    }
    const textBox = root.querySelector('.abl__text');
    const chart = root.querySelector('.abl__chart');
    const tables = root.querySelector('.abl__tables');
    let stepsList = null;

    const svg = svgEl('svg', { 'aria-hidden': 'true', focusable: 'false', class: 'abl__svg' });
    chart.append(svg);
    const gFrame = svgEl('g', {}, svg);
    const gGrid = svgEl('g', {}, gFrame);
    const gRules = svgEl('g', {}, gFrame);
    const rowRules = [0, 1, 2, 3, 4].map(() => svgEl('line', { class: 'abl__rule' }, gRules));
    // measure titles (top left), one per measure, crossfading
    const mTitle = MEASURES.map(() => {
      const g = svgEl('g', {}, gFrame);
      return { g, title: svgEl('text', { class: 'abl__mtitle' }, g), term: svgEl('text', { class: 'abl__term' }, g) };
    });
    const versionsTitle = svgEl('text', { class: 'abl__mtitle' }, gFrame);
    // row labels (grid layout)
    const rowLab = SYS.map((_, r) => ({
      name: svgEl('text', { class: 'abl__rname', 'data-row': r }, gFrame),
      desc: svgEl('text', { class: 'abl__rdesc' }, gFrame),
    }));
    // columns
    const cols = CASES.map((c, ci) => {
      const head = {
        sw: svgEl('rect', { fill: HUES[ci] }, gFrame),
        name: svgEl('text', { class: 'abl__cname', fill: HUES[ci] }, gFrame),
        db: svgEl('text', { class: 'abl__term' }, gFrame),
      };
      const gS = svgEl('g', {}, gGrid);
      const gZ = svgEl('g', {}, gGrid);
      const mk = (g, max, values) => values.map((v) => ({
        v,
        line: svgEl('line', { class: v === 0 ? 'abl__zero' : 'abl__grid' }, g),
        label: svgEl('text', { class: 'abl__tick' }, g),
        max,
      }));
      const ticksS = mk(gS, 1, [0, 0.25, 0.5, 0.75, 1]);
      const ticksZ = mk(gZ, SIZE_MAX, Array.from({ length: SIZE_MAX / 10 + 1 }, (_, j) => j * 10));
      const human = {
        line: svgEl('line', { class: 'abl__human' }, gFrame),
        label: svgEl('text', { class: 'abl__human-label' }, gFrame),
      };
      const cells = SYS.map((_, r) => ({
        r,
        lab: svgEl('text', { class: 'abl__clab', 'data-row': r }, gFrame), // stacked layout only
        bar: svgEl('rect', { class: 'abl__bar', 'data-row': r }, gFrame),
        nums: MEASURES.map((__, m) => svgEl('text', { class: 'abl__num', 'data-row': r }, gFrame)),
      }));
      const gap = {
        guide: svgEl('line', { class: 'abl__guide' }, gFrame),
        span: svgEl('path', { class: 'abl__span' }, gFrame),
        label: svgEl('text', { class: 'abl__gap' }, gFrame),
      };
      const best = svgEl('text', { class: 'abl__best' }, gFrame);
      // phone: the human list size as a number at the top of the dashed line
      if (flow) human.num = svgEl('text', { class: 'abl__human-label abl__human-num' }, gFrame);
      // phone: a hue rule over the column (the names are in a key above)
      if (flow) head.rule = svgEl('rect', { fill: HUES[ci] }, gFrame);
      return { c, ci, head, gS, gZ, ticksS, ticksZ, human, cells, gap, best };
    });
    // phone: one key for the dashed line, in the row-label column
    const humanKey = flow ? {
      line: svgEl('line', { class: 'abl__human' }, gFrame),
      label: svgEl('text', { class: 'abl__human-label' }, gFrame),
    } : null;

    /* ----------------------------- layout ----------------------------- */
    let L = null;
    const layout = () => {
      if (flow) { layoutCompact(); apply(); return; }
      const w = Math.max(280, chart.clientWidth || 0);
      const stacked = flow || w < 600;
      const k = stacked ? 1 : clamp((chart.clientHeight || 468) / 468, 1, 1.25);
      const fs = { name: 14 * k, small: 12 * k, num: 13 * k };
      svg.style.setProperty('--abl-fs-name', `${fs.name}px`);
      svg.style.setProperty('--abl-fs-small', `${fs.small}px`);
      svg.style.setProperty('--abl-fs-num', `${fs.num}px`);
      const lhName = Math.round(18 * k);
      const lhSmall = Math.round(16 * k);
      const numW = Math.round(46 * k);
      L = { w, k, stacked, lhName, lhSmall, numW, fs };
      if (stacked) layoutStacked(); else layoutGrid();
      svg.setAttribute('viewBox', `0 0 ${w} ${L.H}`);
      svg.setAttribute('width', w);
      svg.setAttribute('height', L.H);
      if (flow || stacked) chart.style.height = `${L.H}px`; else chart.style.height = '';
      apply();
    };

    const layoutGrid = () => {
      const { w, k, lhName, lhSmall, numW } = L;
      const H = Math.max(300, chart.clientHeight || 468);
      const labW = Math.round(clamp(w * 0.21, 168, 300));
      const gapL = Math.round(24 * k);
      const colGap = Math.round(28 * k);
      const cw = (w - labW - gapL - colGap * 2) / 3;
      const cx = (ci) => labW + gapL + ci * (cw + colGap);
      // column heads
      let headLines = 0;
      cols.forEach((col, ci) => {
        const x = cx(ci);
        col.head.sw.style.display = '';
        const n1 = wrap(col.head.name, (STR().cases[ci]), cw - 14 * k, lhName, x + 14 * k);
        const n2 = wrap(col.head.db, col.c.database, cw - 14 * k, lhSmall, x + 14 * k);
        col._n1 = n1;
        headLines = Math.max(headLines, n1 * lhName + n2 * lhSmall);
      });
      const headTop = Math.round(14 * k);
      cols.forEach((col, ci) => {
        const x = cx(ci);
        setAttrs(col.head.name, { x: x + 14 * k, y: headTop });
        col.head.name.querySelectorAll('tspan').forEach((t) => t.setAttribute('x', x + 14 * k));
        setAttrs(col.head.sw, { x, y: headTop - 9 * k, width: 8 * k, height: 8 * k, rx: 1 });
        setAttrs(col.head.db, { x: x + 14 * k, y: headTop + col._n1 * lhName - 1 });
      });
      // measure titles in the top-left slot
      mTitle.forEach((t, m) => {
        const n = wrap(t.title, STR().measures[m].title, labW - 4, lhName, 0);
        setAttrs(t.title, { x: 0, y: headTop });
        setAttrs(t.term, { x: 0, y: headTop + n * lhName });
      });
      wrap(versionsTitle, STR().versions, labW - 4, lhName, 0);
      setAttrs(versionsTitle, { x: 0, y: headTop });
      const annY = headTop + headLines + Math.round(4 * k); // human list labels
      const gridTop = annY + Math.round(12 * k);
      const bottomH = Math.round(26 * k);
      const R = (H - gridTop - bottomH) / 4;
      // row labels
      let need = 0;
      rowLab.forEach((rl, r) => {
        const top = gridTop + r * R;
        setAttrs(rl.name, { x: 0, y: top + R * 0.5 - 2 * k });
        const nd = wrap(rl.desc, STR().rows[r].desc, labW - 8, lhSmall, 0);
        setAttrs(rl.desc, { x: 0, y: top + R * 0.5 - 2 * k + lhSmall + 2 });
        need = Math.max(need, lhName + nd * lhSmall);
        rl.name.style.display = '';
        rl.desc.style.display = '';
      });
      // centre the label block vertically on the bar line
      rowLab.forEach((rl, r) => {
        const top = gridTop + r * R;
        const blockH = need;
        const y0 = top + (R - blockH) / 2 + 13 * k;
        setAttrs(rl.name, { y: y0 });
        setAttrs(rl.desc, { y: y0 + lhSmall + 3 * k });
        rl.desc.querySelectorAll('tspan').forEach((t) => t.setAttribute('x', 0));
      });
      rowRules.forEach((ln, j) => {
        const y = Math.round(gridTop + j * R) + 0.5;
        setAttrs(ln, { x1: 0, x2: w, y1: y, y2: y });
        ln.style.display = j === 0 || j === 4 ? 'none' : '';
      });
      L = { ...L, H, labW, cw, cx, gridTop, R, annY, bottomH, barY: (r) => gridTop + r * R + R * 0.5 - 4 * k, rowBlockNeed: need };
      cols.forEach((col) => col.cells.forEach((cell) => { cell.lab.style.display = 'none'; }));
      versionsTitle.style.display = '';
      placeColumns();
    };

    const layoutStacked = () => {
      const { w, k, lhName, lhSmall } = L;
      const cw = w;
      const titleY = 14;
      mTitle.forEach((t, m) => {
        const n = wrap(t.title, STR().measures[m].title, w - 60, lhName, 0);
        setAttrs(t.title, { x: 0, y: titleY });
        setAttrs(t.term, { x: 0, y: titleY + n * lhName });
      });
      versionsTitle.style.display = 'none';
      rowLab.forEach((rl) => { rl.name.style.display = 'none'; rl.desc.style.display = 'none'; });
      rowRules.forEach((ln) => { ln.style.display = 'none'; });
      let y = titleY + lhName + lhSmall + 20;
      const rowH = 40;
      const tops = [];
      cols.forEach((col, ci) => {
        const n1 = wrap(col.head.name, STR().cases[ci], cw - 14, lhName, 14);
        setAttrs(col.head.name, { x: 14, y: y + 14 });
        setAttrs(col.head.sw, { x: 0, y: y + 5, width: 8, height: 8, rx: 1 });
        const n2 = wrap(col.head.db, col.c.database, cw - 14, lhSmall, 14);
        setAttrs(col.head.db, { x: 14, y: y + 14 + n1 * lhName - 1 });
        const gTop = y + 14 + n1 * lhName + n2 * lhSmall + 4;
        tops.push(gTop);
        y = gTop + rowH * 4 + 36 + 30;
      });
      const H = y - 30;
      L = { ...L, H, cw, cx: () => 0, colTop: tops, R: rowH, stackRowH: rowH };
      L.barY = null;
      placeColumns();
    };

    // Phone: a compact grid in the fixed figure box. Version names once, as
    // row labels on the left; the three cases as narrow columns; the number
    // of each bar above its right end; axis ends and the human list size in
    // one line under the column heads. Step 1 uses the bar area for the
    // one-line descriptions of the versions.
    const layoutCompact = () => {
      const w = Math.max(240, chart.clientWidth || 0);
      const Hc = Math.max(240, chart.clientHeight || 400);
      const k = 1;
      const fs = { name: 14, small: 12, num: 13 };
      svg.style.setProperty('--abl-fs-name', `${fs.name}px`);
      svg.style.setProperty('--abl-fs-small', `${fs.small}px`);
      svg.style.setProperty('--abl-fs-num', `${fs.num}px`);
      const lhS = 15;
      const labW = Math.round(clamp(w * 0.3, 92, 112));
      const gapL = 8;
      const colGap = 12;
      const cw = (w - labW - gapL - colGap * 2) / 3;
      const cx = (ci) => labW + gapL + ci * (cw + colGap);
      // title slot: measure title with its term beside it (or under it)
      const titleY = 15;
      let titleH = 0;
      const placeTitle = (t, m) => {
        const n = wrap(t.title, STR().measures[m].title, w - 2, lhS + 3, 1);
        setAttrs(t.title, { x: 1, y: titleY });
        const last = t.title.lastElementChild;
        let lw = 0;
        try { lw = last.getComputedTextLength(); } catch (e) { lw = 0; }
        let termW = 0;
        try { termW = t.term.getComputedTextLength(); } catch (e) { termW = 0; }
        const inline = 1 + lw + 8 + termW <= w;
        const ly = titleY + (n - 1) * (lhS + 3);
        if (inline) setAttrs(t.term, { x: 1 + lw + 8, y: ly });
        else setAttrs(t.term, { x: 1, y: ly + lhS + 1 });
        titleH = Math.max(titleH, ly + (inline ? 0 : lhS + 1));
      };
      mTitle.forEach(placeTitle);
      const nv = wrap(versionsTitle, STR().versions, w - 2, lhS + 3, 1);
      setAttrs(versionsTitle, { x: 1, y: titleY });
      versionsTitle.style.display = '';
      titleH = Math.max(titleH, titleY + (nv - 1) * (lhS + 3));
      // case key: swatch + case name, one line each (columns follow its order)
      let y = titleH + 24;
      cols.forEach((col, ci) => {
        col.head.sw.style.display = '';
        const n = wrap(col.head.name, STR().cases[ci], w - 15, 17, 15);
        setAttrs(col.head.name, { x: 15, y });
        setAttrs(col.head.sw, { x: 1, y: y - 9, width: 8, height: 8, rx: 1 });
        col.head.db.style.display = 'none';
        y += n * 17 + (ci < 2 ? 2 : 0);
      });
      const annY = y + 14; // axis ends, human list size
      const gridTop = annY + 9;
      // a hue rule over each column, at the top of the grid
      cols.forEach((col, ci) => setAttrs(col.head.rule, { x: cx(ci), y: gridTop - 3, width: cw, height: 2 }));
      // row labels and descriptions: wrapped, then rows sized to fit
      let need = 34;
      const descX = cx(0);
      const descW = w - descX - 3;
      const lines = rowLab.map((rl, r) => {
        rl.name.style.display = '';
        rl.desc.style.display = '';
        const a = wrap(rl.name, STR().rows[r].name, labW - 1, lhS, 1);
        const b = wrap(rl.desc, STR().rows[r].desc, descW, lhS, descX);
        need = Math.max(need, Math.max(a, b) * lhS + 12);
        return [a, b];
      });
      const bottomH = 18; // room for the gap / highest label under the last row
      const R = Math.max(need, Math.min(80, (Hc - gridTop - bottomH) / 4));
      rowLab.forEach((rl, r) => {
        const mid = gridTop + r * R + R / 2;
        const [a, b] = lines[r];
        setAttrs(rl.name, { x: 1, y: mid - (a * lhS) / 2 + 11 });
        setAttrs(rl.desc, { x: descX, y: mid - (b * lhS) / 2 + 11 });
      });
      rowRules.forEach((ln, j) => {
        const y = Math.round(gridTop + j * R) + 0.5;
        setAttrs(ln, { x1: 0, x2: w, y1: y, y2: y });
        ln.style.display = j === 0 || j === 4 ? 'none' : '';
      });
      const H = Hc;
      L = { w, k, fs, lhName: 18, lhSmall: lhS, numW: 0, stacked: false, compact: true, H, labW, cw, cx, gridTop, R, annY, bottomH, barY: (r) => gridTop + r * R + R / 2 + 7 };
      cols.forEach((col, ci) => {
        const g0 = gridTop;
        const g1 = gridTop + 4 * R;
        [[col.ticksS, 1], [col.ticksZ, SIZE_MAX]].forEach(([ticks, max]) => {
          ticks.forEach((t, j) => {
            const x = Math.round(xOf(ci, t.v / max)) + 0.5;
            setAttrs(t.line, { x1: x, x2: x, y1: g0, y2: g1 });
            const end = j === ticks.length - 1;
            // only the two ends: inner lines would run through the numbers
            t.label.style.display = j === 0 || end ? '' : 'none';
            t.line.style.display = j === 0 || end ? '' : 'none';
            setAttrs(t.label, { x: j === 0 ? cx(ci) : cx(ci) + cw, y: annY, 'text-anchor': j === 0 ? 'start' : end ? 'end' : 'middle' });
          });
        });
        const hx = Math.round(xOf(ci, col.c.reference_size / SIZE_MAX)) + 0.5;
        setAttrs(col.human.line, { x1: hx, x2: hx, y1: annY + 4, y2: g1 });
        col.human.label.style.display = 'none';
        setAttrs(col.human.num, { x: hx, y: annY, 'text-anchor': 'middle' });
        col.cells.forEach((cell) => { cell.lab.style.display = 'none'; });
      });
      setAttrs(humanKey.line, { x1: 0, x2: 14, y1: annY - 4.5, y2: annY - 4.5 });
      setAttrs(humanKey.label, { x: 19, y: annY });
      svg.setAttribute('viewBox', `0 0 ${w} ${H}`);
      svg.setAttribute('width', w);
      svg.setAttribute('height', H);
    };

    const xOf = (ci, f) => L.cx(ci) + (L.cw - L.numW) * clamp(f, 0, 1.05);
    const barYOf = (ci, r) => (L.stacked ? L.colTop[ci] + r * L.R + 26 : L.barY(r));
    const gridSpan = (ci) => (L.stacked
      ? [L.colTop[ci] + 12, L.colTop[ci] + 4 * L.R + 14]
      : [L.gridTop, L.gridTop + 4 * L.R]);

    // Static per-column geometry (ticks, labels, human line, row labels)
    const placeColumns = () => {
      const { k } = L;
      cols.forEach((col, ci) => {
        const [g0, g1] = gridSpan(ci);
        [[col.ticksS, 1], [col.ticksZ, SIZE_MAX]].forEach(([ticks, max]) => {
          ticks.forEach((t, j) => {
            const x = Math.round(xOf(ci, t.v / max)) + 0.5;
            setAttrs(t.line, { x1: x, x2: x, y1: g0, y2: g1 });
            const showLabel = max === 1 ? (t.v === 0 || t.v === 0.5 || t.v === 1) : true;
            t.label.style.display = showLabel ? '' : 'none';
            setAttrs(t.label, { x, y: g1 + 16 * k, 'text-anchor': j === 0 ? 'start' : 'middle' });
            if (j === 0) t.label.setAttribute('x', L.cx(ci));
          });
        });
        // human list size (size measure only)
        const hx = Math.round(xOf(ci, col.c.reference_size / SIZE_MAX)) + 0.5;
        setAttrs(col.human.line, { x1: hx, x2: hx, y1: (L.stacked ? g0 : L.annY + 4 * k), y2: g1 });
        setAttrs(col.human.label, { x: hx + 4 * k, y: L.stacked ? g0 - 0 : L.annY });
        // stacked: a row label above each bar
        col.cells.forEach((cell) => {
          if (!L.stacked) return;
          cell.lab.style.display = '';
          setAttrs(cell.lab, { x: L.cx(ci), y: barYOf(ci, cell.r) - 9 });
        });
      });
    };

    /* ----------------------------- apply ----------------------------- */
    const apply = () => {
      if (!L) return;
      const v = view;
      const { k } = L;
      gFrame.style.opacity = v.frame;
      mTitle.forEach((t, m) => { t.g.style.opacity = v[`m${m}`]; });
      versionsTitle.style.opacity = clamp(1 - v.m0 - v.m1 - v.m2);
      const C = L.compact === true;
      if (C) {
        // descriptions only while there are no bars (step 1)
        rowLab.forEach((rl) => { rl.desc.style.opacity = clamp(v.desc); });
        humanKey.line.style.opacity = v.human;
        humanKey.label.style.opacity = v.human;
      }
      const barH = (r) => (r === SDA_ROW ? Math.round(8 * k) : Math.round(6 * k));
      cols.forEach((col, ci) => {
        col.gS.style.opacity = v.axS;
        col.gZ.style.opacity = v.axZ;
        col.human.line.style.opacity = v.human;
        col.human.label.style.opacity = v.human;
        if (C) col.human.num.style.opacity = v.human;
        col.cells.forEach((cell) => {
          const f = clamp(v[fk(ci, cell.r)], 0, 1.05);
          const y = barYOf(ci, cell.r);
          const x0 = L.cx(ci);
          const h = barH(cell.r);
          setAttrs(cell.bar, { x: x0, y: y - h / 2, width: Math.max(0, xOf(ci, f) - x0), height: h });
          cell.bar.style.opacity = f > 0.001 ? 1 : 0;
          cell.nums.forEach((n, m) => {
            // phone: the number sits above the right end of its column
            setAttrs(n, { x: C ? x0 + L.cw - 4 : x0 + L.cw, y: C ? y - 9 : y + 4.5 * k });
            n.style.opacity = v[`m${m}`];
          });
        });
        if (C) {
          // phone: no guide through the numbers above; the span under the
          // SDA bar has a tick at each end and the difference under it
          const xr = Math.round(xOf(ci, val(ci, 1, 0))) + 0.5;
          const xs = Math.round(xOf(ci, val(ci, SDA_ROW, 0))) + 0.5;
          const yb = barYOf(ci, SDA_ROW) + 8;
          col.gap.guide.style.display = 'none';
          setAttrs(col.gap.span, { d: `M${xr} ${yb - 4}V${yb}H${xs}V${yb - 4}` });
          setAttrs(col.gap.label, { x: (xr + xs) / 2, y: yb + 13 });
          [col.gap.span, col.gap.label].forEach((el) => { el.style.opacity = v.gap; });
          const b = BEST_F1[ci];
          setAttrs(col.best, { x: L.cx(ci), y: barYOf(ci, b) + 17 });
          col.best.classList.toggle('is-sda', b === SDA_ROW);
          col.best.style.opacity = v.best;
          return;
        }
        // gap (recall): retrieval-matched end, guided down to the SDA row
        const ret = val(ci, 1, 0);
        const sda = val(ci, SDA_ROW, 0);
        const xr = Math.round(xOf(ci, ret)) + 0.5;
        const xs = xOf(ci, sda);
        const y1 = barYOf(ci, 1);
        const yS = barYOf(ci, SDA_ROW);
        const yb = yS + Math.round(10 * k);
        setAttrs(col.gap.guide, { x1: xr, x2: xr, y1: y1 + 5 * k, y2: yb });
        setAttrs(col.gap.span, { d: `M${xr} ${yb}H${xs}M${Math.round(xs) + 0.5} ${yb - 4 * k}V${yb}` });
        setAttrs(col.gap.label, { x: (xr + xs) / 2, y: yb + 15 * k });
        [col.gap.guide, col.gap.span, col.gap.label].forEach((el) => { el.style.opacity = v.gap; });
        // highest overlap
        const b = BEST_F1[ci];
        setAttrs(col.best, { x: x0Best(ci), y: barYOf(ci, b) + 19 * k });
        col.best.classList.toggle('is-sda', b === SDA_ROW);
        col.best.style.opacity = v.best;
      });
    };
    const x0Best = (ci) => L.cx(ci);

    /* ------------------------------ text ------------------------------ */
    const STR = () => STRINGS[lang] || STRINGS.en;
    const caption = (k, s, tag = 'div') => {
      const el = document.createElement(tag);
      el.className = 'viz-caption';
      el.innerHTML = '<span class="viz-caption__step"></span><span class="viz-caption__title"></span><span class="viz-caption__text"></span>';
      el.children[0].textContent = `${k + 1} / ${STEPS}`;
      el.children[1].textContent = s.steps[k].title;
      el.children[2].textContent = s.steps[k].text;
      return el;
    };
    const writeCaption = () => {
      const s = STR();
      if (flow) {
        // Built once, last child of the mount; a language change rewrites the
        // text in place so the shell's swipe strip keeps its state
        if (stepsList && stepsList.isConnected && stepsList.children.length === STEPS) {
          [...stepsList.children].forEach((li, k) => {
            const fresh = caption(k, s, 'li');
            [...li.children].forEach((span, j) => { span.textContent = fresh.children[j].textContent; });
          });
          return;
        }
        const ol = document.createElement('ol');
        ol.className = 'viz-steps';
        for (let k = 0; k < STEPS; k += 1) ol.append(caption(k, s, 'li'));
        if (stepsList?.isConnected) stepsList.replaceWith(ol); else root.append(ol);
        stepsList = ol;
        return;
      }
      const cap = caption(step, s);
      cap.setAttribute('aria-live', 'polite');
      textBox.replaceChildren(cap);
    };
    const writeTables = () => {
      if (!tables) return;
      if (!flow) { tables.replaceChildren(); return; }
      const s = STR();
      const table = (title, m, withHuman) => {
        const head = CASES.map((c, ci) => `<th scope="col"><span class="abl__tsw" style="background:${HUES[ci]}"></span><span class="sr-only"></span></th>`).join('');
        const rows = SYS.map((_, r) => `<tr class="${r === SDA_ROW ? 'is-sda' : ''}"><th scope="row"></th>${CASES.map((__, ci) => `<td>${fmt(val(ci, r, m), m)}</td>`).join('')}</tr>`).join('');
        const human = withHuman ? `<tr class="is-human"><th scope="row"></th>${CASES.map((c) => `<td>${c.reference_size}</td>`).join('')}</tr>` : '';
        const el = document.createElement('table');
        el.className = 'abl__table';
        el.innerHTML = `<caption></caption><thead><tr><th scope="col"></th>${head}</tr></thead><tbody>${rows}${human}</tbody>`;
        el.querySelector('caption').textContent = title;
        el.querySelector('thead th').textContent = s.version;
        el.querySelectorAll('thead .sr-only').forEach((sp, ci) => { sp.textContent = s.cases[ci]; });
        el.querySelectorAll('tbody tr').forEach((tr, r) => { tr.querySelector('th').textContent = r < 4 ? s.rows[r].name : s.humanRow; });
        return el;
      };
      tables.replaceChildren(table(s.tableRecall, 0, false), table(s.tableSize, 1, true));
    };
    const writeText = () => {
      const s = STR();
      root.setAttribute('aria-label', s.summary);
      root.lang = lang === 'zh' ? 'zh-Hans' : 'en';
      mTitle.forEach((t, m) => { t.title.textContent = s.measures[m].title; t.term.textContent = s.measures[m].term; });
      versionsTitle.textContent = s.versions;
      rowLab.forEach((rl, r) => { rl.name.textContent = s.rows[r].name; });
      if (humanKey) humanKey.label.textContent = s.humanRow;
      cols.forEach((col) => {
        col.ticksS.forEach((t) => { t.label.textContent = t.v === 0 ? '0' : t.v === 1 ? '1' : String(t.v); });
        col.ticksZ.forEach((t) => { t.label.textContent = String(t.v); });
        col.human.label.textContent = s.human(col.c.reference_size);
        if (col.human.num) col.human.num.textContent = String(col.c.reference_size);
        col.cells.forEach((cell) => {
          cell.lab.textContent = s.rows[cell.r].name;
          cell.nums.forEach((n, m) => { n.textContent = fmt(val(col.ci, cell.r, m), m); });
        });
        const ret = val(col.ci, 1, 0);
        const sda = val(col.ci, SDA_ROW, 0);
        const d = sda - ret;
        col.gap.label.textContent = `${d >= 0 ? '+' : '\u2212'}${fmt(Math.abs(d), 0)}`;
        col.best.textContent = s.best;
      });
      writeCaption();
      writeTables();
    };
    const setEmphasis = (i) => {
      svg.querySelectorAll('[data-row]').forEach((el) => {
        const e = EMPH(i, Number(el.dataset.row));
        el.classList.toggle('is-sda', e === 'sda');
        el.classList.toggle('is-strong', e === 'strong');
        el.classList.toggle('is-faint', e === 'faint');
      });
      rowLab.forEach((rl, r) => rl.desc.classList.toggle('is-faint', EMPH(i, r) === 'faint'));
    };

    /* ----------------------------- render ----------------------------- */
    const setView = (tgt) => { KEYS.forEach((k) => { view[k] = tgt[k]; }); };
    const render = (i, { animate = false } = {}) => {
      step = i;
      svg.classList.toggle('is-instant', !animate || rm);
      if (!flow) writeCaption();
      setEmphasis(i);
      tl?.kill();
      tl = null;
      const tgt = TARGET(i);
      svg.style.opacity = 1;
      // colour transitions only when a step is played, never on a jump
      svg.classList.toggle('is-instant', !animate || rm);
      if (!animate || rm) requestAnimationFrame(() => requestAnimationFrame(() => svg.classList.remove('is-instant')));
      if (!gsap || !animate) { setView(tgt); apply(); return; }
      if (rm) {
        setView(tgt);
        apply();
        tl = gsap.fromTo(svg, { opacity: 0.2 }, { opacity: 1, duration: 0.35, ease: 'none' });
        return;
      }
      const from = { ...view };
      const prog = { t: 0 };
      tl = gsap.to(prog, {
        t: 1,
        duration: 1.15,
        ease: 'none',
        onUpdate: () => {
          KEYS.forEach((k) => {
            if (from[k] === tgt[k]) { view[k] = tgt[k]; return; }
            const [a, b] = WINDOW(k, tgt[k] > from[k]);
            const e = easeOut(clamp((prog.t - a) / (b - a)));
            view[k] = from[k] + (tgt[k] - from[k]) * e;
          });
          apply();
        },
        onComplete: () => { setView(tgt); apply(); },
      });
    };

    writeText();
    layout();
    render(step);
    const ro = 'ResizeObserver' in window ? new ResizeObserver(() => layout()) : null;
    ro?.observe(chart);
    document.fonts?.ready?.then(() => { if (L) layout(); });

    return {
      steps: STEPS,
      enter({ direction, step: s, immediate }) {
        const fromStart = !immediate && direction > 0 && gsap && !rm && (flow || s === 0);
        if (fromStart) {
          setView(Object.fromEntries(KEYS.map((k) => [k, 0])));
          apply();
          render(s, { animate: true });
        } else {
          render(s);
        }
        layout();
      },
      // deck: adjacent steps animate, jumps cut; the phone swipe strip may
      // pass `animate` explicitly
      goToStep(i, { immediate, animate } = {}) {
        const anim = !immediate && (typeof animate === 'boolean' ? animate : Math.abs(i - step) === 1);
        render(i, { animate: anim });
      },
      leave() {
        if (tl) { tl.progress(1); tl.kill(); tl = null; }
        setView(TARGET(step));
        apply();
        svg.style.opacity = 1;
      },
      setLang(next) {
        lang = next;
        writeText();
        layout();
      },
      destroy() {
        tl?.kill();
        ro?.disconnect();
        root.replaceChildren();
      },
    };
  },
};
