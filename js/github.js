// GitHub 저장소를 데이터 저장소로 사용 (Contents API)
// 편집자는 저장소 collaborator + Fine-grained PAT (Contents: Read and write) 필요

const KEY = 'limbus-editor-github';

export function getSettings() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) ?? {};
  } catch {
    return {};
  }
}

export function saveSettings(s) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

export const isConfigured = (s = getSettings()) => Boolean(s.owner && s.repo && s.token);

async function api(path, opts = {}) {
  const s = getSettings();
  const res = await fetch(`https://api.github.com/repos/${s.owner}/${s.repo}${path ? `/${path}` : ''}`, {
    ...opts,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${s.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(opts.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const err = new Error(`GitHub ${res.status}: ${body.message ?? res.statusText}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');
const branch = () => getSettings().branch || 'main';

export function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

const base64ToText = (b64) =>
  new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0)));

/** @returns {Promise<{sha:string, text:string} | null>} */
export async function getFile(path) {
  try {
    const j = await api(`contents/${encPath(path)}?ref=${encodeURIComponent(branch())}`);
    // 1MB 초과 파일은 content가 비어 있으므로 blob API로 다시 받음
    const b64 = j.content || (await api(`git/blobs/${j.sha}`)).content;
    return { sha: j.sha, text: base64ToText(b64) };
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

export async function getSha(path) {
  try {
    return (await api(`contents/${encPath(path)}?ref=${encodeURIComponent(branch())}`)).sha;
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

/** 파일 생성/수정. sha가 현재 원격과 다르면 409 → 다른 사람이 먼저 수정한 것 */
export async function putFile(path, base64, sha, message) {
  const j = await api(`contents/${encPath(path)}`, {
    method: 'PUT',
    body: JSON.stringify({ message, content: base64, sha: sha ?? undefined, branch: branch() }),
  });
  return j.content.sha;
}

export const textToBase64 = (text) => bytesToBase64(new TextEncoder().encode(text));

export async function checkAccess() {
  const s = getSettings();
  const j = await api('');
  if (!j.permissions?.push) throw new Error(`${s.owner}/${s.repo}에 쓰기 권한이 없습니다.`);
  return j;
}
