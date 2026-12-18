// js/viz/pipeline.js
// Panel `pipeline` (brief section 3, "4 pipeline"), five reader steps.
//
// This shows that: SDA is four linked stages (understand the question, find
// the evidence, map cause and effect, choose and check) that turn a typed
// question into a checked list, and that a person can pause and edit at five
// checkpoints between them.
//
// Picture: input card -> four stations on one track -> output card. A pulse
// travels along the track; each station lights as the pulse reaches its edge
// and shows a small picture of what it produces. Earlier stations stay lit.
// Step 5 adds five pause marks (question split, papers, nodes, arrows, list).
//
// One progress value per object:
//   st.p  position of the pulse along the track, in station units
//         (0 = input card, 1..4 = stations, 5 = output card). The lit track,
//         the pulse, every station's lit/active state, every product picture
//         and the output card are all computed from st.p inside apply().
//   st.q  reveal of the five pause marks and their label (0..1).
//
// Layout: horizontal (deck), vertical (deck mount narrower than 600 px), or
// the compact phone column (flow mode, class pl--flow): a fixed-height box
// (brief 9b) with the track down the left edge, each station one row, the
// pause marks in the gaps and the "Illustration" tag in a bottom bar; the
// caption list `ol.viz-steps` is the mount's last child and the shell turns
// it into a swipe strip. HTML for every label, small inline SVG for glyphs;
// geometry of the track is measured from the laid-out nodes, so all
// arrangements share one apply().

const STEPS = 5;
const STRINGS = {
  en: {
    tag: 'Illustration',
    summary: 'Illustration: a typed health question goes in on the left and passes through four stages: understand the question, find the evidence, map cause and effect, choose and check. A checked list comes out on the right. A person can pause and edit at five checkpoints.',
    inEyebrow: 'You type',
    inTitle: 'A health question',
    inSub: '+ a database',
    outEyebrow: 'You get',
    outTitle: 'A checked list',
    stations: [
      { label: 'Question', prod: 'who · treatment · result' },
      { label: 'Evidence', prod: 'papers kept' },
      { label: 'Cause and effect', prod: 'nodes and arrows' },
      { label: 'Short list', prod: 'checked in the database' },
    ],
    pause: 'Pause and edit',
    marks: ['question', 'papers', 'nodes', 'arrows', 'list'],
    steps: [
      { title: 'Understand the question', text: 'Is it about cause and effect? Who is studied, which treatment, which result?' },
      { title: 'Find the evidence', text: 'Search PubMed two ways. Two reviewer agents screen every paper.' },
      { title: 'Map cause and effect', text: 'Pull the variables out of each study and link them into a cause-and-effect graph.' },
      { title: 'Choose and check', text: 'Take the shortest list that keeps the comparison fair, then check each item against the database\u2019s catalogue.' },
      { title: 'You stay in charge', text: 'Pause after any stage, edit the saved file, and carry on.' },
    ],
  },
  zh: {
    tag: '示意',
    summary: '示意图：左边输入一个健康问题，依次经过四个阶段：读懂问题、寻找证据、理清因果、选择并核对，右边得到一份核对过的清单。在五个检查点都可以暂停并修改。',
    inEyebrow: '你输入',
    inTitle: '一个健康问题',
    inSub: '+ 一个数据库',
    outEyebrow: '你得到',
    outTitle: '一份核对过的清单',
    stations: [
      { label: '读懂问题', prod: '谁 · 治疗 · 结果' },
      { label: '寻找证据', prod: '留下的论文' },
      { label: '理清因果', prod: '节点和箭头' },
      { label: '选择并核对', prod: '已对照数据库核对' },
    ],
    pause: '暂停并修改',
    marks: ['问题', '论文', '节点', '箭头', '清单'],
    steps: [
      { title: '读懂问题', text: '这是不是一个因果问题？研究谁，用什么治疗，看什么结果？' },
      { title: '寻找证据', text: '用两种方式检索 PubMed，两个审稿智能体筛选每一篇论文。' },
      { title: '理清因果', text: '从每项研究中提取变量，把它们连成一张因果关系图。' },
      { title: '选择并核对', text: '选出仍能保证公平比较的最短清单，再对照数据库目录逐项核对。' },
      { title: '你始终可以介入', text: '任何一个阶段之后都可以暂停，改好保存的文件，再继续。' },
    ],
  },
};

