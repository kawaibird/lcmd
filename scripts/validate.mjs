// 데이터 무결성 검사: npm run validate  (또는 node scripts/validate.mjs)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { FILES } from '../js/model.js';
import { validate } from '../js/validate.js';

const dataDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
const raw = Object.fromEntries(FILES.map((n) => [n, JSON.parse(readFileSync(join(dataDir, `${n}.json`), 'utf8'))]));

const { errors, warnings } = validate(raw);
warnings.forEach((w) => console.warn(`⚠ ${w}`));
errors.forEach((e) => console.error(`✖ ${e}`));
console.log(`\n테마팩 ${raw.themepacks.length} / 이벤트 ${raw.events.length} / 기프트 ${raw.gifts.length} — 오류 ${errors.length}, 경고 ${warnings.length}`);
process.exit(errors.length ? 1 : 0);
