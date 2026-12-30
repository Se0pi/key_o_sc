// API 단위/통합 테스트 — functions/api/[[path]].js 를 실제 D1 스키마(SQLite) 위에서 실행합니다.
// 실행: node --experimental-sqlite tests/api.test.mjs
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createD1 } from './d1-shim.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const fn = await import(pathToFileURL(path.join(root, 'functions', 'api', '[[path]].js')).href);

const db = createD1(':memory:');
db._sqlite.exec(fs.readFileSync(path.join(root, 'schema.sql'), 'utf8'));

let passed = 0;
let failed = 0;
function ok(cond, label, extra) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.error(`  ✗ ${label}`, extra !== undefined ? JSON.stringify(extra) : '');
  }
}
function eq(actual, expected, label) {
  ok(actual === expected, `${label} (${JSON.stringify(actual)})`, { actual, expected });
}

async function call(method, pathAndQuery, { body, pin } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (pin !== undefined) headers['X-Admin-Pin'] = pin;
  const request = new Request('https://kiosk.example' + pathAndQuery, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await fn.onRequest({ request, env: { DB: db }, params: {} });
  let data = null;
  try {
    data = await res.json();
  } catch (_) {}
  return { status: res.status, data };
}

const PIN = '1234';

console.log('\n[1] health / 초기 state');
{
  const h = await call('GET', '/api/health');
  eq(h.status, 200, 'GET /api/health 200');
  eq(h.data.ok, true, 'health ok');
  eq(h.data.schema, true, 'schema seeded');

  const s = await call('GET', '/api/state');
  eq(s.status, 200, 'GET /api/state 200');
  eq(s.data.menu.length, 5, '기본 메뉴 5종');
  eq(s.data.menu.map((m) => m.name).join(','), '아이스티,초코라떼,딸기라떼,뻥튀기,하리보', '메뉴 이름/순서');
  eq(s.data.menu.every((m) => m.price === 0), true, '모든 메뉴 price = 0 (무료)');
  eq(s.data.boothName, '축제 부스', '기본 부스 이름');
  eq(s.data.orders.length, 0, '초기 주문 0건');
  eq('pin' in s.data || JSON.stringify(s.data).includes(PIN), false, 'state 응답에 PIN 미노출');
  eq(s.data.rev, 1, '초기 rev = 1');

  const unchanged = await call('GET', `/api/state?since=${s.data.rev}`);
  eq(unchanged.data.unchanged, true, 'since=rev 이면 unchanged');
}

console.log('\n[2] 주문 생성 (먹고가기 · 아이스티×2 + 하리보×1 → #001, 총 3개)');
let order1, order2;
{
  const r = await call('POST', '/api/orders', {
    body: { type: 'dine_in', items: [{ id: 'icetea', qty: 2 }, { id: 'gummy', qty: 1 }] },
  });
  eq(r.status, 200, 'POST /api/orders 200');
  eq(r.data.order.orderNo, 1, '첫 주문번호 #001');
  eq(r.data.order.totalQty, 3, '총 수량 3개');
  eq(r.data.order.totalPrice, 0, '금액 0 (무료)');
  eq(r.data.order.status, 'new', '초기 상태 new');
  eq(r.data.order.type, 'dine_in', '유형 dine_in');
  eq(r.data.order.items.map((i) => `${i.name}x${i.qty}`).join(','), '아이스티x2,하리보x1', '주문 항목');
  eq(r.data.order.day, new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10), 'day = KST 오늘');
  order1 = r.data.order;

  const r2 = await call('POST', '/api/orders', {
    body: { type: 'takeout', items: [{ id: 'choco', qty: 1 }], memo: '  민수 2반\u0007  덜 달게  ' },
  });
  eq(r2.status, 200, '두번째 주문 200');
  eq(r2.data.order.orderNo, 2, '두번째 주문번호 #002');
  eq(r2.data.order.memo, '민수 2반 덜 달게', '메모 제어문자 제거·공백 정리');
  eq(r2.data.order.type, 'takeout', '유형 takeout');
  order2 = r2.data.order;

  const s = await call('GET', '/api/state');
  eq(s.data.orders.length, 2, 'state 주문 2건');
  eq(s.data.rev > 1, true, 'rev 증가');
}

