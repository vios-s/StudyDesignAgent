// js/viz/variables.js
// Walkthrough 3 of 5: hundreds of overlapping variable mentions pulled from
// the included studies are merged into a few dozen clear, traceable nodes.
//
// This shows that: SDA turns 355 variable mentions from 18 studies into 165
// distinct variables and then 48 nodes, and each node keeps a definition,
// the variables merged into it and the studies it came from.
//
// One progress value drives the whole scene: `st.p` runs 0..4 (step i is
// p = i + 1). The counter, every chip, the node cards, the merge close-up
// and the node card are all computed from p in apply(), so the number and
// the field can never disagree. Every count comes from js/data/sda.js.
import data from '../data/sda.js';

const W = data.walkthrough;
const V = W.variables;
const N_RAW = V.raw;
const N_DEDUP = V.deduplicated;
const N_NODES = V.dag_nodes;
const N_STUDIES = W.funnel.fulltext_included;
const STEPS = 4;

// Real nodes chosen in code, not by hand
const byChildren = (a, b) => (b.children?.length || 0) - (a.children?.length || 0);
const MERGE_NODE = [...V.example_nodes].filter((n) => (n.children?.length || 0) >= 2).sort(byChildren)[0]
  || [...V.example_nodes].sort(byChildren)[0];
const CARD_NODE = [...V.example_nodes].filter((n) => n.in_final_set && n.definition && n.children?.length).sort(byChildren)[0]
  || [...V.example_nodes].filter((n) => n.definition && n.children?.length).sort(byChildren)[0]
  || V.example_nodes[0];
const DAG_NAMES = (W.dag?.nodes || []).map((n) => n.name);
const nodeIndex = (name) => { const k = DAG_NAMES.indexOf(name); return k >= 0 && k < N_NODES ? k : 0; };
const MERGE_K = nodeIndex(MERGE_NODE.name);
const CARD_K = nodeIndex(CARD_NODE.name) === MERGE_K ? (MERGE_K + 1) % N_NODES : nodeIndex(CARD_NODE.name);

