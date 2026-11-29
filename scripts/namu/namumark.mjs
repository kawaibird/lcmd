// 나무마크(나무위키 문법) 최소 파서 — 일회성 가져오기용
// 문단 분리, 표(셀 병합 포함) 파싱, 서식 제거

/** 제목 문자열에서 서식을 걷어낸 순수 텍스트 */
function cleanTitle(t) {
  return plain(t.replace(/\[anchor\([^)]*\)\]/g, '')).replace(/^--|--$/g, '').trim();
}

/**
 * 문단(== 제목 ==) 단위로 분리
 * @returns {{ level:number, title:string, path:string[], body:string }[]}
 */
export function splitSections(text) {
  const lines = text.split('\n');
  const out = [];
  const stack = []; // { level, title }
  let cur = { level: 0, title: '', path: [], bodyLines: [] };
  const push = () => out.push({ level: cur.level, title: cur.title, path: cur.path, body: cur.bodyLines.join('\n') });

  for (const line of lines) {
    const m = line.match(/^(={1,6})#?\s*(.*?)\s*#?\1\s*$/);
    if (m) {
      push();
      const level = m[1].length;
      const title = cleanTitle(m[2]);
      while (stack.length && stack.at(-1).level >= level) stack.pop();
      const path = [...stack.map((s) => s.title), title];
      stack.push({ level, title });
      cur = { level, title, path, bodyLines: [] };
    } else {
      cur.bodyLines.push(line);
    }
  }
  push();
  return out;
}

/* ------------------------------------------------------------------ */
/* 표                                                                 */
/* ------------------------------------------------------------------ */

function parseCellAttrs(raw) {
  let s = raw.replace(/^[ \t]+/, '');
  let colspan;
  let rowspan;
  for (;;) {
    const m = s.match(/^<([^<>\n]*)>/);
    if (!m) break;
    const a = m[1];
    let mm;
    if ((mm = a.match(/^-(\d+)$/))) colspan = Number(mm[1]);
    else if ((mm = a.match(/^[\^v]?\|(\d+)$/))) rowspan = Number(mm[1]);
    else if (!/^[\w-]+(=.*)?$|^[(:)]$/.test(a)) break; // 셀 속성이 아니면 본문
    s = s.slice(m[0].length).replace(/^[ \t]+/, '');
  }
  return { colspan, rowspan, content: s.trim() };
}

/**
 * 본문에서 표들을 찾아 행/셀 구조로 반환. {{{ }}} 블록 안의 || 는 구분자로 보지 않음.
 * 각 셀에는 그리드 위치(r, c0, c1)가 계산되어 들어감.
 */
export function parseTables(body) {
  const tables = [];
  let i = 0;
  const n = body.length;
  const atLineStart = (p) => p === 0 || body[p - 1] === '\n';

  while (i < n) {
    if (atLineStart(i) && body.startsWith('||', i)) {
      const start = i;
      const rows = [];
      while (i < n && atLineStart(i) && body.startsWith('||', i)) {
        i += 2;
        const cells = [];
        let depth = 0;
        let cellStart = i;
        for (;;) {
          if (i >= n) {
            cells.push(body.slice(cellStart, i));
            break;
          }
          if (body.startsWith('{{{', i)) { depth++; i += 3; continue; }
          if (depth > 0 && body.startsWith('}}}', i)) { depth--; i += 3; continue; }
          if (depth === 0 && body.startsWith('||', i)) {
            cells.push(body.slice(cellStart, i));
            i += 2;
            // 행 끝: || 뒤에 공백만 있고 줄바꿈/끝
            let j = i;
            while (j < n && (body[j] === ' ' || body[j] === '\t')) j++;
            if (j >= n || body[j] === '\n') {
              i = j < n ? j + 1 : j;
              break;
            }
            cellStart = i;
            continue;
          }
          i++;
        }
        rows.push(cells);
      }
      tables.push({ start, end: i, rows: layout(rows) });
      continue;
    }
    const nl = body.indexOf('\n', i);
    i = nl === -1 ? n : nl + 1;
  }
  for (const t of tables) t.width = Math.max(0, ...t.rows.flat().map((c) => c.c1));
  return tables;
}

/** rowspan/colspan을 반영해 셀의 그리드 좌표 계산 */
function layout(rawRows) {
  const occ = [];
  const taken = (r, c) => occ[r]?.[c];
  const take = (r, c) => { (occ[r] ??= [])[c] = true; };
  return rawRows.map((cells, r) => {
    const out = [];
    let c = 0;
    let pending = 1; // 옛 문법: 빈 셀(||||)은 다음 셀의 colspan 증가
    for (const raw of cells) {
      if (raw === '') { pending++; continue; }
      const { colspan, rowspan, content } = parseCellAttrs(raw);
      while (taken(r, c)) c++;
      const cs = colspan ?? pending;
      const rs = rowspan ?? 1;
      pending = 1;
      for (let rr = r; rr < r + rs; rr++) for (let cc = c; cc < c + cs; cc++) take(rr, cc);
      out.push({ raw, content, colspan: cs, rowspan: rs, r, c0: c, c1: c + cs });
      c += cs;
    }
    return out;
  });
}

/* ------------------------------------------------------------------ */
/* 서식 제거                                                           */
/* ------------------------------------------------------------------ */

/** 각주 [* ...] 제거 (안쪽 [[링크]] 고려) */
function stripFootnotes(s) {
  let out = '';
  let i = 0;
  while (i < s.length) {
    if (s.startsWith('[*', i)) {
      let depth = 0;
      let j = i;
      for (; j < s.length; j++) {
        if (s[j] === '[') depth++;
        else if (s[j] === ']') { depth--; if (depth === 0) break; }
      }
      i = j + 1;
      continue;
    }
    out += s[i++];
  }
  return out;
}

/** 나무마크 → 순수 텍스트 (줄바꿈 유지) */
export function plain(s) {
  let t = stripFootnotes(s);
  t = t.replace(/\[br\]/gi, '\n');
  t = t.replace(/\[\[파일:[^\]]*\]\]/g, '');
  t = t.replace(/\[(?:include|anchor|age|dday|youtube|목차|tableofcontents|각주|footnote)[^\]]*\]/gi, '');
  // [[대상|표시]] / [[대상]] (표시 텍스트 안의 서식 허용)
  for (let k = 0; k < 3; k++) {
    t = t.replace(/\[\[([^\[\]|]*)\|((?:[^\[\]]|\[(?!\[))*)\]\]/g, '$2');
  }
  t = t.replace(/\[\[([^\[\]|]*)\]\]/g, (_, a) => a.split('/').pop().replace(/^#/, ''));
  t = t.replace(/\{\{\{#!(?:wiki|folding|html)[^\n]*\n?/g, '');
  t = t.replace(/\{\{\{#!html@text@[^}]*/g, '');
  t = t.replace(/\{\{\{(?:[+-]\d+|#[^\s{}]+)\s?/g, '');
  t = t.replace(/\{\{\{|\}\}\}/g, '');
  t = t.replace(/<\/?span[^>]*>/g, '');
  t = t.replace(/'''|''|~~|__|,,|\^\^/g, '');
  t = t.replace(/(^|\s)--(\S(?:.*?\S)?)--(?=\s|$)/g, '$1$2');
  t = t.replace(/^-{4,}\s*$/gm, '');
  t = t.replace(/[ \t]+/g, ' ');
  t = t.split('\n').map((l) => l.trim()).join('\n');
  t = t.replace(/\n{3,}/g, '\n\n');
  return t.trim();
}

/**
 * 문서 안의 E.G.O 기프트 링크에서 기프트 이름 추출.
 * 보통 앵커(#이름)를 쓰지만, 앵커가 문단 번호(#s-3.3.6)면 표시 텍스트를 사용
 */
export function giftLinks(raw) {
  const names = [];
  const re = /\[\[([^\[\]|]*E\.G\.O 기프트[^\[\]|#]*)#([^\[\]|]+)\|((?:[^\[\]]|\[(?!\[))*)\]\]/g;
  let m;
  while ((m = re.exec(raw))) {
    const anchor = m[2].trim();
    names.push(/^s-[\d.]+$/.test(anchor) ? plain(m[3]) : anchor);
  }
  return [...new Set(names)];
}
