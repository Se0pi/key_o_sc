-- ============================================================
-- 축제 부스 키오스크 · Supabase 스키마
-- ------------------------------------------------------------
-- Supabase Dashboard → SQL Editor 에 이 파일 전체를 붙여넣고 실행하세요.
-- 여러 번 실행해도 안전하도록(IF NOT EXISTS / OR REPLACE / DROP POLICY IF EXISTS)
-- 작성했습니다.
--
-- 테이블
--   · kiosk_menu      : 메뉴 5종(무료 배부) · 품절/재고 · 사진 URL
--   · kiosk_orders    : 주문(주문번호 · 날짜 · 인원수 · 주문자 이름 · 항목 JSON)
--   · kiosk_settings  : 부스 이름 · 관리자 PIN 해시(SHA-256)
--   · kiosk_counters  : 날짜별 주문번호 카운터 (RPC 전용 · anon 접근 불가)
--
-- 함수(RPC)
--   · next_order_number(p_date) : 두 태블릿이 같은 초에 주문해도 번호가 겹치지 않게
--                                 원자적으로 1씩 증가한 주문번호를 돌려줍니다.
--   · reset_kiosk_day(p_date)   : 그 날짜의 주문과 카운터를 함께 초기화합니다.
--   · reset_all_kiosk_orders()   : (선택) 모든 날짜의 주문과 카운터를 한 번에 비웁니다.
--                                 아직 이 함수가 없는 스키마에서도 앱은 reset_kiosk_day 를
--                                 날짜별로 호출해 동작합니다.
--
-- 보안
--   · 이 키오스크는 학급 부스용 공개 화면입니다. 로그인 없이 두 태블릿이 바로
--     동기화되도록 anon(publishable) 키에 SELECT/INSERT/UPDATE 를 허용합니다.
--   · 관리자 PIN 은 앱에서 SHA-256 해시로만 비교하며, DB에는 해시값만 저장됩니다.
-- ============================================================

-- ------------------------------------------------------------
-- 1) 테이블
-- ------------------------------------------------------------

