// 조회 화면 (테마팩 / 이벤트 / 에고 기프트)
import { esc, matches } from './util.js';
import {
  MODES, RESULT_LABEL, COMPARE, FAVOR, packModes, normEntry, inMode, condInfo, bestTargets, isHelpfulBonus, formatBonus,
  eventBestConds, eventGiftIds, walkChoices, condKey, appliedBonus, successChance, headsFromSp,
  bestSkillChance, rankIdentities,
} from './model.js';

let db;
let mode = 'all';
let app;

// 목록 화면의 검색어/필터는 상세 화면에 다녀와도 유지
const ui = {
  packs: { q: '', f: null },
  events: { q: '', f: null },
  gifts: { q: '', f: null },
};

/** 현재 화면의 판정 영역을 다시 그리는 함수 (판정이 없는 화면이면 null). 편성 패널에서 호출 */
let activeRefresh = null;

export function setContext(ctx) {
  ({ db, mode, app } = ctx);
  activeRefresh = null;
}

/* ---------------- 성공 확률 계산기 · 내 편성 ---------------- */
// 거울 던전에서는 수감자마다 인격 1개(총 12명)를 쓰므로, 현재 편성과 수감자별 정신력으로 계산한다.

const CALC_KEY = 'limbus-calc';
const TEAM_KEY = 'limbus-team';
const SP_MIN = -45;
const SP_MAX = 45;
const MANUAL_FIELDS = [
  ['base', '기본 수치'],
  ['coins', '코인 수'],
  ['power', '코인 위력 (앞면당)'],
];
/** 인격/스킬에서 자동으로 판단되는 조건 종류 (나머지는 체크박스로 지정) */
const AUTO_KINDS = new Set(['sin', 'sinner', 'attack']);
const kindOf = (key) => key.split(':')[0];

const loadJson = (key, def) => {
  try {
    return { ...def, ...JSON.parse(localStorage.getItem(key)) };
  } catch {
    return def;
  }
};
const calc = loadJson(CALC_KEY, { mode: 'team', sp: 0, active: [], open: false });
if (calc.mode !== 'manual') calc.mode = 'team';
/** 수감자 키 → { identity, sp, off } */
const team = loadJson(TEAM_KEY, {});

const saveCalc = () => localStorage.setItem(CALC_KEY, JSON.stringify(calc));
const saveTeam = () => localStorage.setItem(TEAM_KEY, JSON.stringify(team));
const isManual = () => calc.mode === 'manual';
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const clampSp = (v) => Math.max(SP_MIN, Math.min(SP_MAX, Math.round(Number(v) || 0)));

const sinners = () => db.conditions.filter((c) => c.kind === 'sinner');
const sinnerName = (key) => db.condByRef.get(`sinner:${key}`)?.name ?? key;
const identitiesOf = (key) => db.identities.filter((i) => i.sinner === key);
/** 편성된 인격 (저장값이 없거나 사라졌으면 첫 인격 = 보통 기본 인격) */
const teamIdentity = (key) => db.identityById.get(team[key]?.identity) ?? identitiesOf(key)[0];
const teamSp = (key) => clampSp(team[key]?.sp);
const teamMembers = () => sinners()
  .filter((s) => !team[s.key]?.off).map((s) => teamIdentity(s.key)).filter(Boolean);

function calcReady() {
  if (isManual()) return MANUAL_FIELDS.every(([k]) => num(calc[k])) && calc.coins >= 0 && calc.coins <= 20;
  return teamMembers().length > 0;
}

/** 체크박스로 켜진 조건 (편성 모드에서는 자동 판단 종류 제외) */
function extraFacts() {
  return isManual() ? calc.active : calc.active.filter((k) => !AUTO_KINDS.has(kindOf(k)));
}

function fmtPct(p) {
  const v = p * 100;
  if (v >= 99.95) return '100%';
  if (v > 0 && v < 0.1) return '<0.1%';
  return `${v < 10 && v > 0 ? v.toFixed(1) : Math.round(v)}%`;
}

const probClass = (p) => (p >= 0.7 ? 'hi' : p <= 0.3 ? 'lo' : 'mid');
const bonusNote = (bonus) => (bonus ? ` ${formatBonus(bonus)}` : '');
const skillShort = (s) => s.name.match(/^\d스킬/)?.[0] ?? s.name;

