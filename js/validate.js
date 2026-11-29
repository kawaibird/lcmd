// 데이터 무결성 검사 (브라우저 편집기와 scripts/validate.mjs 공용)
import { ALL_MODES, COMPARE, FAVOR, normEntry, packModes } from './model.js';

const RESULT_TYPES = ['success', 'fail', 'normal'];

export function validate(raw) {
  const errors = [];
  const warnings = [];
  const { conditions, themepacks: packs, events, gifts } = raw;

  // 조건 등록부
  const condRefs = new Set();
  for (const c of conditions.items ?? []) {
    if (!conditions.kinds?.[c.kind]) errors.push(`조건 "${c.key}": 알 수 없는 kind "${c.kind}"`);
    const ref = `${c.kind}:${c.key}`;
    if (condRefs.has(ref)) errors.push(`조건 "${ref}" 중복`);
    condRefs.add(ref);
  }

  const uniqueIds = (list, label) => {
    const seen = new Set();
    for (const item of list) {
      if (!item.id) errors.push(`${label}: id 없음 (${JSON.stringify(item.name)})`);
      else if (seen.has(item.id)) errors.push(`${label}: id 중복 "${item.id}"`);
      seen.add(item.id);
      if (!item.name) errors.push(`${label} "${item.id}": 이름 없음`);
    }
    return seen;
  };
  const eventIds = uniqueIds(events, '이벤트');
  const giftIds = uniqueIds(gifts, '기프트');
  uniqueIds(packs, '테마팩');

  // 테마팩
  const usedEvents = new Set();
  for (const p of packs) {
    const name = `테마팩 "${p.name || p.id}"`;
    for (const m of p.modes ?? []) if (!ALL_MODES.includes(m)) errors.push(`${name}: 알 수 없는 모드 "${m}"`);
    for (const f of p.floors ?? []) if (!Number.isInteger(f)) errors.push(`${name}: 층은 정수여야 함 (${f})`);
    const seen = new Set();
    for (const entry of p.events ?? []) {
      const { id, modes } = normEntry(entry, p);
      if (!eventIds.has(id)) errors.push(`${name}: 없는 이벤트 "${id}"`);
      if (seen.has(id)) warnings.push(`${name}: 이벤트 "${id}" 중복 등록`);
      seen.add(id);
      usedEvents.add(id);
      for (const m of modes) {
        if (!packModes(p).includes(m)) warnings.push(`${name}: 이벤트 "${id}"의 모드 "${m}"가 테마팩 모드에 없음`);
      }
    }
  }

  // 이벤트 (선택지 트리)
  const usedGifts = new Set();
  const walk = (choices, where) => {
    (choices ?? []).forEach((c, i) => {
      const w = `${where} > ${c.label || `#${i + 1}`}`;
      if (!c.label) errors.push(`${w}: 선택지 문구 없음`);
      const hasContent = c.choices?.length || c.check || c.results?.length;
      if (!hasContent) warnings.push(`${w}: 하위 선택지/판정/결과가 모두 없음`);
      if (c.check) {
        if (!COMPARE[c.check.compare]) errors.push(`${w}: 판정 방식(compare)은 gte(이상) 또는 lte(이하)여야 함`);
        if (c.check.favor != null && !FAVOR[c.check.favor]) errors.push(`${w}: favor는 good(유리) 또는 bad(불리)여야 함`);
        const ts = c.check.targets ?? [];
        if (!ts.length) errors.push(`${w}: 판정에 성공값이 하나도 없음`);
        const checkConds = (list, label) => {
          const seen = new Set();
          for (const t of list) {
            if (t.cond) {
              if (!condRefs.has(t.cond)) errors.push(`${w}: 알 수 없는 ${label} 조건 "${t.cond}"`);
            } else if (!t.label) errors.push(`${w}: ${label} 조건이 비어 있음`);
            const key = t.cond ?? `custom:${t.label}`;
            if (seen.has(key)) warnings.push(`${w}: ${label} 조건 "${key}" 중복`);
            seen.add(key);
            if (typeof t.value !== 'number' || Number.isNaN(t.value)) errors.push(`${w}: ${label} 값은 숫자여야 함 (${key})`);
            else if (label === '보정' && t.value === 0) warnings.push(`${w}: 보정 값이 0 (${key})`);
          }
        };
        checkConds(ts, '성공값');
        checkConds(c.check.bonuses ?? [], '보정');
      }
      const chanceSum = {};
      for (const r of c.results ?? []) {
        if (!RESULT_TYPES.includes(r.type)) errors.push(`${w}: 결과 종류 "${r.type}" 잘못됨`);
        if (r.chance != null) {
          if (typeof r.chance !== 'number' || !(r.chance > 0 && r.chance <= 100)) {
            errors.push(`${w}: 확률은 0 초과 100 이하의 숫자여야 함 (${r.chance})`);
          } else chanceSum[r.type] = (chanceSum[r.type] ?? 0) + r.chance;
        }
        for (const gid of r.gifts ?? []) {
          if (!giftIds.has(gid)) errors.push(`${w}: 없는 기프트 "${gid}"`);
          usedGifts.add(gid);
        }
      }
      for (const [type, sum] of Object.entries(chanceSum)) {
        if (sum > 100.0001) warnings.push(`${w}: "${type}" 결과 확률 합계가 100%를 넘음 (${sum}%)`);
      }
      walk(c.choices, w);
    });
  };
  for (const e of events) walk(e.choices, `이벤트 "${e.name || e.id}"`);

  for (const e of events) {
    if (!usedEvents.has(e.id) && !e.common) warnings.push(`이벤트 "${e.name}"이(가) 어떤 테마팩에도 없음 (공용 이벤트도 아님)`);
    if (e.common && usedEvents.has(e.id)) warnings.push(`공용 이벤트 "${e.name}"이(가) 테마팩에도 따로 등록됨`);
  }


  // 인격
  const identities = raw.identities ?? [];
  uniqueIds(identities, '인격');
  for (const idt of identities) {
    const name = `인격 "${idt.name || idt.id}"`;
    if (!condRefs.has(`sinner:${idt.sinner}`)) errors.push(`${name}: 알 수 없는 수감자 "${idt.sinner}"`);
    if (!idt.skills?.length) warnings.push(`${name}: 스킬이 없음`);
    (idt.skills ?? []).forEach((s, i) => {
      const w = `${name} 스킬 ${s.name || `#${i + 1}`}`;
      if (!condRefs.has(`sin:${s.sin}`)) errors.push(`${w}: 알 수 없는 속성 "${s.sin}"`);
      if (s.attack != null && !condRefs.has(`attack:${s.attack}`)) errors.push(`${w}: 알 수 없는 공격 유형 "${s.attack}"`);
      for (const k of ['base', 'power']) {
        if (typeof s[k] !== 'number' || Number.isNaN(s[k])) errors.push(`${w}: ${k === 'base' ? '기본 수치' : '코인 위력'}가 숫자가 아님`);
      }
      if (!Number.isInteger(s.coins) || s.coins < 0 || s.coins > 20) errors.push(`${w}: 코인 수는 0~20 정수여야 함`);
    });
  }

  return { errors, warnings };
}
