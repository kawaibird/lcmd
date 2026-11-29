// 나무위키 원문 → data/*.json 일회성 가져오기
//
//   node scripts/import-namu.mjs           # import/out/ 에 결과와 보고서(report.md)만 생성
//   node scripts/import-namu.mjs --apply   # 결과를 data/ 에 반영 (conditions.json은 유지)
//
// 원문 파일은 import/namu/ 에 나무위키 RAW 텍스트로 저장되어 있어야 한다.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { splitSections } from './namu/namumark.mjs';
import { parseGiftDoc } from './namu/gifts.mjs';
import { parseEventSection } from './namu/events.mjs';
import { parseIdentityDoc } from './namu/identities.mjs';
import { validate } from '../js/validate.js';

const SRC = 'import/namu';
const OUT = 'import/out';
const apply = process.argv.includes('--apply');

const GIFT_DOCS = [
  ['에고기프트_기본7키워드', '기본 7키워드'],
  ['에고기프트_기본7키워드_외', '기본 7키워드 외'],
  ['에고기프트_테마팩전용', '테마팩 전용'],
];
/** 스토리 던전 문서 = 해당 n.5장 테마팩 전용 이벤트 */
const STORY_DOCS = [
  ['헬스치킨_선택지', '3.5장 헬스 치킨'],
  ['육참골단_선택지', '5.5장 육참골단'],
  ['시간살인시간_선택지', '6.5장 시간살인시간'],
  ['정기검진_선택지', '7.5장 LCB 정기검진'],
  ['경험기억_선택지', '9.5장 경험기억'],
];
/** 테마팩 전용 선택지 문서의 테마팩 이름 → 스토리 문서와 같은 테마팩 */
const PACK_ALIAS = { 경험기억: '9.5장 경험기억' };
/** 이벤트별 예외 처리 (key = "common/이름" 또는 "테마팩/이름") */
const OVERRIDES = {
  // 두 번째 표(관에 피를 뿌린다)는 삭제된 선택지
  'common/귀곡관': { maxTables: 1 },
};

const hash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 8);
const read = (f) => readFileSync(`${SRC}/${f}`, 'utf8');
const report = { events: [], gifts: [], identities: [], misc: [] };
const conditions = JSON.parse(readFileSync('data/conditions.json', 'utf8'));
const keysOf = (kind) => Object.fromEntries(conditions.items.filter((c) => c.kind === kind).map((c) => [c.name, c.key]));

/* ---------------- 기프트 ---------------- */

const gifts = [];
const giftByName = new Map();
const normName = (s) => s.replace(/\s+/g, '').replace(/[()（）[\]［］]/g, '');
for (const [file, label] of GIFT_DOCS) {
  const { gifts: list, issues } = parseGiftDoc(read(file), label);
  report.gifts.push(...issues);
  for (const g of list) {
    if (giftByName.has(g.name)) { report.gifts.push(`중복 기프트 "${g.name}" (${label}) — 첫 번째만 사용`); continue; }
    const { anchor, ...rest } = g;
    const gift = { id: `gift-${hash(g.name)}`, ...rest };
    gifts.push(gift);
    giftByName.set(g.name, gift);
    giftByName.set(normName(g.name), gift);
    if (anchor) giftByName.set(anchor, gift).set(normName(anchor), gift);
  }
}

/* ---------------- 이벤트 / 테마팩 ---------------- */

const events = [];
const packs = new Map(); // name -> pack
const eventKeys = new Set();

function pack(name, group) {
  if (!packs.has(name)) packs.set(name, { id: `pack-${hash(name)}`, name, group, events: [] });
  return packs.get(name);
}

const unknownGifts = new Map(); // name -> [event]
function linkGifts(choices, eventName) {
  for (const c of choices ?? []) {
    for (const r of c.results ?? []) {
      if (!r.giftNames) continue;
      r.gifts = r.giftNames.map((n) => {
        const g = giftByName.get(n) ?? giftByName.get(normName(n));
        if (g) return g.id;
        if (!unknownGifts.has(n)) unknownGifts.set(n, []);
        unknownGifts.get(n).push(eventName);
        return null;
      }).filter(Boolean);
      if (!r.gifts.length) delete r.gifts;
      delete r.giftNames;
    }
    linkGifts(c.choices, eventName);
  }
}