/** 성공값 칸: 직접 입력이면 그 수치로, 편성이면 가장 높은 수감자의 확률 */
function probHtml(check, t) {
  if (!calcReady() || typeof t.value !== 'number') return '';
  if (isManual()) {
    const facts = new Set(calc.active);
    if (t.cond?.startsWith('sin:')) facts.add(t.cond);
    const bonus = appliedBonus(check, facts);
    const p = successChance(check, t, { ...calc, heads: headsFromSp(calc.sp) }, bonus);
    return `<span class="prob ${probClass(p)}">${fmtPct(p)}${bonus ? `<small>${bonusNote(bonus)}</small>` : ''}</span>`;
  }
  let best = null;
  for (const idt of teamMembers()) {
    const r = bestSkillChance(check, t, idt, teamSp(idt.sinner), extraFacts());
    if (r && (!best || r.p > best.p)) best = { ...r, idt };
  }
  if (!best) return '<span class="prob na">해당 스킬 없음</span>';
  return `<span class="prob ${probClass(best.p)}" title="${esc(best.idt.name)} ${esc(best.skill.name)}">${fmtPct(best.p)}<small> ${esc(sinnerName(best.idt.sinner))}${bonusNote(best.bonus)}</small></span>`;
}

/** 판정별 내 편성 순위 (상위 4명 + 나머지 접기) */
function recommendHtml(check) {
  if (isManual() || !check.targets?.length) return '';
  const members = teamMembers();
  if (!members.length) return '';
  const rows = rankIdentities(check, members, (i) => teamSp(i.sinner), extraFacts());
  const missing = members.length - rows.length;
  const chip = (r, top) => `
    <span class="rec ${top ? 'top' : ''}" title="${esc(r.identity.name)} · ${esc(r.skill.name)}">
      <b>${esc(sinnerName(r.identity.sinner))}</b>
      <small class="muted">${esc(skillShort(r.skill))} · ${esc(condInfo(db, r.target).name)}${bonusNote(r.bonus)}</small>
      <b class="prob ${probClass(r.p)}">${fmtPct(r.p)}</b></span>`;
  const head = rows.slice(0, 4);
  const rest = rows.slice(4);
  return `
    <div class="recommend">
      <span class="label">내 편성 추천</span>
      ${head.map((r, i) => chip(r, i === 0 && r.p > 0)).join('') || '<span class="muted small">판정할 수 있는 수감자 없음</span>'}
      ${rest.length ? `<details class="rec-more"><summary class="muted small">나머지 ${rest.length}명</summary>
        ${rest.map((r) => chip(r, false)).join('')}</details>` : ''}
      ${missing ? `<span class="muted small">해당 속성 스킬 없음 ${missing}명</span>` : ''}
    </div>`;
}

function teamTableHtml() {
  return sinners().map((s) => {
    const cur = teamIdentity(s.key);
    const off = Boolean(team[s.key]?.off);
    return `
      <div class="team-row ${off ? 'off' : ''}">
        <label class="toggle" title="출전 여부"><input type="checkbox" data-team-on="${esc(s.key)}" ${off ? '' : 'checked'}><b>${esc(s.name)}</b></label>
        <select data-team-idt="${esc(s.key)}" title="${esc(cur?.name ?? '')}">${identitiesOf(s.key).map((i) =>
          `<option value="${esc(i.id)}" ${cur?.id === i.id ? 'selected' : ''}>${esc(i.name)}${i.rarity ? ` (${esc(i.rarity)})` : ''}</option>`).join('')}</select>
        <input class="sp" type="number" min="${SP_MIN}" max="${SP_MAX}" step="1" data-team-sp="${esc(s.key)}" value="${teamSp(s.key)}" title="정신력 (${SP_MIN}~${SP_MAX})">
      </div>`;
  }).join('');
}

const teamCountText = () => `출전 ${teamMembers().length}명`;

function calcStateText() {
  if (isManual()) return calcReady() ? '' : '수치를 입력하세요';
  return teamCountText();
}