const trimText = (s, max = 140) => {
  const t = String(s || '').replace(/[\u2026.]+$/, '').trim();
  if (t.length <= max) return String(s || '');
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > 60 ? cut.slice(0, sp) : cut).replace(/[,;:\s]+$/, '')}\u2026`;
};
const fmt = (n, lang) => Math.round(n).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-GB');

const ROLE = { exposure: { en: 'Treatment', zh: '治疗（暴露因素）' }, outcome: { en: 'Result', zh: '我们关心的结果' } };

const STRINGS = {
  en: {
    summary: `From ${N_STUDIES} studies SDA pulled ${N_RAW} variable mentions, merged those with the same meaning into ${N_DEDUP} distinct variables, and grouped related ones under ${N_NODES} nodes. Each node keeps a definition, the variables merged into it and the studies it was found in.`,
    units: ['variable mentions', 'distinct variables', 'nodes'],
    studies: `${N_STUDIES} studies`,
    mergeHead: (n) => `${n} variables, one node`,
    final: 'On the final list',
    defLabel: 'Definition',
    merged: 'Merged from',
    found: (n) => `Found in ${n} ${n === 1 ? 'study' : 'studies'}`,
    steps: [
      { title: 'Pull out every variable', text: `From each of the ${N_STUDIES} studies, with where in the paper it was found.` },
      { title: 'Merge the duplicates', text: 'Same meaning, one name.' },
      { title: 'Group related ones', text: 'Related variables sit under one broader node.' },
      { title: 'Each node keeps its sources', text: 'A short definition, the variables merged into it, and the studies it came from.' },
    ],
  },
  zh: {
    summary: `SDA 从 ${N_STUDIES} 项研究中提取出 ${N_RAW} 处变量提及，把含义相同的合并成 ${N_DEDUP} 个变量，再把相关的归入 ${N_NODES} 个节点。每个节点都保留定义、合并进来的变量和出处研究。`,
    units: ['处变量提及', '个不重复的变量', '个节点'],
    studies: `${N_STUDIES} 项研究`,
    mergeHead: (n) => `${n} 个变量，归成 1 个节点`,
    final: '在最终清单上',
    defLabel: '定义（原文）',
    merged: '合并自',
    found: (n) => `见于 ${n} 项研究`,
    steps: [
      { title: '逐篇提取变量', text: `从 ${N_STUDIES} 项研究中逐篇提取，并记下它在论文中的出处。` },
      { title: '合并重复项', text: '含义相同，只留一个名字。' },
      { title: '把相关的归组', text: '相关的变量，归入一个更概括的节点。' },
      { title: '每个节点都保留出处', text: '简短的定义、合并进来的变量，以及它来自哪些研究。' },
    ],
  },
};

const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS(NS, tag);
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  return el;
};
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => { const x = clamp(t); return x * x * (3 - 2 * x); };
const easeOut = (t) => 1 - (1 - clamp(t)) ** 3;

// Deterministic chip → distinct variable → node mapping (proportional;
// the published files give the counts, not a chip-level map)
const SLOT = Array.from({ length: N_RAW }, (_, i) => Math.floor((i * N_DEDUP) / N_RAW));
const NODE_OF_SLOT = Array.from({ length: N_DEDUP }, (_, j) => Math.floor((j * N_NODES) / N_DEDUP));
const PAPER = Array.from({ length: N_RAW }, (_, i) => i % N_STUDIES);

export default {
  init(root, ctx) {
    const gsap = ctx.gsap;
    const flow = ctx.mode === 'flow';
    const rm = ctx.reducedMotion;
    let lang = ctx.lang === 'zh' ? 'zh' : 'en';
    let step = 0;
    let tl = null;
    const st = { p: 1 };

    /* ------------------------------ DOM ------------------------------ */
    // Flow mode (phones): the stage sits in one box of a fixed height (css),
    // the caption list follows it and is the last child.
    root.setAttribute('role', 'group');
    const stageHTML = `
      <div class="var__stage">
        <svg class="var__svg" aria-hidden="true" focusable="false"></svg>
        <div class="var__count"><span class="var__num"></span><span class="var__unit"></span></div>
        <div class="var__papers-label"></div>
        <div class="var__panel var__callout">
          <div class="var__callout-head"></div>
          <ul class="var__children"></ul>
          <div class="var__target"><span class="var__role"></span><span class="var__target-name"></span></div>
        </div>
        <div class="var__panel var__card">
          <div class="var__card-top"><span class="var__final" data-final-wrap><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.3 5 8.6 9.5 3.6"/></svg><span data-final></span></span><span class="var__card-found"></span></div>
          <div class="var__card-name"></div>
          <div class="var__card-label" data-def-label></div>
          <p class="var__card-def" lang="en"></p>
          <div class="var__card-merged"><span class="var__card-label" data-merged-label></span><ul class="var__card-children"></ul></div>
        </div>
      </div>`;
    root.innerHTML = flow
      ? `<div class="var__fig">${stageHTML}</div><div class="var__text"></div>`
      : `${stageHTML}<div class="var__text"></div>`;
    const stage = root.querySelector('.var__stage');
    const svg = root.querySelector('.var__svg');
    const numEl = root.querySelector('.var__num');
    const unitEl = root.querySelector('.var__unit');
    const countEl = root.querySelector('.var__count');
    const papersLabel = root.querySelector('.var__papers-label');
    const callout = root.querySelector('.var__callout');
    const calloutHead = root.querySelector('.var__callout-head');
    const childList = root.querySelector('.var__children');
    const target = root.querySelector('.var__target');
    const card = root.querySelector('.var__card');
    const textBox = root.querySelector('.var__text');

    const scene = svgEl('g');
    const gPapers = svgEl('g', { class: 'var__papers' });
    const gCards = svgEl('g', { class: 'var__cards' });
    const gChips = svgEl('g', { class: 'var__chips' });
    const gLines = svgEl('g', { class: 'var__lines' });
    const leader = svgEl('path', { class: 'var__leader' });
    scene.append(gPapers, gCards, gChips, gLines, leader);
    svg.append(scene);

    const papers = Array.from({ length: N_STUDIES }, () => {
      const p = svgEl('path', { class: 'var__paper' });
      gPapers.append(p);
      return p;
    });
    const cards = Array.from({ length: N_NODES }, (_, k) => {
      const r = svgEl('rect', { class: 'var__node', rx: 3 });
      const t = svgEl('title');
      t.textContent = DAG_NAMES[k] || '';
      r.append(t);
      gCards.append(r);
      return r;
    });
    cards[MERGE_K].classList.add('is-merge');
    cards[CARD_K].classList.add('is-card');
    const chips = Array.from({ length: N_RAW }, (_, i) => {
      const c = svgEl('rect', { class: 'var__chip' });
      if (NODE_OF_SLOT[SLOT[i]] === MERGE_K) c.classList.add('is-merge');
      gChips.append(c);
      return c;
    });

    /* ----------------------------- layout ----------------------------- */
    // Pixel geometry (the SVG viewBox equals the stage size, so 1 unit = 1px)
    let G = null;
    let lines = [];
    const gridIn = (n, x, y, w, h) => {
      const cols = Math.max(1, Math.round(Math.sqrt((n * w) / h)));
      const rows = Math.ceil(n / cols);
      const cell = Math.min(w / cols, h / rows);
      const ox = x + (w - cell * cols) / 2;
      const oy = y + (h - cell * rows) / 2;
      return { cell, pos: Array.from({ length: n }, (_, k) => ({ x: ox + cell * ((k % cols) + 0.5), y: oy + cell * (Math.floor(k / cols) + 0.5) })) };
    };

    const layout = () => {
      const r = stage.getBoundingClientRect();
      const w = Math.round(r.width);
      const h = Math.round(r.height);
      if (!w || !h) return false;
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      svg.setAttribute('width', w);
      svg.setAttribute('height', h);

      // Header: counter on the left, the studies on the right
      const hdrH = countEl.offsetHeight || 64;
      const docW = 10;
      const docH = 13;
      const gap = 6;
      const room = w - countEl.offsetWidth - 24;
      const perRow = room >= N_STUDIES * (docW + gap) ? N_STUDIES : Math.ceil(N_STUDIES / 2);
      const prow = Math.ceil(N_STUDIES / perRow);
      const pw = perRow * (docW + gap) - gap;
      const labelH = papersLabel.offsetHeight || 16;
      const py0 = labelH + 8;
      const paperPos = papers.map((el, k) => {
        const x = w - pw + (k % perRow) * (docW + gap);
        const y = py0 + Math.floor(k / perRow) * (docH + 6);
        el.setAttribute('d', `M${x + 0.5} ${y + 0.5}h${docW - 4}l3 3v${docH - 4}h${-(docW - 1)}z M${x + docW - 3.5} ${y + 0.5}v3h3`);
        return { x: x + docW / 2, y: y + docH / 2 };
      });
      const top = Math.max(hdrH, py0 + prow * (docH + 6)) + 18;

      // Lower panel (merge close-up or node card): the taller of the two
      callout.style.width = card.style.width = `${w}px`;
      const side = w >= 440;
      callout.classList.toggle('is-side', side);
      const panelH = Math.max(callout.offsetHeight, card.offsetHeight);
      callout.style.top = card.style.top = `${h - panelH}px`;

      // Steps 1 and 2 use the whole field; steps 3 and 4 the band above the panel
      const field = { x: 0, y: top, w, h: h - top };
      const g1 = gridIn(N_RAW, field.x, field.y, field.w, field.h);
      const g2 = gridIn(N_DEDUP, field.x, field.y, field.w, field.h * 0.82);
      const chip = Math.max(3, Math.min(7, g1.cell * 0.5));
      const bandH = Math.max(60, h - panelH - 22 - top);
      const cols = w >= 480 ? 12 : 8;
      const rows = Math.ceil(N_NODES / cols);
      const cg = 6;
      const cw = (w - cg * (cols - 1)) / cols;
      const ch = Math.max(8, Math.min(20, (bandH - cg * (rows - 1)) / rows));
      const cy0 = top + (bandH - (ch * rows + cg * (rows - 1))) / 2;
      const cardPos = cards.map((el, k) => {
        const x = (k % cols) * (cw + cg);
        const y = cy0 + Math.floor(k / cols) * (ch + cg);
        el.setAttribute('x', x + 0.5); el.setAttribute('y', y + 0.5);
        el.setAttribute('width', Math.max(1, cw - 1)); el.setAttribute('height', Math.max(1, ch - 1));
        return { x: x + cw / 2, y: y + ch / 2, bx: x, by: y, bw: cw, bh: ch };
      });
      chips.forEach((c) => { c.setAttribute('width', chip); c.setAttribute('height', chip); c.setAttribute('rx', Math.min(2, chip / 3)); });
      G = { w, h, chip, paperPos, p1: g1.pos, p2: g2.pos, cardPos, panelTop: h - panelH };

      // Merge close-up: one curve from each child chip to the node it joins
      gLines.replaceChildren();
      const sr = stage.getBoundingClientRect();
      const tr = target.getBoundingClientRect();
      lines = [...childList.children].map((li) => {
        const b = li.getBoundingClientRect();
        let d;
        if (side) {
          // children in a column on the left, the node on the right
          const x1 = b.right - sr.left + 2;
          const y1 = b.top + b.height / 2 - sr.top;
          const x2 = tr.left - sr.left - 2;
          const y2 = tr.top + tr.height / 2 - sr.top;
          const mx = (x1 + x2) / 2;
          d = `M${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
        } else {
          const x1 = b.left + b.width / 2 - sr.left;
          const y1 = b.bottom - sr.top + 2;
          const tx = tr.left + tr.width / 2 - sr.left;
          const ty = tr.top - sr.top - 2;
          d = `M${x1} ${y1} C ${x1} ${(y1 + ty) / 2}, ${tx} ${(y1 + ty) / 2}, ${tx} ${ty}`;
        }
        const path = svgEl('path', { class: 'var__merge-line', d });
        gLines.append(path);
        return { path, len: path.getTotalLength() };
      });
      return true;
    };

    /* --------------------- one progress value, one scene ---------------- */
    const leaderFor = (k) => {
      const c = G.cardPos[k];
      const y2 = G.panelTop - 2;
      return `M${c.x} ${c.by + c.bh + 1} V ${y2}`;
    };
    const apply = () => {
      if (!G) return;
      const p = clamp(st.p, 0, STEPS);
      // Counter: one value from p
      let n;
      if (p <= 1) n = clamp(Math.floor((N_RAW * (2.5 * p - 0.5)) / 1.5) + 1, 0, N_RAW);
      else if (p <= 2) n = lerp(N_RAW, N_DEDUP, p - 1);
      else if (p <= 3) n = lerp(N_DEDUP, N_NODES, p - 2);
      else n = N_NODES;
      numEl.textContent = fmt(n, lang);
      const s = STRINGS[lang];
      unitEl.textContent = s.units[p < 1.5 ? 0 : p < 2.5 ? 1 : 2];

      // Chips
      const half = G.chip / 2;
      for (let i = 0; i < N_RAW; i += 1) {
        const j = SLOT[i];
        const k = NODE_OF_SLOT[j];
        let x; let y; let o;
        if (p <= 1) {
          const t = clamp(p * 2.5 - (1.5 * i) / N_RAW);
          const e = easeOut(t);
          const a = G.paperPos[PAPER[i]];
          x = lerp(a.x, G.p1[i].x, e); y = lerp(a.y, G.p1[i].y, e);
          o = clamp(t * 5);
        } else if (p <= 2) {
          const t = smooth((p - 1) * 1.4 - (0.4 * j) / N_DEDUP);
          x = lerp(G.p1[i].x, G.p2[j].x, t); y = lerp(G.p1[i].y, G.p2[j].y, t);
          o = 1;
        } else {
          const t = smooth((p - 2) * 1.3 - (0.3 * k) / N_NODES);
          const c = G.cardPos[k];
          x = lerp(G.p2[j].x, c.x, t); y = lerp(G.p2[j].y, c.y, t);
          o = 1 - smooth((t - 0.55) / 0.45);
        }
        const el = chips[i];
        el.setAttribute('x', (x - half).toFixed(1));
        el.setAttribute('y', (y - half).toFixed(1));
        el.style.opacity = o.toFixed(3);
      }
      // Node cards and the close-up
      const cardsO = smooth((p - 2.45) / 0.55);
      gCards.style.opacity = cardsO;
      const q = clamp(p - 2); // 0..1 inside step 3
      const out = clamp(p - 3); // 0..1 between step 3 and 4
      const calloutO = smooth((q - 0.35) / 0.4) * (1 - smooth(out / 0.5));
      callout.style.opacity = calloutO;
      callout.style.visibility = calloutO > 0.001 ? 'visible' : 'hidden';
      [...childList.children].forEach((li, k, all) => {
        // the separate names first, then each joins the one node
        li.style.opacity = 1;
        li.classList.toggle('is-joined', q > 0.85);
        const line = lines[k];
        if (line) {
          const d = smooth((q - 0.55 - (0.15 * k) / Math.max(1, all.length)) / 0.3);
          line.path.setAttribute('stroke-dasharray', `${(d * line.len).toFixed(1)} ${line.len + 2}`);
          line.path.style.opacity = calloutO;
        }
      });
      target.style.opacity = smooth((q - 0.75) / 0.25);
      const cardO = smooth((out - 0.35) / 0.65);
      card.style.opacity = cardO;
      card.style.visibility = cardO > 0.001 ? 'visible' : 'hidden';
      card.style.transform = `translateY(${((1 - cardO) * 10).toFixed(1)}px)`;
      // Leader from the highlighted card to the panel below
      const lk = p >= 3.5 ? CARD_K : MERGE_K;
      leader.setAttribute('d', leaderFor(lk));
      leader.classList.toggle('is-card', lk === CARD_K);
      leader.style.opacity = p >= 3.5 ? cardO : Math.min(calloutO, cardsO);
      // Highlight one card per step
      cards[MERGE_K].classList.toggle('is-on', p > 2.5 && p < 3.5);
      cards[CARD_K].classList.toggle('is-on', p >= 3.5);
      gPapers.classList.toggle('is-quiet', p > 1.5);
      gChips.classList.toggle('is-focus', p > 2.02 && p < 3.5);
    };

    /* ------------------------------ text ------------------------------ */
    const writeStatic = () => {
      const s = STRINGS[lang];
      root.setAttribute('aria-label', s.summary);
      papersLabel.textContent = s.studies;
      calloutHead.textContent = s.mergeHead(MERGE_NODE.children.length);
      childList.replaceChildren(...MERGE_NODE.children.slice(0, 4).map((c) => {
        const li = document.createElement('li');
        li.lang = 'en';
        li.textContent = c;
        return li;
      }));
      const role = ROLE[MERGE_NODE.role];
      target.querySelector('.var__role').textContent = role ? role[lang] : '';
      target.querySelector('.var__role').hidden = !role;
      const tn = target.querySelector('.var__target-name');
      tn.textContent = MERGE_NODE.name;
      tn.lang = 'en';
      card.querySelector('[data-final]').textContent = s.final;
      card.querySelector('[data-final-wrap]').hidden = !CARD_NODE.in_final_set;
      const cn = card.querySelector('.var__card-name');
      cn.textContent = CARD_NODE.name;
      cn.lang = 'en';
      card.querySelector('[data-def-label]').textContent = s.defLabel;
      card.querySelector('.var__card-def').textContent = trimText(CARD_NODE.definition, flow ? 100 : 140);
      const kids = (CARD_NODE.children || []).slice(0, 4);
      card.querySelector('[data-merged-label]').textContent = s.merged;
      card.querySelector('.var__card-merged').hidden = !kids.length;
      card.querySelector('.var__card-children').replaceChildren(...kids.map((c) => {
        const li = document.createElement('li');
        li.lang = 'en';
        li.textContent = c;
        return li;
      }));
      card.querySelector('.var__card-found').textContent = s.found(CARD_NODE.n_supporting_studies);
    };
    const capHTML = '<span class="viz-caption__step"></span><span class="viz-caption__title"></span><span class="viz-caption__text"></span>';
    // Flow mode: the list of every caption is built once per language (the
    // shared swipe strip keeps its scroll position); render() never rebuilds it
    const writeCaption = () => {
      const s = STRINGS[lang];
      if (flow) {
        const old = textBox.querySelector('ol.viz-steps');
        if (old && old.dataset.lang === lang) return;
        const ol = document.createElement('ol');
        ol.dataset.lang = lang;
        ol.className = 'viz-steps';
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

    /* ----------------------------- render ----------------------------- */
    const setOpacity = (el, o) => { if (gsap) gsap.set(el, { opacity: o }); else el.style.opacity = o; };
    const render = (i, { animate = false, duration } = {}) => {
      step = i;
      writeCaption();
      tl?.kill();
      tl = null;
      setOpacity(scene, 1);
      setOpacity(stage, 1);
      const to = i + 1;
      if (!gsap || !animate) {
        st.p = to;
        apply();
        return;
      }
      if (rm) {
        st.p = to;
        apply();
        tl = gsap.fromTo(stage, { opacity: 0.2 }, { opacity: 1, duration: 0.35, ease: 'none' });
        return;
      }
      const span = Math.abs(to - st.p);
      tl = gsap.to(st, {
        p: to,
        duration: duration || (st.p < 1 ? 1.6 : Math.min(1.2, 0.9 + 0.15 * span)),
        ease: st.p < 1 ? 'power2.out' : 'power3.out',
        onUpdate: apply,
      });
    };

    const relayout = () => { if (layout()) apply(); };
    const ro = 'ResizeObserver' in window ? new ResizeObserver(relayout) : null;
    ro?.observe(stage);

    writeStatic();
    render(step);
    relayout();

    return {
      steps: STEPS,
      enter({ direction, step: s, immediate }) {
        const fromStart = !immediate && direction > 0 && gsap && !rm && (flow || s === 0);
        relayout();
        if (fromStart) {
          tl?.kill();
          st.p = 0;
          apply();
          render(s, { animate: true, duration: s === 0 ? 1.6 : 2.8 });
        } else {
          render(s);
        }
      },
      // Deck and the flow swipe strip both call this; adjacent steps play the
      // transition, jumps land settled (as in the deck)
      goToStep(i, { immediate, animate } = {}) {
        render(i, { animate: animate !== false && !immediate && Math.abs(i - step) === 1 });
      },
      leave() {
        tl?.progress(1);
      },
      setLang(next) {
        lang = next === 'zh' ? 'zh' : 'en';
        writeStatic();
        writeCaption();
        relayout();
      },
      destroy() {
        tl?.kill();
        ro?.disconnect();
        root.replaceChildren();
      },
    };
  },
};
