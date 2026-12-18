// js/viz/design.js
// Real run 5 of 5: the payoff. A "data-access application" checklist card
// with the run's final list of variables (walkthrough.adjustment), each
// looked up in the target database's catalogue, then set against the list
// human researchers chose (walkthrough.reference_match).
//
// This shows that: the run ends in a short list, every item was found in a
// real catalogue, and the list is close to a human one.
//
// Steps (state is a function of the step; render(i) is complete from any
// state):
//   0 The shortest fair list   rows appear in order (st.r), two columns by role
//   1 Is it in the database?    one progress value st.p drives the scan line,
//                               the ticks, the field names and the counter
//   2 If something is missing   ghost row (Illustration), then the true
//                               statement for this run, computed from data
//   3 Compared with the human   14 dots for the human list; matched ones turn
//                               --ok as st.d advances; missed names listed
//
// Every number on screen is computed from js/data/sda.js.
//
// Flow mode (phones) builds its own figure in initFlow() below; the deck
// code path after it is unchanged.

import data from '../data/sda.js';

const STEPS = 4;
const W = data.walkthrough;
const ADJ = W.adjustment;
const RM = W.reference_match;
const CASE = data.cases[0];

/* ------------------------------ data ------------------------------ */
const roleOf = (v) => ((v.design_roles || []).includes('selection') ? 'selection' : 'confounder');
const fieldOf = (v) => {
  const f = (v.metadata_fields || [])[0];
  if (!f) return { short: '', title: '', code: '' };
  const code = (/\(([^)]+)\)/.exec(f.dataset || '') || [])[1] || '';
  return {
    short: [f.table, f.column].filter(Boolean).join('.'),
    title: [f.dataset, [f.table, f.column].filter(Boolean).join('.')].filter(Boolean).join(' · '),
    code,
  };
};
const CONF = ADJ.variables.filter((v) => roleOf(v) === 'confounder');
const SEL = ADJ.variables.filter((v) => roleOf(v) === 'selection');
const VARS = [...CONF, ...SEL]; // scan order: left column, then right column
const N = VARS.length;
const COUNTS = {
  n: ADJ.n_final,
  conf: ADJ.design_role_counts.confounder,
  sel: ADJ.design_role_counts.selection,
  direct: ADJ.status_counts.direct_match || 0,
  derivable: ADJ.status_counts.derivable || 0,
};
const REFS = CASE.reference_variables; // order of the human list
const REF_SIZE = CASE.reference_size;
const MATCHES = new Map(); // reference name -> [sda variable names]
RM.matched.forEach((m) => {
  if (!MATCHES.has(m.reference)) MATCHES.set(m.reference, []);
  MATCHES.get(m.reference).push(m.sda_variable);
});
const MATCHED_N = MATCHES.size;
const MISSED = (RM.reference_only || []).map((r) => r.reference);
const MISSING = (ADJ.hidden_variables || []).length;
const NOTHING_CHANGED = MISSING === 0 && !(ADJ.assumptions || []).length && !(ADJ.refinement_log || []).length;
const DB = CASE.database;

const STRINGS = {
  en: {
    summary: `The run's final list has ${COUNTS.n} variables: ${COUNTS.conf} that affect both the treatment and the result, and ${COUNTS.sel} that decide who is in the study. ${COUNTS.direct} were found directly in the ${DB} catalogue and ${COUNTS.derivable} can be worked out from other fields. A published study on the same question chose ${REF_SIZE} variables; this run found ${MATCHED_N} of them.`,
    kicker: 'Data-access application',
    conf: 'Affects both',
    sel: 'Who is included',
    variables: 'variables',
    split: (c, s) => `${c} affect both · ${s} decide who is included`,
    checked: (k, n) => `Checked ${k} of ${n}`,
    direct: (k) => `${k} found directly`,
    derivable: (k) => `${k} can be worked out from other fields`,
    derivableRow: 'can be worked out from other fields',
    tag: 'Illustration',
    ghost: 'Not in the database → look for another valid list',
    inRun: 'In this run',
    stateOk: 'Nothing was missing.',
    stateOkSub: (n) => `All ${n} were found, so nothing was replaced or dropped.`,
    stateGap: (k) => `${k} could not be found and are reported as gaps.`,
    of: (m, n) => `<b>${m}</b> of ${n}`,
    ofSub: 'variables on the human list that this run also chose',
    hint: 'Point at a dot to see its match',
    link: (ref, sda) => `${ref} = ${sda.join(', ')}`,
    missedRef: (ref) => `${ref}: not on this run’s list`,
    missed: 'Missed',
    more: (n) => `+ ${n} more`,
    steps: [
      { title: 'The shortest fair list', text: `${COUNTS.n} variables: ${COUNTS.conf} that affect both treatment and result, plus ${COUNTS.sel} that decide who is in the study.` },
      { title: 'Is it in the database?', text: `Each one is looked up in the ${DB} catalogue. ${COUNTS.direct} are found directly, ${COUNTS.derivable} can be worked out from other fields.` },
      { title: 'If something is missing', text: 'SDA looks for another valid list. What cannot be replaced is reported as a gap.' },
      { title: 'Compared with the human design', text: `A published study on the same question chose ${REF_SIZE} variables. This run found ${MATCHED_N} of them.` },
    ],
  },
  zh: {
    summary: `本次运行最终清单共 ${COUNTS.n} 个变量：${COUNTS.conf} 个同时影响治疗和结果，${COUNTS.sel} 个决定谁进入研究。其中 ${COUNTS.direct} 个在 ${DB} 目录中直接找到，${COUNTS.derivable} 个可由其他字段推算。一项针对同一问题的已发表研究选了 ${REF_SIZE} 个变量，这次运行找到了其中 ${MATCHED_N} 个。`,
    kicker: '数据申请清单',
    conf: '同时影响两者',
    sel: '决定谁入组',
    variables: '个变量',
    split: (c, s) => `${c} 个同时影响两者 · ${s} 个决定谁入组`,
    checked: (k, n) => `已核对 ${k} / ${n}`,
    direct: (k) => `${k} 项直接找到`,
    derivable: (k) => `${k} 项可由其他字段推算`,
    derivableRow: '可由其他字段推算',
    tag: '示意',
    ghost: '数据库里没有 → 另找一份有效的清单',
    inRun: '这次运行',
    stateOk: '没有缺项。',
    stateOkSub: (n) => `${n} 项全部找到，没有替换或删去任何变量。`,
    stateGap: (k) => `有 ${k} 项找不到，已作为缺口列出。`,
    of: (m, n) => `${n} 项中找到 <b>${m}</b> 项`,
    ofSub: '人类研究者清单上的变量，这次运行也选中了',
    hint: '指向圆点，查看对应的变量',
    link: (ref, sda) => `${ref} = ${sda.join(', ')}`,
    missedRef: (ref) => `${ref}：本次清单中没有`,
    missed: '未找到',
    more: (n) => `另有 ${n} 项`,
    steps: [
      { title: '最短的公平清单', text: `共 ${COUNTS.n} 个变量：${COUNTS.conf} 个同时影响治疗和结果，另有 ${COUNTS.sel} 个决定谁进入研究。` },
      { title: '数据库里有吗？', text: `每一项都到 ${DB} 的目录里查找。${COUNTS.direct} 项直接找到，${COUNTS.derivable} 项可由其他字段推算。` },
      { title: '如果缺了一项', text: 'SDA 会另找一份同样有效的清单。实在替代不了的，标记为缺口。' },
      { title: '与人类设计对比', text: `一项针对同一问题的已发表研究选了 ${REF_SIZE} 个变量，这次运行找到了其中 ${MATCHED_N} 个。` },
    ],
  },
};

