// 데이터 편집기 (#/edit)
// 데이터를 메모리(draft)에 불러와 수정하고, GitHub 저장소에 커밋하거나 JSON으로 내려받는다.
import { esc, matches, getPath, setPath, newId } from './util.js';
import { FILES, MODES, ALL_MODES, RESULT_LABEL, COMPARE, fetchRaw, packModes, normEntry, walkChoices } from './model.js';
import { validate } from './validate.js';
import * as gh from './github.js';

const COLS = {
  packs: { file: 'themepacks', label: '테마팩', prefix: 'pack', view: 'pack' },
  events: { file: 'events', label: '이벤트', prefix: 'evt', view: 'event' },
  gifts: { file: 'gifts', label: '에고 기프트', prefix: 'gift', view: 'gift' },
  identities: { file: 'identities', label: '인격', prefix: 'idt', view: null },
};

let ed = null;            // { raw, shas, dirty:Set, source:'github'|'site' }
let version = 0;          // draft가 바뀔 때마다 증가 → 뷰어가 다시 인덱싱
let report = '';          // 저장 바 아래 메시지 (HTML)
let app;
let wired = false;
const fresh = new WeakSet();   // 이번 세션에 새로 만든 객체 (키 수정 허용)
const previews = new Map();    // 업로드 직후 이미지 미리보기 (배포 전)
const home = { col: 'events', q: '' };

/** 뷰어가 편집 중인 데이터를 미리 보여줄 수 있도록 공개 */
export const getDraft = () => (ed ? { raw: ed.raw, version, dirty: ed.dirty.size > 0 } : null);

window.addEventListener('beforeunload', (e) => {
  if (ed?.dirty.size) {
    e.preventDefault();
    e.returnValue = '';
  }
});

/* ------------------------------------------------------------------ */
/* 로드 / 저장                                                         */
/* ------------------------------------------------------------------ */

async function loadDraft() {
  if (gh.isConfigured()) {
    const files = await Promise.all(FILES.map((f) => gh.getFile(`data/${f}.json`)));
    const raw = {};
    const shas = {};
    FILES.forEach((f, i) => {
      if (!files[i]) throw new Error(`저장소에 data/${f}.json 파일이 없습니다.`);
      raw[f] = JSON.parse(files[i].text);
      shas[f] = files[i].sha;
    });
    ed = { raw, shas, dirty: new Set(), source: 'github' };
  } else {
    ed = { raw: await fetchRaw(), shas: {}, dirty: new Set(), source: 'site' };
  }
  version++;
}

function markDirty(file) {
  ed.dirty.add(file);
  version++;
  updateSaveBar();
}

function setReport(html) {
  report = html;
  updateSaveBar();
}

function reportHtml(errors, warnings) {
  const li = (arr, cls) => arr.map((m) => `<li class="${cls}">${esc(m)}</li>`).join('');
  if (!errors.length && !warnings.length) return '<span class="ok">문제 없음</span>';
  return `<b>${errors.length ? `오류 ${errors.length}건 — 수정 후 저장할 수 있습니다.` : '오류 없음'}</b>
    ${warnings.length ? `<span class="muted small"> (경고 ${warnings.length}건)</span>` : ''}
    <ul class="report">${li(errors, 'bad')}${li(warnings, 'warn')}</ul>`;
}

const fileText = (f) => `${JSON.stringify(ed.raw[f], null, 2)}\n`;

async function saveToGithub() {
  const { errors, warnings } = validate(ed.raw);
  if (errors.length) return setReport(reportHtml(errors, warnings));
  const files = [...ed.dirty];
  const msg = prompt('변경 내용 메모 (커밋 메시지)', `데이터 수정: ${files.join(', ')}`);
  if (msg === null) return;
  setReport('저장 중…');
  try {
    for (const f of files) {
      ed.shas[f] = await gh.putFile(`data/${f}.json`, gh.textToBase64(fileText(f)), ed.shas[f], msg || '데이터 수정');
      ed.dirty.delete(f);
    }
    setReport(`<span class="ok">저장 완료. 사이트 반영까지 1~2분 걸릴 수 있습니다.</span>
      ${warnings.length ? reportHtml([], warnings) : ''}`);
  } catch (e) {
    console.error(e);
    setReport(e.status === 409
      ? `<span class="bad">다른 편집자가 먼저 저장했습니다. 내 변경분을 "JSON 다운로드"로 백업한 뒤 "다시 불러오기" 후 다시 적용해 주세요.</span>`
      : `<span class="bad">저장 실패: ${esc(e.message)}</span>`);
  }
}

