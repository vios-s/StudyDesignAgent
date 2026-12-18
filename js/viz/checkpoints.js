// js/viz/checkpoints.js · panel `control` · 3 steps · Illustration on the file card
//
// This shows that: a person can stop SDA at five checkpoints, edit the saved
// file, and everything after that file is rebuilt from their version.
//
// Contract (docs/skill/references/deck-and-viz-contract.md):
//   - one render(step, {animate}); every step is a complete state
//   - one progress value per object, all in `st`, drawn by apply()
//   - labels are SVG text sized from the rendered scale (never below 12 px)
//   - colours are tokens only (classes in css/viz/checkpoints.css)

const STRINGS = {
  en: {
    tag: 'Illustration',
    summary: 'SDA can pause at five checkpoints: after splitting the question into who, treatment and result, after choosing the papers, after building the nodes, after drawing the arrows, and at the final list. Illustration: an expert opens the saved list of nodes, removes one and adds one, and the later steps are rebuilt from the edited version.',
    stages: ['Understand the question', 'Find the evidence', 'Map cause and effect', 'Choose and check'],
    pauses: ['Who, treatment, result', 'The included papers', 'The nodes', 'The arrows', 'The final list'],
    file: 'nodes',
    rows: ['Drug', 'Stroke', 'Age', 'Kidney function', 'Smoking', 'Diet'],
    added: 'Frailty',
    edited: 'Edited by an expert',
    rebuilt: 'Rebuilt from your version',
    steps: [
      { title: 'Five checkpoints', text: 'SDA can stop at five points and wait for you. Each one saves its work as a file you can open.' },
      { title: 'Open, edit, save', text: 'An expert opens the saved list of nodes, removes one and adds another.' },
      { title: 'Later steps rerun', text: 'Everything after the edited file is rebuilt from your version: the arrows and the final list.' },
    ],
  },
  zh: {
    tag: '示意',
    summary: 'SDA 可以在五个检查点暂停：拆出谁、治疗、结果之后，选定论文之后，建好节点之后，画好箭头之后，以及最终清单。示意：专家打开保存好的节点清单，删掉一项、补上一项，后面的步骤按修改后的版本重新生成。',
    stages: ['读懂问题', '寻找证据', '理清因果', '选择并核对'],
    pauses: ['谁、治疗、结果', '纳入的论文', '节点', '箭头', '最终清单'],
    file: '节点',
    rows: ['药物', '中风', '年龄', '肾功能', '吸烟', '饮食'],
    added: '衰弱',
    edited: '专家修改',
    rebuilt: '按你的版本重建',
    steps: [
      { title: '五个检查点', text: 'SDA 可以在五个地方停下来等你。每一处都把结果存成一个你能打开的文件。' },
      { title: '打开、修改、保存', text: '专家打开保存好的节点清单，删掉一项，再补上一项。' },
      { title: '后续步骤重新计算', text: '修改之后的步骤都按你的版本重新生成：箭头和最终清单。' },
    ],
  },
};
const STEPS = 3;
const STRUCK = 5; // index of the row an expert strikes out
const EDITED_PAUSE = 2; // the nodes checkpoint

// Rendered sizes in CSS px (converted to viewBox units in layout())
const PX = { stage: 16, pause: 13.5, num: 12, row: 14, file: 12.5, state: 13.5, tile: 44, mark: 11.5 };
const W0 = 560;

// Order along the spine: S = stage tile, P = pause mark
const ORDER = [['S', 0], ['P', 0], ['S', 1], ['P', 1], ['S', 2], ['P', 2], ['P', 3], ['S', 3], ['P', 4]];

const KEYS = ['strip', 'pz', 'names', 'card', 'link', 'strike', 'type', 'edlab', 'rb', 'rblab'];
const TARGETS = [
  { strip: 1, pz: 1, names: 1, card: 0, link: 0, strike: 0, type: 0, edlab: 0, rb: 0, rblab: 0 },
  { strip: 1, pz: 1, names: 0, card: 1, link: 1, strike: 1, type: 1, edlab: 1, rb: 0, rblab: 0 },
  { strip: 1, pz: 1, names: 0, card: 1, link: 1, strike: 1, type: 1, edlab: 1, rb: 1, rblab: 1 },
];
// [delay, duration, ease] when a value rises
const SHOW = {
  strip: [0, 1.1, 'power3.out'], pz: [0.45, 1.1, 'power3.out'], names: [0.55, 0.8, 'power2.out'],
  card: [0.15, 0.9, 'expo.out'], link: [0.6, 0.6, 'power3.out'], strike: [0.95, 0.6, 'power2.inOut'],
  type: [1.45, 0.9, 'none'], edlab: [2.3, 0.6, 'power2.out'],
  rb: [0.1, 1.7, 'power2.inOut'], rblab: [1.55, 0.6, 'power2.out'],
};

