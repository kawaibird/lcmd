// 진입점: 데이터 로드 + 해시 라우터 + 일반/하드 모드 전환
import { esc } from './util.js';
import { fetchRaw, buildDb } from './model.js';
import * as views from './views.js';
import { editorRoute, getDraft } from './editor.js';

const app = document.getElementById('app');
const banner = document.getElementById('banner');
let teamEl = document.getElementById('team');
const MODE_KEY = 'limbus-mode';

let siteRaw;
let db;
let dbVersion = null;
let teamVersion = null;
let mode = localStorage.getItem(MODE_KEY) || 'all';

/** 편집 중인 데이터가 있으면 그것을, 없으면 사이트 데이터를 사용 */
function currentDb() {
  const draft = getDraft();
  const ver = draft ? draft.version : 'site';
  if (ver !== dbVersion) {
    db = buildDb(draft ? draft.raw : siteRaw);
    dbVersion = ver;
  }
  banner.hidden = !draft?.dirty;
  return db;
}

const viewRoutes = {
  packs: views.packList,
  pack: views.packDetail,
  events: views.eventList,
  event: views.eventDetail,
  gifts: views.giftList,
  gift: views.giftDetail,
};
const TAB_OF = { pack: 'packs', event: 'events', gift: 'gifts' };

function syncHeader(tab) {
  document.querySelectorAll('.tabs a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  document.querySelectorAll('.mode-switch button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  document.body.classList.toggle('editing', tab === 'edit');
}

async function router() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  const [view = 'packs', id] = parts;

  if (view === 'edit') {
    syncHeader('edit');
    setTeamOpen(false);
    banner.hidden = true;
    return editorRoute(parts, app);
  }

  const fn = viewRoutes[view] ?? views.packList;
  syncHeader(TAB_OF[view] ?? (viewRoutes[view] ? view : 'packs'));
  const current = currentDb();
  // 편성 패널은 데이터(인격 목록)가 바뀔 때만 다시 그림 — 입력 중 포커스 유지
  if (teamVersion !== dbVersion) {
    const fresh = teamEl.cloneNode(false); // 이전 이벤트 리스너 제거
    teamEl.replaceWith(fresh);
    teamEl = fresh;
    views.mountTeam(teamEl, { db: current });
    teamVersion = dbVersion;
  }
  setTeamOpen(false);
  views.setContext({ db: current, mode, app });
  fn(id);
  if (id != null) window.scrollTo(0, 0);
}

/* 좁은 화면: 편성 패널을 오른쪽에서 밀어내는 서랍으로 사용 */
function setTeamOpen(open) {
  document.body.classList.toggle('team-open', open);
}
document.getElementById('teamFab').addEventListener('click', () => {
  setTeamOpen(!document.body.classList.contains('team-open'));
});
document.addEventListener('click', (ev) => {
  if (ev.target.closest('[data-team-close]')) setTeamOpen(false);
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') setTeamOpen(false);
});

/* 고정 헤더 높이 → 편성 패널의 sticky 위치 */
const header = document.querySelector('.top');
const syncHeaderHeight = () => document.documentElement.style.setProperty('--header-h', `${header.offsetHeight}px`);
new ResizeObserver(syncHeaderHeight).observe(header);
syncHeaderHeight();

document.querySelectorAll('.mode-switch button').forEach((b) => b.addEventListener('click', () => {
  mode = b.dataset.mode;
  localStorage.setItem(MODE_KEY, mode);
  router();
}));

fetchRaw()
  .then((raw) => {
    siteRaw = raw;
    window.addEventListener('hashchange', router);
    router();
  })
  .catch((err) => {
    console.error(err);
    const hint = location.protocol === 'file:'
      ? '<p>index.html을 파일로 직접 열면 데이터를 불러올 수 없습니다. 로컬 서버로 실행해 주세요: <code>python3 -m http.server</code></p>'
      : '';
    app.innerHTML = `<div class="error"><b>데이터를 불러오지 못했습니다.</b><p>${esc(err.message)}</p>${hint}</div>`;
  });