/* ------------------------------ marks ------------------------------ */
// Checkbox for a direct match (square), dashed ring for a derivable one,
// dashed square for the illustrated gap. The tick is drawn by pathLength=1.
const TICK = '<path class="ds-tick" d="M4.2 8.4 L7 11.1 L11.9 5.2" pathLength="1"/>';
const markSvg = (kind) => {
  const shape = kind === 'derivable'
    ? '<circle class="ds-box" cx="8" cy="8" r="7"/>'
    : '<rect class="ds-box" x="1" y="1" width="14" height="14" rx="2.5"/>';
  return `<svg class="ds-mark ds-mark--${kind}" viewBox="0 0 16 16" aria-hidden="true" focusable="false">${shape}${TICK}</svg>`;
};
const GAP_MARK = '<svg class="ds-mark ds-mark--gap" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><rect class="ds-box" x="1" y="1" width="14" height="14" rx="2.5"/><path class="ds-dash" d="M5 8 H11"/></svg>';
const ROLE_GLYPH = {
  // confounder: one node with two arrows out (affects both)
  confounder: '<svg class="ds-glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><circle cx="4" cy="8" r="2.2"/><path d="M6.4 7 L13 3.6 M6.4 9 L13 12.4 M10.6 3.2 L13 3.6 L12.2 5.9 M12.2 10.1 L13 12.4 L10.6 12.8"/></svg>',
  // selection: a gate / bracket around a dot (who gets in)
  selection: '<svg class="ds-glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M5 2.5 H2.5 V13.5 H5 M11 2.5 H13.5 V13.5 H11"/><circle cx="8" cy="8" r="2.2"/></svg>',
};

const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const el = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
};

