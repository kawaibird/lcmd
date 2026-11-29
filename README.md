# 거울 던전 이벤트 도우미 (림버스 컴퍼니 비공식)

모바일에서도 쓸 수 있는 정적 웹앱입니다. 빌드 과정 없이 HTML/CSS/JS + JSON 데이터만으로 동작하고,
데이터 편집은 **GitHub 저장소를 저장소(DB)로 사용**하는 내장 편집기로 합니다.

## 기능
| 화면 | 내용 |
|---|---|
| 테마팩 | 층 필터 → 등장 이벤트, 이벤트별 유리 조건·획득 기프트 |
| 이벤트 | 유리 속성 필터 → 등장 테마팩, 선택지 트리(추가 선택지 포함)와 조건별 성공값 |
| 에고 기프트 | 등급 필터 → 획득 경로(선택지 → 선택지 → 성공/실패), 해당 판정, 등장 테마팩 |
| 상단 전체/일반/하드 | 모든 화면을 해당 난이도에 등장하는 것만으로 필터 |
| 데이터 편집 (`#/edit`) | 테마팩·이벤트·기프트·판정 조건 편집, 이미지 업로드, GitHub 커밋 |

- 검색은 부분 일치 + **초성 검색**(예: `ㄱㅇ` → 거울)
- 판정은 이벤트마다 **이상/이하** 방식을 따로 지정하며, 선택지마다 가장 유리한 성공값에 ★ 표시
  (이상 → 가장 낮은 값, 이하 → 가장 높은 값). 추가 보정(예: 오티스 +2)은 유리하면 초록, 불리하면 빨강
- 결과에 확률(%)을 붙일 수 있음 (예: 슬롯 1% 기프트)
- **성공 확률 · 내 편성** (이벤트·기프트 상세): 수감자 12명의 현재 인격과 정신력, 출전 여부를 입력하면
  - 판정마다 **내 편성 추천**: 출전 중인 수감자를 성공 확률 순으로 표시 (상위 4명 + 나머지 접기)
  - 각 성공값 칸에는 편성 중 가장 높은 확률과 그 수감자
  - `수치 = 기본 + 앞면 수 × 위력 + 보정 합계`, 앞면 확률 = 50% + 수감자별 정신력, 앞면 수는 이항분포
  - 인격의 **기본 스킬 1~3** 중 해당 속성 스킬로 계산 (추가 스킬은 사용하지 않음)
  - 수감자·속성·공격 유형 보정은 자동 적용, 직접 입력 조건만 체크박스
  - 편성·정신력은 브라우저(localStorage)에 저장. "수치 직접 입력" 모드도 있음
  - 공식은 `js/model.js`의 `successChance()` 한 곳에 있음