/**
 * 화면 오른쪽 편성 패널. 데이터가 바뀔 때만 다시 그린다.
 * 변경 시 현재 화면의 판정 확률을 즉시 갱신
 */
export function mountTeam(el, ctx) {
  ({ db } = ctx);
  el.innerHTML = `
    <div class="team-panel-head">
      <b>내 편성</b> <span class="muted small" id="teamCount">${teamCountText()}</span>
      <button type="button" class="team-close" data-team-close aria-label="닫기">✕</button>
    </div>
    <div class="team-row team-head muted small"><span>출전</span><span>인격</span><span>정신력</span></div>
    <div class="team">${teamTableHtml()}</div>
    <div class="ed-actions"><button type="button" class="btn-small" data-team-reset>정신력 모두 0</button></div>
    <p class="muted small">이벤트 판정의 성공 확률과 추천에 바로 반영됩니다.
      수감자마다 편성 인격의 기본 스킬(1~3)과 자기 정신력(앞면 확률 = 50% + 정신력)으로 계산합니다.
      편성은 이 브라우저에 저장됩니다.</p>`;

  const teamEntry = (key) => (team[key] ??= {});
  const changed = () => {
    saveTeam();
    el.querySelector('#teamCount').textContent = teamCountText();
    activeRefresh?.();
  };

  el.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t.dataset.teamIdt) {
      teamEntry(t.dataset.teamIdt).identity = t.value;
      t.title = t.selectedOptions[0]?.text ?? '';
    } else if (t.dataset.teamOn) {
      if (t.checked) delete teamEntry(t.dataset.teamOn).off;
      else teamEntry(t.dataset.teamOn).off = true;
      t.closest('.team-row').classList.toggle('off', !t.checked);
    } else return;
    changed();
  });
  el.addEventListener('input', (ev) => {
    const t = ev.target;
    if (!t.dataset.teamSp) return;
    teamEntry(t.dataset.teamSp).sp = clampSp(t.value);
    changed();
  });
  // 입력을 마치면 범위 밖 값을 보정해서 표시
  el.addEventListener('focusout', (ev) => {
    const t = ev.target;
    if (t.dataset.teamSp) t.value = teamSp(t.dataset.teamSp);
  });
  el.addEventListener('click', (ev) => {
    if (!ev.target.closest('[data-team-reset]')) return;
    for (const s of sinners()) teamEntry(s.key).sp = 0;
    el.querySelectorAll('[data-team-sp]').forEach((i) => { i.value = 0; });
    changed();
  });
}

/** checks: 현재 화면에 표시되는 판정 목록 (체크박스로 켜는 보정 조건 수집용) */
function calcPanel(checks) {
  const toggles = [...new Set(checks.flatMap((c) => (c.bonuses ?? []).map(condKey)))]
    .filter((k) => (isManual() ? kindOf(k) !== 'sin' : !AUTO_KINDS.has(kindOf(k))));
  return `
    <div class="calc card" id="calc">
      <div class="calc-mode">
        <span class="muted small">확률 기준</span>
        <label><input type="radio" name="calc-mode" data-calc-mode value="team" ${isManual() ? '' : 'checked'}> 내 편성</label>
        <label><input type="radio" name="calc-mode" data-calc-mode value="manual" ${isManual() ? 'checked' : ''}> 수치 직접 입력</label>
        <span class="muted small" id="calcState">${esc(calcStateText())}</span>
      </div>
      ${isManual() ? `
        <div class="calc-grid">
          ${MANUAL_FIELDS.map(([k, label]) => `
            <label class="field"><span>${label}</span>
              <input type="number" step="any" data-calc="${k}" value="${esc(calc[k] ?? '')}"></label>`).join('')}
          <label class="field"><span>정신력 (앞면 ${headsFromSp(calc.sp)}%)</span>
            <input type="number" min="${SP_MIN}" max="${SP_MAX}" step="1" data-calc="sp" value="${esc(calc.sp ?? 0)}"></label>
        </div>
        <p class="muted small">수치 = 기본 수치 + 앞면 수 × 코인 위력 + 보정. 7죄 보정은 해당 속성 칸에 자동 적용, 그 외 보정은 체크한 경우만 적용됩니다.</p>` : ''}
      ${toggles.length ? `
        <div class="calc-toggles"><span class="muted small">해당하는 조건</span>
          ${toggles.map((k) => `
            <label class="toggle"><input type="checkbox" data-active="${esc(k)}" ${calc.active.includes(k) ? 'checked' : ''}>${refBadge(k)}</label>`).join('')}
        </div>` : ''}
    </div>`;
}