function addEvent(section, { key, source, packName, group, modes }) {
  if (eventKeys.has(key)) { report.misc.push(`중복 이벤트 건너뜀: ${key}`); return; }
  const { event, issues } = parseEventSection(section, OVERRIDES[key]);
  if (!event) { report.misc.push(`이벤트로 해석하지 못함: ${key} (${issues.join(', ')})`); return; }
  eventKeys.add(key);
  const e = { id: `evt-${hash(key)}`, name: event.name };
  if (!packName) e.common = true;
  e.source = source;
  if (event.description) e.description = event.description;
  e.choices = event.choices;
  linkGifts(e.choices, e.name);
  events.push(e);
  if (packName) pack(packName, group).events.push(modes ? { id: e.id, modes } : e.id);
  if (issues.length) report.events.push({ name: `${packName ?? '공용'} / ${e.name}`, issues });
}

// 1) 공용 이벤트: 선택지 문서의 "거울 던전 N" 아래 문단
for (const s of splitSections(read('선택지'))) {
  if (s.path.length === 3 && s.path[0] === '던전 이벤트방 선택지' && s.path[1].startsWith('거울 던전')) {
    addEvent(s, { key: `common/${s.title}`, source: `나무위키 · ${s.path[1]}` });
  }
}

// 2) 스토리 던전 문서 (n.5장 테마팩)
//    Normal 문단 = 일반·하드 모두 등장, Hard 문단 = 하드에서만 등장
for (const [file, packName] of STORY_DOCS) {
  for (const s of splitSections(read(file))) {
    if (!s.title || /^(Normal|Hard)$/i.test(s.title) || !s.body.includes('||')) continue;
    const hardOnly = s.path.some((t) => /^Hard$/i.test(t));
    addEvent(s, {
      key: `${packName}/${s.title}`,
      source: `나무위키 · ${packName}`,
      packName,
      group: '그 밖의 이야기',
      modes: hardOnly ? ['hard'] : undefined,
    });
  }
}

// 3) 테마팩 전용 선택지 문서: === 분류 === > ==== 테마팩 ==== > ===== 이벤트 =====
for (const s of splitSections(read('테마팩_전용_선택지'))) {
  if (s.level !== 5) continue;
  const [group, rawPack] = s.path.slice(-3, -1);
  let packName = group === '거울굴절철도' ? `거울굴절철도 ${rawPack}` : rawPack;
  packName = PACK_ALIAS[packName] ?? packName;
  addEvent(s, { key: `${packName}/${s.title}`, source: `나무위키 · 테마팩 전용 선택지`, packName, group });
}

/* ---------------- 인격 ---------------- */

const identities = [];
{
  const sinKeys = keysOf('sin');
  const attackKeys = keysOf('attack');
  const sinnerKeys = keysOf('sinner');
  const files = readdirSync(SRC).filter((f) => f.startsWith('인격-')).sort();
  for (const file of files) {
    const { identities: list, issues } = parseIdentityDoc(read(file), sinKeys, attackKeys);
    report.identities.push(...issues);
    for (const { sinnerName, ...rest } of list) {
      const sinner = sinnerKeys[sinnerName];
      if (!sinner) { report.identities.push(`알 수 없는 수감자 "${sinnerName}" (${rest.name})`); continue; }
      identities.push({ id: `idt-${hash(`${sinner}/${rest.name}`)}`, sinner, ...rest });
    }
  }
  // 수감자 등록 순서 → 출시일 순
  const order = Object.values(sinnerKeys);
  identities.sort((a, b) => order.indexOf(a.sinner) - order.indexOf(b.sinner)
    || String(a.released ?? '').localeCompare(String(b.released ?? '')));
}

/* ---------------- 출력 ---------------- */

const themepacks = [...packs.values()];
const raw = { conditions, themepacks, events, gifts, identities };
const { errors, warnings } = validate(raw);

let checks = 0;
let checkNodes = 0;
const countChecks = (list) => list.forEach((c) => { checkNodes++; if (c.check) checks++; countChecks(c.choices ?? []); });
events.forEach((e) => countChecks(e.choices));

