# 축제 부스 키오스크 · Festival Booth Kiosk

가로형 태블릿(1280×800)을 위한 **무료 배부 축제 부스 주문 키오스크**입니다.
**무신사 무드의 화이트 & 블랙 모노크롬 UI**(순수 화이트 `#FFFFFF` 캔버스 · 순수 블랙 `#000000` 잉크 · 각진 코너 · 1px 헤어라인)로 디자인했고,
손님이 멀리서도 주문번호를 한눈에 찾을 수 있도록 **호출 현황판(`?mode=board`, ‘가지러 오세요!’ 화면)만 맘스터치 무드의 시그니처 옐로 `#FFBC0D` + 딥 에스프레소 `#231F20` + 워밍 크림 `#FFFBF0` 테마**로 강조했습니다(`.view-board` 스코프 전용 스타일).

- **먹고가기(dine-in) 100%** — 주문 유형 선택 없이, 인원수(몇 분이서 오셨나요?)를 먼저 고르고 주문 화면으로 들어갑니다.
- **주문자 이름 필수** — 주문 화면 장바구니에 큰 이름 입력칸이 있고, 이름을 적고 **`주문 접수하기`**를 누르면 확인 팝업 없이 **바로 접수 → 주문번호 화면**으로 넘어갑니다.
- **실제 컬러 메뉴 사진 5종** — `public/images/`에 로컬 저장된 고해상도 컬러 사진을 `object-cover`로 표시합니다(흑백 필터 없음).
- **태블릿 2대 실시간 연동 = Supabase** — `public/config.js`의 공개(publishable) 키로 연결되며, Realtime(`postgres_changes`) + 5초 폴백 폴링으로 주문·메뉴·품절·호출이 즉시 동기화됩니다. Supabase가 미연결·오프라인이면 조용히 **로컬 모드**(localStorage + BroadcastChannel)로 동작합니다.
- **띵동! 알림** — 관리자에서 새 주문이 도착할 때, 호출 현황판에서 주문이 ‘가지러 오세요!’(완료·호출)로 바뀔 때 따뜻한 2음 벨 **“띵동!”**(Web Audio)이 울립니다.
- **주문 되돌리기(Undo)** — 칸반 카드의 **`← 대기로`** · **`← 제조중으로`** 버튼, 상태를 바꿀 때마다 약 6.5초 뜨는 검정 **되돌리기 토스트**, 그리고 칸반 아래 **`최근 수령·취소 내역`** 패널(`수령 완료 N건` · `취소 N건`)에서 잘못 누른 주문을 즉시 되돌릴 수 있습니다.
- **기록 초기화** — 관리자 `통계·설정` 최상단의 **기록 초기화** 밴드에서 **`오늘 주문 초기화`**(오늘 주문 삭제 + `#001`부터 다시 시작)와 **`전체 주문 기록 비우기`**(이전 날짜까지 테스트 데이터 전부 삭제)를 실행합니다. 둘 다 삭제될 주문 수를 보여 주는 모노크롬 확인 모달을 거칩니다.
- **관리자 PIN** — PIN은 평문으로 저장·표시하지 않고 **SHA-256 해시**로만 비교합니다(화면·힌트·플레이스홀더 어디에도 PIN 숫자를 노출하지 않음). 기본 PIN 값은 코드/README에 적지 않으며, `public/app.js`의 `DEFAULT_PIN_HASH`와 Supabase `kiosk_settings.admin_pin_hash`로 관리합니다.

> **모든 메뉴는 무료 배부입니다.** 가격·결제·매출 UI가 없고, 주문번호(`#001`) 발급과 호출이 중심입니다.

---

## 미리보기

| 환영 화면 | 인원수 선택 | 주문 화면 (서브 태블릿) |
| --- | --- | --- |
| ![환영](screenshots/welcome.png) | ![인원수](screenshots/party-size.png) | ![주문](screenshots/order.png) |

| 이름 필수 오류 | 주문번호 완료 | 호출 현황판 (전광판) |
| --- | --- | --- |
| ![이름오류](screenshots/order-name-error.png) | ![완료](screenshots/complete.png) | ![현황판](screenshots/board.png) |

| 관리자 PIN 잠금 | 관리자 · 주문 관리 | 관리자 · 메뉴·품절 |
| --- | --- | --- |
| ![PIN](screenshots/admin-pin.png) | ![주문관리](screenshots/admin-orders.png) | ![메뉴](screenshots/admin-menu.png) |