/** 계산 기준이 바뀌면 판정 영역(#checks)을 다시 그린다. 편성 패널도 같은 함수로 갱신 */
function wireCalc(checks, renderChecks) {
  const panel = app.querySelector('#calc');
  const target = app.querySelector('#checks');
  if (!target) return;
  const refresh = () => {
    target.innerHTML = renderChecks();
    const st = app.querySelector('#calcState');
    if (st) st.textContent = calcStateText();
  };
  activeRefresh = refresh;
  if (!panel) return;

  panel.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el.dataset.calcMode !== undefined) {
      calc.mode = el.value;
      saveCalc();
      panel.outerHTML = calcPanel(checks);
      wireCalc(checks, renderChecks);
      target.innerHTML = renderChecks();
      return;
    }
    if (!el.dataset.active) return;
    const set = new Set(calc.active);
    if (el.checked) set.add(el.dataset.active);
    else set.delete(el.dataset.active);
    calc.active = [...set];
    saveCalc();
    refresh();
  });

  panel.addEventListener('input', (ev) => {
    const el = ev.target;
    if (el.type !== 'number' || !el.dataset.calc) return;
    const key = el.dataset.calc;
    calc[key] = el.value.trim() === '' ? (key === 'sp' ? 0 : undefined) : Number(el.value);
    if (key === 'sp') el.previousElementSibling.textContent = `정신력 (앞면 ${headsFromSp(calc.sp)}%)`;
    saveCalc();
    refresh();
  });
}

/* ---------------- 공용 조각 ---------------- */

const img = (src, cls = 'thumb') => (src ? `<img class="${cls}" src="${esc(src)}" alt="" loading="lazy">` : '');

const link = {
  pack: (p) => `<a href="#/pack/${encodeURIComponent(p.id)}">${esc(p.name)}</a>`,
  event: (e) => `<a href="#/event/${encodeURIComponent(e.id)}">${esc(e.name)}</a>`,
  gift: (g) => `<a class="tag" href="#/gift/${encodeURIComponent(g.id)}">${img(g.image, 'icon')}${esc(g.name)}</a>`,
};

const floorsText = (p) => (p.floors ?? []).map((f) => `${f}층`).join(' · ');

function modeBadges(modes) {
  if (modes.length === Object.keys(MODES).length) return '';
  return modes.map((m) => `<span class="mode mode-${m}">${MODES[m]}${modes.length === 1 ? ' 전용' : ''}</span>`).join('');
}

function condBadge(t) {
  const ci = condInfo(db, t);
  if (ci.color) return `<span class="sin" style="--c:${ci.color}">${esc(ci.name)}</span>`;
  return `<span class="tag cond-${ci.kind}" title="${esc(ci.kindLabel)}">${img(ci.image, 'icon')}${esc(ci.name)}</span>`;
}

function refBadge(ref) {
  return ref.startsWith('custom:') ? condBadge({ label: ref.slice(7) }) : condBadge({ cond: ref });
}

function sortConds(list) {
  // 종류별(죄악 → 수감자 → 공격 유형 → 특수) 정렬, 같은 종류 안에서는 등록 순서
  const kindOrder = [...Object.keys(db.kinds), 'custom', 'unknown'];
  const condOrder = (t) => (t.cond ? db.conditions.findIndex((c) => `${c.kind}:${c.key}` === t.cond) : 9999);
  return [...list].sort((a, b) =>
    kindOrder.indexOf(condInfo(db, a).kind) - kindOrder.indexOf(condInfo(db, b).kind) || condOrder(a) - condOrder(b));
}