-- 메뉴 (모든 품목 무료 배부)
create table if not exists public.kiosk_menu (
  id           text primary key,
  name         text not null,
  category     text not null default 'drink' check (category in ('drink', 'snack')),
  description  text not null default '',
  image_url    text not null default '',          -- 예: 'images/iced-tea.jpg' (또는 https://...)
  badge        text,                              -- 온도 배지: 'ICE' | 'HOT' | 'ICE · HOT' | null
  sold_out     boolean not null default false,
  stock        integer,                           -- null = 무제한, 숫자 = 남은 수량
  sort_order   integer not null default 0,
  updated_at   timestamptz not null default now()
);

-- 주문 (먹고가기 100% · 인원수 · 주문자 이름 필수)
create table if not exists public.kiosk_orders (
  id             bigserial primary key,
  order_number   integer not null,                -- KST 날짜별 1부터 증가 (#001 ...)
  business_date  text not null,                   -- KST 'YYYY-MM-DD'
  party_size     integer not null default 1 check (party_size >= 1),
  customer_name  text not null default '',        -- 주문자 이름 (필수 입력)
  items          jsonb not null default '[]'::jsonb, -- [{"id":"icetea","name":"아이스티","qty":2}]
  memo           text,                            -- 예약: 선택 메모(현재 UI 미사용)
  status         text not null default 'new'
                 check (status in ('new', 'making', 'done', 'picked_up', 'cancelled')),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  called_at      timestamptz                      -- '완료 · 호출' 된 시각
);

-- 같은 날짜에 같은 주문번호가 두 번 생기지 않도록 DB에서도 이중 보호
create unique index if not exists kiosk_orders_date_no_uidx
  on public.kiosk_orders (business_date, order_number);
create index if not exists kiosk_orders_status_idx on public.kiosk_orders (status);
create index if not exists kiosk_orders_date_idx   on public.kiosk_orders (business_date);

-- 이전 버전 스키마로 이미 만든 경우를 위한 안전한 컬럼 추가
alter table public.kiosk_orders add column if not exists party_size integer not null default 1;
alter table public.kiosk_orders add column if not exists customer_name text not null default '';

-- 설정 (부스 이름 · 관리자 PIN 해시)
create table if not exists public.kiosk_settings (
  key         text primary key,
  value       text not null,
  updated_at  timestamptz not null default now()
);

-- 날짜별 주문번호 카운터 (next_order_number RPC 전용)
create table if not exists public.kiosk_counters (
  business_date text primary key,
  last_no       integer not null default 0
);

-- ------------------------------------------------------------
-- 2) updated_at 자동 갱신 트리거
-- ------------------------------------------------------------
create or replace function public.kiosk_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists kiosk_orders_touch on public.kiosk_orders;
create trigger kiosk_orders_touch
  before update on public.kiosk_orders
  for each row execute function public.kiosk_touch_updated_at();

drop trigger if exists kiosk_menu_touch on public.kiosk_menu;
create trigger kiosk_menu_touch
  before update on public.kiosk_menu
  for each row execute function public.kiosk_touch_updated_at();

drop trigger if exists kiosk_settings_touch on public.kiosk_settings;
create trigger kiosk_settings_touch
  before update on public.kiosk_settings
  for each row execute function public.kiosk_touch_updated_at();

-- ------------------------------------------------------------
-- 3) 주문번호 원자적 발급 RPC
--    두 태블릿이 정확히 같은 순간에 주문해도 번호가 겹치지 않습니다.
-- ------------------------------------------------------------
create or replace function public.next_order_number(p_date text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_no integer;
begin
  insert into public.kiosk_counters as c (business_date, last_no)
  values (
    p_date,
    coalesce((select max(o.order_number) from public.kiosk_orders o where o.business_date = p_date), 0) + 1
  )
  on conflict (business_date) do update
    set last_no = greatest(
      c.last_no + 1,
      coalesce((select max(o.order_number) from public.kiosk_orders o where o.business_date = p_date), 0) + 1
    )
  returning last_no into v_no;
  return v_no;
end;
$$;

revoke all on function public.next_order_number(text) from public;
grant execute on function public.next_order_number(text) to anon, authenticated;

-- ------------------------------------------------------------
-- 4) 하루 주문 초기화 RPC (주문 삭제 + 카운터 리셋을 한 번에)
-- ------------------------------------------------------------
create or replace function public.reset_kiosk_day(p_date text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  delete from public.kiosk_orders where business_date = p_date;
  get diagnostics v_count = row_count;
  delete from public.kiosk_counters where business_date = p_date;
  return v_count;
end;
$$;

revoke all on function public.reset_kiosk_day(text) from public;
grant execute on function public.reset_kiosk_day(text) to anon, authenticated;

-- ------------------------------------------------------------
-- 4b) 전체 주문 기록 비우기 RPC (모든 날짜 주문 · 카운터 한 번에)
-- ------------------------------------------------------------
create or replace function public.reset_all_kiosk_orders()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  delete from public.kiosk_orders;
  get diagnostics v_count = row_count;
  delete from public.kiosk_counters;
  return v_count;
end;
$$;

revoke all on function public.reset_all_kiosk_orders() from public;
grant execute on function public.reset_all_kiosk_orders() to anon, authenticated;

-- ------------------------------------------------------------
-- 5) 권한 (anon = 키오스크 브라우저의 publishable 키)
-- ------------------------------------------------------------
grant usage on schema public to anon, authenticated;
grant select, insert, update on public.kiosk_menu     to anon, authenticated;
grant select, insert, update on public.kiosk_orders   to anon, authenticated;
grant select, insert, update on public.kiosk_settings to anon, authenticated;
grant usage, select on sequence public.kiosk_orders_id_seq to anon, authenticated;

-- ------------------------------------------------------------
-- 6) RLS 정책 — 부스 태블릿 2대가 로그인 없이 바로 동기화
-- ------------------------------------------------------------
alter table public.kiosk_menu     enable row level security;
alter table public.kiosk_orders   enable row level security;
alter table public.kiosk_settings enable row level security;
alter table public.kiosk_counters enable row level security; -- 정책 없음 = anon 직접 접근 불가(RPC만 사용)

-- 메뉴: 누구나 읽고, 품절·재고·이름 변경 가능
drop policy if exists kiosk_menu_select on public.kiosk_menu;
create policy kiosk_menu_select on public.kiosk_menu
  for select to anon, authenticated using (true);

drop policy if exists kiosk_menu_insert on public.kiosk_menu;
create policy kiosk_menu_insert on public.kiosk_menu
  for insert to anon, authenticated with check (true);