| 관리자 · 통계·설정 | 완료 호출 상태 | 품절 표시 |
| --- | --- | --- |
| ![통계](screenshots/admin-stats.png) | ![완료호출](screenshots/admin-orders-done.png) | ![품절](screenshots/order-soldout.png) |

| 되돌리기 토스트 | 최근 수령·취소 내역 (되돌리기) |
| --- | --- |
| ![되돌리기토스트](screenshots/admin-undo-toast.png) | ![최근내역](screenshots/admin-recent-history.png) |

모든 스크린샷은 1280×800 에서 실제로 렌더링해 캡처한 것입니다(`screenshots/` 폴더).

---

## 화면 구성 (역할별 태블릿)

| 역할 | 주소 | 설명 |
| --- | --- | --- |
| **서브 태블릿** (주문 전용) | `/?mode=sub` | 환영 → **몇 분이서 오셨나요?** → 메뉴 담기 → **주문자 이름** 입력 → `주문 접수하기` → 주문번호. 관리자 진입은 작은 톱니 아이콘 뒤 PIN 잠금(힌트 없음). |
| **메인 태블릿** (스태프) | `/?mode=admin` | 스태프 PIN 잠금 → 주문 관리(칸반) / 메뉴·품절 / 통계·설정. 상단에 **띵동!** 테스트 버튼과 알림음 ON/OFF. |
| **호출 현황판** (전광판 · 가지러 오세요) | `/?mode=board` | 준비 중 번호 / **가지러 오세요!** 호출 번호를 크게 표시(맘스터치 옐로·에스프레소 테마). 호출 타일에는 **`#003` + 주문자 이름**. 상단에 알림음 ON/OFF · **띵동!** 테스트 버튼. |

- **라이브 (GitHub Pages · 정적 호스팅)**: `https://se0pi.github.io/key_o_sc/` · `?mode=sub` · `?mode=admin` · `?mode=board`
- **로컬 실행**: `python3 -m http.server 8181 --directory public` → `http://127.0.0.1:8181/?mode=sub`

### 주문 흐름 (서브 태블릿)

1. **환영** — `먹고가기 / 주문 시작하기` 큰 검정 카드 하나만 표시.
2. **인원수** — `몇 분이서 오셨나요?` · `1명`~`6명` 큰 버튼 + `−`/`+` 스테퍼(최대 20명) → **`N명으로 주문 시작하기 →`**.
3. **주문** — 메뉴 카드(컬러 사진) 탭해서 담기. 헤더의 **`먹고가기 · N명`** 칩(또는 장바구니의 `인원 변경`)을 누르면 인원수를 바꿀 수 있습니다.
4. **주문자 이름** — 장바구니의 `주문자 이름 *` 입력칸(높이 56px · 20px 굵은 글씨 · 2px 검정 테두리)에 이름을 적습니다.
   - 비운 채 `주문 접수하기`를 누르면 접수가 차단되고 입력칸이 흔들리며 **`이름을 입력해 주세요!`** 검정 알림이 뜨고 자동 포커스됩니다(빨간색 없음).
5. **접수** — 이름이 있으면 **확인 팝업 없이 바로 접수**되고 완료 화면(`#001 · 김민수 · 먹고가기 · 3명`)으로 이동합니다. 제조가 끝나면(완료·호출) **8초 뒤 자동으로 환영 화면**으로 돌아갑니다.
6. **인원수 · 이름 · 주문번호**는 완료 화면 · 관리자 칸반(`3명` 검정 배지, 이름 크게) · 호출 현황판(`#003` + 이름)에 모두 표시됩니다.

### 기본 메뉴 (모두 무료 · 컬러 사진)

| 아이콘 키 | 이름 | 카테고리 | 온도 배지 | 사진 |
| --- | --- | --- | --- | --- |
| `icetea` | 아이스티 | 음료 | ICE | `images/iced-tea.jpg` |
| `choco` | 초코라떼 | 음료 | ICE · HOT | `images/choco-latte.jpg` |
| `strawberry` | 딸기라떼 | 음료 | ICE | `images/strawberry-latte.jpg` |
| `puffed` | 뻥튀기 | 스낵 | – | `images/ppungtwigi.jpg` |
| `gummy` | 하리보 | 스낵 | – | `images/haribo.jpg` |