function checkHtml(check) {
  if (!check) return '';
  const best = new Set(bestTargets(check));
  const cmp = COMPARE[check.compare] ?? '?';
  const bonuses = check.bonuses ?? [];
  const sinCount = db.conditions.filter((c) => c.kind === 'sin').length;
  const partial = check.favor && (check.targets ?? []).length < sinCount;
  return `
    <div class="check">
      <div class="check-head">
        <span class="label">${check.favor ? `<b class="favor-${check.favor}">${FAVOR[check.favor]} 판정</b> · ` : '판정 · '}수치가 성공값 <b class="cmp">${cmp}</b>이면 성공</span>
        ${best.size ? '<span class="muted small">★ 가장 유리</span>' : ''}
      </div>
      <div class="targets">
        ${sortConds(check.targets ?? []).map((t) => `
          <div class="target ${best.has(t) ? 'best' : ''} ${check.favor === 'bad' ? 'unfavorable' : ''}">
            ${condBadge(t)}<b>${esc(t.value)}</b>${probHtml(check, t)}
          </div>`).join('')}
      </div>
      ${partial ? '<div class="muted small">나열되지 않은 속성의 성공값은 미확인</div>' : ''}
      ${bonuses.length ? `
        <div class="bonuses">
          <span class="label">추가 보정</span>
          ${sortConds(bonuses).map((b) => `
            <span class="bonus ${isHelpfulBonus(check, b) ? 'good' : 'bad'}">${condBadge(b)}<b>${esc(formatBonus(b.value))}</b></span>`).join('')}
        </div>` : ''}
      ${check.note ? `<div class="muted small">${esc(check.note)}</div>` : ''}
      ${recommendHtml(check)}
    </div>`;
}

const chanceHtml = (r) => (r.chance != null ? `<span class="chance">${esc(r.chance)}%</span>` : '');

function resultsHtml(results) {
  if (!results?.length) return '';
  return `<ul class="results">${results.map((r) => `
    <li class="${esc(r.type)}">
      <span class="result-type">${esc(RESULT_LABEL[r.type] ?? r.type)}</span>${chanceHtml(r)}
      <span class="result-text">${esc(r.text)}</span>
      ${r.gifts?.length ? `<div class="gift-links">${r.gifts
        .map((g) => db.giftById.get(g)).filter(Boolean).map(link.gift).join('')}</div>` : ''}
    </li>`).join('')}</ul>`;
}

function choiceTreeHtml(choices) {
  return (choices ?? []).map((c) => `
    <div class="choice">
      <div class="choice-label">${esc(c.label)}</div>
      ${c.hint ? `<div class="hint muted small">${esc(c.hint)}</div>` : ''}
      ${checkHtml(c.check)}
      ${resultsHtml(c.results)}
      ${c.choices?.length ? `<div class="sub">${choiceTreeHtml(c.choices)}</div>` : ''}
    </div>`).join('');
}

/** 현재 모드에서 이벤트가 등장하는 테마팩 */
function eventPacks(eventId) {
  return (db.appearances.get(eventId) ?? []).filter((a) => inMode(a.modes, mode));
}

function eventVisible(e) {
  if (e.common) return true;
  const apps = db.appearances.get(e.id) ?? [];
  return mode === 'all' || apps.some((a) => inMode(a.modes, mode));
}

const COMMON_TEXT = '모든 테마팩 (공용 이벤트)';
const commonBadge = '<span class="tag common">공용</span>';

/* ---------------- 목록 공용 ---------------- */

function listView(o) {
  const st = ui[o.key];
  app.innerHTML = `
    <div class="toolbar">
      <input type="search" id="q" placeholder="${esc(o.placeholder)}" value="${esc(st.q)}" autocomplete="off">
      ${o.filters.length ? `<div class="chips">${o.filters.map((f, i) => `
        <button class="chip" data-i="${i}" ${f.color ? `style="--c:${f.color}"` : ''}>${esc(f.label)}</button>`).join('')}
      </div>` : ''}
    </div>
    <p class="count" id="count"></p>
    <ul class="list" id="list"></ul>`;

  const listEl = app.querySelector('#list');
  const countEl = app.querySelector('#count');
  const chips = [...app.querySelectorAll('.chip')];

  const update = () => {
    chips.forEach((c) => c.classList.toggle('on', o.filters[c.dataset.i].value === st.f));
    const shown = o.items.filter((it) =>
      matches(o.haystack(it), st.q) && (st.f == null || o.filterFn(it, st.f)));
    countEl.textContent = `${shown.length}개`;
    listEl.innerHTML = shown.length
      ? shown.map((it) => `<li>${o.renderItem(it)}</li>`).join('')
      : '<li class="muted">검색 결과가 없습니다.</li>';
  };

  app.querySelector('#q').addEventListener('input', (e) => { st.q = e.target.value; update(); });
  chips.forEach((c) => c.addEventListener('click', () => {
    const v = o.filters[c.dataset.i].value;
    st.f = st.f === v ? null : v;
    update();
  }));
  update();
}

