// ============================================================
// 축제 부스 키오스크 · Cloudflare Pages Function (catch-all /api/*)
// ------------------------------------------------------------
// GET    /api/health
// GET    /api/state?since=<rev>
// POST   /api/admin/verify           { pin }
// POST   /api/orders                 { type, items:[{id, qty}], memo? }
// PATCH  /api/orders/:id             { status }              (X-Admin-Pin)
// POST   /api/orders/reset           (X-Admin-Pin)  오늘 주문·번호 초기화
// PUT    /api/menu                   { items:[...] }         (X-Admin-Pin)
// PUT    /api/settings               { boothName?, newPin? } (X-Admin-Pin)
//
// * 모든 메뉴는 무료 배부입니다. price / total_price 는 호환성을 위해 0으로 저장합니다.
// * 스태프 PIN 은 부스 직원용 화면 잠금 장치이며, 일반 사용자 인증(계정·토큰)이 아닙니다.
// ============================================================

const CATEGORIES = ['drink', 'snack'];
const ICONS = ['icetea', 'choco', 'strawberry', 'puffed', 'gummy', 'cup', 'coffee', 'tea', 'juice', 'water', 'popcorn', 'candy', 'snack', 'cookie'];
const TEMPS = [null, 'ICE', 'HOT', 'ICE · HOT'];
const STATUSES = ['new', 'making', 'done', 'picked_up', 'cancelled'];