function download() {
  const files = ed.dirty.size ? [...ed.dirty] : FILES;
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([fileText(f)], { type: 'application/json' }));
    a.download = `${f}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}

/** 업로드 전 축소 (최대 512px, 가능하면 webp) */
async function resizeImage(file, max = 512) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/webp', 0.85));
  return { blob, ext: blob.type === 'image/webp' ? 'webp' : 'png' };
}

async function uploadImage(file, folder, name) {
  if (ed.source !== 'github') throw new Error('이미지 업로드는 GitHub 연결 후 사용할 수 있습니다.');
  const { blob, ext } = await resizeImage(file);
  const path = `images/${folder}/${name.replace(/[^\w.-]/g, '_')}.${ext}`;
  const sha = await gh.getSha(path);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  await gh.putFile(path, gh.bytesToBase64(bytes), sha, `이미지 업로드: ${path}`);
  previews.set(path, URL.createObjectURL(blob));
  return path;
}

/* ------------------------------------------------------------------ */
/* 저장 바                                                             */
/* ------------------------------------------------------------------ */

function saveBarHtml() {
  if (!ed) return '';
  const dirty = [...ed.dirty];
  const canSave = dirty.length && ed.source === 'github';
  return `
    <div class="savebar" id="savebar">
      <div class="savebar-inner">
        <span class="small grow">${dirty.length ? `변경됨: ${dirty.map((f) => `${f}.json`).join(', ')}` : '변경 없음'}</span>
        <button type="button" data-act="validate">검사</button>
        <button type="button" data-act="download">JSON 다운로드</button>
        <button type="button" class="primary" data-act="save" ${canSave ? '' : 'disabled'}>GitHub에 저장</button>
      </div>
      ${report ? `<div class="savebar-report">${report}</div>` : ''}
    </div>`;
}

function updateSaveBar() {
  const el = document.getElementById('savebar');
  if (el) el.outerHTML = saveBarHtml();
}

function onSaveBarClick(ev) {
  const b = ev.target.closest('#savebar [data-act]');
  if (!b) return;
  if (b.dataset.act === 'validate') {
    const { errors, warnings } = validate(ed.raw);
    setReport(reportHtml(errors, warnings));
  } else if (b.dataset.act === 'download') download();
  else if (b.dataset.act === 'save') saveToGithub();
}

/* ------------------------------------------------------------------ */
/* 라우팅                                                             */
/* ------------------------------------------------------------------ */

export async function editorRoute(parts, appEl) {
  app = appEl;
  if (!wired) {
    app.addEventListener('click', onSaveBarClick);
    wired = true;
  }
  const [, col, id] = parts;

  if (!ed) {
    app.innerHTML = '<p class="muted">편집용 데이터를 불러오는 중…</p>';
    try {
      await loadDraft();
    } catch (e) {
      console.error(e);
      report = `<span class="bad">불러오기 실패: ${esc(e.message)}</span>`;
      return renderHome();
    }
  }

  if (col === 'conditions') return renderConditions();
  if (COLS[col] && id) return renderItem(col, id);
  return renderHome();
}

/* ------------------------------------------------------------------ */
/* 편집 홈                                                             */
/* ------------------------------------------------------------------ */

function renderHome() {
  const s = gh.getSettings();
  const connected = gh.isConfigured();
  app.innerHTML = `
    <div class="editor">
      <h2>데이터 편집</h2>

      <details class="card" ${connected ? '' : 'open'}>
        <summary><b>GitHub 연결</b>
          <span class="muted small">${connected ? `${esc(s.owner)}/${esc(s.repo)} · ${esc(s.branch || 'main')}` : '미설정'}</span></summary>
        <form id="ghForm" class="ed-form">
          <label class="field"><span>소유자 (owner)</span><input name="owner" value="${esc(s.owner ?? '')}" autocapitalize="off"></label>
          <label class="field"><span>저장소 (repo)</span><input name="repo" value="${esc(s.repo ?? '')}" autocapitalize="off"></label>
          <label class="field"><span>브랜치</span><input name="branch" value="${esc(s.branch ?? 'main')}" autocapitalize="off"></label>
          <label class="field"><span>토큰</span><input name="token" type="password" value="${esc(s.token ?? '')}" autocomplete="off"></label>
          <p class="muted small">GitHub → Settings → Developer settings → Fine-grained tokens에서 이 저장소만 선택하고
            <b>Contents: Read and write</b> 권한으로 발급하세요. 토큰은 이 브라우저(localStorage)에만 저장됩니다.</p>
          <div class="ed-actions">
            <button type="submit" class="primary">저장 및 연결 확인</button>
            ${connected ? '<button type="button" id="ghClear">연결 해제</button>' : ''}
          </div>
        </form>
      </details>

      ${ed ? `
        <div class="ed-status small">
          데이터 출처: ${ed.source === 'github' ? '<b>GitHub 저장소</b> (최신)' : '<b>사이트</b> — GitHub 미연결 상태에서는 JSON 다운로드만 가능'}
          <button type="button" id="reload">다시 불러오기</button>
        </div>

        <nav class="chips">
          ${Object.entries(COLS).map(([k, m]) => `
            <button type="button" class="chip ${home.col === k ? 'on' : ''}" data-col="${k}">${m.label} ${ed.raw[m.file].length}</button>`).join('')}
          <a class="chip" href="#/edit/conditions">판정 조건 관리</a>
        </nav>

        <div class="toolbar">
          <input type="search" id="q" placeholder="이름 검색" value="${esc(home.q)}" autocomplete="off">
        </div>
        <button type="button" class="primary wide" id="create">+ 새 ${COLS[home.col].label}</button>
        <ul class="list" id="list"></ul>` : ''}
    </div>
    ${saveBarHtml()}`;

  app.querySelector('#ghForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    gh.saveSettings(Object.fromEntries([...fd].map(([k, v]) => [k, String(v).trim()])));
    if (ed?.dirty.size && !confirm('저장하지 않은 변경 내용이 사라집니다. 계속할까요?')) return;
    try {
      await gh.checkAccess();
      await loadDraft();
      report = '<span class="ok">GitHub 연결 성공. 저장소 데이터를 불러왔습니다.</span>';
    } catch (e) {
      report = `<span class="bad">연결 실패: ${esc(e.message)}</span>`;
    }
    renderHome();
  });
  app.querySelector('#ghClear')?.addEventListener('click', () => {
    gh.saveSettings({ owner: s.owner, repo: s.repo, branch: s.branch });
    renderHome();
  });

  if (!ed) return;

  app.querySelector('#reload').addEventListener('click', async () => {
    if (ed.dirty.size && !confirm('저장하지 않은 변경 내용이 사라집니다. 계속할까요?')) return;
    try {
      await loadDraft();
      report = '<span class="ok">다시 불러왔습니다.</span>';
    } catch (e) {
      report = `<span class="bad">불러오기 실패: ${esc(e.message)}</span>`;
    }
    renderHome();
  });

  app.querySelectorAll('[data-col]').forEach((b) => b.addEventListener('click', () => {
    home.col = b.dataset.col;
    renderHome();
  }));

  const listEl = app.querySelector('#list');
  const update = () => {
    const meta = COLS[home.col];
    const sinnerName = (it) => (it.sinner
      ? ed.raw.conditions.items.find((c) => c.kind === 'sinner' && c.key === it.sinner)?.name ?? it.sinner : '');
    const items = ed.raw[meta.file].filter((it) =>
      matches(`${sinnerName(it)} ${it.name} ${(it.aliases ?? []).join(' ')}`, home.q));
    listEl.innerHTML = items.map((it) => `
      <li><a class="item" href="#/edit/${home.col}/${encodeURIComponent(it.id)}">
        <div class="item-body">
          <div class="item-title">${it.sinner ? `<span class="muted">${esc(sinnerName(it))}</span> ` : ''}${esc(it.name) || '<span class="muted">(이름 없음)</span>'}</div>
          <div class="muted small">${esc(it.id)}</div>
        </div></a></li>`).join('') || '<li class="muted">항목이 없습니다.</li>';
  };
  app.querySelector('#q').addEventListener('input', (e) => { home.q = e.target.value; update(); });
  app.querySelector('#create').addEventListener('click', () => createItem(home.col));
  update();
}

function createItem(col) {
  const meta = COLS[col];
  const list = ed.raw[meta.file];
  const id = newId(meta.prefix, new Set(list.map((x) => x.id)));
  const firstSinner = ed.raw.conditions.items.find((c) => c.kind === 'sinner')?.key ?? '';
  const base = {
    packs: { floors: [], events: [] },
    events: { choices: [] },
    gifts: {},
    identities: { sinner: firstSinner, skills: [] },
  }[col];
  const item = { id, name: '', ...base };
  list.push(item);
  fresh.add(item);
  markDirty(meta.file);
  location.hash = `#/edit/${col}/${encodeURIComponent(id)}`;
}