/* ===================== phone (flow mode) ===================== */
// A fixed-height figure (max(300px, min(460px, 56svh)), the same at every
// step and in both languages) holding the card. The
// card body shows one view per step, crossfaded as the deck crossfades its
// status panels:
//   0 list    every variable by name, grouped by role; rows that do not fit
//             fold into "+ n more" per group (counted, never invented)
//   1 check   the rows with their catalogue field; the scan (st.p) ticks
//             them one by one; rows that do not fit fold into "+ n more"
//             (derivable rows are always kept, so the folded ones are all
//             direct matches and share one tick)
//   2 gap     the illustrated ghost row, then the real outcome of this run
//   3 ref     11 of 14, the dots, the missed names
// The captions list ol.viz-steps is the mount's last child; the shared
// flow controller turns it into the swipe strip and calls goToStep().
function initFlow(root, ctx) {
  const gsap = ctx.gsap;
  const rm = ctx.reducedMotion;
  let lang = ctx.lang;
  let step = 0;
  let tl = null;
  let linked = null;

  root.setAttribute('role', 'group');
  const legendHtml = (z) => `<div class="dsp__legends"><p class="ds__legend">${markSvg('direct')}<span data-${z}="direct"></span></p><p class="ds__legend">${markSvg('derivable')}<span data-${z}="derivable"></span></p></div>`;
  const groupHtml = (role, key, n) => `
    <div class="dsp__group dsp__group--${role}">
      <p class="ds__colhead">${ROLE_GLYPH[role]}<span data-s="${key}"></span><span class="ds__n">${n}</span></p>
      <ul class="dsp__list"></ul>
    </div>`;
  root.innerHTML = `
    <div class="ds__fig">
      <div class="ds__card">
        <div class="ds__head"><span class="ds__kicker" data-s="kicker"></span><span class="ds__db"></span></div>
        <div class="dsp__body">
          <div class="dsp__view dsp__view--list">
            ${groupHtml('confounder', 'conf', COUNTS.conf)}
            ${groupHtml('selection', 'sel', COUNTS.sel)}
          </div>
          <div class="dsp__view dsp__view--check">
            <p class="ds__counter" data-z="checked"></p>
            <ul class="dsp__list dsp__list--check"></ul>
            ${legendHtml('z')}
            <div class="ds__scan" aria-hidden="true"></div>
          </div>
          <div class="dsp__view dsp__view--gap">
            <div class="ds__ghost">
              <span class="tag tag--illustration" data-s="tag"></span>
              <p class="ds__ghostrow">${GAP_MARK}<span data-s="ghost"></span></p>
            </div>
            <div class="ds__state">
              <p class="ds__statekick" data-s="inRun"></p>
              <p class="ds__staterow">${markSvg('direct')}<span class="ds__statetext" data-z="state"></span></p>
              <p class="ds__sub" data-z="stateSub"></p>
              ${legendHtml('f')}
            </div>
          </div>
          <div class="dsp__view dsp__view--ref">
            <p class="ds__of" data-z="of"></p>
            <p class="ds__sub" data-s="ofSub"></p>
            <div class="ds__dots" role="list"></div>
            <div class="dsp__foot">
              <div class="dsp__missed"><p class="ds__missedlabel" data-s="missed"></p><ul class="dsp__missedlist"></ul></div>
              <p class="ds__readout" data-z="readout" aria-live="polite"></p>
            </div>
          </div>
        </div>
      </div>
    </div>`;
  const card = root.querySelector('.ds__card');
  const views = [...root.querySelectorAll('.dsp__view')];
  const [vList, vCheck, vGap, vRef] = views;
  const scan = vCheck.querySelector('.ds__scan');
  const ghost = vGap.querySelector('.ds__ghost');
  const state = vGap.querySelector('.ds__state');
  const missedEl = vRef.querySelector('.dsp__missed');
  const foot = vRef.querySelector('.dsp__foot');
  root.querySelector('.ds__db').textContent = DB;
  const z = (k) => root.querySelector(`[data-z="${k}"]`);
  const f = (k) => root.querySelector(`[data-f="${k}"]`);

  // more rows ("+ n more"), one per folding list
  const moreLi = (withMark) => {
    const li = el('li', 'dsp__row dsp__more');
    li.innerHTML = `${withMark ? markSvg('direct') : '<span class="dsp__nomark"></span>'}<span class="dsp__moretext"></span>`;
    li.hidden = true;
    return li;
  };

  // View 0: names by role
  const listGroups = ['confounder', 'selection'].map((role) => {
    const ul = vList.querySelector(`.dsp__group--${role} .dsp__list`);
    const items = VARS.map((v, k) => ({ v, k })).filter(({ v }) => roleOf(v) === role).map(({ v, k }) => {
      const kind = v.metadata_match_status === 'derivable' ? 'derivable' : 'direct';
      const li = el('li', `dsp__row dsp__row--${kind}`);
      li.innerHTML = `${markSvg(kind)}<span class="ds__name"></span>`;
      li.querySelector('.ds__name').textContent = v.name;
      ul.append(li);
      return { li, k, keep: false };
    });
    const more = moreLi(false);
    ul.append(more);
    return { items, more };
  });
  const listRows = listGroups.flatMap((g) => g.items).sort((a, b) => a.k - b.k);

  // View 1: rows with their catalogue field
  const checkUl = vCheck.querySelector('.dsp__list--check');
  const checkRows = VARS.map((v, k) => {
    const kind = v.metadata_match_status === 'derivable' ? 'derivable' : 'direct';
    const fl = fieldOf(v);
    const li = el('li', `dsp__row dsp__row--two dsp__row--${kind}`);
    li.innerHTML = `${markSvg(kind)}<span class="ds__body"><span class="ds__name"></span><span class="ds__line"><span class="ds__blank" aria-hidden="true"></span><span class="ds__field"></span></span></span>`;
    li.querySelector('.ds__name').textContent = v.name;
    const field = li.querySelector('.ds__field');
    field.title = fl.title;
    field.dataset.short = fl.short;
    checkUl.append(li);
    return {
      li, k, kind, keep: kind === 'derivable', field,
      tick: li.querySelector('.ds-tick'),
      blank: li.querySelector('.ds__blank'),
    };
  });
  const checkMore = moreLi(true);
  checkUl.append(checkMore);
  const checkGroup = { items: checkRows, more: checkMore };
  const checkMoreTick = checkMore.querySelector('.ds-tick');

  // View 3: dots and missed names
  const dotsBox = vRef.querySelector('.ds__dots');
  dotsBox.style.setProperty('--n', String(REFS.length));
  let mRank = 0;
  const dots = REFS.map((ref) => {
    const sda = MATCHES.get(ref);
    const b = el('button', `ds__dot${sda ? ' is-match' : ''}`);
    b.type = 'button';
    b.setAttribute('role', 'listitem');
    b.dataset.ref = ref;
    dotsBox.append(b);
    return { b, ref, sda, rank: sda ? mRank++ : -1 };
  });
  const missedList = vRef.querySelector('.dsp__missedlist');
  MISSED.forEach((name) => { const li = el('li'); li.textContent = name; missedList.append(li); });

  /* ------------------ folding rows that do not fit ------------------ */
  const fold = (view, groups) => {
    groups.forEach((g) => { g.items.forEach((it) => { it.li.hidden = false; }); g.more.hidden = true; });
    const s = STRINGS[lang] || STRINGS.en;
    // content bottom from layout offsets (transforms and the absolutely
    // placed scan line do not count)
    const over = () => {
      let bottom = 0;
      [...view.children].forEach((c) => {
        if (getComputedStyle(c).position === 'absolute') return;
        bottom = Math.max(bottom, c.offsetTop + c.offsetHeight);
      });
      return bottom > view.clientHeight + 0.5;
    };
    let guard = N + 4;
    while (over() && guard-- > 0) {
      const pick = groups
        .map((g) => ({ g, vis: g.items.filter((it) => !it.li.hidden && !it.keep) }))
        .sort((a, b) => b.vis.length - a.vis.length)[0];
      if (!pick || !pick.vis.length) break;
      pick.vis[pick.vis.length - 1].li.hidden = true;
      const hidden = pick.g.items.filter((it) => it.li.hidden).length;
      pick.g.more.hidden = false;
      pick.g.more.querySelector('.dsp__moretext').textContent = s.more(hidden);
    }
    groups.forEach((g) => {
      const hidden = g.items.filter((it) => it.li.hidden).length;
      if (hidden) g.more.querySelector('.dsp__moretext').textContent = s.more(hidden);
    });
  };

  /* --------------------- one progress value per object ------------------ */
  const st = { r: N + 3, p: 0, d: 0 };
  let slots = []; // per variable k: the y-range the scan covers in view 1
  const measure = () => {
    const c = vCheck.getBoundingClientRect();
    const box = (e) => { const b = e.getBoundingClientRect(); return { x: b.left - c.left, y: b.top - c.top, w: b.width, h: b.height }; };
    const hiddenKs = checkRows.filter((r) => r.li.hidden).map((r) => r.k);
    const mb = checkMore.hidden ? null : box(checkMore);
    slots = checkRows.map((r) => {
      if (!r.li.hidden) return box(r.li);
      const j = hiddenKs.indexOf(r.k);
      const h = mb.h / hiddenKs.length;
      return { x: mb.x, y: mb.y + j * h, w: mb.w, h };
    });
  };

  const apply = () => {
    const s = STRINGS[lang] || STRINGS.en;
    listRows.forEach((r) => {
      const t = clamp((st.r - r.k) / 3);
      r.li.style.opacity = t;
      r.li.style.transform = t < 1 ? `translateY(${((1 - t) * 6).toFixed(2)}px)` : '';
    });
    let direct = 0, derivable = 0, checked = 0;
    const scanning = st.p > 0.001 && st.p < N - 0.001;
    const at = Math.min(N - 1, Math.floor(st.p));
    checkRows.forEach((r) => {
      const u = clamp((st.p - r.k - 0.3) / 0.5);
      r.tick.style.strokeDashoffset = String(1 - u);
      const on = u > 0.5;
      r.li.classList.toggle('is-on', on);
      r.field.style.opacity = u;
      r.blank.style.opacity = 1 - u;
      r.li.classList.toggle('is-scan', scanning && r.k === at && !r.li.hidden);
      if (on) { checked += 1; if (r.kind === 'derivable') derivable += 1; else direct += 1; }
    });
    const hiddenRows = checkRows.filter((r) => r.li.hidden);
    if (hiddenRows.length) {
      const last = hiddenRows[hiddenRows.length - 1].k;
      const u = clamp((st.p - last - 0.3) / 0.5);
      checkMoreTick.style.strokeDashoffset = String(1 - u);
      checkMore.classList.toggle('is-on', u > 0.5);
      checkMore.classList.toggle('is-scan', scanning && hiddenRows.some((r) => r.k === at));
    }
    const g = slots[at];
    if (scanning && g) {
      const fr = st.p - at;
      scan.style.opacity = 1;
      scan.style.transform = `translate(${g.x.toFixed(1)}px, ${(g.y + fr * g.h).toFixed(1)}px)`;
      scan.style.width = `${g.w}px`;
    } else {
      scan.style.opacity = 0;
    }
    z('checked').textContent = s.checked(checked, N);
    z('direct').textContent = s.direct(direct);
    z('derivable').textContent = s.derivable(derivable);
    dots.forEach((d) => d.b.classList.toggle('is-on', d.sda != null && st.d > d.rank + 0.5));
    missedEl.style.opacity = clamp(st.d - (MATCHED_N - 1));
  };

  /* ------------------------------ text ------------------------------ */
  const buildSteps = (s) => {
    const ol = el('ol', 'viz-steps');
    s.steps.forEach((c, k) => {
      const li = el('li', 'viz-caption', '<span class="viz-caption__step"></span><span class="viz-caption__title"></span><span class="viz-caption__text"></span>');
      li.children[0].textContent = `${k + 1} / ${STEPS}`;
      li.children[1].textContent = c.title;
      li.children[2].textContent = c.text;
      ol.append(li);
    });
    return ol;
  };
  const writeReadout = () => {
    const s = STRINGS[lang] || STRINGS.en;
    const d = linked && dots.find((x) => x.ref === linked);
    z('readout').textContent = d ? (d.sda ? s.link(d.ref, d.sda) : s.missedRef(d.ref)) : '';
    foot.classList.toggle('is-linking', !!d);
  };
  const writeText = () => {
    const s = STRINGS[lang] || STRINGS.en;
    root.setAttribute('aria-label', s.summary);
    root.querySelectorAll('[data-s]').forEach((e) => { e.textContent = s[e.dataset.s]; });
    z('state').textContent = NOTHING_CHANGED ? s.stateOk : s.stateGap(MISSING);
    z('stateSub').textContent = NOTHING_CHANGED ? s.stateOkSub(N) : '';
    f('direct').textContent = s.direct(COUNTS.direct);
    f('derivable').textContent = s.derivable(COUNTS.derivable);
    z('of').innerHTML = s.of(MATCHED_N, REF_SIZE);
    checkRows.forEach((r) => {
      r.field.textContent = r.kind === 'derivable' ? s.derivableRow : r.field.dataset.short;
    });
    dots.forEach((d) => d.b.setAttribute('aria-label', d.sda ? s.link(d.ref, d.sda) : s.missedRef(d.ref)));
    dotsBox.title = s.hint;
    writeReadout();
    // The captions: the mount's last child, rebuilt only here (language)
    const ol = buildSteps(s);
    const old = root.querySelector(':scope > ol.viz-steps');
    if (old) old.replaceWith(ol); else root.append(ol);
  };

  /* ---------------------- hover / focus linking ---------------------- */
  const setLinked = (ref) => {
    linked = ref;
    dots.forEach((x) => x.b.classList.toggle('is-linked', x.ref === ref));
    writeReadout();
  };
  const onOver = (e) => { const b = e.target.closest('.ds__dot'); if (b) setLinked(b.dataset.ref); };
  const onOut = (e) => { if (!dotsBox.contains(e.relatedTarget)) setLinked(null); };
  dotsBox.addEventListener('pointerover', onOver);
  dotsBox.addEventListener('pointerout', onOut);
  dotsBox.addEventListener('focusin', onOver);
  dotsBox.addEventListener('focusout', onOut);

  /* ------------------------------ fit ------------------------------ */
  const fit = () => {
    // fold with every row in place (transforms do not change layout)
    fold(vList, listGroups);
    fold(vCheck, [checkGroup]);
    measure();
    apply();
  };
  const ro = 'ResizeObserver' in window ? new ResizeObserver(fit) : null;
  ro?.observe(root.querySelector('.dsp__body'));
  let alive = true;
  document.fonts?.ready.then(() => { if (alive) fit(); });

  /* ----------------------------- render ----------------------------- */
  const set = (e, v) => { if (gsap) gsap.set(e, v); else Object.entries(v).forEach(([k, x]) => { e.style[k === 'autoAlpha' ? 'opacity' : k] = x; if (k === 'autoAlpha') e.style.visibility = x ? 'visible' : 'hidden'; }); };
  const target = (i) => ({ r: N + 3, p: i >= 1 ? N : 0, d: i >= 3 ? MATCHED_N : 0 });

  const render = (i, { animate = false, from = null } = {}) => {
    const prev = step;
    step = i;
    tl?.kill();
    tl = null;
    if (i !== 3) setLinked(null);
    root.dataset.step = String(i);
    set(card, { opacity: 1 });
    const settle = () => {
      Object.assign(st, target(i));
      views.forEach((v, k) => set(v, { autoAlpha: k === i ? 1 : 0, y: 0 }));
      set(ghost, { autoAlpha: 1, y: 0 });
      set(state, { autoAlpha: 1, y: 0 });
      apply();
    };
    if (!gsap || !animate) { settle(); return; }
    if (rm) {
      settle();
      tl = gsap.fromTo(card, { opacity: 0.25 }, { opacity: 1, duration: 0.35, ease: 'none' });
      return;
    }
    if (from) Object.assign(st, from);
    const goal = target(i);
    tl = gsap.timeline();
    // Views: the old one fades out, the new one in
    views.forEach((v, k) => {
      if (k === i) return;
      tl.to(v, { autoAlpha: 0, y: 0, duration: 0.3, ease: 'power2.out' }, 0);
    });
    const inV = views[i];
    const was = prev === i ? 1 : 0;
    if (i === 2) {
      tl.fromTo(inV, { autoAlpha: 1, y: 0 }, { autoAlpha: 1, y: 0, duration: 0.01 }, 0.25);
      tl.fromTo(ghost, { autoAlpha: 0, y: 8 }, { autoAlpha: 1, y: 0, duration: 0.7, ease: 'power3.out' }, 0.3);
      tl.fromTo(state, { autoAlpha: 0, y: 8 }, { autoAlpha: 1, y: 0, duration: 0.8, ease: 'power3.out' }, 1.15);
    } else {
      set(ghost, { autoAlpha: 1, y: 0 });
      set(state, { autoAlpha: 1, y: 0 });
      tl.fromTo(inV, { autoAlpha: was, y: was ? 0 : 8 }, { autoAlpha: 1, y: 0, duration: 0.6, ease: 'power3.out' }, 0.25);
    }
    // Rows of the list appear in order
    if (st.r !== goal.r) tl.to(st, { r: goal.r, duration: 1.2, ease: 'power2.out', onUpdate: apply }, i === 0 ? 0.15 : 0);
    // The catalogue scan: forwards it sweeps the list once the view is in
    if (st.p !== goal.p) {
      const fwd = goal.p > st.p;
      tl.to(st, { p: goal.p, duration: fwd ? 1.8 : 0.3, ease: fwd ? 'power1.inOut' : 'none', onUpdate: apply }, fwd ? 0.5 : 0);
    }
    // Human-list dots
    if (st.d !== goal.d) {
      const fwd = goal.d > st.d;
      tl.to(st, { d: goal.d, duration: fwd ? 1.0 : 0.3, ease: 'power2.out', onUpdate: apply }, fwd ? 0.6 : 0);
    }
    tl.eventCallback('onComplete', () => { tl = null; });
  };

  writeText();
  fit();
  render(step);

  return {
    steps: STEPS,
    enter({ direction, step: s, immediate }) {
      const fromStart = !immediate && direction > 0 && gsap && !rm && s === 0;
      fit();
      if (fromStart) {
        step = -1;
        render(s, { animate: true, from: { r: 0, p: 0, d: 0 } });
      } else {
        render(s);
      }
    },
    goToStep(i, { immediate, animate } = {}) {
      if (i === step) return;
      const adjacent = Math.abs(i - step) === 1;
      render(i, { animate: !immediate && animate !== false && adjacent });
    },
    leave() {
      tl?.progress(1);
      tl?.kill();
      tl = null;
      setLinked(null);
    },
    setLang(next) {
      lang = next;
      writeText();
      fit();
    },
    destroy() {
      alive = false;
      tl?.kill();
      ro?.disconnect();
      dotsBox.removeEventListener('pointerover', onOver);
      dotsBox.removeEventListener('pointerout', onOut);
      dotsBox.removeEventListener('focusin', onOver);
      dotsBox.removeEventListener('focusout', onOut);
      root.replaceChildren();
    },
  };
}