// Pulse target per step (station units) and pause-mark reveal
const TARGET = [{ p: 1, q: 0 }, { p: 2, q: 0 }, { p: 3, q: 0 }, { p: 5, q: 0 }, { p: 5, q: 1 }];
// Checkpoints: [stage after which it sits, fraction of the gap to the next node]
const MARKS = [[1, 0.5], [2, 0.5], [3, 0.22], [3, 0.78], [4, 0.5]];

const SVGNS = 'http://www.w3.org/2000/svg';
const svg = (inner, vb = '0 0 24 24', cls = '') =>
  `<svg class="${cls}" viewBox="${vb}" aria-hidden="true" focusable="false">${inner}</svg>`;

// Stage glyphs (brief section 4), 1.5 px line drawings on a 24 grid
const GLYPHS = [
  // 1 sentence card: rounded rectangle with two text lines
  svg('<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M7 10.5h10M7 14h6.5"/>'),
  // 2 papers: two offset rectangles
  svg('<path d="M8.5 5.5V3h11v14.5H16"/><rect x="4.5" y="6.5" width="11" height="14.5" rx="1"/><path d="M7.5 11h5M7.5 14.5h5"/>'),
  // 3 graph: three dots joined by two arrows
  svg('<circle cx="5" cy="17.5" r="2.2"/><circle cx="12" cy="6" r="2.2"/><circle cx="19" cy="17.5" r="2.2"/><path d="M6.3 15.4l4.2-7M13.5 8.1l4.2 7.1"/><path d="M8.3 8.6l2.3-.3.6 2.2M15.2 14.6l2.6.8.5-2.4"/>'),
  // 4 checklist: three rows with ticks
  svg('<path d="M3.5 6.2l1.4 1.4 2.6-2.8M3.5 12.2l1.4 1.4 2.6-2.8M3.5 18.2l1.4 1.4 2.6-2.8"/><path d="M10.5 6.5h10M10.5 12.5h10M10.5 18.5h7"/>'),
];

// What each station produces (small pictures under the label)
const PRODUCTS = [
  // 1: the sentence split into three parts
  svg('<rect class="pl__pk" x="1" y="9" width="20" height="12" rx="6"/><rect class="pl__pk" x="25" y="9" width="30" height="12" rx="6"/><rect class="pl__pk" x="59" y="9" width="20" height="12" rx="6"/>', '0 0 80 30', 'pl__prod-svg'),
  // 2: a field of papers, three kept
  svg(Array.from({ length: 14 }, (_, i) => {
    const x = 2 + (i % 7) * 11; const y = 3 + Math.floor(i / 7) * 13;
    const kept = i === 2 || i === 8 || i === 12;
    return `<rect class="${kept ? 'pl__pk pl__pk--ok' : 'pl__pf'}" x="${x}" y="${y}" width="7" height="10" rx="1"/>`;
  }).join(''), '0 0 80 30', 'pl__prod-svg'),
  // 3: a mini graph
  svg('<path class="pl__pl" d="M13 22L33 9M37 8L59 8M13 23L57 23M39 11L59 21"/><circle class="pl__pn" cx="10" cy="23" r="3.2"/><circle class="pl__pn" cx="35" cy="8" r="3.2"/><circle class="pl__pn" cx="62" cy="8" r="3.2"/><circle class="pl__pn" cx="62" cy="23" r="3.2"/>', '0 0 80 30', 'pl__prod-svg'),
  // 4: three ticked rows
  svg('<path class="pl__pt" d="M18 6l2 2 4-4.2M18 15l2 2 4-4.2M18 24l2 2 4-4.2"/><path class="pl__pf2" d="M29 6.5h32M29 15.5h32M29 24.5h22"/>', '0 0 80 30', 'pl__prod-svg'),
];

