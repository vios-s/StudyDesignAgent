// js/viz/dag.js
// Walkthrough 4 of 5: the real cause-and-effect graph of the published run.
//
// This shows that: expert agents vote on every arrow over five rounds, an
// arrow stays only if most rounds agree, and the finished graph points to
// what the study must account for (the nodes on the final list).
//
// Layout (deterministic, computed from the graph, no random seed):
//   - treatment left of centre, result right of centre, their arrow on the
//     centre line in --accent;
//   - nodes with arrows into both sit between them on two rows (above and
//     below the centre line); nodes linked to those (and the result only)
//     on two outer rows; the side of each connected group is chosen to
//     balance the rows; order along a row by the barycentre of neighbours;
//   - nodes that feed the treatment only stand in ranked columns on the
//     left (column = longest path inside that group), ordered by sweeps of
//     the barycentre heuristic to reduce crossings;
//   - nodes without any arrow are grouped quietly at the right.
//   In portrait (flow mode on phones) the same layout is turned 90 degrees.
//
// Motion: st.a (nodes appear) and st.e (arrows draw) are the only tweened
// values. Each arrow's line and head are computed from st.e in apply(), so
// the head always sits on the tip of its line. Colour and width changes per
// step are CSS transitions on the same elements.
import data from '../data/sda.js';

const WT = data.walkthrough;
const DAG = WT.dag;
const ADJ = WT.adjustment;
const STEPS = 4;
const NODES = DAG.nodes;
const EDGES = DAG.edges;
const T = (NODES.find((n) => n.role === 'exposure') || NODES[0]).name;
const R = (NODES.find((n) => n.role === 'outcome') || NODES[1]).name;
const N_NODES = DAG.n_nodes;
const N_EDGES = DAG.n_edges;
const FINAL = NODES.filter((n) => n.in_final_set).map((n) => n.name);
const N_FINAL = ADJ.n_final;
const N_CONF = ADJ.design_role_counts?.confounder ?? 0;
const N_SEL = ADJ.design_role_counts?.selection ?? 0;
const SCORES = [...new Set(EDGES.map((e) => e.score))].sort((a, b) => a - b);
const SCORE_COUNT = SCORES.map((s) => EDGES.filter((e) => e.score === s).length);
const ROUNDS = 5; // score = share of the five rounds that agreed (data-provenance.md)

// A real arrow into the treatment or the result, quoted verbatim: the
// shortest rationale among unanimous arrows from a node on the final list
const QUOTE = [...EDGES]
  .filter((e) => (e.to === T || e.to === R) && e.from !== T && e.score === Math.max(...SCORES) && FINAL.includes(e.from))
  .sort((a, b) => a.rationale.length - b.rationale.length || a.from.localeCompare(b.from))[0];

const STRINGS = {
  en: {
    summary: `The real cause-and-effect graph of the published run: ${N_NODES} nodes and ${N_EDGES} arrows. The treatment is on the left, the result on the right. Expert agents voted on each arrow over ${ROUNDS} rounds; thicker arrows had more rounds agree. ${FINAL.length} nodes are on the final list. Focus a node to read its name.`,
    treatment: 'Treatment',
    result: 'Result',
    noArrows: 'No arrows',
    term: 'cause-and-effect graph (DAG)',
    stat: [[N_NODES, 'nodes'], [N_NODES, 'nodes'], [N_EDGES, 'arrows'], [FINAL.length, 'on the final list']],
    legend: (k) => `${Math.round(SCORES[k] * ROUNDS)} of ${ROUNDS} rounds agreed`,
    quoteLabel: 'Why this arrow',
    finalKey: 'On the final list',
    finalNote: `${N_CONF} affect both the treatment and the result. ${N_SEL} decide who is included.`,
    tipFinal: 'On the final list',
    tipNone: 'No arrows',
    steps: [
      { title: `${N_NODES} nodes`, text: 'The treatment on the left, the result on the right, and every other variable from the studies around them.' },
      { title: 'Arrows are proposed', text: 'Expert agents draw arrows from causes to effects, in several rounds.' },
      { title: 'Kept by majority vote', text: `${N_EDGES} arrows remain. Thicker means more rounds agreed.` },
      { title: 'What must be accounted for', text: 'The graph points to what the study must account for. Ticked nodes made the final list.' },
    ],
  },
  zh: {
    summary: `公开运行中真实的因果关系图：${N_NODES} 个节点、${N_EDGES} 条箭头。治疗在左，结果在右。专家智能体对每条箭头投票 ${ROUNDS} 轮，同意的轮次越多，箭头越粗。${FINAL.length} 个节点进入最终清单。选中节点可查看名称。`,
    treatment: '治疗',
    result: '结果',
    noArrows: '没有箭头',
    term: '因果关系图（DAG）',
    stat: [[N_NODES, '个节点'], [N_NODES, '个节点'], [N_EDGES, '条箭头'], [FINAL.length, '项在最终清单上']],
    legend: (k) => `${ROUNDS} 轮中 ${Math.round(SCORES[k] * ROUNDS)} 轮同意`,
    quoteLabel: '这条箭头的理由（原文）',
    finalKey: '在最终清单上',
    finalNote: `${N_CONF} 项同时影响治疗和结果，${N_SEL} 项决定谁进入研究。`,
    tipFinal: '在最终清单上',
    tipNone: '没有箭头',
    steps: [
      { title: `${N_NODES} 个节点`, text: '治疗在左，结果在右，研究中提到的其他变量排在周围。' },
      { title: '提出箭头', text: '专家智能体分多轮画出箭头，从原因指向结果。' },
      { title: '多数同意才保留', text: `最终保留 ${N_EDGES} 条箭头。线越粗，同意的轮次越多。` },
      { title: '哪些必须纳入考虑', text: '这张图指出研究必须纳入考虑的因素。打勾的节点进入了最终清单。' },
    ],
  },
};