메뉴 추가·이름 변경·삭제·**품절 토글(즉시 저장)**·**남은 수량(재고)** 관리는 `메뉴·품절` 탭에서 합니다. 사진이 없는 새 메뉴는 기존 모노크롬 SVG 일러스트로 표시됩니다.

---

## Supabase 실시간 연동 (두 태블릿)

### 1) 이미 연결된 프로젝트

`public/config.js`에 공개 설정이 들어 있습니다.

```js
window.KIOSK_CONFIG = {
  SUPABASE_URL: 'https://dnfiygcgohohriqgwjav.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_...',   // 브라우저 공개(publishable) 키 · RLS 로 보호
};
```

> 브라우저에 들어가는 키는 **publishable(anon) 공개 키뿐**입니다. `service_role`/secret 키는 절대 넣지 마세요.

### 2) 스키마 실행 (최초 1회)

Supabase Dashboard → **SQL Editor** → [`supabase/schema.sql`](supabase/schema.sql) 전체를 붙여넣고 **Run**.
여러 번 실행해도 안전합니다(`IF NOT EXISTS` / `OR REPLACE` / `DROP POLICY IF EXISTS`).

| 객체 | 용도 |
| --- | --- |
| `public.kiosk_menu` | 메뉴 5종 시드(이름 · 카테고리 · 설명 · `image_url` · `badge` · `sold_out` · `stock` · `sort_order`) |
| `public.kiosk_orders` | 주문 · `order_number` · `business_date`(KST) · **`party_size`** · **`customer_name`** · `items jsonb` · `status` · `called_at` |
| `public.kiosk_settings` | `booth_name` · `admin_pin_hash`(SHA-256 해시) |
| `public.kiosk_counters` | 날짜별 주문번호 카운터(RPC 전용 · anon 직접 접근 불가) |
| `next_order_number(p_date)` | 두 태블릿이 같은 순간에 주문해도 겹치지 않는 주문번호를 **원자적**으로 발급 (`on conflict do update`) |
| `reset_kiosk_day(p_date)` | 그 날짜 주문 삭제 + 카운터 리셋을 한 번에 |
| `reset_all_kiosk_orders()` | (선택 · 새 스키마) 모든 날짜의 주문·카운터를 한 번에 삭제. 아직 이 함수가 없는 스키마에서도 앱은 `reset_kiosk_day`를 날짜별로 호출해 **전체 기록 비우기**가 바로 동작합니다. |
| RLS 정책 | 부스 태블릿이 로그인 없이 바로 동기화되도록 anon 에 `SELECT/INSERT/UPDATE` 허용 (주문 삭제는 RPC만) |
| Realtime | `supabase_realtime` publication 에 `kiosk_orders` · `kiosk_menu` · `kiosk_settings` 등록 |

### 3) 연결 확인

- SQL 실행 후 태블릿을 새로고침하면 우상단 배지가 **`Supabase 실시간 연동`**으로 바뀝니다.
- 아직 연결되지 않았거나 오프라인이면 배지가 **`로컬 모드 · Supabase 미연결`**로 표시되며 localStorage로 조용히 동작합니다(30초마다 자동 재연결 시도 · 스키마 실행 직후 재접속 없이 연결됨).
- **관리자 → 통계·설정 → Supabase 실시간 연동** 카드에서 Project URL · Anon/Publishable Key 를 입력해 **`연결 테스트`** 할 수 있습니다(성공 시 이 브라우저 localStorage에 저장). **`연결 해제`**를 누르면 이 브라우저는 로컬 모드로 전환됩니다. 이 설정 UI는 **관리자 화면에만** 있고 서브 태블릿(`?mode=sub`)에는 나타나지 않습니다.
- 데이터 흐름: 주문 접수 → `rpc('next_order_number')` → `kiosk_orders` insert → (재고 관리 메뉴는 `kiosk_menu.stock` 차감) → Realtime 이벤트로 다른 태블릿 즉시 갱신(＋5초 폴백 폴링, 끊기면 `재연결 중…`).

---

## 주문 되돌리기 · 기록 초기화

### 주문 되돌리기 (관리자 → 주문 관리)