const itemLink = (href, image, inner) => `
  <a class="item" href="${href}">${img(image)}<div class="item-body">${inner}</div></a>`;

/* ---------------- 테마팩 ---------------- */

export function packList() {
  const packs = db.packs.filter((p) => inMode(packModes(p), mode));
  const groups = [...new Set(packs.map((p) => p.group).filter(Boolean))];
  const floors = [...new Set(packs.flatMap((p) => p.floors ?? []))].sort((a, b) => a - b);
  listView({
    key: 'packs',
    placeholder: '테마팩 이름 검색 (초성 가능)',
    filters: [
      ...groups.map((g) => ({ value: `g:${g}`, label: g })),
      ...floors.map((f) => ({ value: `f:${f}`, label: `${f}층` })),
    ],
    items: packs,
    haystack: (p) => [p.name, p.group, ...(p.aliases ?? [])].join(' '),
    filterFn: (p, f) => (f.startsWith('g:') ? p.group === f.slice(2) : (p.floors ?? []).includes(Number(f.slice(2)))),
    renderItem: (p) => {
      const n = (p.events ?? []).filter((en) => inMode(normEntry(en, p).modes, mode)).length;
      return itemLink(`#/pack/${encodeURIComponent(p.id)}`, p.image, `
        <div class="item-title">${esc(p.name)} ${modeBadges(packModes(p))}</div>
        <div class="item-sub muted small">${p.group ? `<span>${esc(p.group)}</span>` : ''}<span>${floorsText(p)}</span><span>전용 이벤트 ${n}개</span></div>`);
    },
  });
}

export function packDetail(id) {
  const p = db.packById.get(id);
  if (!p) return notFound('테마팩');
  const entries = (p.events ?? [])
    .map((en) => normEntry(en, p))
    .filter((en) => inMode(en.modes, mode))
    .map((en) => ({ ...en, event: db.eventById.get(en.id) }))
    .filter((en) => en.event);

  app.innerHTML = `
    <a class="back" href="#/packs">← 테마팩 목록</a>
    <article class="detail">
      ${img(p.image, 'hero')}
      <h2>${esc(p.name)} ${modeBadges(packModes(p))}</h2>
      <div class="muted small">${[p.group, floorsText(p)].filter(Boolean).map(esc).join(' · ')}</div>
      ${p.note ? `<p class="desc">${esc(p.note)}</p>` : ''}

      <h3>전용 이벤트 (${entries.length})</h3>
      ${entries.map(({ event: e, modes }) => {
        const best = [...eventBestConds(e)];
        const gifts = eventGiftIds(e).map((g) => db.giftById.get(g)).filter(Boolean);
        return `
          <div class="card">
            <div class="card-title">${link.event(e)} ${modeBadges(modes)}</div>
            ${best.length ? `<div class="item-sub"><span class="muted small">유리</span>${best.map(refBadge).join('')}</div>` : ''}
            ${gifts.length ? `<div class="gift-links">${gifts.map(link.gift).join('')}</div>` : ''}
          </div>`;
      }).join('') || '<p class="muted">등록된 전용 이벤트가 없습니다.</p>'}
      <p class="muted small">이 외에 <a href="#/events" data-common>공용 이벤트 ${db.events.filter((e) => e.common).length}개</a>가 모든 테마팩에서 등장합니다.</p>
    </article>`;
  app.querySelector('[data-common]')?.addEventListener('click', () => { ui.events.f = 'common'; });
}

/* ---------------- 이벤트 ---------------- */

