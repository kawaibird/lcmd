export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';

function chosung(s) {
  return [...s].map((c) => {
    const code = c.charCodeAt(0) - 0xac00;
    return code >= 0 && code < 11172 ? CHO[Math.floor(code / 588)] : c;
  }).join('');
}

const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, '');

/** 부분 일치 + 초성 검색 (예: "ㄱㅇ" -> "거울") */
export function matches(haystack, query) {
  const q = norm(query);
  if (!q) return true;
  const t = norm(haystack);
  if (t.includes(q)) return true;
  if ([...q].every((c) => CHO.includes(c))) return chosung(t).includes(q);
  return false;
}

/** "a.0.b" 형태의 경로로 값 읽기/쓰기 */
export function getPath(obj, path) {
  if (!path) return obj;
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

export function setPath(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const parent = getPath(obj, keys.join('.'));
  if (value === undefined) delete parent[last];
  else parent[last] = value;
}

export function newId(prefix, existing) {
  let id;
  do {
    id = `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  } while (existing.has(id));
  return id;
}

export const clone = (v) => JSON.parse(JSON.stringify(v));