const lines = [
  '# 나무위키 가져오기 보고서',
  '',
  `- 기프트 ${gifts.length}개`,
  `- 이벤트 ${events.length}개 (공용 ${events.filter((e) => e.common).length}, 테마팩 전용 ${events.filter((e) => !e.common).length})`,
  `- 테마팩 ${themepacks.length}개`,
  `- 인격 ${identities.length}개 (기본 스킬 ${identities.reduce((s, i) => s + i.skills.length, 0)}개, 추가 스킬 ${identities.reduce((s, i) => s + (i.extraSkills?.length ?? 0), 0)}개 — 판정에는 기본 스킬만 사용)`,
  `- 선택지 ${checkNodes}개 중 판정 ${checks}개`,
  `- 검사기: 오류 ${errors.length}, 경고 ${warnings.length}`,
  `- 확인이 필요한 이벤트: ${report.events.length}개`,
  '',
  '## 확인이 필요한 이벤트',
  ...report.events.flatMap((e) => [`### ${e.name}`, ...e.issues.map((i) => `- ${i}`), '']),
  '## 기프트 문서에 없는 기프트 링크',
  ...[...unknownGifts].map(([n, evs]) => `- ${n} — ${[...new Set(evs)].join(', ')}`),
  '',
  '## 기타',
  ...report.misc.map((m) => `- ${m}`),
  ...report.gifts.map((m) => `- ${m}`),
  '',
  '## 인격',
  ...report.identities.map((m) => `- ${m}`),
  '',
  '## 검사기 오류',
  ...errors.map((m) => `- ${m}`),
  '',
];

mkdirSync(OUT, { recursive: true });
const dump = (name, data) => writeFileSync(name, `${JSON.stringify(data, null, 2)}\n`);
dump(`${OUT}/gifts.json`, gifts);
dump(`${OUT}/events.json`, events);
dump(`${OUT}/themepacks.json`, themepacks);
dump(`${OUT}/identities.json`, identities);
writeFileSync(`${OUT}/report.md`, lines.join('\n'));

// 검수용: 모든 이벤트를 사람이 읽기 쉬운 트리로
const giftName = new Map(gifts.map((g) => [g.id, g.name]));
const sinName = new Map(conditions.items.map((c) => [`${c.kind}:${c.key}`, c.name]));
const tree = [];
const showTree = (list, d) => list.forEach((c) => {
  const pad = '  '.repeat(d);
  tree.push(`${pad}▸ ${c.label}${c.hint ? `   「${c.hint}」` : ''}`);
  if (c.check) {
    tree.push(`${pad}    판정: ${c.check.targets.map((t) => sinName.get(t.cond)).join('/')} ${c.check.favor === 'bad' ? '불리' : '유리'}, ${c.check.targets[0].value} ${c.check.compare === 'lte' ? '이하' : '이상'}`);
  }
  for (const r of c.results ?? []) {
    const label = { success: '성공', fail: '실패', normal: '결과' }[r.type];
    tree.push(`${pad}    - ${label}${r.chance ? ` ${r.chance}%` : ''}: ${r.text.replace(/\n/g, ' / ')}${r.gifts ? `  → [${r.gifts.map((g) => giftName.get(g)).join(', ')}]` : ''}`);
  }
  showTree(c.choices ?? [], d + 1);
});
for (const p of [{ name: '공용 이벤트', events: events.filter((e) => e.common).map((e) => e.id) }, ...themepacks]) {
  tree.push(`\n==================== ${p.name} ====================`);
  for (const entry of p.events) {
    const id = typeof entry === 'string' ? entry : entry.id;
    const e = events.find((x) => x.id === id);
    tree.push(`\n## ${e.name}${entry.modes ? ` (${entry.modes.join('/')} 전용)` : ''}`);
    showTree(e.choices, 0);
  }
}
writeFileSync(`${OUT}/preview.txt`, tree.join('\n'));

console.log(lines.slice(2, 10).join('\n'));
console.log(`\n보고서: ${OUT}/report.md, 전체 미리보기: ${OUT}/preview.txt`);

if (apply) {
  if (errors.length) {
    console.error('\n검사기 오류가 있어 data/ 에 반영하지 않았습니다.');
    process.exit(1);
  }
  dump('data/gifts.json', gifts);
  dump('data/events.json', events);
  dump('data/themepacks.json', themepacks);
  dump('data/identities.json', identities);
  console.log('\ndata/gifts.json, events.json, themepacks.json, identities.json 에 반영했습니다.');
}
