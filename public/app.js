/* ============================================================
   축제 부스 키오스크 · app.js (프레임워크 없는 단일 파일)
   ------------------------------------------------------------
   · 서브 태블릿 (/?mode=sub)   : 환영 → 주문 → 주문번호(완료)
   · 메인 태블릿 (/?mode=admin) : PIN 잠금 → 주문 관리 / 메뉴·품절 / 통계·설정
   · 호출 현황판 (/?mode=board) : 준비 중 / 완료 호출 번호 전광판
   · 모든 메뉴는 무료 배부 — 가격·결제 UI 없이 주문번호 중심으로 동작합니다.
   · Cloudflare Pages Functions + D1 (/api/*) 이 있으면 자동으로 클라우드 동기화,
     없으면(정적 서버·오프라인) localStorage + BroadcastChannel 로 로컬 동작합니다.
   ============================================================ */
(function () {
  'use strict';

  // ====== 상수 ======
  var STORAGE_KEY = 'festival-kiosk-v1';
  var SOUND_KEY = 'festival-kiosk-sound';
  var ADMIN_PIN_KEY = 'festival-kiosk-admin-pin';
  var BOARD_PIN_KEY = 'festival-kiosk-board-pin';
  var CHANNEL_NAME = 'festival-kiosk-sync';
  var POLL_MS = 1500;
  var AUTO_RESET_SEC = 8;
  var DEFAULT_BOOTH = '축제 부스';
  var DEFAULT_PIN = '1234';
  var TEMPS = [null, 'ICE', 'HOT', 'ICE · HOT'];
  var TRANSITIONS = {
    new: ['making', 'cancelled'],
    making: ['done', 'new', 'cancelled'],
    done: ['picked_up', 'making', 'cancelled'],
    picked_up: ['done'],
    cancelled: [],
  };
  var STATUS_LABEL = { new: '대기중', making: '제조중', done: '완료', picked_up: '수령완료', cancelled: '취소' };
  var TYPE_LABEL = { dine_in: '먹고가기', takeout: '포장하기' };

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
    takeout: ic('<path d="M6 8h12l1 12H5L6 8Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>'),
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
    download: ic('<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>'),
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
    alert: ic('<path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/>'),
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
  function cleanMemo(v) {
    if (typeof v !== 'string') return '';
    return v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30);
  }
  function clampStock(v) {
    if (v === '' || v === null || v === undefined) return null;
    var n = Number(v);
    if (!Number.isFinite(n)) return null;
    return Math.max(0, Math.min(9999, Math.floor(n)));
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
  // GitHub Pages 프로젝트 하위 경로(/key_o_sc/)에서도 안전하도록 항상 디렉터리 경로로 정규화합니다.
  function basePath() {
    var p = location.pathname || '/';
    p = p.replace(/\/index\.html?$/i, '/');
    if (p.charAt(p.length - 1) !== '/') p += '/';
    return p;
  }
  function apiUrl(path) {
    return basePath() + String(path || '').replace(/^\/+/, '');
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

  // ====== 상태 ======
  var S = {
    mode: 'local',
    sync: 'local',
    state: null,
    lastRev: -1,
    page: 'sub',
    subView: 'welcome',
    cart: { type: 'dine_in', items: {}, memo: '' },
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

  // ====== 로컬 백엔드 (localStorage · 서버 없이 동작) ======
  function seedMenu() {
    return [
      { id: 'icetea', name: '아이스티', category: 'drink', icon: 'icetea', temp: 'ICE', price: 0, soldOut: false, stock: null, sort: 1 },
      { id: 'choco', name: '초코라떼', category: 'drink', icon: 'choco', temp: 'ICE · HOT', price: 0, soldOut: false, stock: null, sort: 2 },
      { id: 'strawberry', name: '딸기라떼', category: 'drink', icon: 'strawberry', temp: 'ICE', price: 0, soldOut: false, stock: null, sort: 3 },
      { id: 'puffed', name: '뻥튀기', category: 'snack', icon: 'puffed', temp: null, price: 0, soldOut: false, stock: null, sort: 4 },
      { id: 'gummy', name: '하리보', category: 'snack', icon: 'gummy', temp: null, price: 0, soldOut: false, stock: null, sort: 5 },
    ];
  }
  function localRead() {
    var s = null;
    try { s = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch (_) { s = null; }
    if (!s || !Array.isArray(s.menu) || !Array.isArray(s.orders)) {
      s = { rev: 1, boothName: DEFAULT_BOOTH, pin: DEFAULT_PIN, menu: seedMenu(), orders: [], counter: { day: todayKst(), lastNo: 0 } };
      localWrite(s);
    }
    if (!s.counter) s.counter = { day: todayKst(), lastNo: 0 };
    if (!s.pin) s.pin = DEFAULT_PIN;
    if (!s.boothName) s.boothName = DEFAULT_BOOTH;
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
      menu: s.menu.slice().sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); }),
      orders: orders,
    };
  }
  function localVerifyPin(pin) { return String(pin) === String(localRead().pin); }

  function localCreateOrder(payload) {
    var s = localRead();
    var type = payload.type === 'takeout' ? 'takeout' : payload.type === 'dine_in' ? 'dine_in' : null;
    if (!type) throw new ApiError(400, '주문 유형이 올바르지 않습니다.');
    var items = Array.isArray(payload.items) ? payload.items : [];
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
    var menuById = new Map(s.menu.map(function (m) { return [m.id, m]; }));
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

    var now = new Date().toISOString();
    lines.forEach(function (line) {
      var m = menuById.get(line.id);
      if (m.stock !== null) {
        m.stock = Math.max(0, m.stock - line.qty);
        if (m.stock <= 0) m.soldOut = true;
      }
    });
    var today = todayKst();
    if (!s.counter || s.counter.day !== today) s.counter = { day: today, lastNo: 0 };
    s.counter.lastNo += 1;
    var order = {
      id: 'ord_' + uid(), orderNo: s.counter.lastNo, day: today, type: type, status: 'new',
      items: lines, totalQty: totalQty, totalPrice: 0, memo: cleanMemo(payload.memo),
      createdAt: now, updatedAt: now, doneAt: null, pickedUpAt: null,
    };
    s.orders.push(order);
    s.rev += 1;
    localWrite(s);
    return { ok: true, order: order, rev: s.rev };
  }

  function localPatchOrder(id, status) {
    var s = localRead();
    var o = s.orders.find(function (x) { return x.id === id; });
    if (!o) throw new ApiError(404, '주문을 찾을 수 없습니다.');
    if (o.status === status) return { ok: true, order: o, rev: s.rev };
    var allowed = TRANSITIONS[o.status] || [];
    if (allowed.indexOf(status) === -1) throw new ApiError(409, '현재 상태에서는 그 상태로 변경할 수 없습니다.');
    var now = new Date().toISOString();
    if (status === 'done') o.doneAt = now;
    if (status === 'picked_up') o.pickedUpAt = now;
    if (status === 'new' || status === 'making') { o.doneAt = null; o.pickedUpAt = null; }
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
      var name = cleanMemo(it.name).slice(0, 24);
      if (!name) throw new ApiError(400, (i + 1) + '번째 메뉴의 이름이 비어 있습니다.');
      var id = it.id && /^[a-z0-9_-]{1,32}$/i.test(it.id) && !seen[it.id] ? it.id : 'item_' + uid().slice(0, 8);
      while (seen[id]) id = 'item_' + uid().slice(0, 8);
      seen[id] = true;
      var category = it.category === 'snack' ? 'snack' : 'drink';
      return {
        id: id, name: name, category: category,
        icon: ICONS[it.icon] ? it.icon : (category === 'drink' ? 'cup' : 'snack'),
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
    if (body.boothName !== undefined) {
      var bn = cleanMemo(body.boothName).slice(0, 24);
      if (!bn) throw new ApiError(400, '부스 이름을 입력해 주세요.');
      s.boothName = bn;
    }
    if (body.newPin !== undefined && body.newPin !== null && body.newPin !== '') {
      var np = String(body.newPin).trim();
      if (!/^\d{4,8}$/.test(np)) throw new ApiError(400, 'PIN은 숫자 4~8자리로 입력해 주세요.');
      s.pin = np;
    }
    s.rev += 1;
    localWrite(s);
    return { ok: true, rev: s.rev, boothName: s.boothName };
  }

  function localReset() {
    var s = localRead();
    s.orders = [];
    s.counter = { day: todayKst(), lastNo: 0 };
    s.rev += 1;
    localWrite(s);
    return { ok: true, rev: s.rev };
  }

  // ====== API 계층 (cloud ↔ local) ======
  async function cloudFetch(url, opts) {
    opts = opts || {};
    var headers = {};
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.pin !== undefined) headers['X-Admin-Pin'] = opts.pin;
    var res;
    try {
      res = await fetch(apiUrl(url), {
        method: opts.method || 'GET',
        headers: headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        cache: 'no-store',
      });
    } catch (_) {
      throw new ApiError(0, '네트워크 연결을 확인해 주세요.', 'NETWORK');
    }
    var data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (!res.ok || !data || data.ok === false) {
      throw new ApiError(res.status, (data && data.error) || '요청 실패 (' + res.status + ')', data && data.code);
    }
    return data;
  }

  function isStaticGitHubPages() {
    // GitHub Pages(정적 호스팅)에는 /api/* Functions가 없으므로 불필요한 404 요청을 보내지 않고 바로 로컬 모드로 동작합니다.
    return /\.github\.io$/i.test(location.hostname || '');
  }

  async function detectBackend() {
    if (isStaticGitHubPages()) {
      S.mode = 'local';
      S.sync = 'local';
      return;
    }
    try {
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 2500);
      var res = await fetch(apiUrl('api/health'), { cache: 'no-store', signal: ctrl.signal, headers: { Accept: 'application/json' } });
      clearTimeout(timer);
      var ct = res.headers.get('content-type') || '';
      if (res.ok && ct.indexOf('application/json') !== -1) {
        var j = await res.json();
        if (j && j.ok && j.db) { S.mode = 'cloud'; S.sync = 'cloud'; return; }
      }
    } catch (_) {}
    S.mode = 'local';
    S.sync = 'local';
  }

  async function verifyPin(pin) {
    if (!pin) return false;
    if (S.mode === 'local') return localVerifyPin(pin);
    try {
      var j = await cloudFetch('/api/admin/verify', { method: 'POST', body: { pin: pin } });
      return !!(j && j.ok);
    } catch (e) {
      if (e && e.status === 401) return false;
      throw e;
    }
  }

  async function refreshState(full) {
    try {
      if (S.mode === 'cloud') {
        var url = apiUrl('api/state') + (!full && S.lastRev >= 0 ? '?since=' + S.lastRev : '');
        var res = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error('state ' + res.status);
        var data = await res.json();
        if (data && data.unchanged) {
          if (S.sync !== 'cloud') { S.sync = 'cloud'; render(); }
          return true;
        }
        S.sync = 'cloud';
        applyState(data);
        return true;
      } else {
        var view = localViewState();
        S.sync = 'local';
        if (view.rev !== S.lastRev) applyState(view);
        return true;
      }
    } catch (_) {
      if (S.mode === 'cloud' && S.sync !== 'reconnecting') {
        S.sync = 'reconnecting';
        updateSyncPills();
      }
      return false;
    }
  }

  function normalizeState(d) {
    return {
      rev: Number(d.rev) || 0,
      day: d.day || todayKst(),
      boothName: d.boothName || DEFAULT_BOOTH,
      menu: (d.menu || [])
        .map(function (m) {
          return {
            id: m.id, name: m.name, category: m.category || 'drink', icon: m.icon || 'cup', temp: m.temp || null,
            price: Number(m.price) || 0, soldOut: !!m.soldOut,
            stock: m.stock === null || m.stock === undefined ? null : Number(m.stock), sort: Number(m.sort) || 0,
          };
        })
        .sort(function (a, b) { return a.sort - b.sort; }),
      orders: (d.orders || []).map(function (o) {
        return Object.assign({}, o, {
          orderNo: Number(o.orderNo), totalQty: Number(o.totalQty),
          items: Array.isArray(o.items) ? o.items : [], memo: o.memo || '',
        });
      }),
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

    if (prev) {
      var prevIds = {};
      prev.orders.forEach(function (o) { prevIds[o.id] = true; });
      var prevDone = {};
      prev.orders.forEach(function (o) { if (o.status === 'done') prevDone[o.id] = true; });

      var newOrders = S.state.orders.filter(function (o) { return !prevIds[o.id] && o.status === 'new'; });
      var newlyDone = S.state.orders.filter(function (o) { return o.status === 'done' && !prevDone[o.id]; });

      if (newOrders.length && S.page === 'admin') {
        newOrders.forEach(function (o) {
          S.pulseIds[o.id] = true;
          setTimeout(function () { delete S.pulseIds[o.id]; }, 3200);
        });
        playChime('new');
      }
      if (newlyDone.length) {
        if (S.page === 'admin' || S.page === 'board') playChime('done');
        if (S.page === 'sub' && S.subView === 'complete' && newlyDone.some(function (o) { return o.id === S.activeOrderId; })) {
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
    var dineIn = active.filter(function (o) { return o.type === 'dine_in'; }).length;
    var takeout = active.filter(function (o) { return o.type === 'takeout'; }).length;
    var totalQty = 0;
    var itemMap = {};
    active.forEach(function (o) {
      totalQty += o.totalQty;
      o.items.forEach(function (it) {
        if (!itemMap[it.id]) itemMap[it.id] = { id: it.id, name: it.name, qty: 0 };
        itemMap[it.id].qty += it.qty;
      });
    });
    var perItem = Object.keys(itemMap).map(function (k) { return itemMap[k]; }).sort(function (a, b) {
      return b.qty - a.qty || a.name.localeCompare(b.name, 'ko');
    });
    return { todayOrders: todayOrders, activeCount: active.length, dineIn: dineIn, takeout: takeout, totalQty: totalQty, perItem: perItem, byStatus: byStatus };
  }

  // ====== 사운드 (Web Audio API) ======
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
    } catch (_) { return null; }
    return audioCtx;
  }
  function tone(ctx, freq, delay, dur, type, peak) {
    var t0 = ctx.currentTime + delay;
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(peak || 0.14, t0 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.04);
  }
  function playChime(kind) {
    if (!S.soundOn) return;
    var ctx = getAudio();
    if (!ctx) return;
    try {
      if (kind === 'new') {
        tone(ctx, 659.25, 0, 0.22, 'sine', 0.12);
        tone(ctx, 880.0, 0.13, 0.22, 'sine', 0.12);
        tone(ctx, 1046.5, 0.26, 0.42, 'sine', 0.14);
      } else if (kind === 'done') {
        tone(ctx, 987.77, 0, 0.3, 'triangle', 0.12);
        tone(ctx, 1318.51, 0.18, 0.5, 'triangle', 0.12);
        tone(ctx, 1318.51, 0.62, 0.5, 'triangle', 0.1);
      }
    } catch (_) {}
  }

  // ====== 완료 화면 타이머 ======
  function syncCompleteScreen() {
    if (S.page !== 'sub' || S.subView !== 'complete') return;
    var order = S.state.orders.find(function (o) { return o.id === S.activeOrderId; });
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
  function syncPill(onLight) {
    var cls = S.sync === 'cloud' ? 'cloud' : S.sync === 'reconnecting' ? 'reconnecting' : 'local';
    var short = S.sync === 'cloud' ? 'D1 실시간 동기화' : S.sync === 'reconnecting' ? '재연결 중…' : '로컬 테스트 모드';
    var title = S.sync === 'cloud' ? 'Cloudflare D1과 실시간 동기화 중' : S.sync === 'reconnecting' ? '서버에 다시 연결하는 중입니다' : '이 태블릿의 localStorage에만 저장됩니다';
    return '<span class="sync-pill ' + cls + (onLight ? ' on-light' : '') + '" data-sync-pill title="' + esc(title) + '"><span class="dot"></span><span data-sync-label>' + esc(short) + '</span></span>';
  }
  function updateSyncPills() {
    var cls = S.sync === 'cloud' ? 'cloud' : S.sync === 'reconnecting' ? 'reconnecting' : 'local';
    var short = S.sync === 'cloud' ? 'D1 실시간 동기화' : S.sync === 'reconnecting' ? '재연결 중…' : '로컬 테스트 모드';
    var pills = document.querySelectorAll('[data-sync-pill]');
    for (var i = 0; i < pills.length; i++) {
      pills[i].classList.remove('cloud', 'local', 'reconnecting');
      pills[i].classList.add(cls);
      var lbl = pills[i].querySelector('[data-sync-label]');
      if (lbl) lbl.textContent = short;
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
      '      <button class="admin-gear" data-action="go-admin" aria-label="관리자 모드" title="관리자 모드 (스태프 PIN)">' + UI.gear + '</button>' +
      '    </div>' +
      '  </header>' +
      '  <main class="welcome-main">' +
      '    <div class="welcome-eyebrow">FESTIVAL BOOTH · FREE</div>' +
      '    <h1 class="welcome-title">' + esc(st.boothName) + ' <span>키오스크</span></h1>' +
      '    <p class="welcome-sub">먹고 갈지, 포장할지만 골라 주세요.<br>주문번호를 받아 <b>카운터에서 불러드려요</b> · 모든 메뉴 <b>무료</b></p>' +
      '    <div class="welcome-divider"></div>' +
      '    <div class="cta-grid">' +
      '      <button class="cta-card cta-dine" data-action="choose-type" data-type="dine_in">' +
      '        <span class="cta-icon">' + UI.dine + '</span>' +
      '        <span class="cta-text"><span class="cta-en">DINE-IN</span><span class="cta-title">먹고가기</span><span class="cta-desc">부스에서 바로 먹을게요</span></span>' +
      '        <span class="cta-arrow">' + UI.arrowRight + '</span>' +
      '      </button>' +
      '      <button class="cta-card cta-takeout" data-action="choose-type" data-type="takeout">' +
      '        <span class="cta-icon">' + UI.takeout + '</span>' +
      '        <span class="cta-text"><span class="cta-en">TAKE-OUT</span><span class="cta-title">포장하기</span><span class="cta-desc">포장해서 가져갈게요</span></span>' +
      '        <span class="cta-arrow">' + UI.arrowRight + '</span>' +
      '      </button>' +
      '    </div>' +
      '    <div class="welcome-foot">' + UI.gift + ' 무료 배부 · 주문번호 순서대로 준비합니다</div>' +
      '  </main>' +
      '</div>'
    );
  }

  function menuCard(m) {
    var qty = S.cart.items[m.id] || 0;
    var out = isUnavailable(m);
    var hot = m.temp === 'HOT';
    var stockTag = '';
    if (m.stock !== null && !out) {
      stockTag = '<span class="menu-stock' + (m.stock <= 3 ? ' low' : '') + '">남은 ' + m.stock + '개</span>';
    }
    return (
      '<button class="menu-card' + (qty > 0 ? ' in-cart' : '') + (out ? ' soldout' : '') + '" data-action="add-item" data-id="' + esc(m.id) + '"' + (out ? ' aria-disabled="true"' : '') + '>' +
      '  <div class="menu-art art-' + esc(safeIcon(m)) + '">' + iconSvg(m.icon) + '</div>' +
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

    var typeLabel = TYPE_LABEL[S.cart.type] || TYPE_LABEL.dine_in;
    var typeDesc = S.cart.type === 'takeout' ? '포장해서 가져가요' : '부스에서 먹고 가요';
    var listHtml = entries.length
      ? rows
      : '<div class="cart-empty"><span class="ico">' + UI.takeout + '</span><span>왼쪽 메뉴를 눌러<br>주문 내역을 담아 주세요</span></div>';

    return (
      '<aside class="cart-panel">' +
      '  <div class="cart-head">' +
      '    <div class="cart-title">주문 내역<span class="cart-en">ORDER</span> <span class="cart-count-pill" data-cart-count>' + totalQty + '</span></div>' +
      '    <button class="cart-clear" data-action="clear-cart"' + (entries.length ? '' : ' disabled') + '>비우기</button>' +
      '  </div>' +
      '  <div class="cart-type-line"><span class="badge badge-type type-' + S.cart.type + '">' + typeLabel + '</span><span>' + typeDesc + '</span></div>' +
      '  <div class="cart-list" data-scroll="cart">' + listHtml + '</div>' +
      '  <div class="cart-note">' + UI.user + '<input type="text" data-input="cart-memo" data-focus-key="cart-memo" maxlength="30" placeholder="닉네임 · 메모 (선택)  예: 민수 2반" value="' + esc(S.cart.memo) + '" autocomplete="off"></div>' +
      '  <div class="cart-summary"><span class="lbl">총 수량</span><span class="cart-total-qty" data-cart-total>' + totalQty + '<small>개</small></span></div>' +
      '  <button class="cart-submit" data-action="open-confirm"' + (!entries.length || hasBlocked ? ' disabled' : '') + '>주문 접수하기 ' + UI.arrowRight + '</button>' +
      '  <div class="cart-hint">' + (hasBlocked ? '품절·재고 부족 메뉴를 빼야 접수할 수 있어요' : '무료 배부 · 접수 후 주문번호가 발급됩니다') + '</div>' +
      '</aside>'
    );
  }

  function viewOrder() {
    var st = S.state;
    var menu = st.menu;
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
      '      <div class="type-switch">' +
      '        <button class="' + (S.cart.type === 'dine_in' ? 'active' : '') + '" data-action="set-type" data-type="dine_in">' + UI.dine + '먹고가기</button>' +
      '        <button class="' + (S.cart.type === 'takeout' ? 'active' : '') + '" data-action="set-type" data-type="takeout">' + UI.takeout + '포장하기</button>' +
      '      </div>' +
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
    if (status === 'done') return { cls: 'done', label: '완료! 카운터로 오세요', msg: '무료 배부 · <b>주문번호를 확인하고 카운터로 와 주세요</b>' };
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
    var order = st.orders.find(function (o) { return o.id === S.activeOrderId; });
    var status = order ? order.status : 'missing';
    var info = completeStatusInfo(status);
    var noHtml = order ? '<span class="hash">#</span>' + pad3(order.orderNo) : '#---';
    var chips = '';
    if (order) {
      chips += order.items.map(function (it) {
        return '<span class="complete-chip">' + esc(it.name) + ' <b>×' + it.qty + '</b></span>';
      }).join('');
      chips += '<span class="complete-chip total">총 <b>' + order.totalQty + '개</b></span>';
      if (order.memo) chips += '<span class="complete-chip memo">메모 · ' + esc(order.memo) + '</span>';
    }
    var typeBadge = order ? '<span class="badge badge-type type-' + order.type + '">' + (TYPE_LABEL[order.type] || '') + '</span>' : '';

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
      '    <div class="pin-hint">초기 PIN은 <b>1234</b> · 관리자 통계·설정 탭에서 변경할 수 있어요</div>' +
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
    var items = o.items.map(function (it) {
      return '<div class="kcard-item"><span>' + esc(it.name) + '</span><b>×' + it.qty + '</b></div>';
    }).join('');
    var memo = o.memo ? '<div class="kcard-memo">' + UI.user + '<span>' + esc(o.memo) + '</span></div>' : '';
    var typeBadge = '<span class="badge badge-type type-' + o.type + '">' + (TYPE_LABEL[o.type] || '') + '</span>';
    var actions = '';
    if (o.status === 'new') {
      actions =
        '<button class="kbtn kbtn-start grow" data-action="order-status" data-id="' + esc(o.id) + '" data-status="making">' + UI.play + '제조 시작</button>' +
        '<button class="kbtn kbtn-cancel sm" data-action="order-cancel" data-id="' + esc(o.id) + '">취소</button>';
    } else if (o.status === 'making') {
      actions =
        '<button class="kbtn kbtn-done grow" data-action="order-status" data-id="' + esc(o.id) + '" data-status="done">' + UI.bell + '완료 · 호출</button>' +
        '<button class="kbtn kbtn-undo sm" data-action="order-status" data-id="' + esc(o.id) + '" data-status="new" aria-label="대기로 되돌리기" title="대기로 되돌리기">' + UI.undo + '</button>' +
        '<button class="kbtn kbtn-cancel sm" data-action="order-cancel" data-id="' + esc(o.id) + '">취소</button>';
    } else if (o.status === 'done') {
      actions =
        '<button class="kbtn kbtn-pickup grow" data-action="order-status" data-id="' + esc(o.id) + '" data-status="picked_up">' + UI.check + '수령 완료</button>' +
        '<button class="kbtn kbtn-call sm" data-action="recall-order" data-id="' + esc(o.id) + '">' + UI.bell + '재호출</button>' +
        '<button class="kbtn kbtn-undo sm" data-action="order-status" data-id="' + esc(o.id) + '" data-status="making" aria-label="제조중으로 되돌리기" title="제조중으로 되돌리기">' + UI.undo + '</button>';
    }
    var oldDay = o.day !== S.state.day ? ' · ' + esc(o.day.slice(5)) + ' 주문' : '';
    return (
      '<article class="kcard no-' + o.status + (S.pulseIds[o.id] ? ' pulse' : '') + '" data-order-id="' + esc(o.id) + '">' +
      '  <div class="kcard-top"><span class="kcard-no">#' + pad3(o.orderNo) + '</span>' + typeBadge + '<span class="kcard-elapsed ' + cls + '" data-elapsed="' + esc(o.createdAt) + '">' + elapsedText(o.createdAt) + '</span></div>' +
      memo +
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

  function adminOrdersTab(stats) {
    var st = S.state;
    var colNew = st.orders.filter(function (o) { return o.status === 'new'; }).sort(function (a, b) { return a.orderNo - b.orderNo; });
    var colMaking = st.orders.filter(function (o) { return o.status === 'making'; }).sort(function (a, b) { return a.orderNo - b.orderNo; });
    var colDone = st.orders.filter(function (o) { return o.status === 'done'; }).sort(function (a, b) { return a.orderNo - b.orderNo; });
    return (
      '<div class="kanban">' +
      kcol('new', '대기', 'NEW', colNew, '새 주문을 기다리는 중입니다', '') +
      kcol('making', '제조중', 'MAKING', colMaking, '제조 중인 주문이 없습니다', '') +
      kcol('done', '완료', 'DONE', colDone, '호출 중인 주문이 없습니다', '오늘 수령 완료 ' + stats.byStatus.picked_up + '건 · 취소 ' + stats.byStatus.cancelled + '건') +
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
    return (
      '<div class="ma-row' + (sold ? ' sold' : '') + '" data-menu-row="' + esc(key) + '">' +
      '  <div class="ma-art art-' + icon + '">' + iconSvg(m.icon) + '</div>' +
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

  function adminStatsTab(stats) {
    var st = S.state;
    var total = stats.activeCount;
    var dinePct = total ? Math.round((stats.dineIn / total) * 100) : 0;
    var takePct = total ? 100 - dinePct : 0;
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

    return (
      '<div class="stats-grid">' +
      '  <section class="scard">' +
      '    <div class="scard-title">' + UI.chart + '오늘 현황 <span class="sub">' + esc(st.day) + ' (KST)</span></div>' +
      '    <div class="scard-body">' +
      '      <div class="stat-big"><span class="num">' + total + '</span><span class="unit">건</span><span class="cap">오늘 총 주문 · 취소 제외</span></div>' +
      '      <div class="split-bar"><i class="dine" style="width:' + dinePct + '%"></i><i class="takeout" style="width:' + takePct + '%"></i></div>' +
      '      <div class="split-legend"><span><i class="dine"></i>먹고가기 <b>' + stats.dineIn + '</b></span><span><i class="takeout"></i>포장하기 <b>' + stats.takeout + '</b></span></div>' +
      '      <div class="status-chips">' +
      '        <span class="status-chip c-new">대기 <b>' + stats.byStatus.new + '</b></span>' +
      '        <span class="status-chip c-making">제조중 <b>' + stats.byStatus.making + '</b></span>' +
      '        <span class="status-chip c-done">완료 <b>' + stats.byStatus.done + '</b></span>' +
      '        <span class="status-chip c-picked">수령완료 <b>' + stats.byStatus.picked_up + '</b></span>' +
      '        <span class="status-chip c-cancelled">취소 <b>' + stats.byStatus.cancelled + '</b></span>' +
      '      </div>' +
      '      <div class="stat-line"><span>총 배부 수량</span><b>' + stats.totalQty + '개</b></div>' +
      '    </div>' +
      '  </section>' +
      '  <section class="scard">' +
      '    <div class="scard-title">' + UI.bar + '메뉴별 주문 수량 <span class="sub">오늘 · 취소 제외</span></div>' +
      '    <div class="scard-body">' + bars + '</div>' +
      '  </section>' +
      '  <section class="scard">' +
      '    <div class="scard-title">' + UI.download + '주문 데이터 CSV</div>' +
      '    <div class="scard-body">' +
      '      <p class="csv-desc">오늘 주문 전체를 <b>UTF-8(BOM) CSV</b>로 내려받습니다.<br><b>주문번호 · 시각 · 유형 · 메뉴 · 총수량 · 상태 · 메모</b><br>Excel에서 바로 열어도 한글이 깨지지 않아요.</p>' +
      '      <div class="csv-meta"><span>오늘 주문</span><b>' + stats.todayOrders.length + '행</b></div>' +
      '      <div class="csv-meta"><span>파일 이름</span><b>festival-kiosk-orders-' + esc(st.day) + '.csv</b></div>' +
      '      <button class="btn btn-charcoal csv-btn" data-action="export-csv"' + (stats.todayOrders.length ? '' : ' disabled') + '>' + UI.download + '오늘 주문 CSV 다운로드</button>' +
      '    </div>' +
      '  </section>' +
      '  <section class="scard">' +
      '    <div class="scard-title">' + UI.store + '부스 이름</div>' +
      '    <div class="scard-body">' +
      '      <p class="csv-desc">환영 화면 · 주문 화면 · 현황판에 표시되는 이름입니다.</p>' +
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
      '      <p class="csv-desc">관리자 모드와 호출 현황판을 잠그는 PIN입니다. <b>초기 PIN은 1234</b>, 숫자 4~8자리.</p>' +
      '      <div class="pin-fields">' +
      '        <input class="input" type="password" inputmode="numeric" data-input="pin-new" data-focus-key="pin-new" maxlength="8" placeholder="새 PIN" value="' + esc(S.pinNew) + '" autocomplete="off">' +
      '        <input class="input" type="password" inputmode="numeric" data-input="pin-new2" data-focus-key="pin-new2" maxlength="8" placeholder="새 PIN 확인" value="' + esc(S.pinNew2) + '" autocomplete="off">' +
      '      </div>' +
      '      <button class="btn btn-charcoal" data-action="save-pin">PIN 변경</button>' +
      '      <p class="field-hint">PIN을 바꾸면 관리자 모드가 새 PIN으로 다시 잠깁니다.</p>' +
      '    </div>' +
      '  </section>' +
      '  <section class="scard warn-card">' +
      '    <div class="scard-title">' + UI.link + '태블릿 주소 · 초기화</div>' +
      '    <div class="scard-body">' +
      '      <div class="url-row"><span class="u-lbl">서브 태블릿</span><code>' + esc(subUrl()) + '</code><button class="btn btn-soft" data-action="copy-url" data-target="sub">' + UI.copy + '복사</button></div>' +
      '      <div class="url-row"><span class="u-lbl">메인 태블릿</span><code>' + esc(adminUrl()) + '</code><button class="btn btn-soft" data-action="copy-url" data-target="admin">' + UI.copy + '복사</button></div>' +
      '      <p class="field-hint">두 태블릿 모두 같은 주소를 열면 실시간으로 동기화됩니다.</p>' +
      '      <div class="danger-row">' +
      '        <button class="btn btn-danger-ghost" data-action="reset-orders">' + UI.trash + '오늘 주문 초기화</button>' +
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
      '      <button class="btn btn-soft" data-action="test-sound">' + (S.soundOn ? UI.soundOn : UI.soundOff) + '소리 테스트</button>' +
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
          return '<div class="bp-num called">#' + pad3(o.orderNo) + '<small>가지러 오세요!</small></div>';
        }).join('')
      : '<div class="bp-empty">가지러 오실 주문이 없습니다</div>';

    return (
      '<div class="view-board">' +
      '  <header class="board-top">' +
      '    <div class="brand"><span class="brand-mark">' + UI.logo + '</span><span class="brand-name">' + esc(st.boothName) + '</span></div>' +
      '    <span class="board-title"><span class="tag">LIVE</span>호출 현황판</span>' +
      '    <span class="board-clock" data-board-clock>' + clockText() + '</span>' +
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
  function confirmOrderSheet() {
    var st = S.state;
    var menuById = {};
    st.menu.forEach(function (m) { menuById[m.id] = m; });
    var entries = Object.keys(S.cart.items)
      .filter(function (id) { return S.cart.items[id] > 0; })
      .map(function (id) { return [id, S.cart.items[id]]; });
    var totalQty = entries.reduce(function (a, e) { return a + e[1]; }, 0);
    var items = entries.map(function (e) {
      var m = menuById[e[0]];
      return '<div class="sheet-item"><span>' + esc(m ? m.name : e[0]) + '</span><span class="qty">×' + e[1] + '</span></div>';
    }).join('');
    var memoText = cleanMemo(S.cart.memo);
    var memo = memoText ? '<div class="sheet-memo">' + UI.user + '<span>메모 · ' + esc(memoText) + '</span></div>' : '';
    var typeLabel = TYPE_LABEL[S.cart.type] || TYPE_LABEL.dine_in;
    return (
      '<div class="modal-overlay" data-action="overlay-close">' +
      '  <div class="sheet" role="dialog" aria-modal="true" aria-label="주문 내용 확인">' +
      '    <div class="sheet-title">주문 내용을 확인해 주세요</div>' +
      '    <div class="sheet-type-row"><span class="badge badge-type type-' + S.cart.type + '">' + typeLabel + '</span><span>접수하면 주문번호가 발급됩니다</span></div>' +
      '    <div class="sheet-items">' + items + '</div>' +
      memo +
      '    <div class="sheet-total"><span class="lbl">총 수량</span><span class="val">' + totalQty + '<small>개</small></span></div>' +
      '    <div class="sheet-note">' + UI.gift + '<span>모든 메뉴는 <b>무료</b>입니다 · 주문번호를 부르면 카운터에서 받아 가세요</span></div>' +
      '    <div class="sheet-actions">' +
      '      <button class="btn btn-cancel" data-action="close-modal"' + (S.busy ? ' disabled' : '') + '>다시 고르기</button>' +
      '      <button class="btn btn-confirm" data-action="submit-order"' + (S.busy ? ' disabled' : '') + '>' + (S.busy ? '접수 중…' : '주문 접수하기') + '</button>' +
      '    </div>' +
      '  </div>' +
      '</div>'
    );
  }

  function confirmDialog(m) {
    return (
      '<div class="modal-overlay" data-action="overlay-close">' +
      '  <div class="sheet" role="alertdialog" aria-modal="true" aria-label="확인">' +
      '    <div class="sheet-title">' + esc(m.title) + '</div>' +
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
    if (S.modal.kind === 'confirm-order') root.innerHTML = confirmOrderSheet();
    else if (S.modal.kind === 'confirm') root.innerHTML = confirmDialog(S.modal);
    else root.innerHTML = '';
  }

  function renderToast() {
    var root = document.getElementById('toast-root');
    if (!S.toast) { root.innerHTML = ''; return; }
    root.innerHTML = '<div class="toast' + (S.toast.isError ? ' error' : '') + '">' + (S.toast.isError ? UI.alert : UI.check) + '<span>' + esc(S.toast.message) + '</span></div>';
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
      html = S.subView === 'welcome' ? viewWelcome() : S.subView === 'order' ? viewOrder() : viewComplete();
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
    var ok = false;
    try {
      ok = await verifyPin(pin);
    } catch (e) {
      S.pin.error = (e && e.message) || 'PIN을 확인할 수 없습니다';
      render();
      return;
    }
    if (!ok) {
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
      S.boardPin = pin;
      try { sessionStorage.setItem(BOARD_PIN_KEY, pin); } catch (_) {}
    } else {
      S.adminPin = pin;
      try { sessionStorage.setItem(ADMIN_PIN_KEY, pin); } catch (_) {}
      S.adminTab = 'orders';
    }
    getAudio(); // 사용자 제스처 시점에 오디오 준비
    render();
  }

  function lockAdmin(silent) {
    S.adminPin = '';
    try { sessionStorage.removeItem(ADMIN_PIN_KEY); } catch (_) {}
    S.menuDraft = null;
    S.menuDirty = false;
    S.page = 'sub';
    S.subView = 'welcome';
    S.pin.input = '';
    S.pin.error = '';
    if (!silent) toast('관리자 모드를 종료했습니다');
    render();
  }
  function handleAuthFail() {
    S.adminPin = '';
    try { sessionStorage.removeItem(ADMIN_PIN_KEY); } catch (_) {}
    S.menuDraft = null;
    S.menuDirty = false;
    toast('PIN이 올바르지 않습니다 · 다시 잠금', true);
    render();
  }

  // ====== 동작: 서브 주문 ======
  function goWelcome() {
    S.subView = 'welcome';
    S.activeOrderId = null;
    S.completeDeadline = null;
    S.cart = { type: 'dine_in', items: {}, memo: '' };
    S.cat = 'all';
    render();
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
    if (S.modal && S.modal.kind === 'confirm-order' && S.busy) return;
    S.modal = null;
    renderModal();
  }

  async function submitOrder() {
    if (S.busy) return;
    var entries = Object.keys(S.cart.items)
      .filter(function (id) { return S.cart.items[id] > 0; })
      .map(function (id) { return { id: id, qty: S.cart.items[id] }; });
    if (!entries.length) return;
    S.busy = true;
    renderModal();
    try {
      var payload = { type: S.cart.type, items: entries, memo: cleanMemo(S.cart.memo) };
      var res;
      if (S.mode === 'local') res = localCreateOrder(payload);
      else res = await cloudFetch('/api/orders', { method: 'POST', body: payload });
      S.activeOrderId = res.order.id;
      S.completeDeadline = null;
      S.subView = 'complete';
      S.modal = null;
      S.cart.items = {};
      S.cart.memo = '';
      S.busy = false;
      await refreshState(true);
      // refreshState 가 상태를 갱신하지 못한 경우에도 완료 화면은 표시
      if (!S.state.orders.some(function (o) { return o.id === S.activeOrderId; })) {
        S.state.orders.push(normalizeState({ orders: [res.order] }).orders[0]);
      }
      syncCompleteScreen();
      render();
    } catch (e) {
      S.busy = false;
      if (e && e.code === 'SOLD_OUT') {
        S.modal = null;
        toast(e.message, true);
        await refreshState(true);
      } else {
        renderModal();
        toast((e && e.message) || '주문을 접수하지 못했습니다', true);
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
    if (S.soundOn) { getAudio(); playChime('new'); }
    toast(S.soundOn ? '주문 알림음을 켰습니다' : '주문 알림음을 껐습니다');
    render();
  }

  async function changeOrderStatus(id, status) {
    try {
      if (S.mode === 'local') localPatchOrder(id, status);
      else await cloudFetch('/api/orders/' + encodeURIComponent(id), { method: 'PATCH', pin: S.adminPin, body: { status: status } });
      await refreshState(false);
    } catch (e) {
      if (e && e.status === 401) { handleAuthFail(); return; }
      toast((e && e.message) || '상태를 변경하지 못했습니다', true);
      await refreshState(true);
    }
  }

  function askCancelOrder(id) {
    var o = S.state.orders.find(function (x) { return x.id === id; });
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
    var o = S.state.orders.find(function (x) { return x.id === id; });
    if (!o) return;
    playChime('done');
    S.pulseIds[o.id] = true;
    setTimeout(function () { delete S.pulseIds[o.id]; }, 3200);
    var card = document.querySelector('[data-order-id="' + id + '"]');
    if (card) { card.classList.remove('pulse'); void card.offsetWidth; card.classList.add('pulse'); }
    toast('#' + pad3(o.orderNo) + ' 호출!');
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
    } else if (action.type === 'reset-orders') {
      await doReset();
    }
  }

  async function doReset() {
    try {
      if (S.mode === 'local') localReset();
      else await cloudFetch('/api/orders/reset', { method: 'POST', pin: S.adminPin, body: {} });
      await refreshState(false);
      toast('오늘 주문을 초기화했습니다 · 다음 주문은 #001부터');
      render();
    } catch (e) {
      if (e && e.status === 401) { handleAuthFail(); return; }
      toast((e && e.message) || '초기화하지 못했습니다', true);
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
      if (!String(draft[i].name || '').trim()) { toast('메뉴 이름을 입력해 주세요', true); return; }
    }
    var items = draft.map(function (d) {
      return {
        id: d.id && !String(d.id).startsWith('new_') ? d.id : undefined,
        name: String(d.name).trim(),
        category: d.category,
        icon: safeIcon(d),
        temp: d.temp || null,
        soldOut: !!d.soldOut,
        stock: d.stock === '' || d.stock === undefined ? null : d.stock,
      };
    });
    try {
      if (S.mode === 'local') localPutMenu(items);
      else await cloudFetch('/api/menu', { method: 'PUT', pin: S.adminPin, body: { items: items } });
      S.menuDirty = false;
      S.menuDraft = null;
      await refreshState(false);
      toast(fromToggle ? '품절 상태를 저장했습니다' : '메뉴를 저장했습니다');
      render();
    } catch (e) {
      if (e && e.status === 401) { handleAuthFail(); return; }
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
    var name = String(d.name || '').trim();
    if (!name) {
      toast('새 메뉴 이름을 입력해 주세요', true);
      var inp = document.getElementById('add-name');
      if (inp) inp.focus();
      return;
    }
    var draft = ensureDraft();
    if (draft.length >= 60) { toast('메뉴는 60개까지 등록할 수 있습니다', true); return; }
    if (draft.some(function (x) { return String(x.name || '').trim() === name; })) { toast('같은 이름의 메뉴가 이미 있습니다', true); return; }
    S.newKeySeq += 1;
    draft.push({
      _key: 'new_' + S.newKeySeq, id: null, name: name, category: d.category,
      icon: ICONS[d.icon] ? d.icon : 'candy', temp: d.temp || null, soldOut: false,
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
  async function saveBooth() {
    var val = String(S.boothInput !== null ? S.boothInput : S.state.boothName).trim();
    if (!val) { toast('부스 이름을 입력해 주세요', true); return; }
    try {
      if (S.mode === 'local') localPutSettings({ boothName: val });
      else await cloudFetch('/api/settings', { method: 'PUT', pin: S.adminPin, body: { boothName: val } });
      S.boothInput = null;
      await refreshState(false);
      toast('부스 이름을 저장했습니다');
      render();
    } catch (e) {
      if (e && e.status === 401) { handleAuthFail(); return; }
      toast((e && e.message) || '저장하지 못했습니다', true);
    }
  }

  async function savePin() {
    var p1 = String(S.pinNew || '').trim();
    var p2 = String(S.pinNew2 || '').trim();
    if (!/^\d{4,8}$/.test(p1)) { toast('PIN은 숫자 4~8자리로 입력해 주세요', true); return; }
    if (p1 !== p2) { toast('새 PIN과 확인 입력이 일치하지 않습니다', true); return; }
    try {
      if (S.mode === 'local') localPutSettings({ newPin: p1 });
      else await cloudFetch('/api/settings', { method: 'PUT', pin: S.adminPin, body: { newPin: p1 } });
      S.pinNew = '';
      S.pinNew2 = '';
      await refreshState(false);
      lockAdmin(true);
      toast('PIN을 변경했습니다 · 새 PIN으로 다시 잠급니다');
      render();
    } catch (e) {
      if (e && e.status === 401) { handleAuthFail(); return; }
      toast((e && e.message) || 'PIN을 변경하지 못했습니다', true);
    }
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

  function csvEscape(v) {
    var s = String(v === null || v === undefined ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function buildCsv(state) {
    var header = ['주문번호', '주문시각', '유형', '메뉴', '총수량', '상태', '메모'];
    var orders = state.orders.filter(function (o) { return o.day === state.day; }).sort(function (a, b) { return a.orderNo - b.orderNo; });
    var lines = [header.map(csvEscape).join(',')];
    orders.forEach(function (o) {
      var menuText = o.items.map(function (it) { return it.name + ' x' + it.qty; }).join(' / ');
      lines.push([
        '#' + pad3(o.orderNo), kstDateTime(o.createdAt), TYPE_LABEL[o.type] || o.type,
        menuText, o.totalQty, STATUS_LABEL[o.status] || o.status, o.memo || '',
      ].map(csvEscape).join(','));
    });
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }
  function exportCsv() {
    if (!S.state) return;
    var csv = buildCsv(S.state);
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'festival-kiosk-orders-' + S.state.day + '.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2500);
    toast('CSV 다운로드 완료 · ' + S.state.day);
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
      case 'choose-type':
        S.cart = { type: el.getAttribute('data-type'), items: {}, memo: '' };
        S.cat = 'all';
        S.subView = 'order';
        render();
        break;
      case 'go-welcome':
        goWelcome();
        break;
      case 'set-type':
        S.cart.type = el.getAttribute('data-type');
        render();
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
        S.cart.memo = '';
        render();
        break;
      case 'open-confirm':
        if (el.disabled) break;
        S.modal = { kind: 'confirm-order' };
        renderModal();
        break;
      case 'close-modal':
        closeModal();
        break;
      case 'confirm-modal':
        runConfirm();
        break;
      case 'submit-order':
        submitOrder();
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
        playChime('new');
        setTimeout(function () { playChime('done'); }, 800);
        toast('주문 알림음 테스트');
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
      case 'copy-url':
        copyUrl(el.getAttribute('data-target'));
        break;
      case 'export-csv':
        exportCsv();
        break;
      case 'reset-orders':
        S.modal = {
          kind: 'confirm', tone: 'danger',
          title: '오늘 주문을 모두 초기화할까요?',
          message: '모든 주문 내역이 삭제되고 주문번호가 #001부터 다시 시작됩니다. 되돌릴 수 없습니다.',
          confirmLabel: '초기화', cancelLabel: '취소',
          action: { type: 'reset-orders' },
        };
        renderModal();
        break;
      case 'lock-admin':
        lockAdmin(false);
        break;
    }
  }

  function onInput(e) {
    var t = e.target;
    var kind = t && t.getAttribute ? t.getAttribute('data-input') : null;
    if (!kind) return;
    var val = t.value;

    if (kind === 'cart-memo') {
      S.cart.memo = String(val).slice(0, 30);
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
      if (S.mode === 'local' && e.key === STORAGE_KEY) refreshState(false);
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') { requestWakeLock(); pollTick(); }
    });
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
    await refreshState(false);
  }

  // ====== 부팅 ======
  async function boot() {
    var p = new URLSearchParams(location.search);
    var modeParam = String(p.get('mode') || 'sub').toLowerCase();
    S.page = modeParam === 'admin' ? 'admin' : modeParam === 'board' ? 'board' : 'sub';
    try { S.soundOn = localStorage.getItem(SOUND_KEY) !== '0'; } catch (_) { S.soundOn = true; }

    await detectBackend();
    await refreshState(true);

    // 세션(탭) 동안만 유지되는 관리자 인증 복원
    try {
      S.adminPin = sessionStorage.getItem(ADMIN_PIN_KEY) || '';
      S.boardPin = sessionStorage.getItem(BOARD_PIN_KEY) || '';
    } catch (_) {}
    if (S.adminPin) {
      var adminOk = false;
      try { adminOk = await verifyPin(S.adminPin); } catch (_) { adminOk = false; }
      if (!adminOk) { S.adminPin = ''; try { sessionStorage.removeItem(ADMIN_PIN_KEY); } catch (_) {} }
    }
    if (S.boardPin) {
      var boardOk = false;
      try { boardOk = await verifyPin(S.boardPin); } catch (_) { boardOk = false; }
      if (!boardOk) { S.boardPin = ''; try { sessionStorage.removeItem(BOARD_PIN_KEY); } catch (_) {} }
    }

    bindEvents();
    render();
    setInterval(pollTick, POLL_MS);
    setInterval(tickClock, 250);
    requestWakeLock();
    window.addEventListener('pointerdown', function () { getAudio(); }, { passive: true });
  }

  // 테스트 · 디버그용 훅
  window.__festivalKiosk = {
    version: '1.0.0',
    getState: function () { return S.state; },
    getUI: function () {
      return { page: S.page, subView: S.subView, adminTab: S.adminTab, mode: S.mode, sync: S.sync, cart: S.cart, adminPinSet: !!S.adminPin, modal: S.modal ? S.modal.kind : null, menuDirty: S.menuDirty };
    },
    buildCsv: function () { return buildCsv(S.state); },
    playChime: playChime,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
