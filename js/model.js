// 데이터 로드, 정규화, 역방향 인덱스 생성 (뷰어/편집기 공용)

export const FILES = ['conditions', 'themepacks', 'events', 'gifts', 'identities'];
export const MODES = { normal: '일반', hard: '하드' };
export const ALL_MODES = Object.keys(MODES);
export const RESULT_LABEL = { success: '성공', fail: '실패', normal: '결과' };
/** 판정 방식: 코인 토스 수치가 성공값 이상(gte) / 이하(lte)이면 성공 */
export const COMPARE = { gte: '이상', lte: '이하' };
/** 나무위키 표기 "OO 유리 판정" / "OO 불리 판정" */
export const FAVOR = { good: '유리', bad: '불리' };

export async function fetchRaw(base = 'data') {
  const out = await Promise.all(FILES.map(async (n) => {
    const res = await fetch(`${base}/${n}.json`, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${base}/${n}.json 로드 실패 (${res.status})`);
    return res.json();
  }));
  return Object.fromEntries(FILES.map((n, i) => [n, out[i]]));
}

/** 테마팩 등장 모드 (생략 시 일반+하드) */
export const packModes = (p) => (p.modes?.length ? p.modes : ALL_MODES);

/** 테마팩의 이벤트 항목: "id" 또는 { id, modes } -> { id, modes } */
export function normEntry(entry, pack) {
  const e = typeof entry === 'string' ? { id: entry } : entry;
  return { id: e.id, modes: e.modes?.length ? e.modes : packModes(pack) };
}

export const inMode = (modes, mode) => mode === 'all' || modes.includes(mode);

/** 선택지 트리 순회. fn(choice, path) — path는 루트부터 해당 선택지까지의 배열 */
export function walkChoices(choices, fn, path = []) {
  for (const c of choices ?? []) {
    const p = [...path, c];
    fn(c, p);
    walkChoices(c.choices, fn, p);
  }
}

export function buildDb(raw) {
  const db = {
    raw,
    kinds: raw.conditions.kinds,
    conditions: raw.conditions.items,
    packs: raw.themepacks,
    events: raw.events,
    gifts: raw.gifts,
    identities: raw.identities ?? [],
    identityById: new Map(),
    condByRef: new Map(),
    packById: new Map(),
    eventById: new Map(),
    giftById: new Map(),
    appearances: new Map(), // eventId -> [{ pack, modes }]
    giftSources: new Map(), // giftId  -> [{ event, path, result }]
  };

  for (const c of db.conditions) db.condByRef.set(`${c.kind}:${c.key}`, c);
  for (const p of db.packs) db.packById.set(p.id, p);
  for (const e of db.events) db.eventById.set(e.id, e);
  for (const g of db.gifts) db.giftById.set(g.id, g);
  for (const i of db.identities) db.identityById.set(i.id, i);

  for (const p of db.packs) {
    for (const entry of p.events ?? []) {
      const { id, modes } = normEntry(entry, p);
      if (!db.appearances.has(id)) db.appearances.set(id, []);
      db.appearances.get(id).push({ pack: p, modes });
    }
  }

  for (const e of db.events) {
    walkChoices(e.choices, (choice, path) => {
      for (const result of choice.results ?? []) {
        for (const gid of result.gifts ?? []) {
          if (!db.giftSources.has(gid)) db.giftSources.set(gid, []);
          db.giftSources.get(gid).push({ event: e, path, result });
        }
      }
    });
  }
  return db;
}

/** 판정 대상 표시 정보 */
export function condInfo(db, t) {
  if (t.cond) {
    const c = db.condByRef.get(t.cond);
    if (c) return { name: c.name, color: c.color, kind: c.kind, kindLabel: db.kinds[c.kind]?.label ?? c.kind, image: c.image };
    return { name: t.cond, kind: 'unknown', kindLabel: '?' };
  }
  return { name: t.label || '(미입력)', kind: 'custom', kindLabel: '특수' };
}

/**
 * 가장 유리한 성공값을 가진 대상들.
 * gte(이상 성공) → 성공값이 낮을수록 유리, lte(이하 성공) → 높을수록 유리
 */
export function bestTargets(check) {
  // 불리 판정에 적힌 속성은 "불리한" 속성이므로 ★ 대상이 아님
  if (check?.favor === 'bad') return [];
  const ts = (check?.targets ?? []).filter((t) => typeof t.value === 'number');
  if (!ts.length) return [];
  const vals = ts.map((t) => t.value);
  const best = check.compare === 'lte' ? Math.max(...vals) : Math.min(...vals);
  return ts.filter((t) => t.value === best);
}

/** 판정에 도움이 되는 보정 (gte면 +, lte면 -) */
export function isHelpfulBonus(check, b) {
  return check.compare === 'lte' ? b.value < 0 : b.value > 0;
}

export const condKey = (t) => t.cond ?? `custom:${t.label}`;

/** 이벤트 전체에서 "유리"로 표시되는 조건 key 목록 (최적 성공값 + 유리한 보정) */
export function eventBestConds(e) {
  const set = new Set();
  walkChoices(e.choices, (c) => {
    if (!c.check) return;
    for (const t of bestTargets(c.check)) set.add(condKey(t));
    for (const b of c.check.bonuses ?? []) if (isHelpfulBonus(c.check, b)) set.add(condKey(b));
  });
  return set;
}

export function formatBonus(v) {
  return v > 0 ? `+${v}` : String(v);
}

/**
 * 해당 판정에서 적용되는 보정 합계 (여러 개면 단순 합산)
 * facts: 참인 조건 key 집합 (예: "sin:wrath", "sinner:outis", "attack:blunt", "custom:...")
 */
export function appliedBonus(check, facts) {
  let sum = 0;
  for (const b of check.bonuses ?? []) if (facts.has(condKey(b))) sum += b.value;
  return sum;
}

export const headsFromSp = (sp) => 50 + (Number(sp) || 0);

/**
 * 성공 확률 (0~1)
 * 수치 = base + (앞면 수 × power) + bonus, 앞면 수 ~ 이항분포(coins, heads%)
 * 판정 규칙이 다르면 이 함수만 고치면 됨
 */
export function successChance(check, target, { base, coins, power, heads }, bonus = 0) {
  const p = Math.min(Math.max(heads / 100, 0), 1);
  const n = Math.max(0, Math.floor(coins));
  let total = 0;
  let comb = 1; // C(n, k)
  for (let k = 0; k <= n; k++) {
    if (k > 0) comb = (comb * (n - k + 1)) / k;
    const v = base + k * power + bonus;
    const ok = check.compare === 'lte' ? v <= target.value : v >= target.value;
    if (ok) total += comb * p ** k * (1 - p) ** (n - k);
  }
  return total;
}

export function eventGiftIds(e) {
  const ids = new Set();
  walkChoices(e.choices, (c) => {
    for (const r of c.results ?? []) for (const g of r.gifts ?? []) ids.add(g);
  });
  return [...ids];
}

/* ---------------- 인격 ---------------- */

/**
 * 성공값 대상(target)에 사용할 수 있는 인격 스킬
 * - 죄악 속성 대상: 같은 속성의 스킬
 * - 공격 유형 대상: 같은 공격 유형의 스킬
 * - 수감자 대상: 해당 수감자의 인격이면 모든 스킬
 * - 직접 입력 대상: 모든 스킬
 */
export function skillsFor(identity, target) {
  const skills = identity.skills ?? [];
  if (!target.cond) return skills;
  const [kind, key] = target.cond.split(':');
  if (kind === 'sin') return skills.filter((s) => s.sin === key);
  if (kind === 'attack') return skills.filter((s) => s.attack === key);
  if (kind === 'sinner') return identity.sinner === key ? skills : [];
  return skills;
}

/** 인격 + 스킬로 참이 되는 조건 key 집합 (보정 자동 적용용) */
export function identityFacts(identity, skill, extra = []) {
  const facts = new Set(extra);
  if (identity.sinner) facts.add(`sinner:${identity.sinner}`);
  if (skill.sin) facts.add(`sin:${skill.sin}`);
  if (skill.attack) facts.add(`attack:${skill.attack}`);
  return facts;
}

/**
 * 인격으로 해당 성공값 대상을 판정할 때 가장 좋은 스킬과 확률
 * @returns {{ p:number, skill:object, bonus:number } | null}  사용할 수 있는 스킬이 없으면 null
 */
export function bestSkillChance(check, target, identity, sp, extraFacts = []) {
  let best = null;
  for (const skill of skillsFor(identity, target)) {
    if (![skill.base, skill.coins, skill.power].every((v) => typeof v === 'number')) continue;
    const bonus = appliedBonus(check, identityFacts(identity, skill, extraFacts));
    const p = successChance(check, target, { ...skill, heads: headsFromSp(sp) }, bonus);
    if (!best || p > best.p) best = { p, skill, bonus };
  }
  return best;
}

/**
 * 판정 하나에 대해 인격별 최고 성공 확률 순위
 * @param {number|((identity)=>number)} sp 정신력 (인격별로 다르면 함수)
 */
export function rankIdentities(check, identities, sp, extraFacts = []) {
  const spOf = typeof sp === 'function' ? sp : () => sp;
  const rows = [];
  for (const identity of identities) {
    let best = null;
    for (const target of check.targets ?? []) {
      const r = bestSkillChance(check, target, identity, spOf(identity), extraFacts);
      if (r && (!best || r.p > best.p)) best = { ...r, target };
    }
    if (best) rows.push({ identity, ...best });
  }
  return rows.sort((a, b) => b.p - a.p);
}