export default {
  init(root, ctx) {
    if (ctx.mode === 'flow') return initFlow(root, ctx);
    const gsap = ctx.gsap;
    const flow = ctx.mode === 'flow';
    const rm = ctx.reducedMotion;
    let lang = ctx.lang;
    let step = flow ? STEPS - 1 : 0;
    let tl = null;
    let linked = null; // reference name under the pointer / focus

    /* ------------------------------ DOM ------------------------------ */
    root.setAttribute('role', 'group');
    root.innerHTML = `
      <div class="ds__card">
        <div class="ds__head"><span class="ds__kicker" data-s="kicker"></span><span class="ds__db"></span></div>
        <div class="ds__grid">
          <p class="ds__colhead ds__colhead--conf">${ROLE_GLYPH.confounder}<span data-s="conf"></span><span class="ds__n"></span></p>
          <p class="ds__colhead ds__colhead--sel">${ROLE_GLYPH.selection}<span data-s="sel"></span><span class="ds__n"></span></p>
          <ul class="ds__list ds__list--conf"></ul>
          <ul class="ds__list ds__list--sel"></ul>
          <div class="ds__zone"></div>
        </div>
        <div class="ds__scan" aria-hidden="true"></div>
      </div>
      <div class="ds__text"></div>`;
    const card = root.querySelector('.ds__card');
    const grid = root.querySelector('.ds__grid');
    const scan = root.querySelector('.ds__scan');
    const zone = root.querySelector('.ds__zone');
    const textBox = root.querySelector('.ds__text');
    root.querySelector('.ds__db').textContent = DB;
    root.querySelector('.ds__colhead--conf .ds__n').textContent = COUNTS.conf;
    root.querySelector('.ds__colhead--sel .ds__n').textContent = COUNTS.sel;

    // Grid placement: header row 1; left column holds CONF rows, right
    // column SEL rows, then the status zone in the rows left over
    const zoneRows = Math.max(1, CONF.length - SEL.length);
    zone.style.setProperty('--gr', `${SEL.length + 2} / span ${zoneRows}`);
    grid.style.setProperty('--rows', Math.max(CONF.length, SEL.length + zoneRows));

    const rows = VARS.map((v, k) => {
      const kind = v.metadata_match_status === 'derivable' ? 'derivable' : 'direct';
      const f = fieldOf(v);
      const li = el('li', `ds__row ds__row--${kind}`);
      const left = k < CONF.length;
      li.style.setProperty('--gr', String((left ? k : k - CONF.length) + 2));
      li.innerHTML = `${markSvg(kind)}<span class="ds__body"><span class="ds__name"></span><span class="ds__line"><span class="ds__blank" aria-hidden="true"></span><span class="ds__field"></span></span></span>`;
      li.querySelector('.ds__name').textContent = v.name;
      const field = li.querySelector('.ds__field');
      field.title = f.title;
      field.dataset.short = f.short;
      field.dataset.code = f.code;
      root.querySelector(left ? '.ds__list--conf' : '.ds__list--sel').append(li);
      return {
        li, kind, name: v.name, field,
        box: li.querySelector('.ds-box'),
        tick: li.querySelector('.ds-tick'),
        blank: li.querySelector('.ds__blank'),
      };
    });
    const rowByName = new Map(rows.map((r) => [r.name, r]));

    // Status zone: one panel per step (flow: all but the ghost, stacked)
    zone.innerHTML = `
      <div class="ds__panel ds__panel--count">
        <p class="ds__big"><span class="ds__bignum"></span> <span class="ds__bigunit" data-s="variables"></span></p>
        <p class="ds__sub" data-z="split"></p>
      </div>
      <div class="ds__panel ds__panel--check">
        <p class="ds__counter mono" data-z="checked"></p>
        <p class="ds__legend">${markSvg('direct')}<span data-z="direct"></span></p>
        <p class="ds__legend">${markSvg('derivable')}<span data-z="derivable"></span></p>
      </div>
      <div class="ds__panel ds__panel--gap">
        <div class="ds__ghost">
          <span class="tag tag--illustration" data-s="tag"></span>
          <p class="ds__ghostrow">${GAP_MARK}<span data-s="ghost"></span></p>
        </div>
        <div class="ds__state">
          <p class="ds__statekick" data-s="inRun"></p>
          <p class="ds__staterow">${markSvg('direct')}<span class="ds__statetext" data-z="state"></span></p>
          <p class="ds__sub" data-z="stateSub"></p>
        </div>
      </div>
      <div class="ds__panel ds__panel--ref">
        <p class="ds__of" data-z="of"></p>
        <p class="ds__sub" data-s="ofSub"></p>
        <div class="ds__dots" role="list"></div>
        <div class="ds__foot">
          <p class="ds__missed"><span class="ds__missedlabel" data-s="missed"></span> <span class="ds__missednames"></span></p>
          <p class="ds__readout" data-z="readout" aria-live="polite"></p>
        </div>
      </div>`;
    const panels = [...zone.querySelectorAll('.ds__panel')];
    const ghost = zone.querySelector('.ds__ghost');
    const state = zone.querySelector('.ds__state');
    const missedEl = zone.querySelector('.ds__missed');
    zone.querySelector('.ds__bignum').textContent = COUNTS.n;
    const zt = (k) => zone.querySelector(`[data-z="${k}"]`);
    const dotsBox = zone.querySelector('.ds__dots');
    let mRank = 0;
    const dots = REFS.map((ref) => {
      const sda = MATCHES.get(ref);
      const b = el('button', `ds__dot${sda ? ' is-match' : ''}`);
      b.type = 'button';
      b.setAttribute('role', 'listitem');
      b.dataset.ref = ref;
      dotsBox.append(b);
      return { b, ref, sda, rank: sda ? mRank++ : -1 };
    });
    zone.querySelector('.ds__missednames').textContent = MISSED.join(' · ');

    /* --------------------- one progress value per object ------------------ */
    // st.r: rows revealed (0..N+3, a 3-row stagger window)
    // st.p: the catalogue scan (0..N): scan line, ticks, fields, counter
    // st.d: the human-list dots turned on (0..MATCHED_N), then missed names
    const st = { r: N + 3, p: 0, d: 0 };
    let geo = [];
    const measure = () => {
      const c = card.getBoundingClientRect();
      geo = rows.map((r) => {
        const b = r.li.getBoundingClientRect();
        return { x: b.left - c.left, y: b.top - c.top, w: b.width, h: b.height };
      });
    };

    const apply = () => {
      const s = STRINGS[lang] || STRINGS.en;
      let direct = 0, derivable = 0, checked = 0;
      const scanning = st.p > 0.001 && st.p < N - 0.001;
      const at = Math.min(N - 1, Math.floor(st.p));
      rows.forEach((r, k) => {
        const t = clamp((st.r - k) / 3);
        r.li.style.opacity = t;
        r.li.style.transform = t < 1 ? `translateY(${((1 - t) * 6).toFixed(2)}px)` : '';
        const u = clamp((st.p - k - 0.3) / 0.5);
        r.tick.style.strokeDashoffset = String(1 - u);
        const on = u > 0.5;
        r.li.classList.toggle('is-on', on);
        r.field.style.opacity = u;
        r.blank.style.opacity = 1 - u;
        r.li.classList.toggle('is-scan', scanning && k === at);
        if (on) { checked += 1; if (r.kind === 'derivable') derivable += 1; else direct += 1; }
      });
      if (scanning && geo[at]) {
        const g = geo[at];
        const f = st.p - at;
        scan.style.opacity = 1;
        scan.style.transform = `translate(${g.x.toFixed(1)}px, ${(g.y + f * g.h).toFixed(1)}px)`;
        scan.style.width = `${g.w}px`;
      } else {
        scan.style.opacity = 0;
      }
      zt('checked').textContent = s.checked(checked, N);
      zt('direct').textContent = s.direct(direct);
      zt('derivable').textContent = s.derivable(derivable);
      dots.forEach((d) => d.b.classList.toggle('is-on', d.sda != null && st.d > d.rank + 0.5));
      missedEl.style.opacity = clamp(st.d - (MATCHED_N - 1));
    };

    /* ------------------------------ text ------------------------------ */
    const writeText = () => {
      const s = STRINGS[lang] || STRINGS.en;
      root.setAttribute('aria-label', s.summary);
      root.querySelectorAll('[data-s]').forEach((e) => { e.textContent = s[e.dataset.s]; });
      zt('split').textContent = s.split(COUNTS.conf, COUNTS.sel);
      zt('state').textContent = NOTHING_CHANGED ? s.stateOk : s.stateGap(MISSING);
      zt('stateSub').textContent = NOTHING_CHANGED ? s.stateOkSub(N) : '';
      zt('of').innerHTML = s.of(MATCHED_N, REF_SIZE);
      rows.forEach((r) => {
        r.field.textContent = r.kind === 'derivable' ? s.derivableRow : r.field.dataset.short;
        if (r.kind === 'derivable') r.field.dataset.after = r.field.dataset.short;
      });
      dots.forEach((d) => d.b.setAttribute('aria-label', d.sda ? s.link(d.ref, d.sda) : s.missedRef(d.ref)));
      dotsBox.title = s.hint;
      writeReadout();
      const cap = (k, tag) => {
        const e = el(tag, 'viz-caption', '<span class="viz-caption__step"></span><span class="viz-caption__title"></span><span class="viz-caption__text"></span>');
        e.children[0].textContent = `${k + 1} / ${STEPS}`;
        e.children[1].textContent = s.steps[k].title;
        e.children[2].textContent = s.steps[k].text;
        return e;
      };
      if (flow) {
        const ol = el('ol', 'viz-steps');
        s.steps.forEach((_, k) => ol.append(cap(k, 'li')));
        textBox.replaceChildren(ol);
      } else {
        const c = cap(step, 'div');
        c.setAttribute('aria-live', 'polite');
        textBox.replaceChildren(c);
      }
    };
    const writeReadout = () => {
      const s = STRINGS[lang] || STRINGS.en;
      const d = linked && dots.find((x) => x.ref === linked);
      const out = zt('readout');
      out.textContent = d ? (d.sda ? s.link(d.ref, d.sda) : s.missedRef(d.ref)) : '';
      zone.classList.toggle('is-linking', !!d);
    };

    /* ---------------------- hover / focus linking ---------------------- */
    const setLinked = (ref) => {
      linked = ref;
      const d = ref && dots.find((x) => x.ref === ref);
      const names = new Set(d && d.sda ? d.sda : []);
      rows.forEach((r) => r.li.classList.toggle('is-linked', names.has(r.name)));
      dots.forEach((x) => x.b.classList.toggle('is-linked', x.ref === ref));
      writeReadout();
    };
    const onOver = (e) => { const b = e.target.closest('.ds__dot'); if (b) setLinked(b.dataset.ref); };
    const onOut = (e) => { if (!dotsBox.contains(e.relatedTarget)) setLinked(null); };
    dotsBox.addEventListener('pointerover', onOver);
    dotsBox.addEventListener('pointerout', onOut);
    dotsBox.addEventListener('focusin', onOver);
    dotsBox.addEventListener('focusout', onOut);

    /* ------------------------------ fit ------------------------------ */
    // Row height decides type size; the largest mounts also show the
    // dataset code in front of the field name
    const fit = () => {
      if (!flow) {
        const h = rows[0].li.getBoundingClientRect().height;
        const size = h >= 46 ? 'l' : h >= 36 ? 'm' : 's';
        if (root.dataset.size !== size) {
          root.dataset.size = size;
          rows.forEach((r) => {
            const code = r.field.dataset.code;
            r.field.dataset.prefix = size === 'l' && code ? `${code} · ` : '';
          });
        }
      }
      measure();
      apply();
    };
    const ro = 'ResizeObserver' in window ? new ResizeObserver(fit) : null;
    ro?.observe(root);

    /* ----------------------------- render ----------------------------- */
    const set = (e, v) => { if (gsap) gsap.set(e, v); else Object.entries(v).forEach(([k, x]) => { e.style[k === 'autoAlpha' ? 'opacity' : k] = x; if (k === 'autoAlpha') e.style.visibility = x ? 'visible' : 'hidden'; }); };
    const target = (i) => ({ r: N + 3, p: i >= 1 ? N : 0, d: i >= 3 ? MATCHED_N : 0 });
    const panelOn = (k, i) => (flow ? true : k === i);

    const render = (i, { animate = false, from = null } = {}) => {
      const prev = step;
      step = i;
      writeText();
      tl?.kill();
      tl = null;
      if (i !== 3) setLinked(null);
      root.dataset.step = String(i);
      set(card, { opacity: 1 });
      // Settled state of every object
      const settle = () => {
        Object.assign(st, target(i));
        panels.forEach((p, k) => set(p, { autoAlpha: panelOn(k, i) ? 1 : 0, y: 0 }));
        set(ghost, { autoAlpha: flow ? 0 : 1, y: 0 });
        set(state, { autoAlpha: 1, y: 0 });
        apply();
      };
      if (!gsap || !animate) { settle(); return; }
      if (rm) {
        settle();
        tl = gsap.fromTo(card, { opacity: 0.25 }, { opacity: 1, duration: 0.35, ease: 'none' });
        return;
      }
      if (from) Object.assign(st, from);
      const goal = target(i);
      tl = gsap.timeline();
      // Rows (entering from above): staggered by one progress value
      if (st.r !== goal.r) tl.to(st, { r: goal.r, duration: 1.2, ease: 'power2.out', onUpdate: apply }, 0);
      // The catalogue scan: forwards it sweeps the list; backwards it rewinds
      if (st.p !== goal.p) {
        const fwd = goal.p > st.p;
        tl.to(st, { p: goal.p, duration: fwd ? 1.6 : 0.8, ease: fwd ? 'power1.inOut' : 'power3.out', onUpdate: apply }, fwd ? 0.25 : 0);
      }
      // Human-list dots
      if (st.d !== goal.d) {
        const fwd = goal.d > st.d;
        tl.to(st, { d: goal.d, duration: fwd ? 1.0 : 0.5, ease: 'power2.out', onUpdate: apply }, fwd ? 0.5 : 0);
      }
      // Status zone: crossfade from the old panel to the new one (flow
      // mode stacks every panel, settled)
      if (flow) {
        panels.forEach((p) => set(p, { autoAlpha: 1, y: 0 }));
        set(ghost, { autoAlpha: 0, y: 0 });
        set(state, { autoAlpha: 1, y: 0 });
        tl.eventCallback('onComplete', () => { tl = null; });
        return;
      }
      panels.forEach((p, k) => {
        if (k === i) return;
        tl.to(p, { autoAlpha: 0, y: 0, duration: 0.3, ease: 'power2.out' }, 0);
      });
      const inP = panels[i];
      if (i === 2) {
        // Ghost row first (illustration), then the true statement for this run
        tl.fromTo(inP, { autoAlpha: 1, y: 0 }, { autoAlpha: 1, y: 0, duration: 0.01 }, 0.25);
        tl.fromTo(ghost, { autoAlpha: 0, y: 8 }, { autoAlpha: 1, y: 0, duration: 0.7, ease: 'power3.out' }, 0.3);
        tl.fromTo(state, { autoAlpha: 0, y: 8 }, { autoAlpha: 1, y: 0, duration: 0.8, ease: 'power3.out' }, 1.15);
      } else {
        set(ghost, { autoAlpha: 1, y: 0 });
        set(state, { autoAlpha: 1, y: 0 });
        const was = prev === i ? 1 : 0;
        tl.fromTo(inP, { autoAlpha: was, y: was ? 0 : 8 }, { autoAlpha: 1, y: 0, duration: 0.7, ease: 'power3.out' }, 0.25);
      }
      tl.eventCallback('onComplete', () => { tl = null; });
    };

    render(step);
    fit();

    return {
      steps: STEPS,
      enter({ direction, step: s, immediate }) {
        // From above at step 0 (or flow scrolling into view): rows appear in
        // order. Otherwise the requested state, settled.
        const fromStart = !immediate && direction > 0 && gsap && !rm && (flow || s === 0);
        measure();
        if (fromStart) {
          step = -1;
          render(s, { animate: true, from: { r: 0, p: 0, d: 0 } });
        } else {
          render(s);
        }
        fit();
      },
      goToStep(i, { immediate } = {}) {
        render(i, { animate: !immediate && Math.abs(i - step) === 1 });
      },
      leave() {
        tl?.progress(1);
        tl?.kill();
        tl = null;
        setLinked(null);
      },
      setLang(next) {
        lang = next;
        writeText();
        fit();
      },
      destroy() {
        tl?.kill();
        ro?.disconnect();
        dotsBox.removeEventListener('pointerover', onOver);
        dotsBox.removeEventListener('pointerout', onOut);
        dotsBox.removeEventListener('focusin', onOver);
        dotsBox.removeEventListener('focusout', onOut);
        root.replaceChildren();
      },
    };
  },
};
