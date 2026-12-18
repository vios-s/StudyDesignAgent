// js/viz/ask.js · panel `ask` (real run 1 of 5), three steps.
//
// What it explains: one typed sentence is checked for being a
// cause-and-effect question, then split into who is studied, the treatment
// and the result.
//   1. The question (walkthrough.question, verbatim) types itself into a
//      terminal-style card. One progress value (st.p, characters typed)
//      drives both the visible text and the caret.
//   2. A check line "Causal question" appears under it, in --ok with a tick.
//   3. Three spans of the sentence, located with indexOf in the real string,
//      are marked in place and lift into three labelled cards. One progress
//      value per card (st.l[k]) drives the phrase's flight and the card frame.
// walkthrough.peco is null (search terms not published): no search terms are
// shown; the caption states the method only.
// Flow mode (phone): the same three steps, stepped by the shared swipe strip
// (goToStep). The stage sits in one box of fixed height
// (.ask__fig, see the CSS), the database line is dropped there (the panel's
// body text names it), and the caption list follows the box as the mount's
// last child. The list is built once per language, never per step.

import data from '../data/sda.js';

const STEPS = 3;
const W = data.walkthrough;

// The three phrases, cut from the question itself (order of the cards)
const PARTS = [
  { key: 'who', phrase: 'women with rUTIs' },
  { key: 'treatment', phrase: 'prophylactic antibiotic use' },
  { key: 'result', phrase: 'antibiotic resistance' },
];

const STRINGS = {
  en: {
    summary: `The run starts from one typed question: "${W.question}" SDA checks that it is a cause-and-effect question, then splits it into who is studied (women with recurrent urinary tract infections), the treatment (prophylactic antibiotic use) and the result (antibiotic resistance).`,
    bar: 'Research question',
    db: 'Target database',
    check: 'Causal question',
    checkNote: 'asks whether one thing causes another',
    parts: {
      who: { label: 'Who', term: 'population', gloss: 'women with recurrent urinary tract infections' },
      treatment: { label: 'Treatment', term: 'exposure', gloss: 'antibiotics taken to prevent infection' },
      result: { label: 'Result', term: 'outcome', gloss: 'bacteria that antibiotics no longer kill' },
    },
    steps: [
      { title: 'The question, as typed', text: 'This is the exact sentence the published run started from.' },
      { title: 'Is it about cause and effect?', text: 'SDA first checks that the question asks whether one thing causes another. Other questions stop here.' },
      { title: 'Who, what and which result', text: 'The sentence is split into who is studied, the treatment and the result. Each is then mapped to standard medical search terms.' },
    ],
  },
  zh: {
    summary: `这次运行输入的是一句话：“${W.question}” SDA 先确认这是一个因果问题，再把它拆成三部分：研究谁（反复发生尿路感染的女性）、什么治疗（预防性使用抗生素）、什么结果（抗生素耐药）。`,
    bar: '研究问题',
    db: '目标数据库',
    check: '是因果问题',
    checkNote: '问的是一件事是否导致另一件事',
    parts: {
      who: { label: '研究谁', term: '研究人群', gloss: '反复发生尿路感染的女性' },
      treatment: { label: '治疗', term: '暴露因素', gloss: '为预防感染而服用的抗生素' },
      result: { label: '结果', term: '结局', gloss: '细菌不再怕抗生素' },
    },
    steps: [
      { title: '输入的问题', text: '这就是这次公开运行最初输入的那句话，一字未改。' },
      { title: '这是因果问题吗？', text: 'SDA 先确认：这个问题问的是一件事是否导致另一件事。不是因果问题，就到此为止。' },
      { title: '谁、做了什么、什么结果', text: 'SDA 把这句话拆成三部分：研究谁、什么治疗、什么结果。每一部分随后会对应到标准的医学检索词。' },
    ],
  },
};

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };

