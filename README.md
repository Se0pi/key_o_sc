# 축제 부스 키오스크 · Festival Booth Kiosk

가로형 태블릿(1280×800)을 위한 **무료 배부 축제 부스 주문 키오스크**입니다.
**무신사 무드의 화이트 & 블랙 모노크롬 UI**(순수 화이트 `#FFFFFF` 캔버스 · 순수 블랙 `#000000` 잉크 · 0–6px 각진 코너 · 1px 헤어라인)로 디자인했습니다.
다만 손님이 멀리서도 주문번호를 한눈에 찾을 수 있도록, **호출 현황판(`?mode=board`, ‘가지러 오세요’ 화면)만 맘스터치 무드의 시그니처 옐로 `#FFBC0D` + 딥 에스프레소 `#231F20` + 워밍 크림 `#FFFBF0` 테마**로 강조했습니다(`.view-board` 스코프 전용 스타일).
별도 서버 없이 **Cloudflare Pages (정적 파일) + Pages Functions + D1** 만으로 실시간 동기화되고,
서버가 없거나 오프라인이면 자동으로 **localStorage + BroadcastChannel** 로컬 모드로 동작합니다.
**GitHub Pages**(`https://se0pi.github.io/key_o_sc/`)에도 같은 정적 파일로 바로 배포되며, 이때는 **로컬 테스트 모드**로 동작합니다.

> **모든 메뉴는 무료 배부입니다.** 가격·결제·매출 UI가 없고, 주문번호(`#001`) 발급과 호출이 중심입니다.
> (D1·API의 `price` / `total_price` 컬럼은 호환을 위해 `0`으로만 저장됩니다.)

---

## 미리보기

| 환영 화면 | 주문 화면 (서브 태블릿) | 주문번호 완료 |
| --- | --- | --- |
| ![환영](screenshots/welcome.png) | ![주문](screenshots/order.png) | ![완료](screenshots/complete.png) |

| 주문 확인 시트 | 관리자 · 주문 관리 | 관리자 · 메뉴·품절 |
| --- | --- | --- |
| ![확인](screenshots/confirm-sheet.png) | ![주문관리](screenshots/admin-orders.png) | ![메뉴](screenshots/admin-menu.png) |

| 관리자 · 통계·설정 | 호출 현황판 (전광판) | 관리자 PIN 잠금 |
| --- | --- | --- |
| ![통계](screenshots/admin-stats.png) | ![현황판](screenshots/board.png) | ![PIN](screenshots/admin-pin.png) |

모든 스크린샷은 1280×800 에서 실제로 렌더링해 캡처한 것입니다(`screenshots/` 폴더).

---

## 화면 구성 (역할별 태블릿)

| 역할 | 주소 | 설명 |
| --- | --- | --- |
| **서브 태블릿** (주문 전용) | `/?mode=sub` | 환영 → 먹고가기/포장하기 → 메뉴 담기 → 주문 확인 → 주문번호. 관리자 버튼은 톱니 아이콘 뒤 PIN 잠금. |
| **메인 태블릿** (스태프) | `/?mode=admin` | 스태프 PIN 잠금 → 주문 관리 / 메뉴·품절 / 통계·설정. |
| **호출 현황판** (전광판 · 가지러 오세요) | `/?mode=board` | 준비 중 번호 / **가지러 오세요!** 호출 번호를 크게 표시(맘스터치 옐로·에스프레소 테마). 관리자 상단 `호출 현황판` 버튼으로도 진입. |

- **GitHub Pages (정적 데모 · 로컬 테스트 모드)**: `https://se0pi.github.io/key_o_sc/` · `?mode=sub` · `?mode=admin` · `?mode=board`
  - 정적 호스팅이라 `/api` 가 없으므로 자동으로 **로컬 테스트 모드**로 동작합니다: 같은 브라우저(같은 기기)의 탭끼리만 `localStorage` + `BroadcastChannel` 로 동기화됩니다.
  - **서로 다른 태블릿 두 대**를 실시간 연동하려면 Cloudflare Pages + D1 배포(아래)를 사용하세요.
- **Cloudflare Pages + D1 (실시간 동기화)**: `https://<프로젝트>.pages.dev/?mode=sub` · `?mode=admin` · `?mode=board`