drop policy if exists kiosk_menu_update on public.kiosk_menu;
create policy kiosk_menu_update on public.kiosk_menu
  for update to anon, authenticated using (true) with check (true);

drop policy if exists kiosk_menu_delete on public.kiosk_menu;
create policy kiosk_menu_delete on public.kiosk_menu
  for delete to anon, authenticated using (true);

-- 주문: 누구나 읽고, 주문 접수(insert) · 상태 변경(update) 가능
drop policy if exists kiosk_orders_select on public.kiosk_orders;
create policy kiosk_orders_select on public.kiosk_orders
  for select to anon, authenticated using (true);

drop policy if exists kiosk_orders_insert on public.kiosk_orders;
create policy kiosk_orders_insert on public.kiosk_orders
  for insert to anon, authenticated with check (true);

drop policy if exists kiosk_orders_update on public.kiosk_orders;
create policy kiosk_orders_update on public.kiosk_orders
  for update to anon, authenticated using (true) with check (true);
-- (삭제는 reset_kiosk_day RPC 로만 가능)

-- 설정: 누구나 읽고, 관리자 화면에서 부스 이름·PIN 변경 가능
drop policy if exists kiosk_settings_select on public.kiosk_settings;
create policy kiosk_settings_select on public.kiosk_settings
  for select to anon, authenticated using (true);

drop policy if exists kiosk_settings_insert on public.kiosk_settings;
create policy kiosk_settings_insert on public.kiosk_settings
  for insert to anon, authenticated with check (true);

drop policy if exists kiosk_settings_update on public.kiosk_settings;
create policy kiosk_settings_update on public.kiosk_settings
  for update to anon, authenticated using (true) with check (true);

-- ------------------------------------------------------------
-- 7) Realtime publication — 두 태블릿 실시간 동기화
-- ------------------------------------------------------------
alter table public.kiosk_orders   replica identity full;
alter table public.kiosk_menu     replica identity full;
alter table public.kiosk_settings replica identity full;

do $$
declare
  t text;
begin
  foreach t in array array['kiosk_orders', 'kiosk_menu', 'kiosk_settings']
  loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------
-- 8) 기본 데이터 (모두 무료 배부 · 사진은 public/images/ 상대 경로)
-- ------------------------------------------------------------
insert into public.kiosk_menu (id, name, category, description, image_url, badge, sold_out, stock, sort_order)
values
  ('icetea',     '아이스티',   'drink', '시원한 레몬 아이스티',       'images/iced-tea.jpg',       'ICE',        false, null, 1),
  ('choco',      '초코라떼',   'drink', '진하고 부드러운 초코 라떼',   'images/choco-latte.jpg',    'ICE · HOT',  false, null, 2),
  ('strawberry', '딸기라떼',   'drink', '달콤한 딸기 크림 라떼',       'images/strawberry-latte.jpg', 'ICE',      false, null, 3),
  ('puffed',     '뻥튀기',     'snack', '바삭한 옛날 뻥튀기',          'images/ppungtwigi.jpg',     null,         false, null, 4),
  ('gummy',      '하리보',     'snack', '알록달록 젤리 하리보',        'images/haribo.jpg',         null,         false, null, 5)
on conflict (id) do nothing;

-- 기본 설정
--   · admin_pin_hash = SHA-256(기본 PIN) — 평문 PIN 은 어디에도 저장하지 않습니다.
--     (관리자 모드 → 통계·설정 → 스태프 PIN 변경에서 바꿀 수 있습니다.)
--   · bgm_url / bgm_enabled / bgm_volume — 호출 현황판(YouTube) 배경음악.
--     모두 kiosk_settings 의 key/value 행이라 새 컬럼이나 스키마 변경이 필요 없으며,
--     기존 DB에 이 행들이 없어도 앱은 기본값(빈 링크 · 켜짐 · 볼륨 50)으로 동작합니다.
--     (관리자 화면에서 저장하면 자동으로 이 행들이 생깁니다 · SQL 재실행은 선택사항)
insert into public.kiosk_settings (key, value)
values
  ('booth_name', '축제 부스'),
  ('admin_pin_hash', 'cd2d44c931be8534bd5fa86f9d3cd8117537783d070895848e969e98791109b3'),
  ('bgm_url', ''),
  ('bgm_enabled', '1'),
  ('bgm_volume', '50')
on conflict (key) do nothing;