console.log('\n[3] 주문 검증');
{
  eq((await call('POST', '/api/orders', { body: { type: 'dine_in', items: [] } })).status, 400, '빈 장바구니 400');
  eq((await call('POST', '/api/orders', { body: { type: 'wrong', items: [{ id: 'icetea', qty: 1 }] } })).status, 400, '잘못된 유형 400');
  eq((await call('POST', '/api/orders', { body: { type: 'dine_in', items: [{ id: 'icetea', qty: 0 }] } })).status, 400, '수량 0 400');
  eq((await call('POST', '/api/orders', { body: { type: 'dine_in', items: [{ id: 'icetea', qty: 21 }] } })).status, 400, '수량 21 400');
  eq((await call('POST', '/api/orders', { body: { type: 'dine_in', items: [{ id: 'icetea', qty: 15 }, { id: 'icetea', qty: 10 }] } })).status, 400, '중복 합산 20 초과 400');
  const unknown = await call('POST', '/api/orders', { body: { type: 'dine_in', items: [{ id: 'nope', qty: 1 }] } });
  eq(unknown.status, 409, '없는 메뉴 409');
  eq(unknown.data.code, 'SOLD_OUT', 'code SOLD_OUT');
  const longMemo = await call('POST', '/api/orders', { body: { type: 'dine_in', items: [{ id: 'puffed', qty: 1 }], memo: '가'.repeat(100) } });
  eq(longMemo.data.order.memo.length, 30, '메모 30자 제한');
  eq(longMemo.data.order.orderNo, 3, '검증 실패는 번호를 소비하지 않음 → #003');
}

console.log('\n[4] 품절 처리 · PIN 인증');
{
  const noPin = await call('PUT', '/api/menu', { body: { items: [] } });
  eq(noPin.status, 401, 'PIN 없이 PUT /api/menu 401');
  const wrongPin = await call('PUT', '/api/menu', { pin: '0000', body: { items: [] } });
  eq(wrongPin.status, 401, '틀린 PIN 401');
  eq((await call('POST', '/api/admin/verify', { body: { pin: '0000' } })).status, 401, 'verify 틀린 PIN 401');
  eq((await call('POST', '/api/admin/verify', { body: { pin: PIN } })).status, 200, 'verify 맞는 PIN 200');

  const s = await call('GET', '/api/state');
  const menu = s.data.menu.map((m) => ({ ...m, soldOut: m.id === 'strawberry' ? true : m.soldOut }));
  const put = await call('PUT', '/api/menu', { pin: PIN, body: { items: menu } });
  eq(put.status, 200, 'PUT /api/menu(품절) 200');
  eq(put.data.menu.find((m) => m.id === 'strawberry').soldOut, true, '딸기라떼 품절 저장');

  const blocked = await call('POST', '/api/orders', { body: { type: 'dine_in', items: [{ id: 'strawberry', qty: 1 }] } });
  eq(blocked.status, 409, '품절 메뉴 주문 차단 409');
  ok(String(blocked.data.error).includes('딸기라떼'), '품절 오류 메시지에 메뉴 이름 포함', blocked.data.error);

  const okItem = await call('POST', '/api/orders', { body: { type: 'takeout', items: [{ id: 'icetea', qty: 1 }] } });
  eq(okItem.data.order.orderNo, 4, '품절 아닌 메뉴는 정상 주문(#004)');
  order2 = order2; // keep
}