/* ------------------------------------------------------------------ */
/* 폼 조각                                                             */
/* ------------------------------------------------------------------ */

const btn = (act, path, label, extra = '') =>
  `<button type="button" data-act="${act}" data-path="${esc(path)}" ${extra}>${label}</button>`;

function input(path, label, value, attrs = '') {
  return `<label class="field"><span>${label}</span><input data-bind="${esc(path)}" value="${esc(value ?? '')}" ${attrs}></label>`;
}

function textarea(path, label, value) {
  return `<label class="field"><span>${label}</span><textarea data-bind="${esc(path)}" data-optional rows="3">${esc(value ?? '')}</textarea></label>`;
}

function checkbox(path, label, checked) {
  return `<label class="field-check"><input type="checkbox" data-bind="${esc(path)}" ${checked ? 'checked' : ''}> ${label}</label>`;
}

function modeChecks(path, current, def, allowed = ALL_MODES) {
  return `<span class="mode-checks">${allowed.map((m) => `
    <label><input type="checkbox" data-modes="${esc(path)}" data-default="${def}" value="${m}" ${current.includes(m) ? 'checked' : ''}> ${MODES[m]}</label>`).join('')}
  </span>`;
}

function imageField(path, value, nameHint) {
  const src = value ? (previews.get(value) ?? value) : '';
  return `
    <div class="field"><span>이미지</span>
      <div class="ed-row">
        ${src ? `<img class="thumb" src="${esc(src)}" alt="">` : ''}
        <input data-bind="${esc(path)}" data-optional value="${esc(value ?? '')}" placeholder="images/... 경로 또는 URL">
      </div>
      <div class="ed-row small">
        <input type="file" accept="image/*" data-act="image" data-path="${esc(path)}" data-name="${esc(nameHint)}">
        ${value ? btn('del', path, '제거') : ''}
      </div>
    </div>`;
}

