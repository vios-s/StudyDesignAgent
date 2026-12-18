// js/viz/confounder.js · panel `why` · 4 steps · Illustration
//
// This shows that: when comparing people who got a drug with people who did
// not, one patient detail (age, which affects both who gets the drug and who
// has a stroke) MUST be accounted for, and another (blood pressure after
// treatment, a step on the way from drug to stroke) must NOT be. So the list
// of details has to be chosen with a cause-and-effect picture.
//
// Contract (docs/skill/references/deck-and-viz-contract.md):
//   - one render(step, {animate}); every step is a complete state
//   - one progress value per object, all in `st`, drawn by apply()
//   - labels are SVG text sized from the rendered scale (never below 12 px)
//   - colours are tokens only (classes in css/viz/confounder.css)

const STRINGS = {
  en: {
    tag: 'Illustration',
    summary: 'Illustration: does a blood-pressure drug lower the risk of stroke? Age affects both who gets the drug and who has a stroke, so it must be accounted for. Blood pressure after treatment is part of how the drug works, so it must be left out. The right list is short: age in, blood pressure after treatment out.',
    drug: 'Drug',
    stroke: 'Stroke',
    age: 'Age',
    bp: 'Blood pressure after treatment',
    treatment: 'treatment',
    result: 'result',
    keep: 'Account for it',
    drop: 'Leave it out',
    confounder: 'confounder',
    mediator: 'mediator',
    msas: 'minimal sufficient adjustment set',
    treated: 'Got the drug',
    untreated: 'No drug',
    older: 'Older',
    younger: 'Younger',
    steps: [
      { title: 'A simple question', text: 'Does a blood-pressure drug lower the risk of stroke?' },
      { title: 'Age gets in the way', text: 'Older people are more likely to get the drug and more likely to have a stroke. Ignore age and the drug looks less protective than it is.' },
      { title: 'Not everything belongs', text: 'Blood pressure after treatment is part of how the drug works. Account for it and part of the effect disappears.' },
      { title: 'The right list is short', text: 'Enough to make the comparison fair, and nothing more. SDA builds this list for a real question.' },
    ],
  },
  zh: {
    tag: '示意',
    summary: '示意图：降压药能降低中风风险吗？年龄既影响谁会用药，也影响谁会中风，所以必须纳入考虑。治疗后的血压是药物起作用的中间环节，所以不能纳入。合适的清单很短：纳入年龄，不纳入治疗后的血压。',
    drug: '药物',
    stroke: '中风',
    age: '年龄',
    bp: '治疗后的血压',
    treatment: '治疗',
    result: '结果',
    keep: '纳入考虑',
    drop: '不要纳入',
    confounder: '混杂因素',
    mediator: '中介因素',
    msas: '最小充分校正集',
    treated: '用药的人',
    untreated: '没用药的人',
    older: '年长',
    younger: '年轻',
    steps: [
      { title: '一个简单的问题', text: '降压药能降低中风的风险吗？' },
      { title: '年龄在捣乱', text: '年纪大的人更可能用这种药，也更容易中风。不考虑年龄，药物的保护作用就会被低估。' },
      { title: '不是什么都该放进去', text: '治疗后的血压，正是药物起作用的中间环节。把它纳入考虑，药效就会被抹掉一部分。' },
      { title: '合适的清单很短', text: '足以让比较公平，多一项都不要。SDA 会为真实的研究问题列出这份清单。' },
    ],
  },
};
const STEPS = 4;

// Rendered sizes in CSS px (converted to viewBox units in layout())
const PX = { node: 16, state: 13.5, term: 12, cue: 13, q: 18 };
// Flow mode (phone box): node labels at the 14 px of the diagram vocabulary
const PXF = { node: 14, state: 13, term: 12, cue: 12.5, q: 16 };
const VBW0 = 560; // minimum viewBox width; wider mounts widen it