export function eventList() {
  listView({
    key: 'events',
    placeholder: '이벤트 이름 검색 (초성 가능)',
    filters: [
      { value: 'common', label: '공용' },
      { value: 'exclusive', label: '테마팩 전용' },
      ...db.conditions.filter((c) => c.kind === 'sin')
        .map((c) => ({ value: `sin:${c.key}`, label: `${c.name} 유리`, color: c.color })),
    ],
    items: db.events.filter(eventVisible),
    haystack: (e) => [e.name, ...(e.aliases ?? []), ...eventPacks(e.id).map((a) => a.pack.name)].join(' '),
    filterFn: (e, f) => {
      if (f === 'common') return Boolean(e.common);
      if (f === 'exclusive') return !e.common;
      return eventBestConds(e).has(f);
    },
    renderItem: (e) => itemLink(`#/event/${encodeURIComponent(e.id)}`, e.image, `
      <div class="item-title">${esc(e.name)}</div>
      <div class="item-sub">
        ${[...eventBestConds(e)].map(refBadge).join('')}
        ${e.common ? commonBadge : `<span class="muted small">${eventPacks(e.id).map((a) => esc(a.pack.name)).join(', ')}</span>`}
      </div>`),
  });
}

export function eventDetail(id) {
  const e = db.eventById.get(id);
  if (!e) return notFound('이벤트');
  const apps = eventPacks(e.id);
  const checks = [];
  walkChoices(e.choices, (c) => { if (c.check) checks.push(c.check); });
  const renderChecks = () => choiceTreeHtml(e.choices) || '<p class="muted">등록된 선택지가 없습니다.</p>';

  app.innerHTML = `
    <a class="back" href="#/events">← 이벤트 목록</a>
    <article class="detail">
      ${img(e.image, 'hero')}
      <h2>${esc(e.name)} ${e.common ? commonBadge : ''}</h2>
      ${e.source || e.note ? `<div class="muted small">${[e.source, e.note].filter(Boolean).map(esc).join(' · ')}</div>` : ''}
      ${e.description ? `<p class="desc muted">${esc(e.description)}</p>` : ''}

      <h3>등장 테마팩${e.common ? '' : ` (${apps.length})`}</h3>
      ${e.common ? `<p>${COMMON_TEXT}</p>` : ''}
      ${apps.length
        ? `<ul class="list">${apps.map(({ pack: p, modes }) => `<li>${itemLink(
            `#/pack/${encodeURIComponent(p.id)}`, p.image, `
            <div class="item-title">${esc(p.name)} ${modeBadges(modes)}</div>
            <div class="muted small">${[p.group, floorsText(p)].filter(Boolean).map(esc).join(' · ')}</div>`)}</li>`).join('')}</ul>`
        : (e.common ? '' : '<p class="muted">등록된 테마팩이 없습니다.</p>')}

      <h3>선택지 및 판정</h3>
      ${checks.length ? calcPanel(checks) : ''}
      <div id="checks">${renderChecks()}</div>
    </article>`;
  wireCalc(checks, renderChecks);
}

/* ---------------- 에고 기프트 ---------------- */

const giftTags = (g) => `
  ${g.tier != null ? `<span class="tag">${esc(g.tier)}등급</span>` : ''}
  ${g.keyword ? `<span class="tag">${esc(g.keyword)}</span>` : ''}
  ${g.hardOnly ? '<span class="mode mode-hard">하드 한정</span>' : ''}
  ${g.extremeOnly ? '<span class="mode mode-hard">익스트림 한정</span>' : ''}`;

