// js/viz/results.js
// Panel `results` (4 steps). What it explains: on three real research
// questions, the list SDA builds overlaps more with the list human
// researchers chose than the list the same AI model gives when asked
// directly; and one concrete thing direct asking misses (ethnicity).
//
// Every number is read from js/data/sda.js and formatted here.
// Geometry: the SVG viewBox equals the rendered pixel size (scale 1), so
// font sizes are rendered pixels. All geometry is derived inside apply()
// from the current view values, one value per object:
//   sda<i>   SDA bar, its five run dots and its number (lane i)
//   base<i>  direct-prompt bar, its run dots and its number
//   c        lane compression (step 4 makes room for the squares)
//   q        square fill progress (squares and both counts)

import data from '../data/sda.js';

const STEPS = 4;
const STRINGS = {
  en: {
    summary: 'Bar chart. For three case studies, the overlap with the list human researchers chose, from 0 to 1, averaged over five runs: SDA against the same AI model asked directly. SDA is higher in all three. Ethnicity is on all three human lists; SDA listed it in almost every run, the direct prompt in none.',
    lanes: ['Preventive antibiotics and resistance', 'Breastfeeding and thinking skills', 'Blood transfusion in intensive care'],
    human: (n) => `human list: ${n} variables`,
    axis: 'overlap with the human list',
    axisTerm: 'F1',
    sda: 'SDA',
    direct: 'same model, asked directly',
    directShort: 'Asked directly',
    block: 'Runs that listed ethnicity',
    blockNote: '3 questions × 5 runs',
    steps: (k) => [
      { title: 'Three case studies', text: 'Three real research questions, each in a different database, each with a list of variables chosen by human researchers.' },
      { title: 'SDA', text: 'Each bar is SDA\u2019s average over five runs; the dots are the single runs.' },
      { title: 'The same model, asked directly', text: 'Asked for the list directly, the same AI model overlaps less with the human list in all three cases.' },
      { title: 'What asking directly misses', text: `Ethnicity is on all three human lists. SDA listed it in ${k.sda} of ${k.n} runs; asked directly, the model ${k.base === 0 ? 'never did' : `did in ${k.base} of ${k.n}`}.` },
    ],
  },
  zh: {
    summary: '条形图：三个案例中，与人类研究者清单的重合度（0 到 1，五次运行的平均值），比较 SDA 与直接提问同一个 AI 模型。三个案例都是 SDA 更高。三份人类清单都包含族裔：SDA 几乎每次运行都列入了它，直接提问一次也没有。',
    lanes: ['预防性抗生素与耐药', '母乳喂养与认知能力', '重症监护中的输血'],
    human: (n) => `人类清单：${n} 个变量`,
    axis: '与人类清单的重合度',
    axisTerm: 'F1',
    sda: 'SDA',
    direct: '同一个模型，直接提问',
    directShort: '直接提问',
    block: '列入“族裔”的运行',
    blockNote: '3 个问题 × 5 次运行',
    steps: (k) => [
      { title: '三个案例', text: '三个真实的研究问题，分别对应三个数据库，每个都有人类研究者选定的变量清单。' },
      { title: 'SDA', text: '每个条形是 SDA 五次运行的平均值，圆点是每一次的结果。' },
      { title: '同一个模型，直接提问', text: '直接向同一个 AI 模型要清单，三个案例中与人类清单的重合度都更低。' },
      { title: '直接提问漏了什么', text: `三份人类清单里都有“族裔”。SDA 在 ${k.n} 次运行中有 ${k.sda} 次列入了它，直接提问${k.base === 0 ? '一次也没有' : `只有 ${k.base} 次`}。` },
    ],
  },
};

/* ------------------------------ data ------------------------------ */
const CASES = data.cases.slice(0, 3);
const HUES = ['var(--hue-a)', 'var(--hue-b)', 'var(--hue-c)'];