/* ------------------------- abstract layout (u, v) ------------------------- */
// u: along cause → effect (0..1); v: across (-1..1), 0 = centre line.
const U = { left0: 0.015, left1: 0.235, T: 0.33, A: 0.42, B: 0.71, R: 0.8, iso: 0.975 };
const V_IN = 0.52;
const V_OUT = 0.96;

const LAYOUT = (() => {
  const names = NODES.map((n) => n.name);
  const idx = new Map(names.map((n, k) => [n, k]));
  const succ = new Map(names.map((n) => [n, []]));
  const pred = new Map(names.map((n) => [n, []]));
  EDGES.forEach((e) => { succ.get(e.from)?.push(e.to); pred.get(e.to)?.push(e.from); });
  const nbrs = (n) => [...succ.get(n), ...pred.get(n)];
  const zone = new Map([[T, 'T'], [R, 'R']]);
  names.forEach((n) => {
    if (zone.has(n)) return;
    const s = succ.get(n);
    if (!s.length && !pred.get(n).length) zone.set(n, 'iso');
    else if (s.includes(T) && s.includes(R)) zone.set(n, 'inner');
    else if (s.includes(T)) zone.set(n, 'left');
    else if (s.includes(R)) zone.set(n, 'outer');
  });
  // The rest: by the zones of their neighbours (ties go to the middle)
  for (let pass = 0; pass < 4; pass += 1) {
    names.forEach((n) => {
      if (zone.has(n) && !['?left', '?outer'].includes(zone.get(n))) return;
      let l = 0; let m = 0;
      nbrs(n).forEach((x) => {
        const z = zone.get(x) || '';
        if (z.endsWith('left')) l += 1;
        else if (z.endsWith('inner') || z.endsWith('outer')) m += 1;
      });
      zone.set(n, l > m ? '?left' : '?outer');
    });
  }
  names.forEach((n) => { const z = zone.get(n); if (z.startsWith('?')) zone.set(n, z.slice(1)); });

  const pos = new Map([[T, { u: U.T, v: 0 }], [R, { u: U.R, v: 0 }]]);
  const of = (z) => names.filter((n) => zone.get(n) === z);
  const left = of('left');
  const inner = of('inner');
  const outer = of('outer');
  const iso = of('iso');

  // Left: ranked columns by the longest path inside the group
  const depth = new Map();
  const dep = (n) => {
    if (depth.has(n)) return depth.get(n);
    depth.set(n, 0);
    const ps = pred.get(n).filter((p) => zone.get(p) === 'left');
    const d = ps.length ? 1 + Math.max(...ps.map(dep)) : 0;
    depth.set(n, d);
    return d;
  };
  left.forEach(dep);
  const nCols = Math.max(...left.map((n) => depth.get(n)), 0) + 1;
  const cols = Array.from({ length: nCols }, (_, c) => left.filter((n) => depth.get(n) === c));
  const colU = (c) => (nCols === 1 ? U.left1 : U.left0 + ((U.left1 - U.left0) * c) / (nCols - 1));
  const spreadV = (list) => {
    const n = list.length;
    const g = n > 1 ? Math.min(0.3, 1.9 / (n - 1)) : 0;
    list.forEach((name, k) => { pos.get(name).v = (k - (n - 1) / 2) * g; });
  };
  cols.forEach((list, c) => { list.forEach((n) => pos.set(n, { u: colU(c), v: 0 })); spreadV(list); });

  // Middle: connected groups of middle nodes, each on one side
  const middle = new Set([...inner, ...outer]);
  const seen = new Set();
  const groups = [];
  [...inner, ...outer].forEach((n) => {
    if (seen.has(n)) return;
    const g = [];
    const stack = [n];
    seen.add(n);
    while (stack.length) {
      const x = stack.pop();
      g.push(x);
      nbrs(x).forEach((y) => { if (middle.has(y) && !seen.has(y)) { seen.add(y); stack.push(y); } });
    }
    groups.push(g);
  });
  groups.sort((a, b) => b.length - a.length || idx.get(a[0]) - idx.get(b[0]));
  const side = new Map();
  let top = 0; let bot = 0;
  groups.forEach((g) => {
    const k = g.filter((n) => zone.get(n) === 'inner').length || 0.5;
    const s = top <= bot ? -1 : 1;
    if (s < 0) top += k; else bot += k;
    g.forEach((n) => side.set(n, s));
  });
  const rows = {
    innerTop: inner.filter((n) => side.get(n) < 0), innerBot: inner.filter((n) => side.get(n) > 0),
    outerTop: outer.filter((n) => side.get(n) < 0), outerBot: outer.filter((n) => side.get(n) > 0),
  };
  const spreadU = (list) => {
    const n = list.length;
    list.forEach((name, k) => { pos.get(name).u = n === 1 ? (U.A + U.B) / 2 : U.A + ((U.B - U.A) * k) / (n - 1); });
  };
  Object.entries(rows).forEach(([key, list]) => {
    const v = (key.startsWith('inner') ? V_IN : V_OUT) * (key.endsWith('Top') ? -1 : 1);
    list.forEach((n) => pos.set(n, { u: 0, v }));
    spreadU(list);
  });
  const bary = (n, axis) => {
    const ns = nbrs(n).filter((x) => x !== T && x !== R && pos.has(x));
    if (!ns.length) return pos.get(n)[axis];
    return ns.reduce((s, x) => s + pos.get(x)[axis], 0) / ns.length;
  };
  const byBary = (list, axis) => list
    .map((n, k) => ({ n, b: bary(n, axis), k }))
    .sort((a, b) => a.b - b.b || a.k - b.k)
    .map((o) => o.n);
  const placeOuter = (list) => {
    if (!list.length) return list;
    const want = list.map((n) => ({ n, u: bary(n, 'u') })).sort((a, b) => a.u - b.u);
    const lo = U.A - 0.01;
    const hi = U.B + 0.03;
    const g = Math.min(0.075, (hi - lo) / Math.max(1, want.length - 1));
    want.forEach((o, k) => { o.u = Math.max(lo, Math.min(hi, o.u)); if (k) o.u = Math.max(o.u, want[k - 1].u + g); });
    for (let k = want.length - 1; k >= 0; k -= 1) {
      if (k === want.length - 1) want[k].u = Math.min(want[k].u, hi);
      else want[k].u = Math.min(want[k].u, want[k + 1].u - g);
    }
    want.forEach((o) => { pos.get(o.n).u = o.u; });
    return want.map((o) => o.n);
  };
  for (let sweep = 0; sweep < 6; sweep += 1) {
    const order = sweep % 2 ? [...cols].reverse() : cols;
    order.forEach((list, c) => { const sorted = byBary(list, 'v'); list.splice(0, list.length, ...sorted); spreadV(list); });
    ['innerTop', 'innerBot'].forEach((k) => { rows[k] = byBary(rows[k], 'u'); spreadU(rows[k]); });
    ['outerTop', 'outerBot'].forEach((k) => { rows[k] = placeOuter(rows[k]); });
  }
  // Nodes without arrows: one quiet column on the right
  iso.forEach((n, k) => {
    const g = iso.length > 1 ? Math.min(0.2, 1.5 / (iso.length - 1)) : 0;
    pos.set(n, { u: U.iso, v: (k - (iso.length - 1) / 2) * g });
  });
  const degree = new Map(names.map((n) => [n, nbrs(n).length]));
  return { pos, zone, side, degree, iso };
})();

