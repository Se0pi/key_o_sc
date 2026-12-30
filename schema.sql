-- ============================================================
-- 축제 부스 키오스크 · Cloudflare D1 스키마
-- 실행: npx wrangler d1 execute festival-kiosk-db --remote --file=./schema.sql
-- (여러 번 실행해도 안전하도록 IF NOT EXISTS / INSERT OR IGNORE 사용)
-- ============================================================

-- 메뉴 (모든 품목은 무료 배부: price는 0으로 유지)
CREATE TABLE IF NOT EXISTS menu_items (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  category    TEXT NOT NULL DEFAULT 'drink',   -- 'drink' | 'snack'
  icon        TEXT NOT NULL DEFAULT 'cup',     -- 인라인 SVG 아이콘 키
  temp        TEXT,                            -- 'ICE' | 'HOT' | 'ICE · HOT' | NULL
  price       INTEGER NOT NULL DEFAULT 0,      -- 무료 배부: 항상 0
  sold_out    INTEGER NOT NULL DEFAULT 0,      -- 0/1
  stock       INTEGER,                         -- NULL = 무제한, 숫자 = 남은 수량
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- 주문
CREATE TABLE IF NOT EXISTS orders (
  id            TEXT PRIMARY KEY,
  order_no      INTEGER NOT NULL,              -- KST 날짜별 1부터 증가 (#001 ...)
  day           TEXT NOT NULL,                 -- KST 'YYYY-MM-DD'
  type          TEXT NOT NULL,                 -- 'dine_in' | 'takeout'
  status        TEXT NOT NULL DEFAULT 'new',   -- 'new' | 'making' | 'done' | 'picked_up' | 'cancelled'
  items_json    TEXT NOT NULL,                 -- [{"id":"icetea","name":"아이스티","qty":2}]
  total_qty     INTEGER NOT NULL,
  total_price   INTEGER NOT NULL DEFAULT 0,    -- 무료 배부: 항상 0
  memo          TEXT,                          -- 선택 입력: 닉네임/메모
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  done_at       TEXT,
  picked_up_at  TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_day_no   ON orders(day, order_no);
CREATE INDEX        IF NOT EXISTS idx_orders_status   ON orders(status);
CREATE INDEX        IF NOT EXISTS idx_orders_day      ON orders(day);

-- 설정 (booth_name, pin, rev)
CREATE TABLE IF NOT EXISTS settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

-- 날짜별 주문번호 카운터 (KST 날짜 기준)
CREATE TABLE IF NOT EXISTS daily_counters (
  day      TEXT PRIMARY KEY,
  last_no  INTEGER NOT NULL DEFAULT 0
);

-- 기본 설정 (초기 스태프 PIN: 1234 · 설정 탭에서 변경)
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('booth_name', '축제 부스'),
  ('pin', '1234'),
  ('rev', '1');

-- 기본 메뉴 5종 (모두 무료)
INSERT OR IGNORE INTO menu_items (id, name, category, icon, temp, price, sold_out, stock, sort, created_at, updated_at) VALUES
  ('icetea',     '아이스티', 'drink', 'icetea',     'ICE',       0, 0, NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('choco',      '초코라떼', 'drink', 'choco',      'ICE · HOT', 0, 0, NULL, 2, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('strawberry', '딸기라떼', 'drink', 'strawberry', 'ICE',       0, 0, NULL, 3, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('puffed',     '뻥튀기',   'snack', 'puffed',     NULL,        0, 0, NULL, 4, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('gummy',      '하리보',   'snack', 'gummy',      NULL,        0, 0, NULL, 5, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'));