- **칸반 카드 되돌리기 버튼**
  - `대기`: `제조 시작` · `취소`
  - `제조중`: `완료 · 호출` · **`← 대기로`** · `취소`
  - `완료`: `수령 완료` · `재호출` · **`← 제조중으로`** · `취소`
- **되돌리기 토스트** — 상태를 바꿀 때마다 화면 아래에 검은 토스트가 약 6.5초 떠서 **`되돌리기`** 한 번으로 직전 상태를 그대로 복원합니다(예: `#003 이서준 취소됨 · 되돌리기`). 취소를 되돌리면 재고도 다시 차감되고, `called_at`(호출 시각)은 완료 상태로 복원될 때 유지됩니다. 되돌려 `대기(new)`로 돌아갈 때는 새 주문 띵동이 울리지 않습니다.
- **최근 수령·취소 내역** — 칸반 아래 스트립의 **`수령 완료 N건`** · **`취소 N건`** 칩을 누르면 오늘의 `수령 완료(picked_up)`·`취소(cancelled)` 주문 목록이 펼쳐지고, 각 행의 **`되돌리기`** 로 복구합니다.
  - `수령 완료` → `완료(done)` 복원 (칸반·호출 현황판에 다시 표시)
  - `취소` → 이 세션에서 기억한 직전 상태(대기/제조중/완료)로 복원, 기록이 없으면 `대기(new)`
- 모든 변경은 Supabase `kiosk_orders.status` · `called_at` 업데이트(또는 로컬 저장소)와 Realtime/BroadcastChannel 로 서브 태블릿·호출 현황판에 즉시 반영됩니다.

### 기록 초기화 (관리자 → 통계·설정 최상단)

- **`오늘 주문 초기화`** — 오늘 주문을 삭제하고 오늘 주문번호 카운터를 0으로 되돌려 다음 주문이 `#001`부터 시작됩니다(Supabase `reset_kiosk_day(today)` · 로컬 저장소). 이전 날짜 기록은 유지됩니다.
- **`전체 주문 기록 비우기`** — 이전 날짜의 숨은 기록까지 포함해 모든 주문을 삭제합니다. Supabase에서는 `reset_all_kiosk_orders()` RPC가 있으면 한 번에, 아직 없는 스키마라면 모든 `business_date`를 모아 `reset_kiosk_day`를 날짜별로 호출해 동작합니다.
- 두 버튼 모두 **삭제될 주문 수**를 보여 주는 모노크롬 확인 모달(빨강 없음)을 거친 뒤, 완료 시 **`N건 초기화 완료 · 다음 주문 #001`** 토스트를 띄우고 칸반·통계·호출 현황판을 즉시 갱신합니다.

---

## 호출판 배경음악 (YouTube)

- **위치**: 관리자(`?mode=admin`) → `통계·설정` → **`호출판 배경음악 (YouTube)`** 밴드 (기록 초기화 밴드 바로 아래 · 무신사 화이트&블랙 모노크롬).
- **입력**: YouTube **플레이리스트** (`youtube.com/playlist?list=PL…`, `watch?v=…&list=PL…`) 또는 **단일 영상** (`watch?v=…`, `youtu.be/…`, `/embed/…`, `/shorts/…`) 주소. 원본 플레이리스트 ID(`PL…`/`UU…`/`OLAK…`/`RD…`)나 11자리 영상 ID도 인식합니다. 입력하는 동안 배지가 `플레이리스트 인식됨` / `단일 영상 인식됨` / 경고를 실시간으로 보여 줍니다.
- **설정 항목**: `bgm_url`(링크) · `bgm_enabled`(ON/OFF) · `bgm_volume`(0~100, 기본 50). **`저장·호출판에 반영`** 으로 저장하고 **`링크 지우기`** 로 비웁니다.
- **재생 화면**: 호출 현황판(`?mode=board`) 전용. 서브·관리자 화면에서는 재생되지 않고 서브 화면에는 BGM UI/YouTube 스크립트가 전혀 없습니다.
  - 호출 현황판 하단에 맘스터치 무드(옐로 `#FFBC0D` × 에스프레소 `#231F20`)의 **미니 BGM 도크**가 나타납니다: `음악 켜기/일시정지` 1-tap 버튼 · 플레이리스트 `이전/다음 곡` · 음소거 · 상태 문구(`대기 중 · 눌러서 켜기`, `재생 중 · 플레이리스트` 등) · 200×112 미니 플레이어 프리뷰.
  - 브라우저 자동재생 정책 때문에 **호출판 화면을 처음 한 번 터치하거나 `음악 켜기`를 누르면** 재생이 시작됩니다.
  - **띵동! 덕킹**: 호출 현황판에서 `띵동!` 소리가 울리면 BGM 볼륨을 설정값의 약 18%로 낮췄다가 약 1.9초 뒤 자동 복구합니다.
  - **오류 대응**: 임베드 제한(101/150)·삭제/비공개(100) 오류를 감지하면 짧게 안내하고, 플레이리스트면 다음 곡으로 자동 이동합니다(연속 5회 넘김 상한으로 무한 반복 방지). 단일 영상이면 안내만 표시합니다.
  - 관리자에서 링크·ON/OFF·볼륨을 바꾸면 호출 현황판에 **새로고침 없이 실시간 반영**됩니다(로컬 모드는 BroadcastChannel, Supabase 모드는 Realtime).