export function giftList() {
  const tiers = [...new Set(db.gifts.map((g) => g.tier).filter((t) => t != null))]
    .sort((a, b) => String(a).localeCompare(String(b), 'ko', { numeric: true }));
  listView({
    key: 'gifts',
    placeholder: '기프트 이름·키워드 검색 (초성 가능)',
    filters: tiers.map((t) => ({ value: t, label: `${t}등급` })),
    items: db.gifts.filter((g) => mode !== 'normal' || (!g.hardOnly && !g.extremeOnly)),
    haystack: (g) => [g.name, g.keyword, ...(g.aliases ?? [])].join(' '),
    filterFn: (g, t) => g.tier === t,
    renderItem: (g) => {
      const sources = (db.giftSources.get(g.id) ?? []).filter((s) => eventVisible(s.event));
      const n = new Set(sources.map((s) => s.event.id)).size;
      return itemLink(`#/gift/${encodeURIComponent(g.id)}`, g.image, `
        <div class="item-title">${esc(g.name)}</div>
        <div class="item-sub small">
          ${giftTags(g)}
          <span class="muted">${n ? `획득 이벤트 ${n}개` : '이벤트 획득처 없음'}</span>
        </div>`);
    },
  });
}

export function giftDetail(id) {
  const g = db.giftById.get(id);
  if (!g) return notFound('에고 기프트');

  const byEvent = new Map();
  for (const s of db.giftSources.get(g.id) ?? []) {
    if (!eventVisible(s.event)) continue;
    if (!byEvent.has(s.event.id)) byEvent.set(s.event.id, { event: s.event, rows: [] });
    byEvent.get(s.event.id).rows.push(s);
  }
  const allPacks = new Map();
  let fromCommon = false;
  for (const { event } of byEvent.values()) {
    if (event.common) fromCommon = true;
    for (const a of eventPacks(event.id)) allPacks.set(a.pack.id, a.pack);
  }
  const packsOf = (event) => (event.common ? COMMON_TEXT
    : eventPacks(event.id).map((a) => `${link.pack(a.pack)}${modeBadges(a.modes)}`).join(', ') || '없음');
  const checks = [...byEvent.values()].flatMap(({ rows }) => rows.map((r) => r.path.at(-1).check).filter(Boolean));
  const renderChecks = () => [...byEvent.values()].map(({ event, rows }) => `
    <div class="card">
      <div class="card-title">${link.event(event)}</div>
      ${rows.map(({ path, result }) => `
        <div class="path small">${path.map((c) => esc(c.label)).join(' <span class="muted">→</span> ')}
          <span class="muted">→</span> <b class="${esc(result.type)}">${esc(RESULT_LABEL[result.type] ?? result.type)}</b>${chanceHtml(result)}</div>
        ${checkHtml(path.at(-1).check)}`).join('')}
      <div class="muted small">테마팩: ${packsOf(event)}</div>
    </div>`).join('') || '<p class="muted">등록된 획득 경로가 없습니다.</p>';

  app.innerHTML = `
    <a class="back" href="#/gifts">← 기프트 목록</a>
    <article class="detail">
      <div class="gift-head">${img(g.image, 'gift-img')}
        <div>
          <h2>${esc(g.name)}</h2>
          <div class="item-sub small">${giftTags(g)}
            ${g.cost != null ? `<span class="tag">코스트 ${esc(g.cost)}</span>` : ''}
          </div>
          ${g.aliases?.length ? `<div class="muted small">${g.aliases.map(esc).join(' · ')}</div>` : ''}
        </div>
      </div>
      ${g.description ? `<p class="desc">${esc(g.description)}</p>` : ''}
      ${g.firstSeen || g.category ? `<div class="muted small">${[g.firstSeen && `첫 등장: ${g.firstSeen}`, g.category].filter(Boolean).map(esc).join(' · ')}</div>` : ''}

      <h3>등장 테마팩${fromCommon ? '' : ` (${allPacks.size})`}</h3>
      ${fromCommon ? `<p>${COMMON_TEXT}</p>` : ''}
      ${allPacks.size
        ? `<div class="item-sub">${[...allPacks.values()].map((p) => `<span class="tag">${link.pack(p)}</span>`).join('')}</div>`
        : (fromCommon ? '' : '<p class="muted">이벤트로 얻는 경로가 등록되어 있지 않습니다.</p>')}

      <h3>획득 경로 (${byEvent.size})</h3>
      ${checks.length ? calcPanel(checks) : ''}
      <div id="checks">${renderChecks()}</div>
    </article>`;
  wireCalc(checks, renderChecks);
}

export function notFound(what) {
  app.innerHTML = `<p class="muted">해당 ${what}을(를) 찾을 수 없습니다.</p><a href="#/packs">처음으로</a>`;
}