console.log('\n[5] 상태 전이 (new → making → done → picked_up)');
{
  eq((await call('PATCH', `/api/orders/${order1.id}`, { body: { status: 'making' } })).status, 401, 'PIN 없이 PATCH 401');
  eq((await call('PATCH', `/api/orders/${order1.id}`, { pin: '9999', body: { status: 'making' } })).status, 401, '틀린 PIN PATCH 401');
  eq((await call('PATCH', `/api/orders/${order1.id}`, { pin: PIN, body: { status: 'picked_up' } })).status, 409, 'new→picked_up 불가 409');
  eq((await call('PATCH', `/api/orders/${order1.id}`, { pin: PIN, body: { status: 'weird' } })).status, 400, '잘못된 상태 400');
  eq((await call('PATCH', '/api/orders/ord_missing', { pin: PIN, body: { status: 'making' } })).status, 404, '없는 주문 404');

  const mk = await call('PATCH', `/api/orders/${order1.id}`, { pin: PIN, body: { status: 'making' } });
  eq(mk.data.order.status, 'making', 'new → making');
  const dn = await call('PATCH', `/api/orders/${order1.id}`, { pin: PIN, body: { status: 'done' } });
  eq(dn.data.order.status, 'done', 'making → done');
  ok(!!dn.data.order.doneAt, 'doneAt 기록');
  const pk = await call('PATCH', `/api/orders/${order1.id}`, { pin: PIN, body: { status: 'picked_up' } });
  eq(pk.data.order.status, 'picked_up', 'done → picked_up');
  ok(!!pk.data.order.pickedUpAt, 'pickedUpAt 기록');
  eq((await call('PATCH', `/api/orders/${order1.id}`, { pin: PIN, body: { status: 'cancelled' } })).status, 409, 'picked_up → cancelled 불가 409');
  const back = await call('PATCH', `/api/orders/${order1.id}`, { pin: PIN, body: { status: 'done' } });
  eq(back.data.order.status, 'done', 'picked_up → done 되돌리기');
  eq(back.data.order.doneAt !== null, true, '되돌리기 후에도 doneAt 유지');
}

console.log('\n[6] 재고 관리 (stock) · 취소 시 복구');
{
  const s = await call('GET', '/api/state');
  const menu = s.data.menu.map((m) => ({ ...m, soldOut: false, stock: m.id === 'gummy' ? 2 : m.stock }));
  const put = await call('PUT', '/api/menu', { pin: PIN, body: { items: menu } });
  eq(put.data.menu.find((m) => m.id === 'gummy').stock, 2, '하리보 재고 2 설정');

  const o = await call('POST', '/api/orders', { body: { type: 'dine_in', items: [{ id: 'gummy', qty: 2 }] } });
  eq(o.status, 200, '재고 2개 중 2개 주문 성공');
  let st = await call('GET', '/api/state');
  let gummy = st.data.menu.find((m) => m.id === 'gummy');
  eq(gummy.stock, 0, '주문 후 재고 0');
  eq(gummy.soldOut, true, '재고 0 → 자동 품절');

  const o2 = await call('POST', '/api/orders', { body: { type: 'dine_in', items: [{ id: 'gummy', qty: 1 }] } });
  eq(o2.status, 409, '재고 0 추가 주문 409');

  const cancel = await call('PATCH', `/api/orders/${o.data.order.id}`, { pin: PIN, body: { status: 'cancelled' } });
  eq(cancel.data.order.status, 'cancelled', '주문 취소');
  st = await call('GET', '/api/state');
  gummy = st.data.menu.find((m) => m.id === 'gummy');
  eq(gummy.stock, 2, '취소 시 재고 복구 2');
  eq(gummy.soldOut, false, '자동 품절 해제');

  const stockShort = await call('POST', '/api/orders', { body: { type: 'dine_in', items: [{ id: 'gummy', qty: 1 }] } });
  eq(stockShort.status, 200, '재고 2 중 1개 주문 성공');
  st = await call('GET', '/api/state');
  eq(st.data.menu.find((m) => m.id === 'gummy').stock, 1, '재고 1 남음');
  eq(st.data.menu.find((m) => m.id === 'gummy').soldOut, false, '재고 남으면 판매중');
  // 재고 되돌리기: 하리보 무제한으로 복원
  const menu2 = st.data.menu.map((m) => ({ ...m, stock: m.id === 'gummy' ? null : m.stock }));
  await call('PUT', '/api/menu', { pin: PIN, body: { items: menu2 } });
}