- **SQL 재실행 불필요**: BGM 설정은 기존 `kiosk_settings` 의 key/value 행(`bgm_url` · `bgm_enabled` · `bgm_volume`)에 저장됩니다. 새 컬럼·함수가 없어서 **이미 스키마를 실행한 라이브 DB에서도 그대로 동작**하며, SQL 재실행은 선택사항입니다(`schema.sql`에는 기본값 행이 추가되어 있을 뿐).
- 일부 저작권 영상은 외부 재생(임베드)이 막힐 수 있어 로파이/배경음악 모음 플레이리스트를 권장합니다.

---

## 띵동! 알림 (Web Audio)

- **소리**: 높은 음 `E5(659Hz)` → 0.18초 뒤 낮은 음 `C5(523Hz)` — 사인 + 트라이앵글 배음의 따뜻한 2음 벨 **“띵동!”**.
- **언제 울리나**
  - 관리자(`?mode=admin`): 새 주문이 도착할 때(Realtime · 폴백 폴링 · BroadcastChannel 모두 감지) + `완료 · 호출`/`재호출` 때.
  - 호출 현황판(`?mode=board`): 주문이 **가지러 오세요!**(완료·호출)로 바뀔 때.
  - 서브 완료 화면: 자기 주문이 완료·호출로 바뀔 때.
- 브라우저 정책상 첫 터치(`pointerdown`/`click`) 시점에 AudioContext 잠금이 해제됩니다.
- 관리자 헤더와 현황판 상단에 **알림음 ON/OFF** 아이콘 버튼과 **`띵동!`** 테스트 버튼이 있습니다(설정은 브라우저에 저장).

---

## 관리자 PIN · 보안

- PIN은 숫자 4~8자리이며 **SHA-256 해시로만 비교**합니다. 클라이언트 기본값(`DEFAULT_PIN_HASH`)과 Supabase `kiosk_settings.admin_pin_hash` 중 DB 값이 우선합니다.
- PIN 변경: 관리자 → `통계·설정` → `스태프 PIN 변경` (새 PIN 해시만 저장되고 관리자 모드가 새 PIN으로 다시 잠깁니다).
- PIN 화면·관리자·서브 화면 어디에도 초기 PIN 숫자나 힌트를 표시하지 않습니다. 서브 태블릿에는 작은 톱니 아이콘만 있습니다.
- 이 PIN은 학급 부스용 **화면 잠금**입니다. RLS가 열린 공개 부스 특성상 DB에는 해시가 저장되며, 실제 사용자 인증(계정·토큰)이 아니므로 민감한 개인정보를 주문에 적지 않도록 안내해 주세요.

---

## 메뉴 사진 출처 · 라이선스

모두 무료 사용이 허용된 사진을 내려받아 800×600 JPEG(각 120KB 미만)로 리사이즈해 `public/images/`에 저장했습니다(외부 핫링크 없음).