// Ethnicity: per run, from the matched-variable lists when published,
// otherwise the first `hits` runs of per_reference_hits (count only).
const ETH = CASES.map((c) => {
  const hit = (c.per_reference_hits || []).find((h) => /thnic/.test(h.reference));
  const name = hit?.reference;
  const runs = (sys) => {
    const byRun = c.systems?.[sys]?.matched_reference_variables_by_run;
    const n = (c.systems?.[sys]?.f1?.runs || []).length || 5;
    if (Array.isArray(byRun) && byRun.length && name) return byRun.map((list) => list.includes(name));
    const k = hit ? hit[sys] : 0;
    return Array.from({ length: n }, (_, j) => j < k);
  };
  const sda = runs('sda');
  const base = runs('gpt54_baseline');
  if (hit && (sda.filter(Boolean).length !== hit.sda || base.filter(Boolean).length !== hit.gpt54_baseline)) {
    console.debug('[viz] results: ethnicity per-run lists disagree with per_reference_hits', c.id);
  }
  return { name, sda, base };
});
const ETH_COUNT = {
  sda: ETH.reduce((s, e) => s + e.sda.filter(Boolean).length, 0),
  base: ETH.reduce((s, e) => s + e.base.filter(Boolean).length, 0),
  n: ETH.reduce((s, e) => s + e.sda.length, 0),
};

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
const fmt2 = (x) => round(x, 2).toFixed(2);
const setAttrs = (el, attrs) => { Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v)); };
const textW = (el) => { try { return el.getComputedTextLength(); } catch (e) { return 0; } };