## 로컬 실행
```sh
npm run serve        # = python3 -m http.server 8000
# http://localhost:8000  (휴대폰: 같은 와이파이에서 http://<PC IP>:8000)
npm run validate     # 데이터 무결성 검사
```
`index.html`을 직접 열면(file://) 브라우저 보안 정책상 데이터를 불러올 수 없습니다.

## 배포 & 공동 편집 (GitHub Pages)
1. 이 저장소를 GitHub에 올리고 Settings → Pages → Branch `main` / `/ (root)` 선택
2. 편집자를 저장소 Collaborator로 초대
3. 각 편집자가 Fine-grained token 발급 — 대상 저장소만 선택, 권한 **Contents: Read and write**
4. 사이트 하단 "데이터 편집" → GitHub 연결에 owner/repo/branch/token 입력
5. 수정 후 "GitHub에 저장" → `data/*.json` 커밋 → 1~2분 후 사이트 반영

- 저장 전에 무결성 검사가 자동으로 실행되어 오류가 있으면 저장이 막힙니다.
- 다른 편집자가 같은 파일을 먼저 저장했다면 충돌로 저장이 거부됩니다 → JSON 다운로드로 백업 후 다시 불러와 재적용.
- 모든 변경은 git 커밋으로 남으므로 언제든 되돌릴 수 있습니다.
- 이미지는 업로드 시 최대 512px로 축소(webp)되어 `images/<종류>/`에 커밋됩니다.

## 나무위키에서 초기 데이터 가져오기 (일회성)
`import/namu/`에 나무위키 문서의 RAW 원문을 저장한 뒤:
```sh
npm run import:namu              # import/out/ 에 결과 + report.md(확인 필요 목록) + preview.txt(전체 트리)
npm run import:namu -- --apply   # data/gifts.json, events.json, themepacks.json 을 교체
```
- 공용 이벤트: 「선택지」 문서의 "거울 던전 N" 문단 → `common: true`
- 테마팩 전용: 「선택지/테마팩」 문서 + n.5장 스토리 던전 문서(헬스치킨, 육참골단 등)
- 기프트: 「E.G.O 기프트」 하위 문서 3개
- 인격: 수감자별 인게임 정보 문서 12개 (`import/namu/인격-<수감자>`). 판정에는 기본 스킬 1~3만 사용하고 추가 스킬은 `extraSkills`에 보관
- `--apply` 는 기존 데이터를 **덮어씁니다**. 가져온 뒤 편집기로 고친 내용이 있다면 다시 실행하지 마세요.
- 출처: 나무위키 (CC BY-NC-SA 2.0 KR) — 사이트 하단에 출처 표시

## 데이터 스키마 (`data/`)

**conditions.json** — 판정 조건 등록부. 참조 형식은 `"종류:키"` (예: `sin:wrath`, `sinner:outis`, `attack:blunt`)
```jsonc
{
  "kinds": { "sin": { "label": "죄악 속성" }, "sinner": { "label": "수감자" }, "attack": { "label": "공격 유형" } },
  "items": [{ "kind": "sin", "key": "wrath", "name": "분노", "color": "#e0524a", "image": "선택" }]
}
```

**themepacks.json**
```jsonc
{
  "id": "고유ID", "name": "이름", "group": "발푸르기스의 밤", "aliases": ["별칭"], "floors": [1, 2],
  "modes": ["hard"],            // 생략 시 일반+하드
  "image": "images/packs/x.webp", "note": "메모",
  "events": [
    "이벤트ID",                         // 테마팩 모드를 그대로 따름
    { "id": "이벤트ID", "modes": ["hard"] }  // 이 테마팩에서 하드에서만 등장
  ]
}
```

**events.json** — 선택지는 트리 구조 (`choices` 안에 `choices` 중첩 가능)
```jsonc
{
  "id": "고유ID", "name": "이름", "description": "설명", "image": "...",
  "common": true,                               // 모든 테마팩에서 등장하는 공용 이벤트 (테마팩 events에 넣지 않음)
  "source": "출처", "note": "메모",
  "choices": [{
    "label": "선택지 문구",
    "hint": "선택 시, 화상 E.G.O GIFT 획득",     // 안내 문구 (선택)
    "choices": [ /* 추가 선택지 (선택) */ ],
    "check": {                                  // 판정 (선택)
      "compare": "gte",                         // 필수: gte = 수치가 성공값 이상이면 성공, lte = 이하이면 성공
      "favor": "good",                          // 선택: good = "OO 유리 판정", bad = "OO 불리 판정"
      "targets": [                              // 조건별 성공값
        { "cond": "sin:wrath", "value": 3 },    // 등록된 조건
        { "label": "E.G.O 장착 인격", "value": 1 }  // 이벤트 전용 조건 (직접 입력)
      ],
      "bonuses": [                              // 추가 보정 (선택): 해당 조건이면 수치에 더함
        { "cond": "sinner:outis", "value": 2 }  // 오티스면 +2 (감소는 음수)
      ],
      "note": "메모"
    },
    "results": [{
      "type": "success|fail|normal", "text": "결과", "gifts": ["기프트ID"],
      "chance": 1                               // 확률 % (선택, 생략 시 확정)
    }]
  }]
}
```

**gifts.json**
```jsonc
{ "id": "고유ID", "name": "이름", "tier": 1, "keyword": "화상", "cost": 148, "description": "효과",
  "firstSeen": "시작의 거울 (거울 던전 1)", "category": "분류", "hardOnly": true, "extremeOnly": true, "aliases": ["영문명"] }
```

**identities.json** — 인격 (편집기 "인격" 탭에서 관리)
```jsonc
{
  "id": "고유ID", "name": "LCB 수감자", "sinner": "outis", "rarity": "1성", "released": "2023.02.27", "image": "...",
  "skills": [{ "name": "1스킬", "sin": "gloom", "attack": "pierce", "base": 4, "coins": 2, "power": 2 }],  // 기본 스킬 1~3 (판정 계산에 사용)
  "extraSkills": [ /* 추가 스킬 (판정 계산에 사용하지 않음, 확장용) */ ]
}
```

## 구조
```
index.html
css/style.css
js/app.js        진입점, 라우터, 난이도 전환
js/views.js      조회 화면
js/editor.js     편집기
js/github.js     GitHub Contents API
js/model.js      데이터 로드·인덱스 (공용)
js/validate.js   무결성 검사 (브라우저·Node 공용)
scripts/validate.mjs
data/*.json
images/
```
