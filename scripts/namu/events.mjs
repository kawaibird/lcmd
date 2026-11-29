// 나무위키 이벤트(선택지) 문단 → 이벤트 객체
// 표의 열 위치로 선택지 트리를 복원한다.
//  - 굵은 글씨('''...''')로 시작하는 셀: 선택지
//  - {{{#!folding ▼ 성공/실패/결과}}} 셀: 바로 위(같은 열) 선택지의 결과
//  - {{{#!folding ▼ <문구>}}} 셀: 바로 위(같은 열) 선택지의 하위 선택지 (본문 = 선택 직후 결과)
import { parseTables, plain, giftLinks } from './namumark.mjs';

const SINS = { 분노: 'wrath', 색욕: 'lust', 나태: 'sloth', 탐식: 'gluttony', 우울: 'gloom', 오만: 'pride', 질투: 'envy' };
const SIN = '(?:분노|색욕|나태|탐식|우울|오만|질투)';
// 예: "탐식/우울 유리 판정\n9 이상 시 성공", "우울/나태 유리 판정 성공 시 범용 E.G.O Gift 획득\n9 이상 시 성공",
//     "모든 속성 유리 판정\n6 이상 시 성공"
const CHECK_RE = new RegExp(
  `(${SIN}(?:\\s*[/·,]\\s*${SIN})*|모든\\s*속성)\\s*(유리|불리)\\s*판정(?:[^\\n]*\\n)?\\s*(\\d+)\\s*(이상|이하)\\s*시\\s*성공`, 'g');
const THRESHOLD_RE = /\d+\s*(이상|이하)\s*시\s*성공/g;
const EFFECT_RE = /E\.G\.O|획득|피해|회복|코스트|전투 발생|아무 일도 일어나지|위력|횟수|속도|부여|감소|증가|잃|소멸/;

/** 텍스트에서 판정 표기 찾기 */
export function findChecks(text) {
  return [...text.matchAll(CHECK_RE)].map((m) => ({
    match: m[0],
    favor: m[2] === '유리' ? 'good' : 'bad',
    compare: m[4] === '이상' ? 'gte' : 'lte',
    value: Number(m[3]),
    sins: /^모든/.test(m[1]) ? Object.values(SINS) : m[1].split(/\s*[/·,]\s*/).map((s) => SINS[s]),
  }));
}

const toCheck = (c) => ({
  compare: c.compare,
  favor: c.favor,
  targets: c.sins.map((s) => ({ cond: `sin:${s}`, value: c.value })),
});

/** {{{#!folding ...}}} 블록 추출 (중첩 고려) */
function foldings(raw) {
  const out = [];
  let i = 0;
  for (;;) {
    const s = raw.indexOf('{{{#!folding', i);
    if (s === -1) break;
    let depth = 0;
    let j = s;
    while (j < raw.length) {
      if (raw.startsWith('{{{', j)) { depth++; j += 3; continue; }
      if (raw.startsWith('}}}', j)) { depth--; j += 3; if (depth === 0) break; continue; }
      j++;
    }
    const inner = raw.slice(s + '{{{#!folding'.length, j - 3);
    const nl = inner.indexOf('\n');
    const title = plain((nl === -1 ? inner : inner.slice(0, nl)).replace(/▼/g, ''));
    out.push({ start: s, end: j, title, body: nl === -1 ? '' : inner.slice(nl + 1) });
    i = j;
  }
  return out;
}

function resultType(title) {
  const t = title.replace(/\s/g, '');
  if (t === '' || /^결과/.test(t)) return 'normal';
  if (/^(대)?성공/.test(t)) return 'success';
  if (/^실패/.test(t)) return 'fail';
  return null;
}

/** 결과 본문에서 효과 문단(마지막 문단)만 추출 */
function effectText(t) {
  const paras = t.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (!paras.length) return '';
  const last = paras.at(-1);
  return last;
}

function makeResult(type, bodyRaw, title = '') {
  const text = effectText(plain(bodyRaw));
  const r = { type, text };
  const gifts = giftLinks(bodyRaw);
  if (gifts.length) r.giftNames = gifts;
  const chance = title.match(/(\d+(?:\.\d+)?)\s*%/);
  if (chance) r.chance = Number(chance[1]);
  return r;
}

/** 판정 안내(굵은 질문 + 판정)가 시작되기 전까지의 본문 */
function beforePrompt(raw) {
  const idx = raw.search(/(유리|불리)\s*판정/);
  if (idx === -1) return raw;
  const cut = raw.lastIndexOf('----', idx);
  if (cut !== -1) return raw.slice(0, cut);
  const bold = raw.lastIndexOf("'''", idx);
  return bold !== -1 ? raw.slice(0, raw.lastIndexOf("'''", bold - 1)) : raw;
}

/**
 * @param {{title:string, body:string}} section
 * @param {{ maxTables?: number }} [opts] maxTables: 앞에서부터 이 개수의 표만 사용 (삭제된 선택지 표 제외용)
 * @returns {{ event: object|null, issues: string[] }}
 */