/* --------------------------- step states --------------------------- */
const KEYS = ['frame', 'legA', 'legB', 'sda0', 'sda1', 'sda2', 'base0', 'base1', 'base2', 'gap', 'c', 'block', 'q'];
const TARGET = (i) => ({
  frame: 1,
  legA: i >= 1 ? 1 : 0,
  legB: i >= 2 ? 1 : 0,
  sda0: i >= 1 ? 1 : 0, sda1: i >= 1 ? 1 : 0, sda2: i >= 1 ? 1 : 0,
  base0: i >= 2 ? 1 : 0, base1: i >= 2 ? 1 : 0, base2: i >= 2 ? 1 : 0,
  gap: i >= 2 ? 1 : 0,
  c: i >= 3 ? 1 : 0,
  block: i >= 3 ? 1 : 0,
  q: i >= 3 ? 1 : 0,
});
// Choreography: [start, end] as fractions of the transition, for a value
// going up and for a value going down
const WINDOW = (k, up, flow = false) => {
  // phone: the block must be gone before the lanes open up again, or it is
  // pushed out of the fixed-height figure
  if (flow && k === 'c' && !up) return [0.3, 0.9];
  const lane = Number(k.slice(-1));
  if (/^(sda|base)\d$/.test(k)) return up ? [lane * 0.08, 0.76 + lane * 0.08] : [0, 0.55];
  switch (k) {
    case 'frame': return [0, 0.6];
    case 'legA': case 'legB': return up ? [0.25, 0.75] : [0, 0.3];
    case 'gap': return up ? [0.68, 1] : [0, 0.3];
    case 'c': return [0, 0.6];
    case 'block': return up ? [0.35, 0.7] : [0, 0.35];
    case 'q': return up ? [0.5, 1] : [0, 0.3];
    default: return [0, 1];
  }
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
    // Deck: text column beside the chart. Flow (phone): a fixed-height figure
    // (the chart), then the caption list as the mount's last child
    root.setAttribute('role', 'img');
    if (flow) {
      root.classList.add('res--flow');
      root.innerHTML = `
        <div class="res__fig">
          <div class="res__chart"></div>
        </div>`;
    } else {
      root.innerHTML = `
        <div class="res__side">
          <div class="res__text"></div>
        </div>
        <div class="res__chart"></div>`;
    }
    const textBox = root.querySelector('.res__text');
    let stepsList = null;
    const chart = root.querySelector('.res__chart');

    const svg = svgEl('svg', { 'aria-hidden': 'true', focusable: 'false', class: 'res__svg' });
    chart.append(svg);
    const gFrame = svgEl('g', { class: 'res__frame' }, svg);
    const gGrid = svgEl('g', {}, gFrame);
    const axisTitle = svgEl('text', { class: 'res__axis-title' }, gFrame);
    const axisTerm = svgEl('text', { class: 'res__term' }, gFrame);
    const axisLine = svgEl('line', { class: 'res__axis' }, gFrame);
    const TICKS = [0, 0.25, 0.5, 0.75, 1];
    const ticks = TICKS.map((v) => ({
      v,
      grid: svgEl('line', { class: v === 0 ? 'res__axis' : 'res__grid' }, gGrid),
      mark: svgEl('line', { class: 'res__axis' }, gFrame),
      label: svgEl('text', { class: 'res__tick' }, gFrame),
    }));
    // legend (top right)
    const legA = svgEl('g', {}, svg);
    const legASw = svgEl('rect', { class: 'res__bar res__bar--sda' }, legA);
    const legAText = svgEl('text', { class: 'res__leg res__leg--sda' }, legA);
    const legB = svgEl('g', {}, svg);
    const legBSw = svgEl('rect', { class: 'res__bar res__bar--base' }, legB);
    const legBText = svgEl('text', { class: 'res__leg' }, legB);

    const gBars = svgEl('g', {}, svg);
    const lanes = CASES.map((c, i) => {
      const g = svgEl('g', {}, gFrame);
      const lane = {
        c,
        g,
        sw: svgEl('rect', { fill: HUES[i] }), // appended last (see below)
        name: svgEl('text', { class: 'res__lane-name', fill: HUES[i] }, g),
        meta: svgEl('text', { class: 'res__meta' }, g),
        meta2: svgEl('text', { class: 'res__meta' }, g),
        baseExt: svgEl('line', { class: 'res__ext' }, gBars),
        baseBar: svgEl('rect', { class: 'res__bar res__bar--base' }, gBars),
        baseDots: (c.systems.gpt54_baseline.f1.runs || []).map(() => svgEl('circle', { class: 'res__dot res__dot--base' }, gBars)),
        sdaBar: svgEl('rect', { class: 'res__bar res__bar--sda' }, gBars),
        sdaDots: (c.systems.sda.f1.runs || []).map(() => svgEl('circle', { class: 'res__dot res__dot--sda' }, gBars)),
        gapTick: svgEl('line', { class: 'res__gap-tick' }, gBars),
        gapText: svgEl('text', { class: 'res__gap' }, gBars),
        sdaNum: svgEl('text', { class: 'res__num res__num--sda' }, gBars),
        baseNum: svgEl('text', { class: 'res__num res__num--base' }, gBars),
      };
      return lane;
    });

    // legend after the bars
    svg.append(legA, legB);
    // Step 4 block: two rows of 15 squares, grouped by case
    const gBlock = svgEl('g', { class: 'res__block' }, svg);
    const blockTitle = svgEl('text', { class: 'res__block-title' }, gBlock);
    const blockNote = svgEl('text', { class: 'res__term' }, gBlock);
    const rowLabel = [svgEl('text', { class: 'res__row res__row--sda' }, gBlock), svgEl('text', { class: 'res__row' }, gBlock)];
    const rowCount = [svgEl('text', { class: 'res__num res__num--sda' }, gBlock), svgEl('text', { class: 'res__num res__num--base' }, gBlock)];
    const groupMarks = CASES.map((_, i) => svgEl('rect', { fill: HUES[i] }, gBlock));
    const squares = [0, 1].map((r) => ETH.flatMap((e, ci) => (r === 0 ? e.sda : e.base).map((found, ri) => ({
      ci, ri, found,
      box: svgEl('rect', { class: 'res__sq' }, gBlock),
      fill: svgEl('rect', { class: 'res__sq-fill' }, gBlock),
    }))));

    // Filled swatches go last, after every text group, so no text sits on
    // top of an earlier filled shape (and the contrast audit measures text
    // against the page, which is what it is drawn on)
    const gSw = svgEl('g', { class: 'res__swatches' }, svg);
    gSw.append(...lanes.map((ln) => ln.sw));

    /* ----------------------------- layout ----------------------------- */
    let L = null;
    // Phone: the chart fills the fixed figure box (CSS height); three lanes
    // whose heads shrink at step 4 to make room for the two rows of squares
    const layoutFlow = () => {
      const w = Math.max(240, chart.clientWidth || 0);
      const H = Math.max(240, chart.clientHeight || 400);
      const s = S();
      lanes.forEach((ln) => {
        ln.meta.textContent = ln.c.database;
        ln.meta2.textContent = s.human(ln.c.reference_size);
      });
      const k = 1;
      const fs = { name: 14, small: 12, num: 13.5 };
      svg.style.setProperty('--res-fs-name', `${fs.name}px`);
      svg.style.setProperty('--res-fs-small', `${fs.small}px`);
      svg.style.setProperty('--res-fs-num', `${fs.num}px`);
      const numW = 40;
      const x0 = 1;
      const x1 = w - numW - 12;
      const titleY = 15;
      const lw = 18;
      const legendW = lw + 6 + textW(legAText) + 20 + lw + 6 + textW(legBText);
      const legendTwoLines = legendW > w;
      const legY = titleY + 20;
      const tickY = legY + (legendTwoLines ? 18 : 0) + 21;
      const axisY = tickY + 8;
      const y0 = axisY + 8;
      const headFull = 49; // name + database + human list size
      const headMin = 18; // name only (step 4)
      const barS = 8;
      const barB = 4;
      const rowGap = 16;
      const laneRest = 4 + barS / 2 + rowGap + barB / 2 + 8;
      // block: title (+ note on its own line if it does not fit), group
      // marks, then per row a label line and a row of 15 squares
      const sqGap = 3;
      const grpGap = 10;
      const sq = Math.max(9, Math.min(16, Math.floor((w - 2 * grpGap - 12 * sqGap) / 15)));
      const noteWrap = textW(blockTitle) + 10 + textW(blockNote) > w;
      const blockHeadH = noteWrap ? 13 + 17 : 13;
      const rowH = 15 + sq + 8;
      const blockH = blockHeadH + 2 * rowH + 8; // to the bottom of the second row
      const blockPad = 14;
      L = { flow: true, w, H, k, fs, numW, x0, x1, titleY, legY, tickY, axisY, y0, headFull, headMin, barS, barB, rowGap, laneRest, sq, sqGap, grpGap, blockHeadH, rowH, blockH, blockPad, noteWrap, legendTwoLines };
      svg.setAttribute('viewBox', `0 0 ${w} ${H}`);
      svg.setAttribute('width', w);
      svg.setAttribute('height', H);
      placeStatic();
      apply();
    };
    const layout = () => {
      if (flow) { layoutFlow(); return; }
      const w = Math.max(280, chart.clientWidth || 0);
      const narrow = w < 560;
      const s = S();
      lanes.forEach((ln) => {
        const human = s.human(ln.c.reference_size);
        ln.meta.textContent = narrow ? ln.c.database : `${ln.c.database} · ${human}`;
        ln.meta2.textContent = narrow ? human : '';
      });
      const k = flow ? 1 : clamp((chart.clientHeight || 412) / 412, 1, 1.3);
      const fs = { name: Math.round(14 * k * 10) / 10, small: Math.round(12 * k * 10) / 10, num: Math.round(13.5 * k * 10) / 10 };
      svg.style.setProperty('--res-fs-name', `${fs.name}px`);
      svg.style.setProperty('--res-fs-small', `${fs.small}px`);
      svg.style.setProperty('--res-fs-num', `${fs.num}px`);
      const numW = Math.round(52 * k);
      const x0 = 1;
      const x1 = w - numW - Math.round(20 * k);
      // header row: axis title + legend, then tick labels, then the axis
      const titleY = Math.round(14 * k);
      let tickY = titleY + Math.round(20 * k);
      // legend wraps under the title when narrow
      const legendTwoLines = narrow;
      if (legendTwoLines) tickY += Math.round(40 * k);
      const axisY = tickY + Math.round(9 * k);
      const y0 = axisY + Math.round(14 * k);
      // lane head: meta on the same line as the name if it fits
      let metaWrap = narrow;
      if (!metaWrap) {
        lanes.forEach((ln) => {
          if (textW(ln.name) + textW(ln.meta) + 14 * k + 24 * k > x1) metaWrap = true;
        });
      }
      const headH = Math.round((narrow ? 56 : metaWrap ? 38 : 20) * k);
      const barS = Math.round(8 * k); // SDA bar thickness
      const barB = Math.max(3, Math.round(4 * k));
      const rowGap = Math.round(20 * k);
      const laneMin = headH + Math.round(10 * k) + barS / 2 + rowGap + barB / 2 + Math.round(6 * k);
      // squares
      const sq = Math.round(clamp((x1 - 40) / 26, 10, 15 * k));
      const sqGap = Math.max(3, Math.round(sq * 0.28));
      const grpGap = Math.round(sq * 0.9);
      const blockH = Math.round(18 * k) + Math.round(14 * k) + 2 * sq + sqGap * 2 + Math.round(4 * k);
      const blockPad = Math.round(22 * k);
      let H;
      if (flow) H = y0 + 3 * (laneMin + 14) + blockPad + blockH + 4;
      else H = Math.max(260, chart.clientHeight || 412);
      L = { w, H, k, fs, numW, x0, x1, titleY, tickY, axisY, y0, metaWrap, headH, barS, barB, rowGap, laneMin, sq, sqGap, grpGap, blockH, blockPad, narrow, legendTwoLines };
      svg.setAttribute('viewBox', `0 0 ${w} ${H}`);
      svg.setAttribute('width', w);
      svg.setAttribute('height', H);
      if (flow) chart.style.height = `${H}px`;
      placeStatic();
      apply();
    };

    const xs = (v) => L.x0 + (L.x1 - L.x0) * clamp(v, 0, 1);

    // Parts that do not move with the view values
    const placeStatic = () => {
      const { k } = L;
      setAttrs(axisTitle, { x: L.x0, y: L.titleY });
      setAttrs(axisTerm, { x: L.x0 + textW(axisTitle) + 8 * k, y: L.titleY });
      setAttrs(axisLine, { x1: L.x0, x2: L.x1, y1: L.axisY + 0.5, y2: L.axisY + 0.5 });
      ticks.forEach((t) => {
        const x = Math.round(xs(t.v)) + 0.5;
        setAttrs(t.mark, { x1: x, x2: x, y1: L.axisY - 4 * k, y2: L.axisY });
        setAttrs(t.label, { x: t.v === 0 ? L.x0 : x, y: L.tickY, 'text-anchor': t.v === 0 ? 'start' : 'middle' });
      });
      // legend
      const lw = 18 * k;
      if (L.flow) {
        const ly1 = L.legY;
        setAttrs(legASw, { x: L.x0, y: ly1 - 4 - L.barS / 2, width: lw, height: L.barS });
        setAttrs(legAText, { x: L.x0 + lw + 6, y: ly1, 'text-anchor': 'start' });
        const bx = L.legendTwoLines ? L.x0 : L.x0 + lw + 6 + textW(legAText) + 20;
        const ly2 = L.legendTwoLines ? ly1 + 18 : ly1;
        setAttrs(legBSw, { x: bx, y: ly2 - 4 - L.barB / 2, width: lw, height: L.barB });
        setAttrs(legBText, { x: bx + lw + 6, y: ly2, 'text-anchor': 'start' });
      } else if (L.legendTwoLines) {
        const ly1 = L.titleY + 22 * k;
        const ly2 = ly1 + 20 * k;
        setAttrs(legASw, { x: L.x0, y: ly1 - 4 * k - L.barS / 2, width: lw, height: L.barS });
        setAttrs(legAText, { x: L.x0 + lw + 8 * k, y: ly1, 'text-anchor': 'start' });
        setAttrs(legBSw, { x: L.x0, y: ly2 - 4 * k - L.barB / 2, width: lw, height: L.barB });
        setAttrs(legBText, { x: L.x0 + lw + 8 * k, y: ly2, 'text-anchor': 'start' });
      } else {
        const right = L.w;
        setAttrs(legBText, { x: right, y: L.titleY, 'text-anchor': 'end' });
        const bx = right - textW(legBText) - 8 * k - lw;
        setAttrs(legBSw, { x: bx, y: L.titleY - 4 * k - L.barB / 2, width: lw, height: L.barB });
        const ax = bx - 28 * k;
        setAttrs(legAText, { x: ax, y: L.titleY, 'text-anchor': 'end' });
        setAttrs(legASw, { x: ax - textW(legAText) - 8 * k - lw, y: L.titleY - 4 * k - L.barS / 2, width: lw, height: L.barS });
      }
    };

    /* ----------------------------- apply ----------------------------- */
    const apply = () => {
      if (!L) return;
      const v = view;
      const { k } = L;
      gFrame.style.opacity = v.frame;
      gBars.style.opacity = v.frame;
      gSw.style.opacity = v.frame;
      legA.style.opacity = v.legA;
      legB.style.opacity = v.legB;
      // lane slots: full height, compressing upward to make room for the block
      const blockSpace = L.blockPad + L.blockH;
      const avail = L.H - L.y0 - v.c * blockSpace;
      // phone: the lane head (database, human list) folds away as c grows
      const cc = clamp(v.c);
      const head = L.flow ? L.headFull - cc * (L.headFull - L.headMin) : L.headH;
      const laneMin = L.flow ? head + L.laneRest : L.laneMin;
      const pitch = L.flow
        ? Math.max(laneMin, Math.min(avail / 3, laneMin * 1.3))
        : Math.max(L.laneMin, Math.min(avail / 3, L.laneMin * 2.1));
      const lanesBottom = L.y0 + pitch * 3;
      ticks.forEach((t) => {
        const x = Math.round(xs(t.v)) + 0.5;
        setAttrs(t.grid, { x1: x, x2: x, y1: L.axisY, y2: lanesBottom - 6 * k });
      });
      lanes.forEach((ln, i) => {
        let yS;
        if (L.flow) {
          const top = L.y0 + pitch * i + Math.max(0, (pitch - laneMin) / 2);
          const nameY = top + 13;
          setAttrs(ln.sw, { x: L.x0, y: nameY - 9, width: 8, height: 8, rx: 1 });
          setAttrs(ln.name, { x: L.x0 + 14, y: nameY });
          setAttrs(ln.meta, { x: L.x0 + 14, y: nameY + 16 });
          setAttrs(ln.meta2, { x: L.x0 + 14, y: nameY + 32 });
          const mo = clamp(1 - cc * 2.5);
          ln.meta.style.opacity = mo;
          ln.meta2.style.opacity = mo;
          yS = top + head + 4 + L.barS / 2;
        } else {
          const top = L.y0 + pitch * i + Math.max(0, (pitch - L.laneMin) / 2) * 0.9;
          const nameY = top + 14 * k;
          setAttrs(ln.sw, { x: L.x0, y: nameY - 9 * k, width: 8 * k, height: 8 * k, rx: 1 });
          setAttrs(ln.name, { x: L.x0 + 14 * k, y: nameY });
          setAttrs(ln.meta2, { x: L.x0 + 14 * k, y: nameY + 36 * k });
          if (L.metaWrap) setAttrs(ln.meta, { x: L.x0 + 14 * k, y: nameY + 18 * k });
          else setAttrs(ln.meta, { x: L.x0 + 14 * k + textW(ln.name) + 14 * k, y: nameY });
          yS = top + L.headH + 10 * k + L.barS / 2; // SDA bar centre
        }
        const yB = yS + L.rowGap;                       // direct bar centre
        const sys = ln.c.systems;
        // SDA: bar, dots and number from one value
        const pa = clamp(v[`sda${i}`]);
        const mA = sys.sda.f1.mean;
        const xa = xs(mA * pa);
        setAttrs(ln.sdaBar, { x: L.x0, y: yS - L.barS / 2, width: Math.max(0, xa - L.x0), height: L.barS });
        ln.sdaBar.style.opacity = pa > 0.001 ? 1 : 0;
        ln.sdaDots.forEach((d, j) => {
          setAttrs(d, { cx: xs(sys.sda.f1.runs[j] * pa), cy: yS, r: 3.2 * k });
          d.style.opacity = pa > 0.02 ? 1 : 0;
        });
        setAttrs(ln.sdaNum, { x: L.w, y: yS + 4.5 * k });
        ln.sdaNum.textContent = fmt2(mA * pa);
        ln.sdaNum.style.opacity = clamp(pa * 3);
        // direct: bar, dots and number from one value
        const pb = clamp(v[`base${i}`]);
        const mB = sys.gpt54_baseline.f1.mean;
        const xb = xs(mB * pb);
        setAttrs(ln.baseBar, { x: L.x0, y: yB - L.barB / 2, width: Math.max(0, xb - L.x0), height: L.barB });
        ln.baseBar.style.opacity = pb > 0.001 ? 1 : 0;
        ln.baseDots.forEach((d, j) => {
          setAttrs(d, { cx: xs(sys.gpt54_baseline.f1.runs[j] * pb), cy: yB, r: 2.6 * k });
          d.style.opacity = pb > 0.02 ? 1 : 0;
        });
        setAttrs(ln.baseNum, { x: L.w, y: yB + 4.5 * k });
        ln.baseNum.textContent = fmt2(mB * pb);
        ln.baseNum.style.opacity = clamp(pb * 3);
        // gap: dashed continuation of the direct bar up to SDA's mean, a
        // tick down from SDA's bar end, and the computed difference
        const g = clamp(v.gap);
        const xA = xs(mA);
        const xB = xs(mB);
        setAttrs(ln.baseExt, { x1: xB + 2, x2: xA, y1: yB + 0.5, y2: yB + 0.5 });
        setAttrs(ln.gapTick, { x1: Math.round(xA) + 0.5, x2: Math.round(xA) + 0.5, y1: yS + L.barS / 2 + 2, y2: yB + 4 * k });
        const maxRun = Math.max(mA, ...sys.sda.f1.runs, ...sys.gpt54_baseline.f1.runs);
        setAttrs(ln.gapText, { x: Math.max(xA, xs(maxRun) + 4 * k) + 8 * k, y: yB + 4.5 * k });
        // difference of the two means as displayed (two decimals), so a reader
        // who subtracts the numbers on screen gets the same figure
        const diff = Math.round((Math.round(mA * 100) - Math.round(mB * 100))) / 100;
        ln.gapText.textContent = `${diff >= 0 ? '+' : '\u2212'}${fmt2(Math.abs(diff))}`;
        [ln.baseExt, ln.gapTick, ln.gapText].forEach((el) => { el.style.opacity = g; });
      });
      // block
      const bTop = lanesBottom + L.blockPad;
      gBlock.style.opacity = clamp(v.block);
      if (L.flow) { applyBlockFlow(bTop); return; }
      setAttrs(blockTitle, { x: L.x0, y: bTop + 13 * k });
      setAttrs(blockNote, { x: L.x0 + textW(blockTitle) + 10 * k, y: bTop + 13 * k });
      const labW = Math.max(textW(rowLabel[0]), textW(rowLabel[1]));
      const sx0 = L.x0 + labW + 16 * k;
      const markY = bTop + 22 * k;
      const r0 = markY + 8 * k;
      const groupW = 5 * L.sq + 4 * L.sqGap;
      groupMarks.forEach((m, ci) => setAttrs(m, { x: sx0 + ci * (groupW + L.grpGap), y: markY, width: groupW, height: 2 }));
      const q = clamp(v.q);
      const counts = [0, 0];
      squares.forEach((row, r) => {
        const y = r0 + r * (L.sq + L.sqGap * 2);
        setAttrs(rowLabel[r], { x: L.x0, y: y + L.sq / 2 + 4.5 * k });
        setAttrs(rowCount[r], { x: L.w, y: y + L.sq / 2 + 4.5 * k });
        row.forEach((s, n) => {
          const x = sx0 + s.ci * (groupW + L.grpGap) + s.ri * (L.sq + L.sqGap);
          setAttrs(s.box, { x: x + 0.5, y: y + 0.5, width: L.sq - 1, height: L.sq - 1, rx: 1.5 });
          setAttrs(s.fill, { x, y, width: L.sq, height: L.sq, rx: 1.5 });
          const on = s.found ? clamp(q * row.length - n) : 0;
          s.fill.style.opacity = on;
          if (s.found && on >= 0.5) counts[r] += 1;
        });
        rowCount[r].textContent = `${counts[r]} / ${row.length}`;
      });
    };
    // Phone block: title (note beside it or under it), group marks, then for
    // each row a label line (name left, count right) over 15 squares
    const applyBlockFlow = (bTop) => {
      const titleY = bTop + 13;
      setAttrs(blockTitle, { x: L.x0, y: titleY });
      if (L.noteWrap) setAttrs(blockNote, { x: L.x0, y: titleY + 17 });
      else setAttrs(blockNote, { x: L.x0 + textW(blockTitle) + 10, y: titleY });
      const markY = bTop + L.blockHeadH + 7;
      const groupW = 5 * L.sq + 4 * L.sqGap;
      groupMarks.forEach((m, ci) => setAttrs(m, { x: L.x0 + ci * (groupW + L.grpGap), y: markY, width: groupW, height: 2 }));
      const q = clamp(view.q);
      const counts = [0, 0];
      squares.forEach((row, r) => {
        const lab = markY + 2 + r * L.rowH + 15;
        const y = lab + 5;
        setAttrs(rowLabel[r], { x: L.x0, y: lab });
        setAttrs(rowCount[r], { x: L.x0 + 3 * groupW + 2 * L.grpGap, y: lab });
        row.forEach((s, n) => {
          const x = L.x0 + s.ci * (groupW + L.grpGap) + s.ri * (L.sq + L.sqGap);
          setAttrs(s.box, { x: x + 0.5, y: y + 0.5, width: L.sq - 1, height: L.sq - 1, rx: 1.5 });
          setAttrs(s.fill, { x, y, width: L.sq, height: L.sq, rx: 1.5 });
          const on = s.found ? clamp(q * row.length - n) : 0;
          s.fill.style.opacity = on;
          if (s.found && on >= 0.5) counts[r] += 1;
        });
        rowCount[r].textContent = `${counts[r]} / ${row.length}`;
      });
    };

    /* ------------------------------ text ------------------------------ */
    const S = () => STRINGS[lang] || STRINGS.en;
    const caption = (k, s, tag = 'div') => {
      const el = document.createElement(tag);
      el.className = 'viz-caption';
      el.innerHTML = '<span class="viz-caption__step"></span><span class="viz-caption__title"></span><span class="viz-caption__text"></span>';
      const c = s.steps(ETH_COUNT)[k];
      el.children[0].textContent = `${k + 1} / ${STEPS}`;
      el.children[1].textContent = c.title;
      el.children[2].textContent = c.text;
      return el;
    };
    const writeCaption = () => {
      const s = S();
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
    const writeText = () => {
      const s = S();
      root.setAttribute('aria-label', s.summary);
      root.lang = lang === 'zh' ? 'zh-Hans' : 'en';
      axisTitle.textContent = s.axis;
      axisTerm.textContent = s.axisTerm;
      ticks.forEach((t) => { t.label.textContent = t.v === 0 ? '0' : t.v === 1 ? '1' : String(t.v); });
      legAText.textContent = s.sda;
      legBText.textContent = s.direct;
      lanes.forEach((ln, i) => {
        ln.name.textContent = s.lanes[i];
      });
      blockTitle.textContent = s.block;
      blockNote.textContent = s.blockNote;
      rowLabel[0].textContent = s.sda;
      rowLabel[1].textContent = s.directShort;
      writeCaption();
    };

    /* ----------------------------- render ----------------------------- */
    const setView = (tgt) => { KEYS.forEach((k) => { view[k] = tgt[k]; }); };
    const render = (i, { animate = false } = {}) => {
      const prev = step;
      step = i;
      if (!flow) writeCaption();
      tl?.kill();
      tl = null;
      const tgt = TARGET(i);
      // the reduced-motion crossfade animates the svg: always reset it
      svg.style.opacity = 1;
      if (!gsap || !animate) { setView(tgt); apply(); return; }
      if (rm) {
        setView(tgt);
        apply();
        tl = gsap.fromTo(svg, { opacity: 0.2 }, { opacity: 1, duration: 0.35, ease: 'none' });
        return;
      }
      const from = { ...view };
      const prog = { t: 0 };
      const dur = i === 3 || prev === 3 ? 1.2 : 1.05;
      tl = gsap.to(prog, {
        t: 1,
        duration: dur,
        ease: 'none',
        onUpdate: () => {
          KEYS.forEach((k) => {
            if (from[k] === tgt[k]) { view[k] = tgt[k]; return; }
            const [a, b] = WINDOW(k, tgt[k] > from[k], flow);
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