// Cut the question into plain and marked segments, by position in the string
function segment(q) {
  const marks = [];
  let from = 0;
  // Find each phrase in sentence order (treatment, result, who in this
  // question); search after the previous hit so a repeated word never
  // matches the wrong place
  const found = PARTS.map((p) => ({ ...p, at: q.indexOf(p.phrase) })).filter((p) => p.at >= 0);
  found.sort((a, b) => a.at - b.at);
  found.forEach((p) => {
    const at = q.indexOf(p.phrase, from);
    if (at < 0) return;
    marks.push({ key: p.key, start: at, end: at + p.phrase.length });
    from = at + p.phrase.length;
  });
  const segs = [];
  let pos = 0;
  marks.forEach((m) => {
    if (m.start > pos) segs.push({ key: null, start: pos, end: m.start });
    segs.push({ key: m.key, start: m.start, end: m.end });
    pos = m.end;
  });
  if (pos < q.length) segs.push({ key: null, start: pos, end: q.length });
  return segs.map((s) => ({ ...s, text: q.slice(s.start, s.end), len: s.end - s.start }));
}

export default {
  init(root, ctx) {
    const gsap = ctx.gsap;
    const flow = ctx.mode === 'flow';
    const rm = ctx.reducedMotion;
    let lang = ctx.lang;
    let step = 0;
    let tl = null;
    const Q = W.question;
    const L = Q.length;

    /* ------------------------------ DOM ------------------------------ */
    root.setAttribute('role', 'group');
    root.innerHTML = `
      <div class="ask__stage">
        <div class="ask__term">
          <div class="ask__bar"><span class="ask__bar-dot" aria-hidden="true"></span><span data-bar></span></div>
          <p class="ask__q"><span class="ask__prompt" aria-hidden="true">›</span><span class="ask__text" data-q></span></p>
          <p class="ask__db"><span data-db></span> <span class="ask__db-name"></span></p>
          <div class="ask__check">
            <svg class="ask__tick" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
              <circle cx="10" cy="10" r="8.5"></circle><path d="M6 10.4 L8.8 13.1 L14.2 7.4"></path>
            </svg>
            <span class="ask__check-label" data-check></span>
            <span class="ask__check-note" data-check-note></span>
          </div>
        </div>
        <ol class="ask__cards"></ol>
      </div>
      <div class="ask__caption"></div>`;
    const $ = (s) => root.querySelector(s);
    const qBox = $('[data-q]');
    const check = $('.ask__check');
    const cardsBox = $('.ask__cards');
    let textBox = $('.ask__caption');
    $('.ask__db-name').textContent = W.database;
    if (flow) {
      // One fixed-height box for everything but the caption list
      const fig = document.createElement('div');
      fig.className = 'ask__fig';
      fig.append($('.ask__stage'));
      textBox.replaceWith(fig);
      textBox = null;
    }

    // Question: one span per segment, typed part as a text node, the rest
    // kept in the layout (hidden) so lines never reflow while typing
    const segs = segment(Q);
    segs.forEach((s) => {
      s.el = document.createElement('span');
      s.el.className = s.key ? `ask__seg ask__seg--mark` : 'ask__seg';
      if (s.key) s.el.dataset.part = s.key;
      s.typed = document.createTextNode(s.text);
      s.rest = document.createElement('span');
      s.rest.className = 'ask__rest';
      s.el.append(s.typed, s.rest);
      qBox.append(s.el);
    });
    const caret = document.createElement('span');
    caret.className = 'ask__caret';
    caret.setAttribute('aria-hidden', 'true');

    // Cards (who, treatment, result), the phrase is the literal span text
    const cards = PARTS.map((p) => {
      const seg = segs.find((s) => s.key === p.key);
      const li = document.createElement('li');
      li.className = 'ask__card';
      li.dataset.part = p.key;
      li.innerHTML = `
        <div class="ask__card-frame" aria-hidden="true"></div>
        <div class="ask__card-head"><span class="ask__label"></span><span class="ask__termname"></span></div>
        <div class="ask__card-body"><span class="ask__phrase"></span><span class="ask__gloss"></span></div>`;
      li.querySelector('.ask__phrase').textContent = seg ? seg.text : p.phrase;
      cardsBox.append(li);
      return {
        key: p.key, seg, li,
        frame: li.querySelector('.ask__card-frame'),
        head: li.querySelector('.ask__card-head'),
        gloss: li.querySelector('.ask__gloss'),
        phrase: li.querySelector('.ask__phrase'),
        d: { x: 0, y: 0 },
      };
    });

    /* --------------------- one progress value per object ------------------ */
    // st.p: characters typed (text and caret). st.l[k]: lift of card k
    // (phrase flight, frame, label and gloss). st.c: check line.
    const st = { p: L, l: [0, 0, 0], c: 0 };
    let lastN = -1;
    const applyType = () => {
      const n = Math.round(Math.max(0, Math.min(L, st.p)));
      if (n === lastN) return;
      lastN = n;
      segs.forEach((s) => {
        const v = Math.max(0, Math.min(s.len, n - s.start));
        s.typed.nodeValue = s.text.slice(0, v);
        s.rest.textContent = s.text.slice(v);
      });
      const host = segs.find((s) => n >= s.start && n < s.end) || segs[segs.length - 1];
      host.el.insertBefore(caret, host.rest);
    };
    const applyCards = () => {
      cards.forEach((c, k) => {
        const l = clamp01(st.l[k]);
        const fly = 1 - l;
        c.phrase.style.transform = fly > 0.0005 ? `translate(${(c.d.x * fly).toFixed(2)}px, ${(c.d.y * fly).toFixed(2)}px)` : '';
        c.phrase.style.opacity = l > 0.0005 ? 1 : 0;
        const f = smooth(0.45, 1, l);
        c.frame.style.opacity = f;
        c.head.style.opacity = f;
        c.gloss.style.opacity = f;
      });
    };
    const applyCheck = () => {
      check.style.opacity = st.c;
      check.style.transform = rm ? '' : `translateY(${((1 - st.c) * 6).toFixed(2)}px)`;
    };
    const apply = () => { applyType(); applyCards(); applyCheck(); };

    // Where each card's phrase starts its flight: the first line box of the
    // marked span in the sentence, relative to the phrase's resting place
    const measure = () => {
      cards.forEach((c) => {
        if (!c.seg) return;
        const prev = c.phrase.style.transform;
        c.phrase.style.transform = '';
        const a = c.seg.el.getClientRects()[0] || c.seg.el.getBoundingClientRect();
        const b = c.phrase.getBoundingClientRect();
        c.d = { x: a.left - b.left, y: a.top - b.top };
        // Phone: a phrase whose sentence line starts far right would stick
        // out of the narrow box; start its flight inside the box instead
        if (flow) c.d.x = Math.min(c.d.x, root.getBoundingClientRect().right - b.right);
        c.phrase.style.transform = prev;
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
      root.lang = lang === 'zh' ? 'zh-Hans' : 'en';
      // The question is the literal input: it stays English in both languages
      $('.ask__term').lang = 'en';
      $('[data-bar]').textContent = s.bar;
      $('[data-db]').textContent = `${s.db}:`;
      $('[data-check]').textContent = s.check;
      $('[data-check-note]').textContent = s.checkNote;
      cards.forEach((c) => {
        const t = s.parts[c.key];
        c.li.querySelector('.ask__label').textContent = t.label;
        c.li.querySelector('.ask__termname').textContent = t.term;
        c.gloss.textContent = t.gloss;
        c.phrase.lang = 'en';
      });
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
    const setBlink = (on) => root.classList.toggle('is-blink', Boolean(on) && !rm);
    const targetOf = (i) => ({ p: L, c: i >= 1 ? 1 : 0, l: [0, 1, 2].map(() => (i >= 2 ? 1 : 0)) });

    // type: play the typing from an empty line (entering at step 0)
    const render = (i, { animate = false, type = false } = {}) => {
      step = i;
      writeText();
      tl?.kill();
      tl = null;
      setBlink(false);
      const t = targetOf(i);
      // Containers a killed crossfade may have left halfway
      const stage = $('.ask__stage');
      if (gsap) gsap.set(stage, { opacity: 1 }); else stage.style.opacity = 1;
      segs.forEach((s) => {
        if (!s.key) return;
        if (animate && !rm && !type) { s.el.classList.toggle('is-marked', i >= 2); return; }
        // settled at once: no CSS fade left running from an earlier state
        s.el.style.transition = 'none';
        s.el.classList.toggle('is-marked', i >= 2);
        void s.el.offsetWidth;
        s.el.style.transition = '';
      });
      root.dataset.step = String(i);
      caret.hidden = i !== 0;

      if (!gsap || !animate) {
        st.p = t.p; st.c = t.c; st.l = t.l.slice();
        measure();
        apply();
        if (i === 0) setBlink(true);
        return;
      }
      if (rm) {
        // Reduced motion: settled state, opacity crossfade only, no typing
        st.p = t.p; st.c = t.c; st.l = t.l.slice();
        measure();
        apply();
        tl = gsap.fromTo(stage, { opacity: 0.35 }, { opacity: 1, duration: 0.35, ease: 'none' });
        return;
      }
      measure();
      tl = gsap.timeline({ onComplete: () => { if (step === 0) setBlink(true); } });
      if (type) {
        st.p = 0; lastN = -1;
        apply();
        tl.to(st, { p: L, duration: L * 0.022, ease: 'none', onUpdate: apply }, 0.15);
      } else {
        st.p = L;
      }
      tl.to(st, { c: t.c, duration: 0.6, ease: 'power3.out', onUpdate: apply }, 0);
      const lifting = t.l[0] > st.l[0];
      cards.forEach((_, k) => {
        const lp = { v: st.l[k] };
        tl.to(lp, {
          v: t.l[k],
          duration: lifting ? 0.85 : 0.6,
          ease: 'power3.out',
          onUpdate: () => { st.l[k] = lp.v; applyCards(); },
        }, lifting ? 0.2 + k * 0.32 : (2 - k) * 0.1);
      });
    };

    // Phone box: drop secondary lines, in this order, until the cards fit
    // the fixed-height box (the same at every step: only opacity changes
    // between steps, never layout). 1: the check's note (the caption says
    // it), 2: the plain-language gloss under each phrase, 3: the title bar.
    const TIGHT = ['is-tight-1', 'is-tight-2', 'is-tight-3'];
    const fitFlow = () => {
      const fig = root.querySelector('.ask__fig');
      if (!fig || !fig.clientHeight) return;
      root.classList.remove(...TIGHT);
      const fits = () => cardsBox.getBoundingClientRect().bottom <= fig.getBoundingClientRect().bottom + 0.5;
      for (let n = 0; n < TIGHT.length && !fits(); n += 1) root.classList.add(TIGHT[n]);
    };
    // Deck: the question card and the three part cards never shrink (a
    // squeezed card clipped its check line); when they do not fit the stage,
    // tighten the spacing first (1), then drop the check's note (2)
    const SNUG = ['is-snug-1', 'is-snug-2'];
    const stageEl = $('.ask__stage');
    const termEl = $('.ask__term');
    const fitDeck = () => {
      if (!stageEl.clientHeight) return;
      root.classList.remove(...SNUG);
      const fits = () => cardsBox.getBoundingClientRect().bottom - termEl.getBoundingClientRect().top <= stageEl.clientHeight + 0.5;
      for (let n = 0; n < SNUG.length && !fits(); n += 1) root.classList.add(SNUG[n]);
    };
    // Type scale from the mount size (flow: 1, fixed box)
    const fit = () => {
      const r = root.getBoundingClientRect();
      if (!r.width) return;
      const k = flow ? 1 : Math.max(1, Math.min(1.4, r.width / 500, r.height / 560));
      root.style.setProperty('--ask-k', k.toFixed(3));
      if (flow) fitFlow(); else fitDeck();
    };
    const ro = 'ResizeObserver' in window ? new ResizeObserver(() => { fit(); if (!tl || !tl.isActive()) { measure(); applyCards(); } }) : null;
    ro?.observe(root);
    if (flow) ro?.observe(cardsBox);
    document.fonts?.ready.then(() => { fit(); if (!tl || !tl.isActive()) { measure(); applyCards(); } });

    writeSteps();
    fit();
    render(step);

    return {
      steps: STEPS,
      enter({ direction, step: s, immediate }) {
        const fromStart = !immediate && direction > 0 && gsap && !rm && s === 0;
        if (fromStart) render(0, { animate: true, type: true });
        else render(s);
      },
      goToStep(i, { immediate, animate } = {}) {
        if (i === step && tl?.isActive()) return; // already heading there
        render(i, { animate: animate !== false && !immediate && Math.abs(i - step) === 1 });
      },
      leave() {
        tl?.progress(1);
        setBlink(false);
      },
      setLang(next) {
        lang = next;
        writeText();
        writeSteps();
        fit();
        measure();
        applyCards();
      },
      destroy() {
        tl?.kill();
        ro?.disconnect();
        root.replaceChildren();
      },
    };
  },
};