const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}, parent) => {
  const el = document.createElementNS(NS, tag);
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  if (parent) parent.append(el);
  return el;
};
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const ramp = (v, a, b) => clamp01((v - a) / (b - a));

// Stage glyphs (brief section 4), centred on (cx, cy), half size s
const glyph = (k, cx, cy, s) => {
  if (k === 0) { // sentence card: rounded rectangle with two text lines
    const r = s * 0.16;
    return `M${cx - s + r} ${cy - s * 0.7}H${cx + s - r}Q${cx + s} ${cy - s * 0.7} ${cx + s} ${cy - s * 0.7 + r}V${cy + s * 0.7 - r}Q${cx + s} ${cy + s * 0.7} ${cx + s - r} ${cy + s * 0.7}H${cx - s + r}Q${cx - s} ${cy + s * 0.7} ${cx - s} ${cy + s * 0.7 - r}V${cy - s * 0.7 + r}Q${cx - s} ${cy - s * 0.7} ${cx - s + r} ${cy - s * 0.7}Z`
      + `M${cx - s * 0.6} ${cy - s * 0.2}H${cx + s * 0.6}M${cx - s * 0.6} ${cy + s * 0.25}H${cx + s * 0.2}`;
  }
  if (k === 1) { // stacked papers: two offset rectangles
    const w = s * 1.15; const h = s * 1.45;
    const x1 = cx - s * 0.8; const y1 = cy - s * 0.85;
    const x2 = x1 + s * 0.45; const y2 = y1 + s * 0.3;
    return `M${x1} ${y2}V${y1}H${x1 + w}V${y2}M${x2} ${y2}H${x2 + w}V${y2 + h}H${x2}Z`
      + `M${x2 + s * 0.25} ${y2 + s * 0.45}H${x2 + w - s * 0.25}M${x2 + s * 0.25} ${y2 + s * 0.8}H${x2 + w - s * 0.4}`;
  }
  if (k === 2) { // graph: three dots joined by two arrows
    const r = s * 0.17;
    const a = [cx - s * 0.8, cy + s * 0.5]; const b = [cx, cy - s * 0.6]; const c = [cx + s * 0.8, cy + s * 0.5];
    const dot = ([x, y]) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
    const arr = (p, q) => {
      const ang = Math.atan2(q[1] - p[1], q[0] - p[0]); const g = r * 1.9;
      const x1 = p[0] + Math.cos(ang) * g; const y1 = p[1] + Math.sin(ang) * g;
      const x2 = q[0] - Math.cos(ang) * g; const y2 = q[1] - Math.sin(ang) * g;
      const hl = s * 0.26;
      return `M${x1} ${y1}L${x2} ${y2}M${x2 - hl * Math.cos(ang - 0.55)} ${y2 - hl * Math.sin(ang - 0.55)}L${x2} ${y2}L${x2 - hl * Math.cos(ang + 0.55)} ${y2 - hl * Math.sin(ang + 0.55)}`;
    };
    return dot(a) + dot(b) + dot(c) + arr(a, b) + arr(b, c);
  }
  // checklist: three rows with ticks
  let d = '';
  [-0.6, 0, 0.6].forEach((o) => {
    const y = cy + o * s; const x = cx - s * 0.85; const t = s * 0.32;
    d += `M${x} ${y}L${x + t * 0.4} ${y + t * 0.4}L${x + t} ${y - t * 0.45}M${x + s * 0.65} ${y}H${cx + s * 0.85}`;
  });
  return d;
};