console.log('\n[7] 메뉴 추가 · 수정 · 삭제');
{
  const s = await call('GET', '/api/state');
  const items = s.data.menu.map((m) => ({ id: m.id, name: m.name, category: m.category, icon: m.icon, temp: m.temp, soldOut: m.soldOut, stock: m.stock }));
  items.push({ name: '솜사탕', category: 'snack', icon: 'candy', temp: null, soldOut: false, stock: null });
  items.find((i) => i.id === 'choco').name = '진한 초코라떼';
  const put = await call('PUT', '/api/menu', { pin: PIN, body: { items } });
  eq(put.status, 200, '메뉴 추가·수정 PUT 200');
  eq(put.data.menu.length, 6, '메뉴 6종');
  const cotton = put.data.menu.find((m) => m.name === '솜사탕');
  ok(!!cotton && /^item_/.test(cotton.id), '새 메뉴 id 자동 생성(item_*)', cotton && cotton.id);
  eq(cotton.price, 0, '새 메뉴도 무료(price 0)');
  eq(put.data.menu.find((m) => m.id === 'choco').name, '진한 초코라떼', '이름 수정 반영');
  eq(put.data.menu.find((m) => m.id === 'choco').price, 0, '수정 후에도 price 0 유지');

  const bad = await call('PUT', '/api/menu', { pin: PIN, body: { items: [{ ...items[0], name: '' }] } });
  eq(bad.status, 400, '빈 이름 400');
  const badStock = await call('PUT', '/api/menu', { pin: PIN, body: { items: [{ ...items[0], stock: -3 }] } });
  eq(badStock.status, 400, '음수 재고 400');

  const after = await call('GET', '/api/state');
  const back = after.data.menu.filter((m) => m.id !== cotton.id).map((m) => ({ id: m.id, name: m.name === '진한 초코라떼' ? '초코라떼' : m.name, category: m.category, icon: m.icon, temp: m.temp, soldOut: false, stock: null }));
  const del = await call('PUT', '/api/menu', { pin: PIN, body: { items: back } });
  eq(del.data.menu.length, 5, '메뉴 삭제 후 5종');
  eq(del.data.menu.some((m) => m.id === cotton.id), false, '삭제된 메뉴 없음');
}

console.log('\n[8] 설정 (부스 이름 · PIN 변경)');
{
  eq((await call('PUT', '/api/settings', { body: { boothName: 'x' } })).status, 401, 'PIN 없이 settings 401');
  const bn = await call('PUT', '/api/settings', { pin: PIN, body: { boothName: '  2학년 3반 부스  ' } });
  eq(bn.data.boothName, '2학년 3반 부스', '부스 이름 trim 저장');
  eq((await call('PUT', '/api/settings', { pin: PIN, body: { boothName: '   ' } })).status, 400, '빈 부스 이름 400');
  eq((await call('PUT', '/api/settings', { pin: PIN, body: { newPin: '12' } })).status, 400, 'PIN 2자리 400');
  eq((await call('PUT', '/api/settings', { pin: PIN, body: { newPin: 'abcd' } })).status, 400, 'PIN 문자 400');
  const np = await call('PUT', '/api/settings', { pin: PIN, body: { newPin: '2468' } });
  eq(np.status, 200, 'PIN 변경 200');
  eq((await call('POST', '/api/admin/verify', { body: { pin: PIN } })).status, 401, '이전 PIN 거부');
  eq((await call('POST', '/api/admin/verify', { body: { pin: '2468' } })).status, 200, '새 PIN 허용');
  eq((await call('PUT', '/api/settings', { pin: PIN, body: { boothName: 'x' } })).status, 401, '이전 PIN으로 쓰기 거부');
  eq((await call('PUT', '/api/settings', { pin: '2468', body: { boothName: '축제 부스' } })).status, 200, '새 PIN으로 쓰기 허용');
}

console.log('\n[9] 오늘 주문 초기화 · 번호 재시작');
{
  eq((await call('POST', '/api/orders/reset', { pin: '0000' })).status, 401, '틀린 PIN reset 401');
  const rs = await call('POST', '/api/orders/reset', { pin: '2468' });
  eq(rs.status, 200, 'reset 200');
  const st = await call('GET', '/api/state');
  eq(st.data.orders.length, 0, '주문 전체 삭제');
  const fresh = await call('POST', '/api/orders', { body: { type: 'dine_in', items: [{ id: 'icetea', qty: 2 }, { id: 'gummy', qty: 1 }] } });
  eq(fresh.data.order.orderNo, 1, '초기화 후 다시 #001');
  eq(fresh.data.order.totalQty, 3, '총 수량 3개');
}

console.log('\n[10] 기타');
{
  eq((await call('GET', '/api/unknown')).status, 404, '알 수 없는 경로 404');
  const bad = await call('POST', '/api/orders', {});
  ok(bad.status === 400 || bad.status === 500, '본문 없는 POST는 4xx/5xx 거부', bad.status);
  const noDb = await fn.onRequest({ request: new Request('https://kiosk.example/api/health'), env: {}, params: {} });
  eq(noDb.status, 500, 'DB 바인딩 없으면 500');
}

console.log(`\n결과: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