const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS(NS, tag);
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  return el;
};
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const easeOut = (t) => 1 - (1 - clamp(t)) ** 3;
const fmt = (n, lang) => Math.round(n).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-GB');
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export default {
  init(root, ctx) {
    const gsap = ctx.gsap;
    const flow = ctx.mode === 'flow';
    const rm = ctx.reducedMotion;
    let lang = ctx.lang === 'zh' ? 'zh' : 'en';
    let step = 0;
    let tl = null;
    const st = { a: 1, e: 0 };

    /* ------------------------------ DOM ------------------------------ */
    root.setAttribute('role', 'group');
    const stageHTML = `
      <div class="dag__stage">
        <svg class="dag__svg" focusable="false"></svg>
        <div class="dag__tip" role="presentation" hidden></div>
      </div>`;
    const statHTML = '<div class="dag__stat"><span class="dag__num"></span><span class="dag__unit"></span></div>';
    const legendHTML = '<div class="dag__legend" aria-hidden="true"></div>';
    const slotHTML = `
        <div class="dag__slot">
          <figure class="dag__quote"><figcaption class="dag__quote-label"></figcaption><blockquote lang="en"></blockquote><p class="dag__quote-edge" lang="en"></p></figure>
          <div class="dag__final"><p class="dag__final-key"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M5.2 8.2 7.2 10.1 10.9 6"/></svg><span></span></p><p class="dag__final-note"></p></div>
        </div>`;
    // Flow mode (phones): count + legend, graph and quote or final-list key
    // share one box of a fixed height (css); the caption list
    // follows it as the last child. Deck mode: the original bar layout.
    root.innerHTML = flow
      ? `<div class="dag__fig">
          <div class="dag__head">${statHTML}${legendHTML}</div>
          ${stageHTML}
          ${slotHTML}
        </div>
        <div class="dag__text"></div>`
      : `${stageHTML}
      <div class="dag__bar">
        <div class="dag__text"></div>
        ${statHTML}
        ${legendHTML}
        ${slotHTML}
      </div>`;
    const stage = root.querySelector('.dag__stage');
    const svg = root.querySelector('.dag__svg');
    const tip = root.querySelector('.dag__tip');
    const textBox = root.querySelector('.dag__text');
    const numEl = root.querySelector('.dag__num');
    const unitEl = root.querySelector('.dag__unit');
    const legend = root.querySelector('.dag__legend');
    const quote = root.querySelector('.dag__quote');
    const finalBox = root.querySelector('.dag__final');
    if (flow) root.classList.add('is-flow');

    const gEdges = svgEl('g', { class: 'dag__edges', 'aria-hidden': 'true' });
    const gNodes = svgEl('g', { class: 'dag__nodes' });
    const gLabels = svgEl('g', { class: 'dag__labels', 'aria-hidden': 'true' });
    const term = svgEl('text', { class: 'dag__term', 'aria-hidden': 'true' });
    const isoLabel = svgEl('text', { class: 'dag__iso-label', 'aria-hidden': 'true' });
    svg.append(gEdges, gNodes, gLabels, term, isoLabel);

    // Edges: one path (line) and one head per arrow, both from st.e
    const scoreClass = (s) => `w${SCORES.indexOf(s)}`;
    const edges = EDGES.map((e) => {
      const isTR = e.from === T && e.to === R;
      const intoTR = !isTR && (e.to === T || e.to === R) && FINAL.includes(e.from);
      const cls = ['dag__edge', scoreClass(e.score), isTR ? 'is-tr' : '', intoTR ? 'is-into' : '', QUOTE && e === QUOTE ? 'is-quote' : ''].filter(Boolean).join(' ');
      const g = svgEl('g', { class: cls });
      const line = svgEl('path', { class: 'dag__line' });
      const head = svgEl('path', { class: 'dag__head', d: 'M-5.5 -3.4 L0 0 L-5.5 3.4' });
      g.append(line, head);
      gEdges.append(g);
      return { e, g, line, head, isTR, s0: 0, len: 0, total: 0, k: 0 };
    });
    // the treatment → result arrow on top of the others
    edges.filter((x) => x.isTR || x.g.classList.contains('is-quote')).forEach((x) => gEdges.append(x.g));

    // Nodes
    const nodes = NODES.map((n) => {
      const zone = LAYOUT.zone.get(n.name);
      const isTR = n.name === T || n.name === R;
      const g = svgEl('g', {
        class: ['dag__node', isTR ? 'is-tr' : '', n.in_final_set ? 'is-final' : '', zone === 'iso' ? 'is-iso' : ''].filter(Boolean).join(' '),
        tabindex: '0',
        role: 'img',
      });
      const hit = svgEl('circle', { class: 'dag__hit', r: 11 });
      const dot = svgEl('circle', { class: 'dag__dot', r: isTR ? 7 : zone === 'iso' ? 3.75 : 4.5 });
      g.append(hit, dot);
      if (n.in_final_set) {
        const fin = svgEl('g', { class: 'dag__fin' });
        fin.append(svgEl('circle', { r: 6.5 }), svgEl('path', { d: 'M-2.9 0.2 -0.9 2.2 3 -1.9' }));
        g.append(fin);
      }
      gNodes.append(g);
      return { n, g, zone, isTR, x: 0, y: 0, r: isTR ? 7 : 6.5, o: 0 };
    });
    const nodeBy = new Map(nodes.map((d) => [d.n.name, d]));

    /* ----------------------------- layout ----------------------------- */
    let G = null;
    const labelEls = [];
    let labelCount = 0;
    let labelCollisions = 0;

    const mkLabel = (lines, cls) => {
      const g = svgEl('g', { class: `dag__label ${cls}` });
      const plate = svgEl('rect', { class: 'dag__plate', rx: 3 });
      const text = svgEl('text');
      g.append(plate, text);
      gLabels.append(g);
      lines.forEach((ln) => {
        const t = svgEl('tspan', { class: ln.cls || '' });
        t.textContent = ln.text;
        if (ln.lang) t.setAttribute('lang', ln.lang);
        text.append(t);
      });
      return { g, plate, text };
    };
    // wrap a name to at most two lines of maxW px
    const wrapName = (name, measureCls, maxW) => {
      const probe = svgEl('text', { class: measureCls });
      gLabels.append(probe);
      const width = (s) => { probe.textContent = s; return probe.getComputedTextLength(); };
      const words = name.split(' ');
      let lines = [name];
      if (width(name) > maxW && words.length > 1) {
        let best = null;
        for (let k = 1; k < words.length; k += 1) {
          const a = words.slice(0, k).join(' ');
          const b = words.slice(k).join(' ');
          const m = Math.max(width(a), width(b));
          if (!best || m < best.m) best = { m, lines: [a, b] };
        }
        lines = best.lines;
      }
      const w = Math.max(...lines.map(width));
      probe.remove();
      return { lines, w };
    };

    const layout = () => {
      const r = stage.getBoundingClientRect();
      const w = Math.round(r.width);
      const h = Math.round(r.height);
      if (!w || !h) return false;
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      svg.setAttribute('width', w);
      svg.setAttribute('height', h);
      const portrait = h > w * 1.05;
      root.style.setProperty('--dag-fs', `${w >= 1400 ? 13 : 12}px`);
      const mx = portrait ? 18 : 14;
      const top = portrait ? 46 : 40;
      const bottom = portrait ? 28 : 22;
      const map = ({ u, v }) => (portrait
        ? { x: w / 2 + v * (w / 2 - mx), y: top + u * (h - top - bottom) }
        : { x: mx + u * (w - 2 * mx), y: top + (h - top - bottom) / 2 + (v * (h - top - bottom)) / 2 });
      nodes.forEach((d) => { Object.assign(d, map(LAYOUT.pos.get(d.n.name))); });
      // the order in which nodes appear and arrows draw: along the causal axis
      const along = (p) => (portrait ? p.y / h : p.x / w);
      nodes.forEach((d) => { d.o = along(d); });

      // Edge geometry: gentle curves in pixel space
      const ax = portrait ? { x: 0, y: 1 } : { x: 1, y: 0 };
      const cy = portrait ? w / 2 : top + (h - top - bottom) / 2;
      edges.forEach((ed) => {
        const a = nodeBy.get(ed.e.from);
        const b = nodeBy.get(ed.e.to);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const du = dx * ax.x + dy * ax.y;
        let d;
        const intoTR = ed.e.to === T || ed.e.to === R;
        const len0 = Math.hypot(dx, dy) || 1;
        if (ed.isTR) {
          d = `M${a.x} ${a.y} L${b.x} ${b.y}`;
        } else if (intoTR && du > 36 && a.zone === 'left') {
          // the fan into the treatment: leave along the axis, arrive along
          // the chord, so the heads spread around the node instead of piling up
          const k = du * 0.45;
          const k2 = len0 * 0.3;
          d = `M${a.x} ${a.y} C${a.x + ax.x * k} ${a.y + ax.y * k} ${b.x - (dx / len0) * k2} ${b.y - (dy / len0) * k2} ${b.x} ${b.y}`;
        } else if (intoTR) {
          // from the middle rows: nearly straight, a slight outward bow
          let nx = -dy / len0;
          let ny = dx / len0;
          const mxp = (a.x + b.x) / 2;
          const myp = (a.y + b.y) / 2;
          const outward = portrait ? mxp - cy : myp - cy;
          const dt = portrait ? nx : ny;
          if ((outward >= 0 && dt < 0) || (outward < 0 && dt > 0)) { nx = -nx; ny = -ny; }
          const bow = Math.min(24, len0 * 0.07);
          d = `M${a.x} ${a.y} Q${mxp + nx * bow} ${myp + ny * bow} ${b.x} ${b.y}`;
        } else if (du > 36) {
          // flowing forwards: leave and arrive along the causal axis
          const k = du * 0.5;
          d = `M${a.x} ${a.y} C${a.x + ax.x * k} ${a.y + ax.y * k} ${b.x - ax.x * k} ${b.y - ax.y * k} ${b.x} ${b.y}`;
        } else {
          // sideways or backwards: a shallow arc bowing away from the centre line
          const len = Math.hypot(dx, dy) || 1;
          let nx = -dy / len;
          let ny = dx / len;
          const mxp = (a.x + b.x) / 2;
          const myp = (a.y + b.y) / 2;
          const outward = portrait ? mxp - cy : myp - cy;
          const dot = portrait ? nx : ny;
          if ((outward >= 0 && dot < 0) || (outward < 0 && dot > 0)) { nx = -nx; ny = -ny; }
          const bow = Math.min(60, len * 0.18);
          const c = { x: mxp + nx * bow, y: myp + ny * bow };
          d = `M${a.x} ${a.y} Q${c.x} ${c.y} ${b.x} ${b.y}`;
        }
        ed.line.setAttribute('d', d);
        const total = ed.line.getTotalLength();
        const findLen = (target, fromEnd) => {
          // length at which the curve leaves a circle of radius `target`
          let lo = 0; let hi = total / 2;
          const c = fromEnd ? b : a;
          for (let k = 0; k < 18; k += 1) {
            const m = (lo + hi) / 2;
            const p = ed.line.getPointAtLength(fromEnd ? total - m : m);
            if (Math.hypot(p.x - c.x, p.y - c.y) < target) lo = m; else hi = m;
          }
          return hi;
        };
        ed.s0 = findLen(a.r + 2.5, false);
        const s1 = findLen(b.r + 3, true);
        ed.total = total;
        ed.len = Math.max(0, total - ed.s0 - s1);
        ed.o = Math.min(a.o, b.o);
      });
      const order = [...edges].sort((p, q) => p.o - q.o || nodeBy.get(p.e.to).o - nodeBy.get(q.e.to).o);
      order.forEach((ed, k) => { ed.k = k / Math.max(1, order.length - 1); });

      nodes.forEach((d) => d.g.setAttribute('data-x', d.x));

      // Labels: always the treatment and the result; in step 4 the nodes on
      // the final list that fit without collisions (the rest on hover/focus)
      gLabels.replaceChildren();
      labelEls.length = 0;
      const s = STRINGS[lang];
      const placed = [];
      const raw = [];
      const obstacles = nodes.map((d) => ({ x: d.x - d.r - 2, y: d.y - d.r - 2, w: 2 * d.r + 4, h: 2 * d.r + 4, owner: d }));
      const bounds = { x: 0, y: 0, w, h };
      const inside = (b) => b.x >= bounds.x && b.y >= bounds.y && b.x + b.w <= bounds.w && b.y + b.h <= bounds.h;
      const free = (b, owner) => inside(b)
        && !placed.some((p) => overlap(b, p))
        && !obstacles.some((o) => o.owner !== owner && overlap(b, o));
      const candidates = (d, bw, bh, prefs) => {
        const g = d.r + 5;
        const all = {
          right: { x: d.x + g, y: d.y - bh / 2 },
          left: { x: d.x - g - bw, y: d.y - bh / 2 },
          above: { x: d.x - bw / 2, y: d.y - g - bh },
          below: { x: d.x - bw / 2, y: d.y + g },
          aboveRight: { x: d.x + 2, y: d.y - g - bh },
          belowRight: { x: d.x + 2, y: d.y + g },
          aboveLeft: { x: d.x - bw - 2, y: d.y - g - bh },
          belowLeft: { x: d.x - bw - 2, y: d.y + g },
        };
        return prefs.map((p) => ({ ...all[p], w: bw, h: bh }));
      };
      const place = (d, lines, cls, prefs, { force = false, lineH = 15 } = {}) => {
        const lab = mkLabel(lines, cls);
        const tw = Math.max(...[...lab.text.children].map((t) => t.getComputedTextLength()));
        const padX = 4;
        const padY = 2;
        const bw = tw + padX * 2;
        const bh = lines.length * lineH + padY * 2;
        const cands = candidates(d, bw, bh, prefs);
        let box = cands.find((b) => free(b, d));
        if (!box && force && flow) {
          // phones: of the places inside the box, the one that covers no other
          // label and the fewest nodes
          const cost = (b) => (placed.some((p) => overlap(b, p)) ? 1000 : 0)
            + obstacles.filter((o) => o.owner !== d && o.owner && overlap(b, o)).length;
          const ins = cands.filter(inside).sort((p, q) => cost(p) - cost(q));
          if (ins.length) box = ins[0];
        }
        if (!box && force) {
          box = cands.find((b) => inside(b)) || cands[0];
          box = { ...box, x: clamp(box.x, 0, w - bw), y: clamp(box.y, 0, h - bh) };
        }
        if (!box) { lab.g.remove(); return null; }
        placed.push({ ...box, x: box.x - 3, y: box.y - 3, w: box.w + 6, h: box.h + 6 });
        raw.push(box);
        lab.plate.setAttribute('x', box.x); lab.plate.setAttribute('y', box.y);
        lab.plate.setAttribute('width', bw); lab.plate.setAttribute('height', bh);
        [...lab.text.children].forEach((t, k) => {
          t.setAttribute('x', box.x + padX);
          t.setAttribute('y', box.y + padY + lineH * (k + 1) - 4);
        });
        labelEls.push(lab);
        return lab;
      };
      // Small labels: the technical term and the group without arrows
      term.textContent = s.term;
      term.setAttribute('x', 0);
      term.setAttribute('y', 14);
      const iso = LAYOUT.iso.map((n) => nodeBy.get(n));
      isoLabel.textContent = s.noArrows;
      if (iso.length) {
        if (portrait) {
          const minX = Math.min(...iso.map((d) => d.x));
          isoLabel.setAttribute('x', Math.max(0, minX - 4));
          isoLabel.setAttribute('y', iso[0].y - 16);
          isoLabel.setAttribute('text-anchor', 'start');
        } else {
          const minY = Math.min(...iso.map((d) => d.y));
          isoLabel.setAttribute('x', w);
          isoLabel.setAttribute('y', minY - 20);
          isoLabel.setAttribute('text-anchor', 'end');
        }
      }
      // keep the term, the group label and the treatment → result arrow clear
      [term, isoLabel].forEach((t) => {
        if (!t.textContent) return;
        const b = t.getBBox();
        if (b.width) obstacles.push({ x: b.x - 3, y: b.y - 2, w: b.width + 6, h: b.height + 4, owner: null });
      });
      {
        const a = nodeBy.get(T); const b = nodeBy.get(R);
        obstacles.push({ x: Math.min(a.x, b.x) - 4, y: Math.min(a.y, b.y) - 4, w: Math.abs(b.x - a.x) + 8, h: Math.abs(b.y - a.y) + 8, owner: null });
      }
      const maxW = portrait ? Math.min(150, w * 0.36) : Math.min(150, w * 0.4);
      // Treatment and result first, with their role above the real name
      [[T, s.treatment, 'is-t'], [R, s.result, 'is-r']].forEach(([name, role, cls]) => {
        const d = nodeBy.get(name);
        const narrow = !portrait && w < 600;
        // phones: a narrower label centred on its node, above or below
        const wr = wrapName(name, 'dag__name-mono', portrait ? Math.min(170, w * 0.42) : narrow ? w * 0.4 : 190);
        const prefs = portrait ? ['right', 'left', 'below', 'above']
          : narrow ? ['below', 'above'] : ['below', 'above', 'belowRight', 'aboveRight'];
        place(d, [{ text: role, cls: 'dag__role' }, ...wr.lines.map((t) => ({ text: t, cls: 'dag__name-mono', lang: 'en' }))], `dag__label--tr ${cls}`, prefs, { force: true, lineH: 16 });
      });
      // Final-list nodes, the most connected first
      const finals = nodes.filter((d) => d.n.in_final_set).sort((p, q) => LAYOUT.degree.get(q.n.name) - LAYOUT.degree.get(p.n.name) || p.n.name.localeCompare(q.n.name));
      labelCount = 0;
      finals.forEach((d) => {
        const wr = wrapName(d.n.name, 'dag__name', maxW);
        let prefs;
        if (d.zone === 'iso') prefs = portrait ? ['above', 'below', 'aboveLeft', 'aboveRight'] : ['left', 'aboveLeft', 'belowLeft'];
        else if (d.zone === 'left') prefs = portrait ? ['above', 'below', 'right', 'left', 'aboveRight', 'belowRight', 'aboveLeft', 'belowLeft'] : ['left', 'above', 'below', 'right', 'aboveLeft', 'belowLeft', 'aboveRight', 'belowRight'];
        else {
          const sd = LAYOUT.side.get(d.n.name) || -1;
          const outPref = portrait ? (sd < 0 ? ['left', 'aboveLeft', 'belowLeft'] : ['right', 'aboveRight', 'belowRight']) : (sd < 0 ? ['above', 'aboveRight', 'aboveLeft'] : ['below', 'belowRight', 'belowLeft']);
          const inPref = portrait ? (sd < 0 ? ['right'] : ['left']) : (sd < 0 ? ['below'] : ['above']);
          prefs = [...outPref, 'right', 'left', ...inPref];
        }
        const lab = place(d, wr.lines.map((t) => ({ text: t, lang: 'en' })), 'dag__label--final', prefs);
        if (lab) labelCount += 1;
      });
      // Collisions left among placed labels (should be zero)
      labelCollisions = 0;
      for (let p = 0; p < raw.length; p += 1) for (let q = p + 1; q < raw.length; q += 1) if (overlap(raw[p], raw[q])) labelCollisions += 1;

      G = { w, h, portrait };
      root.dataset.labels = String(labelCount);
      root.dataset.labelCollisions = String(labelCollisions);
      return true;
    };

    /* ------------------- tweened values → geometry ------------------- */
    const apply = () => {
      if (!G) return;
      const a = clamp(st.a);
      const e = clamp(st.e);
      nodes.forEach((d) => {
        const t = easeOut((a - 0.5 * d.o) / 0.5);
        const s = 0.5 + 0.5 * t;
        d.g.setAttribute('transform', `translate(${d.x.toFixed(1)} ${d.y.toFixed(1)}) scale(${s.toFixed(3)})`);
        d.g.style.opacity = t.toFixed(3);
      });
      edges.forEach((ed) => {
        const t = ed.isTR ? clamp(e / 0.35) : easeOut((e - 0.55 * ed.k) / 0.45);
        const drawn = t * ed.len;
        ed.line.setAttribute('stroke-dasharray', `0 ${ed.s0.toFixed(1)} ${drawn.toFixed(1)} ${(ed.total + 10).toFixed(0)}`);
        if (drawn < 0.5) { ed.head.style.opacity = 0; return; }
        const L = ed.s0 + drawn;
        const p = ed.line.getPointAtLength(L);
        const q = ed.line.getPointAtLength(Math.max(0, L - 2));
        const ang = (Math.atan2(p.y - q.y, p.x - q.x) * 180) / Math.PI;
        ed.head.setAttribute('transform', `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) rotate(${ang.toFixed(1)})`);
        ed.head.style.opacity = 1;
      });
    };

    /* ------------------------------ text ------------------------------ */
    const writeStatic = () => {
      const s = STRINGS[lang];
      root.setAttribute('aria-label', s.summary);
      nodes.forEach((d) => d.g.setAttribute('aria-label', d.n.name));
      legend.replaceChildren(...SCORES.map((sc, k) => {
        const row = document.createElement('div');
        row.className = 'dag__legend-row';
        row.innerHTML = `<svg viewBox="0 0 28 8" aria-hidden="true"><line class="w${k}" x1="1" y1="4" x2="27" y2="4"/></svg><span></span><span class="dag__legend-n"></span>`;
        row.children[1].textContent = s.legend(k);
        row.children[2].textContent = fmt(SCORE_COUNT[k], lang);
        return row;
      }));
      quote.querySelector('figcaption').textContent = s.quoteLabel;
      quote.hidden = !QUOTE;
      if (QUOTE) {
        quote.querySelector('blockquote').textContent = `\u201C${QUOTE.rationale}\u201D`;
        quote.querySelector('.dag__quote-edge').textContent = `${QUOTE.from} \u2192 ${QUOTE.to}`;
      }
      finalBox.querySelector('.dag__final-key span').textContent = s.finalKey;
      finalBox.querySelector('.dag__final-note').textContent = s.finalNote;
    };
    const capHTML = '<span class="viz-caption__step"></span><span class="viz-caption__title"></span><span class="viz-caption__text"></span>';
    const writeStep = () => {
      const s = STRINGS[lang];
      const [num, unit] = s.stat[step];
      numEl.textContent = fmt(num, lang);
      unitEl.textContent = unit;
      if (flow) {
        // built once per language: the shared swipe strip keeps its position
        const old = textBox.querySelector('ol.viz-steps');
        if (old && old.dataset.lang === lang) return;
        const ol = document.createElement('ol');
        ol.className = 'viz-steps';
        ol.dataset.lang = lang;
        s.steps.forEach((c, k) => {
          const li = document.createElement('li');
          li.className = 'viz-caption';
          li.innerHTML = capHTML;
          li.children[0].textContent = `${k + 1} / ${STEPS}`;
          li.children[1].textContent = c.title;
          li.children[2].textContent = c.text;
          ol.append(li);
        });
        textBox.replaceChildren(ol);
        return;
      }
      let cap = textBox.firstElementChild;
      if (!cap) {
        cap = document.createElement('div');
        cap.className = 'viz-caption';
        cap.setAttribute('aria-live', 'polite');
        cap.innerHTML = capHTML;
        textBox.append(cap);
      }
      cap.children[0].textContent = `${step + 1} / ${STEPS}`;
      cap.children[1].textContent = s.steps[step].title;
      cap.children[2].textContent = s.steps[step].text;
    };

    /* ---------------------------- tooltip ---------------------------- */
    const showTip = (d) => {
      const s = STRINGS[lang];
      const lines = [d.n.name];
      let sub = '';
      if (d.n.name === T) sub = s.treatment;
      else if (d.n.name === R) sub = s.result;
      else if (d.n.in_final_set && step >= 3) sub = s.tipFinal;
      else if (d.zone === 'iso') sub = s.tipNone;
      tip.replaceChildren();
      const nm = document.createElement('span');
      nm.className = 'dag__tip-name';
      nm.lang = 'en';
      nm.textContent = lines[0];
      tip.append(nm);
      if (sub) {
        const sb = document.createElement('span');
        sb.className = 'dag__tip-sub';
        sb.textContent = sub;
        tip.append(sb);
      }
      tip.hidden = false;
      const tw = tip.offsetWidth;
      const th = tip.offsetHeight;
      const x = clamp(d.x - tw / 2, 0, G.w - tw);
      const y = d.y - d.r - 10 - th < 0 ? d.y + d.r + 10 : d.y - d.r - 10 - th;
      tip.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px)`;
    };
    const hideTip = () => { tip.hidden = true; };
    nodes.forEach((d) => {
      d.g.addEventListener('pointerenter', () => showTip(d));
      // a tap keeps the name up until focus moves on (touch has no hover)
      d.g.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') hideTip(); });
      d.g.addEventListener('focus', () => showTip(d));
      d.g.addEventListener('blur', hideTip);
    });

    /* ----------------------------- render ----------------------------- */
    let instantRaf = 0;
    const instant = () => {
      root.classList.add('is-instant');
      cancelAnimationFrame(instantRaf);
      instantRaf = requestAnimationFrame(() => { instantRaf = requestAnimationFrame(() => root.classList.remove('is-instant')); });
    };
    const setOpacity = (el, o) => { if (gsap) gsap.set(el, { opacity: o }); else el.style.opacity = o; };
    const render = (i, { animate = false, from } = {}) => {
      step = i;
      tl?.kill();
      tl = null;
      writeStep();
      root.dataset.step = String(i);
      setOpacity(stage, 1);
      const target = { a: 1, e: i >= 1 ? 1 : 0 };
      if (!gsap || !animate) {
        instant();
        Object.assign(st, target);
        apply();
        return;
      }
      if (rm) {
        instant();
        Object.assign(st, target);
        apply();
        tl = gsap.fromTo(stage, { opacity: 0.2 }, { opacity: 1, duration: 0.35, ease: 'none' });
        return;
      }
      if (from) Object.assign(st, from);
      apply();
      const drawing = target.e !== st.e;
      tl = gsap.to(st, {
        ...target,
        duration: drawing ? (target.e > st.e ? 1.8 : 0.8) : 1.0,
        ease: drawing && target.e > st.e ? 'power1.inOut' : 'power3.out',
        onUpdate: apply,
      });
    };

    const relayout = () => { if (layout()) apply(); };
    const ro = 'ResizeObserver' in window ? new ResizeObserver(() => { hideTip(); relayout(); }) : null;
    ro?.observe(stage);
    document.fonts?.ready?.then(relayout);

    writeStatic();
    render(step);
    relayout();

    return {
      steps: STEPS,
      enter({ direction, step: s, immediate }) {
        relayout();
        const fromStart = !immediate && direction > 0 && gsap && !rm && (flow || s === 0);
        if (fromStart) {
          render(s, { animate: true, from: { a: 0, e: 0 } });
          if (tl) tl.duration(s === 0 ? 1.1 : 2.6);
        } else {
          render(s);
        }
      },
      // Deck and the flow swipe strip both call this; adjacent steps play the
      // transition, jumps land settled (as in the deck)
      goToStep(i, { immediate, animate } = {}) {
        hideTip();
        render(i, { animate: animate !== false && !immediate && Math.abs(i - step) === 1 });
      },
      leave() {
        hideTip();
        tl?.progress(1);
      },
      setLang(next) {
        lang = next === 'zh' ? 'zh' : 'en';
        hideTip();
        writeStatic();
        writeStep();
        relayout();
      },
      destroy() {
        tl?.kill();
        ro?.disconnect();
        cancelAnimationFrame(instantRaf);
        root.replaceChildren();
      },
    };
  },
};