// Every animated object has one progress value. Targets per step:
const KEYS = ['q', 'qm', 'age', 'aAD', 'aAS', 'cue', 'ringA', 'bp', 'aDB', 'aBS', 'ringB', 'card'];
const ON = [
  ['q', 'qm'],
  ['q', 'qm', 'age', 'aAD', 'aAS', 'cue', 'ringA'],
  ['q', 'qm', 'age', 'aAD', 'aAS', 'ringA', 'bp', 'aDB', 'aBS', 'ringB'],
  ['q', 'qm', 'age', 'aAD', 'aAS', 'ringA', 'bp', 'aDB', 'aBS', 'ringB', 'card'],
];
const TARGET = (i) => Object.fromEntries(KEYS.map((k) => [k, ON[i].includes(k) ? 1 : 0]));
// Delay and duration when an object appears (disappearing: at once, 0.45 s)
const SHOW = {
  q: [0, 1.0], qm: [0.55, 0.6],
  age: [0, 0.7], aAD: [0.25, 0.9], aAS: [0.35, 0.9], cue: [0.55, 1.0], ringA: [0.9, 0.9],
  bp: [0.2, 0.7], aDB: [0.45, 0.9], aBS: [0.6, 0.9], ringB: [1.0, 0.9],
  card: [0.1, 0.9],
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
const rr = (x, y, w, h, r) => {
  // rounded rectangle, starting at top centre, clockwise
  r = Math.min(r, h / 2, w / 2);
  return `M${x + w / 2} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}`
    + `H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
};
const tickD = (x, y, s) => `M${x} ${y + s * 0.05}L${x + s * 0.36} ${y + s * 0.4}L${x + s} ${y - s * 0.38}`;
const crossD = (x, y, s) => { const h = s / 2; return `M${x} ${y - h}L${x + s} ${y + h}M${x + s} ${y - h}L${x} ${y + h}`; };
// Older/younger person mark: head and shoulders, centred on (x, y)
const personD = (x, y, s) => {
  const r = s * 0.24; const hy = y - s * 0.22; const by = y + s * 0.5; const w = s * 0.42;
  return `M${x - r} ${hy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`
    + `M${x - w} ${by}C${x - w} ${y + s * 0.08} ${x + w} ${y + s * 0.08} ${x + w} ${by}Z`;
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
    let u = 1; // viewBox units per rendered px
    let VBH = 540;
    let VBW = VBW0;
    const P = flow ? PXF : PX;

    root.setAttribute('role', 'group');
    // .cf__fig is display: contents in deck mode; in flow mode it is the
    // fixed-height figure box (same height at every step and language)
    root.innerHTML = `
      <div class="cf__fig">
        <div class="cf__top"><span class="tag tag--illustration" data-tag></span></div>
        <div class="cf__stage"></div>
      </div>
      <div class="cf__text"></div>`;
    const stage = root.querySelector('.cf__stage');
    const textBox = root.querySelector('.cf__text');

    const svg = svgEl('svg', { viewBox: `0 0 ${VBW} ${VBH}`, preserveAspectRatio: 'xMidYMid meet', 'aria-hidden': 'true', focusable: 'false' });
    stage.append(svg);
    const scene = svgEl('g', {}, svg);
    const gArrows = svgEl('g', {}, scene);
    const gNodes = svgEl('g', {}, scene);
    const gTop = svgEl('g', {}, scene);

    /* ----------------------------- objects ----------------------------- */
    const makeArrow = (cls) => ({
      line: svgEl('path', { class: `cf__arrow ${cls}` }, gArrows),
      head: svgEl('path', { class: `cf__arrow cf__head ${cls}` }, gArrows),
      x1: 0, y1: 0, x2: 0, y2: 0,
    });
    const makeNode = (cls = '') => {
      const g = svgEl('g', { class: 'cf__nodeg' }, gNodes);
      const rect = svgEl('rect', { class: `cf__pill ${cls}` }, g);
      const text = svgEl('text', { class: 'cf__node', 'text-anchor': 'middle', 'dominant-baseline': 'central' }, g);
      const term = svgEl('text', { class: 'cf__term', 'text-anchor': 'middle', 'dominant-baseline': 'central' }, g);
      return { g, rect, text, term, cx: 0, cy: 0, w: 0, h: 0 };
    };
    const makeState = (kind) => {
      const g = svgEl('g', { class: `cf__state cf__state--${kind}` }, gTop);
      const ring = svgEl('path', { class: 'cf__ring' }, g);
      const label = svgEl('g', {}, g);
      const icon = svgEl('path', { class: 'cf__icon' }, label);
      const text = svgEl('text', { class: 'cf__statetext', 'dominant-baseline': 'central' }, label);
      const term = svgEl('text', { class: 'cf__term', 'dominant-baseline': 'central' }, g);
      return { g, ring, label, icon, text, term, len: 1 };
    };

    const aQ = makeArrow('cf__arrow--accent');
    const aAD = makeArrow('');
    const aAS = makeArrow('');
    const aDB = makeArrow('');
    const aBS = makeArrow('');
    const drug = makeNode('cf__pill--key');
    const strokeN = makeNode('cf__pill--key');
    const age = makeNode();
    const bp = makeNode();

    // Question mark badge on the treatment -> result arrow
    const badge = svgEl('g', { class: 'cf__badge' }, gTop);
    const badgeC = svgEl('circle', { class: 'cf__badgec' }, badge);
    const badgeT = svgEl('text', { class: 'cf__q', 'text-anchor': 'middle', 'dominant-baseline': 'central' }, badge);
    badgeT.textContent = '?';

    const ringA = makeState('ok');
    const ringB = makeState('danger');

    // Step 2 cue: two groups of people, the treated group mostly older
    const cue = svgEl('g', { class: 'cf__cue' }, gTop);
    const cueT1 = svgEl('text', { class: 'cf__cuetext', 'text-anchor': 'middle', 'dominant-baseline': 'central' }, cue);
    const cueT2 = svgEl('text', { class: 'cf__cuetext', 'text-anchor': 'middle', 'dominant-baseline': 'central' }, cue);
    const OLD_T = [1, 1, 0, 1, 1, 1, 0, 1, 1, 1]; // schematic only: mostly older
    const OLD_U = [0, 1, 0, 0, 0, 0, 0, 1, 0, 0]; // mostly younger
    const people = [];
    [OLD_T, OLD_U].forEach((pat, gi) => pat.forEach((old, k) => {
      people.push({ el: svgEl('path', { class: `cf__person ${old ? 'cf__person--old' : 'cf__person--young'}` }, cue), gi, k });
    }));
    const legOld = svgEl('path', { class: 'cf__person cf__person--old' }, cue);
    const legYoung = svgEl('path', { class: 'cf__person cf__person--young' }, cue);
    const legT1 = svgEl('text', { class: 'cf__cuetext cf__cuetext--muted', 'dominant-baseline': 'central' }, cue);
    const legT2 = svgEl('text', { class: 'cf__cuetext cf__cuetext--muted', 'dominant-baseline': 'central' }, cue);

    // Step 4 list card
    const card = svgEl('g', { class: 'cf__card' }, gTop);
    const cardR = svgEl('rect', { class: 'cf__cardrect' }, card);
    const rowOk = svgEl('g', { class: 'cf__row cf__row--ok' }, card);
    const rowOkI = svgEl('path', { class: 'cf__icon' }, rowOk);
    const rowOkT = svgEl('text', { class: 'cf__rowtext', 'dominant-baseline': 'central' }, rowOk);
    const rowNo = svgEl('g', { class: 'cf__row cf__row--danger' }, card);
    const rowNoI = svgEl('path', { class: 'cf__icon' }, rowNo);
    const rowNoT = svgEl('text', { class: 'cf__rowtext', 'dominant-baseline': 'central' }, rowNo);
    const rowRule = svgEl('line', { class: 'cf__rule' }, card);
    const cardTerm = svgEl('text', { class: 'cf__term', 'text-anchor': 'middle', 'dominant-baseline': 'central' }, card);

    // Idle halo around the focal object of the step
    const halo = svgEl('path', { class: 'cf__halo' }, gTop);

    /* ------------------------------ text ------------------------------ */
    const S = () => STRINGS[lang] || STRINGS.en;
    const setTexts = () => {
      const s = S();
      root.setAttribute('aria-label', s.summary);
      root.querySelector('[data-tag]').textContent = s.tag;
      drug.text.textContent = s.drug; drug.term.textContent = s.treatment;
      strokeN.text.textContent = s.stroke; strokeN.term.textContent = s.result;
      age.text.textContent = s.age; age.term.textContent = '';
      bp.text.textContent = s.bp; bp.term.textContent = '';
      ringA.text.textContent = s.keep; ringA.term.textContent = s.confounder;
      ringB.text.textContent = s.drop; ringB.term.textContent = s.mediator;
      cueT1.textContent = s.treated; cueT2.textContent = s.untreated;
      legT1.textContent = s.older; legT2.textContent = s.younger;
      rowOkT.textContent = s.age; rowNoT.textContent = s.bp; cardTerm.textContent = s.msas;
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
    const placeNode = (n, cx, cy, fN, fT) => {
      const tw = measure(n.text, fN);
      n.w = tw + fN * 1.9; n.h = fN * 2.15; n.cx = cx; n.cy = cy;
      n.rect.setAttribute('x', cx - n.w / 2); n.rect.setAttribute('y', cy - n.h / 2);
      n.rect.setAttribute('width', n.w); n.rect.setAttribute('height', n.h);
      n.rect.setAttribute('rx', n.h / 2);
      n.text.setAttribute('x', cx); n.text.setAttribute('y', cy);
      measure(n.term, fT);
      n.term.setAttribute('x', cx); n.term.setAttribute('y', cy + n.h / 2 + fT * 1.05);
    };
    // Clip the line between two node centres to their pill outlines
    const link = (a, A, B, gapA, gapB) => {
      const dx = B.cx - A.cx; const dy = B.cy - A.cy;
      const tA = Math.min((A.w / 2 + gapA) / Math.abs(dx || 1e-6), (A.h / 2 + gapA) / Math.abs(dy || 1e-6));
      const tB = Math.min((B.w / 2 + gapB) / Math.abs(dx || 1e-6), (B.h / 2 + gapB) / Math.abs(dy || 1e-6));
      a.x1 = A.cx + dx * tA; a.y1 = A.cy + dy * tA;
      a.x2 = B.cx - dx * tB; a.y2 = B.cy - dy * tB;
    };
    const placeState = (st, n, fS, fT, where) => {
      const pad = 6 * u;
      const x = n.cx - n.w / 2 - pad; const y = n.cy - n.h / 2 - pad;
      const w = n.w + 2 * pad; const h = n.h + 2 * pad;
      st.ring.setAttribute('d', rr(x, y, w, h, h / 2));
      st.len = st.ring.getTotalLength() || 1;
      const tw = measure(st.text, fS);
      const is = fS * 0.8; // icon size
      let lx; let ly;
      if (where === 'right') { lx = x + w + 12 * u; ly = n.cy; } else { lx = n.cx - (is + fS * 0.45 + tw) / 2; ly = y + h + fS * 1.0; }
      st.icon.setAttribute('d', st === ringA ? tickD(lx, ly, is) : crossD(lx, ly, is * 0.8));
      st.text.setAttribute('x', lx + is + fS * 0.45); st.text.setAttribute('y', ly);
      measure(st.term, fT);
      if (where === 'right') {
        st.term.setAttribute('text-anchor', 'middle');
        st.term.setAttribute('x', n.cx); st.term.setAttribute('y', y + h + fT * 1.0);
      } else {
        st.term.setAttribute('text-anchor', 'middle');
        st.term.setAttribute('x', n.cx); st.term.setAttribute('y', ly + fS * 0.6 + fT * 0.95);
      }
      st.box = { x, y, w, h };
      return where === 'right' ? y + h + fT * 1.6 : ly + fS * 0.6 + fT * 1.6;
    };

    const geo = {};
    let ex = 0; // extra vertical room shared between the rows (deck)
    const layout = () => {
      const fN = P.node * u; const fS = P.state * u; const fT = P.term * u; const fC = P.cue * u;
      const hN = fN * 2.15;
      const ageY = 10 * u + hN / 2 + 6 * u + 4;
      placeNode(age, VBW / 2, ageY, fN, fT);
      if (flow) {
        // Narrow box: keep Age, its ring and the "Account for it" label inside
        const lw = 6 * u + 12 * u + fS * 0.8 + fS * 0.45 + measure(ringA.text, fS);
        const right = VBW / 2 + age.w / 2 + lw;
        if (right > VBW - 4 * u) placeNode(age, Math.max(age.w / 2 + 10 * u, VBW / 2 - (right - VBW + 4 * u)), ageY, fN, fT);
      }
      const dsY = ageY + (flow ? Math.max(96, hN * 3.4) : Math.max(128, hN * 4.4)) + ex * 1.2;
      // Drug and Stroke hug the sides; their x is set from their widths
      placeNode(drug, 0, dsY, fN, fT);
      placeNode(drug, Math.max(drug.w / 2, P.term * u * 3.0) + 6 * u, dsY, fN, fT);
      placeNode(strokeN, 0, dsY, fN, fT);
      placeNode(strokeN, VBW - Math.max(strokeN.w / 2, P.term * u * 2.0) - 6 * u, dsY, fN, fT);
      // Cue (step 2) sits in the slot that the mediator takes in step 3
      const termBottom = dsY + hN / 2 + fT * 1.7;
      const cueTop = termBottom + fC * 0.9 + ex * 0.5;
      const ps = Math.max(18, 15 * u); // person size
      const gap = ps * 1.25;
      const gx = [VBW * 0.3, VBW * 0.7];
      [cueT1, cueT2].forEach((t, i) => { measure(t, fC); t.setAttribute('x', gx[i]); t.setAttribute('y', cueTop); });
      const row1 = cueTop + fC * 0.8 + ps * 0.75;
      people.forEach((p) => {
        const col = p.k % 5; const row = Math.floor(p.k / 5);
        p.x = gx[p.gi] + (col - 2) * gap; p.y = row1 + row * ps * 1.3;
        p.el.setAttribute('d', personD(p.x, p.y, ps));
      });
      const legY = row1 + ps * 1.3 + ps * 0.9 + fC * 0.7;
      const wl1 = measure(legT1, fC); const wl2 = measure(legT2, fC);
      const legW = ps + 6 * u + wl1 + 24 * u + ps + 6 * u + wl2;
      let lx = VBW / 2 - legW / 2;
      legOld.setAttribute('d', personD(lx + ps / 2, legY, ps * 0.9)); lx += ps + 6 * u;
      legT1.setAttribute('x', lx); legT1.setAttribute('y', legY); lx += wl1 + 24 * u;
      legYoung.setAttribute('d', personD(lx + ps / 2, legY, ps * 0.9)); lx += ps + 6 * u;
      legT2.setAttribute('x', lx); legT2.setAttribute('y', legY);
      const cueBottom = legY + fC;

      const bpY = Math.max(dsY + hN * 2.6 + ex, cueTop + (cueBottom - cueTop) * 0.45);
      placeNode(bp, VBW / 2, bpY, fN, fT);

      link(aQ, drug, strokeN, 6 * u, 9 * u);
      // Leave room for the term labels under Age, Drug and Stroke
      const under = 6 * u + fT * 2.1;
      link(aAD, age, drug, under, 9 * u);
      link(aAS, age, strokeN, under, 9 * u);
      link(aDB, drug, bp, fT * 1.9, 13 * u);
      link(aBS, bp, strokeN, 13 * u, fT * 1.9);
      [aQ, aAD, aAS, aDB, aBS].forEach((a) => { a.hl = 8 * u; });

      // Badge in the middle of the treatment -> result arrow
      const br = fN * 0.95;
      badgeC.setAttribute('cx', VBW / 2); badgeC.setAttribute('cy', dsY); badgeC.setAttribute('r', br);
      badgeT.setAttribute('x', VBW / 2); badgeT.setAttribute('y', dsY + 0.5 * u); badgeT.setAttribute('font-size', P.q * u);
      geo.badge = { x: VBW / 2 - br, y: dsY - br, w: 2 * br, h: 2 * br };
      geo.dsY = dsY;

      placeState(ringA, age, fS, fT, 'right');
      const bpBottom = placeState(ringB, bp, fS, fT, 'below');

      // Card: two rows, the technical term beneath
      const rowH = fN * 2.0; const padX = fN * 1.0; const is = fS * 0.8;
      const w1 = measure(rowOkT, fN); const w2 = measure(rowNoT, fN);
      const cw = Math.min(VBW - 8, Math.max(w1, w2) + is + fN * 0.7 + padX * 2 + 10 * u);
      const ct = bpBottom + fN * 0.6 + ex * 0.8;
      const cx = VBW / 2 - cw / 2;
      const ch = rowH * 2;
      cardR.setAttribute('x', cx); cardR.setAttribute('y', ct); cardR.setAttribute('width', cw); cardR.setAttribute('height', ch);
      cardR.setAttribute('rx', 6 * u);
      const tx = cx + padX + is + fN * 0.7;
      rowOkI.setAttribute('d', tickD(cx + padX, ct + rowH / 2, is));
      rowOkT.setAttribute('x', tx); rowOkT.setAttribute('y', ct + rowH / 2);
      rowNoI.setAttribute('d', crossD(cx + padX + is * 0.1, ct + rowH * 1.5, is * 0.8));
      rowNoT.setAttribute('x', tx); rowNoT.setAttribute('y', ct + rowH * 1.5);
      rowRule.setAttribute('x1', cx + padX * 0.6); rowRule.setAttribute('x2', cx + cw - padX * 0.6);
      rowRule.setAttribute('y1', ct + rowH); rowRule.setAttribute('y2', ct + rowH);
      measure(cardTerm, fT);
      cardTerm.setAttribute('x', VBW / 2); cardTerm.setAttribute('y', ct + ch + fT * 1.2);
      geo.card = { x: cx, y: ct, w: cw, h: ch };

      VBH = Math.ceil(ct + ch + fT * 2.2);
      svg.setAttribute('viewBox', `0 0 ${VBW} ${VBH}`);
      svg.style.setProperty('--cf-sw', `${1.5 * u}px`);
      svg.style.setProperty('--cf-sw2', `${2 * u}px`);
    };

    const fit = () => {
      const r = stage.getBoundingClientRect();
      if (!r.width || !r.height) return;
      if (flow) {
        // Phone box (CSS fixes its height): one viewBox unit = one CSS px,
        // spare height opens the rows up; never scaled up past 1
        VBW = r.width; u = 1; ex = 0;
        layout();
        // spare height opens the rows up; a short box closes them a little
        if (Math.abs(VBH - r.height) > 2) { ex = Math.max(-16, Math.min((r.height - VBH) / 3.1, 60)); layout(); }
        apply();
        placeHalo();
        return;
      }
      // Larger mounts get slightly larger type (1 at 536 px wide, up to 1.2)
      const grow = flow ? 1 : Math.max(1, Math.min(1.2, r.width / 536));
      VBW = VBW0;
      for (let k = 0; k < 6; k += 1) {
        const scale = flow ? r.width / VBW : Math.min(r.width / VBW, r.height / VBH);
        const h0 = VBH; const w0 = VBW;
        u = Math.min(1.6, 1 / scale) * grow;
        ex = 0;
        layout();
        if (!flow) {
          const hav = VBW * r.height / r.width;
          if (hav > VBH + 2) { ex = Math.min((hav - VBH) / 3.1, 140); layout(); }
          // A wide, short mount: widen the drawing instead of leaving side margins
          VBW = Math.min(720, Math.max(VBW0, VBH * r.width / r.height));
          if (VBW !== w0) layout();
        }
        if (Math.abs(VBH - h0) < 1 && Math.abs(VBW - w0) < 1) break;
      }
      // Guarantee the text floor at the final scale (the loop may stop one
      // relayout short): grow the units until 1 px of type is >= 1 px
      for (let k = 0; k < 3; k += 1) {
        const sc = flow ? r.width / VBW : Math.min(r.width / VBW, r.height / VBH);
        if (sc * u >= 0.999) break;
        u = 1.002 / sc;
        layout();
      }
      apply();
      placeHalo();
    };

    /* --------------------- one progress value, one object -------------- */
    const st = Object.fromEntries(KEYS.map((k) => [k, 0]));
    const drawArrow = (a, p) => {
      p = clamp01(p);
      const x = a.x1 + (a.x2 - a.x1) * p; const y = a.y1 + (a.y2 - a.y1) * p;
      a.line.setAttribute('d', `M${a.x1} ${a.y1}L${x} ${y}`);
      const ang = Math.atan2(a.y2 - a.y1, a.x2 - a.x1);
      const hl = a.hl || 8; const sp = 0.5;
      a.head.setAttribute('d', `M${x - hl * Math.cos(ang - sp)} ${y - hl * Math.sin(ang - sp)}L${x} ${y}L${x - hl * Math.cos(ang + sp)} ${y - hl * Math.sin(ang + sp)}`);
      const vis = p > 0.002 ? 1 : 0;
      a.line.style.opacity = vis;
      a.head.style.opacity = p > 0.04 ? 1 : 0;
    };
    const drawState = (s, p) => {
      p = clamp01(p);
      s.ring.style.strokeDasharray = `${p * s.len} ${s.len * 2}`;
      s.ring.style.opacity = p > 0.002 ? 1 : 0;
      const l = ramp(p, 0.45, 0.95);
      s.label.style.opacity = l;
      s.term.style.opacity = l;
    };
    const apply = () => {
      // Step 1 holds only the question: centred, and it rises as Age arrives
      // (driven by the same value as the Age node)
      scene.setAttribute('transform', `translate(0 ${(VBH / 2 - (geo.dsY || 0)) * 0.55 * (1 - clamp01(st.age))})`);
      drawArrow(aQ, st.q);
      badge.style.opacity = clamp01(st.qm);
      badge.setAttribute('transform', `translate(0 ${(1 - clamp01(st.qm)) * 6 * u})`);
      [[age, st.age], [bp, st.bp]].forEach(([n, v]) => {
        v = clamp01(v);
        n.g.style.opacity = v;
        n.g.setAttribute('transform', `translate(0 ${(1 - v) * -10 * u})`);
      });
      drawArrow(aAD, st.aAD); drawArrow(aAS, st.aAS);
      drawArrow(aDB, st.aDB); drawArrow(aBS, st.aBS);
      drawState(ringA, st.ringA); drawState(ringB, st.ringB);
      const c = clamp01(st.cue);
      cue.style.opacity = c > 0.001 ? 1 : 0;
      [cueT1, cueT2, legOld, legYoung, legT1, legT2].forEach((el) => { el.style.opacity = ramp(c, 0, 0.5); });
      people.forEach((p) => { p.el.style.opacity = ramp(c, 0.05 + (p.gi * 10 + p.k) * 0.02, 0.45 + (p.gi * 10 + p.k) * 0.02); });
      const k = clamp01(st.card);
      card.style.opacity = k;
      card.setAttribute('transform', `translate(0 ${(1 - k) * 14 * u})`);
    };

    /* ------------------------------ idle ------------------------------ */
    const placeHalo = () => {
      const pad = 7 * u;
      let b; let cls;
      if (step === 0) { b = geo.badge; cls = 'accent'; } else if (step === 1) { b = ringA.box; cls = 'ok'; } else if (step === 2) { b = ringB.box; cls = 'danger'; } else { b = geo.card; cls = 'neutral'; }
      if (!b) return;
      const r = step === 3 ? 6 * u + pad : (b.h + 2 * pad) / 2;
      halo.setAttribute('d', rr(b.x - pad, b.y - pad, b.w + 2 * pad, b.h + 2 * pad, r));
      halo.setAttribute('class', `cf__halo cf__halo--${cls}`);
    };
    const stopIdle = () => { idle?.kill(); idle = null; halo.style.opacity = 0; };
    const startIdle = () => {
      stopIdle();
      if (!gsap || rm || flow) return;
      placeHalo();
      idle = gsap.fromTo(halo, { opacity: 0 }, { opacity: 0.55, duration: 1.6, ease: 'sine.inOut', yoyo: true, repeat: -1, delay: 1.4 });
    };

    /* ----------------------------- render ------------------------------ */
    const render = (i, { animate = false } = {}) => {
      const prev = step;
      step = i;
      writeCaption();
      tl?.kill();
      tl = null;
      const target = TARGET(i);
      if (gsap) gsap.set(scene, { opacity: 1 }); else scene.style.opacity = 1;
      if (!gsap || !animate) { Object.assign(st, target); apply(); return; }
      if (rm) {
        Object.assign(st, target);
        apply();
        tl = gsap.fromTo(scene, { opacity: 0.25 }, { opacity: 1, duration: 0.35, ease: 'none' });
        return;
      }
      tl = gsap.timeline({ onUpdate: apply });
      // Going back: hiding first, then nothing new appears. Forwards:
      // what leaves goes at once, what arrives follows its schedule.
      const back = i < prev;
      KEYS.forEach((k) => {
        const to = target[k];
        if (Math.abs(st[k] - to) < 1e-4) return;
        if (to > st[k]) {
          const [d, dur] = SHOW[k];
          tl.to(st, { [k]: to, duration: dur, ease: 'power3.out' }, back ? 0.1 : d);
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
        stopIdle();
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
        stopIdle();
        render(i, { animate: !immediate && Math.abs(i - step) === 1 });
        startIdle();
      },
      leave() {
        stopIdle();
        tl?.progress(1);
        tl?.kill();
        tl = null;
        Object.assign(st, TARGET(step));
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
