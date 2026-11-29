// 나무위키 수감자 인격 문서 → 인격 목록
// 인격은 두 가지 틀 중 하나로 정리되어 있다 (둘 다 인격 정보 전체를 담음).
//   [include(틀:Limbus Company/인격, ...)]            — 일반 인격
//   [include(틀:Limbus Company/인격/추가스킬, ...)]   — 추가 스킬(스킬N추가M)이 있는 인격
import { plain } from './namumark.mjs';

const TEMPLATE = '[include(틀:Limbus Company/인격,';
const EXTRA_TEMPLATE = '[include(틀:Limbus Company/인격/추가스킬,';

/** 틀 인자 블록들을 { 키: 값 } 객체로 반환 */
export function templateBlocks(text, template = TEMPLATE) {
  const out = [];
  let i = 0;
  for (;;) {
    const s = text.indexOf(template, i);
    if (s === -1) break;
    // 짝이 맞는 ")]" 찾기 (값 안의 괄호 고려)
    let depth = 1;
    let j = s + template.length;
    for (; j < text.length; j++) {
      const ch = text[j];
      if (ch === '(') depth++;
      else if (ch === ')') { depth--; if (depth === 0 && text[j + 1] === ']') break; }
    }
    const body = text.slice(s + template.length, j);
    i = j + 2;

    // "키=" 위치를 기준으로 분리 (값 안의 쉼표에 영향받지 않도록).
    // 쉼표 없이 줄바꿈만 있는 경우, "@키=" 형태도 키로 인식
    const keys = [...body.matchAll(/(?:^|,|\n)[ \t]*@?([가-힣A-Za-z0-9_]+)=/g)];
    const args = {};
    keys.forEach((m, k) => {
      const start = m.index + m[0].length;
      const end = k + 1 < keys.length ? keys[k + 1].index : body.length;
      args[m[1]] = body.slice(start, end).replace(/,\s*$/, '').replace(/\\,/g, ',').trim();
    });
    out.push(args);
  }
  return out;
}

const num = (v) => {
  if (v == null) return undefined;
  const m = plain(v).match(/[+-]?\d+/);
  return m ? Number(m[0]) : undefined;
};

/** 틀 인자에서 스킬 하나 읽기 (prefix 예: "스킬1", "스킬3추가1") */
function readSkill(a, prefix, label, sinKeys, attackKeys) {
  if (!a[`${prefix}이름`]) return null;
  // 코인 수. "파괴불가코인=12"는 1·2번 코인이 파괴 불가라는 뜻(개수 아님).
  // 코인 키가 없으면 "코인N효과"의 최대 N, 그것도 없으면 파괴불가 코인 번호 개수로 추정
  const unbreakable = plain(a[`${prefix}파괴불가코인`] ?? '').replace(/\D/g, '');
  const coinIdx = Object.keys(a)
    .map((k) => k.match(new RegExp(`^${prefix}코인(\\d+)효과$`))?.[1]).filter(Boolean).map(Number);
  const coinsGuess = coinIdx.length ? Math.max(...coinIdx) : (unbreakable ? unbreakable.length : undefined);
  const s = {
    name: `${label} ${plain(a[`${prefix}이름`])}`,
    sin: sinKeys[plain(a[`${prefix}죄악속성`] ?? '')],
    attack: attackKeys[plain(a[`${prefix}공격유형`] ?? '')],
    base: num(a[`${prefix}스킬위력`]),
    coins: num(a[`${prefix}코인`]) ?? coinsGuess,
    power: num(a[`${prefix}코인위력`]),
  };
  if (num(a[`${prefix}코인`]) == null && coinsGuess != null) s.coinsGuessed = true;
  if (!s.attack) delete s.attack;
  return s;
}

/**
 * @param {string} text 문서 원문
 * @param {Record<string,string>} sinKeys  죄악 속성 이름 → 키
 * @param {Record<string,string>} attackKeys 공격 유형 이름 → 키
 */
export function parseIdentityDoc(text, sinKeys, attackKeys) {
  const identities = [];
  const issues = [];
  const blocks = [
    ...templateBlocks(text).map((a) => ({ a, pos: 0 })),
    ...templateBlocks(text, EXTRA_TEMPLATE).map((a) => ({ a, pos: 1 })),
  ];

  for (const { a } of blocks) {
    const name = plain(a['인격'] ?? '');
    const sinner = plain(a['수감자'] ?? '');
    if (!name) continue;
    const where = `${sinner} · ${name}`;
    const skills = [];
    // 이벤트 판정(코인 토스)은 기본 스킬 1~3만 사용
    for (let n = 1; n <= 3; n++) {
      const s = readSkill(a, `스킬${n}`, `${n}스킬`, sinKeys, attackKeys);
      if (!s) { issues.push(`${where}: ${n}스킬 없음`); continue; }
      if (!s.sin) issues.push(`${where}: ${s.name} 죄악 속성 인식 실패`);
      for (const k of ['base', 'coins', 'power']) {
        if (s[k] == null) issues.push(`${where}: ${s.name} ${k} 없음`);
      }
      if (s.coinsGuessed) {
        issues.push(`${where}: ${s.name} 코인 수 표기가 없어 코인 효과 개수로 추정 (${s.coins}개)`);
        delete s.coinsGuessed;
      }
      skills.push(s);
    }
    // 추가 스킬: 판정 계산에는 쓰지 않고 확장용으로 보관
    const extraSkills = [];
    for (let n = 1; n <= 3; n++) {
      for (let m = 1; m <= 5; m++) {
        const s = readSkill(a, `스킬${n}추가${m}`, `${n}스킬(추가${m})`, sinKeys, attackKeys);
        if (s) { delete s.coinsGuessed; extraSkills.push(s); }
      }
    }
    identities.push({
      name,
      sinnerName: sinner,
      rarity: plain(a['등급'] ?? '') || undefined,
      released: plain(a['출시시기'] ?? '') || undefined,
      skills,
      extraSkills: extraSkills.length ? extraSkills : undefined,
    });
  }
  return { identities, issues };
}