| 파일 | 출처 | 작가 | 라이선스 |
| --- | --- | --- | --- |
| `iced-tea.jpg` | [Pexels #11009226](https://www.pexels.com/photo/cold-drink-with-lemon-slices-11009226/) | Shameel mukkath | Pexels License (무료 사용 · 출처 표시 불필요) |
| `choco-latte.jpg` | [Pexels #29373017](https://www.pexels.com/photo/rich-creamy-cacao-drink-in-textured-glass-29373017/) | Raymond Petrik | Pexels License |
| `strawberry-latte.jpg` | [Pexels #27548828](https://www.pexels.com/photo/a-drink-with-strawberries-and-cream-sitting-on-a-table-27548828/) | Esra Saltürk | Pexels License |
| `ppungtwigi.jpg` | [Wikimedia Commons · Ppeong-twigi.jpg](https://commons.wikimedia.org/wiki/File:Ppeong-twigi.jpg) | freeqration.com | CC0 (퍼블릭 도메인) |
| `haribo.jpg` | [Pexels #12576322](https://www.pexels.com/photo/colorful-gummy-bear-candy-candies-in-close-up-shot-12576322/) | Magda Ehlers | Pexels License |

---

## 배포 (GitHub Pages)

- 저장소: `https://github.com/Se0pi/key_o_sc` (`main`) · 워크플로 `.github/workflows/pages.yml` 이 `public/` 폴더를 그대로 GitHub Pages로 배포합니다.
- 이 저장소는 SHA-256 object format을 사용하므로 워크플로에 `GIT_DEFAULT_HASH: sha256` 이 설정되어 있습니다(수정하지 마세요).
- `supabase/schema.sql` · `README.md` · `tests/` · `screenshots/` 는 저장소 루트에만 있고 배포(`public/`)에는 포함되지 않습니다.

## 테스트

```bash
node --check public/app.js
python3 tests/e2e.py     # Playwright Chromium 1280×800
```

`tests/e2e.py`는 세 부분을 검증합니다.

1. **정적 검사** — `config.js` 값, 이미지 5종(800×600 · 컬러 · 120KB 미만), `supabase/schema.sql` 구성요소, 평문 PIN·주문 유형 잔재·불필요한 내보내기 문구 부재, 되돌리기·기록 초기화 코드/스타일.
2. **로컬 모드** — `config.js`를 빈 값으로 바꾼 컨텍스트에서 환영 → 인원수 → 주문(컬러 사진) → 이름 필수 검증 → 바로 접수 → 완료 → PIN(기본 PIN 허용 · 이전 PIN 거부) → 칸반 · 현황판 · 띵동 → 메뉴·품절 → 통계 → **기록 초기화(오늘/전체 · 개수 모달 · 이전 날짜 포함)** → **주문 되돌리기(토스트 · ← 대기로/← 제조중으로 · 최근 수령·취소 내역 · 현황판 동기화)** → PIN 변경.
3. **Supabase 모드** — `@supabase/supabase-js@2` CDN 번들을 `tests/supabase-mock.js`로 대체해 `next_order_number`/`reset_kiosk_day`/`reset_all_kiosk_orders` RPC, `kiosk_orders` insert/update, Realtime(`postgres_changes`) 알림·띵동·되돌리기, **전체 비우기 폴백(새 RPC 미존재 시 날짜별 `reset_kiosk_day`)**, 설정 UI(`연결 테스트`/`연결 해제`), **호출판 배경음악 설정의 `kiosk_settings` key/value 저장·Realtime 반영**을 검증합니다.

YouTube 플레이어는 실제 네트워크 대신 `tests/youtube-mock.js`(IFrame Player API 목)로 검증합니다 — URL 파서, 관리자 배경음악 밴드, 호출 현황판 미니 도크, 1-tap 재생·다음/이전·음소거·띵동 덕킹·오류(101/150) 자동 넘김과 5회 상한까지 포함합니다.

## 폴더 구조

```
public/            정적 앱 (GitHub Pages 배포 대상)
  index.html       Supabase JS v2 CDN + config.js + app.js
  config.js        SUPABASE_URL · SUPABASE_ANON_KEY (공개 키)
  app.js           전체 앱 로직 (프레임워크 없음 · 의존성 없음)
  styles.css       무신사 모노크롬 + .view-board 맘스터치 스코프 테마
  images/          메뉴 컬러 사진 5종 (800×600 JPEG)
  icons/  favicon.svg
supabase/
  schema.sql       Supabase 테이블 · RPC · RLS · Realtime · 시드
tests/
  e2e.py           Playwright E2E (정적 + 로컬 + Supabase mock)
  supabase-mock.js E2E 전용 supabase-js mock 번들
screenshots/       1280×800 실제 렌더 캡처
.github/workflows/pages.yml
```
