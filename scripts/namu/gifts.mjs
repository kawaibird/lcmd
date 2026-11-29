// 나무위키 E.G.O 기프트 문서 → 기프트 목록
import { splitSections, plain } from './namumark.mjs';

const ROMAN = { 'Ⅰ': 1, 'Ⅱ': 2, 'Ⅲ': 3, 'Ⅳ': 4, 'Ⅴ': 5 };
/** 키워드 아이콘이 없는 기프트는 소속 문단 제목을 키워드로 사용 */
const FALLBACK_KEYWORDS = new Set(['참격', '관통', '타격', '범용']);

function field(card, label) {
  const m = card.match(new RegExp(`'''${label}''' \\|\\|([\\s\\S]*?)(?=\\|\\|\\s*\\n?\\s*\\|\\| '''|\\|\\|\\s*$)`, 'm'));
  return m ? plain(m[1].replace(/^<[^>]*>/, '')) : '';
}

/**
 * @param {string} text 문서 원문
 * @param {string} docLabel 출처 표시용 문서 이름
 * @returns {{ gifts: object[], issues: string[] }}
 */
export function parseGiftDoc(text, docLabel) {
  const gifts = [];
  const issues = [];
  for (const sec of splitSections(text)) {
    if (sec.path.some((t) => t.includes('삭제된'))) continue;
    const parts = sec.body.split(/^\[anchor\(/m).slice(1);
    for (const part of parts) {
      const anchor = part.slice(0, part.indexOf(')]')).trim();
      const card = part.slice(part.indexOf(')]') + 2);
      if (!card.includes("'''등급'''")) continue;

      const head = card.slice(0, card.indexOf('기프트 상세 정보'));
      const title = head.match(/'''\{\{\{#!html@text@([^<]*)<\/span>\}\}\}'''\s*'''(.+?)'''/);
      const name = title ? plain(title[2]) : anchor;
      const icons = [...head.matchAll(/림버스컴퍼니_([^.\]|]+)\.png/g)].map((m) => m[1]).filter((k) => k !== '코스트');
      const cost = head.match(/코스트\.png[\s\S]*?'''(\d+)'''/);
      const tierText = field(card, '등급');
      const tier = /^\d+$/.test(tierText) ? Number(tierText) : (ROMAN[title?.[1]?.trim()] ?? (tierText || undefined));

      const effect = field(card, '효과');
      const en = card.match(/국명=미국, 출력= \)\]\s*([^\[\n|]+)/);

      const g = {
        name,
        tier,
        keyword: icons[0] || (FALLBACK_KEYWORDS.has(sec.title) ? sec.title : undefined),
        cost: cost ? Number(cost[1]) : undefined,
        description: effect || undefined,
        firstSeen: field(card, '첫 등장') || undefined,
        hardOnly: /하드 난이도 한정/.test(head) || undefined,
        extremeOnly: /익스트림 난이도 한정/.test(head) || undefined,
        category: `${docLabel} · ${sec.path.filter((t) => t !== '목록').join(' > ')}`,
        aliases: en ? [en[1].trim()] : undefined,
      };
      if (!effect) issues.push(`기프트 "${name}": 효과를 읽지 못함`);
      if (name !== anchor) g.anchor = anchor;
      gifts.push(g);
    }
  }
  return { gifts, issues };
}