function condOptions(t) {
  const { kinds, items } = ed.raw.conditions;
  return Object.entries(kinds).map(([k, kd]) => `
    <optgroup label="${esc(kd.label)}">
      ${items.filter((c) => c.kind === k).map((c) => {
        const ref = `${c.kind}:${c.key}`;
        return `<option value="${esc(ref)}" ${t.cond === ref ? 'selected' : ''}>${esc(c.name)}</option>`;
      }).join('')}
    </optgroup>`).join('')
    + `<option value="__custom" ${t.cond ? '' : 'selected'}>직접 입력…</option>`;
}

function condRows(list, path, placeholder) {
  return (list ?? []).map((t, i) => {
    const p = `${path}.${i}`;
    return `
      <div class="ed-row">
        <select data-act="set-cond" data-path="${esc(p)}">${condOptions(t)}</select>
        ${t.cond ? '' : `<input data-bind="${esc(p)}.label" value="${esc(t.label ?? '')}" placeholder="조건 직접 입력">`}
        <input class="num" type="number" inputmode="numeric" data-bind="${esc(p)}.value" data-type="number" value="${esc(t.value ?? '')}" placeholder="${placeholder}">
        ${btn('del', p, '✕')}
      </div>`;
  }).join('');
}

function checkEditor(check, path) {
  return `
    <div class="ed-check">
      <div class="ed-row"><b class="grow">판정</b>${btn('del', path, '판정 삭제', 'data-confirm="판정을 삭제할까요?"')}</div>
      <label class="ed-row small">표기
        <select data-bind="${esc(path)}.favor" data-optional>
          <option value="" ${check.favor ? '' : 'selected'}>—</option>
          <option value="good" ${check.favor === 'good' ? 'selected' : ''}>유리 판정</option>
          <option value="bad" ${check.favor === 'bad' ? 'selected' : ''}>불리 판정</option>
        </select></label>
      <label class="ed-row small">수치가 성공값
        <select data-bind="${esc(path)}.compare">
          ${!COMPARE[check.compare] ? '<option value="" selected>— 선택 —</option>' : ''}
          ${Object.entries(COMPARE).map(([k, v]) => `<option value="${k}" ${check.compare === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select>이면 성공</label>

      <div class="small muted">성공값</div>
      ${condRows(check.targets, `${path}.targets`, '값')}
      <div class="ed-actions">
        ${btn('add-target', `${path}.targets`, '+ 성공값')}
        ${btn('add-sins', `${path}.targets`, '+ 7죄 전부')}
      </div>

      <div class="small muted">추가 보정 (수치에 더해지는 값, 예: 오티스 +2 / 감소는 음수)</div>
      ${condRows(check.bonuses, `${path}.bonuses`, '±값')}
      <div class="ed-actions">${btn('add-bonus', `${path}.bonuses`, '+ 보정')}</div>

      <input data-bind="${esc(path)}.note" data-optional value="${esc(check.note ?? '')}" placeholder="판정 메모 (선택)">
    </div>`;
}

function giftOptions(selected) {
  return `<option value="">— 기프트 선택 —</option>${ed.raw.gifts.map((g) =>
    `<option value="${esc(g.id)}" ${g.id === selected ? 'selected' : ''}>${esc(g.name || g.id)}</option>`).join('')}`;
}

function resultsEditor(results, path) {
  return (results ?? []).map((r, i) => {
    const p = `${path}.${i}`;
    return `
      <div class="ed-result ${esc(r.type)}">
        <div class="ed-row">
          <select data-bind="${esc(p)}.type">${Object.entries(RESULT_LABEL).map(([k, v]) =>
            `<option value="${k}" ${r.type === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
          <input class="grow" data-bind="${esc(p)}.text" value="${esc(r.text ?? '')}" placeholder="결과 내용">
          <input class="num" type="number" inputmode="decimal" step="any" min="0" max="100" data-bind="${esc(p)}.chance" data-type="number" value="${esc(r.chance ?? '')}" placeholder="확률%" title="확률(%) — 확정이면 비워두세요">
          ${btn('del', p, '✕')}
        </div>
        ${(r.gifts ?? []).map((g, j) => `
          <div class="ed-row">
            <span class="muted small">기프트</span>
            <select class="grow" data-bind="${esc(p)}.gifts.${j}">${giftOptions(g)}</select>
            ${btn('del', `${p}.gifts.${j}`, '✕')}
          </div>`).join('')}
        <div class="ed-actions">${btn('add-gift', `${p}.gifts`, '+ 획득 기프트')}</div>
      </div>`;
  }).join('');
}

function choiceEditor(c, path, depth) {
  return `
    <div class="ed-choice depth-${depth % 4}">
      <div class="ed-row">
        <input class="grow" data-bind="${esc(path)}.label" value="${esc(c.label ?? '')}" placeholder="선택지 문구">
        ${btn('up', path, '↑')}${btn('down', path, '↓')}
        ${btn('del', path, '✕', 'data-confirm="이 선택지와 하위 내용을 모두 삭제할까요?"')}
      </div>
      <input data-bind="${esc(path)}.hint" data-optional value="${esc(c.hint ?? '')}" placeholder="안내 문구 (선택, 예: 선택 시 화상 E.G.O GIFT 획득)">
      ${c.check ? checkEditor(c.check, `${path}.check`) : ''}
      ${resultsEditor(c.results, `${path}.results`)}
      ${c.choices?.length ? `<div class="ed-sub">${c.choices.map((cc, i) =>
        choiceEditor(cc, `${path}.choices.${i}`, depth + 1)).join('')}</div>` : ''}
      <div class="ed-actions">
        ${btn('add-choice', `${path}.choices`, '+ 하위 선택지')}
        ${c.check ? '' : btn('add-check', path, '+ 판정')}
        ${btn('add-result', `${path}.results`, '+ 결과')}
      </div>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* 항목별 폼                                                           */
/* ------------------------------------------------------------------ */

function packForm(p) {
  // 문자열 형태 이벤트 항목을 객체로 통일 (저장 결과는 동일한 의미)
  p.events = (p.events ?? []).map((e) => (typeof e === 'string' ? { id: e } : e));
  const pm = packModes(p);
  const eventOpts = (sel) => `<option value="">— 이벤트 선택 —</option>${ed.raw.events.map((e) =>
    `<option value="${esc(e.id)}" ${e.id === sel ? 'selected' : ''}>${esc(e.name || e.id)}</option>`).join('')}`;
  return `
    ${input('id', 'ID', p.id, 'readonly')}
    ${input('name', '이름', p.name)}
    ${input('group', '분류', p.group, 'data-optional placeholder="예: 발푸르기스의 밤"')}
    ${input('aliases', '별칭 (쉼표 구분)', (p.aliases ?? []).join(', '), 'data-type="list"')}
    ${input('floors', '등장 층 (쉼표 구분)', (p.floors ?? []).join(', '), 'data-type="ints" inputmode="numeric"')}
    <div class="field"><span>등장 모드</span>${modeChecks('modes', pm, 'all')}</div>
    ${imageField('image', p.image, `${p.id}`)}
    ${textarea('note', '메모', p.note)}

    <h3>등장 이벤트</h3>
    <p class="muted small">모드 체크를 해제하면 해당 모드에서는 등장하지 않는 것으로 처리됩니다 (예: 하드 전용).</p>
    ${p.events.map((en, i) => `
      <div class="ed-row card">
        <select class="grow" data-bind="events.${i}.id">${eventOpts(en.id)}</select>
        ${modeChecks(`events.${i}.modes`, normEntry(en, p).modes, 'pack', pm)}
        ${btn('up', `events.${i}`, '↑')}${btn('del', `events.${i}`, '✕')}
      </div>`).join('')}
    <div class="ed-actions">${btn('add-entry', 'events', '+ 이벤트 추가')}</div>`;
}

function eventForm(e) {
  const packs = ed.raw.themepacks.filter((p) =>
    (p.events ?? []).some((en) => (typeof en === 'string' ? en : en.id) === e.id));
  return `
    ${input('id', 'ID', e.id, 'readonly')}
    ${input('name', '이름', e.name)}
    ${input('aliases', '별칭 (쉼표 구분)', (e.aliases ?? []).join(', '), 'data-type="list"')}
    ${checkbox('common', '공용 이벤트 (모든 테마팩에서 등장)', e.common)}
    ${input('source', '출처', e.source, 'data-optional')}
    ${input('note', '메모', e.note, 'data-optional')}
    ${imageField('image', e.image, e.id)}
    ${textarea('description', '설명', e.description)}
    <div class="field"><span>등장 테마팩</span>
      <div class="small">${packs.map((p) => `<a href="#/edit/packs/${encodeURIComponent(p.id)}">${esc(p.name || p.id)}</a>`).join(', ')
        || (e.common ? '<span class="muted">공용 이벤트</span>' : '<span class="muted">없음 — 테마팩 편집 화면에서 추가하거나 공용 이벤트로 지정하세요.</span>')}</div>
    </div>

    <h3>선택지</h3>
    ${(e.choices ?? []).map((c, i) => choiceEditor(c, `choices.${i}`, 0)).join('')}
    <div class="ed-actions">${btn('add-choice', 'choices', '+ 선택지')}</div>`;
}

function giftForm(g) {
  return `
    ${input('id', 'ID', g.id, 'readonly')}
    ${input('name', '이름', g.name)}
    ${input('aliases', '별칭 (쉼표 구분)', (g.aliases ?? []).join(', '), 'data-type="list"')}
    ${input('tier', '등급', g.tier, 'data-type="tier" placeholder="1~4 또는 EX"')}
    ${input('keyword', '키워드', g.keyword, 'data-optional placeholder="예: 화상"')}
    ${input('cost', '코스트', g.cost, 'data-type="number" inputmode="numeric"')}
    ${input('firstSeen', '첫 등장', g.firstSeen, 'data-optional')}
    ${input('category', '분류', g.category, 'data-optional')}
    <div class="ed-row">${checkbox('hardOnly', '하드 한정', g.hardOnly)} ${checkbox('extremeOnly', '익스트림 한정', g.extremeOnly)}</div>
    ${imageField('image', g.image, g.id)}
    ${textarea('description', '효과 설명', g.description)}`;
}

function kindSelect(path, kind, selected) {
  return `<select data-bind="${esc(path)}">${ed.raw.conditions.items.filter((c) => c.kind === kind).map((c) =>
    `<option value="${esc(c.key)}" ${c.key === selected ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>`;
}

function identityForm(i) {
  return `
    ${input('id', 'ID', i.id, 'readonly')}
    ${input('name', '이름', i.name, 'placeholder="예: LCB 수감자"')}
    <label class="field"><span>수감자</span>${kindSelect('sinner', 'sinner', i.sinner)}</label>
    ${imageField('image', i.image, i.id)}

    <h3>스킬</h3>
    <p class="muted small">판정 수치 = 기본 수치 + 앞면 수 × 코인 위력. 속성·공격 유형은 판정 칸 선택과 보정 자동 적용에 쓰입니다.</p>
    ${(i.skills ?? []).map((s, k) => {
      const p = `skills.${k}`;
      return `
        <div class="card ed-form">
          <div class="ed-row">
            <input class="grow" data-bind="${p}.name" value="${esc(s.name ?? '')}" placeholder="스킬 이름">
            ${btn('up', p, '↑')}${btn('del', p, '✕', 'data-confirm="이 스킬을 삭제할까요?"')}
          </div>
          <div class="ed-row">
            ${kindSelect(`${p}.sin`, 'sin', s.sin)}
            ${kindSelect(`${p}.attack`, 'attack', s.attack)}
          </div>
          <div class="ed-row small">
            기본 <input class="num" type="number" inputmode="numeric" data-bind="${p}.base" data-type="number" value="${esc(s.base ?? '')}">
            코인 <input class="num" type="number" inputmode="numeric" min="0" data-bind="${p}.coins" data-type="number" value="${esc(s.coins ?? '')}">
            위력 <input class="num" type="number" inputmode="numeric" data-bind="${p}.power" data-type="number" value="${esc(s.power ?? '')}">
          </div>
        </div>`;
    }).join('')}
    <div class="ed-actions">${btn('add-skill', 'skills', '+ 스킬')}</div>`;
}

function renderItem(col, id) {
  const meta = COLS[col];
  const list = ed.raw[meta.file];
  const item = list.find((x) => x.id === id);
  if (!item) {
    app.innerHTML = '<p class="muted">항목을 찾을 수 없습니다.</p><a href="#/edit">편집 목록으로</a>';
    return;
  }
  const form = { packs: packForm, events: eventForm, gifts: giftForm, identities: identityForm }[col](item);
  app.innerHTML = `
    <div class="editor">
      <a class="back" href="#/edit">← 편집 목록</a>
      <div class="ed-row"><h2 class="grow">${meta.label} 편집</h2>
        ${meta.view ? `<a class="small" href="#/${meta.view}/${encodeURIComponent(id)}">미리보기 →</a>` : ''}</div>
      <form id="itemForm" class="ed-form" onsubmit="return false">
        ${form}
        <div class="ed-danger"><button type="button" class="danger" data-act="delete-item">이 ${meta.label} 삭제</button></div>
      </form>
    </div>
    ${saveBarHtml()}`;

  wireForm(app.querySelector('#itemForm'), item, meta.file, () => renderItem(col, id), {
    imageFolder: col,
    deleteItem: () => deleteItem(col, item),
  });
}

function deleteItem(col, item) {
  const meta = COLS[col];
  if (!confirm(`"${item.name || item.id}"을(를) 삭제할까요?\n다른 데이터의 참조도 함께 제거됩니다.`)) return;
  const list = ed.raw[meta.file];
  list.splice(list.indexOf(item), 1);
  markDirty(meta.file);

  if (col === 'events') {
    for (const p of ed.raw.themepacks) {
      const before = p.events?.length ?? 0;
      p.events = (p.events ?? []).filter((en) => (typeof en === 'string' ? en : en.id) !== item.id);
      if (p.events.length !== before) markDirty('themepacks');
    }
  }
  if (col === 'gifts') {
    for (const e of ed.raw.events) {
      walkChoices(e.choices, (c) => {
        for (const r of c.results ?? []) {
          if (r.gifts?.includes(item.id)) {
            r.gifts = r.gifts.filter((g) => g !== item.id);
            if (!r.gifts.length) delete r.gifts;
            markDirty('events');
          }
        }
      });
    }
  }
  location.hash = '#/edit';
}

/* ------------------------------------------------------------------ */
/* 판정 조건 관리                                                       */
/* ------------------------------------------------------------------ */

function renderConditions() {
  const c = ed.raw.conditions;
  const kindOpts = (sel) => Object.entries(c.kinds).map(([k, kd]) =>
    `<option value="${esc(k)}" ${k === sel ? 'selected' : ''}>${esc(kd.label)}</option>`).join('');

  app.innerHTML = `
    <div class="editor">
      <a class="back" href="#/edit">← 편집 목록</a>
      <h2>판정 조건 관리</h2>
      <p class="muted small">이벤트 판정에서 고를 수 있는 조건 목록입니다. 목록에 없는 조건은 이벤트 편집에서 "직접 입력"으로도 넣을 수 있습니다.
        이미 사용 중인 조건의 키는 바꿀 수 없습니다.</p>
      <form id="condForm" class="ed-form" onsubmit="return false">
        <h3>조건 종류</h3>
        ${Object.entries(c.kinds).map(([k, kd]) => `
          <div class="ed-row"><code>${esc(k)}</code>
            <input class="grow" data-bind="kinds.${esc(k)}.label" value="${esc(kd.label)}"></div>`).join('')}
        <div class="ed-row">
          <input id="newKind" placeholder="새 종류 키 (영문, 예: attack)" autocapitalize="off">
          ${btn('add-kind', '', '+ 종류 추가')}
        </div>

        <h3>조건 목록</h3>
        ${c.items.map((it, i) => `
          <div class="card">
            <div class="ed-row">
              <select data-bind="items.${i}.kind" ${fresh.has(it) ? '' : 'disabled'}>${kindOpts(it.kind)}</select>
              <input class="key" data-bind="items.${i}.key" value="${esc(it.key)}" placeholder="키 (영문)" ${fresh.has(it) ? '' : 'readonly'} autocapitalize="off">
              <input class="grow" data-bind="items.${i}.name" value="${esc(it.name)}" placeholder="표시 이름">
              <input class="color" data-bind="items.${i}.color" data-optional value="${esc(it.color ?? '')}" placeholder="#색상">
              ${btn('up', `items.${i}`, '↑')}${btn('del', `items.${i}`, '✕', 'data-confirm="이 조건을 삭제할까요? 사용 중이면 검사에서 오류가 납니다."')}
            </div>
            ${imageField(`items.${i}.image`, it.image, `${it.kind}-${it.key}`)}
          </div>`).join('')}
        <div class="ed-actions">${btn('add-cond', 'items', '+ 조건 추가')}</div>
      </form>
    </div>
    ${saveBarHtml()}`;

  wireForm(app.querySelector('#condForm'), c, 'conditions', renderConditions, {
    imageFolder: 'conditions',
    acts: {
      'add-kind': () => {
        const key = app.querySelector('#newKind').value.trim();
        if (!/^[a-z][\w-]*$/i.test(key)) return alert('키는 영문으로 시작하고 영문/숫자/_/- 만 쓸 수 있습니다.');
        if (c.kinds[key]) return alert('이미 있는 종류입니다.');
        c.kinds[key] = { label: key };
        return true;
      },
      'add-cond': () => {
        const item = { kind: Object.keys(c.kinds)[0], key: '', name: '' };
        fresh.add(item);
        c.items.push(item);
        return true;
      },
    },
  });
}

/* ------------------------------------------------------------------ */
/* 폼 바인딩                                                           */
/* ------------------------------------------------------------------ */

function removeAt(root, path) {
  const keys = path.split('.');
  const last = keys.pop();
  const parentPath = keys.join('.');
  const parent = getPath(root, parentPath);
  if (Array.isArray(parent)) {
    parent.splice(Number(last), 1);
    if (!parent.length && parentPath) setPath(root, parentPath, undefined);
  } else {
    delete parent[last];
  }
}

function move(root, path, d) {
  const keys = path.split('.');
  const i = Number(keys.pop());
  const arr = getPath(root, keys.join('.'));
  const j = i + d;
  if (j < 0 || j >= arr.length) return;
  [arr[i], arr[j]] = [arr[j], arr[i]];
}

function arrAt(root, path) {
  if (!Array.isArray(getPath(root, path))) setPath(root, path, []);
  return getPath(root, path);
}

const sinRefs = () => ed.raw.conditions.items.filter((c) => c.kind === 'sin').map((c) => `${c.kind}:${c.key}`);

function coerce(el) {
  if (el.type === 'checkbox') return el.checked || undefined;
  const v = el.value;
  switch (el.dataset.type) {
    case 'number': return v.trim() === '' ? undefined : Number(v);
    case 'tier': return v.trim() === '' ? undefined : /^\d+$/.test(v.trim()) ? Number(v) : v.trim();
    case 'ints': {
      const arr = v.split(/[,\s]+/).filter(Boolean).map(Number);
      return arr.length ? arr : undefined;
    }
    case 'list': {
      const arr = v.split(',').map((s) => s.trim()).filter(Boolean);
      return arr.length ? arr : undefined;
    }
    default: return el.hasAttribute('data-optional') && v === '' ? undefined : v;
  }
}

function wireForm(form, root, file, rerender, ctx = {}) {
  const changed = () => { markDirty(file); rerender(); };

  form.addEventListener('input', (ev) => {
    const el = ev.target;
    if (!el.dataset.bind) return;
    setPath(root, el.dataset.bind, coerce(el));
    markDirty(file);
  });

  form.addEventListener('change', async (ev) => {
    const el = ev.target;

    if (el.dataset.act === 'set-cond') {
      const old = getPath(root, el.dataset.path);
      setPath(root, el.dataset.path, el.value === '__custom'
        ? { label: '', value: old.value }
        : { cond: el.value, value: old.value });
      return changed();
    }

    if (el.dataset.modes) {
      const path = el.dataset.modes;
      const boxes = [...form.querySelectorAll(`input[data-modes="${CSS.escape(path)}"]`)];
      const arr = boxes.filter((b) => b.checked).map((b) => b.value);
      if (!arr.length) {
        el.checked = true;
        return alert('최소 하나의 모드는 선택해야 합니다.');
      }
      const def = el.dataset.default === 'pack' ? packModes(root) : ALL_MODES;
      const isDefault = arr.length === def.length && def.every((m) => arr.includes(m));
      setPath(root, path, isDefault ? undefined : arr);
      return changed();
    }

    if (el.dataset.act === 'image' && el.files?.[0]) {
      setReport('이미지 업로드 중…');
      try {
        const path = await uploadImage(el.files[0], ctx.imageFolder, el.dataset.name);
        setPath(root, el.dataset.path, path);
        setReport(`<span class="ok">이미지 업로드 완료: ${esc(path)}</span>`);
        changed();
      } catch (e) {
        setReport(`<span class="bad">이미지 업로드 실패: ${esc(e.message)}</span>`);
      }
      return;
    }

    // select 등은 input 이벤트가 없는 브라우저 대비
    if (el.dataset.bind) {
      setPath(root, el.dataset.bind, coerce(el));
      markDirty(file);
    }
  });

  form.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-act]');
    if (!b) return;
    const { act, path, confirm: ask } = b.dataset;
    if (ask && !confirm(ask)) return;

    if (ctx.acts?.[act]) {
      if (ctx.acts[act]()) changed();
      return;
    }

    switch (act) {
      case 'add-choice': arrAt(root, path).push({ label: '' }); break;
      case 'add-check': setPath(root, `${path}.check`, { compare: 'gte', targets: sinRefs().map((cond) => ({ cond })) }); break;
      case 'add-bonus': {
        const arr = arrAt(root, path);
        const first = ed.raw.conditions.items.find((c) => c.kind !== 'sin') ?? ed.raw.conditions.items[0];
        arr.push(first ? { cond: `${first.kind}:${first.key}` } : { label: '' });
        break;
      }
      case 'add-target': {
        const arr = arrAt(root, path);
        const used = new Set(arr.map((t) => t.cond));
        const next = ed.raw.conditions.items.map((c) => `${c.kind}:${c.key}`).find((r) => !used.has(r));
        arr.push(next ? { cond: next } : { label: '' });
        break;
      }
      case 'add-sins': {
        const arr = arrAt(root, path);
        const used = new Set(arr.map((t) => t.cond));
        arr.push(...sinRefs().filter((r) => !used.has(r)).map((cond) => ({ cond })));
        break;
      }
      case 'add-result': arrAt(root, path).push({ type: 'success', text: '' }); break;
      case 'add-gift': arrAt(root, path).push(''); break;
      case 'add-entry': arrAt(root, path).push({ id: '' }); break;
      case 'add-skill': {
        const arr = arrAt(root, path);
        const items = ed.raw.conditions.items;
        arr.push({
          name: `${arr.length + 1}스킬`,
          sin: items.find((c) => c.kind === 'sin')?.key,
          attack: items.find((c) => c.kind === 'attack')?.key,
          coins: 1,
        });
        break;
      }
      case 'del': removeAt(root, path); break;
      case 'up': move(root, path, -1); break;
      case 'down': move(root, path, 1); break;
      case 'delete-item': ctx.deleteItem?.(); return;
      default: return;
    }
    changed();
  });
}