export default {
  init(root, ctx) {
    const gsap = ctx.gsap;
    const flow = ctx.mode === 'flow';
    const rm = ctx.reducedMotion;
    let lang = ctx.lang;
    let step = 0; // flow mode steps too (phone stepper, brief 9b)
    let tl = null;
    let idle = null;
    let u = 1;
    let W = W0;
    let H = 520;
    let ex = 0;

    root.setAttribute('role', 'group');
    // .ck__fig is display: contents in deck mode; in flow mode it is the
    // fixed-height figure box (same height at every step and language)
    root.innerHTML = `
      <div class="ck__fig">
        <div class="ck__top"><span class="tag tag--illustration" data-tag></span></div>
        <div class="ck__stage"></div>
      </div>
      <div class="ck__text"></div>`;
    const stage = root.querySelector('.ck__stage');
    const textBox = root.querySelector('.ck__text');
    const tagEl = root.querySelector('[data-tag]');

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'xMidYMid meet', 'aria-hidden': 'true', focusable: 'false' });
    stage.append(svg);
    const scene = svgEl('g', {}, svg);
    // The strip: centred while alone (step 1), moved left when the card opens
    const stripG = svgEl('g', {}, scene);
    const spine = svgEl('line', { class: 'ck__spine' }, stripG);
    const fixSpine = svgEl('line', { class: 'ck__fixspine' }, stripG);
    const linkLine = svgEl('path', { class: 'ck__link' }, scene);

    // Stage tiles and pause marks
    const stages = [0, 1, 2, 3].map((k) => {
      const g = svgEl('g', { class: 'ck__stage-g' }, stripG);
      const pulse = svgEl('rect', { class: 'ck__pulse' }, g);
      const tile = svgEl('rect', { class: 'ck__tile' }, g);
      const gl = svgEl('path', { class: 'ck__glyph' }, g);
      const num = svgEl('text', { class: 'ck__num', 'dominant-baseline': 'central' }, g);
      const name = svgEl('text', { class: 'ck__name', 'dominant-baseline': 'central' }, g);
      num.textContent = String(k + 1);
      return { k, g, pulse, tile, gl, num, name, y: 0 };
    });
    const pauses = [0, 1, 2, 3, 4].map((k) => {
      const g = svgEl('g', { class: 'ck__pause' }, stripG);
      const pulse = svgEl('circle', { class: 'ck__pulse' }, g);
      const c = svgEl('circle', { class: 'ck__mark' }, g);
      const bars = svgEl('path', { class: 'ck__bars' }, g);
      const label = svgEl('text', { class: 'ck__plabel', 'dominant-baseline': 'central' }, g);
      return { k, g, pulse, c, bars, label, y: 0 };
    });

    // File card
    const card = svgEl('g', { class: 'ck__card' }, scene);
    const cardR = svgEl('rect', { class: 'ck__cardrect' }, card);
    const headRule = svgEl('line', { class: 'ck__rule' }, card);
    const fileIcon = svgEl('path', { class: 'ck__fileicon' }, card);
    const fileT = svgEl('text', { class: 'ck__file', 'dominant-baseline': 'central' }, card);
    const rows = [0, 1, 2, 3, 4, 5].map(() => svgEl('text', { class: 'ck__row', 'dominant-baseline': 'central' }, card));
    const strikeL = svgEl('line', { class: 'ck__strike' }, card);
    const minus = svgEl('text', { class: 'ck__marker', 'text-anchor': 'middle', 'dominant-baseline': 'central' }, card);
    const addBar = svgEl('line', { class: 'ck__editbar' }, card);
    const delBar = svgEl('line', { class: 'ck__editbar' }, card);
    const plus = svgEl('text', { class: 'ck__marker', 'text-anchor': 'middle', 'dominant-baseline': 'central' }, card);
    const addT = svgEl('text', { class: 'ck__row ck__row--fix', 'dominant-baseline': 'central' }, card);
    const caret = svgEl('line', { class: 'ck__caret' }, card);
    const ed = svgEl('g', { class: 'ck__ed' }, card);
    const pencil = svgEl('path', { class: 'ck__icon' }, ed);
    const edT = svgEl('text', { class: 'ck__state', 'dominant-baseline': 'central' }, ed);
    minus.textContent = '−'; plus.textContent = '+';

    // Rebuild: head dot and label
    const head = svgEl('circle', { class: 'ck__head' }, stripG);
    const rbG = svgEl('g', { class: 'ck__rb' }, stripG);
    const rbIcon = svgEl('path', { class: 'ck__icon' }, rbG);
    const rbT = svgEl('text', { class: 'ck__state', 'dominant-baseline': 'central' }, rbG);

    const halo = svgEl('circle', { class: 'ck__halo' }, stripG);

    /* ------------------------------ text ------------------------------ */
    const S = () => STRINGS[lang] || STRINGS.en;
    const setTexts = () => {
      const s = S();
      root.setAttribute('aria-label', s.summary);
      tagEl.textContent = s.tag;
      stages.forEach((o, k) => { o.name.textContent = s.stages[k]; });
      pauses.forEach((o, k) => { o.label.textContent = s.pauses[k]; });
      fileT.textContent = s.file;
      rows.forEach((r, k) => { r.textContent = s.rows[k]; });
      edT.textContent = s.edited;
      rbT.textContent = s.rebuilt;
    };
    // Flow mode: the full list is (re)built only at start and on a language
    // change; the shell turns it into the swipe strip and owns it after that
    const writeCaption = (rebuild = false) => {
      const s = S();
      if (flow) {
        if (!rebuild && textBox.querySelector('ol.viz-steps')) return;
        textBox.innerHTML = '<ol class="viz-steps"></ol>';
        const ol = textBox.firstElementChild;
        s.steps.forEach((c, k) => {
          const li = document.createElement('li');
          li.className = 'viz-caption';
          li.innerHTML = '<span class="viz-caption__step"></span><span class="viz-caption__title"></span><span class="viz-caption__text"></span>';
          li.children[0].textContent = `${k + 1} / ${STEPS}`;
          li.children[1].textContent = c.title;
          li.children[2].textContent = c.text;
          ol.append(li);
        });
        return;
      }
      textBox.innerHTML = '<div class="viz-caption" aria-live="polite"><span class="viz-caption__step"></span><span class="viz-caption__title"></span><span class="viz-caption__text"></span></div>';
      const cap = textBox.firstElementChild;
      cap.children[0].textContent = `${step + 1} / ${STEPS}`;
      cap.children[1].textContent = s.steps[step].title;
      cap.children[2].textContent = s.steps[step].text;
    };

    /* ----------------------------- layout ------------------------------ */
    const measure = (el, size) => {
      el.setAttribute('font-size', size);
      let w = 0;
      try { w = el.getComputedTextLength(); } catch (e) { w = 0; }
      if (!w) w = [...(el.textContent || '')].reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2e80 ? 1 : 0.56), 0) * size;
      return w;
    };
    const geo = {};
    const layout = () => {
      const fS = PX.stage * u; const fP = PX.pause * u; const fN = PX.num * u; const fR = PX.row * u;
      const fF = PX.file * u; const fE = PX.state * u;
      const T = PX.tile * u; const mr = PX.mark * u;
      const sx = 4 * u + T / 2;
      const tx = sx + T / 2 + 14 * u;
      geo.sx = sx; geo.tx = tx; geo.T = T; geo.mr = mr;

      // Card first: its height decides how far down stage 4 must sit
      const nameX = tx + fN * 1.6;
      const cardX = nameX + 6 * u;
      const cardW = W - cardX - 4 * u;
      const rh = fR * 1.9; const hh = fR * 2.4; const fh = fR * 2.3;
      const cardH = hh + rh * 7 + fh;

      // Rows along the spine
      const gS = Math.max(T + 10 * u, fS * 3.0); const gP = Math.max(mr * 2 + 12 * u, fP * 2.5);
      let y = 2 * u + T / 2;
      const ys = [];
      ORDER.forEach(([kind], i) => {
        if (i > 0) {
          const prev = ORDER[i - 1][0];
          y += (prev === 'S' || kind === 'S' ? (gS + gP) / 2 : gP) + ex;
        }
        ys.push(y);
      });
      // The card ends just below the nodes checkpoint, so the link is straight
      const iP3 = 5;
      const cardY = Math.max(ys[0] - T / 2, ys[iP3] + Math.max(rh * 0.9, 22 * u) - cardH);
      // Stage 4 sits below the card so its "rebuilt" label has room
      const iS4 = 7;
      const need = cardY + cardH + fE * 1.8;
      if (ys[iS4] < need) {
        const d = need - ys[iS4];
        for (let i = iS4; i < ys.length; i += 1) ys[i] += d;
      }
      ORDER.forEach(([kind, k], i) => { (kind === 'S' ? stages : pauses)[k].y = ys[i]; });

      stages.forEach((o) => {
        const s2 = T * 0.3;
        o.tile.setAttribute('x', sx - T / 2); o.tile.setAttribute('y', o.y - T / 2);
        o.tile.setAttribute('width', T); o.tile.setAttribute('height', T); o.tile.setAttribute('rx', 5 * u);
        o.pulse.setAttribute('x', sx - T / 2 - 5 * u); o.pulse.setAttribute('y', o.y - T / 2 - 5 * u);
        o.pulse.setAttribute('width', T + 10 * u); o.pulse.setAttribute('height', T + 10 * u); o.pulse.setAttribute('rx', 8 * u);
        o.gl.setAttribute('d', glyph(o.k, sx, o.y, s2 * 1.1));
        measure(o.num, fN); o.num.setAttribute('x', tx); o.num.setAttribute('y', o.y);
        measure(o.name, fS); o.name.setAttribute('x', nameX); o.name.setAttribute('y', o.y);
      });
      pauses.forEach((o) => {
        o.c.setAttribute('cx', sx); o.c.setAttribute('cy', o.y); o.c.setAttribute('r', mr);
        o.pulse.setAttribute('cx', sx); o.pulse.setAttribute('cy', o.y); o.pulse.setAttribute('r', mr + 6 * u);
        const bh = mr * 0.42; const bx = mr * 0.28;
        o.bars.setAttribute('d', `M${sx - bx} ${o.y - bh}V${o.y + bh}M${sx + bx} ${o.y - bh}V${o.y + bh}`);
        measure(o.label, fP); o.label.setAttribute('x', nameX); o.label.setAttribute('y', o.y);
      });
      spine.setAttribute('x1', sx); spine.setAttribute('x2', sx);
      spine.setAttribute('y1', stages[0].y); spine.setAttribute('y2', pauses[4].y);
      fixSpine.setAttribute('x1', sx); fixSpine.setAttribute('x2', sx);
      geo.y0 = pauses[EDITED_PAUSE].y; geo.y1 = pauses[4].y;
      head.setAttribute('cx', sx); head.setAttribute('r', 3.5 * u);

      // Card
      cardR.setAttribute('x', cardX); cardR.setAttribute('y', cardY);
      cardR.setAttribute('width', cardW); cardR.setAttribute('height', cardH); cardR.setAttribute('rx', 6 * u);
      headRule.setAttribute('x1', cardX); headRule.setAttribute('x2', cardX + cardW);
      headRule.setAttribute('y1', cardY + hh); headRule.setAttribute('y2', cardY + hh);
      const px0 = cardX + fR * 1.0;
      const fi = fF * 0.95; const fy = cardY + hh / 2;
      fileIcon.setAttribute('d', `M${px0} ${fy - fi * 0.6}H${px0 + fi * 0.5}L${px0 + fi * 0.8} ${fy - fi * 0.3}V${fy + fi * 0.6}H${px0}Z`);
      measure(fileT, fF); fileT.setAttribute('x', px0 + fi * 0.8 + fF * 0.6); fileT.setAttribute('y', fy);
      const gutter = cardX + fR * 1.25;
      const rx0 = cardX + fR * 2.3;
      rows.forEach((r, k) => { measure(r, fR); r.setAttribute('x', rx0); r.setAttribute('y', cardY + hh + rh * (k + 0.5)); });
      const sy = cardY + hh + rh * (STRUCK + 0.5);
      const sw = rows[STRUCK].getComputedTextLength() || measure(rows[STRUCK], fR);
      geo.strike = { x0: rx0 - 3 * u, x1: rx0 + sw + 3 * u, y: sy + fR * 0.05 };
      strikeL.setAttribute('y1', geo.strike.y); strikeL.setAttribute('y2', geo.strike.y); strikeL.setAttribute('x1', geo.strike.x0);
      minus.setAttribute('x', gutter); minus.setAttribute('y', sy); minus.setAttribute('font-size', fR);
      const ay = cardY + hh + rh * 6.5;
      plus.setAttribute('x', gutter); plus.setAttribute('y', ay); plus.setAttribute('font-size', fR);
      addT.setAttribute('x', rx0); addT.setAttribute('y', ay); addT.setAttribute('font-size', fR);
      addT.textContent = S().added;
      geo.addW = measure(addT, fR);
      geo.addY = ay; geo.rx0 = rx0; geo.fR = fR;
      [[delBar, sy], [addBar, ay]].forEach(([b, yy]) => {
        b.setAttribute('x1', cardX + 1.5 * u); b.setAttribute('x2', cardX + 1.5 * u);
        b.setAttribute('y1', yy - rh * 0.38); b.setAttribute('y2', yy + rh * 0.38);
      });
      caret.setAttribute('y1', ay - fR * 0.62); caret.setAttribute('y2', ay + fR * 0.62);
      const ey = cardY + hh + rh * 7 + fh / 2;
      const pi = fE * 0.85; const ex0 = px0;
      pencil.setAttribute('d', `M${ex0} ${ey + pi * 0.5}L${ex0 + pi * 0.1} ${ey + pi * 0.1}L${ex0 + pi * 0.75} ${ey - pi * 0.55}L${ex0 + pi * 1.05} ${ey - pi * 0.25}L${ex0 + pi * 0.4} ${ey + pi * 0.4}Z`);
      measure(edT, fE); edT.setAttribute('x', ex0 + pi * 1.05 + fE * 0.55); edT.setAttribute('y', ey);
      geo.card = { x: cardX, y: cardY, w: cardW, h: cardH };

      // Link from the nodes checkpoint to the card
      const ly = Math.min(Math.max(pauses[EDITED_PAUSE].y, cardY + 10 * u), cardY + cardH - 10 * u);
      const lx0 = sx + mr + 3 * u;
      if (Math.abs(ly - pauses[EDITED_PAUSE].y) < 1) linkLine.setAttribute('d', `M${lx0} ${ly}H${cardX}`);
      else linkLine.setAttribute('d', `M${lx0} ${pauses[EDITED_PAUSE].y}H${(lx0 + cardX) / 2}V${ly}H${cardX}`);
      geo.linkLen = linkLine.getTotalLength() || 1;

      // Rebuilt label on the stage-4 row (stage names are hidden by then)
      const s4 = stages[3];
      const ri = fE * 0.9; const rx = nameX;
      const r0 = ri * 0.48; const cx = rx + ri / 2; const cy = s4.y;
      rbIcon.setAttribute('d', `M${cx + r0} ${cy}A${r0} ${r0} 0 1 1 ${cx + r0 * 0.3} ${cy - r0 * 0.95}M${cx + r0 * 0.3 - ri * 0.05} ${cy - r0 * 0.95 - ri * 0.28}L${cx + r0 * 0.3} ${cy - r0 * 0.95}L${cx + r0 * 0.3 - ri * 0.3} ${cy - r0 * 0.95 + ri * 0.12}`);
      measure(rbT, fE); rbT.setAttribute('x', rx + ri + fE * 0.5); rbT.setAttribute('y', cy);

      // Width of the strip with its labels, to centre it in step 1
      let wMax = 0;
      stages.forEach((o) => { wMax = Math.max(wMax, o.name.getComputedTextLength() || 0); });
      pauses.forEach((o) => { wMax = Math.max(wMax, o.label.getComputedTextLength() || 0); });
      geo.shift = Math.max(0, (W - (nameX + wMax)) / 2 - 2 * u);

      H = Math.ceil(pauses[4].y + mr + 4 * u);
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    };

    const fit = () => {
      const r = stage.getBoundingClientRect();
      if (!r.width || !r.height) return;
      if (flow) {
        // Phone box (CSS fixes its height): one viewBox unit = one CSS px;
        // the rows open up to fill the box, or close a little in a short one
        W = r.width; u = 1; ex = 0;
        layout();
        for (let k = 0; k < 4 && (H > r.height || r.height - H > 3); k += 1) {
          ex = Math.max(-6, Math.min(ex + (r.height - 1 - H) / (ORDER.length - 1), 30));
          layout();
        }
        apply();
        placeHalo();
        return;
      }
      // Larger mounts get slightly larger type (1 at 536 px wide, up to 1.2)
      const grow = flow ? 1 : Math.max(1, Math.min(1.2, r.width / 536));
      W = W0;
      for (let k = 0; k < 6; k += 1) {
        const scale = flow ? r.width / W : Math.min(r.width / W, r.height / H);
        const h0 = H; const w0 = W;
        u = Math.min(1.6, 1 / scale) * grow;
        ex = 0;
        layout();
        if (!flow) {
          const hav = W * r.height / r.width;
          if (hav > H + 2) { ex = Math.min((hav - H) / ORDER.length, 40); layout(); }
          W = Math.min(720, Math.max(W0, H * r.width / r.height));
          if (W !== w0) layout();
        }
        if (Math.abs(H - h0) < 1 && Math.abs(W - w0) < 1) break;
      }
      // Guarantee the text floor at the final scale (the loop may stop one
      // relayout short): grow the units until 1 px of type is >= 1 px
      for (let k = 0; k < 3; k += 1) {
        const sc = flow ? r.width / W : Math.min(r.width / W, r.height / H);
        if (sc * u >= 0.999) break;
        u = 1.002 / sc;
        layout();
      }
      apply();
      placeHalo();
    };

    /* --------------------- one progress value, one object -------------- */
    const st = Object.fromEntries(KEYS.map((k) => [k, 0]));
    const bump = (d, w) => Math.max(0, 1 - Math.abs(d) / w);
    const apply = () => {
      if (!geo.strike) return; // not laid out yet (zero-size mount)
      const n = ORDER.length;
      // strip: spine and tiles appear in order
      const strip = clamp01(st.strip);
      spine.style.opacity = ramp(strip, 0, 0.3);
      stages.forEach((o) => {
        const i = ORDER.findIndex(([kd, k]) => kd === 'S' && k === o.k);
        const v = ramp(strip, i / n * 0.7, i / n * 0.7 + 0.3);
        o.g.style.opacity = v;
        o.g.setAttribute('transform', `translate(0 ${(1 - v) * 8 * u})`);
      });
      const pz = clamp01(st.pz);
      const names = clamp01(st.names);
      const rbv = clamp01(st.rb);
      const headY = geo.y0 + (geo.y1 - geo.y0) * rbv;
      pauses.forEach((o) => {
        const v = ramp(pz, o.k * 0.12, o.k * 0.12 + 0.5);
        o.c.style.opacity = v; o.bars.style.opacity = v;
        o.label.style.opacity = Math.min(v, names);
        const edited = o.k === EDITED_PAUSE && st.link > 0.02;
        const rebuilt = o.k > EDITED_PAUSE && rbv > 0 && headY >= o.y - 0.5;
        o.g.setAttribute('class', `ck__pause ${edited || rebuilt ? 'is-fix' : (names > 0.5 ? 'is-focus' : 'is-rest')}`);
        o.pulse.style.opacity = o.k > EDITED_PAUSE && rbv > 0 && rbv < 1 ? bump(headY - o.y, 40 * u) * 0.9 : 0;
      });
      stages.forEach((o) => {
        o.name.style.opacity = names;
        const rebuilt = o.k === 3 && rbv > 0 && headY >= o.y - 0.5;
        o.g.classList.toggle('is-fix', rebuilt);
        o.pulse.style.opacity = o.k === 3 && rbv > 0 && rbv < 1 ? bump(headY - o.y, 46 * u) * 0.9 : 0;
      });
      // card (and the strip, which makes room for it: same value)
      const c = clamp01(st.card);
      stripG.setAttribute('transform', `translate(${geo.shift * (1 - c)} 0)`);
      card.style.opacity = c;
      card.setAttribute('transform', `translate(${(1 - c) * 18 * u} 0)`);
      const lk = clamp01(st.link);
      linkLine.style.strokeDasharray = `${lk * geo.linkLen} ${geo.linkLen * 2}`;
      linkLine.style.opacity = lk > 0.002 ? 1 : 0;
      // strike-through: line, colour and marker from one value
      const sv = clamp01(st.strike);
      strikeL.setAttribute('x2', geo.strike.x0 + (geo.strike.x1 - geo.strike.x0) * sv);
      strikeL.style.opacity = sv > 0.002 ? 1 : 0;
      rows[STRUCK].classList.toggle('ck__row--fix', sv > 0.5);
      minus.style.opacity = ramp(sv, 0.3, 0.8);
      delBar.style.opacity = ramp(sv, 0.3, 0.8);
      // typed row: characters, caret and marker from one value
      const tv = clamp01(st.type);
      const chars = [...S().added];
      const shown = Math.round(tv * chars.length);
      addT.textContent = chars.slice(0, shown).join('');
      const tw = shown ? (addT.getComputedTextLength() || geo.addW * shown / chars.length) : 0;
      caret.setAttribute('x1', geo.rx0 + tw + 2 * u); caret.setAttribute('x2', geo.rx0 + tw + 2 * u);
      caret.style.opacity = tv > 0.001 && tv < 0.999 ? 1 : 0;
      plus.style.opacity = ramp(tv, 0, 0.15);
      addBar.style.opacity = ramp(tv, 0, 0.15);
      ed.style.opacity = clamp01(st.edlab);
      // rebuild travel
      fixSpine.setAttribute('y1', geo.y0); fixSpine.setAttribute('y2', headY);
      fixSpine.style.opacity = rbv > 0.002 ? 1 : 0;
      head.setAttribute('cy', headY);
      head.style.opacity = rbv > 0.002 && rbv < 0.998 ? 1 : 0;
      rbG.style.opacity = clamp01(st.rblab);
      // tag only while the illustrative file card is on screen
      tagEl.style.visibility = c > 0.02 ? 'visible' : 'hidden';
      tagEl.style.opacity = c;
    };

    /* ------------------------------ idle ------------------------------ */
    const placeHalo = () => {
      const o = step === 2 ? stages[3] : pauses[EDITED_PAUSE];
      if (!geo.sx) return;
      halo.setAttribute('cx', geo.sx); halo.setAttribute('cy', o.y);
      halo.setAttribute('r', step === 2 ? geo.T * 0.78 : geo.mr + 7 * u);
      halo.setAttribute('class', `ck__halo ${step === 0 ? 'is-focus' : 'is-fix'}`);
    };
    const stopIdle = () => { idle?.kill(); idle = null; halo.style.opacity = 0; };
    const startIdle = () => {
      stopIdle();
      if (!gsap || rm || flow) return;
      placeHalo();
      if (step === 0) {
        // the five pause marks breathe in turn, once every few seconds
        idle = gsap.timeline({ repeat: -1, delay: 2.0, repeatDelay: 1.4 });
        pauses.forEach((o, k) => {
          idle.fromTo(o.pulse, { opacity: 0 }, { opacity: 0.7, duration: 0.5, ease: 'sine.inOut', yoyo: true, repeat: 1 }, k * 0.35);
        });
        return;
      }
      idle = gsap.fromTo(halo, { opacity: 0 }, { opacity: 0.55, duration: 1.6, ease: 'sine.inOut', yoyo: true, repeat: -1, delay: 3.0 });
    };
    const stopIdleFull = () => {
      stopIdle();
      // the step-1 idle animates the pulse rings: hand them back to apply()
      apply();
    };

    /* ----------------------------- render ------------------------------ */
    const render = (i, { animate = false } = {}) => {
      const prev = step;
      step = i;
      writeCaption();
      tl?.kill();
      tl = null;
      const target = TARGETS[i];
      if (gsap) gsap.set(scene, { opacity: 1 }); else scene.style.opacity = 1;
      if (!gsap || !animate) { Object.assign(st, target); apply(); return; }
      if (rm) {
        Object.assign(st, target);
        apply();
        tl = gsap.fromTo(scene, { opacity: 0.25 }, { opacity: 1, duration: 0.35, ease: 'none' });
        return;
      }
      tl = gsap.timeline({ onUpdate: apply });
      const back = i < prev;
      KEYS.forEach((k) => {
        const to = target[k];
        if (Math.abs(st[k] - to) < 1e-4) return;
        if (to > st[k]) {
          const [d, dur, ease] = SHOW[k];
          tl.to(st, { [k]: to, duration: back ? Math.min(dur, 0.7) : dur, ease: back ? 'power2.out' : ease }, back ? 0.15 : d);
        } else {
          tl.to(st, { [k]: to, duration: 0.45, ease: 'power2.out' }, 0);
        }
      });
    };

    setTexts();
    render(step);
    fit();
    const ro = 'ResizeObserver' in window ? new ResizeObserver(() => fit()) : null;
    ro?.observe(stage);
    document.fonts?.ready?.then(() => fit());

    return {
      steps: STEPS,
      enter({ direction, step: s, immediate }) {
        stopIdleFull();
        fit();
        const fromStart = !immediate && direction > 0 && gsap && !rm && s === 0;
        if (fromStart) {
          KEYS.forEach((k) => { st[k] = 0; });
          apply();
          step = 0;
          render(s, { animate: true });
        } else {
          render(s);
        }
        startIdle();
      },
      goToStep(i, { immediate }) {
        stopIdleFull();
        render(i, { animate: !immediate && Math.abs(i - step) === 1 });
        startIdle();
      },
      leave() {
        stopIdleFull();
        tl?.kill();
        tl = null;
        Object.assign(st, TARGETS[step]);
        apply();
      },
      setLang(next) {
        lang = next;
        setTexts();
        writeCaption(true);
        fit();
      },
      destroy() {
        stopIdle();
        tl?.kill();
        ro?.disconnect();
        root.replaceChildren();
      },
    };
  },
};