- **초기 스태프 PIN은 `1234`** 입니다. `통계·설정 → 스태프 PIN 변경`에서 숫자 4~8자리로 바꿀 수 있고, 바꾸면 관리자 모드가 새 PIN으로 다시 잠깁니다.
- 관리자 쓰기 API(`PATCH /api/orders/:id`, `PUT /api/menu`, `PUT /api/settings`, `POST /api/orders/reset`)는 `X-Admin-Pin` 헤더가 필요합니다.
- PIN은 부스 직원용 **화면 잠금 장치**이며 계정·토큰 같은 실제 사용자 인증이 아닙니다. (아래 [보안·한계](#보안한계) 참고)

### 기본 메뉴 (모두 무료)

| 아이콘 키 | 이름 | 카테고리 | 온도 배지 |
| --- | --- | --- | --- |
| `icetea` | 아이스티 | 음료 | ICE |
| `choco` | 초코라떼 | 음료 | ICE · HOT |
| `strawberry` | 딸기라떼 | 음료 | ICE |
| `puffed` | 뻥튀기 | 스낵 | – |
| `gummy` | 하리보 | 스낵 | – |

메뉴 추가·이름 변경·삭제·**품절 토글(즉시 저장)**·**남은 수량(재고)** 관리는 `메뉴·품절` 탭에서 합니다.
아이콘은 14종의 인라인 SVG 일러스트(기본 5종 + 범용 9종) 중에서 고를 수 있습니다.

### 기능 요약

- **서브 태블릿**
  - 순수 화이트 환영 화면 · `FESTIVAL BOOTH · FREE` · 헤어라인 디바이더 · 큰 CTA 2개(`먹고가기` 블랙 솔리드 `DINE-IN` / `포장하기` 화이트 + 블랙 테두리 `TAKE-OUT`)
  - 2단 주문 화면: 왼쪽 메뉴 그리드(인라인 모노크롬 SVG 일러스트 · `무료 FREE` 배지 · `ICE/HOT` 배지 · `남은 N개` · `품절` 오버레이), 오른쪽 주문 내역 패널(−/＋ 44px 스테퍼, 44px 삭제, 비우기, 선택 입력 닉네임·메모, `총 N개`, 블랙 `주문 접수하기`)
  - 주문 확인 시트(`주문 내용을 확인해 주세요`) — 브라우저 `alert/confirm/prompt` 미사용
  - 주문번호 완료 화면: `#001` 초대형, 실시간 상태 배지(`대기중` → `제조중` → `완료! 카운터로 오세요` → `수령 완료`), `무료 배부 · 카운터에서 주문번호를 불러드립니다`, 완료 후 8초 자동 복귀 카운트다운 + `처음으로 돌아가기`
- **메인 태블릿 (관리자)**
  - PIN 키패드(숫자 버튼 + 물리 키보드 입력 가능) · 틀린 PIN 거부
  - 상단 KPI: `대기` / `제조중` / `완료` / `오늘 주문(건)` / `배부 수량(개)` · 동기화 배지 · 알림음 토글
  - `주문 관리`: 3열 칸반(`대기 NEW` / `제조중 MAKING` / `완료 DONE`) — 초대형 `#번호`, 유형 배지, 메모, 경과 시간(3분↑ 진한 그레이, 6분↑ 블랙 밑줄), 항목·수량, `제조 시작` / `완료 · 호출` / `수령 완료` / `재호출` / 되돌리기 / `취소`(인라인 확인 모달). 새 주문·완료 시 Web Audio API 알림음 + 카드 하이라이트 펄스
  - `메뉴·품절`: 한 번 누르는 품절 토글(즉시 저장), 이름·카테고리·온도 배지·남은 수량 편집, 새 메뉴 추가(아이콘 14종 선택), 삭제, 저장 바(`변경사항 저장` / `되돌리기`)
  - `통계·설정`: 오늘 총 주문·먹고가기/포장하기 비율·상태별 칩·총 배부 수량, **메뉴별 주문 수량 가로 바**, **CSV 다운로드(UTF-8 BOM)**, 부스 이름 변경, 스태프 PIN 변경, 서브/메인 태블릿 주소 복사, 오늘 주문 초기화(주문번호 `#001`부터 재시작), 관리자 종료
  - `호출 현황판`: 준비 중 번호(대기/제조중)와 **가지러 오세요!** 호출 번호(완료)를 전광판처럼 크게 표시 + 실시간 시계 · 맘스터치 무드 옐로(`#FFBC0D`) + 딥 에스프레소(`#231F20`) 전용 테마
- **동기화**
  - `/api/health` 가 응답하면 **Cloudflare D1 모드**(1.5초 폴링, `rev` 기반 변경 감지), 아니면 **로컬 테스트 모드**
  - 연결이 끊기면 배지가 `재연결 중…`으로 바뀌고 자동 재연결

---

## 파일 구조

```
festival-kiosk/
├── .github/
│   └── workflows/
│       └── pages.yml           # GitHub Pages 자동 배포 (public/ 아티팩트)
├── public/                     # Cloudflare Pages · GitHub Pages 공용 출력 디렉터리 (빌드 없음)
│   ├── index.html
│   ├── styles.css
│   ├── app.js                  # 단일 파일 앱 (프레임워크 없음 · 인라인 SVG 일러스트 포함)
│   └── favicon.svg
├── functions/
│   └── api/
│       └── [[path]].js         # Pages Function: /api/* 전체 라우터 (D1)
├── schema.sql                  # D1 스키마 + 기본 메뉴 5종 + 기본 설정 시드
├── wrangler.toml               # Pages + D1 바인딩(DB) 템플릿
├── screenshots/                # 1280×800 검증 스크린샷
├── tests/
│   ├── api.test.mjs            # API 통합 테스트 (node:sqlite 로 D1 재현)
│   ├── dev-server.mjs          # 로컬 개발 서버 (정적 + Pages Function + D1 에뮬레이션)
│   ├── d1-shim.mjs
│   └── e2e.py                  # Playwright 1280×800 E2E (클라우드 모드 + 로컬 모드)
├── LICENSE
└── README.md
```

---

## 로컬에서 실행하기

### 1) 로컬 테스트 모드 (가장 간단 · 서버 없음)

```bash
python3 -m http.server 8080 --directory public
# 브라우저: http://localhost:8080/?mode=sub   와   http://localhost:8080/?mode=admin
```

`/api` 가 없으므로 자동으로 **로컬 테스트 모드**가 됩니다. 같은 브라우저의 같은 origin 탭끼리
`localStorage` + `BroadcastChannel` 로 동기화됩니다. (태블릿 두 대를 실제로 연동하려면 아래 D1 배포가 필요합니다.)

### 2) Cloudflare Pages 로컬 에뮬레이션 (D1 포함 · Node 22+)

```bash
node --experimental-sqlite tests/dev-server.mjs --port 8787 --reset
# http://127.0.0.1:8787/?mode=sub  ·  http://127.0.0.1:8787/?mode=admin
```

`schema.sql` 을 그대로 적용한 SQLite로 Pages Function을 실제 실행합니다.

### 3) Wrangler로 실행 (Cloudflare 툴체인)

```bash
npx wrangler d1 execute festival-kiosk-db --local --file=./schema.sql
npx wrangler pages dev
```

---

## Cloudflare Pages + D1 배포

준비물: Cloudflare 계정, 이 저장소가 연결된 GitHub 저장소(`Se0pi/key_o_sc`).

### 방법 A — Cloudflare 대시보드(Git 연동, 권장)

1. **D1 데이터베이스 만들기**
   - Cloudflare 대시보드 → `Storage & Databases` → `D1 SQL Database` → **Create**
   - 이름: `festival-kiosk-db` → 생성
2. **스키마 적용** (표에 나오는 DB 선택 → `Console` 탭)
   - 저장소의 [`schema.sql`](schema.sql) 내용 전체를 붙여 넣고 **Execute**
   - (CLI로 해도 됩니다: `npx wrangler d1 execute festival-kiosk-db --remote --file=./schema.sql`)
   - 기본 메뉴 5종 · 부스 이름 `축제 부스` · PIN `1234` · `rev` 시드가 함께 들어갑니다. 여러 번 실행해도 안전합니다.
3. **Pages 프로젝트 만들기**
   - `Workers & Pages` → **Create** → `Pages` → **Connect to Git** → `Se0pi/key_o_sc` 선택
   - 설정 값
     - Framework preset: **None**
     - Build command: **(비움)**
     - Build output directory: **`public`**
     - Root directory: **(비움)** ← `functions/` 가 저장소 루트에 있어야 Pages Function으로 인식됩니다.
   - **Save and Deploy**
4. **D1 바인딩 연결** (가장 중요)
   - Pages 프로젝트 → `Settings` → `Bindings` → **Add** → `D1 database`
   - Variable name: **`DB`** (정확히 대문자 `DB`)
   - D1 database: `festival-kiosk-db`
   - Environment: **Production** 과 **Preview** 모두 추가
   - 저장 후 `Deployments` → 최신 배포 → **Retry deployment** (또는 새 커밋 push)
5. **동작 확인**
   - `https://<프로젝트>.pages.dev/api/health` → `{"ok":true,"service":"festival-kiosk","db":true,"schema":true,...}`
   - 서브 태블릿: `https://<프로젝트>.pages.dev/?mode=sub`
   - 메인 태블릿: `https://<프로젝트>.pages.dev/?mode=admin` (PIN `1234`)
   - 동기화 배지가 **`D1 실시간 동기화`** 로 표시되면 성공입니다.
   - (선택) `Settings` → `Domains & Routes` 에서 커스텀 도메인 연결 가능

> `wrangler.toml` 의 `database_id` 는 CLI 배포 시에만 쓰입니다. Git 연동 배포에서는 대시보드 **Bindings** 가 우선입니다.

### 방법 B — Wrangler CLI

```bash
npx wrangler login
npx wrangler d1 create festival-kiosk-db
#   → 출력된 database_id 를 wrangler.toml 의 REPLACE_WITH_YOUR_D1_DATABASE_ID 자리에 붙여 넣기

npx wrangler d1 execute festival-kiosk-db --remote --file=./schema.sql

# Git 연동 없이 바로 배포 (public/ 업로드 + functions/ 자동 번들 + wrangler.toml 의 DB 바인딩)
npx wrangler pages deploy
```

이미 Git 연동 Pages 프로젝트가 있다면 `npx wrangler pages deploy public --project-name festival-kiosk` 로도 배포할 수 있습니다.
(Git 연동 배포에서는 D1 바인딩을 대시보드 `Settings → Bindings` 에 `DB` 로 꼭 추가하세요.)

---

## GitHub Pages 배포 (정적 · 로컬 테스트 모드)

`.github/workflows/pages.yml` 이 `main` 브랜치에 push 될 때마다 `public/` 폴더를 GitHub Pages 아티팩트로 올리고 배포합니다
(`actions/checkout@v4` → `actions/configure-pages@v5` → `actions/upload-pages-artifact@v3 (path: public)` → `actions/deploy-pages@v4`, `workflow_dispatch` 수동 실행도 가능).

- 저장소 `Settings → Pages → Build and deployment → Source` 가 **GitHub Actions** 로 설정되어 있어야 합니다.
  (또는 API: `POST /repos/Se0pi/key_o_sc/pages` — `{"build_type":"workflow"}`)
- 배포 주소: **https://se0pi.github.io/key_o_sc/**
  - 서브 태블릿: `https://se0pi.github.io/key_o_sc/?mode=sub`
  - 메인 태블릿: `https://se0pi.github.io/key_o_sc/?mode=admin`
  - 호출 현황판: `https://se0pi.github.io/key_o_sc/?mode=board`
- 모든 자산은 `./styles.css`, `./app.js`, `./favicon.svg` 같은 **상대 경로**라서 `/key_o_sc/` 하위 경로에서도 그대로 동작하고,
  설정 탭의 주소 복사 버튼도 현재 경로(`https://se0pi.github.io/key_o_sc/?mode=...`)를 유지합니다.
- **중요 — GitHub Pages는 로컬 테스트 모드입니다.** 정적 호스팅에는 `/api/*` Pages Function과 D1이 없기 때문에
  (`*.github.io` 호스트에서는 `/api/health` 요청도 보내지 않고 즉시 로컬 모드로 판별),
  데이터는 그 브라우저의 `localStorage` 에만 저장되고 **같은 기기의 탭끼리만** 동기화됩니다.
  **서로 다른 태블릿 두 대를 실시간 연동**하려면 Cloudflare Pages + D1(또는 Firebase/Supabase 같은 외부 동기화 백엔드)이 필요합니다.
- `wrangler.toml` · `schema.sql` · `functions/api/[[path]].js` 는 그대로 유지되므로, 나중에 Cloudflare Pages를 연결하면
  같은 저장소에서 바로 D1 실시간 동기화 모드로 업그레이드됩니다.
- **주의(SHA-256 저장소)**: 이 저장소는 Git SHA-256 object format을 사용합니다. `actions/checkout@v4` 는 내부적으로 `git init`(기본 sha1)을 실행하므로,
  워크플로 전역 `env: GIT_DEFAULT_HASH: sha256` 과 `with: ref: refs/heads/main` 이 있어야 checkout이 성공합니다. (빠지면 `mismatched algorithms: client sha1; server sha256` 또는 `couldn't find remote ref <sha>` 오류)

---

## API

| 메서드 | 경로 | 인증 | 설명 |
| --- | --- | --- | --- |
| GET | `/api/health` | – | 상태 확인 (`{ok, db, schema, day, time}`) |
| GET | `/api/state?since=<rev>` | – | 메뉴·오늘 주문·설정(부스 이름)·`rev`. `since` 가 현재 `rev` 와 같으면 `{unchanged:true}` |
| POST | `/api/admin/verify` | – | `{pin}` → 200/401 (PIN 화면 잠금 해제 확인용) |
| POST | `/api/orders` | – | `{type:'dine_in'\|'takeout', items:[{id, qty}], memo?}` → 서버에서 메뉴·품절·재고 검증 후 KST 날짜별 주문번호 원자적 발급 |
| PATCH | `/api/orders/:id` | `X-Admin-Pin` | `{status}` — `new→making→done→picked_up`, `making/done→new/making` 되돌리기, `→cancelled`(재고 복구) |
| PUT | `/api/menu` | `X-Admin-Pin` | `{items:[{id?, name, category, icon, temp, soldOut, stock}]}` — 전체 목록 저장(추가·수정·삭제) |
| PUT | `/api/settings` | `X-Admin-Pin` | `{boothName?, newPin?}` |
| POST | `/api/orders/reset` | `X-Admin-Pin` | 모든 주문 삭제 + 주문번호 카운터 초기화 (`#001`부터) |

### D1 테이블 (`schema.sql`)

- `menu_items` — `id, name, category, icon, temp, price(항상 0), sold_out, stock(NULL=무제한), sort, created_at, updated_at`
- `orders` — `id, order_no, day(KST), type, status, items_json, total_qty, total_price(0), memo, created_at, updated_at, done_at, picked_up_at`
- `settings` — `booth_name`, `pin`, `rev`(변경 감지용 버전)
- `daily_counters` — `day`, `last_no` (KST 날짜별 주문번호 카운터)

주문번호 발급은 `INSERT INTO daily_counters … ON CONFLICT(day) DO UPDATE SET last_no = last_no + 1 RETURNING last_no` 로 원자적입니다.
자정(KST)이 지나면 새 날짜는 `#001`부터 시작합니다. 이전 날짜에 아직 `대기/제조중/완료` 상태로 남은 주문은 보드에 계속 표시되고,
`오늘 주문 초기화`는 모든 주문과 카운터를 지웁니다.

### 통계 정의 (`통계·설정`)

- **오늘 총 주문**: 오늘(KST) 주문 중 **취소 제외** 건수
- **총 배부 수량**: 오늘 주문(취소 제외)의 총 수량(개)
- **메뉴별 주문 수량**: 오늘 주문(취소 제외)의 메뉴별 합계와 비중(%)
- **CSV 열**: `주문번호, 주문시각(KST), 유형, 메뉴, 총수량, 상태, 메모` — UTF-8 BOM + CRLF, Excel에서 바로 열림

---

## 태블릿 키오스크 팁

- **화면**: 가로 방향 고정. Chrome에서 사이트를 연 뒤 `F11`(Windows) 또는 브라우저 메뉴 → `전체 화면`.
- **Android 태블릿 (Galaxy Tab 등)**: Chrome 메뉴 → `홈 화면에 추가` → 홈의 아이콘으로 열면 주소창 없는 앱처럼 동작.
  설정 → 디스플레이 → 화면 꺼짐 시간을 `30분`/`무제한`으로, Chrome `설정 → 사이트 설정 → 전체 화면` 허용을 켜 두세요.
- **iPad (Safari)**: 사이트를 연 뒤 공유 → `홈 화면에 추가`. 타인 조작을 막으려면
  설정 → 손쉬운 사용 → `안내용 접근(Guided Access)` → 전원 버튼 3번으로 Safari에 고정.
- **화면 꺼짐 방지**: 앱이 지원 기기에서 Screen Wake Lock API를 자동 요청합니다. (미지원 기기는 위 설정 사용)
- **알림음**: 브라우저 자동재생 정책 때문에 첫 터치 이후부터 소리가 납니다. 관리자 상단 `소리 테스트`로 확인, 스피커 볼륨을 켜 두세요.
- **태블릿 주소**: `통계·설정 → 태블릿 주소 · 초기화`의 `복사` 버튼으로 서브/메인 주소를 복사해 각 태블릿 브라우저에 열어 두면 됩니다.
  서브 태블릿은 `?mode=sub`, 메인 태블릿은 `?mode=admin` 을 미리 열어 두면 실수로 관리자 화면이 노출되지 않습니다.
- **PIN 변경**: 행사 전 `통계·설정 → 스태프 PIN 변경`으로 `1234`를 바꿔 두세요. 관리자 모드에서 일정 시간이 지나면 다시 PIN을 묻는 기능은 없으니,
  메인 태블릿은 스태프가 항상 들고 다니거나 `관리자 종료`로 잠가 두세요.

---

## 테스트

```bash
# 1) API 통합 테스트 (Node 22+ · D1 SQLite 에뮬레이션)
node --experimental-sqlite tests/api.test.mjs        # 96 checks

# 2) 문법 검사
node --check public/app.js
node --check "functions/api/[[path]].js"

# 3) E2E (Playwright + Chromium, 1280×800 · 스크린샷 재생성)
#    서버는 스크립트가 직접 띄웁니다. node 경로는 NODE_BIN 환경변수로 지정.
PLAYWRIGHT_BROWSERS_PATH=<브라우저 경로> python3 tests/e2e.py   # 123 checks
```

검증 항목: 주문 전체 흐름(먹고가기 · 아이스티×2+하리보×1 → `#001` · 총 3개), 포장하기·메모, 품절 차단(UI + 서버),
재고 차감·복구, PIN 거부/허용/변경, 상태 전이(`new→making→done→picked_up`)의 서브 태블릿 실시간 반영, 8초 자동 복귀,
메뉴 추가·저장·localStorage 영속성, CSV(UTF-8 BOM·헤더·행), 호출 현황판, 초기화 후 `#001` 재시작,
모든 주요 화면의 1280×800 가로 오버플로 0건.

---

## 보안·한계

- **스태프 PIN**은 부스 직원이 화면을 잠그는 용도입니다. 해시·세션 토큰·요금 제한 없는 단순 문자열 비교이므로 **민감 정보 접근 제어나 사용자 계정 인증이 아닙니다.**
  D1 `settings.pin` 에 평문으로 저장되며, API 응답(`/api/state`)에는 노출되지 않습니다.
- `GET /api/state` 와 `POST /api/orders` 는 인증 없이 열려 있습니다(키오스크 손님용). 누군가가 임의로 주문을 만들 수 있으므로 사람이 있는 행사 부스에서만 사용하세요.
- **로컬 테스트 모드**(서버 없음 · GitHub Pages 포함)는 브라우저 하나의 `localStorage`에만 저장됩니다. 서로 다른 태블릿 간 동기화는 Cloudflare D1 배포에서만 동작합니다.
- Cloudflare Pages Function은 요청당 D1을 호출합니다. 동시 주문이 아주 많지 않은 학교 행사 규모(수백 건)에 적합하며, 1.5초 폴링으로 동기화합니다.
- SVG 일러스트·아이콘은 전부 `app.js` 안의 인라인 SVG로 외부 이미지 요청이 없습니다. 폰트(Pretendard, JetBrains Mono)만 CDN에서 불러오며, 오프라인이면 시스템 폰트로 대체됩니다.
- 브라우저 내장 `alert` / `confirm` / `prompt` 는 사용하지 않습니다. 모든 확인은 인라인 모달/시트입니다.

---

## 라이선스

[MIT](LICENSE) © 2026 Seo