export function parseEventSection(section, opts = {}) {
  const issues = [];
  const tables = parseTables(section.body).slice(0, opts.maxTables ?? Infinity);
  if (!tables.length) return { event: null, issues: ['표 없음'] };

  const event = { name: section.title, description: '', choices: [] };
  let checksFound = 0;
  const setCheck = (node, checks, where) => {
    if (!checks.length) return;
    checksFound += checks.length;
    if (node.check) {
      issues.push(`"${node.label}": 판정이 여러 개 (${where})`);
      return;
    }
    node.check = toCheck(checks[0]);
    if (checks.length > 1) issues.push(`"${node.label}": 판정 표기 ${checks.length}개 중 첫 번째만 사용`);
  };

  tables.forEach((t, ti) => {
    if (ti > 0) issues.push(`표가 ${tables.length}개 — 두 번째 표부터는 최상위 선택지로 붙였음`);
    const owner = new Array(t.width).fill(null);
    const setOwner = (cell, node) => { for (let c = cell.c0; c < cell.c1; c++) owner[c] = node; };
    const parentOf = (cell) => owner[cell.c0];
    const attach = (parent, node) => (parent ? (parent.choices ??= []) : event.choices).push(node);
    let seenChoice = false;

    for (const row of t.rows) {
      for (const cell of row) {
        const c = cell.content;
        if (!c) continue;
        const full = cell.c0 === 0 && cell.c1 === t.width;
        const isFold = /^\{\{\{#!folding/.test(c);
        const isChoice = !isFold && /^(\{\{\{[^\n]*\n)?\s*'''/.test(c);

        // 제목 / 이미지 / 설명
        if (!seenChoice && !isFold && (full || !isChoice)) {
          if (/^\{\{\{\+\d/.test(c)) continue;
          const txt = plain(c);
          if (!txt) continue;
          if (!isChoice) {
            if (!event.description) event.description = txt;
            continue;
          }
        }

        if (isFold) {
          seenChoice = true;
          const [f] = foldings(c);
          const parent = parentOf(cell);
          const type = resultType(f.title);
          if (type) {
            if (!parent) { issues.push(`위에 선택지가 없는 결과 칸 ("${f.title || '결과'}")`); continue; }
            (parent.results ??= []).push(makeResult(type, f.body, f.title));
            const inner = findChecks(plain(f.body));
            if (inner.length) setCheck(parent, inner, '결과 칸 안');
          } else {
            const node = { label: f.title };
            setCheck(node, findChecks(plain(f.body)), '하위 선택지');
            const pre = beforePrompt(f.body);
            const preText = plain(pre);
            if (EFFECT_RE.test(preText) || giftLinks(pre).length) node.results = [makeResult('normal', pre)];
            attach(parent, node);
            setOwner(cell, node);
          }
          continue;
        }

        if (isChoice) {
          seenChoice = true;
          const folds = foldings(c);
          const head = folds.length ? c.slice(0, folds[0].start) : c;
          const label = plain((head.match(/'''([\s\S]+?)'''/) ?? ['', ''])[1]);
          const node = { label };
          const checks = findChecks(plain(c));
          let hint = plain(head).split('\n').slice(1).join('\n');
          // 판정 정보는 따로 표시하므로 힌트에서는 "N 이상 시 성공"과 단독 "OO 유리 판정" 줄만 제거
          hint = hint.replace(THRESHOLD_RE, '')
            .split('\n').filter((l) => !new RegExp(`^(${SIN}(\\s*[/·,]\\s*${SIN})*|모든\\s*속성)\\s*(유리|불리)\\s*판정$`).test(l.trim()))
            .join('\n');
          hint = hint.replace(/\s*\n\s*/g, ' ').trim();
          if (hint) node.hint = hint;
          setCheck(node, checks, '선택지 칸');
          for (const f of folds) {
            const type = resultType(f.title);
            const pre = beforePrompt(f.body);
            if (type && (EFFECT_RE.test(plain(pre)) || giftLinks(pre).length)) {
              (node.results ??= []).push(makeResult(type, pre, f.title));
            } else if (!type) {
              const sub = { label: f.title };
              setCheck(sub, findChecks(plain(f.body)), '선택지 칸 안 하위 선택지');
              const subPre = beforePrompt(f.body);
              if (EFFECT_RE.test(plain(subPre))) sub.results = [makeResult('normal', subPre)];
              (node.choices ??= []).push(sub);
            }
          }
          if (/\d+(\.\d+)?\s*%\s*확률/.test(hint)) issues.push(`"${label}": 확률 표기 있음 — 결과별 확률 확인 필요`);
          attach(seenChoice && ti === 0 ? parentOf(cell) : parentOf(cell), node);
          setOwner(cell, node);
          continue;
        }

        const txt = plain(c);
        if (txt) issues.push(`해석하지 못한 칸: "${txt.slice(0, 40)}"`);
      }
    }
  });

  // 판정 문구는 있는데 읽지 못한 경우
  const usedText = tables.map((t) => section.body.slice(t.start, t.end)).join('\n');
  const mentions = (usedText.match(/시 성공/g) ?? []).length;
  if (mentions > checksFound) issues.push(`"시 성공" 표기 ${mentions}개 중 ${checksFound}개만 판정으로 인식`);

  const walk = (list) => list.forEach((n) => {
    if (!n.label) issues.push('이름 없는 선택지');
    // 하위 선택지로 이어지는 결과가 효과 없는 서술문이면 요약으로 대체
    if (n.choices?.length) {
      for (const r of n.results ?? []) {
        if (!r.gifts && !r.giftNames && !EFFECT_RE.test(r.text)) r.text = '다음 선택지로 진행';
      }
    }
    if (!n.results?.length && !n.choices?.length && !n.check) issues.push(`"${n.label}": 결과 없음`);
    if (n.check && !n.results?.length && !n.choices?.length) issues.push(`"${n.label}": 판정은 있는데 성공/실패 결과 없음`);
    walk(n.choices ?? []);
  });
  walk(event.choices);
  if (!event.choices.length) issues.push('선택지 없음');
  if (!event.description) delete event.description;

  return { event, issues };
}