const TICK = svg('<path d="M2.5 8.2l3 3 6.2-6.6"/>', '0 0 14 14', 'pl__tick');
const PAUSE = '<span class="pl__mark-glyph" aria-hidden="true"><i></i><i></i></span>';

const clamp01 = (v) => Math.max(0, Math.min(1, v));

export default {
  init(root, ctx) {
    const gsap = ctx.gsap;
    const flow = ctx.mode === 'flow';
    const rm = ctx.reducedMotion;
    let lang = ctx.lang;
    let step = 0;
    let tl = null;
    let idle = null;
    let vertical = flow;

    /* ------------------------------ DOM ------------------------------ */
    root.setAttribute('role', 'group');
    root.classList.toggle('pl--flow', flow);
    const foot = flow
      ? ''
      : `<div class="pl__foot">
        <div class="pl__text"></div>
        <span class="tag tag--illustration" data-tag></span>
      </div>`;
    const flowBar = flow ? '<div class="pl__flowbar"><span class="tag tag--illustration" data-tag></span></div>' : '';
    root.innerHTML = `
      <div class="pl__stage">
        <div class="pl__fig">
          <div class="pl__track" aria-hidden="true">
            <span class="pl__base"></span><span class="pl__lit"></span>
            <span class="pl__dot"><span class="pl__dot-halo"></span></span>
          </div>
          <div class="pl__cols">
            <div class="pl__cardcol pl__cardcol--in">
              <div class="pl__card pl__card--in" data-anchor="0">
                <span class="pl__eyebrow" data-s="inEyebrow"></span>
                <span class="pl__card-title" data-s="inTitle"></span>
                <span class="pl__card-sub" data-s="inSub"></span>
              </div>
            </div>
            ${GLYPHS.map((g, k) => `
            <div class="pl__st" data-k="${k}">
              <div class="pl__node" data-anchor="${k + 1}">${g}<span class="pl__halo" aria-hidden="true"></span></div>
              <div class="pl__txt">
                <span class="pl__name"><span class="pl__num">${k + 1}</span><span class="pl__label"></span></span>
                <span class="pl__prod">${PRODUCTS[k]}<span class="pl__prod-label"></span></span>
              </div>
            </div>`).join('')}
            <div class="pl__cardcol pl__cardcol--out">
              <div class="pl__card pl__card--out" data-anchor="5">
                <span class="pl__eyebrow" data-s="outEyebrow"></span>
                <span class="pl__card-title" data-s="outTitle"></span>
                <span class="pl__rows">${[0, 1, 2].map((r) => `<span class="pl__row">${TICK}<span class="pl__bar pl__bar--${r}"></span></span>`).join('')}</span>
              </div>
            </div>
          </div>
          <div class="pl__marks">
            <div class="pl__bracket"><span class="pl__bracket-line"></span><span class="pl__bracket-label"><span class="pl__legend-glyph">${PAUSE}</span><span data-s="pause"></span></span></div>
            ${MARKS.map((_, j) => `<div class="pl__mark" data-j="${j}">${PAUSE}<span class="pl__mark-word"></span></div>`).join('')}
          </div>
          ${flowBar}
        </div>
      </div>
      ${foot}`;

    const stage = root.querySelector('.pl__stage');
    const fig = root.querySelector('.pl__fig');
    const textBox = root.querySelector('.pl__text');
    const base = root.querySelector('.pl__base');
    const lit = root.querySelector('.pl__lit');
    const dot = root.querySelector('.pl__dot');
    const stations = [...root.querySelectorAll('.pl__st')];
    const nodes = stations.map((s) => s.querySelector('.pl__node'));
    const halos = stations.map((s) => s.querySelector('.pl__halo'));
    // In flow mode .pl__prod is display: contents (picture and label sit in
    // different grid cells), so its reveal is written to both children
    const prods = stations.map((s) => {
      const p = s.querySelector('.pl__prod');
      return flow ? [...p.children] : [p];
    });
    const cardIn = root.querySelector('.pl__card--in');
    const cardOut = root.querySelector('.pl__card--out');
    const rows = [...root.querySelectorAll('.pl__row')];
    const marksBox = root.querySelector('.pl__marks');
    const bracket = root.querySelector('.pl__bracket');
    const marks = [...root.querySelectorAll('.pl__mark')];
    const anchorsEl = [cardIn, ...nodes, cardOut];

    /* --------------------------- geometry --------------------------- */
    // g.c[k]: centre of anchor k along the track axis; g.lo[k] / g.hi[k]:
    // its near and far edge; g.cross: the track's position across the axis.
    let g = null;
    const measure = () => {
      const fr = fig.getBoundingClientRect();
      if (!fr.width || !fr.height) { g = null; return; }
      const rects = anchorsEl.map((el) => el.getBoundingClientRect());
      const along = (r) => (vertical ? [r.top - fr.top, r.bottom - fr.top] : [r.left - fr.left, r.right - fr.left]);
      const c = []; const lo = []; const hi = [];
      rects.forEach((r) => { const [a, b] = along(r); lo.push(a); hi.push(b); c.push((a + b) / 2); });
      const nr = rects[1];
      const cross = vertical ? (nr.left + nr.width / 2 - fr.left) : (nr.top + nr.height / 2 - fr.top);
      g = { c, lo, hi, cross, w: fr.width, h: fr.height };

      // Track base, from input centre to output centre (hidden under the cards)
      const len = c[5] - c[0];
      const put = (el, a, l, thick) => {
        Object.assign(el.style, vertical
          ? { left: `${cross - thick / 2}px`, top: `${a}px`, width: `${thick}px`, height: `${l}px` }
          : { left: `${a}px`, top: `${cross - thick / 2}px`, width: `${l}px`, height: `${thick}px` });
      };
      put(base, c[0], len, 1);
      put(lit, c[0], len, 1.5);

      // Pause marks: on the track, in the gap after their stage
      marks.forEach((m, j) => {
        const [k, f] = MARKS[j];
        const pos = hi[k] + f * (lo[k + 1] - hi[k]);
        m.dataset.pos = pos;
        if (vertical) { m.style.left = `${cross}px`; m.style.top = `${pos}px`; }
        else { m.style.left = `${pos}px`; m.style.top = `${cross}px`; }
      });
      // The bracket spans the five marks (horizontal only)
      if (!vertical) {
        const a = Number(marks[0].dataset.pos); const b = Number(marks[4].dataset.pos);
        Object.assign(bracket.style, { left: `${a}px`, width: `${b - a}px`, top: `${cross}px` });
      } else {
        Object.assign(bracket.style, { left: '', width: '', top: '' });
      }
    };

    // Position along the track for a progress value p (station units)
    const posOf = (p) => {
      const k = Math.max(0, Math.min(4, Math.floor(p)));
      const f = Math.max(0, Math.min(1, p - k));
      return g.c[k] + f * (g.c[k + 1] - g.c[k]);
    };

    /* --------------------- one progress value, one object ---------------- */
    const st = { p: 0, q: 0 };
    let activeK = -1;
    const apply = () => {
      if (!g) return;
      const X = posOf(st.p);
      const len = g.c[5] - g.c[0];
      const frac = len > 0 ? clamp01((X - g.c[0]) / len) : 0;
      lit.style.transform = vertical ? `scaleY(${frac})` : `scaleX(${frac})`;
      dot.style.transform = vertical ? `translate(${g.cross}px, ${X}px)` : `translate(${X}px, ${g.cross}px)`;

      // A station lights when the pulse touches its edge; its product grows
      // in while the pulse travels to its centre
      const q = clamp01(st.q);
      const lastLit = nodes.reduce((acc, _, k) => (X >= g.lo[k + 1] - 0.5 ? k : acc), -1);
      const nextActive = q > 0.001 ? -1 : lastLit;
      stations.forEach((s, k) => {
        const on = k <= lastLit;
        s.classList.toggle('is-lit', on);
        s.classList.toggle('is-active', k === nextActive);
        const a = clamp01((X - g.lo[k + 1]) / Math.max(1, g.c[k + 1] - g.lo[k + 1]));
        prods[k].forEach((el) => {
          el.style.opacity = a;
          el.style.transform = `translateY(${(1 - a) * (flow ? 4 : 6)}px)`;
        });
      });
      if (nextActive !== activeK) { activeK = nextActive; restartIdle(); }

      // Output card: lit from its edge, rows tick in one after another
      const o = clamp01((X - g.lo[5]) / Math.max(1, g.c[5] - g.lo[5]));
      cardOut.classList.toggle('is-lit', o > 0.001);
      rows.forEach((r, j) => {
        const a = clamp01(o * 3 - j);
        const [tick, bar] = r.children;
        tick.style.opacity = a;
        tick.style.transform = `scale(${0.6 + 0.4 * a})`;
        bar.style.opacity = 0.45 + 0.55 * a;
      });

      // Pause marks: staggered from one value
      marks.forEach((m, j) => {
        const a = clamp01(q * 2.2 - j * 0.3);
        m.style.opacity = a;
        m.style.setProperty('--m', a);
      });
      bracket.style.opacity = clamp01(q * 2 - 0.2);
      marksBox.classList.toggle('is-on', q > 0.001);
      dot.style.opacity = q > 0.5 ? 0 : 1;
    };

    /* ------------------------------ text ------------------------------ */
    const capEl = (k, s, tag) => {
      const el = document.createElement(tag);
      el.className = 'viz-caption';
      el.innerHTML = '<span class="viz-caption__step"></span><span class="viz-caption__title"></span><span class="viz-caption__text"></span>';
      el.children[0].textContent = `${k + 1} / ${STEPS}`;
      el.children[1].textContent = s.steps[k].title;
      el.children[2].textContent = s.steps[k].text;
      return el;
    };
    // Flow mode: the caption list is built once per language (init and
    // setLang), never per step, so the shell's swipe strip is not rebuilt
    // while the reader swipes. It is always the mount's last child.
    let builtLang = null;
    const writeText = () => {
      const s = STRINGS[lang] || STRINGS.en;
      if (flow && builtLang === lang) return;
      root.setAttribute('aria-label', s.summary);
      root.querySelector('[data-tag]').textContent = s.tag;
      root.querySelectorAll('[data-s]').forEach((el) => { el.textContent = s[el.dataset.s]; });
      stations.forEach((st_, k) => {
        st_.querySelector('.pl__label').textContent = s.stations[k].label;
        st_.querySelector('.pl__prod-label').textContent = s.stations[k].prod;
      });
      marks.forEach((m, j) => { m.querySelector('.pl__mark-word').textContent = s.marks[j]; });
      if (flow) {
        builtLang = lang;
        const ol = document.createElement('ol');
        ol.className = 'viz-steps';
        s.steps.forEach((_, k) => ol.append(capEl(k, s, 'li')));
        root.querySelector(':scope > ol.viz-steps')?.remove();
        root.append(ol);
        return;
      }
      const cap = capEl(step, s, 'div');
      cap.setAttribute('aria-live', 'polite');
      textBox.replaceChildren(cap);
    };

    /* ------------------------------ fit ------------------------------ */
    // Scale the drawing with the mount (never below 1: text floors are set
    // at scale 1 in CSS), and pick the orientation.
    const fit = () => {
      const r = stage.getBoundingClientRect();
      if (!r.width) return;
      const v = flow || r.width < 600;
      if (v !== vertical) vertical = v;
      root.classList.toggle('pl--v', v && !flow);
      let s = 1;
      if (!vertical && r.height) s = Math.max(1, Math.min(1.75, r.height / 236, r.width / 880));
      // Vertical spread: on tall mounts the gaps and pictures grow further so
      // the drawing fills the height, not only the width
      const sv = vertical || !r.height ? 1 : Math.max(1, Math.min(1.7, r.height / (236 * s)));
      root.style.setProperty('--pl-s', s.toFixed(3));
      root.style.setProperty('--pl-v', sv.toFixed(3));
      measure();
      apply();
    };
    const ro = 'ResizeObserver' in window ? new ResizeObserver(() => fit()) : null;
    ro?.observe(stage);
    document.fonts?.ready?.then(() => fit());

    // Colour changes are CSS transitions; a jump switches them off for a frame
    let instantRaf = 0;
    const instant = () => {
      root.classList.add('pl--instant');
      cancelAnimationFrame(instantRaf);
      instantRaf = requestAnimationFrame(() => { instantRaf = requestAnimationFrame(() => root.classList.remove('pl--instant')); });
    };

    /* ----------------------------- render ----------------------------- */
    const render = (i, { animate = false, duration } = {}) => {
      step = i;
      writeText();
      tl?.kill();
      tl = null;
      const target = TARGET[i];
      gsap?.killTweensOf(fig);
      fig.style.opacity = 1;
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
        tl = gsap.fromTo(fig, { opacity: 0.25 }, { opacity: 1, duration: 0.35, ease: 'none' });
        return;
      }
      const dist = Math.abs(target.p - st.p);
      const dur = duration ?? (dist > 1.5 ? 1.2 : dist > 0.01 ? 1.0 : 0.9);
      tl = gsap.timeline();
      tl.to(st, { p: target.p, duration: dur, ease: 'power3.out', onUpdate: apply }, 0);
      if (target.q !== st.q) tl.to(st, { q: target.q, duration: 1.0, ease: 'power2.out', onUpdate: apply }, target.q > st.q ? (dist > 0.01 ? dur * 0.75 : 0.1) : 0);
    };

    /* ------------------------------ idle ------------------------------ */
    let idleOn = false;
    function restartIdle() {
      idle?.kill();
      idle = null;
      halos.forEach((h) => { h.style.opacity = 0; });
      if (!idleOn || !gsap || rm || flow || activeK < 0) return;
      idle = gsap.fromTo(halos[activeK], { opacity: 0, scale: 1 }, {
        opacity: 0.55, scale: 1.12, duration: 1.6, ease: 'sine.inOut', yoyo: true, repeat: -1, delay: 0.9,
      });
    }
    const startIdle = () => { idleOn = true; restartIdle(); };
    const stopIdle = () => { idleOn = false; restartIdle(); };

    writeText();
    fit();
    render(step);

    return {
      steps: STEPS,
      enter({ direction, step: s, immediate }) {
        stopIdle();
        fit();
        const fromStart = !immediate && direction > 0 && gsap && !rm && s === 0;
        if (fromStart) {
          Object.assign(st, { p: 0, q: 0 });
          apply();
          render(s, { animate: true, duration: 1.1 });
        } else {
          render(s, { animate: rm && !immediate });
        }
        startIdle();
      },
      goToStep(i, { immediate, animate } = {}) {
        // Flow: the swipe strip may report the card it already shows; let a
        // running transition to that step finish
        if (flow && i === step && !immediate) return;
        render(i, { animate: !immediate && animate !== false && Math.abs(i - step) === 1 });
        restartIdle();
      },
      leave() {
        stopIdle();
        tl?.progress(1);
        tl?.kill();
        tl = null;
        Object.assign(st, TARGET[step]);
        apply();
      },
      setLang(next) {
        lang = next;
        writeText();
        fit();
      },
      destroy() {
        stopIdle();
        tl?.kill();
        ro?.disconnect();
        cancelAnimationFrame(instantRaf);
        root.replaceChildren();
      },
    };
  },
};