// 허용되는 상태 전이
const TRANSITIONS = {
  new: ['making', 'cancelled'],
  making: ['done', 'new', 'cancelled'],
  done: ['picked_up', 'making', 'cancelled'],
  picked_up: ['done'],
  cancelled: [],
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function err(message, status = 400, extra = {}) {
  return json({ ok: false, error: message, ...extra }, status);
}

function unauthorized() {
  return json({ ok: false, error: 'PIN이 올바르지 않습니다.' }, 401);
}

function nowIso() {
  return new Date().toISOString();
}

// KST(UTC+9) 기준 날짜 'YYYY-MM-DD' — 주문번호는 이 날짜별로 1부터 시작합니다.
function kstDay(ts = Date.now()) {
  return new Date(ts + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function cleanText(value, maxLen) {
  if (typeof value !== 'string') return '';
  // 제어문자 제거 + 공백 정리
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, maxLen);
}

function safeEqual(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (x.length !== y.length || x.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readJson(request) {
  let body;
  try {
    body = await request.json();
  } catch (_) {
    throw new Error('Invalid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid JSON');
  return body;
}

function mapMenuRow(r) {
  return {
    id: r.id,
    name: r.name,
    category: r.category,
    icon: r.icon,
    temp: r.temp || null,
    price: Number(r.price) || 0,
    soldOut: !!r.sold_out,
    stock: r.stock === null || r.stock === undefined ? null : Number(r.stock),
    sort: Number(r.sort) || 0,
  };
}

function mapOrderRow(r) {
  let items = [];
  try {
    items = JSON.parse(r.items_json || '[]');
  } catch (_) {
    items = [];
  }
  return {
    id: r.id,
    orderNo: Number(r.order_no),
    day: r.day,
    type: r.type,
    status: r.status,
    items,
    totalQty: Number(r.total_qty),
    totalPrice: Number(r.total_price) || 0,
    memo: r.memo || '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    doneAt: r.done_at || null,
    pickedUpAt: r.picked_up_at || null,
  };
}

async function getSettings(db) {
  const res = await db.prepare('SELECT key, value FROM settings').all();
  const map = {};
  for (const row of res.results || []) map[row.key] = row.value;
  return map;
}

async function currentRev(db) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'rev'").first();
  return row ? Number(row.value) || 0 : 0;
}

// 모든 변경 시 rev 를 1 올려 다른 태블릿이 변경을 감지하게 합니다.
async function bumpRev(db) {
  const row = await db
    .prepare("UPDATE settings SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'rev' RETURNING value")
    .first();
  if (row) return Number(row.value) || 0;
  await db.prepare("INSERT INTO settings (key, value) VALUES ('rev', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)").run();
  return currentRev(db);
}

async function checkPin(db, pin) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'pin'").first();
  return safeEqual(pin, row ? row.value : '');
}

async function requireAdmin(db, request) {
  const pin = request.headers.get('X-Admin-Pin') || '';
  return checkPin(db, pin);
}

// ------------------------------------------------------------
// GET /api/state
// ------------------------------------------------------------
async function getState(db, since) {
  const rev = await currentRev(db);
  if (since !== null && since !== '' && Number.isFinite(Number(since)) && Number(since) === rev) {
    return { unchanged: true, rev };
  }
  const today = kstDay();
  const [settings, menuRes, orderRes] = await Promise.all([
    getSettings(db),
    db.prepare('SELECT * FROM menu_items ORDER BY sort ASC, created_at ASC').all(),
    db
      .prepare("SELECT * FROM orders WHERE day = ? OR status IN ('new','making','done') ORDER BY created_at ASC, order_no ASC")
      .bind(today)
      .all(),
  ]);
  return {
    rev,
    day: today,
    serverTime: nowIso(),
    boothName: settings.booth_name || '축제 부스',
    menu: (menuRes.results || []).map(mapMenuRow),
    orders: (orderRes.results || []).map(mapOrderRow),
  };
}

// ------------------------------------------------------------
// POST /api/orders
// ------------------------------------------------------------
async function createOrder(db, body) {
  const type = body.type === 'takeout' ? 'takeout' : body.type === 'dine_in' ? 'dine_in' : null;
  if (!type) return err('주문 유형이 올바르지 않습니다.', 400);
  if (!Array.isArray(body.items) || body.items.length === 0) return err('메뉴를 선택해 주세요.', 400);
  if (body.items.length > 30) return err('한 번에 담을 수 있는 메뉴 종류를 초과했습니다.', 400);

  const merged = new Map();
  for (const it of body.items) {
    if (!it || typeof it.id !== 'string' || !it.id.trim()) return err('메뉴 정보가 올바르지 않습니다.', 400);
    const qty = Number(it.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) return err('수량은 한 품목당 1~20개까지 선택할 수 있습니다.', 400);
    const id = it.id.trim().slice(0, 40);
    merged.set(id, (merged.get(id) || 0) + qty);
  }
  for (const [id, qty] of merged) {
    if (qty > 20) return err('한 품목은 최대 20개까지 주문할 수 있습니다.', 400);
    if (!id) return err('메뉴 정보가 올바르지 않습니다.', 400);
  }

  const memo = cleanText(body.memo, 30);
  const ids = [...merged.keys()];
  const menuRes = await db
    .prepare(`SELECT * FROM menu_items WHERE id IN (${ids.map(() => '?').join(',')})`)
    .bind(...ids)
    .all();
  const menuById = new Map((menuRes.results || []).map((r) => [r.id, r]));

  const lines = [];
  const unavailable = [];
  let totalQty = 0;
  for (const [id, qty] of merged) {
    const m = menuById.get(id);
    if (!m) {
      unavailable.push('알 수 없는 메뉴');
      continue;
    }
    const stock = m.stock === null || m.stock === undefined ? null : Number(m.stock);
    if (m.sold_out || (stock !== null && stock <= 0)) {
      unavailable.push(m.name);
      continue;
    }
    if (stock !== null && stock < qty) {
      unavailable.push(`${m.name} (남은 ${stock}개)`);
      continue;
    }
    lines.push({ id: m.id, name: m.name, qty });
    totalQty += qty;
  }
  if (unavailable.length > 0) {
    return err(`품절된 메뉴가 있습니다: ${unavailable.join(', ')}`, 409, { code: 'SOLD_OUT' });
  }

  // 재고 관리 중인 품목만 조건부 차감 (동시 주문으로 재고가 부족해지면 실패 처리 + 되돌림)
  const now = nowIso();
  const decremented = [];
  for (const line of lines) {
    const m = menuById.get(line.id);
    const stock = m.stock === null || m.stock === undefined ? null : Number(m.stock);
    if (stock === null) continue;
    const res = await db
      .prepare(
        'UPDATE menu_items SET stock = stock - ?, sold_out = CASE WHEN stock - ? <= 0 THEN 1 ELSE sold_out END, updated_at = ? WHERE id = ? AND stock IS NOT NULL AND stock >= ?'
      )
      .bind(line.qty, line.qty, now, line.id, line.qty)
      .run();
    if (!res.meta || Number(res.meta.changes || 0) === 0) {
      for (const d of decremented) {
        await db
          .prepare('UPDATE menu_items SET stock = stock + ?, sold_out = CASE WHEN stock + ? > 0 THEN 0 ELSE sold_out END WHERE id = ? AND stock IS NOT NULL')
          .bind(d.qty, d.qty, d.id)
          .run();
      }
      return err(`재고가 부족합니다: ${m.name}`, 409, { code: 'SOLD_OUT' });
    }
    decremented.push(line);
  }

  const today = kstDay();
  // KST 날짜별 주문번호를 원자적으로 발급 (INSERT ... ON CONFLICT ... RETURNING)
  const counterRow = await db
    .prepare('INSERT INTO daily_counters (day, last_no) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET last_no = last_no + 1 RETURNING last_no')
    .bind(today)
    .first();
  const orderNo = Number(counterRow.last_no);

  const id = 'ord_' + crypto.randomUUID();
  const order = {
    id,
    orderNo,
    day: today,
    type,
    status: 'new',
    items: lines,
    totalQty,
    totalPrice: 0,
    memo,
    createdAt: now,
    updatedAt: now,
    doneAt: null,
    pickedUpAt: null,
  };

  await db
    .prepare(
      'INSERT INTO orders (id, order_no, day, type, status, items_json, total_qty, total_price, memo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(id, orderNo, today, type, 'new', JSON.stringify(lines), totalQty, 0, memo || null, now, now)
    .run();

  const rev = await bumpRev(db);
  return json({ ok: true, order, rev });
}

// ------------------------------------------------------------
// PATCH /api/orders/:id
// ------------------------------------------------------------
async function patchOrder(db, id, body) {
  const status = body.status;
  if (!STATUSES.includes(status)) return err('상태 값이 올바르지 않습니다.', 400);

  const row = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
  if (!row) return err('주문을 찾을 수 없습니다.', 404);
  if (row.status === status) return json({ ok: true, order: mapOrderRow(row), rev: await currentRev(db) });

  const allowed = TRANSITIONS[row.status] || [];
  if (!allowed.includes(status)) {
    return err('현재 상태에서는 그 상태로 변경할 수 없습니다.', 409);
  }

  const now = nowIso();
  let doneAt = row.done_at || null;
  let pickedUpAt = row.picked_up_at || null;
  if (status === 'done') doneAt = now;
  if (status === 'picked_up') pickedUpAt = now;
  if (status === 'new' || status === 'making') {
    doneAt = null;
    pickedUpAt = null;
  }
  if (status === 'cancelled') pickedUpAt = null;

  if (status === 'cancelled') {
    // 취소 시 재고 복구 (재고 관리 중인 품목만 · 0이 되어 자동 품절된 경우 해제)
    let items = [];
    try {
      items = JSON.parse(row.items_json || '[]');
    } catch (_) {
      items = [];
    }
    for (const it of items) {
      await db
        .prepare('UPDATE menu_items SET stock = stock + ?, sold_out = CASE WHEN stock = 0 THEN 0 ELSE sold_out END, updated_at = ? WHERE id = ? AND stock IS NOT NULL')
        .bind(it.qty, now, it.id)
        .run();
    }
  }

  await db
    .prepare('UPDATE orders SET status = ?, updated_at = ?, done_at = ?, picked_up_at = ? WHERE id = ?')
    .bind(status, now, doneAt, pickedUpAt, id)
    .run();

  const updated = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
  const rev = await bumpRev(db);
  return json({ ok: true, order: mapOrderRow(updated), rev });
}

// ------------------------------------------------------------
// PUT /api/menu  (전체 메뉴 목록 저장: 추가·수정·삭제·품절 일괄)
// ------------------------------------------------------------
async function putMenu(db, body) {
  if (!Array.isArray(body.items)) return err('메뉴 목록이 올바르지 않습니다.', 400);
  if (body.items.length < 1) return err('메뉴는 최소 1개 이상 있어야 합니다.', 400);
  if (body.items.length > 60) return err('메뉴는 60개까지 등록할 수 있습니다.', 400);

  const now = nowIso();
  const cleaned = [];
  const seen = new Set();
  for (let i = 0; i < body.items.length; i++) {
    const it = body.items[i] || {};
    const name = cleanText(it.name, 24);
    if (!name) return err(`${i + 1}번째 메뉴의 이름이 비어 있습니다.`, 400);
    const category = CATEGORIES.includes(it.category) ? it.category : 'drink';
    const icon = ICONS.includes(it.icon) ? it.icon : category === 'drink' ? 'cup' : 'snack';
    const temp = TEMPS.includes(it.temp) ? it.temp : null;
    let stock = null;
    if (it.stock !== null && it.stock !== undefined && it.stock !== '') {
      const n = Number(it.stock);
      if (!Number.isInteger(n) || n < 0 || n > 9999) return err('재고는 0~9999 사이의 정수로 입력해 주세요.', 400);
      stock = n;
    }
    let id = typeof it.id === 'string' ? it.id.trim() : '';
    if (!/^[a-z0-9_-]{1,32}$/i.test(id) || seen.has(id)) {
      id = 'item_' + crypto.randomUUID().replace(/-/g, '').slice(0, 8);
    }
    seen.add(id);
    cleaned.push({ id, name, category, icon, temp, soldOut: it.soldOut ? 1 : 0, stock, sort: i + 1 });
  }

  const stmts = cleaned.map((c) =>
    db
      .prepare(
        `INSERT INTO menu_items (id, name, category, icon, temp, price, sold_out, stock, sort, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name, category = excluded.category, icon = excluded.icon, temp = excluded.temp,
           sold_out = excluded.sold_out, stock = excluded.stock, sort = excluded.sort, updated_at = excluded.updated_at`
      )
      .bind(c.id, c.name, c.category, c.icon, c.temp, c.soldOut, c.stock, c.sort, now, now)
  );
  stmts.push(db.prepare(`DELETE FROM menu_items WHERE id NOT IN (${cleaned.map(() => '?').join(',')})`).bind(...cleaned.map((c) => c.id)));
  await db.batch(stmts);

  const rev = await bumpRev(db);
  const menuRes = await db.prepare('SELECT * FROM menu_items ORDER BY sort ASC, created_at ASC').all();
  return json({ ok: true, rev, menu: (menuRes.results || []).map(mapMenuRow) });
}

// ------------------------------------------------------------
// PUT /api/settings  { boothName?, newPin? }
// ------------------------------------------------------------
async function putSettings(db, body) {
  const settings = await getSettings(db);
  let boothName = settings.booth_name || '축제 부스';
  if (body.boothName !== undefined) {
    boothName = cleanText(body.boothName, 24);
    if (!boothName) return err('부스 이름을 입력해 주세요.', 400);
  }
  let newPin = null;
  if (body.newPin !== undefined && body.newPin !== null && body.newPin !== '') {
    newPin = String(body.newPin).trim();
    if (!/^\d{4,8}$/.test(newPin)) return err('PIN은 숫자 4~8자리로 입력해 주세요.', 400);
  }

  await db
    .prepare("INSERT INTO settings (key, value) VALUES ('booth_name', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(boothName)
    .run();
  if (newPin) {
    await db
      .prepare("INSERT INTO settings (key, value) VALUES ('pin', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(newPin)
      .run();
  }
  const rev = await bumpRev(db);
  return json({ ok: true, rev, boothName });
}

// ------------------------------------------------------------
// POST /api/orders/reset — 오늘 주문 삭제 + 주문번호 #001부터 다시 시작
// ------------------------------------------------------------
async function resetOrders(db) {
  await db.batch([db.prepare('DELETE FROM orders'), db.prepare('DELETE FROM daily_counters')]);
  const rev = await bumpRev(db);
  return json({ ok: true, rev });
}

// ------------------------------------------------------------
// Router
// ------------------------------------------------------------
export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const segments = url.pathname
    .replace(/^\/api\/?/, '')
    .split('/')
    .filter(Boolean)
    .map((s) => decodeURIComponent(s));

  try {
    if (method === 'OPTIONS') return new Response(null, { status: 204 });

    if (!env || !env.DB) {
      return json({ ok: false, error: 'D1 바인딩(DB)이 설정되지 않았습니다. wrangler.toml 또는 Pages Settings > Bindings 를 확인해 주세요.' }, 500);
    }

    if (segments[0] === 'health' && method === 'GET') {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'rev'").first();
      return json({ ok: true, service: 'festival-kiosk', db: true, schema: !!row, time: nowIso(), day: kstDay() });
    }

    if (segments[0] === 'state' && segments.length === 1 && method === 'GET') {
      return json(await getState(env.DB, url.searchParams.get('since')));
    }

    if (segments[0] === 'admin' && segments[1] === 'verify' && segments.length === 2 && method === 'POST') {
      const body = await readJson(request);
      const ok = await checkPin(env.DB, body.pin);
      if (!ok) {
        await delay(250);
        return unauthorized();
      }
      return json({ ok: true });
    }

    if (segments[0] === 'orders' && segments.length === 1 && method === 'POST') {
      return await createOrder(env.DB, await readJson(request));
    }

    if (segments[0] === 'orders' && segments[1] === 'reset' && segments.length === 2 && method === 'POST') {
      if (!(await requireAdmin(env.DB, request))) return unauthorized();
      return await resetOrders(env.DB);
    }

    if (segments[0] === 'orders' && segments.length === 2 && method === 'PATCH') {
      if (!(await requireAdmin(env.DB, request))) return unauthorized();
      return await patchOrder(env.DB, segments[1], await readJson(request));
    }

    if (segments[0] === 'menu' && segments.length === 1 && method === 'PUT') {
      if (!(await requireAdmin(env.DB, request))) return unauthorized();
      return await putMenu(env.DB, await readJson(request));
    }

    if (segments[0] === 'settings' && segments.length === 1 && method === 'PUT') {
      if (!(await requireAdmin(env.DB, request))) return unauthorized();
      return await putSettings(env.DB, await readJson(request));
    }

    return err('요청한 API 경로를 찾을 수 없습니다.', 404);
  } catch (e) {
    const msg = String((e && e.message) || e || '');
    if (/no such table/i.test(msg)) {
      return err('D1 스키마가 없습니다. schema.sql을 먼저 실행해 주세요.', 500);
    }
    if (/Invalid JSON/i.test(msg)) {
      return err('요청 본문이 올바른 JSON이 아닙니다.', 400);
    }
    return err(msg || '서버 오류가 발생했습니다.', 500);
  }
}
