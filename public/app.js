/* ============================================================
   축제 부스 키오스크 · app.js (프레임워크 없는 단일 파일)
   ------------------------------------------------------------
   · 서브 태블릿 (/?mode=sub)   : 환영 → 인원수 → 주문(메뉴·주문자 이름) → 주문번호(완료)
   · 메인 태블릿 (/?mode=admin) : PIN 잠금 → 주문 관리 / 메뉴·품절 / 통계·설정
   · 호출 현황판 (/?mode=board) : 준비 중 / “가지러 오세요!” 호출 번호 전광판
   · 먹고가기(dine-in) 100% · 모든 메뉴 무료 배부 — 가격·결제 UI 없음
   · Supabase(config.js 또는 관리자 설정)가 연결되면 Realtime 으로 두 태블릿이
     실시간 동기화되고, 미연결·오프라인이면 localStorage + BroadcastChannel 로
     로컬 동작합니다.
   ============================================================ */
(function () {
  'use strict';

  // ====== 상수 ======
  var STORAGE_KEY = 'festival-kiosk-v2';
  var SOUND_KEY = 'festival-kiosk-sound';
  var ADMIN_PIN_KEY = 'festival-kiosk-admin-auth';
  var BOARD_PIN_KEY = 'festival-kiosk-board-auth';
  var SUPABASE_CFG_KEY = 'festival-kiosk-supabase-cfg';
  var CHANNEL_NAME = 'festival-kiosk-sync';
  var POLL_MS = 5000;
  var SUPA_RETRY_MS = 30000;
  var AUTO_RESET_SEC = 8;
  var DEFAULT_BOOTH = '축제 부스';
  // 기본 스태프 PIN 의 SHA-256 해시 (평문 PIN 은 코드·UI·DB 어디에도 저장하지 않습니다)
  var DEFAULT_PIN_HASH = 'cd2d44c931be8534bd5fa86f9d3cd8117537783d070895848e969e98791109b3';
  var MAX_PARTY = 20;
  var PARTY_PRESETS = [1, 2, 3, 4, 5, 6];
  var TEMPS = [null, 'ICE', 'HOT', 'ICE · HOT'];
  var TRANSITIONS = {
    new: ['making', 'cancelled'],
    making: ['done', 'new', 'cancelled'],
    done: ['picked_up', 'making', 'cancelled'],
    picked_up: ['done'],
    cancelled: [],
  };
  var STATUS_LABEL = { new: '대기중', making: '제조중', done: '완료', picked_up: '수령완료', cancelled: '취소' };
  var UNDO_TOAST_MS = 6500;
  var RESTORE_LABEL = { new: '대기', making: '제조중', done: '완료' };
  var BGM_DEFAULT_VOLUME = 50;
  var BGM_DUCK_RATIO = 0.18;
  var BGM_DUCK_MS = 1900;
  var BGM_MAX_AUTO_SKIP = 5;

  // 상태 되돌리기 허용 범위 — 일반 전이 + 취소된 주문의 복구(new/making/done)
  function canRestore(fromStatus, toStatus) {
    if (!toStatus || fromStatus === toStatus) return false;
    if (fromStatus === 'cancelled') return ['new', 'making', 'done'].indexOf(toStatus) !== -1;
    return (TRANSITIONS[fromStatus] || []).indexOf(toStatus) !== -1;
  }
  // 되돌리기 토스트에 표시할 동작 문구
  function statusActionLabel(fromStatus, toStatus) {
    if (toStatus === 'making') return fromStatus === 'new' ? '제조 시작' : '제조중으로 되돌림';
    if (toStatus === 'done') return fromStatus === 'making' ? '완료 · 호출' : '완료로 복구됨';
    if (toStatus === 'picked_up') return '수령 완료';
    if (toStatus === 'cancelled') return '취소됨';
    if (toStatus === 'new') return '대기로 되돌림';
    return STATUS_LABEL[toStatus] || String(toStatus);
  }

  // ====== 작은 UI 아이콘 (24px 선 아이콘) ======
  function ic(paths, extra) {
    return (
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"' +
      (extra || '') +
      '>' +
      paths +
      '</svg>'
    );
  }
  var UI = {
    logo: '<svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M10 7h12l-2 17a3.2 3.2 0 0 1-3.2 2.9h-1.6A3.2 3.2 0 0 1 12 24L10 7Z" fill="currentColor"/><path d="M11.2 13h9.6l-.5 4.4h-8.6L11.2 13Z" fill="#000000"/><path d="M18.5 3.5 15 12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    gear: ic('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>'),
    lock: ic('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
    dine: ic('<path d="M4 3v6a2 2 0 0 0 4 0V3"/><path d="M6 3v18"/><path d="M15 3c-1.5 1.5-2 4-2 6s.5 3 2 3v9"/><path d="M15 3c1.5 1.5 2 4 2 6s-.5 3-2 3"/>'),
    soundOn: ic('<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/>'),
    soundOff: ic('<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="m16 9 5 5"/><path d="m21 9-5 5"/>'),
    back: ic('<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>'),
    arrowRight: ic('<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>'),
    arrowUpRight: ic('<path d="M7 17 17 7"/><path d="M8 7h9v9"/>'),
    plus: ic('<path d="M12 5v14M5 12h14"/>'),
    minus: ic('<path d="M5 12h14"/>'),
    x: ic('<path d="M18 6 6 18M6 6l12 12"/>'),
    trash: ic('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/>'),
    check: ic('<path d="m5 12 5 5L20 7"/>'),
    refresh: ic('<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/>'),
    copy: ic('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
    board: ic('<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>'),
    user: ic('<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>'),
    bell: ic('<path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1Z"/><path d="M14 8a6 6 0 0 1 0 8"/><path d="M17 5a10 10 0 0 1 0 14"/>'),
    play: ic('<path d="M7 4v16l13-8Z"/>', ' fill="currentColor"'),
    undo: ic('<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>'),
    backspace: ic('<path d="M21 6H8l-6 6 6 6h13a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1Z"/><path d="m12 10 4 4M16 10l-4 4"/>'),
    power: ic('<path d="M12 3v9"/><path d="M6.3 6.3a8 8 0 1 0 11.4 0"/>'),
    gift: ic('<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8"/><path d="M12 8v13"/><path d="M12 8C10 8 7 7 7 5a2 2 0 0 1 4-1c1 1 1 4 1 4Zm0 0c2 0 5-1 5-3a2 2 0 0 0-4-1c-1 1-1 4-1 4Z"/>'),
    chart: ic('<path d="M3 3v18h18"/><path d="M8 17v-5"/><path d="M13 17V8"/><path d="M18 17v-8"/>'),
    bar: ic('<path d="M4 20V10"/><path d="M10 20V4"/><path d="M16 20v-7"/><path d="M22 20H2"/>'),
    store: ic('<path d="M3 9 4.5 4h15L21 9"/><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/><path d="M5 12v8h14v-8"/>'),
    link: ic('<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>'),
    inbox: ic('<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.7 4H7.3a2 2 0 0 0-1.8 1.1Z"/>'),
    cloud: ic('<path d="M17.5 19a4.5 4.5 0 0 0 .5-8.97A6.5 6.5 0 0 0 5.2 11.5 3.75 3.75 0 0 0 6.5 19Z"/>'),
    edit: ic('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>'),
    alert: ic('<path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/>'),
    music: ic('<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>'),
    pause: ic('<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>', ' fill="currentColor" stroke="none"'),
    prev: ic('<path d="M19 20 9 12l10-8Z" fill="currentColor"/><path d="M5 19V5"/>'),
    next: ic('<path d="m5 4 10 8-10 8Z" fill="currentColor"/><path d="M19 5v14"/>'),
  };

  // ====== 메뉴 일러스트 (인라인 SVG · viewBox 0 0 200 132) ======
  // 무신사 무드의 모노크롬 스튜디오 일러스트 — 블랙/그레이/화이트 톤만 사용합니다.
  function gummyBear(cx, cy, s, body, face) {
    return (
      '<g transform="translate(' + cx + ',' + cy + ') scale(' + s + ')" fill="' + body + '">' +
      '<circle cx="-11" cy="4" r="5.5"/><circle cx="11" cy="4" r="5.5"/>' +
      '<circle cx="0" cy="12" r="12.5"/>' +
      '<rect x="-16" y="20" width="32" height="40" rx="13"/>' +
      '<rect x="-24" y="24" width="10" height="21" rx="5"/><rect x="14" y="24" width="10" height="21" rx="5"/>' +
      '<rect x="-14" y="51" width="12" height="15" rx="6"/><rect x="2" y="51" width="12" height="15" rx="6"/>' +
      '<ellipse cx="0" cy="38" rx="9" ry="11" fill="#ffffff" opacity=".28"/>' +
      '<circle cx="-4.6" cy="11" r="1.5" fill="' + face + '"/><circle cx="4.6" cy="11" r="1.5" fill="' + face + '"/>' +
      '<ellipse cx="0" cy="15.8" rx="4.3" ry="3" fill="#ffffff" opacity=".45"/>' +
      '<circle cx="0" cy="14.6" r="1.4" fill="' + face + '"/>' +
      '<ellipse cx="-5" cy="5.5" rx="3" ry="1.8" fill="#ffffff" opacity=".35"/>' +
      '</g>'
    );
  }

  var ICONS = {
    icetea: {
      label: '아이스티',
      svg:
        '<svg viewBox="0 0 200 132" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<ellipse cx="100" cy="119" rx="40" ry="7" fill="#000" opacity=".06"/>' +
        '<path d="M121 20 106 46" stroke="#111111" stroke-width="6" stroke-linecap="round"/>' +
        '<path d="M74 32h52l-4.5 80q-.5 6-7 6h-29q-6.5 0-7-6Z" fill="#FFFFFF" stroke="#111111" stroke-width="3" stroke-linejoin="round"/>' +
        '<path d="M77 48h46l-2.6 63q-.4 4.5-6.4 4.5H86q-6 0-6.4-4.5Z" fill="#A3A3A3"/>' +
        '<path d="M77 48h46l.4 8H76.6Z" fill="#D4D4D4"/>' +
        '<rect x="86" y="58" width="18" height="18" rx="4" fill="#fff" opacity=".6" transform="rotate(-14 95 67)"/>' +
        '<rect x="103" y="68" width="17" height="17" rx="4" fill="#fff" opacity=".5" transform="rotate(10 111.5 76.5)"/>' +
        '<rect x="89" y="81" width="16" height="16" rx="4" fill="#fff" opacity=".42" transform="rotate(7 97 89)"/>' +
        '<path d="M84.5 42 88 104" stroke="#fff" stroke-width="3.5" stroke-linecap="round" opacity=".7"/>' +
        '<circle cx="127" cy="34" r="12.5" fill="#E5E5E5" stroke="#111111" stroke-width="3"/>' +
        '<circle cx="127" cy="34" r="7.5" fill="#F5F5F5"/>' +
        '<path d="M127 27v14M120 34h14" stroke="#737373" stroke-width="1.8" stroke-linecap="round"/>' +
        '</svg>',
    },
    choco: {
      label: '초코라떼',
      svg:
        '<svg viewBox="0 0 200 132" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<ellipse cx="100" cy="119" rx="40" ry="7" fill="#000" opacity=".06"/>' +
        '<rect x="108" y="12" width="9" height="28" rx="3.5" transform="rotate(20 112 26)" fill="#D4D4D4" stroke="#737373" stroke-width="2.5"/>' +
        '<path d="M76 36h48l-4.5 76q-.5 6-7 6h-25q-6.5 0-7-6Z" fill="#FFFFFF" stroke="#111111" stroke-width="3" stroke-linejoin="round"/>' +
        '<path d="M78.7 80h42.6l-1.7 31q-.4 4.5-7.1 4.5H87.5q-6.7 0-7.1-4.5Z" fill="#333333"/>' +
        '<path d="M78.1 64h43.8l-.6 16H78.7Z" fill="#737373"/>' +
        '<path d="M77.5 54h45l-.6 10H78.1Z" fill="#D4D4D4"/>' +
        '<path d="M74 46q0-16 15-16h22q15 0 15 16 0 8-8 8H82q-8 0-8-8Z" fill="#F5F5F5" stroke="#111111" stroke-width="3"/>' +
        '<path d="M85 42q8 6 16 0t16 0" stroke="#333333" stroke-width="3.2" fill="none" stroke-linecap="round"/>' +
        '<path d="M84 52 87 106" stroke="#fff" stroke-width="3.5" stroke-linecap="round" opacity=".7"/>' +
        '<circle cx="94" cy="70" r="2" fill="#525252"/><circle cx="108" cy="74" r="2" fill="#525252"/>' +
        '</svg>',
    },
    strawberry: {
      label: '딸기라떼',
      svg:
        '<svg viewBox="0 0 200 132" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<ellipse cx="100" cy="119" rx="40" ry="7" fill="#000" opacity=".06"/>' +
        '<path d="M76 36h48l-4.5 76q-.5 6-7 6h-25q-6.5 0-7-6Z" fill="#FFFFFF" stroke="#111111" stroke-width="3" stroke-linejoin="round"/>' +
        '<path d="M78.7 86h42.6l-1.7 25q-.4 4.5-7.1 4.5H87.5q-6.7 0-7.1-4.5Z" fill="#525252"/>' +
        '<circle cx="91" cy="104" r="4" fill="#A3A3A3"/><circle cx="110" cy="107" r="3.5" fill="#A3A3A3"/><circle cx="103" cy="98" r="3" fill="#A3A3A3"/>' +
        '<path d="M78.1 66h43.8l-.6 20H78.7Z" fill="#A3A3A3"/>' +
        '<path d="M77.2 48h45.6l-.9 18H78.1Z" fill="#E5E5E5"/>' +
        '<path d="M84 54 87.5 106" stroke="#fff" stroke-width="3.5" stroke-linecap="round" opacity=".75"/>' +
        '<path d="M126 22c8 0 14 6 14 14 0 10-8 18-14 20-6-2-14-10-14-20 0-8 6-14 14-14Z" fill="#333333"/>' +
        '<path d="M118 25 126 17l8 8-4 2-4-4-4 4Z" fill="#111111"/>' +
        '<circle cx="122" cy="34" r="1.3" fill="#E5E5E5"/><circle cx="129" cy="32" r="1.3" fill="#E5E5E5"/><circle cx="126" cy="40" r="1.3" fill="#E5E5E5"/><circle cx="132" cy="39" r="1.3" fill="#E5E5E5"/><circle cx="120" cy="41" r="1.3" fill="#E5E5E5"/>' +
        '<ellipse cx="121" cy="29" rx="3" ry="2" fill="#fff" opacity=".35"/>' +
        '</svg>',
    },
    puffed: {
      label: '뻥튀기',
      svg:
        '<svg viewBox="0 0 200 132" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<ellipse cx="100" cy="120" rx="42" ry="7" fill="#000" opacity=".06"/>' +
        '<circle cx="82" cy="48" r="15" fill="#F5F5F5" stroke="#737373" stroke-width="3"/>' +
        '<circle cx="108" cy="38" r="17" fill="#FFFFFF" stroke="#737373" stroke-width="3"/>' +
        '<circle cx="130" cy="52" r="13" fill="#F5F5F5" stroke="#737373" stroke-width="3"/>' +
        '<circle cx="95" cy="34" r="10" fill="#FFFFFF" stroke="#737373" stroke-width="3"/>' +
        '<circle cx="78" cy="46" r="1.6" fill="#A3A3A3"/><circle cx="86" cy="52" r="1.6" fill="#A3A3A3"/>' +
        '<circle cx="104" cy="34" r="1.6" fill="#A3A3A3"/><circle cx="113" cy="42" r="1.6" fill="#A3A3A3"/><circle cx="108" cy="30" r="1.6" fill="#A3A3A3"/>' +
        '<circle cx="130" cy="50" r="1.6" fill="#A3A3A3"/><circle cx="134" cy="56" r="1.6" fill="#A3A3A3"/>' +
        '<path d="M72 60h56l-9 56q-1 5-8 5H89q-7 0-8-5Z" fill="#D4D4D4" stroke="#111111" stroke-width="3" stroke-linejoin="round"/>' +
        '<path d="M72 60h56l-2.6 14H74.6Z" fill="#A3A3A3"/>' +
        '<rect x="86" y="86" width="28" height="18" rx="4" fill="#FFFFFF"/>' +
        '<path d="M92 95h16" stroke="#737373" stroke-width="2.5" stroke-linecap="round"/>' +
        '<path d="M79 78 86 108" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".6"/>' +
        '</svg>',
    },
    gummy: {
      label: '하리보',
      svg:
        '<svg viewBox="0 0 200 132" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<ellipse cx="100" cy="119" rx="54" ry="7" fill="#000" opacity=".06"/>' +
        gummyBear(66, 52, 0.86, '#A3A3A3', '#111111') +
        gummyBear(134, 52, 0.86, '#D4D4D4', '#111111') +
        gummyBear(99, 40, 1.08, '#333333', '#F5F5F5') +
        '</svg>',
    },
    cup: {
      label: '음료 컵',
      svg:
        '<svg viewBox="0 0 200 132" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<ellipse cx="100" cy="118" rx="34" ry="6" fill="#000" opacity=".06"/>' +
        '<path d="M116 18 104 44" stroke="#111111" stroke-width="6" stroke-linecap="round"/>' +
        '<path d="M74 40h52l-6 72q-1 6-8 6H88q-7 0-8-6Z" fill="#FFFFFF" stroke="#111111" stroke-width="3" stroke-linejoin="round"/>' +
        '<path d="M75.4 54h49.2L123 70H77Z" fill="#111111"/>' +
        '<path d="M84 84 87 104" stroke="#A3A3A3" stroke-width="3.5" stroke-linecap="round"/>' +
        '</svg>',
    },
    coffee: {
      label: '커피',
      svg:
        '<svg viewBox="0 0 200 132" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<ellipse cx="96" cy="115" rx="40" ry="6" fill="#000" opacity=".06"/>' +
        '<path d="M120 64h8q12 0 12 14t-12 14h-10" fill="none" stroke="#111111" stroke-width="6" stroke-linecap="round"/>' +
        '<path d="M62 52h60v44q0 16-16 16H78q-16 0-16-16Z" fill="#F5F5F5" stroke="#111111" stroke-width="3"/>' +
        '<path d="M62 58h60v8H62Z" fill="#111111"/>' +
        '<path d="M84 36q-6-6 0-12M100 36q-6-6 0-12" stroke="#A3A3A3" stroke-width="3.5" fill="none" stroke-linecap="round"/>' +
        '</svg>',
    },
    tea: {
      label: '차',
      svg:
        '<svg viewBox="0 0 200 132" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<ellipse cx="100" cy="112" rx="46" ry="6" fill="#000" opacity=".06"/>' +
        '<path d="M52 120h96" stroke="#111111" stroke-width="4" stroke-linecap="round"/>' +
        '<path d="M60 62h72q-2 38-24 42H84q-22-4-24-42Z" fill="#F5F5F5" stroke="#111111" stroke-width="3"/>' +
        '<path d="M62 68h68q-2 8-4 14H66q-3-6-4-14Z" fill="#A3A3A3"/>' +
        '<rect x="102" y="40" width="14" height="16" rx="2" fill="#111111" transform="rotate(12 109 48)"/>' +
        '<path d="M104 54 98 70" stroke="#111111" stroke-width="2.5"/>' +
        '<path d="M80 44q-6-6 0-12M94 44q-6-6 0-12" stroke="#A3A3A3" stroke-width="3.5" fill="none" stroke-linecap="round"/>' +
        '</svg>',
    },
    juice: {
      label: '주스',
      svg:
        '<svg viewBox="0 0 200 132" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<ellipse cx="100" cy="117" rx="34" ry="6" fill="#000" opacity=".06"/>' +
        '<path d="M72 44 100 26l28 18Z" fill="#D4D4D4" stroke="#111111" stroke-width="3"/>' +
        '<rect x="72" y="44" width="56" height="70" rx="6" fill="#FFFFFF" stroke="#111111" stroke-width="3"/>' +
        '<circle cx="100" cy="80" r="17" fill="#E5E5E5" stroke="#111111" stroke-width="2.5"/>' +
        '<path d="M100 65v30M85 80h30M90 72l20 16M110 72l-20 16" stroke="#111111" stroke-width="2.5"/>' +
        '</svg>',
    },
    water: {
      label: '생수',
      svg:
        '<svg viewBox="0 0 200 132" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<ellipse cx="100" cy="119" rx="28" ry="5" fill="#000" opacity=".06"/>' +
        '<rect x="90" y="16" width="20" height="14" rx="3" fill="#111111"/>' +
        '<rect x="86" y="30" width="28" height="10" rx="3" fill="#D4D4D4" stroke="#111111" stroke-width="3"/>' +
        '<path d="M84 54q0-12 16-12t16 12v50q0 12-16 12t-16-12Z" fill="#F5F5F5" stroke="#111111" stroke-width="3"/>' +
        '<path d="M84 72h32v22H84Z" fill="#A3A3A3"/>' +
        '</svg>',
    },
    popcorn: {
      label: '팝콘',
      svg:
        '<svg viewBox="0 0 200 132" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<ellipse cx="100" cy="119" rx="40" ry="6" fill="#000" opacity=".06"/>' +
        '<circle cx="78" cy="52" r="11" fill="#F5F5F5" stroke="#737373" stroke-width="2.5"/>' +
        '<circle cx="96" cy="44" r="13" fill="#FFFFFF" stroke="#737373" stroke-width="2.5"/>' +
        '<circle cx="115" cy="48" r="12" fill="#F5F5F5" stroke="#737373" stroke-width="2.5"/>' +
        '<circle cx="126" cy="60" r="9" fill="#FFFFFF" stroke="#737373" stroke-width="2.5"/>' +
        '<circle cx="70" cy="62" r="8" fill="#FFFFFF" stroke="#737373" stroke-width="2.5"/>' +
        '<path d="M72 62h56l-7 51q-1 5-7 5H86q-6 0-7-5Z" fill="#fff" stroke="#111111" stroke-width="3" stroke-linejoin="round"/>' +
        '<path d="M84 63h10l3 54H87Z" fill="#111111"/><path d="M106 63h10l-3 54h-10Z" fill="#111111"/>' +
        '</svg>',
    },
    candy: {
      label: '사탕',
      svg:
        '<svg viewBox="0 0 200 132" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<ellipse cx="100" cy="110" rx="48" ry="6" fill="#000" opacity=".06"/>' +
        '<path d="M66 66 34 44l10 22-10 22Z" fill="#A3A3A3"/>' +
        '<path d="M134 66l32-22-10 22 10 22Z" fill="#A3A3A3"/>' +
        '<circle cx="100" cy="66" r="27" fill="#F5F5F5" stroke="#111111" stroke-width="3"/>' +
        '<path d="M80 55q20 11 40 0M80 77q20-11 40 0" stroke="#111111" stroke-width="3" fill="none" stroke-linecap="round"/>' +
        '</svg>',
    },
    snack: {
      label: '과자',
      svg:
        '<svg viewBox="0 0 200 132" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<ellipse cx="100" cy="119" rx="34" ry="6" fill="#000" opacity=".06"/>' +
        '<path d="M68 30l10 8 10-8 10 8 10-8 10 8 14-8v82q-32 7-64 0Z" fill="#D4D4D4" stroke="#111111" stroke-width="3" stroke-linejoin="round"/>' +
        '<circle cx="100" cy="76" r="22" fill="#FFFFFF"/>' +
        '<circle cx="91" cy="70" r="5" fill="#737373"/><circle cx="108" cy="73" r="5" fill="#737373"/><circle cx="98" cy="85" r="5" fill="#737373"/>' +
        '</svg>',
    },
    cookie: {
      label: '쿠키',
      svg:
        '<svg viewBox="0 0 200 132" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<ellipse cx="100" cy="116" rx="40" ry="6" fill="#000" opacity=".06"/>' +
        '<circle cx="100" cy="66" r="36" fill="#E5E5E5" stroke="#111111" stroke-width="3"/>' +
        '<circle cx="86" cy="52" r="5" fill="#333333"/><circle cx="112" cy="58" r="5.5" fill="#333333"/><circle cx="96" cy="80" r="5" fill="#333333"/><circle cx="118" cy="82" r="4" fill="#333333"/><circle cx="78" cy="70" r="3.5" fill="#333333"/>' +
        '<path d="M100 34a32 32 0 0 0-28 36" stroke="#fff" stroke-width="3" fill="none" opacity=".7" stroke-linecap="round"/>' +
        '</svg>',
    },
  };
  var ICON_KEYS = ['icetea', 'choco', 'strawberry', 'puffed', 'gummy', 'cup', 'coffee', 'tea', 'juice', 'water', 'popcorn', 'candy', 'snack', 'cookie'];

  function safeIcon(m) {
    if (m && ICONS[m.icon]) return m.icon;
    if (m && ICONS[m.id]) return m.id;
    return m && m.category === 'snack' ? 'snack' : 'cup';
  }
  function iconSvg(name) {
    return (ICONS[name] || ICONS.cup).svg;
  }

  // ====== 유틸리티 ======
  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function pad3(n) { return String(n).padStart(3, '0'); }
  function todayKst() { return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); }
  function kstDateTime(iso) {
    var d = new Date(new Date(iso).getTime() + 9 * 3600 * 1000);
    return d.toISOString().slice(0, 19).replace('T', ' ');
  }
  function clockText() {
    return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(11, 19);
  }
  function uid() {
    try {
      var b = new Uint8Array(8);
      crypto.getRandomValues(b);
      return Array.from(b).map(function (x) { return x.toString(16).padStart(2, '0'); }).join('');
    } catch (_) {
      return Math.random().toString(16).slice(2) + Date.now().toString(16);
    }
  }
  function cleanText(v, maxLen) {
    if (typeof v !== 'string') return '';
    return v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen || 30);
  }
  function cleanName(v) {
    // 주문자 이름: 제어문자 제거 · 공백 정리 · 최대 20자
    return cleanText(typeof v === 'string' ? v : '', 20);
  }
  function clampStock(v) {
    if (v === '' || v === null || v === undefined) return null;
    var n = Number(v);
    if (!Number.isFinite(n)) return null;
    return Math.max(0, Math.min(9999, Math.floor(n)));
  }
  function clampParty(v) {
    var n = Number(v);
    if (!Number.isFinite(n)) return 1;
    n = Math.floor(n);
    if (n < 1) return 1;
    if (n > MAX_PARTY) return MAX_PARTY;
    return n;
  }
  function sanitizeImageUrl(u) {
    var s = String(u === null || u === undefined ? '' : u).trim();
    if (!s) return '';
    if (/^(javascript|data|vbscript):/i.test(s)) return '';
    if (/^https?:\/\//i.test(s)) return s.slice(0, 500);
    return s.replace(/^\.?\//, '').slice(0, 200);
  }
  function menuImageSrc(m) {
    var u = sanitizeImageUrl(m && m.imageUrl);
    if (!u) return '';
    if (/^https?:\/\//i.test(u)) return u;
    return basePath() + u;
  }
  function elapsedText(createdAt) {
    var ms = Math.max(0, Date.now() - new Date(createdAt).getTime());
    var s = Math.floor(ms / 1000);
    var m = Math.floor(s / 60);
    if (m >= 60) return Math.floor(m / 60) + ':' + pad2(m % 60) + ':' + pad2(s % 60);
    return pad2(m) + ':' + pad2(s % 60);
  }
  function isUnavailable(m) {
    return !!m && (!!m.soldOut || (m.stock !== null && m.stock <= 0));
  }

  // ====== 호출판 배경음악 (YouTube URL 파서 — 순수 함수) ======
  // 지원: 플레이리스트 URL · 플레이리스트 안의 영상(watch?v=…&list=…) · 단일 영상
  //       (watch?v=, youtu.be/, /embed/, /shorts/, /live/) · 원본 ID(PL…/UU…/OLAK…/RD…, 11자리 영상 ID)
  function parseYouTubeUrl(input) {
    var out = { kind: null, listId: null, videoId: null, error: null };
    var s = String(input === null || input === undefined ? '' : input).trim();
    if (!s) { out.error = '유튜브 링크를 입력해 주세요'; return out; }
    if (s.length > 600) { out.error = '링크가 너무 깁니다 · YouTube 영상이나 플레이리스트 주소를 붙여넣어 주세요'; return out; }
    // 편의: 플레이리스트 ID · 11자리 영상 ID 직접 입력
    if (/^(PL|OLAK|UU|RD|FL)[A-Za-z0-9_-]{8,}$/.test(s)) { out.kind = 'playlist'; out.listId = s; return out; }
    if (/^[A-Za-z0-9_-]{11}$/.test(s)) { out.kind = 'video'; out.videoId = s; return out; }
    var href = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : 'https://' + s;
    var u;
    try { u = new URL(href); } catch (_) { out.error = '올바른 YouTube 주소가 아닙니다'; return out; }
    var host = String(u.hostname || '').toLowerCase().replace(/^www\./, '');
    if (host !== 'youtube.com' && host !== 'm.youtube.com' && host !== 'music.youtube.com' && host !== 'youtube-nocookie.com' && host !== 'youtu.be') {
      out.error = 'YouTube 주소만 사용할 수 있습니다 (youtube.com · youtu.be)';
      return out;
    }
    var list = String(u.searchParams.get('list') || '').trim();
    if (list && !/^[A-Za-z0-9_-]{10,}$/.test(list)) list = '';
    var parts = String(u.pathname || '').split('/').filter(Boolean);
    var v = '';
    if (host === 'youtu.be') {
      v = parts[0] || '';
    } else if (parts[0] === 'playlist') {
      if (!list) { out.error = '플레이리스트 주소에 list 값이 없습니다'; return out; }
      out.kind = 'playlist'; out.listId = list; return out;
    } else if (parts[0] === 'watch') {
      v = String(u.searchParams.get('v') || '').trim();
    } else if (parts[0] === 'embed' || parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'v') {
      v = parts[1] || '';
    }
    if (v && !/^[A-Za-z0-9_-]{11}$/.test(v)) v = '';
    if (list) { out.kind = 'playlist'; out.listId = list; out.videoId = v || null; return out; }
    if (v) { out.kind = 'video'; out.videoId = v; return out; }
    out.error = '유튜브 영상 또는 플레이리스트 주소를 확인해 주세요';
    return out;
  }
  function clampBgmVolume(v) {
    var n = Number(v);
    if (!isFinite(n)) return BGM_DEFAULT_VOLUME;
    return Math.max(0, Math.min(100, Math.round(n)));
  }
  // GitHub Pages 프로젝트 하위 경로(/key_o_sc/)에서도 안전하도록 항상 디렉터리 경로로 정규화합니다.
  function basePath() {
    var p = location.pathname || '/';
    p = p.replace(/\/index\.html?$/i, '/');
    if (p.charAt(p.length - 1) !== '/') p += '/';
    return p;
  }
  function subUrl() { return location.origin + basePath() + '?mode=sub'; }
  function adminUrl() { return location.origin + basePath() + '?mode=admin'; }

  function ApiError(status, message, code) {
    this.name = 'ApiError';
    this.status = status;
    this.message = message;
    this.code = code || null;
  }
  ApiError.prototype = Object.create(Error.prototype);

  // ====== SHA-256 (순수 JS · 오프라인/비보안 컨텍스트에서도 동작) ======
  var SHA_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
  function utf8Bytes(str) {
    if (window.TextEncoder) {
      try { return Array.prototype.slice.call(new TextEncoder().encode(str)); } catch (_) {}
    }
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        var c2 = str.charCodeAt(++i);
        var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return out;
  }
  function sha256Hex(input) {
    var bytes = utf8Bytes(String(input === null || input === undefined ? '' : input));
    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    var hi = Math.floor(bitLen / 0x100000000), lo = bitLen >>> 0;
    bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255, (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
    var w = new Array(64);
    for (var off = 0; off < bytes.length; off += 64) {
      var i;
      for (i = 0; i < 16; i++) {
        w[i] = ((bytes[off + i * 4] << 24) | (bytes[off + i * 4 + 1] << 16) | (bytes[off + i * 4 + 2] << 8) | bytes[off + i * 4 + 3]) | 0;
      }
      for (i = 16; i < 64; i++) {
        var s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        var s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (i = 0; i < 64; i++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (hh + S1 + ch + SHA_K[i] + w[i]) | 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    return h.map(function (x) { return ('00000000' + (x >>> 0).toString(16)).slice(-8); }).join('');
  }

  function withTimeout(promise, ms) {
    return new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        resolve({ data: null, error: { message: '요청 시간이 초과되었습니다', code: 'TIMEOUT' } });
      }, ms || 9000);
      Promise.resolve(promise).then(function (res) {
        if (done) return;
        done = true; clearTimeout(timer); resolve(res || { data: null, error: null });
      }, function (err) {
        if (done) return;
        done = true; clearTimeout(timer);
        resolve({ data: null, error: { message: (err && err.message) || 'network error', code: 'NETWORK' } });
      });
    });
  }

  // ====== 상태 ======
  var S = {
    mode: 'local',          // 'supabase' | 'local'
    sync: 'local',          // 'supabase' | 'reconnecting' | 'local'
    state: null,
    lastRev: -1,
    lastSig: '',
    page: 'sub',
    subView: 'welcome',     // 'welcome' | 'party' | 'order' | 'complete'
    partyFrom: 'welcome',   // 'welcome' | 'order'
    cart: { partySize: 1, items: {}, customerName: '' },
    nameError: false,
    cat: 'all',
    activeOrderId: null,
    completeDeadline: null,
    adminTab: 'orders',
    adminPin: '',
    boardPin: '',
    pin: { input: '', error: '', shake: false },
    modal: null,
    toast: null,
    toastTimer: null,
    menuDraft: null,
    menuDirty: false,
    addDraft: { name: '', category: 'snack', temp: null, stock: '', icon: 'candy' },
    newKeySeq: 0,
    soundOn: true,
    pulseIds: {},
    busy: false,
    boothInput: null,
    pinNew: '',
    pinNew2: '',
    supaUrlInput: null,
    supaKeyInput: null,
    bgmUrlInput: null,
    bgmEnabledInput: null,
    bgmVolumeInput: null,
    chimeCount: 0,
    lastChimeAt: 0,
    nextSupaTry: 0,
    undoToast: null,        // { orderId, orderNo, name, text, prevStatus }
    undoTimer: null,
    prevStatus: {},         // orderId → 직전 상태 (최근 내역 되돌리기용)
    recentOpen: { picked: false, cancelled: false },
  };

  var bc = null;
  try {
    if ('BroadcastChannel' in window) {
      bc = new BroadcastChannel(CHANNEL_NAME);
      bc.onmessage = function () { if (S.mode === 'local') refreshState(false); };
    }
  } catch (_) { bc = null; }

  function localBroadcast() {
    try { if (bc) bc.postMessage({ t: Date.now() }); } catch (_) {}
  }

  // ====== 로컬 백엔드 (localStorage · Supabase 미연결 시) ======
  function seedMenu() {
    return [
      { id: 'icetea', name: '아이스티', category: 'drink', icon: 'icetea', description: '시원한 레몬 아이스티', imageUrl: 'images/iced-tea.jpg', temp: 'ICE', price: 0, soldOut: false, stock: null, sort: 1 },
      { id: 'choco', name: '초코라떼', category: 'drink', icon: 'choco', description: '진하고 부드러운 초코 라떼', imageUrl: 'images/choco-latte.jpg', temp: 'ICE · HOT', price: 0, soldOut: false, stock: null, sort: 2 },
      { id: 'strawberry', name: '딸기라떼', category: 'drink', icon: 'strawberry', description: '달콤한 딸기 크림 라떼', imageUrl: 'images/strawberry-latte.jpg', temp: 'ICE', price: 0, soldOut: false, stock: null, sort: 3 },
      { id: 'puffed', name: '뻥튀기', category: 'snack', icon: 'puffed', description: '바삭한 옛날 뻥튀기', imageUrl: 'images/ppungtwigi.jpg', temp: null, price: 0, soldOut: false, stock: null, sort: 4 },
      { id: 'gummy', name: '하리보', category: 'snack', icon: 'gummy', description: '알록달록 젤리 하리보', imageUrl: 'images/haribo.jpg', temp: null, price: 0, soldOut: false, stock: null, sort: 5 },
    ];
  }
  function localRead() {
    var s = null;
    try { s = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch (_) { s = null; }
    if (!s || !Array.isArray(s.menu) || !Array.isArray(s.orders)) {
      s = { rev: 1, boothName: DEFAULT_BOOTH, pinHash: DEFAULT_PIN_HASH, menu: seedMenu(), orders: [], counter: { day: todayKst(), lastNo: 0 } };
      localWrite(s);
    }
    if (!s.counter) s.counter = { day: todayKst(), lastNo: 0 };
    if (!s.pinHash) s.pinHash = DEFAULT_PIN_HASH;
    if (!s.boothName) s.boothName = DEFAULT_BOOTH;
    if (typeof s.bgmUrl !== 'string') s.bgmUrl = '';
    if (typeof s.bgmEnabled !== 'boolean') s.bgmEnabled = true;
    if (typeof s.bgmVolume !== 'number') s.bgmVolume = BGM_DEFAULT_VOLUME;
    return s;
  }
  function localWrite(s) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(s)); } catch (_) {}
    localBroadcast();
  }
  function localViewState() {
    var s = localRead();
    var today = todayKst();
    var orders = s.orders
      .filter(function (o) { return o.day === today || ['new', 'making', 'done'].indexOf(o.status) !== -1; })
      .slice()
      .sort(function (a, b) { return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0; });
    return {
      rev: s.rev,
      day: today,
      boothName: s.boothName,
      adminPinHash: s.pinHash,
      bgmUrl: typeof s.bgmUrl === 'string' ? s.bgmUrl : '',
      bgmEnabled: s.bgmEnabled !== false,
      bgmVolume: clampBgmVolume(s.bgmVolume),
      menu: s.menu.slice().sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); }),
      orders: orders,
    };
  }

  // 장바구니 항목을 현재 메뉴 기준으로 검증하고 주문 라인을 만듭니다. (로컬 · Supabase 공용)
  function buildOrderLines(payload, menu) {
    var items = Array.isArray(payload && payload.items) ? payload.items : [];
    if (!items.length) throw new ApiError(400, '메뉴를 선택해 주세요.');
    if (items.length > 30) throw new ApiError(400, '한 번에 담을 수 있는 메뉴 종류를 초과했습니다.');
    var merged = new Map();
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it || typeof it.id !== 'string' || !it.id.trim()) throw new ApiError(400, '메뉴 정보가 올바르지 않습니다.');
      var qty = Number(it.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > 20) throw new ApiError(400, '수량은 한 품목당 1~20개까지 선택할 수 있습니다.');
      merged.set(it.id.trim(), (merged.get(it.id.trim()) || 0) + qty);
    }
    var menuById = new Map(menu.map(function (m) { return [m.id, m]; }));
    var unavailable = [], lines = [], totalQty = 0;
    merged.forEach(function (q, id) {
      if (q > 20) throw new ApiError(400, '한 품목은 최대 20개까지 주문할 수 있습니다.');
      var m = menuById.get(id);
      if (!m) { unavailable.push('알 수 없는 메뉴'); return; }
      if (m.soldOut || (m.stock !== null && m.stock <= 0)) { unavailable.push(m.name); return; }
      if (m.stock !== null && m.stock < q) { unavailable.push(m.name + ' (남은 ' + m.stock + '개)'); return; }
      lines.push({ id: m.id, name: m.name, qty: q });
      totalQty += q;
    });
    if (unavailable.length) throw new ApiError(409, '품절된 메뉴가 있습니다: ' + unavailable.join(', '), 'SOLD_OUT');
    return { lines: lines, totalQty: totalQty, menuById: menuById };
  }

  function localCreateOrder(payload) {
    var name = cleanName(payload && payload.customer_name);
    if (!name) throw new ApiError(400, '이름을 입력해 주세요.');
    var party = clampParty(payload && payload.party_size);
    var s = localRead();
    var built = buildOrderLines(payload, s.menu);
    var lines = built.lines, totalQty = built.totalQty, menuById = built.menuById;

    var now = new Date().toISOString();
    lines.forEach(function (line) {
      var m = menuById.get(line.id);
      var target = s.menu.find(function (x) { return x.id === m.id; });
      if (target && target.stock !== null && target.stock !== undefined) {
        target.stock = Math.max(0, target.stock - line.qty);
        if (target.stock <= 0) target.soldOut = true;
      }
    });
    var today = todayKst();
    if (!s.counter || s.counter.day !== today) s.counter = { day: today, lastNo: 0 };
    s.counter.lastNo += 1;
    var order = {
      id: 'ord_' + uid(), orderNo: s.counter.lastNo, day: today,
      partySize: party, party_size: party, customerName: name,
      status: 'new', items: lines, totalQty: totalQty, totalPrice: 0,
      createdAt: now, updatedAt: now, doneAt: null, calledAt: null, pickedUpAt: null,
    };
    s.orders.push(order);
    s.rev += 1;
    localWrite(s);
    return { ok: true, order: order, rev: s.rev };
  }

  function localPatchOrder(id, status, opts) {
    opts = opts || {};
    var s = localRead();
    var o = s.orders.find(function (x) { return String(x.id) === String(id); });
    if (!o) throw new ApiError(404, '주문을 찾을 수 없습니다.');
    if (o.status === status) return { ok: true, order: o, rev: s.rev };
    var allowed = opts.restore ? canRestore(o.status, status) : (TRANSITIONS[o.status] || []).indexOf(status) !== -1;
    if (!allowed) throw new ApiError(409, '현재 상태에서는 그 상태로 변경할 수 없습니다.');
    var now = new Date().toISOString();
    var wasCancelled = o.status === 'cancelled';
    if (status === 'done') {
      var called = o.calledAt || now;
      o.doneAt = called;
      o.calledAt = called;
    }
    if (status === 'picked_up') o.pickedUpAt = now;
    if (status === 'new' || status === 'making') { o.doneAt = null; o.calledAt = null; o.pickedUpAt = null; }
    if (status === 'cancelled') {
      o.pickedUpAt = null;
      o.items.forEach(function (it) {
        var m = s.menu.find(function (x) { return x.id === it.id; });
        if (m && m.stock !== null && m.stock !== undefined) {
          if (m.stock === 0) m.soldOut = false;
          m.stock += it.qty;
        }
      });
    }
    if (wasCancelled && status !== 'cancelled') {
      // 취소했던 주문을 되돌리면 재고를 다시 차감 (재고 관리 중인 메뉴만)
      o.items.forEach(function (it) {
        var m = s.menu.find(function (x) { return x.id === it.id; });
        if (m && m.stock !== null && m.stock !== undefined) {
          m.stock = Math.max(0, m.stock - it.qty);
          if (m.stock <= 0) m.soldOut = true;
        }
      });
    }
    o.status = status;
    o.updatedAt = now;
    s.rev += 1;
    localWrite(s);
    return { ok: true, order: o, rev: s.rev };
  }

  function localPutMenu(items) {
    var s = localRead();
    if (!Array.isArray(items) || !items.length) throw new ApiError(400, '메뉴는 최소 1개 이상 있어야 합니다.');
    var seen = {};
    var menu = items.map(function (it, i) {
      var name = cleanText(it.name, 24);
      if (!name) throw new ApiError(400, (i + 1) + '번째 메뉴의 이름이 비어 있습니다.');
      var id = it.id && /^[a-z0-9_-]{1,40}$/i.test(it.id) && !seen[it.id] ? it.id : 'item_' + uid().slice(0, 8);
      while (seen[id]) id = 'item_' + uid().slice(0, 8);
      seen[id] = true;
      var category = it.category === 'snack' ? 'snack' : 'drink';
      return {
        id: id, name: name, category: category,
        icon: ICONS[it.icon] ? it.icon : (ICONS[id] ? id : (category === 'drink' ? 'cup' : 'snack')),
        description: cleanText(it.description, 60),
        imageUrl: sanitizeImageUrl(it.imageUrl),
        temp: TEMPS.indexOf(it.temp) !== -1 ? it.temp : null,
        price: 0, soldOut: !!it.soldOut, stock: clampStock(it.stock), sort: i + 1,
      };
    });
    s.menu = menu;
    s.rev += 1;
    localWrite(s);
    return { ok: true, rev: s.rev, menu: menu };
  }

  function localPutSettings(body) {
    var s = localRead();
    if (body && body.boothName !== undefined) {
      var bn = cleanText(body.boothName, 24);
      if (!bn) throw new ApiError(400, '부스 이름을 입력해 주세요.');
      s.boothName = bn;
    }
    if (body && body.newPin !== undefined && body.newPin !== null && body.newPin !== '') {
      var np = String(body.newPin).trim();
      if (!/^\d{4,8}$/.test(np)) throw new ApiError(400, 'PIN은 숫자 4~8자리로 입력해 주세요.');
      s.pinHash = sha256Hex(np);
    }
    if (body && body.bgmUrl !== undefined) {
      var bu = String(body.bgmUrl || '').trim().slice(0, 600);
      if (bu) {
        var bp = parseYouTubeUrl(bu);
        if (!bp.kind) throw new ApiError(400, bp.error || '유튜브 링크를 확인해 주세요.');
      }
      s.bgmUrl = bu;
    }
    if (body && body.bgmEnabled !== undefined) s.bgmEnabled = !!body.bgmEnabled;
    if (body && body.bgmVolume !== undefined) s.bgmVolume = clampBgmVolume(body.bgmVolume);
    s.rev += 1;
    localWrite(s);
    return { ok: true, rev: s.rev, boothName: s.boothName };
  }

  function localResetToday() {
    var s = localRead();
    var today = todayKst();
    var before = s.orders.length;
    s.orders = s.orders.filter(function (o) { return o.day !== today; });
    var removed = before - s.orders.length;
    s.counter = { day: today, lastNo: 0 };
    s.rev += 1;
    localWrite(s);
    return { ok: true, count: removed, rev: s.rev };
  }
  function localResetAll() {
    var s = localRead();
    var removed = s.orders.length;
    s.orders = [];
    s.counter = { day: todayKst(), lastNo: 0 };
    s.rev += 1;
    localWrite(s);
    return { ok: true, count: removed, rev: s.rev };
  }

  // ====== Supabase 설정 · 클라이언트 ======
  function cleanCfg(o) {
    var url = String((o && o.url) || '').trim().replace(/\/+$/, '');
    var key = String((o && o.key) || '').trim();
    return { url: url, key: key };
  }
  function readBakedCfg() {
    var c = window.KIOSK_CONFIG || {};
    return cleanCfg({ url: c.SUPABASE_URL, key: c.SUPABASE_ANON_KEY });
  }
  function readSavedCfg() {
    try {
      var j = JSON.parse(localStorage.getItem(SUPABASE_CFG_KEY) || 'null');
      if (j && j.disabled) return { disabled: true };
      if (j && j.url && j.key) return cleanCfg({ url: j.url, key: j.key });
    } catch (_) {}
    return null;
  }
  function activeCfg() {
    var saved = readSavedCfg();
    if (saved && saved.disabled) return { url: '', key: '', source: 'none' };
    if (saved) return { url: saved.url, key: saved.key, source: 'saved' };
    var baked = readBakedCfg();
    if (baked.url && baked.key) return { url: baked.url, key: baked.key, source: 'baked' };
    return { url: '', key: '', source: 'none' };
  }
  function supaLibReady() {
    return !!(window.supabase && typeof window.supabase.createClient === 'function');
  }
  function makeSupaClient(cfg) {
    if (!cfg || !cfg.url || !cfg.key) return { client: null, reason: 'no-config' };
    if (!supaLibReady()) return { client: null, reason: 'no-lib' };
    try {
      var client = window.supabase.createClient(cfg.url, cfg.key, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        realtime: { params: { eventsPerSecond: 5 } },
      });
      return { client: client, reason: '' };
    } catch (e) {
      return { client: null, reason: (e && e.message) || 'init-failed' };
    }
  }
  function disposeClient(client) {
    if (!client) return;
    try { if (typeof client.removeAllChannels === 'function') client.removeAllChannels(); } catch (_) {}
  }
  async function connectSupabase(cfg) {
    var made = makeSupaClient(cfg);
    if (!made.client) return { ok: false, reason: made.reason };
    var probe = await withTimeout(made.client.from('kiosk_settings').select('key').limit(1), 9000);
    if (probe.error) {
      disposeClient(made.client);
      var m = String(probe.error.message || '');
      if (/Could not find the table|PGRST205|schema cache/i.test(m)) m = 'tables-missing';
      return { ok: false, reason: m || 'query-failed' };
    }
    S.supa = made.client;
    S.supaCfg = cfg;
    return { ok: true };
  }

  function mapMenuRow(r) {
    return {
      id: String(r.id),
      name: String(r.name || ''),
      category: r.category === 'snack' ? 'snack' : 'drink',
      description: String(r.description || ''),
      imageUrl: sanitizeImageUrl(r.image_url !== undefined ? r.image_url : r.imageUrl),
      temp: (function () { var t = r.badge !== undefined ? r.badge : r.temp; return TEMPS.indexOf(t) !== -1 ? t : null; })(),
      soldOut: !!(r.sold_out !== undefined ? r.sold_out : r.soldOut),
      stock: r.stock === null || r.stock === undefined || r.stock === '' ? null : clampStock(r.stock),
      sort: Number(r.sort_order !== undefined ? r.sort_order : r.sort) || 0,
      price: 0,
    };
  }
  function mapOrderRow(r) {
    var items = Array.isArray(r.items) ? r.items : [];
    var party = clampParty(r.party_size !== undefined ? r.party_size : r.partySize);
    var tq = Number(r.total_qty !== undefined ? r.total_qty : r.totalQty);
    if (!Number.isFinite(tq) || tq <= 0) tq = items.reduce(function (a, it) { return a + (Number(it && it.qty) || 0); }, 0);
    var created = r.created_at || r.createdAt || new Date().toISOString();
    var called = r.called_at !== undefined ? r.called_at : (r.calledAt || null);
    return {
      id: String(r.id),
      orderNo: Number(r.order_number !== undefined ? r.order_number : r.orderNo),
      day: String(r.business_date || r.day || todayKst()),
      partySize: party,
      party_size: party,
      customerName: cleanName(r.customer_name !== undefined ? r.customer_name : (r.customerName || '')),
      items: items,
      memo: r.memo || '',
      status: r.status || 'new',
      totalQty: tq,
      totalPrice: 0,
      createdAt: created,
      updatedAt: r.updated_at || r.updatedAt || created,
      calledAt: called,
      doneAt: r.done_at !== undefined ? r.done_at : called,
      pickedUpAt: r.picked_up_at || null,
    };
  }

  async function fetchSupaView(client) {
    var today = todayKst();
    var qMenu = client.from('kiosk_menu').select('*').order('sort_order', { ascending: true });
    var qOrders = client.from('kiosk_orders').select('*')
      .or('business_date.eq.' + today + ',status.in.(new,making,done)')
      .order('created_at', { ascending: true });
    var qSet = client.from('kiosk_settings').select('key,value');
    var res = await Promise.all([withTimeout(qMenu, 9000), withTimeout(qOrders, 9000), withTimeout(qSet, 9000)]);
    for (var i = 0; i < res.length; i++) {
      if (res[i].error) throw res[i].error;
    }
    var settings = {};
    (res[2].data || []).forEach(function (row) { settings[row.key] = row.value; });
    return {
      rev: 0,
      day: today,
      boothName: settings.booth_name || DEFAULT_BOOTH,
      adminPinHash: settings.admin_pin_hash || DEFAULT_PIN_HASH,
      bgmUrl: String(settings.bgm_url || ''),
      bgmEnabled: settings.bgm_enabled !== '0' && settings.bgm_enabled !== 'false',
      bgmVolume: settings.bgm_volume !== undefined ? clampBgmVolume(settings.bgm_volume) : BGM_DEFAULT_VOLUME,
      menu: (res[0].data || []).map(mapMenuRow),
      orders: (res[1].data || []).map(mapOrderRow),
    };
  }

  async function supaCreateOrder(payload) {
    var client = S.supa;
    if (!client) throw new ApiError(0, 'Supabase 연결이 끊어졌습니다.', 'OFFLINE');
    var name = cleanName(payload && payload.customer_name);
    if (!name) throw new ApiError(400, '이름을 입력해 주세요.');
    var party = clampParty(payload && payload.party_size);
    var menu = (S.state && S.state.menu) || [];
    var built = buildOrderLines(payload, menu);
    var lines = built.lines, menuById = built.menuById;
    var today = todayKst();

    var rpc = await withTimeout(client.rpc('next_order_number', { p_date: today }), 9000);
    if (rpc.error) throw new ApiError(500, rpc.error.message || '주문번호를 발급하지 못했습니다.');
    var orderNo = Number(rpc.data);
    if (!Number.isFinite(orderNo) || orderNo <= 0) throw new ApiError(500, '주문번호를 발급하지 못했습니다.');

    var ins = await withTimeout(
      client.from('kiosk_orders').insert({
        order_number: orderNo,
        business_date: today,
        party_size: party,
        customer_name: name,
        items: lines,
        status: 'new',
      }).select('*').single(),
      9000
    );
    if (ins.error || !ins.data) throw new ApiError(500, (ins.error && ins.error.message) || '주문을 저장하지 못했습니다.');

    // 재고 관리 중인 메뉴는 남은 수량 차감 (베스트 에포트)
    for (var i = 0; i < lines.length; i++) {
      var m = menuById.get(lines[i].id);
      if (m && m.stock !== null && m.stock !== undefined) {
        var left = Math.max(0, m.stock - lines[i].qty);
        try {
          await withTimeout(client.from('kiosk_menu').update({ stock: left, sold_out: left <= 0 }).eq('id', m.id), 7000);
        } catch (_) {}
      }
    }
    return { ok: true, order: mapOrderRow(ins.data) };
  }

  async function supaPatchOrder(id, status, opts) {
    opts = opts || {};
    var client = S.supa;
    if (!client) throw new ApiError(0, 'Supabase 연결이 끊어졌습니다.', 'OFFLINE');
    var o = S.state.orders.find(function (x) { return String(x.id) === String(id); });
    if (!o) throw new ApiError(404, '주문을 찾을 수 없습니다.');
    if (o.status === status) return { ok: true };
    var allowed = opts.restore ? canRestore(o.status, status) : (TRANSITIONS[o.status] || []).indexOf(status) !== -1;
    if (!allowed) throw new ApiError(409, '현재 상태에서는 그 상태로 변경할 수 없습니다.');
    var wasCancelled = o.status === 'cancelled';
    var patch = { status: status };
    if (status === 'done') patch.called_at = o.calledAt || new Date().toISOString();
    if (status === 'new' || status === 'making') patch.called_at = null;
    var res = await withTimeout(client.from('kiosk_orders').update(patch).eq('id', o.id), 9000);
    if (res.error) throw new ApiError(500, res.error.message || '상태를 변경하지 못했습니다.');
    if (status === 'cancelled') {
      // 취소 시 재고 복구 (베스트 에포트)
      for (var i = 0; i < o.items.length; i++) {
        var it = o.items[i];
        var m = (S.state.menu || []).find(function (x) { return x.id === it.id; });
        if (m && m.stock !== null && m.stock !== undefined) {
          var back = m.stock + (Number(it.qty) || 0);
          try {
            await withTimeout(client.from('kiosk_menu').update({ stock: back, sold_out: false }).eq('id', m.id), 7000);
          } catch (_) {}
        }
      }
    }
    if (wasCancelled && status !== 'cancelled') {
      // 취소했던 주문을 되돌리면 재고를 다시 차감 (베스트 에포트)
      for (var j = 0; j < o.items.length; j++) {
        var it2 = o.items[j];
        var m2 = (S.state.menu || []).find(function (x) { return x.id === it2.id; });
        if (m2 && m2.stock !== null && m2.stock !== undefined) {
          var left = Math.max(0, m2.stock - (Number(it2.qty) || 0));
          try {
            await withTimeout(client.from('kiosk_menu').update({ stock: left, sold_out: left <= 0 }).eq('id', m2.id), 7000);
          } catch (_) {}
        }
      }
    }
    return { ok: true };
  }

  async function supaResetToday() {
    var client = S.supa;
    if (!client) throw new ApiError(0, 'Supabase 연결이 끊어졌습니다.', 'OFFLINE');
    var res = await withTimeout(client.rpc('reset_kiosk_day', { p_date: todayKst() }), 9000);
    if (res.error) throw new ApiError(500, res.error.message || '초기화하지 못했습니다.');
    return { ok: true, count: Number(res.data) || 0 };
  }

  async function supaResetAll() {
    var client = S.supa;
    if (!client) throw new ApiError(0, 'Supabase 연결이 끊어졌습니다.', 'OFFLINE');
    // 1) 전체 초기화 RPC(reset_all_kiosk_orders)가 있으면 한 번에 비웁니다.
    var all = await withTimeout(client.rpc('reset_all_kiosk_orders', {}), 9000);
    if (!all.error) return { ok: true, count: Number(all.data) || 0 };
    var msg = String(all.error.message || '');
    var missing = all.error.code === 'PGRST202' || /does not exist|could not find the function|schema cache/i.test(msg);
    if (!missing) throw new ApiError(500, msg || '전체 기록을 초기화하지 못했습니다.');
    // 2) 아직 새 RPC가 없는 스키마라면 — 모든 날짜를 모아 reset_kiosk_day 를 날짜별로 호출
    var dates = {};
    dates[todayKst()] = true;
    ((S.state && S.state.orders) || []).forEach(function (o) { if (o.day) dates[o.day] = true; });
    try {
      var list = await withTimeout(client.from('kiosk_orders').select('business_date'), 9000);
      if (!list.error && Array.isArray(list.data)) {
        list.data.forEach(function (row) { if (row && row.business_date) dates[row.business_date] = true; });
      }
    } catch (_) {}
    var days = Object.keys(dates).sort();
    var total = 0;
    for (var i = 0; i < days.length; i++) {
      var r = await withTimeout(client.rpc('reset_kiosk_day', { p_date: days[i] }), 9000);
      if (r.error) throw new ApiError(500, r.error.message || '전체 기록을 초기화하지 못했습니다.');
      total += Number(r.data) || 0;
    }
    return { ok: true, count: total };
  }

  // 전체(숨은 이전 날짜 포함) 주문 수 — 전체 비우기 확인 모달용 (베스트 에포트)
  async function countAllOrders() {
    if (S.mode === 'supabase' && S.supa) {
      try {
        var res = await withTimeout(S.supa.from('kiosk_orders').select('id'), 9000);
        if (!res.error && Array.isArray(res.data)) return res.data.length;
      } catch (_) {}
      return ((S.state && S.state.orders) || []).length;
    }
    try { return localRead().orders.length; } catch (_) { return 0; }
  }

  async function supaPutMenu(items) {
    var client = S.supa;
    if (!client) throw new ApiError(0, 'Supabase 연결이 끊어졌습니다.', 'OFFLINE');
    if (!Array.isArray(items) || !items.length) throw new ApiError(400, '메뉴는 최소 1개 이상 있어야 합니다.');
    var seen = {};
    var rows = items.map(function (it, i) {
      var name = cleanText(it.name, 24);
      if (!name) throw new ApiError(400, (i + 1) + '번째 메뉴의 이름이 비어 있습니다.');
      var id = it.id && /^[a-z0-9_-]{1,40}$/i.test(it.id) && !seen[it.id] ? it.id : 'item_' + uid().slice(0, 8);
      while (seen[id]) id = 'item_' + uid().slice(0, 8);
      seen[id] = true;
      var category = it.category === 'snack' ? 'snack' : 'drink';
      return {
        id: id,
        name: name,
        category: category,
        description: cleanText(it.description, 60),
        image_url: sanitizeImageUrl(it.imageUrl),
        badge: TEMPS.indexOf(it.temp) !== -1 ? it.temp : null,
        sold_out: !!it.soldOut,
        stock: clampStock(it.stock),
        sort_order: i + 1,
      };
    });
    var up = await withTimeout(client.from('kiosk_menu').upsert(rows, { onConflict: 'id' }), 9000);
    if (up.error) throw new ApiError(500, up.error.message || '메뉴를 저장하지 못했습니다.');
    var keep = {};
    rows.forEach(function (r) { keep[r.id] = true; });
    var removed = ((S.state && S.state.menu) || []).map(function (m) { return m.id; }).filter(function (id) { return !keep[id]; });
    if (removed.length) {
      var del = await withTimeout(client.from('kiosk_menu').delete().in('id', removed), 9000);
      if (del.error) throw new ApiError(500, del.error.message || '메뉴를 저장하지 못했습니다.');
    }
    return { ok: true };
  }

  async function supaPutSettings(body) {
    var client = S.supa;
    if (!client) throw new ApiError(0, 'Supabase 연결이 끊어졌습니다.', 'OFFLINE');
    var rows = [];
    if (body && body.boothName !== undefined) {
      var bn = cleanText(body.boothName, 24);
      if (!bn) throw new ApiError(400, '부스 이름을 입력해 주세요.');
      rows.push({ key: 'booth_name', value: bn });
    }
    if (body && body.newPin !== undefined && body.newPin !== null && body.newPin !== '') {
      var np = String(body.newPin).trim();
      if (!/^\d{4,8}$/.test(np)) throw new ApiError(400, 'PIN은 숫자 4~8자리로 입력해 주세요.');
      rows.push({ key: 'admin_pin_hash', value: sha256Hex(np) });
    }
    // 호출판 배경음악 — kiosk_settings 의 key/value 행으로 저장 (새 컬럼·SQL 재실행 불필요)
    if (body && body.bgmUrl !== undefined) {
      var bu = String(body.bgmUrl || '').trim().slice(0, 600);
      if (bu) {
        var bp = parseYouTubeUrl(bu);
        if (!bp.kind) throw new ApiError(400, bp.error || '유튜브 링크를 확인해 주세요.');
      }
      rows.push({ key: 'bgm_url', value: bu });
    }
    if (body && body.bgmEnabled !== undefined) {
      rows.push({ key: 'bgm_enabled', value: body.bgmEnabled ? '1' : '0' });
    }
    if (body && body.bgmVolume !== undefined) {
      rows.push({ key: 'bgm_volume', value: String(clampBgmVolume(body.bgmVolume)) });
    }
    if (!rows.length) return { ok: true };
    var up = await withTimeout(client.from('kiosk_settings').upsert(rows, { onConflict: 'key' }), 9000);
    if (up.error) throw new ApiError(500, up.error.message || '설정을 저장하지 못했습니다.');
    return { ok: true };
  }

  function currentPinHash() {
    return (S.state && S.state.adminPinHash) || DEFAULT_PIN_HASH;
  }
  async function verifyPin(pin) {
    if (!pin) return false;
    return sha256Hex(String(pin)) === currentPinHash();
  }

  // ====== Realtime 구독 (Supabase postgres_changes) ======
  function startRealtime() {
    stopRealtime();
    if (S.mode !== 'supabase' || !S.supa) return;
    try {
      var ch = S.supa.channel('kiosk-live-' + Math.random().toString(36).slice(2, 8));
      var onChange = function () { scheduleRealtimeRefresh(); };
      ch.on('postgres_changes', { event: '*', schema: 'public', table: 'kiosk_orders' }, onChange)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'kiosk_menu' }, onChange)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'kiosk_settings' }, onChange)
        .subscribe(function (status) {
          if (status === 'SUBSCRIBED') {
            S.realtimeOk = true;
            if (S.mode === 'supabase' && S.sync === 'reconnecting') { S.sync = 'supabase'; updateSyncPills(); }
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            S.realtimeOk = false;
          }
        });
      S.supaChannel = ch;
    } catch (_) {}
  }
  function stopRealtime() {
    if (S.supaChannel && S.supa) { try { S.supa.removeChannel(S.supaChannel); } catch (_) {} }
    S.supaChannel = null;
    S.realtimeOk = false;
    if (S.realtimeTimer) { clearTimeout(S.realtimeTimer); S.realtimeTimer = null; }
  }
  function scheduleRealtimeRefresh() {
    if (S.realtimeTimer) return;
    S.realtimeTimer = setTimeout(function () { S.realtimeTimer = null; refreshState(false); }, 120);
  }

  // ====== 데이터 계층 (supabase ↔ local) ======
  async function refreshState(full) {
    if (S.mode === 'supabase') {
      if (!S.supa) return false;
      try {
        var view = await fetchSupaView(S.supa);
        if (S.sync !== 'supabase') { S.sync = 'supabase'; updateSyncPills(); }
        var sig = JSON.stringify(view);
        if (sig === S.lastSig) return true;
        S.lastSig = sig;
        applyState(view);
        return true;
      } catch (_) {
        if (S.sync !== 'reconnecting') { S.sync = 'reconnecting'; updateSyncPills(); }
        return false;
      }
    }
    try {
      var lv = localViewState();
      if (S.sync !== 'local') { S.sync = 'local'; updateSyncPills(); }
      if (lv.rev !== S.lastRev) applyState(lv);
      return true;
    } catch (_) {
      return false;
    }
  }

  async function createOrder(payload) {
    if (S.mode === 'supabase') return supaCreateOrder(payload);
    return localCreateOrder(payload);
  }
  async function patchOrderStatus(id, status, opts) {
    if (S.mode === 'supabase') return supaPatchOrder(id, status, opts);
    return localPatchOrder(id, status, opts);
  }
  async function resetTodayOrders() {
    if (S.mode === 'supabase') return supaResetToday();
    return localResetToday();
  }
  async function resetAllOrders() {
    if (S.mode === 'supabase') return supaResetAll();
    return localResetAll();
  }
  async function putMenu(items) {
    if (S.mode === 'supabase') return supaPutMenu(items);
    return localPutMenu(items);
  }
  async function putSettings(body) {
    if (S.mode === 'supabase') return supaPutSettings(body);
    return localPutSettings(body);
  }

  function normalizeState(d) {
    return {
      rev: Number(d.rev) || 0,
      day: d.day || todayKst(),
      boothName: d.boothName || DEFAULT_BOOTH,
      adminPinHash: d.adminPinHash || DEFAULT_PIN_HASH,
      bgmUrl: typeof d.bgmUrl === 'string' ? d.bgmUrl.slice(0, 600) : '',
      bgmEnabled: d.bgmEnabled !== false && d.bgmEnabled !== '0',
      bgmVolume: d.bgmVolume === undefined || d.bgmVolume === null || d.bgmVolume === '' ? BGM_DEFAULT_VOLUME : clampBgmVolume(d.bgmVolume),
      menu: (d.menu || [])
        .map(function (m) {
          var nm = mapMenuRow(m);
          nm.icon = safeIcon({ id: nm.id, icon: m.icon, category: nm.category });
          return nm;
        })
        .sort(function (a, b) { return a.sort - b.sort; }),
      orders: (d.orders || []).map(function (o) { return mapOrderRow(o); }),
    };
  }

  function applyState(data) {
    var prev = S.state;
    S.state = normalizeState(data);
    S.lastRev = S.state.rev;

    // 삭제된 메뉴는 장바구니에서 제거
    var ids = {};
    S.state.menu.forEach(function (m) { ids[m.id] = true; });
    Object.keys(S.cart.items).forEach(function (id) { if (!ids[id]) delete S.cart.items[id]; });

    // PIN 이 다른 태블릿에서 바뀌면 기존 세션 잠금
    var pinHash = S.state.adminPinHash || DEFAULT_PIN_HASH;
    if (S.adminPin && S.adminPin !== pinHash) {
      S.adminPin = '';
      try { sessionStorage.removeItem(ADMIN_PIN_KEY); } catch (_) {}
    }
    if (S.boardPin && S.boardPin !== pinHash && !S.adminPin) {
      S.boardPin = '';
      try { sessionStorage.removeItem(BOARD_PIN_KEY); } catch (_) {}
    }

    if (prev) {
      var prevIds = {};
      prev.orders.forEach(function (o) { prevIds[o.id] = true; });
      var prevCalled = {};
      prev.orders.forEach(function (o) { if (o.status === 'done' || o.status === 'picked_up') prevCalled[o.id] = true; });

      var newOrders = S.state.orders.filter(function (o) { return !prevIds[o.id] && o.status === 'new'; });
      var newlyDone = S.state.orders.filter(function (o) { return o.status === 'done' && !prevCalled[o.id]; });

      // 관리자: 새 주문 도착 → 띵동!
      if (newOrders.length && S.page === 'admin') {
        newOrders.forEach(function (o) {
          S.pulseIds[o.id] = true;
          setTimeout(function () { delete S.pulseIds[o.id]; }, 3200);
        });
        playChime('new');
      }
      // 호출(완료) → 띵동! (관리자 · 호출 현황판 · 손님 완료 화면)
      if (newlyDone.length) {
        if (S.page === 'admin' || S.page === 'board') playChime('done');
        if (S.page === 'sub' && S.subView === 'complete' && newlyDone.some(function (o) { return String(o.id) === String(S.activeOrderId); })) {
          playChime('done');
        }
      }
    }

    if (!S.menuDirty) S.menuDraft = null;
    syncCompleteScreen();
    render();
  }

  // ====== 통계 ======
  function computeStats(state) {
    var today = state.day;
    var todayOrders = state.orders.filter(function (o) { return o.day === today; });
    var active = todayOrders.filter(function (o) { return o.status !== 'cancelled'; });
    var byStatus = { new: 0, making: 0, done: 0, picked_up: 0, cancelled: 0 };
    todayOrders.forEach(function (o) { if (byStatus[o.status] !== undefined) byStatus[o.status]++; });
    var totalQty = 0, totalGuests = 0;
    var itemMap = {};
    active.forEach(function (o) {
      totalQty += o.totalQty;
      totalGuests += clampParty(o.partySize);
      o.items.forEach(function (it) {
        if (!itemMap[it.id]) itemMap[it.id] = { id: it.id, name: it.name, qty: 0 };
        itemMap[it.id].qty += it.qty;
      });
    });
    var perItem = Object.keys(itemMap).map(function (k) { return itemMap[k]; }).sort(function (a, b) {
      return b.qty - a.qty || a.name.localeCompare(b.name, 'ko');
    });
    return { todayOrders: todayOrders, activeCount: active.length, totalQty: totalQty, totalGuests: totalGuests, perItem: perItem, byStatus: byStatus };
  }

  // ====== 사운드 (Web Audio API) — “띵동!” 2음 벨 ======
  var audioCtx = null;
  function getAudio() {
    if (audioCtx) {
      if (audioCtx.state === 'suspended') { try { audioCtx.resume().catch(function () {}); } catch (_) {} }
      return audioCtx;
    }
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();
      if (audioCtx.state === 'suspended') { try { audioCtx.resume().catch(function () {}); } catch (_) {} }
    } catch (_) { return null; }
    return audioCtx;
  }
  function bellPartial(ctx, freq, delay, dur, type, peak) {
    var t0 = ctx.currentTime + delay;
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(peak || 0.18, t0 + 0.014);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }
  function playChime(kind) {
    if (!S.soundOn) return;
    S.chimeCount = (S.chimeCount || 0) + 1;
    S.lastChimeAt = Date.now();
    var ctx = getAudio();
    if (!ctx) return;
    try {
      // “띵!” — 높은 따뜻한 벨 (E5 659Hz + 옥타브/배음)
      bellPartial(ctx, 659.25, 0, 0.55, 'sine', 0.2);
      bellPartial(ctx, 1318.51, 0, 0.34, 'sine', 0.055);
      bellPartial(ctx, 1977.76, 0, 0.2, 'triangle', 0.022);
      // “동!” — 0.18초 뒤 낮은 따뜻한 벨 (C5 523Hz)
      bellPartial(ctx, 523.25, 0.18, 1.0, 'sine', 0.22);
      bellPartial(ctx, 1046.5, 0.18, 0.55, 'sine', 0.065);
      bellPartial(ctx, 1569.76, 0.18, 0.3, 'triangle', 0.028);
    } catch (_) {}
    // 호출판 BGM이 재생 중이면 띵동! 소리에 맞춰 잠시 볼륨을 낮췄다가 복구합니다
    duckBgm();
  }

  // ====== 호출 현황판 BGM — YouTube IFrame Player (유효한 설정이 있을 때만 지연 로드) ======
  var bgm = {
    mounted: false, sig: '', kind: '', listId: '', videoId: '',
    player: null, apiState: 'idle', ready: false,
    state: 'idle', playing: false, volume: BGM_DEFAULT_VOLUME, muted: false,
    userStarted: false, ducked: false, duckTimer: null, blockTimer: null,
    statusOverride: '', errStreak: 0, errTimers: [], lastErrorCode: 0,
  };
  var ytApiCallbacks = null;

  function bgmConfigFromState() {
    var st = S.state || {};
    var parsed = parseYouTubeUrl(st.bgmUrl || '');
    return {
      valid: !!parsed.kind, kind: parsed.kind || '', listId: parsed.listId || '', videoId: parsed.videoId || '',
      enabled: st.bgmEnabled !== false,
      volume: clampBgmVolume(st.bgmVolume),
    };
  }
  function bgmShouldRun() {
    if (!S.state) return false;
    if (S.page !== 'board') return false;
    if (!(S.boardPin || S.adminPin)) return false;
    var cfg = bgmConfigFromState();
    return !!(cfg.enabled && cfg.valid);
  }
  function clearBgmTimers() {
    if (bgm.duckTimer) { clearTimeout(bgm.duckTimer); bgm.duckTimer = null; }
    if (bgm.blockTimer) { clearTimeout(bgm.blockTimer); bgm.blockTimer = null; }
    (bgm.errTimers || []).forEach(function (t) { clearTimeout(t); });
    bgm.errTimers = [];
  }
  function destroyBgmPlayer() {
    clearBgmTimers();
    if (bgm.player) {
      try { bgm.player.destroy(); } catch (_) {}
    }
    bgm.player = null; bgm.ready = false; bgm.playing = false; bgm.state = 'idle';
    bgm.statusOverride = ''; bgm.errStreak = 0; bgm.userStarted = false; bgm.muted = false; bgm.ducked = false;
    bgm.sig = ''; bgm.kind = ''; bgm.listId = ''; bgm.videoId = ''; bgm.lastErrorCode = 0;
  }
  function teardownBgm() {
    destroyBgmPlayer();
    var root = document.getElementById('bgm-root');
    if (root) root.innerHTML = '';
    bgm.mounted = false;
    document.body.classList.remove('bgm-on');
  }
  function syncBgm() {
    if (!bgmShouldRun()) {
      var root = document.getElementById('bgm-root');
      if (bgm.mounted || bgm.player || (root && root.innerHTML) || document.body.classList.contains('bgm-on')) teardownBgm();
      return;
    }
    var cfg = bgmConfigFromState();
    var sig = cfg.kind + '|' + (cfg.listId || '') + '|' + (cfg.videoId || '');
    if (!bgm.mounted || bgm.sig !== sig) { mountBgm(cfg, sig); return; }
    var prevVol = bgm.volume;
    bgm.volume = cfg.volume;
    if (prevVol !== cfg.volume && !bgm.ducked) applyBgmVolume();
    updateBgmUi();
  }
  function bgmDockHtml(cfg) {
    var isList = cfg.kind === 'playlist';
    return (
      '<div class="bgm-dock' + (isList ? '' : ' single') + '" data-bgm-dock data-bgm-state="loading">' +
      '  <div class="bgm-dock-foot">가지러 오세요! · 주문번호를 부르면 카운터에서 받아 가세요 · 모든 메뉴 무료 배부</div>' +
      '  <div class="bgm-dock-main">' +
      '    <div class="bgm-preview"><div id="bgm-player-box" class="bgm-player-box"></div></div>' +
      '    <div class="bgm-panel">' +
      '      <div class="bgm-kicker"><span class="bgm-live-dot"></span>호출판 BGM<span class="bgm-kind" data-bgm-kind>' + (isList ? '플레이리스트' : '단일 영상') + '</span></div>' +
      '      <div class="bgm-status" data-bgm-status>플레이어 준비 중…</div>' +
      '      <div class="bgm-btns">' +
      '        <button type="button" class="bgm-btn ghost bgm-prev" data-action="bgm-prev" aria-label="이전 곡" title="이전 곡">' + UI.prev + '</button>' +
      '        <button type="button" class="bgm-btn play" data-action="bgm-toggle" data-bgm-toggle aria-label="음악 켜기">' + UI.play + '<span>음악 켜기</span></button>' +
      '        <button type="button" class="bgm-btn ghost bgm-next" data-action="bgm-next" aria-label="다음 곡" title="다음 곡">' + UI.next + '</button>' +
      '        <button type="button" class="bgm-btn ghost bgm-mute" data-action="bgm-mute" data-bgm-mute aria-label="음소거" aria-pressed="false" title="음소거">' + UI.soundOn + '</button>' +
      '      </div>' +
      '    </div>' +
      '  </div>' +
      '</div>'
    );
  }
  function mountBgm(cfg, sig) {
    destroyBgmPlayer();
    var root = document.getElementById('bgm-root');
    if (!root) { root = document.createElement('div'); root.id = 'bgm-root'; document.body.appendChild(root); }
    bgm.mounted = true; bgm.sig = sig; bgm.kind = cfg.kind; bgm.listId = cfg.listId; bgm.videoId = cfg.videoId;
    bgm.volume = cfg.volume; bgm.apiState = 'loading'; bgm.state = 'loading'; bgm.statusOverride = '';
    root.innerHTML = bgmDockHtml(cfg);
    document.body.classList.add('bgm-on');
    updateBgmUi();
    ensureYouTubeApi(function (ok) {
      if (!bgm.mounted || bgm.sig !== sig) return;
      if (!ok) {
        bgm.apiState = 'failed'; bgm.state = 'error';
        bgm.statusOverride = '유튜브 플레이어를 불러오지 못했습니다 · 인터넷 연결을 확인해 주세요';
        updateBgmUi();
        return;
      }
      bgm.apiState = 'ready';
      createBgmPlayer(cfg, sig);
    });
  }
  function ensureYouTubeApi(cb) {
    if (window.YT && typeof window.YT.Player === 'function') { cb(true); return; }
    if (ytApiCallbacks) { ytApiCallbacks.push(cb); return; }
    ytApiCallbacks = [cb];
    window.onYouTubeIframeAPIReady = function () { flushYouTubeApi(true); };
    var s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.async = true;
    s.onerror = function () { flushYouTubeApi(false); };
    document.head.appendChild(s);
  }
  function flushYouTubeApi(ok) {
    var list = ytApiCallbacks || [];
    ytApiCallbacks = null;
    list.forEach(function (fn) { try { fn(ok && !!(window.YT && window.YT.Player)); } catch (_) {} });
  }
  function createBgmPlayer(cfg, sig) {
    var box = document.getElementById('bgm-player-box');
    if (!box || !window.YT || typeof window.YT.Player !== 'function') {
      bgm.state = 'error'; bgm.statusOverride = '유튜브 플레이어를 불러오지 못했습니다';
      updateBgmUi();
      return;
    }
    var vars = { autoplay: 0, controls: 0, disablekb: 1, modestbranding: 1, rel: 0, playsinline: 1, iv_load_policy: 3, fs: 0 };
    var opts = {
      height: 112, width: 200, playerVars: vars,
      events: {
        onReady: function (ev) {
          if (bgm.player !== ev.target || bgm.sig !== sig) return;
          bgm.ready = true;
          bgm.state = 'waiting';
          applyBgmVolume();
          updateBgmUi();
          autoPlayBgm();
        },
        onStateChange: function (ev) {
          if (bgm.player !== ev.target || bgm.sig !== sig) return;
          onBgmState(ev.data);
        },
        onError: function (ev) {
          if (bgm.player !== ev.target || bgm.sig !== sig) return;
          handleBgmError(ev.data);
        },
      },
    };
    if (cfg.kind === 'playlist' && cfg.listId) {
      vars.listType = 'playlist';
      vars.list = cfg.listId;
      if (cfg.videoId) opts.videoId = cfg.videoId;
    } else {
      opts.videoId = cfg.videoId;
      vars.loop = 1;
      vars.playlist = cfg.videoId;
    }
    try {
      bgm.player = new window.YT.Player(box, opts);
    } catch (e) {
      bgm.player = null; bgm.state = 'error'; bgm.statusOverride = '유튜브 플레이어를 시작하지 못했습니다';
      updateBgmUi();
    }
  }
  function autoPlayBgm() {
    if (!bgm.player) return;
    try { bgm.player.playVideo(); } catch (_) {}
    if (bgm.blockTimer) clearTimeout(bgm.blockTimer);
    bgm.blockTimer = setTimeout(function () {
      bgm.blockTimer = null;
      if (!bgm.mounted || bgm.playing || bgm.userStarted) return;
      if (bgm.state === 'waiting' || bgm.state === 'loading') {
        bgm.state = 'blocked';
        updateBgmUi();
      }
    }, 900);
  }
  function onBgmState(data) {
    if (data === 1) { // PLAYING
      bgm.playing = true; bgm.state = 'playing'; bgm.userStarted = true; bgm.errStreak = 0;
      bgm.statusOverride = '';
      if (bgm.blockTimer) { clearTimeout(bgm.blockTimer); bgm.blockTimer = null; }
      (bgm.errTimers || []).forEach(function (t) { clearTimeout(t); });
      bgm.errTimers = [];
      applyBgmVolume();
      updateBgmUi();
    } else if (data === 3) { // BUFFERING
      bgm.state = (bgm.playing || bgm.userStarted) ? 'playing' : 'loading';
      updateBgmUi();
    } else if (data === 2) { // PAUSED
      bgm.playing = false; bgm.state = 'paused';
      updateBgmUi();
    } else if (data === 0) { // ENDED
      bgm.playing = false; bgm.state = 'paused';
      if (bgm.kind !== 'playlist') bgm.statusOverride = '재생 종료 · 다시 켜려면 누르세요';
      updateBgmUi();
    } else if (data === 5 || data === -1) {
      if (!bgm.playing && !bgm.userStarted) { bgm.state = 'waiting'; updateBgmUi(); }
    }
  }
  function handleBgmError(code) {
    bgm.lastErrorCode = Number(code) || 0;
    var embedBlocked = code === 101 || code === 150;
    var gone = code === 100;
    var baseMsg = embedBlocked ? '임베드 제한 곡 · 다음 곡으로 이동' : gone ? '삭제되었거나 비공개된 영상입니다' : '재생 오류 · 다음 곡으로 이동';
    if (bgm.kind === 'playlist') {
      bgm.errStreak = (bgm.errStreak || 0) + 1;
      if (bgm.errStreak <= BGM_MAX_AUTO_SKIP) {
        bgm.playing = false; bgm.state = 'error';
        bgm.statusOverride = embedBlocked ? '임베드 제한 곡 · 다음 곡으로 이동' : baseMsg;
        updateBgmUi();
        try { bgm.player.nextVideo(); } catch (_) {}
        var t = setTimeout(function () {
          if (!bgm.mounted) return;
          if (bgm.state === 'error' && !bgm.playing) {
            bgm.statusOverride = '';
            bgm.state = 'waiting';
            updateBgmUi();
          }
        }, 2600);
        bgm.errTimers.push(t);
      } else {
        bgm.playing = false; bgm.state = 'error';
        bgm.statusOverride = '재생 가능한 곡이 없습니다 · 관리자에서 다른 링크를 등록하세요';
        updateBgmUi();
      }
    } else {
      bgm.playing = false; bgm.state = 'error';
      bgm.statusOverride = embedBlocked ? '이 영상은 외부 재생이 제한됩니다 · 다른 영상이나 플레이리스트를 등록하세요'
        : gone ? '삭제되었거나 비공개된 영상입니다' : '재생 오류가 발생했습니다';
      updateBgmUi();
    }
  }
  function toggleBgmPlay() {
    if (!bgm.player || !bgm.ready) return;
    if (bgm.playing) {
      try { bgm.player.pauseVideo(); } catch (_) {}
      bgm.playing = false; bgm.state = 'paused';
      updateBgmUi();
    } else {
      bgm.userStarted = true; bgm.statusOverride = '';
      try { bgm.player.playVideo(); } catch (_) {}
      updateBgmUi();
    }
  }
  function bgmNextTrack() {
    if (!bgm.player || !bgm.ready || bgm.kind !== 'playlist') return;
    bgm.userStarted = true; bgm.statusOverride = ''; bgm.errStreak = 0;
    try { bgm.player.nextVideo(); } catch (_) {}
    updateBgmUi();
  }
  function bgmPrevTrack() {
    if (!bgm.player || !bgm.ready || bgm.kind !== 'playlist') return;
    bgm.userStarted = true; bgm.statusOverride = ''; bgm.errStreak = 0;
    try { bgm.player.previousVideo(); } catch (_) {}
    updateBgmUi();
  }
  function toggleBgmMute() {
    bgm.muted = !bgm.muted;
    if (bgm.player) { try { if (bgm.muted) bgm.player.mute(); else bgm.player.unMute(); } catch (_) {} }
    applyBgmVolume();
    updateBgmUi();
  }
  function applyBgmVolume() {
    if (!bgm.player) return;
    var v = bgm.muted ? 0 : (bgm.ducked ? Math.max(0, Math.round(bgm.volume * BGM_DUCK_RATIO)) : bgm.volume);
    try { bgm.player.setVolume(v); } catch (_) {}
  }
  function duckBgm() {
    if (!bgm.mounted || !bgm.player || !bgm.playing) return;
    bgm.ducked = true;
    applyBgmVolume();
    if (bgm.duckTimer) clearTimeout(bgm.duckTimer);
    bgm.duckTimer = setTimeout(function () {
      bgm.duckTimer = null;
      bgm.ducked = false;
      applyBgmVolume();
    }, BGM_DUCK_MS);
  }
  function bgmStatusText() {
    if (bgm.statusOverride) return bgm.statusOverride;
    if (bgm.state === 'playing') return bgm.kind === 'playlist' ? '재생 중 · 플레이리스트' : '재생 중 · 단일 영상';
    if (bgm.state === 'paused') return '일시정지됨 · 눌러서 다시 켜기';
    if (bgm.state === 'loading') return '플레이어 준비 중…';
    if (bgm.state === 'error') return '재생 오류';
    return '대기 중 · 눌러서 켜기';
  }
  function updateBgmUi() {
    var dock = document.querySelector('[data-bgm-dock]');
    if (!dock) return;
    dock.setAttribute('data-bgm-state', bgm.state || 'idle');
    dock.setAttribute('data-bgm-playing', bgm.playing ? '1' : '0');
    dock.classList.toggle('is-playing', !!bgm.playing);
    dock.classList.toggle('is-muted', !!bgm.muted);
    dock.classList.toggle('is-ducked', !!bgm.ducked);
    var st = dock.querySelector('[data-bgm-status]');
    if (st) st.textContent = bgmStatusText();
    var tgl = dock.querySelector('[data-bgm-toggle]');
    if (tgl) {
      tgl.innerHTML = (bgm.playing ? UI.pause : UI.play) + '<span>' + (bgm.playing ? '일시정지' : '음악 켜기') + '</span>';
      tgl.setAttribute('aria-label', bgm.playing ? '음악 일시정지' : '음악 켜기');
    }
    var mut = dock.querySelector('[data-bgm-mute]');
    if (mut) {
      mut.innerHTML = bgm.muted ? UI.soundOff : UI.soundOn;
      mut.setAttribute('aria-pressed', bgm.muted ? 'true' : 'false');
      mut.setAttribute('aria-label', bgm.muted ? '음소거 해제' : '음소거');
    }
  }

  // ====== 완료 화면 타이머 ======
  function syncCompleteScreen() {
    if (S.page !== 'sub' || S.subView !== 'complete') return;
    var order = S.state && S.state.orders.find(function (o) { return String(o.id) === String(S.activeOrderId); });
    var terminal = !order || ['done', 'picked_up', 'cancelled'].indexOf(order.status) !== -1;
    if (terminal) {
      if (!S.completeDeadline) S.completeDeadline = Date.now() + AUTO_RESET_SEC * 1000;
    } else {
      S.completeDeadline = null;
    }
  }

  function tickClock() {
    // 경과 시간
    var nodes = document.querySelectorAll('[data-elapsed]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var txt = elapsedText(el.getAttribute('data-elapsed'));
      if (el.textContent !== txt) el.textContent = txt;
      var m = parseInt(txt.split(':')[0], 10) || 0;
      el.classList.toggle('warn', m >= 3 && m < 6);
      el.classList.toggle('late', m >= 6);
    }
    // 현황판 시계
    var clock = document.querySelector('[data-board-clock]');
    if (clock) clock.textContent = clockText();
    // 완료 화면 카운트다운
    if (S.page === 'sub' && S.subView === 'complete' && S.completeDeadline) {
      var remMs = S.completeDeadline - Date.now();
      if (remMs <= 0) { goWelcome(); return; }
      var sec = Math.ceil(remMs / 1000);
      var txtEl = document.querySelector('[data-countdown-text]');
      if (txtEl) txtEl.textContent = sec + '초 후 처음 화면으로 돌아갑니다';
      var barEl = document.querySelector('[data-countdown-bar]');
      if (barEl) barEl.style.width = Math.max(0, Math.min(100, (remMs / (AUTO_RESET_SEC * 1000)) * 100)) + '%';
    }
  }

  // ====== 동기화 배지 ======
  function syncInfo() {
    if (S.sync === 'supabase') {
      return { cls: 'cloud', short: 'Supabase 실시간 연동', title: 'Supabase와 실시간으로 동기화 중입니다' };
    }
    if (S.sync === 'reconnecting') {
      return { cls: 'reconnecting', short: '재연결 중…', title: 'Supabase에 다시 연결하는 중입니다' };
    }
    return { cls: 'local', short: '로컬 모드 · Supabase 미연결', title: '이 태블릿에만 저장됩니다 · Supabase를 연결하면 두 태블릿이 실시간 연동됩니다' };
  }
  function syncPill(onLight) {
    var info = syncInfo();
    return '<span class="sync-pill ' + info.cls + (onLight ? ' on-light' : '') + '" data-sync-pill title="' + esc(info.title) + '"><span class="dot"></span><span data-sync-label>' + esc(info.short) + '</span></span>';
  }
  function updateSyncPills() {
    var info = syncInfo();
    var pills = document.querySelectorAll('[data-sync-pill]');
    for (var i = 0; i < pills.length; i++) {
      pills[i].classList.remove('cloud', 'local', 'reconnecting');
      pills[i].classList.add(info.cls);
      pills[i].setAttribute('title', info.title);
      var lbl = pills[i].querySelector('[data-sync-label]');
      if (lbl) lbl.textContent = info.short;
    }
  }

  // ====== 렌더: 서브 태블릿 ======
  function viewWelcome() {
    var st = S.state;
    return (
      '<div class="view-welcome" data-view="welcome">' +
      '  <header class="welcome-top">' +
      '    <div class="brand"><span class="brand-mark">' + UI.logo + '</span><span class="brand-name">' + esc(st.boothName) + '</span></div>' +
      '    <div class="welcome-top-right">' + syncPill(false) +
      '      <button class="admin-gear" data-action="go-admin" aria-label="관리자" title="관리자">' + UI.gear + '</button>' +
      '    </div>' +
      '  </header>' +
      '  <main class="welcome-main">' +
      '    <div class="welcome-eyebrow">FESTIVAL BOOTH · FREE</div>' +
      '    <h1 class="welcome-title">' + esc(st.boothName) + ' <span>키오스크</span></h1>' +
      '    <p class="welcome-sub">주문번호를 받아 <b>카운터에서 불러드려요</b> · 모든 메뉴 <b>무료</b></p>' +
      '    <div class="welcome-divider"></div>' +
      '    <div class="cta-single">' +
      '      <button class="cta-card cta-primary cta-dine" data-action="start-order">' +
      '        <span class="cta-icon">' + UI.dine + '</span>' +
      '        <span class="cta-text"><span class="cta-en">DINE-IN · ORDER START</span><span class="cta-title">먹고가기</span><span class="cta-desc">주문 시작하기</span></span>' +
      '        <span class="cta-arrow">' + UI.arrowRight + '</span>' +
      '      </button>' +
      '    </div>' +
      '    <div class="welcome-foot">' + UI.gift + ' 무료 배부 · 주문번호 순서대로 준비합니다</div>' +
      '  </main>' +
      '</div>'
    );
  }

  function viewPartySize() {
    var st = S.state;
    var n = clampParty(S.cart.partySize);
    var editing = S.partyFrom === 'order';
    var opts = PARTY_PRESETS.map(function (p) {
      return (
        '<button class="party-opt' + (n === p ? ' active' : '') + '" data-action="set-party" data-party="' + p + '" aria-pressed="' + (n === p ? 'true' : 'false') + '">' +
        '  <span class="party-num">' + p + '</span><span class="party-unit">명</span>' +
        '</button>'
      );
    }).join('');
    return (
      '<div class="view-party" data-view="party">' +
      '  <header class="welcome-top">' +
      '    <div class="brand"><span class="brand-mark">' + UI.logo + '</span><span class="brand-name">' + esc(st.boothName) + '</span></div>' +
      '    <div class="welcome-top-right">' + syncPill(false) + '</div>' +
      '  </header>' +
      '  <main class="party-main">' +
      '    <div class="welcome-eyebrow">DINE-IN · PARTY SIZE</div>' +
      '    <h1 class="party-title">몇 분이서 오셨나요?</h1>' +
      '    <p class="party-sub">인원수에 맞춰 <b>컵과 자리</b>를 준비해 드려요 · 모든 메뉴 <b>무료</b></p>' +
      '    <div class="party-grid" role="group" aria-label="인원수 선택">' + opts + '</div>' +
      '    <div class="party-stepper">' +
      '      <button class="party-step-btn" data-action="party-dec" aria-label="한 명 줄이기"' + (n <= 1 ? ' disabled' : '') + '>' + UI.minus + '</button>' +
      '      <div class="party-value" data-party-value><b>' + n + '</b><span>명</span></div>' +
      '      <button class="party-step-btn" data-action="party-inc" aria-label="한 명 늘리기"' + (n >= MAX_PARTY ? ' disabled' : '') + '>' + UI.plus + '</button>' +
      '      <span class="party-step-hint">7명 이상은 − / + 로 조절 · 최대 ' + MAX_PARTY + '명</span>' +
      '    </div>' +
      '    <button class="party-confirm" data-action="confirm-party"><span data-party-confirm-label>' + n + '명으로 ' + (editing ? '주문 계속하기' : '주문 시작하기') + '</span>' + UI.arrowRight + '</button>' +
      '    <button class="party-back" data-action="party-back">' + UI.back + (editing ? '주문 화면으로 돌아가기' : '처음으로 돌아가기') + '</button>' +
      '  </main>' +
      '</div>'
    );
  }

  function menuCard(m) {
    var qty = S.cart.items[m.id] || 0;
    var out = isUnavailable(m);
    var hot = m.temp === 'HOT';
    var img = menuImageSrc(m);
    var stockTag = '';
    if (m.stock !== null && !out) {
      stockTag = '<span class="menu-stock' + (m.stock <= 3 ? ' low' : '') + '">남은 ' + m.stock + '개</span>';
    }
    var art = img
      ? '<img class="menu-photo" src="' + esc(img) + '" alt="' + esc(m.name) + '" loading="lazy" decoding="async">'
      : iconSvg(m.icon);
    return (
      '<button class="menu-card' + (qty > 0 ? ' in-cart' : '') + (out ? ' soldout' : '') + '" data-action="add-item" data-id="' + esc(m.id) + '"' + (out ? ' aria-disabled="true"' : '') + '>' +
      '  <div class="menu-art art-' + esc(safeIcon(m)) + (img ? ' has-photo' : '') + '">' + art + '</div>' +
      '  <div class="menu-info">' +
      '    <div class="menu-row"><span class="menu-name">' + esc(m.name) + '</span><span class="badge badge-free">무료<i>FREE</i></span></div>' +
      '    <div class="menu-meta">' + (m.temp ? '<span class="badge badge-temp' + (hot ? ' hot' : '') + '">' + esc(m.temp) + '</span>' : '') + stockTag + '</div>' +
      '  </div>' +
      (qty > 0 && !out ? '<span class="menu-qty">' + qty + '</span>' : '') +
      (out ? '<div class="soldout-overlay"><b>품절</b></div>' : '') +
      '</button>'
    );
  }

  function cartPanel() {
    var st = S.state;
    var party = clampParty(S.cart.partySize);
    var menuById = {};
    st.menu.forEach(function (m) { menuById[m.id] = m; });
    var entries = Object.keys(S.cart.items)
      .filter(function (id) { return S.cart.items[id] > 0; })
      .map(function (id) { return [id, S.cart.items[id]]; });
    var totalQty = entries.reduce(function (a, e) { return a + e[1]; }, 0);
    var hasBlocked = false;
    var rows = entries.map(function (e) {
      var id = e[0], qty = e[1];
      var m = menuById[id];
      if (!m) { hasBlocked = true; return ''; }
      var out = isUnavailable(m);
      var over = !out && m.stock !== null && qty > m.stock;
      var blocked = out || over;
      if (blocked) hasBlocked = true;
      var sub = blocked ? (out ? '품절된 메뉴 · 삭제해 주세요' : '재고 부족 · 남은 ' + m.stock + '개') : '무료';
      return (
        '<div class="cart-row' + (blocked ? ' blocked' : '') + '" data-cart-row="' + esc(id) + '">' +
        '  <div class="cart-row-name"><b>' + esc(m.name) + '</b><span>' + esc(sub) + '</span></div>' +
        '  <div class="stepper">' +
        '    <button class="step-btn" data-action="dec-item" data-id="' + esc(id) + '" aria-label="' + esc(m.name) + ' 빼기">' + UI.minus + '</button>' +
        '    <span class="step-qty">' + qty + '</span>' +
        '    <button class="step-btn plus" data-action="inc-item" data-id="' + esc(id) + '" aria-label="' + esc(m.name) + ' 추가">' + UI.plus + '</button>' +
        '  </div>' +
        '  <button class="cart-row-del" data-action="remove-item" data-id="' + esc(id) + '" aria-label="' + esc(m.name) + ' 삭제">' + UI.x + '</button>' +
        '</div>'
      );
    }).join('');

    var listHtml = entries.length
      ? rows
      : '<div class="cart-empty"><span class="ico">' + UI.dine + '</span><span>왼쪽 메뉴를 눌러<br>주문 내역을 담아 주세요</span></div>';

    return (
      '<aside class="cart-panel">' +
      '  <div class="cart-head">' +
      '    <div class="cart-title">주문 내역<span class="cart-en">ORDER</span> <span class="cart-count-pill" data-cart-count>' + totalQty + '</span></div>' +
      '    <button class="cart-clear" data-action="clear-cart"' + (entries.length ? '' : ' disabled') + '>비우기</button>' +
      '  </div>' +
      '  <div class="cart-type-line"><span class="badge badge-type type-dine_in" data-cart-party>먹고가기 · ' + party + '명</span><button class="cart-party-edit" data-action="edit-party">인원 변경</button></div>' +
      '  <div class="cart-list" data-scroll="cart">' + listHtml + '</div>' +
      (totalQty > 0
        ? '<div class="cart-name-block' + (S.nameError ? ' invalid' : '') + '" data-name-block>' +
          '  <div class="cart-name-head"><label class="cart-name-label" for="cart-name-input">주문자 이름 <em>*</em></label><span class="cart-name-help">필수 입력 · 번호와 함께 불러드려요</span></div>' +
          '  <input class="cart-name-input" id="cart-name-input" type="text" data-input="cart-name" data-focus-key="cart-name" maxlength="20" placeholder="이름을 입력해 주세요" value="' + esc(S.cart.customerName) + '" autocomplete="off" autocapitalize="words" enterkeyhint="done" aria-required="true" aria-invalid="' + (S.nameError ? 'true' : 'false') + '">' +
          '  <div class="cart-name-error" data-name-error role="alert">' + UI.alert + '<span>이름을 입력해 주세요!</span></div>' +
          '</div>'
        : '') +
      '  <div class="cart-summary"><span class="lbl">총 수량</span><span class="cart-total-qty" data-cart-total>' + totalQty + '<small>개</small></span></div>' +
      '  <button class="cart-submit" data-action="submit-order"' + (!entries.length || hasBlocked || S.busy ? ' disabled' : '') + '><span class="cart-submit-label">' + (S.busy ? '접수 중…' : '주문 접수하기') + '</span>' + UI.arrowRight + '</button>' +
      '  <div class="cart-hint">' + (hasBlocked ? '품절·재고 부족 메뉴를 빼야 접수할 수 있어요' : '무료 배부 · 접수 후 주문번호가 발급됩니다') + '</div>' +
      '</aside>'
    );
  }

  function viewOrder() {
    var st = S.state;
    var menu = st.menu;
    var party = clampParty(S.cart.partySize);
    var cats = [
      { id: 'all', label: '전체', count: menu.length },
      { id: 'drink', label: '음료', count: menu.filter(function (m) { return m.category === 'drink'; }).length },
      { id: 'snack', label: '스낵', count: menu.filter(function (m) { return m.category === 'snack'; }).length },
    ];
    var shown = S.cat === 'all' ? menu : menu.filter(function (m) { return m.category === S.cat; });
    var cards = shown.length
      ? shown.map(menuCard).join('')
      : '<div class="menu-empty">' + UI.cup + '이 카테고리에 메뉴가 없습니다</div>';

    return (
      '<div class="view-order">' +
      '  <div class="order-left">' +
      '    <header class="order-head">' +
      '      <button class="back-btn" data-action="go-welcome" aria-label="처음으로">' + UI.back + '</button>' +
      '      <div class="order-booth">' + esc(st.boothName) + '</div>' +
      '      <button class="party-chip" data-action="edit-party" title="인원수 변경" aria-label="먹고가기 ' + party + '명 · 인원수 변경">' +
      UI.user + '<span class="party-chip-dine">먹고가기</span><span class="party-chip-sep">·</span><b data-order-party>' + party + '명</b><span class="party-chip-edit">변경</span>' + UI.edit +
      '      </button>' +
      '      <div class="order-head-spacer"></div>' +
      syncPill(true) +
      '    </header>' +
      '    <nav class="cat-tabs" aria-label="메뉴 카테고리">' +
      cats.map(function (c) {
        return '<button class="cat-tab' + (S.cat === c.id ? ' active' : '') + '" data-action="set-cat" data-cat="' + c.id + '">' + c.label + ' <em>' + c.count + '</em></button>';
      }).join('') +
      '    </nav>' +
      '    <section class="menu-grid" data-scroll="menu-grid">' + cards + '</section>' +
      '  </div>' +
      cartPanel() +
      '</div>'
    );
  }

  function completeStatusInfo(status) {
    if (status === 'making') return { cls: 'making', label: '제조중 · 맛있게 준비하고 있어요', msg: '무료 배부 · <b>카운터에서 주문번호를 불러드립니다</b>' };
    if (status === 'done') return { cls: 'done', label: '완료! 카운터로 오세요', msg: '무료 배부 · <b>주문번호와 이름을 확인하고 카운터로 와 주세요</b>' };
    if (status === 'picked_up') return { cls: 'picked', label: '수령 완료 · 맛있게 드세요!', msg: '무료 배부 · <b>주문이 완료되었습니다</b>' };
    if (status === 'cancelled') return { cls: 'cancelled', label: '주문 취소 · 카운터에 문의해 주세요', msg: '무료 배부 · <b>주문이 취소되었습니다</b>' };
    if (status === 'missing') return { cls: 'cancelled', label: '주문을 찾을 수 없습니다', msg: '카운터에 문의해 주세요' };
    return { cls: 'new', label: '대기중 · 잠시만 기다려 주세요', msg: '무료 배부 · <b>카운터에서 주문번호를 불러드립니다</b>' };
  }

  function countdownHtml() {
    if (!S.completeDeadline) {
      return '<span>제조가 끝나면 완료 안내가 표시돼요</span>';
    }
    var remMs = Math.max(0, S.completeDeadline - Date.now());
    var sec = Math.ceil(remMs / 1000);
    var pct = Math.max(0, Math.min(100, (remMs / (AUTO_RESET_SEC * 1000)) * 100));
    return '<span data-countdown-text>' + sec + '초 후 처음 화면으로 돌아갑니다</span><span class="countdown-bar"><i data-countdown-bar style="width:' + pct + '%"></i></span>';
  }

  function viewComplete() {
    var st = S.state;
    var order = st.orders.find(function (o) { return String(o.id) === String(S.activeOrderId); });
    var status = order ? order.status : 'missing';
    var info = completeStatusInfo(status);
    var noHtml = order ? '<span class="hash">#</span>' + pad3(order.orderNo) : '#---';
    var party = order ? clampParty(order.partySize) : 1;
    var name = order ? cleanName(order.customerName) : '';
    var chips = '';
    if (order) {
      chips += order.items.map(function (it) {
        return '<span class="complete-chip">' + esc(it.name) + ' <b>×' + it.qty + '</b></span>';
      }).join('');
      chips += '<span class="complete-chip total">총 <b>' + order.totalQty + '개</b></span>';
    }
    var meta = order
      ? '<div class="complete-meta" data-complete-meta>' + (name ? '<b>' + esc(name) + '</b><i>·</i>' : '') + '<span>먹고가기</span><i>·</i><b>' + party + '명</b></div>'
      : '';
    var typeBadge = order ? '<span class="badge badge-type type-dine_in" data-complete-party>먹고가기 · ' + party + '명</span>' : '';

    return (
      '<div class="view-complete">' +
      '  <header class="complete-top">' +
      '    <div class="brand"><span class="brand-mark">' + UI.logo + '</span><span class="brand-name">' + esc(st.boothName) + '</span></div>' +
      '    <div class="complete-top-right">' + typeBadge + syncPill(false) + '</div>' +
      '  </header>' +
      '  <main class="complete-main">' +
      '    <div class="complete-label">주문번호</div>' +
      '    <div class="complete-number" data-order-no>' + noHtml + '</div>' +
      '    <div class="complete-status st-' + info.cls + '" data-order-status><span class="dot"></span>' + info.label + '</div>' +
      meta +
      '    <div class="complete-msg">' + info.msg + '</div>' +
      '    <div class="complete-items">' + chips + '</div>' +
      '  </main>' +
      '  <div class="complete-foot">' +
      '    <div class="countdown-box" data-countdown-wrap>' + countdownHtml() + '</div>' +
      '    <button class="btn-white" data-action="go-welcome">' + UI.refresh + '처음으로 돌아가기</button>' +
      '  </div>' +
      '</div>'
    );
  }

  // ====== 렌더: PIN 잠금 ======
  function viewPin(target) {
    var isBoard = target === 'board';
    var len = S.pin.input.length;
    var slots = Math.max(4, len);
    var dots = '';
    for (var i = 0; i < slots; i++) dots += '<span class="pin-dot' + (i < len ? '' : ' empty') + '"></span>';
    dots += '<span class="pin-caret"></span>';

    var keys = '';
    for (var n = 1; n <= 9; n++) keys += '<button class="pin-key" data-action="pin-key" data-key="' + n + '">' + n + '</button>';
    keys += '<button class="pin-key fn" data-action="pin-del" aria-label="지우기">' + UI.backspace + '</button>';
    keys += '<button class="pin-key" data-action="pin-key" data-key="0">0</button>';
    keys += '<button class="pin-key ok" data-action="pin-ok" aria-label="확인">' + UI.check + '</button>';

    return (
      '<div class="view-pin">' +
      '  <div class="pin-card' + (S.pin.shake ? ' shake' : '') + '">' +
      '    <div class="pin-lock">' + (isBoard ? UI.board : UI.lock) + '</div>' +
      '    <div class="pin-title">' + (isBoard ? '호출 현황판' : '관리자 모드') + '</div>' +
      '    <div class="pin-sub">' + (isBoard ? '스태프 PIN을 입력하면 현황판이 열립니다' : '스태프 PIN을 입력하세요') + '</div>' +
      '    <div class="pin-display" data-pin-display aria-label="입력한 PIN 자리수">' + dots + '</div>' +
      '    <div class="pin-error" data-pin-error>' + esc(S.pin.error) + '</div>' +
      '    <div class="pin-pad">' + keys + '</div>' +
      '    <button class="pin-back" data-action="pin-back">주문 화면으로 돌아가기</button>' +
      '  </div>' +
      '</div>'
    );
  }

  // ====== 렌더: 관리자 ======
  function kpiCard(cls, label, value, unit) {
    var hasVal = value > 0 && ['k-new', 'k-making', 'k-done'].indexOf(cls) !== -1;
    return (
      '<div class="kpi ' + cls + (hasVal ? ' has-value' : '') + '">' +
      '  <span class="k-lbl"><i></i>' + esc(label) + '</span>' +
      '  <span class="k-val">' + value + (unit ? '<small>' + esc(unit) + '</small>' : '') + '</span>' +
      '</div>'
    );
  }

  function kcard(o) {
    var min = Math.floor(Math.max(0, Date.now() - new Date(o.createdAt).getTime()) / 60000);
    var cls = min >= 6 ? 'late' : min >= 3 ? 'warn' : '';
    var party = clampParty(o.partySize);
    var name = cleanName(o.customerName);
    var items = o.items.map(function (it) {
      return '<div class="kcard-item"><span>' + esc(it.name) + '</span><b>×' + it.qty + '</b></div>';
    }).join('');
    var nameHtml = name ? '<div class="kcard-name" data-kcard-name>' + UI.user + '<span>' + esc(name) + '</span></div>' : '';
    var actions = '';
    if (o.status === 'new') {
      actions =
        '<button class="kbtn kbtn-start grow" data-action="order-status" data-id="' + esc(o.id) + '" data-status="making">' + UI.play + '제조 시작</button>' +
        '<button class="kbtn kbtn-cancel sm" data-action="order-cancel" data-id="' + esc(o.id) + '">취소</button>';
    } else if (o.status === 'making') {
      actions =
        '<button class="kbtn kbtn-done grow" data-action="order-status" data-id="' + esc(o.id) + '" data-status="done">' + UI.bell + '완료 · 호출</button>' +
        '<button class="kbtn kbtn-undo sm" data-action="order-status" data-id="' + esc(o.id) + '" data-status="new" aria-label="대기로 되돌리기" title="대기로 되돌리기">← 대기로</button>' +
        '<button class="kbtn kbtn-cancel sm" data-action="order-cancel" data-id="' + esc(o.id) + '">취소</button>';
    } else if (o.status === 'done') {
      actions =
        '<button class="kbtn kbtn-pickup" data-action="order-status" data-id="' + esc(o.id) + '" data-status="picked_up">' + UI.check + '수령 완료</button>' +
        '<button class="kbtn kbtn-call" data-action="recall-order" data-id="' + esc(o.id) + '">' + UI.bell + '재호출</button>' +
        '<button class="kbtn kbtn-undo" data-action="order-status" data-id="' + esc(o.id) + '" data-status="making" aria-label="제조중으로 되돌리기" title="제조중으로 되돌리기">← 제조중으로</button>' +
        '<button class="kbtn kbtn-cancel" data-action="order-cancel" data-id="' + esc(o.id) + '">취소</button>';
    }
    var oldDay = o.day !== S.state.day ? ' · ' + esc(o.day.slice(5)) + ' 주문' : '';
    return (
      '<article class="kcard no-' + o.status + (S.pulseIds[o.id] ? ' pulse' : '') + '" data-order-id="' + esc(o.id) + '">' +
      '  <div class="kcard-top"><span class="kcard-no">#' + pad3(o.orderNo) + '</span><span class="kcard-party" data-kcard-party>' + party + '명</span><span class="kcard-elapsed ' + cls + '" data-elapsed="' + esc(o.createdAt) + '">' + elapsedText(o.createdAt) + '</span></div>' +
      nameHtml +
      '  <div class="kcard-items">' + items + '</div>' +
      '  <div class="kcard-qty">총 ' + o.totalQty + '개' + oldDay + '</div>' +
      '  <div class="kcard-actions">' + actions + '</div>' +
      '</article>'
    );
  }

  function kcol(type, label, en, orders, emptyText, footText) {
    var body = orders.length
      ? orders.map(kcard).join('')
      : '<div class="kcol-empty">' + UI.inbox + '<span>' + esc(emptyText) + '</span></div>';
    return (
      '<section class="kcol kcol-' + type + '">' +
      '  <div class="kcol-head"><span class="kcol-dot"></span><span class="kcol-title">' + label + '</span><span class="kcol-en">' + en + '</span><span class="kcol-count">' + orders.length + '</span></div>' +
      '  <div class="kcol-body" data-scroll="kcol-' + type + '">' + body + '</div>' +
      (footText ? '<div class="kcol-foot"><span>' + esc(footText) + '</span></div>' : '') +
      '</section>'
    );
  }

  function recentRow(o) {
    var nm = cleanName(o.customerName);
    var summary = (o.items || []).map(function (it) { return it.name + ' ×' + it.qty; }).join(' · ');
    var when = o.updatedAt ? kstDateTime(o.updatedAt).slice(11, 16) : '';
    return (
      '<div class="recent-row" data-recent-order="' + esc(o.id) + '">' +
      '  <span class="rr-no">#' + pad3(o.orderNo) + '</span>' +
      '  <span class="rr-name">' + esc(nm || '이름 없음') + '</span>' +
      '  <span class="rr-items">' + esc(summary) + '</span>' +
      '  <span class="rr-meta">' + clampParty(o.partySize) + '명' + (when ? ' · ' + esc(when) : '') + '</span>' +
      '  <button class="rp-undo" data-action="restore-order" data-id="' + esc(o.id) + '">' + UI.undo + '되돌리기</button>' +
      '</div>'
    );
  }

  function recentPanelHtml(group, title, orders) {
    var rows = orders.length
      ? orders.map(recentRow).join('')
      : '<div class="rp-empty">' + title + ' 내역이 없습니다</div>';
    return (
      '<div class="recent-panel" data-recent-panel="' + group + '">' +
      '  <div class="rp-head"><b>' + title + ' <i>' + orders.length + '</i>건</b><span>되돌리기를 누르면 칸반으로 복구됩니다</span></div>' +
      '  <div class="rp-list" data-scroll="recent-' + group + '">' + rows + '</div>' +
      '</div>'
    );
  }

  function recentDockHtml(picked, cancelled) {
    var openP = !!S.recentOpen.picked, openC = !!S.recentOpen.cancelled;
    var panels = '';
    if (openP || openC) {
      panels =
        '<div class="recent-panels">' +
        (openP ? recentPanelHtml('picked', '수령 완료', picked) : '') +
        (openC ? recentPanelHtml('cancelled', '취소', cancelled) : '') +
        '</div>';
    }
    return (
      '<div class="recent-dock" data-recent-bar>' +
      '  <div class="recent-strip">' +
      '    <span class="recent-lead">' + UI.undo + '최근 수령·취소 내역 <em>되돌리기</em></span>' +
      '    <button class="recent-chip' + (openP ? ' open' : '') + '" data-action="toggle-recent" data-group="picked" aria-expanded="' + (openP ? 'true' : 'false') + '">수령 완료 <b>' + picked.length + '</b>건</button>' +
      '    <span class="recent-sep">·</span>' +
      '    <button class="recent-chip' + (openC ? ' open' : '') + '" data-action="toggle-recent" data-group="cancelled" aria-expanded="' + (openC ? 'true' : 'false') + '">취소 <b>' + cancelled.length + '</b>건</button>' +
      '    <span class="recent-note">펼쳐서 잘못 누른 주문을 되돌릴 수 있어요</span>' +
      '  </div>' +
      panels +
      '</div>'
    );
  }

  function adminOrdersTab(stats) {
    var st = S.state;
    var today = st.day;
    var colNew = st.orders.filter(function (o) { return o.status === 'new'; }).sort(function (a, b) { return a.orderNo - b.orderNo; });
    var colMaking = st.orders.filter(function (o) { return o.status === 'making'; }).sort(function (a, b) { return a.orderNo - b.orderNo; });
    var colDone = st.orders.filter(function (o) { return o.status === 'done'; }).sort(function (a, b) { return a.orderNo - b.orderNo; });
    var picked = st.orders.filter(function (o) { return o.day === today && o.status === 'picked_up'; }).sort(function (a, b) { return b.orderNo - a.orderNo; });
    var cancelled = st.orders.filter(function (o) { return o.day === today && o.status === 'cancelled'; }).sort(function (a, b) { return b.orderNo - a.orderNo; });
    return (
      '<div class="orders-wrap">' +
      '  <div class="kanban">' +
      kcol('new', '대기', 'NEW', colNew, '새 주문을 기다리는 중입니다', '') +
      kcol('making', '제조중', 'MAKING', colMaking, '제조 중인 주문이 없습니다', '') +
      kcol('done', '완료', 'DONE', colDone, '호출 중인 주문이 없습니다', '오늘 수령 완료 ' + stats.byStatus.picked_up + '건 · 취소 ' + stats.byStatus.cancelled + '건') +
      '  </div>' +
      recentDockHtml(picked, cancelled) +
      '</div>'
    );
  }

  function ensureDraft() {
    if (!S.menuDraft) {
      S.menuDraft = S.state.menu.map(function (m) { return Object.assign({ _key: m.id }, m); });
    }
    return S.menuDraft;
  }
  function draftFind(key) {
    var draft = ensureDraft();
    for (var i = 0; i < draft.length; i++) if (draft[i]._key === key) return draft[i];
    return null;
  }
  function itemSig(m) {
    return JSON.stringify({
      n: String(m.name || '').trim(), c: m.category, i: safeIcon(m), t: m.temp || null,
      s: m.soldOut ? 1 : 0, k: m.stock === '' || m.stock === null || m.stock === undefined ? null : Number(m.stock),
      u: m.imageUrl || '',
    });
  }
  function draftDiffCount() {
    var draft = S.menuDraft || [];
    var orig = S.state.menu;
    var origMap = {};
    orig.forEach(function (m) { origMap[m.id] = m; });
    var seen = {};
    var count = 0;
    draft.forEach(function (d) {
      if (!d.id || !origMap[d.id] || String(d.id).startsWith('new_')) { count++; return; }
      seen[d.id] = true;
      if (itemSig(d) !== itemSig(origMap[d.id])) count++;
    });
    orig.forEach(function (o) { if (!seen[o.id]) count++; });
    return count;
  }

  function tempOptions(sel) {
    var opts = [
      { v: '', l: '배지 없음' },
      { v: 'ICE', l: 'ICE' },
      { v: 'HOT', l: 'HOT' },
      { v: 'ICE · HOT', l: 'ICE · HOT' },
    ];
    return opts.map(function (o) {
      return '<option value="' + esc(o.v) + '"' + ((sel || '') === o.v ? ' selected' : '') + '>' + o.l + '</option>';
    }).join('');
  }

  function menuRow(m) {
    var key = m._key;
    var icon = safeIcon(m);
    var sold = isUnavailable(m);
    var img = menuImageSrc(m);
    return (
      '<div class="ma-row' + (sold ? ' sold' : '') + '" data-menu-row="' + esc(key) + '">' +
      '  <div class="ma-art art-' + icon + '">' + (img ? '<img class="ma-photo" src="' + esc(img) + '" alt="">' : iconSvg(m.icon)) + '</div>' +
      '  <input class="input name" data-input="menu-name" data-key="' + esc(key) + '" data-focus-key="menu-name:' + esc(key) + '" maxlength="24" value="' + esc(m.name) + '" autocomplete="off" aria-label="메뉴 이름">' +
      '  <select class="select" data-input="menu-category" data-key="' + esc(key) + '" aria-label="카테고리">' +
      '    <option value="drink"' + (m.category === 'drink' ? ' selected' : '') + '>음료</option>' +
      '    <option value="snack"' + (m.category === 'snack' ? ' selected' : '') + '>스낵</option>' +
      '  </select>' +
      '  <select class="select" data-input="menu-temp" data-key="' + esc(key) + '" aria-label="온도 배지">' + tempOptions(m.temp) + '</select>' +
      '  <input class="input stock" data-input="menu-stock" data-key="' + esc(key) + '" data-focus-key="menu-stock:' + esc(key) + '" inputmode="numeric" maxlength="4" placeholder="무제한" value="' + (m.stock === null || m.stock === undefined ? '' : m.stock) + '" aria-label="남은 수량">' +
      '  <button class="soldout-toggle' + (m.soldOut ? ' on' : '') + '" data-action="toggle-soldout" data-key="' + esc(key) + '" aria-pressed="' + (m.soldOut ? 'true' : 'false') + '"><span class="knob"></span>' + (m.soldOut ? '품절' : '판매중') + '</button>' +
      '  <button class="ma-del" data-action="menu-delete" data-key="' + esc(key) + '" aria-label="' + esc(m.name) + ' 삭제">' + UI.trash + '</button>' +
      '</div>'
    );
  }

  function saveBarHtml(count) {
    return (
      '<div class="save-bar" data-save-bar>' +
      '  <span class="sb-text">저장하지 않은 변경사항 <b>' + count + '</b>개</span>' +
      '  <button class="btn btn-revert" data-action="menu-revert">되돌리기</button>' +
      '  <button class="btn btn-save" data-action="menu-save">' + UI.check + ' 변경사항 저장</button>' +
      '</div>'
    );
  }

  function adminMenuTab() {
    var draft = ensureDraft();
    var rows = draft.map(menuRow).join('');
    var iconOpts = ICON_KEYS.map(function (k) {
      return '<button type="button" class="icon-opt art-' + k + (S.addDraft.icon === k ? ' sel' : '') + '" data-action="pick-icon" data-icon="' + k + '" aria-label="' + esc(ICONS[k].label) + ' 아이콘" title="' + esc(ICONS[k].label) + '">' + ICONS[k].svg + '</button>';
    }).join('');
    return (
      '<div class="menu-admin' + (S.menuDirty ? ' has-save' : '') + '">' +
      '  <div class="ma-head"><span class="ma-title">메뉴 관리</span><span class="ma-hint">품절 토글은 누르는 즉시 저장 · 이름·재고·추가는 아래 저장 버튼</span></div>' +
      '  <div class="ma-cols"><span>미리보기</span><span>메뉴 이름</span><span>카테고리</span><span>온도 배지</span><span>남은 수량(재고)</span><span>품절 상태</span><span></span></div>' +
      '  <div class="ma-list" data-scroll="menu-list">' + rows + '</div>' +
      '  <div class="ma-add">' +
      '    <div class="ma-add-fields">' +
      '      <input class="input" id="add-name" data-input="add-name" data-focus-key="add-name" maxlength="24" placeholder="새 메뉴 이름 (예: 솜사탕)" value="' + esc(S.addDraft.name) + '" autocomplete="off">' +
      '      <select class="select" data-input="add-category" data-focus-key="add-category" aria-label="새 메뉴 카테고리">' +
      '        <option value="drink"' + (S.addDraft.category === 'drink' ? ' selected' : '') + '>음료</option>' +
      '        <option value="snack"' + (S.addDraft.category === 'snack' ? ' selected' : '') + '>스낵</option>' +
      '      </select>' +
      '      <select class="select" data-input="add-temp" data-focus-key="add-temp" aria-label="새 메뉴 온도 배지">' + tempOptions(S.addDraft.temp) + '</select>' +
      '      <input class="input stock" data-input="add-stock" data-focus-key="add-stock" inputmode="numeric" maxlength="4" placeholder="무제한" value="' + esc(S.addDraft.stock) + '" autocomplete="off" aria-label="새 메뉴 남은 수량 (빈칸이면 무제한)">' +
      '      <button class="btn btn-charcoal" data-action="menu-add">' + UI.plus + ' 메뉴 추가</button>' +
      '    </div>' +
      '    <div class="ma-icon-strip"><span class="ma-icon-label">아이콘</span>' + iconOpts + '</div>' +
      '  </div>' +
      (S.menuDirty ? saveBarHtml(draftDiffCount()) : '') +
      '</div>'
    );
  }

  function bgmBadgeInfo(rawUrl) {
    var url = String(rawUrl || '').trim();
    if (!url) return { cls: 'empty', text: '링크 없음' };
    var p = parseYouTubeUrl(url);
    if (p.kind === 'playlist') return { cls: 'ok', text: '플레이리스트 인식됨' };
    if (p.kind === 'video') return { cls: 'ok', text: '단일 영상 인식됨' };
    return { cls: 'bad', text: p.error || '유튜브 링크를 확인해 주세요' };
  }
  function updateBgmBadge() {
    var inp = document.querySelector('[data-input="bgm-url"]');
    if (!inp) return;
    var info = bgmBadgeInfo(inp.value);
    var el = document.querySelector('[data-bgm-badge]');
    if (el) {
      el.className = 'bgm-badge ' + info.cls;
      el.textContent = info.text;
    }
  }
  function bgmBandHtml(st) {
    var urlVal = S.bgmUrlInput !== null ? S.bgmUrlInput : (st.bgmUrl || '');
    var enabledVal = S.bgmEnabledInput !== null ? S.bgmEnabledInput : (st.bgmEnabled !== false);
    var volVal = S.bgmVolumeInput !== null ? S.bgmVolumeInput : clampBgmVolume(st.bgmVolume);
    var badge = bgmBadgeInfo(urlVal);
    return (
      '<section class="bgm-band" data-bgm-section>' +
      '  <div class="bgm-lead">' +
      '    <div class="bgm-title">' + UI.music + '호출판 배경음악 <span class="bgm-tag">YouTube</span></div>' +
      '    <span class="bgm-sub">호출 현황판(?mode=board) 전용 · 관리자·주문 화면에서는 재생되지 않습니다</span>' +
      '  </div>' +
      '  <div class="bgm-controls">' +
      '    <input class="input bgm-url" data-input="bgm-url" data-focus-key="bgm-url" maxlength="500" placeholder="https://www.youtube.com/playlist?list=PL… 또는 watch?v=…" value="' + esc(urlVal) + '" autocomplete="off" spellcheck="false" aria-label="YouTube 배경음악 링크">' +
      '    <span class="bgm-badge ' + badge.cls + '" data-bgm-badge>' + esc(badge.text) + '</span>' +
      '    <button type="button" class="bgm-switch' + (enabledVal ? ' on' : '') + '" data-action="toggle-bgm" role="switch" aria-checked="' + (enabledVal ? 'true' : 'false') + '" aria-label="호출판 배경음악 ' + (enabledVal ? '끄기' : '켜기') + '"><span class="bgm-switch-dot"></span><span class="bgm-switch-label" data-bgm-switch-label>' + (enabledVal ? 'ON' : 'OFF') + '</span></button>' +
      '    <div class="bgm-vol"><span class="bgm-vol-lbl">볼륨</span><input type="range" min="0" max="100" step="1" value="' + volVal + '" data-input="bgm-volume" aria-label="호출판 배경음악 볼륨"><b data-bgm-vol-label>' + volVal + '%</b></div>' +
      '    <button type="button" class="btn btn-black bgm-save" data-action="save-bgm">저장·호출판에 반영</button>' +
      '    <button type="button" class="btn btn-outline bgm-clear" data-action="clear-bgm">링크 지우기</button>' +
      '  </div>' +
      '  <p class="bgm-hint">일부 저작권 영상은 외부 재생이 막힐 수 있어요 · 로파이/브금 모음 플레이리스트를 권장합니다 · 호출 현황판에서 최초 1회 화면이나 버튼을 터치하면 재생됩니다</p>' +
      '</section>'
    );
  }

  function adminStatsTab(stats) {
    var st = S.state;
    var total = stats.activeCount;
    var avgParty = total ? (Math.round((stats.totalGuests / total) * 10) / 10) : 0;
    var todayCount = stats.todayOrders.length;
    var otherCount = Math.max(0, st.orders.length - todayCount);
    var maxItem = 1;
    stats.perItem.forEach(function (it) { if (it.qty > maxItem) maxItem = it.qty; });
    var bars = stats.perItem.length
      ? stats.perItem.map(function (it, i) {
          var share = stats.totalQty ? Math.round((it.qty / stats.totalQty) * 100) : 0;
          return (
            '<div class="bar-row' + (i === 0 ? ' top' : '') + '">' +
            '  <span class="name">' + esc(it.name) + '</span>' +
            '  <div class="bar-track"><div class="bar-fill" style="width:' + Math.round((it.qty / maxItem) * 100) + '%"></div></div>' +
            '  <span class="cnt">' + it.qty + '개 <small>' + share + '%</small></span>' +
            '</div>'
          );
        }).join('')
      : '<div class="empty-note">오늘 주문이 들어오면<br>메뉴별 주문 수량이 여기에 표시됩니다</div>';

    var cfg = activeCfg();
    var curUrl = S.supaUrlInput !== null ? S.supaUrlInput : cfg.url;
    var curKey = S.supaKeyInput !== null ? S.supaKeyInput : cfg.key;
    var supaOn = S.mode === 'supabase';
    var supaStatus = supaOn ? (S.sync === 'reconnecting' ? '재연결 중…' : '연결됨 · Supabase 실시간 연동') : '로컬 모드 · Supabase 미연결';
    var srcLabel = cfg.source === 'saved' ? '이 브라우저에 저장된 설정' : cfg.source === 'baked' ? 'config.js 기본 설정' : (readSavedCfg() && readSavedCfg().disabled ? '연결 해제됨' : '설정 없음');

    return (
      '<div class="stats-grid">' +
      '  <section class="scard reset-card" data-reset-section>' +
      '    <div class="reset-lead">' +
      '      <div class="scard-title">' + UI.trash + '기록 초기화 <span class="reset-badge">테스트 기록 초기화</span></div>' +
      '      <span class="reset-sub">테스트 주문을 지우고 주문번호를 #001부터 다시 시작합니다 · 오늘 주문 <b>' + todayCount + '</b>건' + (otherCount > 0 ? ' · 이전 날짜 <b>' + otherCount + '</b>건' : '') + '</span>' +
      '    </div>' +
      '    <div class="reset-actions">' +
      '      <button class="btn btn-outline" data-action="reset-today">' + UI.refresh + '오늘 주문 초기화</button>' +
      '      <button class="btn btn-black" data-action="reset-all">' + UI.trash + '전체 주문 기록 비우기</button>' +
      '    </div>' +
      '  </section>' +
      bgmBandHtml(st) +
      '  <section class="scard">' +
      '    <div class="scard-title">' + UI.chart + '오늘 현황 <span class="sub">' + esc(st.day) + ' (KST)</span></div>' +
      '    <div class="scard-body">' +
      '      <div class="stat-big"><span class="num">' + total + '</span><span class="unit">건</span><span class="cap">오늘 총 주문 · 취소 제외 · 먹고가기</span></div>' +
      '      <div class="split-bar"><i class="dine" style="width:100%"></i></div>' +
      '      <div class="split-legend"><span><i class="dine"></i>먹고가기 <b>' + total + '</b></span><span class="party-legend">주문 1건 평균 <b>' + avgParty + '명</b></span></div>' +
      '      <div class="status-chips">' +
      '        <span class="status-chip c-new">대기 <b>' + stats.byStatus.new + '</b></span>' +
      '        <span class="status-chip c-making">제조중 <b>' + stats.byStatus.making + '</b></span>' +
      '        <span class="status-chip c-done">완료 <b>' + stats.byStatus.done + '</b></span>' +
      '        <span class="status-chip c-picked">수령완료 <b>' + stats.byStatus.picked_up + '</b></span>' +
      '        <span class="status-chip c-cancelled">취소 <b>' + stats.byStatus.cancelled + '</b></span>' +
      '      </div>' +
      '      <div class="stat-line"><span>총 배부 수량</span><b>' + stats.totalQty + '개</b></div>' +
      '      <div class="stat-line"><span>총 방문 인원 (주문 기준)</span><b>' + stats.totalGuests + '명</b></div>' +
      '    </div>' +
      '  </section>' +
      '  <section class="scard">' +
      '    <div class="scard-title">' + UI.bar + '메뉴별 주문 수량 <span class="sub">오늘 · 취소 제외</span></div>' +
      '    <div class="scard-body">' + bars + '</div>' +
      '  </section>' +
      '  <section class="scard supa-card">' +
      '    <div class="scard-title">' + UI.cloud + 'Supabase 실시간 연동 <span class="sub">두 태블릿 주문·호출 동기화</span></div>' +
      '    <div class="scard-body">' +
      '      <div class="supa-status ' + (supaOn ? 'on' : 'off') + '"><span class="dot"></span><b>' + esc(supaStatus) + '</b><span class="supa-src">' + esc(srcLabel) + '</span></div>' +
      '      <p class="scard-desc">서브 태블릿과 메인 태블릿이 <b>같은 Supabase 프로젝트</b>에 연결되면 주문·메뉴·품절·호출이 실시간으로 동기화됩니다. 먼저 <code>supabase/schema.sql</code>을 Supabase SQL Editor에서 실행하세요.</p>' +
      '      <div class="field-label">Project URL</div>' +
      '      <input class="input" data-input="supa-url" data-focus-key="supa-url" maxlength="200" placeholder="https://xxxxx.supabase.co" value="' + esc(curUrl) + '" autocomplete="off" spellcheck="false" aria-label="Supabase Project URL">' +
      '      <div class="field-label">Anon / Publishable Key</div>' +
      '      <input class="input" data-input="supa-key" data-focus-key="supa-key" maxlength="300" placeholder="sb_publishable_... 또는 eyJhbGci..." value="' + esc(curKey) + '" autocomplete="off" spellcheck="false" aria-label="Supabase Anon Key">' +
      '      <div class="field-row">' +
      '        <button class="btn btn-charcoal" data-action="supa-test">' + UI.link + '연결 테스트</button>' +
      '        <button class="btn btn-soft" data-action="supa-disconnect">연결 해제</button>' +
      '      </div>' +
      '      <p class="field-hint">공개(publishable/anon) 키만 입력하세요 · service_role/secret 키는 절대 넣지 마세요. 두 태블릿 모두 같은 설정으로 열면 됩니다.</p>' +
      '    </div>' +
      '  </section>' +
      '  <section class="scard">' +
      '    <div class="scard-title">' + UI.store + '부스 이름</div>' +
      '    <div class="scard-body">' +
      '      <p class="scard-desc">환영 화면 · 주문 화면 · 현황판에 표시되는 이름입니다.</p>' +
      '      <div class="field-label">부스 이름</div>' +
      '      <div class="field-row">' +
      '        <input class="input" data-input="booth-name" data-focus-key="booth-name" maxlength="24" value="' + esc(S.boothInput !== null ? S.boothInput : st.boothName) + '" autocomplete="off">' +
      '        <button class="btn btn-charcoal" data-action="save-booth">저장</button>' +
      '      </div>' +
      '      <p class="field-hint">비워 둘 수 없습니다 · 최대 24자</p>' +
      '    </div>' +
      '  </section>' +
      '  <section class="scard">' +
      '    <div class="scard-title">' + UI.lock + '스태프 PIN 변경</div>' +
      '    <div class="scard-body">' +
      '      <p class="scard-desc">관리자 모드와 호출 현황판을 잠그는 PIN입니다. 숫자 4~8자리로 입력하세요.</p>' +
      '      <div class="pin-fields">' +
      '        <input class="input" type="password" inputmode="numeric" data-input="pin-new" data-focus-key="pin-new" maxlength="8" placeholder="새 PIN" value="' + esc(S.pinNew) + '" autocomplete="off">' +
      '        <input class="input" type="password" inputmode="numeric" data-input="pin-new2" data-focus-key="pin-new2" maxlength="8" placeholder="새 PIN 확인" value="' + esc(S.pinNew2) + '" autocomplete="off">' +
      '      </div>' +
      '      <button class="btn btn-charcoal" data-action="save-pin">PIN 변경</button>' +
      '      <p class="field-hint">PIN을 바꾸면 관리자 모드가 새 PIN으로 다시 잠깁니다.</p>' +
      '    </div>' +
      '  </section>' +
      '  <section class="scard warn-card">' +
      '    <div class="scard-title">' + UI.link + '태블릿 주소 · 관리자 종료</div>' +
      '    <div class="scard-body">' +
      '      <div class="url-row"><span class="u-lbl">서브 태블릿</span><code>' + esc(subUrl()) + '</code><button class="btn btn-soft" data-action="copy-url" data-target="sub">' + UI.copy + '복사</button></div>' +
      '      <div class="url-row"><span class="u-lbl">메인 태블릿</span><code>' + esc(adminUrl()) + '</code><button class="btn btn-soft" data-action="copy-url" data-target="admin">' + UI.copy + '복사</button></div>' +
      '      <p class="field-hint">두 태블릿 모두 같은 주소를 열면 실시간으로 동기화됩니다.</p>' +
      '      <div class="danger-row">' +
      '        <button class="btn btn-outline" data-action="lock-admin">' + UI.power + '관리자 종료</button>' +
      '      </div>' +
      '    </div>' +
      '  </section>' +
      '</div>'
    );
  }

  function viewAdmin() {
    var st = S.state;
    var stats = computeStats(st);
    var nNew = st.orders.filter(function (o) { return o.status === 'new'; }).length;
    var nMk = st.orders.filter(function (o) { return o.status === 'making'; }).length;
    var nDone = st.orders.filter(function (o) { return o.status === 'done'; }).length;
    var body = S.adminTab === 'orders' ? adminOrdersTab(stats) : S.adminTab === 'menu' ? adminMenuTab() : adminStatsTab(stats);
    return (
      '<div class="view-admin">' +
      '  <header class="admin-top">' +
      '    <div class="admin-brand"><span class="brand-mark">' + UI.logo + '</span><span class="brand-name" style="max-width:150px">' + esc(st.boothName) + '</span><span class="tag">관리자</span></div>' +
      '    <div class="kpi-strip">' +
      kpiCard('k-new', '대기', nNew, '') +
      kpiCard('k-making', '제조중', nMk, '') +
      kpiCard('k-done', '완료', nDone, '') +
      kpiCard('k-orders', '오늘 주문', stats.activeCount, '건') +
      kpiCard('k-qty', '배부 수량', stats.totalQty, '개') +
      '    </div>' +
      '    <div class="admin-top-right">' +
      syncPill(false) +
      '      <button class="btn btn-soft btn-compact" data-action="test-sound" title="띵동! 소리 테스트" aria-label="띵동 소리 테스트">' + UI.bell + '띵동!</button>' +
      '      <button class="icon-btn' + (S.soundOn ? '' : ' off') + '" data-action="toggle-sound" aria-label="알림음 ' + (S.soundOn ? '끄기' : '켜기') + '" title="주문 알림음 ' + (S.soundOn ? '켜짐' : '꺼짐') + '">' + (S.soundOn ? UI.soundOn : UI.soundOff) + '</button>' +
      '    </div>' +
      '  </header>' +
      '  <div class="admin-toolbar">' +
      '    <nav class="admin-tabs">' +
      '      <button class="admin-tab' + (S.adminTab === 'orders' ? ' active' : '') + '" data-action="admin-tab" data-tab="orders">주문 관리' + (nNew ? ' <span class="tab-count">' + nNew + '</span>' : '') + '</button>' +
      '      <button class="admin-tab' + (S.adminTab === 'menu' ? ' active' : '') + '" data-action="admin-tab" data-tab="menu">메뉴·품절' + (S.menuDirty ? '<span class="tab-dot"></span>' : '') + '</button>' +
      '      <button class="admin-tab' + (S.adminTab === 'stats' ? ' active' : '') + '" data-action="admin-tab" data-tab="stats">통계·설정</button>' +
      '    </nav>' +
      '    <div class="toolbar-right">' +
      '      <button class="btn btn-charcoal" data-action="open-board">' + UI.board + '호출 현황판</button>' +
      '      <button class="btn btn-black" data-action="open-sub">' + UI.arrowUpRight + '주문 화면 열기</button>' +
      '    </div>' +
      '  </div>' +
      '  <main class="admin-body">' + body + '</main>' +
      '</div>'
    );
  }

  // ====== 렌더: 호출 현황판 ======
  function viewBoard() {
    var st = S.state;
    var newO = st.orders.filter(function (o) { return o.status === 'new'; });
    var makingO = st.orders.filter(function (o) { return o.status === 'making'; });
    var doneO = st.orders.filter(function (o) { return o.status === 'done'; }).sort(function (a, b) { return a.orderNo - b.orderNo; });
    var waiting = newO.map(function (o) { return { o: o, s: 'waiting' }; }).concat(makingO.map(function (o) { return { o: o, s: 'making' }; }));
    waiting.sort(function (a, b) { return a.o.orderNo - b.o.orderNo; });

    var waitHtml = waiting.length
      ? waiting.map(function (w) {
          return '<div class="bp-num ' + w.s + '">#' + pad3(w.o.orderNo) + '<small>' + (w.s === 'making' ? '제조중' : '대기중') + '</small></div>';
        }).join('')
      : '<div class="bp-empty">잠시만 기다려 주세요</div>';
    var doneHtml = doneO.length
      ? doneO.map(function (o) {
          var nm = cleanName(o.customerName);
          if (nm) return '<div class="bp-num called has-name">#' + pad3(o.orderNo) + '<small class="bp-name">' + esc(nm) + '</small></div>';
          return '<div class="bp-num called">#' + pad3(o.orderNo) + '<small>가지러 오세요!</small></div>';
        }).join('')
      : '<div class="bp-empty">가지러 오실 주문이 없습니다</div>';

    return (
      '<div class="view-board">' +
      '  <header class="board-top">' +
      '    <div class="brand"><span class="brand-mark">' + UI.logo + '</span><span class="brand-name">' + esc(st.boothName) + '</span></div>' +
      '    <span class="board-title"><span class="tag">LIVE</span>호출 현황판</span>' +
      '    <span class="board-clock" data-board-clock>' + clockText() + '</span>' +
      '    <button class="icon-btn board-sound' + (S.soundOn ? '' : ' off') + '" data-action="toggle-sound" aria-label="알림음 ' + (S.soundOn ? '끄기' : '켜기') + '" title="띵동 알림음 ' + (S.soundOn ? '켜짐' : '꺼짐') + '">' + (S.soundOn ? UI.soundOn : UI.soundOff) + '</button>' +
      '    <button class="btn btn-soft board-test" data-action="test-sound" title="띵동! 소리 테스트">' + UI.bell + '띵동!</button>' +
      '    <button class="btn btn-soft" data-action="close-board">' + UI.back + '관리자로 돌아가기</button>' +
      '  </header>' +
      '  <main class="board-main">' +
      '    <section class="board-pane">' +
      '      <div class="bp-head">준비 중 번호 <span class="en">IN PROGRESS</span><span class="cnt">' + waiting.length + '</span></div>' +
      '      <div class="bp-body">' + waitHtml + '</div>' +
      '    </section>' +
      '    <section class="board-pane call">' +
      '      <div class="bp-head">가지러 오세요! <span class="en">READY TO PICK UP</span><span class="cnt">' + doneO.length + '</span></div>' +
      '      <div class="bp-body">' + doneHtml + '</div>' +
      '    </section>' +
      '  </main>' +
      '  <div class="board-foot">가지러 오세요! · 주문번호를 부르면 카운터에서 받아 가세요 · 모든 메뉴 무료 배부</div>' +
      '</div>'
    );
  }

  // ====== 렌더: 모달 · 토스트 ======
  function confirmDialog(m) {
    var countHtml = '';
    if (m.count !== undefined && m.count !== null) {
      countHtml = '<div class="sheet-count" data-reset-count><span>' + esc(m.countLabel || '삭제될 주문') + '</span><b>' + m.count + '건</b></div>';
    }
    return (
      '<div class="modal-overlay" data-action="overlay-close">' +
      '  <div class="sheet" role="alertdialog" aria-modal="true" aria-label="확인">' +
      '    <div class="sheet-title">' + esc(m.title) + '</div>' +
      countHtml +
      '    <p class="sheet-msg">' + esc(m.message) + '</p>' +
      '    <div class="sheet-actions">' +
      '      <button class="btn btn-cancel" data-action="close-modal">' + esc(m.cancelLabel || '닫기') + '</button>' +
      '      <button class="btn ' + (m.tone === 'danger' ? 'btn-confirm' : 'btn-dark') + '" data-action="confirm-modal">' + esc(m.confirmLabel || '확인') + '</button>' +
      '    </div>' +
      '  </div>' +
      '</div>'
    );
  }

  function renderModal() {
    var root = document.getElementById('modal-root');
    if (!S.modal) { root.innerHTML = ''; return; }
    if (S.modal.kind === 'confirm') root.innerHTML = confirmDialog(S.modal);
    else root.innerHTML = '';
  }

  function renderToast() {
    var root = document.getElementById('toast-root');
    if (!S.toast && !S.undoToast) { root.innerHTML = ''; return; }
    var html = '';
    if (S.undoToast) {
      html += '<div class="undo-toast" data-undo-toast role="status">' + UI.undo + '<span>' + esc(S.undoToast.text) + '</span><button class="undo-btn" data-action="undo-last">되돌리기</button></div>';
    }
    if (S.toast) {
      html += '<div class="toast' + (S.toast.isError ? ' error' : '') + '">' + (S.toast.isError ? UI.alert : UI.check) + '<span>' + esc(S.toast.message) + '</span></div>';
    }
    root.innerHTML = html;
  }
  function clearUndoToast() {
    if (S.undoTimer) { clearTimeout(S.undoTimer); S.undoTimer = null; }
    if (S.undoToast) { S.undoToast = null; renderToast(); }
  }
  function showUndoToast(order, prevStatus, nextStatus) {
    var nm = cleanName(order.customerName || '');
    S.undoToast = {
      orderId: String(order.id),
      orderNo: order.orderNo,
      name: nm,
      prevStatus: prevStatus,
      text: '#' + pad3(order.orderNo) + (nm ? ' ' + nm : '') + ' ' + statusActionLabel(prevStatus, nextStatus),
    };
    if (S.undoTimer) clearTimeout(S.undoTimer);
    S.undoTimer = setTimeout(function () { S.undoTimer = null; S.undoToast = null; renderToast(); }, UNDO_TOAST_MS);
    renderToast();
  }
  function toast(message, isError) {
    S.toast = { message: message, isError: !!isError };
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(function () { S.toast = null; renderToast(); }, 2800);
    renderToast();
  }

  // ====== 메인 렌더 ======
  function isPinScreen() {
    if (S.page === 'admin') return !S.adminPin;
    if (S.page === 'board') return !(S.boardPin || S.adminPin);
    return false;
  }

  function render() {
    var app = document.getElementById('app');
    if (!S.state) {
      app.innerHTML = '<div class="view-pin"><div class="pin-card"><div class="pin-title">불러오는 중…</div></div></div>';
      return;
    }
    var html;
    if (S.page === 'sub') {
      html = S.subView === 'welcome' ? viewWelcome()
        : S.subView === 'party' ? viewPartySize()
        : S.subView === 'order' ? viewOrder()
        : viewComplete();
    } else if (S.page === 'admin') {
      html = S.adminPin ? viewAdmin() : viewPin('admin');
    } else {
      html = S.boardPin || S.adminPin ? viewBoard() : viewPin('board');
    }

    // 스크롤 위치 · 포커스 보존
    var scrollers = {};
    app.querySelectorAll('[data-scroll]').forEach(function (el) { scrollers[el.getAttribute('data-scroll')] = el.scrollTop; });
    var ae = document.activeElement;
    var focus = null;
    if (ae && ae.getAttribute && ae.getAttribute('data-focus-key')) {
      focus = { key: ae.getAttribute('data-focus-key'), start: null, end: null };
      try { focus.start = ae.selectionStart; focus.end = ae.selectionEnd; } catch (_) {}
    }

    app.innerHTML = html;

    app.querySelectorAll('[data-scroll]').forEach(function (el) {
      var k = el.getAttribute('data-scroll');
      if (scrollers[k]) el.scrollTop = scrollers[k];
    });
    if (focus) {
      var nf = app.querySelector('[data-focus-key="' + focus.key + '"]');
      if (nf) {
        try { nf.focus({ preventScroll: true }); } catch (_) { try { nf.focus(); } catch (__) {} }
        try { if (focus.start !== null && nf.setSelectionRange) nf.setSelectionRange(focus.start, focus.end); } catch (_) {}
      }
    }

    renderModal();
    renderToast();
    document.title = S.state.boothName + ' 키오스크' + (S.page === 'admin' ? ' · 관리자' : S.page === 'board' ? ' · 호출 현황판' : '');
    syncBgm();
  }

  // ====== 동작: PIN ======
  function onPinKey(key) {
    if (S.pin.input.length >= 8) return;
    S.pin.input += String(key);
    S.pin.error = '';
    render();
  }
  function onPinDel() {
    S.pin.input = S.pin.input.slice(0, -1);
    S.pin.error = '';
    render();
  }
  async function submitPin() {
    var target = S.page === 'board' ? 'board' : 'admin';
    var pin = S.pin.input;
    if (!pin) return;
    var hash = sha256Hex(pin);
    var expected = currentPinHash();
    if (hash !== expected) {
      S.pin.error = 'PIN이 올바르지 않습니다';
      S.pin.shake = true;
      S.pin.input = '';
      render();
      setTimeout(function () { S.pin.shake = false; if (isPinScreen()) render(); }, 450);
      return;
    }
    S.pin.error = '';
    S.pin.input = '';
    if (target === 'board') {
      S.boardPin = hash;
      try { sessionStorage.setItem(BOARD_PIN_KEY, hash); } catch (_) {}
    } else {
      S.adminPin = hash;
      try { sessionStorage.setItem(ADMIN_PIN_KEY, hash); } catch (_) {}
      S.adminTab = 'orders';
    }
    getAudio(); // 사용자 제스처 시점에 오디오 잠금 해제
    render();
  }

  function lockAdmin(silent) {
    S.adminPin = '';
    try { sessionStorage.removeItem(ADMIN_PIN_KEY); } catch (_) {}
    S.menuDraft = null;
    S.menuDirty = false;
    S.page = 'sub';
    S.subView = 'welcome';
    S.partyFrom = 'welcome';
    S.pin.input = '';
    S.pin.error = '';
    clearUndoToast();
    if (!silent) toast('관리자 모드를 종료했습니다');
    render();
  }

  // 데이터 소스(Supabase ↔ 로컬)를 바꿔도 이 탭의 관리자/현황판 세션은 유지합니다.
  function preserveAuthAcrossSwitch(keepAdmin, keepBoard) {
    if (keepAdmin) {
      S.adminPin = currentPinHash();
      try { sessionStorage.setItem(ADMIN_PIN_KEY, S.adminPin); } catch (_) {}
    }
    if (keepBoard) {
      S.boardPin = currentPinHash();
      try { sessionStorage.setItem(BOARD_PIN_KEY, S.boardPin); } catch (_) {}
    }
  }

  // ====== 동작: 서브 주문 ======
  function goWelcome() {
    S.subView = 'welcome';
    S.partyFrom = 'welcome';
    S.activeOrderId = null;
    S.completeDeadline = null;
    S.cart = { partySize: 1, items: {}, customerName: '' };
    S.nameError = false;
    S.cat = 'all';
    render();
  }
  function startOrder() {
    S.cart.partySize = clampParty(S.cart.partySize || 1);
    S.partyFrom = 'welcome';
    S.subView = 'party';
    render();
  }
  function editParty() {
    S.partyFrom = 'order';
    S.subView = 'party';
    render();
  }
  function setParty(n) {
    S.cart.partySize = clampParty(n);
    render();
  }
  function stepParty(delta) {
    S.cart.partySize = clampParty((S.cart.partySize || 1) + delta);
    render();
  }
  function confirmParty() {
    S.cat = 'all';
    S.subView = 'order';
    render();
  }
  function backFromParty() {
    if (S.partyFrom === 'order') { S.subView = 'order'; render(); }
    else goWelcome();
  }
  function onAddItem(id) {
    var m = S.state.menu.find(function (x) { return x.id === id; });
    if (!m) return;
    if (isUnavailable(m)) { toast(m.name + '은(는) 품절되었습니다', true); return; }
    var cur = S.cart.items[id] || 0;
    if (cur >= 20) { toast('한 품목은 최대 20개까지 담을 수 있어요', true); return; }
    if (m.stock !== null && cur >= m.stock) { toast('남은 수량이 ' + m.stock + '개예요', true); return; }
    S.cart.items[id] = cur + 1;
    render();
  }
  function onDecItem(id) {
    var cur = S.cart.items[id] || 0;
    if (cur <= 1) delete S.cart.items[id];
    else S.cart.items[id] = cur - 1;
    render();
  }
  function closeModal() {
    if (!S.modal) return;
    S.modal = null;
    renderModal();
  }

  function flashNameError() {
    S.nameError = true;
    render();
    var block = document.querySelector('[data-name-block]');
    var inp = document.querySelector('[data-input="cart-name"]');
    if (block) { block.classList.remove('shake'); void block.offsetWidth; block.classList.add('shake'); }
    if (inp) {
      try { inp.focus({ preventScroll: false }); } catch (_) { try { inp.focus(); } catch (__) {} }
      try { inp.scrollIntoView({ block: 'nearest' }); } catch (_) {}
    }
  }

  async function submitOrder() {
    if (S.busy) return;
    var entries = Object.keys(S.cart.items)
      .filter(function (id) { return S.cart.items[id] > 0; })
      .map(function (id) { return { id: id, qty: S.cart.items[id] }; });
    if (!entries.length) { toast('메뉴를 먼저 담아 주세요', true); return; }
    var name = cleanName(S.cart.customerName);
    if (!name) { flashNameError(); return; }
    S.nameError = false;
    S.busy = true;
    var btn = document.querySelector('.cart-submit');
    if (btn) {
      btn.disabled = true;
      var lbl = btn.querySelector('.cart-submit-label');
      if (lbl) lbl.textContent = '접수 중…';
    }
    try {
      var payload = { party_size: clampParty(S.cart.partySize), customer_name: name, items: entries };
      var res = await createOrder(payload);
      S.activeOrderId = res.order.id;
      S.completeDeadline = null;
      S.subView = 'complete';
      S.modal = null;
      S.cart = { partySize: 1, items: {}, customerName: '' };
      S.nameError = false;
      S.busy = false;
      await refreshState(true);
      if (!S.state.orders.some(function (o) { return String(o.id) === String(S.activeOrderId); })) {
        S.state.orders.push(mapOrderRow(res.order));
      }
      syncCompleteScreen();
      render();
    } catch (e) {
      S.busy = false;
      if (e && e.code === 'SOLD_OUT') {
        toast(e.message, true);
        await refreshState(true);
      } else {
        toast((e && e.message) || '주문을 접수하지 못했습니다', true);
        render();
      }
    }
  }

  // ====== 동작: 관리자 ======
  function switchTab(tab) {
    if (['orders', 'menu', 'stats'].indexOf(tab) === -1) return;
    S.adminTab = tab;
    if (tab === 'menu') ensureDraft();
    render();
  }

  function toggleSound() {
    S.soundOn = !S.soundOn;
    try { localStorage.setItem(SOUND_KEY, S.soundOn ? '1' : '0'); } catch (_) {}
    if (S.soundOn) { getAudio(); playChime('dingdong'); }
    toast(S.soundOn ? '띵동 알림음을 켰습니다' : '띵동 알림음을 껐습니다');
    render();
  }

  async function changeOrderStatus(id, status, opts) {
    opts = opts || {};
    var o = S.state.orders.find(function (x) { return String(x.id) === String(id); });
    if (!o) return;
    if (o.status === status) return;
    var prev = o.status;
    try {
      await patchOrderStatus(id, status, opts);
      await refreshState(false);
      S.prevStatus[String(id)] = prev;
      if (!opts.noUndoToast) showUndoToast(o, prev, status);
    } catch (e) {
      toast((e && e.message) || '상태를 변경하지 못했습니다', true);
      await refreshState(true);
    }
  }

  // 직전 상태 변경 되돌리기 (되돌리기 토스트 → 정확히 직전 상태로)
  async function undoLast() {
    var u = S.undoToast;
    if (!u) return;
    clearUndoToast();
    var o = S.state.orders.find(function (x) { return String(x.id) === u.orderId; });
    if (!o) { toast('주문을 찾을 수 없습니다', true); return; }
    var cur = o.status;
    try {
      await patchOrderStatus(u.orderId, u.prevStatus, { restore: true });
      await refreshState(false);
      S.prevStatus[u.orderId] = cur;
      toast('#' + pad3(u.orderNo) + (u.name ? ' ' + u.name : '') + ' 되돌리기 완료');
    } catch (e) {
      toast((e && e.message) || '되돌리지 못했습니다', true);
      await refreshState(true);
    }
  }

  function toggleRecent(group) {
    if (group !== 'picked' && group !== 'cancelled') return;
    S.recentOpen[group] = !S.recentOpen[group];
    render();
  }

  // 최근 수령·취소 내역에서 되돌리기: 수령 완료 → 완료, 취소 → (기록된 직전 상태 또는 대기)
  async function restoreOrder(id) {
    var o = S.state.orders.find(function (x) { return String(x.id) === String(id); });
    if (!o) return;
    var target = null;
    if (o.status === 'picked_up') target = 'done';
    else if (o.status === 'cancelled') {
      var prev = S.prevStatus[String(id)];
      target = (prev && ['new', 'making', 'done'].indexOf(prev) !== -1) ? prev : 'new';
    }
    if (!target) return;
    var from = o.status;
    try {
      await patchOrderStatus(id, target, { restore: true });
      await refreshState(false);
      S.prevStatus[String(id)] = from;
      if (S.undoToast && S.undoToast.orderId === String(id)) clearUndoToast();
      toast('#' + pad3(o.orderNo) + (o.customerName ? ' ' + cleanName(o.customerName) : '') + ' ' + (RESTORE_LABEL[target] || target) + '로 되돌렸습니다');
    } catch (e) {
      toast((e && e.message) || '되돌리지 못했습니다', true);
      await refreshState(true);
    }
  }

  function askCancelOrder(id) {
    var o = S.state.orders.find(function (x) { return String(x.id) === String(id); });
    if (!o) return;
    S.modal = {
      kind: 'confirm', tone: 'danger',
      title: '#' + pad3(o.orderNo) + ' 주문을 취소할까요?',
      message: '주문 내역은 취소 상태로 남고, 재고를 관리하던 메뉴는 수량이 복구됩니다.',
      confirmLabel: '주문 취소', cancelLabel: '닫기',
      action: { type: 'cancel-order', id: id },
    };
    renderModal();
  }

  function recallOrder(id) {
    var o = S.state.orders.find(function (x) { return String(x.id) === String(id); });
    if (!o) return;
    playChime('dingdong');
    S.pulseIds[o.id] = true;
    setTimeout(function () { delete S.pulseIds[o.id]; }, 3200);
    var card = document.querySelector('[data-order-id="' + String(id).replace(/"/g, '') + '"]');
    if (card) { card.classList.remove('pulse'); void card.offsetWidth; card.classList.add('pulse'); }
    toast('#' + pad3(o.orderNo) + ' ' + (o.customerName ? o.customerName + ' 호출!' : '호출!'));
  }

  async function runConfirm() {
    var m = S.modal;
    if (!m || !m.action) { closeModal(); return; }
    var action = m.action;
    S.modal = null;
    renderModal();
    if (action.type === 'cancel-order') {
      await changeOrderStatus(action.id, 'cancelled');
    } else if (action.type === 'delete-menu') {
      var draft = ensureDraft();
      S.menuDraft = draft.filter(function (d) { return d._key !== action.key; });
      S.menuDirty = draftDiffCount() > 0;
      render();
    } else if (action.type === 'reset-today') {
      await doReset('today', action.count);
    } else if (action.type === 'reset-all') {
      await doReset('all', action.count);
    }
  }

  function askResetToday() {
    var st = S.state;
    var n = st.orders.filter(function (o) { return o.day === st.day; }).length;
    S.modal = {
      kind: 'confirm', tone: 'dark',
      title: '오늘 주문 기록을 초기화할까요?',
      count: n, countLabel: '삭제될 오늘 주문',
      message: '오늘 주문 ' + n + '건을 삭제하고 주문번호를 #001부터 다시 시작합니다. 이전 날짜의 기록은 그대로 남으며, 삭제한 오늘 기록은 되돌릴 수 없습니다.',
      confirmLabel: '오늘 ' + n + '건 초기화', cancelLabel: '취소',
      action: { type: 'reset-today', count: n },
    };
    renderModal();
  }

  async function askResetAll() {
    var total = await countAllOrders();
    S.modal = {
      kind: 'confirm', tone: 'dark',
      title: '전체 주문 기록을 모두 비울까요?',
      count: total, countLabel: '삭제될 전체 주문',
      message: '이전 날짜를 포함한 모든 주문 기록 ' + total + '건을 삭제하고 오늘 주문번호를 #001부터 다시 시작합니다. 테스트 데이터가 모두 사라지며 되돌릴 수 없습니다.',
      confirmLabel: '전체 ' + total + '건 비우기', cancelLabel: '취소',
      action: { type: 'reset-all', count: total },
    };
    renderModal();
  }

  async function doReset(scope, planned) {
    try {
      var res = scope === 'all' ? await resetAllOrders() : await resetTodayOrders();
      var n = (res && res.count !== undefined && res.count !== null) ? res.count : (Number(planned) || 0);
      clearUndoToast();
      S.prevStatus = {};
      S.recentOpen = { picked: false, cancelled: false };
      await refreshState(true);
      toast(n + '건 초기화 완료 · 다음 주문 #001');
      render();
    } catch (e) {
      toast((e && e.message) || '초기화하지 못했습니다', true);
      await refreshState(true);
    }
  }

  // ----- 메뉴 관리 -----
  function refreshSaveBar() {
    var count = draftDiffCount();
    S.menuDirty = count > 0;
    var host = document.querySelector('.menu-admin');
    if (!host) return;
    host.classList.toggle('has-save', count > 0);
    var existing = host.querySelector('[data-save-bar]');
    if (count > 0) {
      if (!existing) host.insertAdjacentHTML('beforeend', saveBarHtml(count));
      else {
        var b = existing.querySelector('.sb-text b');
        if (b) b.textContent = String(count);
      }
    } else if (existing) {
      existing.remove();
    }
    var tab = document.querySelector('.admin-tab[data-tab="menu"]');
    if (tab) {
      var dot = tab.querySelector('.tab-dot');
      if (S.menuDirty && !dot) tab.insertAdjacentHTML('beforeend', '<span class="tab-dot"></span>');
      if (!S.menuDirty && dot) dot.remove();
    }
  }

  async function saveMenu(fromToggle) {
    var draft = S.menuDraft;
    if (!draft) return;
    if (draft.length < 1) { toast('메뉴는 최소 1개 이상 있어야 합니다', true); return; }
    for (var i = 0; i < draft.length; i++) {
      if (!cleanText(draft[i].name, 24)) { toast('메뉴 이름을 입력해 주세요', true); return; }
    }
    var items = draft.map(function (d) {
      return {
        id: d.id && !String(d.id).startsWith('new_') ? d.id : undefined,
        name: String(d.name).trim(),
        category: d.category,
        icon: safeIcon(d),
        description: d.description || '',
        imageUrl: d.imageUrl || '',
        temp: d.temp || null,
        soldOut: !!d.soldOut,
        stock: d.stock === '' || d.stock === undefined ? null : d.stock,
      };
    });
    try {
      await putMenu(items);
      S.menuDirty = false;
      S.menuDraft = null;
      await refreshState(true);
      toast(fromToggle ? '품절 상태를 저장했습니다' : '메뉴를 저장했습니다');
      render();
    } catch (e) {
      toast((e && e.message) || '메뉴를 저장하지 못했습니다', true);
      await refreshState(true);
    }
  }

  async function onToggleSoldout(key) {
    var item = draftFind(key);
    if (!item) return;
    item.soldOut = !item.soldOut;
    S.menuDirty = true;
    await saveMenu(true);
  }

  function askDeleteMenu(key) {
    var draft = ensureDraft();
    var item = draftFind(key);
    if (!item) return;
    if (draft.length <= 1) { toast('메뉴는 최소 1개 이상 있어야 합니다', true); return; }
    S.modal = {
      kind: 'confirm', tone: 'danger',
      title: "'" + (item.name || '메뉴') + "' 삭제할까요?",
      message: '저장을 누르면 주문 화면에서도 사라집니다. 이미 접수된 주문 내역에는 영향이 없습니다.',
      confirmLabel: '삭제', cancelLabel: '취소',
      action: { type: 'delete-menu', key: key },
    };
    renderModal();
  }

  function onPickIcon(el) {
    S.addDraft.icon = el.getAttribute('data-icon');
    var opts = document.querySelectorAll('.icon-opt');
    for (var i = 0; i < opts.length; i++) opts[i].classList.toggle('sel', opts[i] === el);
  }

  function addMenuItem() {
    var d = S.addDraft;
    var name = cleanText(d.name, 24);
    if (!name) {
      toast('새 메뉴 이름을 입력해 주세요', true);
      var inp = document.getElementById('add-name');
      if (inp) inp.focus();
      return;
    }
    var draft = ensureDraft();
    if (draft.length >= 60) { toast('메뉴는 60개까지 등록할 수 있습니다', true); return; }
    if (draft.some(function (x) { return cleanText(x.name, 24) === name; })) { toast('같은 이름의 메뉴가 이미 있습니다', true); return; }
    S.newKeySeq += 1;
    draft.push({
      _key: 'new_' + S.newKeySeq, id: null, name: name, category: d.category,
      icon: ICONS[d.icon] ? d.icon : 'candy', description: '', imageUrl: '', temp: d.temp || null, soldOut: false,
      stock: clampStock(d.stock), sort: draft.length + 1,
    });
    S.addDraft = { name: '', category: d.category, temp: null, stock: '', icon: d.icon };
    S.menuDirty = draftDiffCount() > 0;
    render();
    var listEl = document.querySelector('.ma-list');
    if (listEl) listEl.scrollTop = listEl.scrollHeight;
    var el = document.getElementById('add-name');
    if (el) el.focus();
    toast("'" + name + "' 메뉴를 목록에 추가했습니다 · 저장을 눌러 반영하세요");
  }

  // ----- 설정 · 데이터 -----
  async function saveBgm() {
    var st = S.state;
    var url = String(S.bgmUrlInput !== null ? S.bgmUrlInput : (st.bgmUrl || '')).trim();
    if (!url) { toast('YouTube 링크를 입력해 주세요 · 지우려면 링크 지우기를 누르세요', true); return; }
    var parsed = parseYouTubeUrl(url);
    if (!parsed.kind) { toast(parsed.error || '유튜브 링크를 확인해 주세요', true); return; }
    var enabled = S.bgmEnabledInput !== null ? !!S.bgmEnabledInput : (st.bgmEnabled !== false);
    var volume = S.bgmVolumeInput !== null ? clampBgmVolume(S.bgmVolumeInput) : clampBgmVolume(st.bgmVolume);
    try {
      await putSettings({ bgmUrl: url, bgmEnabled: enabled, bgmVolume: volume });
      S.bgmUrlInput = null; S.bgmEnabledInput = null; S.bgmVolumeInput = null;
      await refreshState(true);
      render();
      toast('호출판 배경음악을 저장했습니다');
    } catch (e) {
      toast((e && e.message) || '배경음악을 저장하지 못했습니다', true);
    }
  }
  async function clearBgm() {
    try {
      await putSettings({ bgmUrl: '' });
      S.bgmUrlInput = null; S.bgmEnabledInput = null; S.bgmVolumeInput = null;
      await refreshState(true);
      render();
      toast('호출판 배경음악 링크를 지웠습니다');
    } catch (e) {
      toast((e && e.message) || '링크를 지우지 못했습니다', true);
    }
  }
  function toggleBgmDraft() {
    if (!S.state) return;
    var cur = S.bgmEnabledInput !== null ? S.bgmEnabledInput : (S.state.bgmEnabled !== false);
    S.bgmEnabledInput = !cur;
    render();
  }

  async function saveBooth() {
    var val = cleanText(String(S.boothInput !== null ? S.boothInput : S.state.boothName), 24);
    if (!val) { toast('부스 이름을 입력해 주세요', true); return; }
    try {
      await putSettings({ boothName: val });
      S.boothInput = null;
      await refreshState(true);
      toast('부스 이름을 저장했습니다');
      render();
    } catch (e) {
      toast((e && e.message) || '저장하지 못했습니다', true);
    }
  }

  async function savePin() {
    var p1 = String(S.pinNew || '').trim();
    var p2 = String(S.pinNew2 || '').trim();
    if (!/^\d{4,8}$/.test(p1)) { toast('PIN은 숫자 4~8자리로 입력해 주세요', true); return; }
    if (p1 !== p2) { toast('새 PIN과 확인 입력이 일치하지 않습니다', true); return; }
    try {
      await putSettings({ newPin: p1 });
      S.pinNew = '';
      S.pinNew2 = '';
      await refreshState(true);
      lockAdmin(true);
      toast('PIN을 변경했습니다 · 새 PIN으로 다시 잠급니다');
      render();
    } catch (e) {
      toast((e && e.message) || 'PIN을 변경하지 못했습니다', true);
    }
  }

  async function testSupabase() {
    var cfg = activeCfg();
    var url = String(S.supaUrlInput !== null ? S.supaUrlInput : cfg.url).trim().replace(/\/+$/, '');
    var key = String(S.supaKeyInput !== null ? S.supaKeyInput : cfg.key).trim();
    if (!url || !key) { toast('Project URL과 Anon Key를 모두 입력해 주세요', true); return; }
    if (!/^https?:\/\//i.test(url)) { toast('Project URL은 https:// 로 시작해야 합니다', true); return; }
    var btn = document.querySelector('[data-action="supa-test"]');
    if (btn) { btn.disabled = true; }
    var made = makeSupaClient({ url: url, key: key });
    if (!made.client) {
      if (btn) btn.disabled = false;
      toast('Supabase 라이브러리를 불러오지 못했습니다 · 인터넷 연결을 확인해 주세요', true);
      return;
    }
    var probe = await withTimeout(made.client.from('kiosk_settings').select('key').limit(1), 12000);
    if (probe.error) {
      disposeClient(made.client);
      if (btn) btn.disabled = false;
      var msg = String(probe.error.message || '연결 실패');
      if (/Could not find the table|PGRST205|schema cache/i.test(msg)) msg = '테이블이 없습니다 · supabase/schema.sql을 먼저 실행해 주세요';
      toast('Supabase 연결 실패: ' + msg, true);
      return;
    }
    disposeClient(made.client);
    try { localStorage.setItem(SUPABASE_CFG_KEY, JSON.stringify({ url: url, key: key })); } catch (_) {}
    S.supaUrlInput = null;
    S.supaKeyInput = null;
    var ok = await switchToSupabase({ url: url, key: key, source: 'saved' }, true);
    if (ok) toast('Supabase 연결 성공 · 실시간 연동을 시작합니다');
    else { toast('Supabase 연결에 실패했습니다', true); render(); }
  }

  async function switchToSupabase(cfg, fromUser) {
    var keepAdmin = !!S.adminPin;
    var keepBoard = !keepAdmin && !!S.boardPin;
    stopRealtime();
    S.supa = null;
    S.supaCfg = null;
    var res = await connectSupabase(cfg);
    if (!res.ok) {
      if (fromUser) toast('Supabase 연결 실패: ' + (res.reason || '연결 오류'), true);
      return false;
    }
    S.mode = 'supabase';
    S.sync = 'supabase';
    S.lastSig = '';
    S.lastRev = -1;
    S.nextSupaTry = 0;
    await refreshState(true);
    startRealtime();
    preserveAuthAcrossSwitch(keepAdmin, keepBoard);
    updateSyncPills();
    render();
    return true;
  }

  function disconnectSupabaseAction() {
    var keepAdmin = !!S.adminPin;
    var keepBoard = !keepAdmin && !!S.boardPin;
    try { localStorage.setItem(SUPABASE_CFG_KEY, JSON.stringify({ disabled: true })); } catch (_) {}
    var cfg = activeCfg();
    S.supaUrlInput = cfg.url || null;
    S.supaKeyInput = cfg.key || null;
    stopRealtime();
    disposeClient(S.supa);
    S.supa = null;
    S.supaCfg = null;
    S.mode = 'local';
    S.sync = 'local';
    S.lastSig = '';
    S.lastRev = -1;
    S.nextSupaTry = 0;
    refreshState(true).then(function () {
      preserveAuthAcrossSwitch(keepAdmin, keepBoard);
      updateSyncPills();
      render();
    });
    toast('Supabase 연결을 해제했습니다 · 로컬 모드로 전환합니다');
    render();
  }

  async function copyUrl(target) {
    var url = target === 'admin' ? adminUrl() : subUrl();
    var ok = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(url);
        ok = true;
      }
    } catch (_) {}
    if (!ok) {
      try {
        var ta = document.createElement('textarea');
        ta.value = url;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch (_) {}
    }
    toast(ok ? (target === 'admin' ? '메인 태블릿 주소를 복사했습니다' : '서브 태블릿 주소를 복사했습니다') : '주소를 복사하지 못했습니다 · 길게 눌러 복사해 주세요', !ok);
  }

  // ====== 이벤트 ======
  function onClick(e) {
    var el = e.target.closest ? e.target.closest('[data-action]') : null;
    if (!el) return;
    var action = el.getAttribute('data-action');
    switch (action) {
      case 'overlay-close':
        if (e.target.classList && e.target.classList.contains('modal-overlay')) closeModal();
        break;
      case 'go-admin':
        S.page = 'admin';
        S.pin.input = '';
        S.pin.error = '';
        render();
        break;
      case 'start-order':
        startOrder();
        break;
      case 'go-welcome':
        goWelcome();
        break;
      case 'set-party':
        setParty(el.getAttribute('data-party'));
        break;
      case 'party-dec':
        if (!el.disabled) stepParty(-1);
        break;
      case 'party-inc':
        if (!el.disabled) stepParty(1);
        break;
      case 'confirm-party':
        confirmParty();
        break;
      case 'party-back':
        backFromParty();
        break;
      case 'edit-party':
        editParty();
        break;
      case 'set-cat':
        S.cat = el.getAttribute('data-cat');
        render();
        break;
      case 'add-item':
        onAddItem(el.getAttribute('data-id'));
        break;
      case 'inc-item':
        onAddItem(el.getAttribute('data-id'));
        break;
      case 'dec-item':
        onDecItem(el.getAttribute('data-id'));
        break;
      case 'remove-item':
        delete S.cart.items[el.getAttribute('data-id')];
        render();
        break;
      case 'clear-cart':
        S.cart.items = {};
        S.cart.customerName = '';
        S.nameError = false;
        render();
        break;
      case 'submit-order':
        if (!el.disabled) submitOrder();
        break;
      case 'close-modal':
        closeModal();
        break;
      case 'confirm-modal':
        runConfirm();
        break;
      case 'pin-key':
        onPinKey(el.getAttribute('data-key'));
        break;
      case 'pin-del':
        onPinDel();
        break;
      case 'pin-ok':
        submitPin();
        break;
      case 'pin-back':
        S.page = 'sub';
        S.pin.input = '';
        S.pin.error = '';
        render();
        break;
      case 'admin-tab':
        switchTab(el.getAttribute('data-tab'));
        break;
      case 'toggle-sound':
        toggleSound();
        break;
      case 'test-sound':
        getAudio();
        playChime('dingdong');
        toast('띵동! 소리 테스트');
        break;
      case 'open-board':
        S.page = 'board';
        render();
        break;
      case 'close-board':
        S.page = 'admin';
        S.adminTab = 'orders';
        render();
        break;
      case 'open-sub':
        try { window.open(basePath() + '?mode=sub', '_blank', 'noopener'); } catch (_) {}
        break;
      case 'order-status':
        changeOrderStatus(el.getAttribute('data-id'), el.getAttribute('data-status'));
        break;
      case 'order-cancel':
        askCancelOrder(el.getAttribute('data-id'));
        break;
      case 'recall-order':
        recallOrder(el.getAttribute('data-id'));
        break;
      case 'undo-last':
        undoLast();
        break;
      case 'restore-order':
        restoreOrder(el.getAttribute('data-id'));
        break;
      case 'toggle-recent':
        toggleRecent(el.getAttribute('data-group'));
        break;
      case 'toggle-soldout':
        onToggleSoldout(el.getAttribute('data-key'));
        break;
      case 'menu-delete':
        askDeleteMenu(el.getAttribute('data-key'));
        break;
      case 'menu-add':
        addMenuItem();
        break;
      case 'pick-icon':
        onPickIcon(el);
        break;
      case 'menu-save':
        saveMenu(false);
        break;
      case 'menu-revert':
        S.menuDraft = null;
        S.menuDirty = false;
        render();
        break;
      case 'save-booth':
        saveBooth();
        break;
      case 'save-pin':
        savePin();
        break;
      case 'supa-test':
        testSupabase();
        break;
      case 'supa-disconnect':
        disconnectSupabaseAction();
        break;
      case 'copy-url':
        copyUrl(el.getAttribute('data-target'));
        break;
      case 'reset-today':
        askResetToday();
        break;
      case 'reset-all':
        askResetAll();
        break;
      case 'lock-admin':
        lockAdmin(false);
        break;
      case 'toggle-bgm':
        toggleBgmDraft();
        break;
      case 'save-bgm':
        saveBgm();
        break;
      case 'clear-bgm':
        clearBgm();
        break;
      case 'bgm-toggle':
        toggleBgmPlay();
        break;
      case 'bgm-prev':
        bgmPrevTrack();
        break;
      case 'bgm-next':
        bgmNextTrack();
        break;
      case 'bgm-mute':
        toggleBgmMute();
        break;
    }
  }

  function onInput(e) {
    var t = e.target;
    var kind = t && t.getAttribute ? t.getAttribute('data-input') : null;
    if (!kind) return;
    var val = t.value;

    if (kind === 'cart-name') {
      S.cart.customerName = String(val).slice(0, 20);
      if (S.nameError && String(val).trim()) {
        S.nameError = false;
        var blk = document.querySelector('[data-name-block]');
        if (blk) blk.classList.remove('invalid', 'shake');
        t.setAttribute('aria-invalid', 'false');
      }
      return;
    }
    if (kind === 'supa-url') { S.supaUrlInput = String(val).slice(0, 200); return; }
    if (kind === 'supa-key') { S.supaKeyInput = String(val).slice(0, 300); return; }
    if (kind === 'bgm-url') { S.bgmUrlInput = String(val).slice(0, 500); updateBgmBadge(); return; }
    if (kind === 'bgm-volume') {
      S.bgmVolumeInput = clampBgmVolume(val);
      var vlab = document.querySelector('[data-bgm-vol-label]');
      if (vlab) vlab.textContent = S.bgmVolumeInput + '%';
      return;
    }
    if (kind === 'booth-name') { S.boothInput = String(val).slice(0, 24); return; }
    if (kind === 'pin-new') { S.pinNew = String(val).replace(/\D/g, '').slice(0, 8); return; }
    if (kind === 'pin-new2') { S.pinNew2 = String(val).replace(/\D/g, '').slice(0, 8); return; }
    if (kind === 'add-name') { S.addDraft.name = String(val).slice(0, 24); return; }
    if (kind === 'add-category') { S.addDraft.category = val === 'snack' ? 'snack' : 'drink'; return; }
    if (kind === 'add-temp') { S.addDraft.temp = val || null; return; }
    if (kind === 'add-stock') { S.addDraft.stock = String(val).replace(/\D/g, '').slice(0, 4); return; }

    // 메뉴 편집 필드
    if (kind === 'menu-name' || kind === 'menu-category' || kind === 'menu-temp' || kind === 'menu-stock') {
      var key = t.getAttribute('data-key');
      var item = draftFind(key);
      if (!item) return;
      if (kind === 'menu-name') item.name = String(val).slice(0, 24);
      else if (kind === 'menu-category') item.category = val === 'snack' ? 'snack' : 'drink';
      else if (kind === 'menu-temp') item.temp = val || null;
      else if (kind === 'menu-stock') {
        var digits = String(val).replace(/\D/g, '').slice(0, 4);
        if (t.value !== digits) t.value = digits;
        item.stock = digits === '' ? null : clampStock(digits);
      }
      refreshSaveBar();
    }
  }

  function onKeyDown(e) {
    if (S.modal && e.key === 'Escape') { closeModal(); return; }
    if (isPinScreen()) {
      if (/^[0-9]$/.test(e.key)) { onPinKey(e.key); e.preventDefault(); }
      else if (e.key === 'Backspace') { onPinDel(); e.preventDefault(); }
      else if (e.key === 'Enter') { submitPin(); e.preventDefault(); }
      else if (e.key === 'Escape' && S.page === 'admin' && S.subView) { S.page = 'sub'; render(); }
      return;
    }
    if (e.key === 'Enter' && e.target && e.target.id === 'add-name') {
      e.preventDefault();
      addMenuItem();
      return;
    }
    if (e.key === 'Enter' && e.target && e.target.getAttribute && e.target.getAttribute('data-input') === 'cart-name') {
      e.preventDefault();
      submitOrder();
    }
  }

  var binded = false;
  function bindEvents() {
    if (binded) return;
    binded = true;
    document.addEventListener('click', onClick);
    document.addEventListener('input', onInput);
    document.addEventListener('change', onInput);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('storage', function (e) {
      if (S.mode === 'local' && (e.key === STORAGE_KEY || e.key === null)) refreshState(false);
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') { requestWakeLock(); pollTick(); }
    });
    window.addEventListener('online', function () { pollTick(); });
  }

  // ====== 화면 꺼짐 방지 (지원 기기에서만) ======
  var wakeLock = null;
  async function requestWakeLock() {
    try {
      if ('wakeLock' in navigator && document.visibilityState === 'visible' && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', function () { wakeLock = null; });
      }
    } catch (_) {}
  }

  async function pollTick() {
    if (S.mode === 'supabase') {
      await refreshState(false);
      return;
    }
    // 로컬 모드이지만 Supabase 설정이 있으면 30초마다 재연결 시도
    // (SQL 스키마 실행 직후 재접속 없이 자동으로 실시간 연동으로 넘어갑니다)
    var cfg = activeCfg();
    if (cfg.url && cfg.key && supaLibReady() && Date.now() >= (S.nextSupaTry || 0)) {
      S.nextSupaTry = Date.now() + SUPA_RETRY_MS;
      var res = await connectSupabase(cfg);
      if (res.ok) {
        S.mode = 'supabase';
        S.sync = 'supabase';
        S.lastSig = '';
        S.lastRev = -1;
        await refreshState(true);
        startRealtime();
        updateSyncPills();
        render();
        return;
      }
    }
    await refreshState(false);
  }

  // ====== 부팅 ======
  async function boot() {
    var p = new URLSearchParams(location.search);
    var modeParam = String(p.get('mode') || 'sub').toLowerCase();
    S.page = modeParam === 'admin' ? 'admin' : modeParam === 'board' ? 'board' : 'sub';
    try { S.soundOn = localStorage.getItem(SOUND_KEY) !== '0'; } catch (_) { S.soundOn = true; }

    // 1) Supabase 설정이 있으면 연결 시도 → 실패/미설정이면 조용히 로컬 모드
    var cfg = activeCfg();
    if (cfg.url && cfg.key && supaLibReady()) {
      var res = await connectSupabase(cfg);
      if (res.ok) { S.mode = 'supabase'; S.sync = 'supabase'; }
      else { S.mode = 'local'; S.sync = 'local'; S.nextSupaTry = Date.now() + SUPA_RETRY_MS; }
    } else {
      S.mode = 'local';
      S.sync = 'local';
    }
    await refreshState(true);
    if (S.mode === 'supabase') startRealtime();

    // 세션(탭) 동안만 유지되는 관리자 인증 복원
    try {
      S.adminPin = sessionStorage.getItem(ADMIN_PIN_KEY) || '';
      S.boardPin = sessionStorage.getItem(BOARD_PIN_KEY) || '';
    } catch (_) {}
    var pinHash = currentPinHash();
    if (S.adminPin && S.adminPin !== pinHash) { S.adminPin = ''; try { sessionStorage.removeItem(ADMIN_PIN_KEY); } catch (_) {} }
    if (S.boardPin && S.boardPin !== pinHash) { S.boardPin = ''; try { sessionStorage.removeItem(BOARD_PIN_KEY); } catch (_) {} }

    bindEvents();
    render();
    setInterval(pollTick, POLL_MS);
    setInterval(tickClock, 250);
    requestWakeLock();
    window.addEventListener('pointerdown', function () {
      getAudio();
      // 호출 현황판: 첫 터치(어디든)에 맞춰 브라우저 자동재생 잠금을 풀고 BGM을 시작합니다
      if (S.page === 'board' && bgm.mounted && bgm.ready && bgm.player && !bgm.playing) {
        bgm.userStarted = true;
        bgm.statusOverride = '';
        try { bgm.player.playVideo(); } catch (_) {}
        updateBgmUi();
      }
    }, { passive: true });
    window.addEventListener('click', function () { getAudio(); }, { passive: true });
  }

  // 테스트 · 디버그용 훅
  window.__festivalKiosk = {
    version: '2.0.0',
    getState: function () { return S.state; },
    getUI: function () {
      return {
        page: S.page, subView: S.subView, partyFrom: S.partyFrom, adminTab: S.adminTab,
        mode: S.mode, sync: S.sync, partySize: S.cart.partySize, cart: S.cart,
        adminPinSet: !!S.adminPin, modal: S.modal ? S.modal.kind : null, menuDirty: S.menuDirty,
        nameError: !!S.nameError, chimeCount: S.chimeCount || 0, lastChimeAt: S.lastChimeAt || 0,
        soundOn: !!S.soundOn, supaSource: activeCfg().source,
        undoOpen: !!S.undoToast, undoText: S.undoToast ? S.undoToast.text : '',
        recentOpen: { picked: !!S.recentOpen.picked, cancelled: !!S.recentOpen.cancelled },
      };
    },
    getConfig: function () { return activeCfg(); },
    playChime: playChime,
    sha256Hex: sha256Hex,
    parseYouTubeUrl: parseYouTubeUrl,
    getBgm: function () {
      return {
        mounted: !!bgm.mounted, state: bgm.state, playing: !!bgm.playing, ready: !!bgm.ready,
        kind: bgm.kind, listId: bgm.listId, videoId: bgm.videoId, volume: bgm.volume,
        muted: !!bgm.muted, ducked: !!bgm.ducked, statusText: bgmStatusText(),
        statusOverride: bgm.statusOverride || '', errStreak: bgm.errStreak || 0,
        errorCode: bgm.lastErrorCode || 0, apiState: bgm.apiState, sig: bgm.sig,
      };
    },
    getBgmDraft: function () { return { url: S.bgmUrlInput, enabled: S.bgmEnabledInput, volume: S.bgmVolumeInput }; },
    duckBgm: duckBgm,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
