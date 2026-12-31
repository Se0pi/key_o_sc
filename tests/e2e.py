#!/usr/bin/env python3
"""
축제 부스 키오스크 · E2E 검증 (Playwright Chromium, 1280×800)

 1) 정적 검사       — config.js · 이미지(컬러/용량/해상도) · supabase/schema.sql · 소스 위생
 2) 로컬 모드       — config.js 비움(Supabase 미연결) → localStorage + BroadcastChannel
 3) Supabase 모드   — @supabase/supabase-js CDN 번들을 목(mock)으로 대체해
                      RPC · Realtime(postgres_changes) · 설정 UI 까지 전체 경로 검증

실행:
  PLAYWRIGHT_BROWSERS_PATH=<...> python3 tests/e2e.py
서버(python http.server)는 스크립트가 직접 띄우고 종료합니다.
"""
import hashlib
import io
import json
import os
import re
import socket
import subprocess
import sys
import time
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
OUT = ROOT / "screenshots"
OUT.mkdir(exist_ok=True)
PORT = 8181
BASE = f"http://127.0.0.1:{PORT}"
VIEWPORT = {"width": 1280, "height": 800}
SHOT_1280x800 = VIEWPORT

SUPABASE_URL = "https://dnfiygcgohohriqgwjav.supabase.co"
SUPABASE_KEY = "sb_publishable_0JwqRn_-peR2Vp5axSE16w_Wdd6MDBm"
MOCK_URL = "https://mock.supabase.co"
MOCK_KEY = "sb_publishable_mock_key_for_e2e"
YT_MOCK_JS = (ROOT / "tests" / "youtube-mock.js").read_text(encoding="utf-8")
BGM_PLAYLIST_URL = "https://www.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG"
BGM_PLAYLIST_ID = "PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG"
BGM_VIDEO_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
BGM_VIDEO_ID = "dQw4w9WgXcQ"

passed = 0
failed = 0
failures = []


def check(cond, label, extra=""):
    global passed, failed
    if cond:
        passed += 1
        print(f"  ✓ {label}")
    else:
        failed += 1
        failures.append(label)
        print(f"  ✗ {label} {extra}")


def wait_text(page, sel, text, timeout=8000):
    page.wait_for_function(
        "([sel, text]) => { const el = document.querySelector(sel); return !!el && (el.innerText || el.textContent || '').includes(text); }",
        arg=[sel, text],
        timeout=timeout,
    )


def wait_count(page, sel, n, timeout=8000):
    page.wait_for_function(
        "([sel, n]) => document.querySelectorAll(sel).length === n",
        arg=[sel, n],
        timeout=timeout,
    )


def wait_state(page, expr, timeout=8000):
    page.wait_for_function(
        "(expr) => { const st = window.__festivalKiosk && window.__festivalKiosk.getState(); if (!st) return false; return (new Function('st', 'return (' + expr + ')')(st)); }",
        arg=expr,
        timeout=timeout,
    )


def settle(page, ms=320):
    page.evaluate("() => document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true")
    page.wait_for_timeout(ms)


def shot(page, name, keep_toast=False):
    if not keep_toast:
        try:
            page.wait_for_function("() => !document.querySelector('.toast')", timeout=4500)
        except Exception:
            pass
        try:
            page.wait_for_function("() => !document.querySelector('.undo-toast')", timeout=9500)
        except Exception:
            pass
    settle(page)
    path = OUT / name
    page.screenshot(path=str(path))
    print(f"    · screenshot {name}")
    return path


OVERFLOW_JS = """
() => {
  const vw = window.innerWidth, vh = window.innerHeight;
  const doc = document.documentElement;
  const bad = [];
  const els = document.querySelectorAll('#app *, #modal-root *, #toast-root *');
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right > vw + 0.6 || r.left < -0.6) {
      let clipped = false, p = el.parentElement;
      while (p) {
        const cs = getComputedStyle(p);
        if (/(hidden|auto|scroll|clip)/.test(cs.overflowX)) {
          const pr = p.getBoundingClientRect();
          if (pr.right <= vw + 0.6 && pr.left >= -0.6) { clipped = true; break; }
        }
        p = p.parentElement;
      }
      if (!clipped) {
        const cls = (typeof el.className === 'string') ? el.className : (el.className && el.className.baseVal) || '';
        bad.push({ tag: el.tagName, cls: cls.slice(0, 40), left: Math.round(r.left), right: Math.round(r.right), text: (el.textContent || '').trim().slice(0, 30) });
      }
    }
  }
  return {
    vw, vh,
    scrollW: doc.scrollWidth, bodyScrollW: document.body.scrollWidth,
    scrollH: doc.scrollHeight, bodyScrollH: document.body.scrollHeight,
    appScrollW: document.getElementById('app').scrollWidth,
    appClientW: document.getElementById('app').clientWidth,
    badCount: bad.length, bad: bad.slice(0, 6),
  };
}
"""


def check_overflow(page, label):
    res = page.evaluate(OVERFLOW_JS)
    ok = (
        res["scrollW"] <= res["vw"] + 1
        and res["bodyScrollW"] <= res["vw"] + 1
        and abs(res["appScrollW"] - res["appClientW"]) <= 1
        and res["badCount"] == 0
    )
    check(ok, f"{label}: 1280×800 가로 오버플로 없음 (scrollW={res['scrollW']}, bad={res['badCount']})", str(res["bad"]))
    return res


def press_pin(page, digits):
    for d in digits:
        page.click(f'.pin-key[data-key="{d}"]')
    page.click('.pin-key.ok')


def no_money_words(page, label):
    txt = page.evaluate("() => document.body.innerText")
    banned = ["매출", "결제", "합계 원", "1,500원", "2,000원", "2,500원", "1,000원", "원)"]
    hits = [b for b in banned if b in txt]
    if re.search(r"\d{1,3},\d{3}\s*원", txt):
        hits.append("가격 표기")
    check(not hits, f"{label}: 화면에 가격·매출·결제 문구 없음", str(hits))


def no_secrets_in_page(page, label):
    html = page.evaluate("() => document.documentElement.outerHTML")
    hits = [s for s in ("0209", "1234") if s in html]
    check(not hits, f"{label}: 화면·속성 어디에도 비밀번호 숫자(0209/1234) 없음", str(hits))


def get_ui(page):
    return page.evaluate("() => window.__festivalKiosk.getUI()")


def get_bgm(page):
    return page.evaluate("() => window.__festivalKiosk.getBgm()")


def get_bgm_state(page):
    return page.evaluate("() => { const st = window.__festivalKiosk.getState(); return { url: st.bgmUrl, enabled: st.bgmEnabled, volume: st.bgmVolume }; }")


def install_yt_mock(ctx):
    ctx.route(
        "https://www.youtube.com/iframe_api*",
        lambda route: route.fulfill(status=200, content_type="application/javascript", body=YT_MOCK_JS),
    )


def today_kst():
    from datetime import datetime, timezone, timedelta
    return datetime.now(timezone(timedelta(hours=9))).strftime("%Y-%m-%d")


# ============================================================
# 0. 정적 검사
# ============================================================
def run_static():
    print("\n=== [S] 정적 검사 — config · 이미지 · schema.sql · 소스 위생 ===")
    app_src = (PUBLIC / "app.js").read_text(encoding="utf-8")
    idx_src = (PUBLIC / "index.html").read_text(encoding="utf-8")
    cfg_src = (PUBLIC / "config.js").read_text(encoding="utf-8")
    css_src = (PUBLIC / "styles.css").read_text(encoding="utf-8")
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    schema = (ROOT / "supabase" / "schema.sql").read_text(encoding="utf-8")

    # --- config.js: 실제 Supabase 프로젝트 (공개 publishable 키만) ---
    check(SUPABASE_URL in cfg_src, "config.js에 실제 SUPABASE_URL 포함")
    check(SUPABASE_KEY in cfg_src and "sb_publishable_" in cfg_src, "config.js에 publishable(공개) 키 포함")
    check("service_role" not in cfg_src.replace("service_role / secret", "") or "sb_secret_" not in cfg_src, "config.js에 secret 키 없음")
    check("SUPABASE_ANON_KEY" in cfg_src and "window.KIOSK_CONFIG" in cfg_src, "config.js가 window.KIOSK_CONFIG 형식")
    check("supabase.min.js" in idx_src and "@supabase/supabase-js@2" in idx_src, "index.html이 @supabase/supabase-js@2 CDN 로드")
    check('<script src="./config.js"' in idx_src and '<script src="./app.js"' in idx_src, "index.html이 config.js·app.js 로드")
    check("포장" not in idx_src and "포장" not in app_src, "app.js·index.html에 '포장' 문구 없음")
    check("takeout" not in app_src and "takeout" not in idx_src, "app.js·index.html에 takeout 코드 없음")

    # --- 소스 위생 ---
    for name, src in (("app.js", app_src), ("index.html", idx_src), ("styles.css", css_src)):
        hits = [w for w in ("0209", "1234") if w in src]
        check(not hits, f"{name}: 비밀번호 숫자(0209/1234) 평문 없음", str(hits))
    for name, src in (("app.js", app_src), ("index.html", idx_src), ("README.md", readme), ("styles.css", css_src)):
        check("csv" not in src.lower(), f"{name}: CSV 언급·코드 없음")
    m = re.search(r"DEFAULT_PIN_HASH\s*=\s*'([0-9a-f]{64})'", app_src)
    check(bool(m) and m.group(1) == hashlib.sha256(b"0209").hexdigest(), "DEFAULT_PIN_HASH = SHA-256('0209')")
    check(hashlib.sha256(b"1234").hexdigest() not in app_src, "이전 기본 PIN 해시 없음")
    check("sha256Hex" in app_src and "TextEncoder" in app_src, "클라이언트 순수 JS SHA-256 구현 포함")
    check("로컬 모드 · Supabase 미연결" in app_src and "Supabase 실시간 연동" in app_src, "동기화 배지 문구 2종 존재")
    check("postgres_changes" in app_src and "kiosk_orders" in app_src and "kiosk_menu" in app_src, "Realtime postgres_changes 구독 코드")
    check("next_order_number" in app_src and "reset_kiosk_day" in app_src, "RPC(next_order_number·reset_kiosk_day) 호출 코드")
    # --- v3: 기록 초기화 강화 · 주문 되돌리기(Undo) ---
    for snippet in ("기록 초기화", "테스트 기록 초기화", "오늘 주문 초기화", "전체 주문 기록 비우기", "data-action=\"reset-today\"", "data-action=\"reset-all\"", "reset_all_kiosk_orders", "countAllOrders", "sheet-count", "건 초기화 완료 · 다음 주문 #001"):
        check(snippet in app_src, f"app.js v3 초기화 코드: {snippet[:40]}")
    for snippet in ("undo-toast", "data-action=\"undo-last\"", "data-action=\"restore-order\"", "toggle-recent", "← 대기로", "← 제조중으로", "최근 수령·취소 내역", "되돌리기", "canRestore", "statusActionLabel"):
        check(snippet in app_src, f"app.js v3 되돌리기 코드: {snippet[:40]}")
    check("recentOpen" in app_src and "prevStatus" in app_src, "최근 수령·취소 내역 상태 추적 코드")
    check("grid-column: 1 / -1" in css_src and ".reset-card" in css_src and ".undo-toast" in css_src and ".recent-panel" in css_src, "styles.css: 기록 초기화 밴드 · 되돌리기 토스트 · 최근 내역 스타일")
    check("ARPHA" not in app_src.upper() and "confirmOrderSheet" not in app_src and "open-confirm" not in app_src, "주문 확인 시트(모달) 제거됨 — 바로 접수")
    check("수파" not in app_src and "supa-url" in app_src and "supa-key" in app_src and "supa-test" in app_src and "supa-disconnect" in app_src, "관리자 Supabase 설정 UI(입력·연결 테스트·연결 해제)")
    check("주문자 이름" in app_src and "이름을 입력해 주세요!" in app_src, "주문자 이름 필수 입력·오류 문구")
    for img in ("images/iced-tea.jpg", "images/choco-latte.jpg", "images/strawberry-latte.jpg", "images/ppungtwigi.jpg", "images/haribo.jpg"):
        check(img in app_src, f"app.js 메뉴 이미지 경로 {img}")
    check("filter: grayscale" not in css_src, "스타일시트에 메뉴 사진 grayscale 필터 없음")

    # --- v4: 호출판 배경음악 (YouTube) ---
    for snippet in (
        "parseYouTubeUrl", "youtube.com/iframe_api", "data-input=\"bgm-url\"", "data-input=\"bgm-volume\"",
        "data-action=\"save-bgm\"", "data-action=\"clear-bgm\"", "data-action=\"toggle-bgm\"",
        "data-action=\"bgm-toggle\"", "data-action=\"bgm-next\"", "data-action=\"bgm-prev\"", "data-action=\"bgm-mute\"",
        "bgm-dock", "data-bgm-status", "bgm_url", "bgm_enabled", "bgm_volume", "duckBgm", "BGM_DUCK_RATIO",
        "임베드 제한 곡 · 다음 곡으로 이동",
    ):
        check(snippet in app_src, f"app.js v4 BGM 코드: {snippet[:44]}")
    check("bgm-root" in idx_src, "index.html에 #bgm-root 컨테이너")
    check(".bgm-band" in css_src and ".bgm-dock" in css_src and "body.bgm-on" in css_src, "styles.css: 관리자 밴드·호출판 도크·bgm-on 레이아웃 스타일")
    check("bgm_url" in schema and "bgm_enabled" in schema and "bgm_volume" in schema, "schema.sql: 선택적 BGM 기본값 행 포함 (기존 key/value 테이블 그대로)")

    # --- 이미지: 실제 컬러 사진 · 로컬 저장 · 800x600 · 120KB 미만 ---
    ok_sizes = True
    for name in ("iced-tea.jpg", "choco-latte.jpg", "strawberry-latte.jpg", "ppungtwigi.jpg", "haribo.jpg"):
        p = PUBLIC / "images" / name
        check(p.exists(), f"public/images/{name} 존재")
        if not p.exists():
            ok_sizes = False
            continue
        kb = p.stat().st_size / 1024
        im = Image.open(p).convert("RGB")
        thumb = im.resize((40, 30))
        max_sat = 0
        for px in thumb.getdata():
            max_sat = max(max_sat, max(px) - min(px))
        check(im.size == (800, 600), f"{name}: 800×600 해상도", str(im.size))
        check(kb < 120, f"{name}: 120KB 미만 ({kb:.1f}KB)", f"{kb:.1f}KB")
        check(max_sat >= 45, f"{name}: 자연색 컬러 사진 (채도 샘플 {max_sat})", str(max_sat))

    # --- supabase/schema.sql ---
    for snippet in (
        "create table if not exists public.kiosk_menu",
        "create table if not exists public.kiosk_orders",
        "create table if not exists public.kiosk_settings",
        "create table if not exists public.kiosk_counters",
        "party_size     integer not null default 1",
        "customer_name  text",
        "business_date  text not null",
        "order_number   integer not null",
        "called_at      timestamptz",
        "create or replace function public.next_order_number(p_date text)",
        "on conflict (business_date) do update",
        "create or replace function public.reset_kiosk_day(p_date text)",
        "create or replace function public.reset_all_kiosk_orders()",
        "grant execute on function public.reset_all_kiosk_orders() to anon, authenticated",
        "delete from public.kiosk_orders;\n  get diagnostics v_count = row_count;",
        "enable row level security",
        "create policy kiosk_orders_select",
        "create policy kiosk_orders_insert",
        "create policy kiosk_orders_update",
        "create policy kiosk_menu_update",
        "supabase_realtime",
        "images/iced-tea.jpg",
        "images/haribo.jpg",
        "('admin_pin_hash', '" + hashlib.sha256(b"0209").hexdigest() + "')",
    ):
        check(snippet in schema, f"schema.sql: {snippet[:58]}")
    check("0209" not in schema and "'1234'" not in schema, "schema.sql에 평문 PIN 없음(해시만 저장)")
    check(schema.count("kiosk_orders") >= 5 and "replica identity full" in schema, "schema.sql: Realtime publication·replica identity 설정")

    # --- README ---
    for word in ("Supabase", "schema.sql", "config.js", "로컬 모드", "호출 현황판", "맘스터치"):
        check(word in readme, f"README: '{word}' 설명 포함")
    check("포장" not in readme and "1234" not in readme and "0209" not in readme, "README에 포장·기본 PIN 노출 없음")


# ============================================================
# 1. 로컬 모드 (config.js 비움 → Supabase 미연결)
# ============================================================
EMPTY_CONFIG_JS = "window.KIOSK_CONFIG = { SUPABASE_URL: '', SUPABASE_ANON_KEY: '' };\n"


def run_local(browser):
    print("\n=== [L] 로컬 모드 — Supabase 미연결 · localStorage + BroadcastChannel ===")
    ctx = browser.new_context(viewport=VIEWPORT, locale="ko-KR")
    ctx.route("**/config.js", lambda route: route.fulfill(status=200, content_type="application/javascript", body=EMPTY_CONFIG_JS))
    install_yt_mock(ctx)
    ext_requests = []
    ctx.on("request", lambda req: ext_requests.append(req.url) if SUPABASE_URL in req.url else None)

    sub = ctx.new_page()
    admin = ctx.new_page()
    board = ctx.new_page()
    errors = []
    console_errors = []

    def watch(p, tag):
        p.on("pageerror", lambda e: errors.append(f"{tag}:{e}"))
        p.on("console", lambda m: console_errors.append(f"{tag}:{m.text}") if m.type == "error" else None)

    for p, tag in ((sub, "sub"), (admin, "admin"), (board, "board")):
        watch(p, tag)

    # --- 환영 화면 ---
    print("\n[L1] 환영 화면 · 먹고가기 단일 CTA · 로컬 모드 배지")
    sub.goto(BASE + "/?mode=sub")
    sub.wait_for_selector(".view-welcome", timeout=15000)
    wait_text(sub, "[data-sync-pill]", "로컬 모드 · Supabase 미연결")
    check(get_ui(sub)["mode"] == "local" and get_ui(sub)["sync"] == "local", "모드 = local · sync = local")
    check("축제 부스" in sub.inner_text(".view-welcome"), "환영 화면에 부스 이름 표시")
    check(sub.locator(".cta-card").count() == 1, "CTA 카드 1개 (먹고가기 단일)")
    cta_txt = sub.inner_text(".cta-primary")
    check("먹고가기" in cta_txt and "주문 시작하기" in cta_txt, "CTA 문구: 먹고가기 / 주문 시작하기", cta_txt)
    check(sub.locator(".cta-takeout").count() == 0 and "포장" not in sub.inner_text("body"), "포장하기 CTA·문구 없음")
    gear_txt = sub.inner_text(".admin-gear").strip()
    gear_title = sub.get_attribute(".admin-gear", "title") or ""
    check(gear_txt == "" and "PIN" not in gear_title and "0209" not in gear_title, "관리자 버튼은 아이콘만(비밀번호 힌트 없음)", gear_title)
    check("Supabase" in sub.inner_text("[data-sync-pill]"), "서브 화면에 Supabase 설정 UI 없음(배지만 표시)")
    check(sub.locator('[data-input="supa-url"]').count() == 0, "서브 모드에 Supabase URL 입력칸 없음")
    no_secrets_in_page(sub, "환영 화면")
    no_money_words(sub, "환영 화면")
    check_overflow(sub, "환영 화면")
    shot(sub, "welcome.png")

    # --- YouTube URL 파서 (순수 함수) · 서브 화면에는 BGM 없음 ---
    print("\n[L1b] YouTube URL 파서 단위 테스트 · 서브 화면에 BGM UI/YouTube 로드 없음")
    parser_cases = [
        ("https://www.youtube.com/playlist?list=" + BGM_PLAYLIST_ID, "playlist", BGM_PLAYLIST_ID, None),
        ("https://www.youtube.com/watch?v=" + BGM_VIDEO_ID + "&list=" + BGM_PLAYLIST_ID, "playlist", BGM_PLAYLIST_ID, BGM_VIDEO_ID),
        ("https://www.youtube.com/watch?v=" + BGM_VIDEO_ID, "video", None, BGM_VIDEO_ID),
        ("https://youtu.be/" + BGM_VIDEO_ID, "video", None, BGM_VIDEO_ID),
        ("https://youtu.be/" + BGM_VIDEO_ID + "?t=42", "video", None, BGM_VIDEO_ID),
        ("https://www.youtube.com/embed/" + BGM_VIDEO_ID, "video", None, BGM_VIDEO_ID),
        ("https://www.youtube.com/shorts/" + BGM_VIDEO_ID, "video", None, BGM_VIDEO_ID),
        ("https://m.youtube.com/watch?v=" + BGM_VIDEO_ID, "video", None, BGM_VIDEO_ID),
        ("https://music.youtube.com/watch?v=" + BGM_VIDEO_ID + "&list=" + BGM_PLAYLIST_ID, "playlist", BGM_PLAYLIST_ID, BGM_VIDEO_ID),
        ("youtube.com/playlist?list=" + BGM_PLAYLIST_ID, "playlist", BGM_PLAYLIST_ID, None),
        ("PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG", "playlist", "PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG", None),
        ("dQw4w9WgXcQ", "video", None, "dQw4w9WgXcQ"),
    ]
    for url, kind, list_id, video_id in parser_cases:
        r = sub.evaluate("u => window.__festivalKiosk.parseYouTubeUrl(u)", url)
        check(r["kind"] == kind and r["listId"] == list_id and r["videoId"] == video_id and r["error"] is None, f"파서 OK: {url[:58]}", str(r))
    for bad_url, must in (
        ("https://vimeo.com/123456", "YouTube 주소만"),
        ("https://www.youtube.com/watch?v=short", "확인해 주세요"),
        ("https://www.youtube.com/playlist", "list 값이 없습니다"),
        ("not a url at all", "YouTube 주소만"),
        ("", "입력해 주세요"),
    ):
        r = sub.evaluate("u => window.__festivalKiosk.parseYouTubeUrl(u)", bad_url)
        check(r["kind"] is None and r["listId"] is None and r["videoId"] is None and r["error"] and must in r["error"], f"파서 거부: {bad_url[:36]!r} → {must}", str(r))
    check(sub.locator("#bgm-root").count() == 1 and sub.locator("#bgm-root").inner_html().strip() == "", "서브 화면: #bgm-root 비어 있음 (BGM 컨트롤 없음)")
    check(sub.locator("[data-bgm-dock], [data-bgm-toggle], [data-action=\"save-bgm\"]").count() == 0, "서브 화면에 BGM 버튼·도크 없음")
    check(sub.locator("iframe").count() == 0, "서브 화면에 iframe 없음")
    check(sub.evaluate("() => typeof window.YT === 'undefined' && typeof window.__ytMock === 'undefined'"), "서브 화면은 YouTube IFrame API를 로드하지 않음")

    # --- 인원수 선택 ---
    print("\n[L2] 먹고가기 → 몇 분이서 오셨나요? (1~6명 + 스테퍼 + 최대 20명)")
    sub.click(".cta-primary")
    sub.wait_for_selector(".view-party")
    check("몇 분이서 오셨나요?" in sub.inner_text(".party-title"), "인원수 화면 제목")
    check(sub.locator(".party-opt").count() == 6, "빠른 선택 버튼 6개 (1명~6명)")
    check(sub.locator(".party-opt.active").inner_text().replace("\n", "").replace(" ", "") == "1명", "기본 1명 선택")
    check(sub.inner_text("[data-party-confirm-label]").strip() == "1명으로 주문 시작하기", "기본 확인 버튼 문구")
    sub.click('.party-opt[data-party="3"]')
    check(get_ui(sub)["partySize"] == 3, "3명 선택 → partySize 3")
    check(sub.inner_text("[data-party-confirm-label]").strip() == "3명으로 주문 시작하기", "확인 버튼 '3명으로 주문 시작하기'")
    sub.click('[data-action="party-inc"]')
    check(get_ui(sub)["partySize"] == 4 and sub.inner_text("[data-party-value]").replace("\n", "").replace(" ", "") == "4명", "＋ 스테퍼 → 4명")
    sub.click('[data-action="party-dec"]')
    check(get_ui(sub)["partySize"] == 3, "− 스테퍼 → 3명")
    for _ in range(20):
        if sub.locator('[data-action="party-inc"]').is_disabled():
            break
        sub.click('[data-action="party-inc"]')
    check(get_ui(sub)["partySize"] == 20 and sub.locator('[data-action="party-inc"]').is_disabled(), "최대 20명 제한 · ＋ 비활성")
    sub.click('.party-opt[data-party="3"]')
    check(get_ui(sub)["partySize"] == 3 and sub.inner_text("[data-party-confirm-label]").strip() == "3명으로 주문 시작하기", "다시 3명 선택")
    no_secrets_in_page(sub, "인원수 화면")
    check_overflow(sub, "인원수 화면")
    shot(sub, "party-size.png")

    # --- 주문 화면 ---
    print("\n[L3] 주문 화면 · 컬러 사진 5종 · 인원수 칩 · 큰 이름 입력칸")
    sub.click('[data-action="confirm-party"]')
    sub.wait_for_selector(".view-order")
    wait_count(sub, ".menu-card", 5)
    names = sub.locator(".menu-name").all_inner_texts()
    check(names == ["아이스티", "초코라떼", "딸기라떼", "뻥튀기", "하리보"], "메뉴 5종 순서대로 표시", str(names))
    check(sub.locator(".menu-card .badge-free").count() == 5, "메뉴 카드마다 무료 배지")
    check("ICE" in sub.inner_text('[data-id="choco"]'), "초코라떼 ICE · HOT 배지 표시")
    sub.wait_for_function("() => Array.from(document.querySelectorAll('.menu-photo')).every(i => i.complete && i.naturalWidth > 0)", timeout=8000)
    photos = sub.evaluate("""() => Array.from(document.querySelectorAll('.menu-photo')).map(i => {
        const cs = getComputedStyle(i);
        return { src: i.getAttribute('src'), ok: i.complete && i.naturalWidth > 0, w: i.naturalWidth, h: i.naturalHeight, fit: cs.objectFit, filter: cs.filter };
    })""")
    check(len(photos) == 5, "메뉴 카드 5장 모두 사진(.menu-photo) 사용", str(photos))
    check(all(p["ok"] and p["w"] == 800 and p["h"] == 600 for p in photos), "사진 5장 모두 정상 로드 (800×600)", str(photos))
    check(all(p["fit"] == "cover" for p in photos), "사진 object-fit: cover", str([p["fit"] for p in photos]))
    check(all(p["filter"] == "none" for p in photos), "사진에 grayscale 필터 없음 (자연색)", str([p["filter"] for p in photos]))
    check(all("images/" in p["src"] and p["src"].endswith(".jpg") for p in photos), "사진 경로가 로컬 ./images/*.jpg", str([p["src"] for p in photos]))
    check(sub.locator(".menu-art svg").count() == 0, "기본 메뉴는 SVG 일러스트 대신 사진 사용")
    hdr = sub.inner_text(".party-chip")
    check("먹고가기" in hdr and "3명" in hdr, "주문 헤더에 '먹고가기 · 3명' 칩 표시", hdr)
    check(sub.locator(".type-switch").count() == 0, "먹고가기/포장하기 토글 제거됨")

    # 장바구니 담기
    sub.click('.menu-card[data-id="icetea"]')
    sub.click('.menu-card[data-id="icetea"]')
    sub.click('.menu-card[data-id="gummy"]')
    wait_text(sub, "[data-cart-count]", "3")
    total_txt = sub.inner_text("[data-cart-total]").replace("\n", "")
    check(total_txt == "3개", "총 수량 3개 표시", total_txt)
    check(sub.locator(".cart-row").count() == 2, "장바구니 행 2개 (아이스티, 하리보)")
    check(sub.inner_text(".cart-row[data-cart-row=icetea] .step-qty").strip() == "2", "아이스티 수량 2")
    sub.click('.cart-row[data-cart-row="icetea"] [data-action="dec-item"]')
    wait_text(sub, "[data-cart-count]", "2")
    sub.click('.cart-row[data-cart-row="icetea"] [data-action="inc-item"]')
    wait_text(sub, "[data-cart-count]", "3")
    check(True, "장바구니 − / + 스테퍼 동작")
    check("먹고가기 · 3명" in sub.inner_text('[data-cart-party]'), "장바구니에 '먹고가기 · 3명' 표시")

    # 인원수 칩 → 변경 → 장바구니 유지
    sub.click(".party-chip")
    sub.wait_for_selector(".view-party")
    check(get_ui(sub)["partyFrom"] == "order", "헤더 칩 → 인원수 변경 모드")
    check(sub.inner_text("[data-party-confirm-label]").strip() == "3명으로 주문 계속하기", "편집 모드 확인 버튼 문구")
    check("주문 화면으로 돌아가기" in sub.inner_text(".party-back"), "편집 모드 뒤로가기 문구")
    sub.click('.party-opt[data-party="4"]')
    sub.click('[data-action="confirm-party"]')
    sub.wait_for_selector(".view-order")
    check("4명" in sub.inner_text(".party-chip") and sub.inner_text("[data-cart-count]").strip() == "3", "인원수 변경(4명) 후 장바구니 유지")
    sub.click(".party-chip")
    sub.wait_for_selector(".view-party")
    sub.click('.party-opt[data-party="3"]')
    sub.click('[data-action="confirm-party"]')
    sub.wait_for_selector(".view-order")
    check("3명" in sub.inner_text(".party-chip"), "인원수 다시 3명으로 변경")

    # 주문자 이름 입력칸
    name_info = sub.evaluate("""() => {
        const blk = document.querySelector('[data-name-block]');
        const inp = document.querySelector('[data-input="cart-name"]');
        if (!blk || !inp) return null;
        const bi = getComputedStyle(inp);
        const r = inp.getBoundingClientRect();
        return { label: blk.querySelector('.cart-name-label').innerText, help: blk.querySelector('.cart-name-help').innerText,
                 h: r.height, fs: parseFloat(bi.fontSize), fw: bi.fontWeight, bw: bi.borderTopWidth, bc: bi.borderTopColor,
                 required: inp.getAttribute('aria-required'), placeholder: inp.placeholder };
    }""")
    check(name_info is not None, "장바구니에 주문자 이름 입력칸 존재")
    check("주문자 이름" in name_info["label"] and "*" in name_info["label"], "라벨 '주문자 이름 *'", name_info["label"])
    check("필수 입력" in name_info["help"], "도움말 '필수 입력 · 번호와 함께 불러드려요'", name_info["help"])
    check(name_info["h"] >= 54, f"입력칸 높이 {name_info['h']:.0f}px (≥54px)")
    check(name_info["fs"] >= 18, f"입력칸 글자 {name_info['fs']:.0f}px (≥18px)")
    check(name_info["bw"] == "2px" and name_info["bc"] == "rgb(0, 0, 0)", "입력칸 2px 검정 테두리", f"{name_info['bw']} {name_info['bc']}")
    check(name_info["required"] == "true", "aria-required=true")
    check(sub.locator('[data-input="cart-memo"]').count() == 0, "기존 선택 메모 입력칸 제거됨")
    check(not sub.locator(".cart-submit").is_disabled(), "메뉴를 담으면 주문 접수 버튼 활성")
    no_money_words(sub, "주문 화면")
    check_overflow(sub, "주문 화면(장바구니 3개)")
    shot(sub, "order.png")

    # --- 이름 필수 검증 ---
    print("\n[L4] 주문자 이름 비움 → 접수 차단 · 검정 인라인 오류 · 자동 포커스")
    sub.click(".cart-submit")
    sub.wait_for_timeout(350)
    check(get_ui(sub)["subView"] == "order", "이름 비움 → 주문 화면 유지 (접수 차단)")
    check(sub.locator("[data-name-block].invalid").count() == 1, "이름 입력칸 오류 하이라이트(invalid)")
    check(sub.locator("[data-name-error]").is_visible() and "이름을 입력해 주세요!" in sub.inner_text("[data-name-error]"), "인라인 오류 '이름을 입력해 주세요!' 표시")
    err_style = sub.evaluate("""() => { const e = document.querySelector('[data-name-error]'); const cs = getComputedStyle(e); return { bg: cs.backgroundColor, color: cs.color }; }""")
    check(err_style["bg"] == "rgb(0, 0, 0)" and err_style["color"] == "rgb(255, 255, 255)", "오류 알림은 검정 알약(빨강 없음)", str(err_style))
    check(sub.evaluate("() => document.activeElement && document.activeElement.getAttribute('data-input') === 'cart-name'"), "오류 시 이름 입력칸 자동 포커스")
    check(sub.locator(".modal-overlay").count() == 0, "주문 확인 모달 없음")
    shot(sub, "order-name-error.png")
    # 공백만 입력 → 여전히 차단
    sub.fill('[data-input="cart-name"]', "   ")
    sub.click(".cart-submit")
    sub.wait_for_timeout(250)
    check(get_ui(sub)["subView"] == "order" and get_ui(sub)["nameError"] is True, "공백만 입력해도 차단")
    # 이름 입력 → 오류 해제
    sub.fill('[data-input="cart-name"]', "김민수")
    sub.wait_for_timeout(150)
    check(sub.locator("[data-name-block].invalid").count() == 0 and "김민수" in sub.evaluate("() => document.querySelector('[data-input=\"cart-name\"]').value"), "이름 입력 → 오류 해제")

    # --- 바로 접수 (확인 모달 없이) ---
    print("\n[L5] 주문 접수하기 → 모달 없이 바로 접수 → 완료 #001 · 김민수 · 3명")
    sub.click(".cart-submit")
    sub.wait_for_selector(".view-complete", timeout=8000)
    check(sub.locator(".modal-overlay").count() == 0, "확인 모달 없이 바로 접수됨")
    wait_text(sub, "[data-order-no]", "#001")
    no_txt = sub.inner_text("[data-order-no]").replace("\n", "").replace(" ", "")
    check(no_txt == "#001", "완료 화면 주문번호 #001", no_txt)
    wait_text(sub, "[data-order-status]", "대기중")
    meta = sub.inner_text("[data-complete-meta]").replace("\n", " ")
    check("김민수" in meta and "먹고가기" in meta and "3명" in meta, "완료 화면 '김민수 · 먹고가기 · 3명'", meta)
    check("먹고가기 · 3명" in sub.inner_text("[data-complete-party]"), "완료 화면 상단 배지 '먹고가기 · 3명'")
    chip_txt = sub.inner_text(".complete-items")
    check("아이스티" in chip_txt and "×2" in chip_txt and "하리보" in chip_txt and "총" in chip_txt and "3개" in chip_txt, "완료 화면 주문 요약 칩")
    check("제조가 끝나면" in sub.inner_text(".countdown-box"), "완료 전에는 카운트다운 대신 안내 표시")
    no_money_words(sub, "완료 화면")
    check_overflow(sub, "완료 화면")
    shot(sub, "complete.png")

    stored = sub.evaluate("() => JSON.parse(localStorage.getItem('festival-kiosk-v2'))")
    o = stored["orders"][0]
    check(o["orderNo"] == 1 and o["totalQty"] == 3 and o["status"] == "new", "저장된 주문 (번호 1 · 수량 3 · 대기중)")
    check(o["partySize"] == 3 and o["party_size"] == 3, "저장된 주문에 party_size = 3", f"{o.get('partySize')}/{o.get('party_size')}")
    check(o["customerName"] == "김민수", "저장된 주문에 customerName '김민수'", str(o.get("customerName")))
    check("type" not in o and "takeout" not in json.dumps(stored), "저장된 데이터에 type/takeout 없음")
    check(stored["pinHash"] == hashlib.sha256(b"0209").hexdigest() and "pin" not in stored, "로컬 저장소에 SHA-256 PIN 해시만 저장")
    check("0209" not in json.dumps(stored) and "1234" not in json.dumps(stored), "로컬 저장소에 평문 PIN 없음")
    check(len(stored["menu"]) == 5 and stored["menu"][0]["imageUrl"] == "images/iced-tea.jpg" and all(m["price"] == 0 for m in stored["menu"]), "저장된 메뉴 5종 · 사진 경로 · 무료(0)")

    # SHA-256 구현 정확도
    for s in ("0209", "1234", "4321", "", "abc", "한글"):
        got = sub.evaluate("(s) => window.__festivalKiosk.sha256Hex(s)", s)
        check(got == hashlib.sha256(s.encode("utf-8")).hexdigest(), f"순수 JS SHA-256('{s}') 정확", got[:16])

    # --- 관리자 PIN ---
    print("\n[L6] 관리자 PIN 잠금 — 0209만 허용 · 1234 거부 · 힌트 비노출")
    admin.goto(BASE + "/?mode=admin")
    admin.wait_for_selector(".view-pin", timeout=15000)
    check(admin.locator(".pin-hint").count() == 0, "PIN 화면에 초기 PIN 안내(.pin-hint) 없음")
    check("스태프 PIN을 입력하세요" in admin.inner_text(".pin-sub"), "PIN 안내는 일반 문구만")
    no_secrets_in_page(admin, "관리자 PIN 화면")
    check_overflow(admin, "PIN 잠금 화면")
    shot(admin, "admin-pin.png")
    press_pin(admin, "1234")
    wait_text(admin, "[data-pin-error]", "PIN이 올바르지 않습니다")
    check(admin.locator(".view-pin").count() == 1, "이전 PIN 1234 거부")
    press_pin(admin, "0000")
    wait_text(admin, "[data-pin-error]", "PIN이 올바르지 않습니다")
    check(admin.locator(".view-pin").count() == 1, "틀린 PIN 0000 거부")
    press_pin(admin, "0209")
    admin.wait_for_selector(".view-admin", timeout=8000)
    check(True, "PIN 0209 입력 → 관리자 대시보드 진입")

    # --- 관리자 주문 관리 ---
    print("\n[L7] 관리자 주문 관리 · 인원수 배지 · 주문자 이름 크게")
    admin.wait_for_selector(".kcol-new .kcard")
    check(admin.inner_text(".kpi.k-new .k-val").replace("\n", "") == "1", "KPI 대기 = 1")
    check(admin.inner_text(".kpi.k-orders .k-val").replace("\n", "") == "1건", "KPI 오늘 주문 = 1건")
    check(admin.inner_text(".kpi.k-qty .k-val").replace("\n", "") == "3개", "KPI 배부 수량 = 3개")
    card = admin.locator(".kcol-new .kcard").first
    ctxt = card.inner_text()
    check("#001" in ctxt, "카드 주문번호 #001")
    check(admin.inner_text(".kcol-new .kcard .kcard-party").strip() == "3명", "칸반 카드에 인원수 배지 '3명'")
    check("김민수" in admin.inner_text(".kcol-new .kcard .kcard-name"), "칸반 카드에 주문자 이름 '김민수' 표시")
    name_px = admin.evaluate("() => parseFloat(getComputedStyle(document.querySelector('.kcol-new .kcard .kcard-name')).fontSize)")
    check(name_px >= 19, f"칸반 주문자 이름 글자 {name_px:.0f}px (큼)")
    check("아이스티" in ctxt and "×2" in ctxt and "하리보" in ctxt and "×1" in ctxt, "카드 항목·수량 표시")
    check("총 3개" in ctxt, "카드 총 수량 3개")
    check("포장" not in admin.inner_text(".view-admin") and "매출" not in admin.inner_text(".view-admin"), "관리자 화면에 포장하기·매출 없음")
    check(admin.locator(".admin-top [data-action=\"test-sound\"]").count() == 1, "관리자 헤더에 띵동! 테스트 버튼")
    check(admin.locator(".admin-top [data-action=\"toggle-sound\"]").count() == 1, "관리자 헤더에 알림음 ON/OFF 버튼")
    check_overflow(admin, "관리자 주문 관리")
    shot(admin, "admin-orders.png")

    # --- 상태 전이 · 실시간 · 띵동 ---
    print("\n[L8] 상태 전이 · 서브 태블릿 실시간 반영 · 띵동 알림 · 8초 자동 복귀")
    chime0 = get_ui(admin)["chimeCount"]
    admin.click('.kcol-new .kcard [data-action="order-status"][data-status="making"]')
    admin.wait_for_selector(".kcol-making .kcard", timeout=6000)
    check(admin.inner_text(".kpi.k-making .k-val").replace("\n", "") == "1", "제조 시작 → KPI 제조중 1")
    wait_text(sub, "[data-order-status]", "제조중", timeout=6000)
    check(True, "서브 태블릿 상태 배지 → 제조중 (실시간 동기화)")

    admin.click('.kcol-making .kcard [data-status="done"]')
    admin.wait_for_selector(".kcol-done .kcard", timeout=6000)
    check(admin.inner_text(".kpi.k-done .k-val").replace("\n", "") == "1", "완료 · 호출 → KPI 완료 1")
    wait_text(sub, "[data-order-status]", "완료! 카운터로 오세요", timeout=6000)
    check(True, "서브 태블릿 상태 배지 → 완료! 카운터로 오세요")
    admin.wait_for_function("(n) => window.__festivalKiosk.getUI().chimeCount > n", arg=chime0, timeout=4000)
    chime1 = get_ui(admin)["chimeCount"]
    check(chime1 > chime0, f"호출 시 관리자에서 띵동 재생 (chimeCount {chime0}→{chime1})")
    sub_chime0 = get_ui(sub)["chimeCount"]
    check(sub_chime0 >= 1, f"완료 안내 시 서브에서도 띵동 재생 (chimeCount {sub_chime0})")
    sub.wait_for_selector("[data-countdown-text]", timeout=4000)
    check("처음 화면으로 돌아갑니다" in sub.inner_text("[data-countdown-text]"), "완료 후 8초 자동 복귀 카운트다운 표시")
    shot(admin, "admin-orders-done.png", keep_toast=True)

    admin.click('.kcol-done .kcard [data-action="recall-order"]')
    admin.wait_for_selector(".toast", timeout=3000)
    check("김민수 호출!" in admin.inner_text(".toast"), "재호출 → '김민수 호출!' 토스트")
    check(get_ui(admin)["chimeCount"] > chime1, "재호출 → 띵동 재생")

    # 띵동 테스트 버튼 · 소리 끄기
    c_before = get_ui(admin)["chimeCount"]
    admin.click('.admin-top [data-action="test-sound"]')
    admin.wait_for_selector(".toast", timeout=2000)
    check("띵동! 소리 테스트" in admin.inner_text(".toast") and get_ui(admin)["chimeCount"] == c_before + 1, "띵동! 테스트 버튼 → 띵동 재생 + 토스트")
    admin.click('.admin-top [data-action="toggle-sound"]')
    admin.wait_for_timeout(150)
    check(get_ui(admin)["soundOn"] is False, "알림음 OFF 토글")
    c_off = get_ui(admin)["chimeCount"]
    admin.click('.admin-top [data-action="test-sound"]')
    admin.wait_for_timeout(200)
    check(get_ui(admin)["chimeCount"] == c_off, "알림음 OFF 상태에서는 띵동 재생 안 함")
    admin.click('.admin-top [data-action="toggle-sound"]')
    admin.wait_for_timeout(150)
    check(get_ui(admin)["soundOn"] is True and get_ui(admin)["chimeCount"] == c_off + 1, "알림음 다시 ON → 띵동 재생")
    try:
        admin.wait_for_function("() => !document.querySelector('.toast')", timeout=4000)
    except Exception:
        pass

    admin.click('.kcol-done .kcard [data-status="picked_up"]')
    admin.wait_for_function("() => document.querySelectorAll('.kcol-done .kcard').length === 0", timeout=6000)
    check(admin.inner_text(".kpi.k-orders .k-val").replace("\n", "") == "1건", "수령 완료 후에도 오늘 주문 1건 유지")
    wait_text(sub, "[data-order-status]", "수령 완료", timeout=6000)
    check(True, "서브 태블릿 상태 배지 → 수령 완료")
    sub.wait_for_selector(".view-welcome", timeout=11500)
    check(True, "8초 카운트다운 종료 → 환영 화면 자동 복귀")

    # --- #002: 새 주문 도착 → 관리자 띵동 ---
    print("\n[L9] 두 번째 주문 #002 · 박지영 · 2명 → 관리자 새 주문 띵동")
    sub.click(".cta-primary")
    sub.wait_for_selector(".view-party")
    sub.click('.party-opt[data-party="2"]')
    sub.click('[data-action="confirm-party"]')
    sub.wait_for_selector(".view-order")
    sub.click('.menu-card[data-id="choco"]')
    sub.fill('[data-input="cart-name"]', "박지영")
    sub.click(".cart-submit")
    sub.wait_for_selector(".view-complete", timeout=8000)
    wait_text(sub, "[data-order-no]", "#002")
    check("박지영" in sub.inner_text("[data-complete-meta]") and "2명" in sub.inner_text("[data-complete-meta]"), "완료 화면 #002 · 박지영 · 2명")
    admin.wait_for_function("(n) => window.__festivalKiosk.getUI().chimeCount > n", arg=c_off + 1, timeout=6000)
    check(get_ui(admin)["chimeCount"] > c_off + 1, "새 주문 도착 → 관리자에서 띵동 재생")
    admin.wait_for_function("() => [...document.querySelectorAll('.kcol-new .kcard')].some(c => c.innerText.includes('#002'))", timeout=6000)
    c2 = admin.locator('.kcol-new .kcard', has_text="#002").first
    check("2명" in c2.locator(".kcard-party").inner_text() and "박지영" in c2.locator(".kcard-name").inner_text() and "초코라떼" in c2.inner_text(), "관리자 칸반 #002 카드 (2명 · 박지영 · 초코라떼)")
    admin.click('.kcol-new .kcard:has-text("#002") [data-action="order-status"][data-status="making"]')
    admin.wait_for_function("() => [...document.querySelectorAll('.kcol-making .kcard')].some(c => c.innerText.includes('#002'))", timeout=6000)
    check(True, "#002 제조 시작 → 제조중 (호출 현황판 대기 타일용)")

    # --- #003: 이서준 · 4명 ---
    print("\n[L10] 세 번째 주문 #003 · 이서준 · 4명")
    sub.click(".btn-white")
    sub.wait_for_selector(".view-welcome")
    sub.click(".cta-primary")
    sub.wait_for_selector(".view-party")
    sub.click('.party-opt[data-party="4"]')
    sub.click('[data-action="confirm-party"]')
    sub.wait_for_selector(".view-order")
    sub.click('.menu-card[data-id="puffed"]')
    sub.fill('[data-input="cart-name"]', "이서준")
    sub.click(".cart-submit")
    sub.wait_for_selector(".view-complete", timeout=8000)
    wait_text(sub, "[data-order-no]", "#003")
    check("이서준" in sub.inner_text("[data-complete-meta]") and "4명" in sub.inner_text("[data-complete-meta]"), "완료 화면 #003 · 이서준 · 4명")
    admin.wait_for_function("() => [...document.querySelectorAll('.kcol-new .kcard')].some(c => c.innerText.includes('#003'))", timeout=6000)
    c3 = admin.locator('.kcol-new .kcard', has_text="#003").first
    check("4명" in c3.locator(".kcard-party").inner_text() and "이서준" in c3.locator(".kcard-name").inner_text(), "관리자 칸반 #003 카드 (4명 · 이서준)")

    # --- 호출판 배경음악 설정 (관리자 → 로컬 동기화) ---
    print("\n[L10b] 통계·설정 — 호출판 배경음악(YouTube) URL 인식 배지 · 토글 · 볼륨 · 저장")
    admin.click('[data-action="admin-tab"][data-tab="stats"]')
    admin.wait_for_selector(".stats-grid")
    check(admin.locator("[data-bgm-section]").count() == 1, "통계·설정에 '호출판 배경음악 (YouTube)' 밴드 존재")
    check(admin.locator('.bgm-band [data-input="bgm-url"]').count() == 1 and admin.locator('.bgm-band [data-input="bgm-volume"]').count() == 1, "YouTube URL 입력칸 · 볼륨 슬라이더")
    check(admin.locator('.bgm-band [data-action="save-bgm"]').count() == 1 and admin.locator('.bgm-band [data-action="clear-bgm"]').count() == 1, "저장·호출판에 반영 · 링크 지우기 버튼")
    check(admin.locator('.bgm-band [data-action="toggle-bgm"]').count() == 1, "ON/OFF 토글")
    title_txt = " ".join(admin.inner_text(".bgm-band .bgm-title").split())
    check("호출판 배경음악" in title_txt and "YouTube" in title_txt, "밴드 제목 = 호출판 배경음악 · YouTube", title_txt)
    check(admin.inner_text(".bgm-band [data-bgm-badge]").strip() == "링크 없음", "빈 상태 배지 = 링크 없음")
    hint = admin.inner_text(".bgm-band .bgm-hint")
    check("저작권" in hint and "플레이리스트" in hint and "터치" in hint, "저작권·플레이리스트 권장·터치 안내 문구", hint[:70])
    # 잘못된 링크 → 경고 배지 + 저장 거부
    admin.fill('[data-input="bgm-url"]', "https://vimeo.com/123456")
    admin.wait_for_function("() => { const b = document.querySelector('[data-bgm-badge]'); return b && b.classList.contains('bad'); }", timeout=2000)
    bad_txt = admin.inner_text(".bgm-band [data-bgm-badge]")
    check("YouTube 주소만" in bad_txt, "비 YouTube URL → 경고 배지", bad_txt)
    admin.click('[data-action="save-bgm"]')
    admin.wait_for_selector(".toast", timeout=3000)
    check("YouTube 주소만" in admin.inner_text(".toast"), "잘못된 링크 저장 시 오류 토스트", admin.inner_text(".toast"))
    s0 = get_bgm_state(admin)
    check(s0["url"] == "" and s0["enabled"] is True and s0["volume"] == 50, "잘못된 링크는 저장되지 않음 (기본값 유지)", str(s0))
    try:
        admin.wait_for_function("() => !document.querySelector('.toast')", timeout=4000)
    except Exception:
        pass
    # 플레이리스트 URL → 배지
    admin.fill('[data-input="bgm-url"]', BGM_PLAYLIST_URL)
    admin.wait_for_function("() => { const b = document.querySelector('[data-bgm-badge]'); return b && b.classList.contains('ok') && b.innerText.includes('플레이리스트 인식됨'); }", timeout=2000)
    check(True, "플레이리스트 URL → '플레이리스트 인식됨' 배지")
    # 단일 영상 URL → 배지
    admin.fill('[data-input="bgm-url"]', BGM_VIDEO_URL)
    admin.wait_for_function("() => { const b = document.querySelector('[data-bgm-badge]'); return b && b.classList.contains('ok') && b.innerText.includes('단일 영상 인식됨'); }", timeout=2000)
    check(True, "단일 영상 URL → '단일 영상 인식됨' 배지")
    # 다시 플레이리스트로 + 토글 OFF → ON
    admin.fill('[data-input="bgm-url"]', BGM_PLAYLIST_URL)
    check(admin.locator('[data-action="toggle-bgm"]').get_attribute("aria-checked") == "true", "기본 토글 ON")
    admin.click('[data-action="toggle-bgm"]')
    admin.wait_for_function("() => document.querySelector('[data-action=\"toggle-bgm\"]').getAttribute('aria-checked') === 'false'", timeout=2000)
    check(admin.inner_text("[data-bgm-switch-label]").strip() == "OFF", "토글 클릭 → OFF")
    admin.click('[data-action="toggle-bgm"]')
    admin.wait_for_function("() => document.querySelector('[data-action=\"toggle-bgm\"]').getAttribute('aria-checked') === 'true'", timeout=2000)
    check(True, "토글 다시 클릭 → ON")
    check(admin.input_value('[data-input="bgm-url"]') == BGM_PLAYLIST_URL, "토글 조작 후에도 입력한 URL 유지")
    # 볼륨 슬라이더 65%
    admin.evaluate("""() => {
        const r = document.querySelector('[data-input="bgm-volume"]');
        r.value = '65'; r.dispatchEvent(new Event('input', { bubbles: true }));
    }""")
    check(admin.inner_text("[data-bgm-vol-label]").strip() == "65%", "볼륨 슬라이더 65% 라벨 실시간 반영")
    admin.click('[data-action="save-bgm"]')
    wait_text(admin, ".toast", "호출판 배경음악을 저장했습니다", timeout=4000)
    wait_state(admin, "st.bgmUrl.indexOf('list=PL') !== -1 && st.bgmEnabled === true && st.bgmVolume === 65")
    s1 = get_bgm_state(admin)
    check(s1["url"] == BGM_PLAYLIST_URL and s1["enabled"] is True and s1["volume"] == 65, "저장 → state(bgmUrl · bgmEnabled=true · bgmVolume=65) 반영", str(s1))
    stored_bgm = admin.evaluate("() => { const s = JSON.parse(localStorage.getItem('festival-kiosk-v2')); return { url: s.bgmUrl, enabled: s.bgmEnabled, volume: s.bgmVolume }; }")
    check(stored_bgm["url"] == BGM_PLAYLIST_URL and stored_bgm["enabled"] is True and stored_bgm["volume"] == 65, "localStorage에 bgmUrl·bgmEnabled·bgmVolume 저장", str(stored_bgm))
    check(admin.evaluate("() => typeof window.__ytMock === 'undefined' && document.querySelectorAll('#bgm-root iframe').length === 0"), "관리자 화면에서는 YouTube 플레이어를 로드·재생하지 않음 (호출 현황판 전용)")
    check(admin.evaluate("() => document.getElementById('bgm-root').innerHTML.trim() === ''"), "관리자 화면에는 호출판 BGM 도크가 나타나지 않음")
    check(admin.inner_text("[data-bgm-badge]").strip() == "플레이리스트 인식됨", "저장 후 배지 유지")
    try:
        admin.wait_for_function("() => !document.querySelector('.toast')", timeout=4000)
    except Exception:
        pass
    admin.click('[data-action="admin-tab"][data-tab="orders"]')
    admin.wait_for_selector(".kanban")

    # --- 호출 현황판 ---
    print("\n[L11] 호출 현황판(맘스터치 테마 유지) · 호출 타일에 주문자 이름 · 띵동")
    board.goto(BASE + "/?mode=board")
    board.wait_for_selector(".view-pin", timeout=15000)
    press_pin(board, "0209")
    board.wait_for_selector(".view-board", timeout=8000)
    wait_text(board, ".board-pane .bp-body", "#002")
    check(board.locator(".bp-num.waiting").count() == 1 and "제조중" in board.inner_text(".bp-num.making"), "현황판 준비 중 타일 #002 제조중")

    # --- 호출 현황판 BGM 도크 (YouTube IFrame Player 목) ---
    print("\n[L11-bgm] 호출 현황판 미니 BGM 도크 — 지연 로드 · 1-tap 재생 · 다음/이전 · 음소거 · 덕킹 · 오류 복구")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().ready === true", timeout=8000)
    board.wait_for_function("() => window.__festivalKiosk.getBgm().state === 'blocked'", timeout=4000)
    check(board.locator("#bgm-root .bgm-dock").count() == 1, "호출 현황판에 BGM 미니 도크 표시")
    check(board.inner_text("[data-bgm-status]").strip() == "대기 중 · 눌러서 켜기", "자동재생 차단 시 상태 = 대기 중 · 눌러서 켜기", board.inner_text("[data-bgm-status]"))
    toggle_txt = " ".join(board.inner_text("[data-bgm-toggle]").split())
    check("음악 켜기" in toggle_txt, "1-tap 버튼 라벨 = 음악 켜기", toggle_txt)
    check(board.locator("#bgm-root .bgm-prev").is_visible() and board.locator("#bgm-root .bgm-next").is_visible(), "플레이리스트 → 이전/다음 곡 버튼 표시")
    check("플레이리스트" in board.inner_text("[data-bgm-kind]"), "종류 배지 = 플레이리스트")
    check(board.locator("#bgm-root iframe.__mock_yt_frame").count() == 1, "YouTube IFrame Player 마운트 (목 iframe 1개)")
    fbox = board.locator("#bgm-root iframe.__mock_yt_frame").bounding_box()
    check(fbox is not None and fbox["width"] >= 199 and fbox["height"] >= 111, "플레이어 iframe 최소 200×112로 표시", str(fbox))
    yt_create = board.evaluate("() => window.__ytMock.last('create')")
    check(yt_create and yt_create.get("list") == BGM_PLAYLIST_ID and yt_create.get("listType") == "playlist", "YT.Player에 listType=playlist · list ID 전달", str(yt_create))
    # 레이아웃: 도크가 뷰포트 안 · 번호 타일과 겹치지 않음
    geom = board.evaluate("""() => {
        const dock = document.querySelector('[data-bgm-dock]').getBoundingClientRect();
        const tiles = [...document.querySelectorAll('.bp-num')].map(e => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; });
        const main = document.querySelector('.board-main').getBoundingClientRect();
        const callPane = document.querySelector('.board-pane.call').getBoundingClientRect();
        const waitPane = document.querySelector('.board-pane:not(.call)').getBoundingClientRect();
        return { dock: { l: dock.left, t: dock.top, r: dock.right, b: dock.bottom, w: dock.width, h: dock.height }, tiles,
                 waitBottom: waitPane.bottom, callBottom: callPane.bottom, vw: innerWidth, vh: innerHeight };
    }""")
    dk = geom["dock"]
    check(dk["l"] >= -0.5 and dk["r"] <= geom["vw"] + 0.5 and dk["b"] <= geom["vh"] + 0.5 and 80 <= dk["h"] <= 145, "BGM 도크가 1280×800 뷰포트 하단 안에 있음", str(dk))
    overlap = [t for t in geom["tiles"] if not (t["r"] <= dk["l"] or t["l"] >= dk["r"] or t["b"] <= dk["t"] or t["t"] >= dk["b"])]
    check(len(overlap) == 0, "BGM 도크가 준비중/호출 번호 타일과 겹치지 않음", str(overlap))
    check(geom["callBottom"] <= dk["t"] + 0.5 and geom["waitBottom"] <= dk["t"] + 0.5, "호출·준비 패널이 도크 위에서 끝나도록 공간 확보", f"wait={geom['waitBottom']:.1f} call={geom['callBottom']:.1f} dockTop={dk['t']:.1f}")
    check(board.evaluate("() => getComputedStyle(document.querySelector('.board-foot')).display === 'none'"), "BGM 켜짐 시 기존 푸터는 숨김")
    check("가지러 오세요!" in board.inner_text(".bgm-dock-foot"), "도크에 푸터 문구 표시")
    no_money_words(board, "호출 현황판(BGM)")
    check("포장" not in board.inner_text("body"), "현황판에 포장 문구 없음 (BGM 도크 포함)")
    # 1-tap 음악 켜기 → 재생
    board.click("#bgm-root [data-action=\"bgm-toggle\"]")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().state === 'playing'", timeout=4000)
    bg = get_bgm(board)
    check(bg["playing"] is True and bg["kind"] == "playlist" and bg["listId"] == BGM_PLAYLIST_ID, "음악 켜기 클릭 → 재생 시작 (플레이리스트)", str(bg))
    check(board.inner_text("[data-bgm-status]").strip() == "재생 중 · 플레이리스트", "재생 중 상태 문구 = 재생 중 · 플레이리스트", board.inner_text("[data-bgm-status]"))
    check("일시정지" in board.inner_text("[data-bgm-toggle]"), "재생 중 버튼 라벨 = 일시정지")
    # 일시정지 → 다시 재생
    board.click("#bgm-root [data-action=\"bgm-toggle\"]")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().state === 'paused'", timeout=3000)
    check("음악 켜기" in board.inner_text("[data-bgm-toggle]") and "일시정지됨" in board.inner_text("[data-bgm-status]"), "일시정지 → 라벨 음악 켜기 · 상태 일시정지됨")
    board.click("#bgm-root [data-action=\"bgm-toggle\"]")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().playing === true", timeout=3000)
    check(True, "다시 클릭 → 재생 재개")
    # 다음 곡 / 이전 곡
    n0 = board.evaluate("() => window.__ytMock.count('nextVideo')")
    board.click("#bgm-root [data-action=\"bgm-next\"]")
    board.wait_for_function("(n) => window.__ytMock.count('nextVideo') > n", arg=n0, timeout=2000)
    check(True, "다음 곡 버튼 → player.nextVideo()")
    p0 = board.evaluate("() => window.__ytMock.count('previousVideo')")
    board.click("#bgm-root [data-action=\"bgm-prev\"]")
    board.wait_for_function("(n) => window.__ytMock.count('previousVideo') > n", arg=p0, timeout=2000)
    check(True, "이전 곡 버튼 → player.previousVideo()")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().state === 'playing'", timeout=2000)
    # 음소거 / 해제
    board.click("#bgm-root [data-action=\"bgm-mute\"]")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().muted === true", timeout=2000)
    check(board.evaluate("() => window.__ytMock.count('mute') >= 1") and board.evaluate("() => window.__ytMock.last('setVolume').volume") == 0, "음소거 → player.mute() + 볼륨 0")
    check(board.locator("#bgm-root [data-bgm-mute]").get_attribute("aria-pressed") == "true", "음소거 버튼 aria-pressed=true")
    board.click("#bgm-root [data-action=\"bgm-mute\"]")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().muted === false", timeout=2000)
    check(board.evaluate("() => window.__ytMock.last('setVolume').volume") == 65, "음소거 해제 → 설정 볼륨 65 복귀", str(board.evaluate("() => window.__ytMock.last('setVolume')")))
    # 띵동! 덕킹: 65 → round(65*0.18)=12 → 1.9초 후 65 복구
    board.click('.board-top [data-action="test-sound"]')
    board.wait_for_function("() => window.__festivalKiosk.getBgm().ducked === true", timeout=2000)
    vol_duck = board.evaluate("() => window.__ytMock.last('setVolume').volume")
    check(vol_duck == 12, "띵동! 재생 시 BGM 볼륨을 18%로 덕킹 (65 → 12)", str(vol_duck))
    check(board.evaluate("() => window.__festivalKiosk.getBgm().state === 'playing'"), "덕킹 중에도 재생 상태 유지")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().ducked === false", timeout=4000)
    board.wait_for_function("() => window.__ytMock.last('setVolume').volume === 65", timeout=2000)
    check(True, "약 1.9초 후 볼륨 65로 자동 복구")
    try:
        board.wait_for_function("() => !document.querySelector('.toast')", timeout=4000)
    except Exception:
        pass
    # 임베드 제한(101) → 다음 곡 자동 이동 + 상태 문구 → 재생되면 복귀
    n1 = board.evaluate("() => window.__ytMock.count('nextVideo')")
    board.evaluate("() => window.__ytMock.emitError(101)")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().statusOverride.indexOf('임베드 제한 곡') !== -1", timeout=2000)
    check("임베드 제한 곡 · 다음 곡으로 이동" in board.inner_text("[data-bgm-status]"), "오류 101 → '임베드 제한 곡 · 다음 곡으로 이동' 상태 표시", board.inner_text("[data-bgm-status]"))
    board.wait_for_function("(n) => window.__ytMock.count('nextVideo') > n", arg=n1, timeout=2000)
    board.wait_for_function("() => window.__festivalKiosk.getBgm().state === 'playing'", timeout=3000)
    check(board.inner_text("[data-bgm-status]").strip() == "재생 중 · 플레이리스트", "다음 곡 재생 → 재생 중 상태 복귀")
    # 연속 오류 상한 5회 — 무한 넘김 방지
    board.evaluate("() => { window.__ytMock.cfg.autoPlayOnNext = false; }")
    n2 = board.evaluate("() => window.__ytMock.count('nextVideo')")
    for _ in range(6):
        board.evaluate("() => window.__ytMock.emitError(150)")
        board.wait_for_timeout(40)
    nv = board.evaluate("() => window.__ytMock.count('nextVideo')") - n2
    check(nv == 5, "연속 임베드 오류 6회 → 자동 넘김은 5회에서 멈춤", f"nextVideo={nv}")
    bg_err = get_bgm(board)
    check("재생 가능한 곡이 없습니다" in bg_err["statusOverride"], "상한 초과 시 '재생 가능한 곡이 없습니다' 안내", bg_err["statusOverride"])
    check(bg_err["state"] == "error" and bg_err["playing"] is False, "상한 초과 후 재생 중지 · 오류 상태", str(bg_err))
    # 복구
    board.evaluate("() => { window.__ytMock.cfg.autoPlayOnNext = true; }")
    board.click("#bgm-root [data-action=\"bgm-next\"]")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().state === 'playing'", timeout=3000)
    check(True, "다음 곡 클릭 → 정상 재생 복귀")
    bg_board = board.evaluate("() => getComputedStyle(document.querySelector('.view-board')).backgroundColor")
    bg_call = board.evaluate("() => getComputedStyle(document.querySelector('.board-pane.call')).backgroundColor")
    check(bg_board == "rgb(255, 251, 240)", "호출 현황판 캔버스 = 맘스터치 워밍 크림 #FFFBF0", bg_board)
    check(bg_call == "rgb(35, 31, 32)", "호출 패널 = 딥 에스프레소 #231F20", bg_call)
    check(board.locator(".board-top [data-action=\"toggle-sound\"]").count() == 1 and board.locator(".board-top [data-action=\"test-sound\"]").count() == 1, "현황판 상단에 알림음 ON/OFF + 띵동! 테스트 버튼")
    bc0 = get_ui(board)["chimeCount"]
    board.click('.board-top [data-action="test-sound"]')
    board.wait_for_timeout(200)
    check(get_ui(board)["chimeCount"] == bc0 + 1, "현황판 띵동! 테스트 버튼 → 띵동 재생")
    board.click('.board-top [data-action="toggle-sound"]')
    board.wait_for_timeout(120)
    check(get_ui(board)["soundOn"] is False, "현황판 알림음 OFF")
    board.click('.board-top [data-action="toggle-sound"]')
    board.wait_for_timeout(120)
    bc1 = get_ui(board)["chimeCount"]
    admin.click('.kcol-new .kcard:has-text("#003") [data-action="order-status"][data-status="making"]')
    admin.wait_for_function("() => [...document.querySelectorAll('.kcol-making .kcard')].some(c => c.innerText.includes('#003'))", timeout=6000)
    admin.click('.kcol-making .kcard:has-text("#003") [data-status="done"]')
    admin.wait_for_function("() => [...document.querySelectorAll('.kcol-done .kcard')].some(c => c.innerText.includes('#003'))", timeout=6000)
    board.wait_for_function("() => document.querySelectorAll('.bp-num.called').length === 1", timeout=6000)
    board.wait_for_function("(n) => window.__festivalKiosk.getUI().chimeCount > n", arg=bc1, timeout=5000)
    check(get_ui(board)["chimeCount"] > bc1, "호출(완료) 전환 → 현황판에서 띵동 재생")
    called_txt = board.inner_text(".bp-num.called").replace("\n", " ")
    check("#003" in called_txt and "이서준" in called_txt, "호출 타일에 #003 + 주문자 이름 '이서준'", called_txt)
    called_bg = board.evaluate("() => getComputedStyle(document.querySelector('.bp-num.called')).backgroundColor")
    check(called_bg == "rgb(255, 188, 13)", "호출 타일 = 맘스터치 옐로 #FFBC0D", called_bg)
    check(board.locator(".bp-num.called .bp-name").count() == 1, "호출 타일 이름 소제목(.bp-name)")
    check("포장" not in board.inner_text("body") and "CSV" not in board.inner_text("body"), "현황판에 포장·CSV 문구 없음")
    no_secrets_in_page(board, "호출 현황판")
    check_overflow(board, "호출 현황판")
    shot(board, "board.png")

    # --- 호출판 BGM 실시간 설정 변경 (관리자 저장 → 호출 현황판 즉시 반영) ---
    print("\n[L11b] 호출판 BGM 실시간 동기화 — 볼륨·ON/OFF 변경 → 현황판 도크 즉시 반영")
    admin.click('[data-action="admin-tab"][data-tab="stats"]')
    admin.wait_for_selector(".stats-grid")
    admin.evaluate("""() => {
        const r = document.querySelector('[data-input="bgm-volume"]');
        r.value = '40'; r.dispatchEvent(new Event('input', { bubbles: true }));
    }""")
    admin.click('[data-action="save-bgm"]')
    wait_text(admin, ".toast", "호출판 배경음악을 저장했습니다", timeout=4000)
    board.wait_for_function("() => window.__festivalKiosk.getBgm().volume === 40", timeout=5000)
    check(board.evaluate("() => window.__ytMock.last('setVolume').volume") == 40, "관리자 볼륨 40 저장 → 호출판 도크 볼륨 실시간 40 반영", str(board.evaluate("() => window.__ytMock.last('setVolume')")))
    try:
        admin.wait_for_function("() => !document.querySelector('.toast')", timeout=4000)
    except Exception:
        pass
    # OFF → 도크 사라지고 재생 중지 · 플레이어 destroy
    admin.click('[data-action="toggle-bgm"]')
    admin.click('[data-action="save-bgm"]')
    board.wait_for_function("() => window.__festivalKiosk.getBgm().mounted === false && document.getElementById('bgm-root').innerHTML === ''", timeout=5000)
    check(board.locator("[data-bgm-dock]").count() == 0 and board.locator("iframe").count() == 0, "관리자 OFF 저장 → 호출판 도크·플레이어 즉시 제거")
    check(board.evaluate("() => !document.body.classList.contains('bgm-on')"), "OFF → body.bgm-on 해제")
    check(board.evaluate("() => window.__ytMock.count('destroy') >= 1"), "OFF → YouTube 플레이어 destroy() 호출")
    check(board.locator(".board-foot").is_visible() and board.evaluate("() => getComputedStyle(document.querySelector('.board-foot')).display !== 'none'"), "OFF → 기존 푸터와 보드 레이아웃으로 복귀")
    try:
        admin.wait_for_function("() => !document.querySelector('.toast')", timeout=4000)
    except Exception:
        pass
    # 다시 ON + 볼륨 65 → 도크 즉시 재등장 (새 플레이어)
    admin.click('[data-action="toggle-bgm"]')
    admin.evaluate("""() => {
        const r = document.querySelector('[data-input="bgm-volume"]');
        r.value = '65'; r.dispatchEvent(new Event('input', { bubbles: true }));
    }""")
    admin.click('[data-action="save-bgm"]')
    board.wait_for_function("() => { const b = window.__festivalKiosk.getBgm(); return b.mounted === true && b.ready === true; }", timeout=6000)
    board.wait_for_function("() => window.__festivalKiosk.getBgm().state === 'blocked'", timeout=4000)
    check(board.locator("#bgm-root [data-bgm-dock]").count() == 1 and get_bgm(board)["volume"] == 65, "관리자 ON 저장 → 호출판 도크 즉시 재등장 · 볼륨 65")
    check(board.evaluate("() => window.__ytMock.count('create') >= 2"), "ON 재등록 → 새 YouTube 플레이어 생성")
    board.click("#bgm-root [data-action=\"bgm-toggle\"]")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().state === 'playing'", timeout=4000)
    check(get_bgm(board)["playing"] is True, "재등장한 도크에서 1-tap 재생 → 재생 중")
    try:
        admin.wait_for_function("() => !document.querySelector('.toast')", timeout=4000)
    except Exception:
        pass

    # --- 메뉴·품절 ---
    print("\n[L12] 메뉴·품절 탭 · 사진 미리보기 · 품절 토글 즉시 저장 · 메뉴 추가")
    admin.click('[data-action="admin-tab"][data-tab="menu"]')
    admin.wait_for_selector(".menu-admin")
    wait_count(admin, ".ma-row", 5)
    admin.wait_for_function("() => Array.from(document.querySelectorAll('.ma-photo')).every(i => i.complete && i.naturalWidth > 0)", timeout=6000)
    check(admin.locator(".ma-photo").count() == 5, "관리자 메뉴 미리보기에도 컬러 사진 5장")
    admin.click('.ma-row[data-menu-row="strawberry"] .soldout-toggle')
    wait_state(admin, "st.menu.find(m => m.id === 'strawberry').soldOut === true")
    wait_text(admin, ".toast", "품절 상태를 저장했습니다", timeout=4000)
    check(admin.locator('.ma-row[data-menu-row="strawberry"] .soldout-toggle.on').count() == 1, "딸기라떼 품절 토글 즉시 저장")
    check(admin.locator(".save-bar").count() == 0, "품절 토글은 저장 바가 남지 않음(즉시 저장)")
    check_overflow(admin, "관리자 메뉴·품절")
    shot(admin, "admin-menu.png")

    sub.goto(BASE + "/?mode=sub")
    sub.wait_for_selector(".view-welcome")
    sub.click(".cta-primary")
    sub.wait_for_selector(".view-party")
    sub.click('[data-action="confirm-party"]')
    sub.wait_for_selector(".view-order")
    wait_count(sub, ".menu-card", 5)
    sub.wait_for_selector('.menu-card[data-id="strawberry"].soldout', timeout=4000)
    check(sub.inner_text('.menu-card[data-id="strawberry"] .soldout-overlay').strip() == "품절", "서브 태블릿에 품절 오버레이 표시")
    sub.click('.menu-card[data-id="strawberry"]', force=True)
    sub.wait_for_selector(".toast", timeout=3000)
    check("품절" in sub.inner_text(".toast"), "품절 메뉴 클릭 → 추가 차단 토스트")
    check(sub.inner_text("[data-cart-count]").strip() == "0", "품절 메뉴는 장바구니에 담기지 않음")
    shot(sub, "order-soldout.png", keep_toast=True)
    admin.click('.ma-row[data-menu-row="strawberry"] .soldout-toggle')
    wait_state(admin, "st.menu.find(m => m.id === 'strawberry').soldOut === false")
    sub.wait_for_function("() => !document.querySelector('.menu-card[data-id=\"strawberry\"]').classList.contains('soldout')", timeout=6000)
    check(True, "품절 해제 → 서브 태블릿 즉시 판매 재개")

    admin.fill("#add-name", "솜사탕")
    admin.select_option('[data-input="add-category"]', "snack")
    admin.click('.icon-opt[data-icon="candy"]')
    admin.fill('[data-input="add-stock"]', "20")
    admin.click('[data-action="menu-add"]')
    wait_count(admin, ".ma-row", 6)
    admin.wait_for_selector("[data-save-bar]", timeout=3000)
    check(admin.inner_text(".save-bar .sb-text b").strip() == "1", "저장 바에 변경사항 1개 표시")
    settle(admin)
    shot(admin, "admin-menu-edit.png")
    admin.click('[data-action="menu-save"]')
    wait_state(admin, "st.menu.length === 6 && st.menu.some(m => m.name === '솜사탕' && m.stock === 20 && m.price === 0)")
    wait_text(admin, ".toast", "메뉴를 저장했습니다", timeout=4000)
    check(admin.locator(".save-bar").count() == 0, "저장 후 저장 바 사라짐")
    sub.wait_for_function("() => document.querySelectorAll('.menu-card').length === 6", timeout=6000)
    sub.wait_for_function("() => { const c = document.querySelector('.menu-card[data-id^=\"item_\"]'); return c && c.innerText.includes('솜사탕') && c.innerText.includes('무료') && c.innerText.includes('남은 20개'); }", timeout=6000)
    check(True, "서브 태블릿에 새 메뉴(솜사탕 · 무료 · 남은 20개) 즉시 반영")

    # --- 통계·설정 ---
    print("\n[L13] 통계·설정 탭 · 먹고가기 전용 통계 · CSV 없음 · Supabase 설정 카드")
    admin.click('[data-action="admin-tab"][data-tab="stats"]')
    admin.wait_for_selector(".stats-grid")
    settle(admin)
    big = admin.inner_text(".stat-big .num").strip()
    check(big == "3", "오늘 총 주문 3건 (취소 제외)", big)
    legend = admin.inner_text(".split-legend").replace("\n", " ")
    check("먹고가기 3" in legend and "포장" not in legend, "먹고가기 3건만 표시 (포장하기 없음)", legend)
    lines_txt = admin.inner_text(".stats-grid").replace("\n", " ")
    check("총 배부 수량 5개" in lines_txt.replace("  ", " ") or "5개" in lines_txt, "총 배부 수량 5개 (3+1+1)")
    check("총 방문 인원 (주문 기준) 9명" in lines_txt or "9명" in lines_txt, "총 방문 인원 9명 (3+2+4)")
    bar_txt = admin.locator(".scard", has_text="메뉴별 주문 수량").first.inner_text()
    check("아이스티" in bar_txt and "2개" in bar_txt and "뻥튀기" in bar_txt, "메뉴별 주문 수량 바 차트")
    # --- 기록 초기화 밴드 (v3) ---
    band = admin.locator(".reset-card")
    check(band.count() == 1 and admin.evaluate("() => document.querySelector('.stats-grid').firstElementChild.classList.contains('reset-card')"), "기록 초기화 밴드가 통계·설정 첫 번째 카드")
    band_box = band.bounding_box()
    check(band_box is not None and band_box["y"] < 220 and band_box["y"] + band_box["height"] < 800, f"기록 초기화 밴드가 스크롤 없이 최상단에 보임 (y={band_box['y']:.0f})")
    band_txt = " ".join(band.inner_text().split())
    check("기록 초기화" in band_txt and "테스트 기록 초기화" in band_txt, "밴드 제목 = '기록 초기화 · 테스트 기록 초기화'", band_txt[:80])
    check("오늘 주문 3건" in band_txt, "밴드에 오늘 주문 3건 표시", band_txt[:100])
    check("오늘 주문 초기화" in band.locator('[data-action="reset-today"]').inner_text() and "전체 주문 기록 비우기" in band.locator('[data-action="reset-all"]').inner_text(), "두 초기화 버튼(오늘 / 전체) 노출")
    check(band.locator('[data-action="reset-all"]').evaluate("el => getComputedStyle(el).backgroundColor") == "rgb(0, 0, 0)", "전체 비우기 버튼 = 검정(빨강 없음)")
    check(admin.locator('.warn-card [data-action="reset-today"], .warn-card [data-action="reset-all"]').count() == 0 and "관리자 종료" in admin.inner_text(".warn-card") and "태블릿 주소 · 관리자 종료" in admin.inner_text(".warn-card"), "하단 카드는 '태블릿 주소 · 관리자 종료'만 유지")
    check("포장" not in admin.inner_text(".stats-grid") and "매출" not in admin.inner_text(".stats-grid"), "통계 탭에 포장하기·매출 없음")
    check(admin.locator('[data-action="export-csv"]').count() == 0 and "CSV" not in admin.inner_text(".view-admin"), "CSV 버튼·문구 완전 제거")
    check(admin.locator(".supa-card").count() == 1, "관리자 설정에 Supabase 연동 카드")
    check("로컬 모드 · Supabase 미연결" in admin.inner_text(".supa-status"), "Supabase 카드 상태 = 로컬 모드 · Supabase 미연결")
    check(admin.locator('.supa-card [data-input="supa-url"]').count() == 1 and admin.locator('.supa-card [data-input="supa-key"]').count() == 1, "URL·Anon Key 입력칸")
    check(admin.locator('.supa-card [data-action="supa-test"]').count() == 1 and admin.locator('.supa-card [data-action="supa-disconnect"]').count() == 1, "연결 테스트 · 연결 해제 버튼")
    # --- v4: 호출판 배경음악 밴드 (저장된 설정 표시) ---
    bgb = admin.locator("[data-bgm-section]")
    check(bgb.count() == 1 and bgb.is_visible(), "통계·설정에 호출판 배경음악 밴드 표시")
    check(admin.input_value('[data-input="bgm-url"]') == BGM_PLAYLIST_URL, "저장된 YouTube 플레이리스트 URL 표시")
    check(admin.locator("[data-bgm-badge].ok").count() == 1 and admin.inner_text("[data-bgm-badge]").strip() == "플레이리스트 인식됨", "배지 = 플레이리스트 인식됨 (ok)")
    check(admin.inner_text("[data-bgm-vol-label]").strip() == "65%" and admin.locator('[data-action="toggle-bgm"]').get_attribute("aria-checked") == "true", "볼륨 65% · 토글 ON 상태 표시")
    bb = bgb.bounding_box()
    check(bb is not None and bb["y"] + bb["height"] <= 800, f"호출판 배경음악 밴드가 1280×800 스크린샷 안에 보임 (bottom={bb['y'] + bb['height']:.0f})")
    check(admin.locator(".bgm-band .bgm-title").evaluate("el => getComputedStyle(el).color") == "rgb(0, 0, 0)" and admin.locator(".bgm-band [data-action=\"save-bgm\"]").evaluate("el => getComputedStyle(el).backgroundColor") == "rgb(0, 0, 0)", "배경음악 밴드도 무신사 검정·흰색 모노크롬")
    no_secrets_in_page(admin, "통계·설정")
    check_overflow(admin, "관리자 통계·설정")
    shot(admin, "admin-stats.png")
    admin.click('[data-action="supa-test"]')
    admin.wait_for_selector(".toast", timeout=2500)
    check("Project URL과 Anon Key를 모두 입력해 주세요" in admin.inner_text(".toast"), "빈 입력으로 연결 테스트 → 안내 토스트")
    try:
        admin.wait_for_function("() => !document.querySelector('.toast')", timeout=4000)
    except Exception:
        pass

    # --- 부스 이름 · PIN 변경 ---
    print("\n[L14] 부스 이름 변경 · 스태프 PIN 변경 → 새 PIN으로만 잠금 해제")
    admin.fill('[data-input="booth-name"]', "2학년 3반 부스")
    admin.click('[data-action="save-booth"]')
    wait_state(admin, "st.boothName === '2학년 3반 부스'")
    wait_text(admin, ".toast", "부스 이름을 저장했습니다", timeout=4000)
    sub.click(".back-btn")
    sub.wait_for_selector(".view-welcome")
    wait_text(sub, ".welcome-title", "2학년 3반 부스", timeout=6000)
    check(True, "부스 이름 변경 → 서브 환영 화면에 즉시 반영")
    check("2학년 3반 부스" in admin.inner_text(".admin-brand"), "관리자 상단 바에도 새 부스 이름")
    try:
        admin.wait_for_function("() => !document.querySelector('.toast')", timeout=4000)
    except Exception:
        pass

    admin.fill('[data-input="pin-new"]', "4321")
    admin.fill('[data-input="pin-new2"]', "4321")
    admin.click('[data-action="save-pin"]')
    admin.wait_for_selector(".view-welcome", timeout=6000)
    wait_text(admin, ".toast", "PIN을 변경했습니다", timeout=4000)
    check(True, "PIN 변경 → 관리자 모드 자동 잠금(환영 화면)")
    stored2 = admin.evaluate("() => JSON.parse(localStorage.getItem('festival-kiosk-v2'))")
    check(stored2["pinHash"] == hashlib.sha256(b"4321").hexdigest(), "새 PIN도 SHA-256 해시로만 저장")
    check("4321" not in json.dumps(stored2) and "0209" not in json.dumps(stored2), "저장소에 평문 PIN 없음")
    admin.click(".admin-gear")
    admin.wait_for_selector(".view-pin")
    press_pin(admin, "0209")
    wait_text(admin, "[data-pin-error]", "PIN이 올바르지 않습니다")
    check(True, "이전 PIN 0209 거부")
    press_pin(admin, "4321")
    admin.wait_for_selector(".view-admin", timeout=6000)
    check(True, "새 PIN 4321로 관리자 모드 진입")

    # --- 기록 초기화 강화 (v3) ---
    print("\n[L15] 기록 초기화 — 상단 밴드 · 개수 확인 모달 · 오늘/전체 비우기 · #001 재시작")
    # 화면에 보이지 않는 이전 날짜 기록 2건을 로컬 저장소에 심어 전체 비우기 검증
    seeded = admin.evaluate("""() => {
        const k = 'festival-kiosk-v2';
        const s = JSON.parse(localStorage.getItem(k));
        const mk = (no, day, status, name) => ({
            id: 'ord_old_' + no, orderNo: no, day, partySize: 2, party_size: 2, customerName: name,
            status, items: [{ id: 'icetea', name: '아이스티', qty: 1 }], totalQty: 1, totalPrice: 0,
            createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
            doneAt: null, calledAt: null, pickedUpAt: null,
        });
        s.orders.push(mk(9, '2026-12-29', 'cancelled', '어제취소'));
        s.orders.push(mk(10, '2026-12-29', 'picked_up', '어제수령'));
        s.rev += 1;
        localStorage.setItem(k, JSON.stringify(s));
        return s.orders.length;
    }""")
    check(seeded == 5, "로컬 저장소에 오늘 3건 + 이전 날짜 2건 = 5건", str(seeded))
    admin.reload()
    admin.wait_for_selector(".view-admin", timeout=8000)
    admin.click('[data-action="admin-tab"][data-tab="stats"]')
    admin.wait_for_selector(".stats-grid")
    # PIN 변경(4321) 후 잠긴 호출 현황판을 새 PIN으로 다시 열어 둠
    if board.locator(".view-pin").count() > 0:
        press_pin(board, "4321")
        board.wait_for_selector(".view-board", timeout=6000)
    board.wait_for_function("() => document.querySelectorAll('.bp-num').length > 0", timeout=5000)
    check(True, "초기화 전 호출 현황판에 주문 타일 표시")
    board_tiles_before = board.locator(".bp-num").count()

    # 오늘 주문 초기화 → 모달에 3건 표시 → 오늘만 삭제 + 카운터 0
    admin.click('[data-action="reset-today"]')
    admin.wait_for_selector(".modal-overlay .sheet")
    check("오늘 주문 기록을 초기화할까요?" in admin.inner_text(".sheet-title"), "오늘 초기화 확인 모달 표시")
    cnt = " ".join(admin.inner_text(".sheet-count").split())
    check(cnt == "삭제될 오늘 주문 3건", "모달에 삭제될 오늘 주문 3건 표시", cnt)
    check("3건" in admin.inner_text(".sheet-msg"), "모달 안내문에 '3건' 포함", admin.inner_text(".sheet-msg"))
    mstyle = admin.evaluate("""() => { const b = document.querySelector('.sheet-actions .btn-dark, .sheet-actions .btn-confirm'); const cs = getComputedStyle(b); return { bg: cs.backgroundColor, color: cs.color, title: getComputedStyle(document.querySelector('.sheet-title')).color }; }""")
    check(mstyle["bg"] == "rgb(0, 0, 0)" and mstyle["color"] == "rgb(255, 255, 255)" and mstyle["title"] == "rgb(0, 0, 0)", "초기화 모달 = 검정/흰색 모노크롬 (빨강 없음)", str(mstyle))
    admin.click('[data-action="confirm-modal"]')
    wait_state(admin, "st.orders.length === 0")
    wait_text(admin, ".toast", "3건 초기화 완료 · 다음 주문 #001", timeout=4000)
    check(True, "토스트 '3건 초기화 완료 · 다음 주문 #001'")
    check(admin.inner_text(".kpi.k-orders .k-val").replace("\n", "") == "0건", "오늘 초기화 후 오늘 주문 0건")
    after_today = admin.evaluate("""() => { const s = JSON.parse(localStorage.getItem('festival-kiosk-v2')); return { n: s.orders.length, days: s.orders.map(o => o.day), lastNo: s.counter.lastNo, day: s.counter.day }; }""")
    check(after_today["n"] == 2 and all(d == "2026-12-29" for d in after_today["days"]), "오늘 초기화는 오늘 기록만 삭제 · 이전 날짜 2건 유지", str(after_today))
    check(after_today["lastNo"] == 0 and after_today["day"] == today_kst(), "오늘 주문번호 카운터 0으로 리셋 (#001 재시작)", str(after_today))
    board.wait_for_function("() => document.querySelectorAll('.bp-num').length === 0", timeout=6000)
    check(True, f"호출 현황판도 즉시 비워짐 (초기화 전 {board_tiles_before}개 타일 → 0개 · BroadcastChannel 동기화)")

    # 전체 주문 기록 비우기 → 숨은 이전 날짜 2건까지 모달에 표시 → 전부 삭제
    try:
        admin.wait_for_function("() => !document.querySelector('.toast')", timeout=4000)
    except Exception:
        pass
    admin.click('[data-action="reset-all"]')
    admin.wait_for_selector(".modal-overlay .sheet", timeout=5000)
    check("전체 주문 기록을 모두 비울까요?" in admin.inner_text(".sheet-title"), "전체 비우기 확인 모달 표시")
    cnt = " ".join(admin.inner_text(".sheet-count").split())
    check(cnt == "삭제될 전체 주문 2건", "화면에 없던 이전 날짜 2건까지 모달에 표시", cnt)
    check("2건" in admin.inner_text(".sheet-msg"), "전체 비우기 안내문에 '2건' 포함")
    admin.click('[data-action="confirm-modal"]')
    wait_text(admin, ".toast", "2건 초기화 완료 · 다음 주문 #001", timeout=4000)
    after_all = admin.evaluate("""() => { const s = JSON.parse(localStorage.getItem('festival-kiosk-v2')); return { n: s.orders.length, lastNo: s.counter.lastNo }; }""")
    check(after_all["n"] == 0 and after_all["lastNo"] == 0, "전체 비우기 → localStorage 주문 0건 · 카운터 0", str(after_all))

    # 초기화 후 첫 주문은 다시 #001
    try:
        admin.wait_for_function("() => !document.querySelector('.toast')", timeout=4000)
    except Exception:
        pass
    sub.click(".cta-primary")
    sub.wait_for_selector(".view-party")
    sub.click('[data-action="confirm-party"]')
    sub.wait_for_selector(".view-order")
    sub.click('.menu-card[data-id="icetea"]')
    sub.fill('[data-input="cart-name"]', "한지민")
    sub.click(".cart-submit")
    sub.wait_for_selector(".view-complete", timeout=8000)
    wait_text(sub, "[data-order-no]", "#001")
    check("한지민" in sub.inner_text("[data-complete-meta]"), "초기화 후 다음 주문은 다시 #001 (한지민)")
    wait_state(admin, "st.orders.length === 1 && st.orders[0].orderNo === 1 && st.orders[0].customerName === '한지민'")
    check(True, "관리자 상태에도 #001 한지민 즉시 반영 (BroadcastChannel)")

    admin.click('[data-action="lock-admin"]')
    admin.wait_for_selector(".view-welcome")
    check(True, "관리자 종료 → 환영 화면 복귀")
    admin.goto(BASE + "/?mode=admin")
    admin.wait_for_selector(".view-pin", timeout=8000)
    check(True, "관리자 종료 후 새로고침 시 PIN 잠금")

    # --- 주문 취소 · 되돌리기 (v3) ---
    print("\n[L16] 주문 되돌리기 — 되돌리기 토스트 · ← 대기로/← 제조중으로 · 최근 수령·취소 내역")
    press_pin(admin, "4321")
    admin.wait_for_selector(".view-admin", timeout=8000)
    admin.wait_for_selector('.kcol-new .kcard:has-text("#001")', timeout=6000)

    def local_order(no):
        return admin.evaluate("(no) => JSON.parse(localStorage.getItem('festival-kiosk-v2')).orders.find(o => o.orderNo === no)", no)

    # (1) 제조 시작 → 되돌리기 토스트 → 대기 복귀 (새 주문 띵동 없음)
    chime0 = get_ui(admin)["chimeCount"]
    admin.click('.kcol-new .kcard [data-action="order-status"][data-status="making"]')
    admin.wait_for_selector(".kcol-making .kcard", timeout=6000)
    admin.wait_for_selector(".undo-toast", timeout=3000)
    utxt = " ".join(admin.inner_text(".undo-toast").split())
    check("#001 한지민 제조 시작" in utxt and "되돌리기" in utxt, "제조 시작 → 되돌리기 토스트 '#001 한지민 제조 시작'", utxt)
    ust = admin.evaluate("""() => { const t = document.querySelector('.undo-toast'); const b = document.querySelector('.undo-toast .undo-btn'); const cs = getComputedStyle(t); const bs = getComputedStyle(b); return { bg: cs.backgroundColor, color: cs.color, bbg: bs.backgroundColor, bcolor: bs.color, pe: cs.pointerEvents, bpe: bs.pointerEvents, label: b.innerText.trim() }; }""")
    check(ust["bg"] == "rgb(0, 0, 0)" and ust["color"] == "rgb(255, 255, 255)", "되돌리기 토스트 = 검정 바탕 · 흰 글씨", str(ust))
    check(ust["label"] == "되돌리기" and ust["bpe"] == "auto" and ust["pe"] == "auto", "토스트 안 '되돌리기' 버튼 클릭 가능", str(ust))
    admin.wait_for_timeout(1200)
    check(admin.locator(".undo-toast").count() == 1 and get_ui(admin)["undoOpen"] is True, "되돌리기 토스트가 잠시 유지됨")
    admin.click('.undo-toast [data-action="undo-last"]')
    admin.wait_for_selector(".kcol-new .kcard", timeout=6000)
    check(admin.locator(".undo-toast").count() == 0 and get_ui(admin)["undoOpen"] is False, "되돌리기 클릭 → 토스트 닫힘")
    wait_text(admin, ".toast", "되돌리기 완료", timeout=3000)
    o = local_order(1)
    check(o["status"] == "new", "되돌리기 → 주문 상태 대기(new)로 복원", str(o.get("status")))
    check(get_ui(admin)["chimeCount"] == chime0, "되돌려 대기로 돌아와도 새 주문 띵동 없음", str(get_ui(admin)["chimeCount"]))

    # (2) 제조중 카드 버튼: 완료 · 호출 / ← 대기로 / 취소
    admin.click('.kcol-new .kcard [data-action="order-status"][data-status="making"]')
    admin.wait_for_selector(".kcol-making .kcard", timeout=6000)
    mbtns = [t.strip() for t in admin.locator('.kcol-making .kcard .kcard-actions button').all_inner_texts()]
    check(any("완료 · 호출" in t for t in mbtns) and any("← 대기로" in t for t in mbtns) and any(t == "취소" for t in mbtns), "제조중 카드 버튼 = 완료 · 호출 / ← 대기로 / 취소", str(mbtns))
    admin.click('.kcol-making .kcard [data-action="order-status"][data-status="new"]')
    admin.wait_for_selector(".kcol-new .kcard", timeout=6000)
    check(admin.locator(".kcol-making .kcard").count() == 0 and local_order(1)["status"] == "new", "← 대기로 → 대기 열로 복귀")

    # (3) 완료 카드 버튼: 수령 완료 / 재호출 / ← 제조중으로 / 취소
    admin.click('.kcol-new .kcard [data-action="order-status"][data-status="making"]')
    admin.wait_for_selector(".kcol-making .kcard", timeout=6000)
    admin.click('.kcol-making .kcard [data-action="order-status"][data-status="done"]')
    admin.wait_for_selector(".kcol-done .kcard", timeout=6000)
    dbtns = [t.strip() for t in admin.locator('.kcol-done .kcard .kcard-actions button').all_inner_texts()]
    check(any("수령 완료" in t for t in dbtns) and any("재호출" in t for t in dbtns) and any("← 제조중으로" in t for t in dbtns) and any(t == "취소" for t in dbtns), "완료 카드 버튼 = 수령 완료 / 재호출 / ← 제조중으로 / 취소", str(dbtns))
    admin.click('.kcol-done .kcard [data-action="order-status"][data-status="making"]')
    admin.wait_for_selector(".kcol-making .kcard", timeout=6000)
    check(admin.locator(".kcol-done .kcard").count() == 0 and local_order(1)["status"] == "making", "← 제조중으로 → 제조중 열로 복귀")
    admin.click('.kcol-making .kcard [data-action="order-status"][data-status="done"]')
    admin.wait_for_selector(".kcol-done .kcard", timeout=6000)

    # (4) 완료 → 취소 → 토스트 되돌리기 → 완료 복원 (calledAt 유지)
    o = local_order(1)
    called_before = o["calledAt"]
    check(o["status"] == "done" and bool(called_before), "완료 상태 · calledAt 기록됨", str(o.get("calledAt")))
    admin.click('.kcol-done .kcard [data-action="order-cancel"]')
    admin.wait_for_selector(".modal-overlay .sheet")
    admin.click('[data-action="confirm-modal"]')
    admin.wait_for_function("() => document.querySelectorAll('.kcol-done .kcard').length === 0", timeout=6000)
    wait_text(admin, ".undo-toast", "#001 한지민 취소됨", timeout=3000)
    check(local_order(1)["status"] == "cancelled", "완료 카드 취소 → 상태 cancelled")
    admin.click('.undo-toast [data-action="undo-last"]')
    admin.wait_for_selector(".kcol-done .kcard", timeout=6000)
    o = local_order(1)
    check(o["status"] == "done" and o["calledAt"] == called_before, "취소 되돌리기 → 완료(done) 복원 · calledAt 유지", str({k: o.get(k) for k in ("status", "calledAt")}))

    # (5) 완료 → 제조중 → 대기 → 취소 → 되돌리기 토스트 캡처 → 최근 취소 패널에서 되돌리기
    admin.click('.kcol-done .kcard [data-action="order-status"][data-status="making"]')
    admin.wait_for_selector(".kcol-making .kcard", timeout=6000)
    admin.click('.kcol-making .kcard [data-action="order-status"][data-status="new"]')
    admin.wait_for_selector(".kcol-new .kcard", timeout=6000)
    try:
        admin.wait_for_function("() => !document.querySelector('.toast')", timeout=4000)
    except Exception:
        pass
    chime_cancel = get_ui(admin)["chimeCount"]
    admin.click('.kcol-new .kcard [data-action="order-cancel"]')
    admin.wait_for_selector(".modal-overlay .sheet")
    check("주문을 취소할까요?" in admin.inner_text(".sheet-title") and "재고" in admin.inner_text(".sheet-msg"), "취소 확인 모달(재고 복구 안내)")
    admin.click('[data-action="confirm-modal"]')
    t_cancel = time.time()
    admin.wait_for_function("() => document.querySelectorAll('.kcol-new .kcard').length === 0", timeout=6000)
    wait_text(admin, ".undo-toast", "#001 한지민 취소됨", timeout=3000)
    shot(admin, "admin-undo-toast.png", keep_toast=True)
    chip_c = admin.locator('.recent-chip[data-group="cancelled"]')
    chip_c.click()
    admin.wait_for_selector('.recent-panel[data-recent-panel="cancelled"] .recent-row', timeout=4000)
    unorm = " ".join(admin.locator('.recent-chip[data-group="picked"]').inner_text().split())
    cnorm = " ".join(chip_c.inner_text().split())
    check("".join(unorm.split()) == "수령완료0건" and "".join(cnorm.split()) == "취소1건", "최근 내역 칩: 수령 완료 0건 · 취소 1건", f"{unorm} / {cnorm}")
    p_txt = " ".join(admin.inner_text('.recent-panel[data-recent-panel="cancelled"]').split())
    check("#001" in p_txt and "한지민" in p_txt and "아이스티 ×1" in p_txt and "되돌리기" in p_txt, "취소 패널 행: #001 한지민 · 메뉴 · 되돌리기 버튼", p_txt[:120])
    # 되돌리기 토스트 자동 사라짐 시간 (약 6~8초)
    admin.wait_for_function("() => !document.querySelector('.undo-toast')", timeout=9500)
    elapsed = time.time() - t_cancel
    check(5.0 <= elapsed <= 9.5, f"되돌리기 토스트 자동 사라짐 {elapsed:.1f}초 (약 6~8초 유지)", f"{elapsed:.1f}")
    admin.click('.recent-panel[data-recent-panel="cancelled"] [data-action="restore-order"]')
    admin.wait_for_selector(".kcol-new .kcard", timeout=6000)
    check(local_order(1)["status"] == "new", "취소 패널 되돌리기 → 대기(new) 복귀")
    wait_text(admin, ".toast", "대기로 되돌렸습니다", timeout=3000)
    check(get_ui(admin)["chimeCount"] == chime_cancel, "취소→대기 복구 시에도 새 주문 띵동 없음", str(get_ui(admin)["chimeCount"]))
    check(admin.locator('.recent-panel[data-recent-panel="cancelled"] .recent-row').count() == 0, "복구된 주문은 취소 목록에서 사라짐")

    # (6) 수령 완료 → 최근 수령 완료 패널 되돌리기 → 완료 복귀 + 현황판 호출 타일 복귀
    try:
        admin.wait_for_function("() => !document.querySelector('.toast')", timeout=4000)
    except Exception:
        pass
    admin.click('.kcol-new .kcard [data-action="order-status"][data-status="making"]')
    admin.wait_for_selector(".kcol-making .kcard", timeout=6000)
    admin.click('.kcol-making .kcard [data-action="order-status"][data-status="done"]')
    admin.wait_for_selector(".kcol-done .kcard", timeout=6000)
    board.wait_for_function("() => [...document.querySelectorAll('.bp-num.called')].some(t => t.innerText.includes('#001'))", timeout=6000)
    check(True, "완료 · 호출 → 현황판에 #001 호출 타일 (BroadcastChannel)")
    admin.click('.kcol-done .kcard [data-action="order-status"][data-status="picked_up"]')
    admin.wait_for_function("() => document.querySelectorAll('.kcol-done .kcard').length === 0", timeout=6000)
    check(local_order(1)["status"] == "picked_up", "수령 완료 → 상태 picked_up")
    board.wait_for_function("() => document.querySelectorAll('.bp-num.called').length === 0", timeout=6000)
    check(True, "수령 완료 → 호출 현황판에서 호출 타일 사라짐")
    chip_p = admin.locator('.recent-chip[data-group="picked"]')
    check("".join(chip_p.inner_text().split()) == "수령완료1건", "칩 '수령 완료 1건' 갱신", chip_p.inner_text())
    chip_p.click()
    admin.wait_for_selector('.recent-panel[data-recent-panel="picked"] .recent-row', timeout=4000)
    pktxt = " ".join(admin.inner_text('.recent-panel[data-recent-panel="picked"]').split())
    check("#001" in pktxt and "한지민" in pktxt and "되돌리기" in pktxt, "수령 완료 패널에 #001 한지민 + 되돌리기", pktxt[:120])
    admin.click('.recent-panel[data-recent-panel="picked"] [data-action="restore-order"]')
    admin.wait_for_selector(".kcol-done .kcard", timeout=6000)
    o = local_order(1)
    check(o["status"] == "done" and bool(o["calledAt"]), "수령 완료 되돌리기 → 완료(done) 복귀 · calledAt 유지", str({k: o.get(k) for k in ("status", "calledAt")}))
    board.wait_for_function("() => [...document.querySelectorAll('.bp-num.called')].some(t => t.innerText.includes('#001'))", timeout=6000)
    check(True, "복구된 주문이 호출 현황판 '가지러 오세요!'에 다시 표시")

    # (7) 스크린샷용: #002 주문 → 취소, #001 수령 완료 → 두 내역 패널 + 칸반 되돌리기 버튼
    sub.goto(BASE + "/?mode=sub")
    sub.wait_for_selector(".view-welcome", timeout=10000)
    sub.click(".cta-primary")
    sub.wait_for_selector(".view-party")
    sub.click('.party-opt[data-party="2"]')
    sub.click('[data-action="confirm-party"]')
    sub.wait_for_selector(".view-order")
    sub.click('.menu-card[data-id="choco"]')
    sub.fill('[data-input="cart-name"]', "박지영")
    sub.click(".cart-submit")
    sub.wait_for_selector(".view-complete", timeout=8000)
    wait_text(sub, "[data-order-no]", "#002")
    admin.wait_for_function("() => [...document.querySelectorAll('.kcol-new .kcard')].some(c => c.innerText.includes('#002'))", timeout=6000)
    admin.click('.kcol-new .kcard:has-text("#002") [data-action="order-cancel"]')
    admin.wait_for_selector(".modal-overlay .sheet")
    admin.click('[data-action="confirm-modal"]')
    admin.wait_for_function("() => [...document.querySelectorAll('.kcol-new .kcard')].every(c => !c.innerText.includes('#002'))", timeout=6000)
    # 되돌리기 토스트 사라진 뒤, 패널을 닫고 admin-orders-done.png 촬영 (완료 카드 + 되돌리기 버튼 + 최근 내역 바)
    admin.wait_for_function("() => !document.querySelector('.undo-toast')", timeout=9500)
    ui = get_ui(admin)
    if ui["recentOpen"]["picked"]:
        admin.click('.recent-chip[data-group="picked"]')
    if ui["recentOpen"]["cancelled"]:
        admin.click('.recent-chip[data-group="cancelled"]')
    strip = " ".join(admin.inner_text("[data-recent-bar] .recent-strip").split())
    squash = "".join(strip.split())
    check("최근수령·취소내역" in squash and "수령완료0건" in squash and "취소1건" in squash, "최근 내역 바: 수령 완료 0건 · 취소 1건", strip)
    check("← 제조중으로" in admin.inner_text('.kcol-done .kcard') and "취소" in admin.inner_text('.kcol-done .kcard'), "완료 카드에 되돌리기·취소 버튼 노출")
    shot(admin, "admin-orders-done.png")
    # #001 수령 완료 → 두 패널 모두 행이 있는 최종 최근 내역 스크린샷
    admin.click('.kcol-done .kcard [data-action="order-status"][data-status="picked_up"]')
    admin.wait_for_function("() => document.querySelectorAll('.kcol-done .kcard').length === 0", timeout=6000)
    admin.wait_for_function("() => !document.querySelector('.undo-toast')", timeout=9500)
    if not get_ui(admin)["recentOpen"]["picked"]:
        admin.click('.recent-chip[data-group="picked"]')
    if not get_ui(admin)["recentOpen"]["cancelled"]:
        admin.click('.recent-chip[data-group="cancelled"]')
    admin.wait_for_selector('.recent-panel[data-recent-panel="picked"] .recent-row', timeout=4000)
    admin.wait_for_selector('.recent-panel[data-recent-panel="cancelled"] .recent-row', timeout=4000)
    picked_txt = " ".join(admin.inner_text('.recent-panel[data-recent-panel="picked"]').split())
    cancelled_txt = " ".join(admin.inner_text('.recent-panel[data-recent-panel="cancelled"]').split())
    check("#001" in picked_txt and "한지민" in picked_txt and "되돌리기" in picked_txt, "펼친 수령 완료 목록: #001 한지민 + 되돌리기", picked_txt[:120])
    check("#002" in cancelled_txt and "박지영" in cancelled_txt and "되돌리기" in cancelled_txt, "펼친 취소 목록: #002 박지영 + 되돌리기", cancelled_txt[:120])
    check_overflow(admin, "관리자 주문 관리(최근 내역 펼침)")
    shot(admin, "admin-recent-history.png")

    # --- 마무리 검증 ---
    check(not errors, "브라우저 JS 예외 없음 (local)", str(errors[:3]))
    check(not console_errors, "콘솔 에러 없음 (local · Supabase 미연결에서도 조용함)", str(console_errors[:4]))
    check(not ext_requests, "미연결 상태에서는 Supabase로 요청을 보내지 않음", str(ext_requests[:3]))
    ctx.close()


# ============================================================
# 2. Supabase 모드 (CDN 번들을 mock 으로 대체)
# ============================================================
MOCK_CONFIG_JS = f"window.KIOSK_CONFIG = {{ SUPABASE_URL: '{MOCK_URL}', SUPABASE_ANON_KEY: '{MOCK_KEY}' }};\n"


def mock_db(page):
    return page.evaluate("() => JSON.parse(localStorage.getItem('__mock_supa_db__') || 'null')")


def run_supabase(browser):
    print("\n=== [M] Supabase 모드 — RPC · Realtime(postgres_changes) · 설정 UI (mock 번들) ===")
    mock_body = (ROOT / "tests" / "supabase-mock.js").read_text(encoding="utf-8")
    ctx = browser.new_context(viewport=VIEWPORT, locale="ko-KR")
    ctx.route("**/config.js", lambda route: route.fulfill(status=200, content_type="application/javascript", body=MOCK_CONFIG_JS))
    ctx.route("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/**", lambda route: route.fulfill(status=200, content_type="application/javascript", body=mock_body))
    install_yt_mock(ctx)

    sub = ctx.new_page()
    admin = ctx.new_page()
    board = ctx.new_page()
    errors = []
    console_errors = []

    def watch(p, tag):
        p.on("pageerror", lambda e: errors.append(f"{tag}:{e}"))
        p.on("console", lambda m: console_errors.append(f"{tag}:{m.text}") if m.type == "error" else None)

    for p, tag in ((sub, "sub"), (admin, "admin"), (board, "board")):
        watch(p, tag)

    # --- 연결 ---
    print("\n[M1] Supabase 자동 연결 · 실시간 배지 · config.js 값 사용")
    sub.goto(BASE + "/?mode=sub")
    sub.wait_for_selector(".view-welcome", timeout=15000)
    wait_text(sub, "[data-sync-pill]", "Supabase 실시간 연동", timeout=10000)
    ui = get_ui(sub)
    check(ui["mode"] == "supabase" and ui["sync"] == "supabase", "모드 = supabase · sync = supabase")
    check(ui["supaSource"] == "baked", "설정 출처 = config.js 기본 설정")
    calls = sub.evaluate("() => window.__mockSupaCalls || []")
    check(len(calls) >= 1 and calls[0]["url"] == MOCK_URL and calls[0]["key"] == MOCK_KEY, "createClient(url, publishable key) 호출", str(calls[:1]))
    check(sub.locator('[data-input="supa-url"]').count() == 0, "서브 화면에는 Supabase 설정 UI 없음")

    # --- 주문 #001 (RPC next_order_number + insert) ---
    print("\n[M2] 주문 #001 — RPC next_order_number → kiosk_orders insert (party_size·customer_name)")
    sub.click(".cta-primary")
    sub.wait_for_selector(".view-party")
    sub.click('.party-opt[data-party="2"]')
    sub.click('[data-action="confirm-party"]')
    sub.wait_for_selector(".view-order")
    sub.click('.menu-card[data-id="icetea"]')
    sub.fill('[data-input="cart-name"]', "최유나")
    sub.click(".cart-submit")
    sub.wait_for_selector(".view-complete", timeout=10000)
    wait_text(sub, "[data-order-no]", "#001")
    check("최유나" in sub.inner_text("[data-complete-meta]") and "2명" in sub.inner_text("[data-complete-meta]"), "완료 화면 #001 · 최유나 · 2명")
    db = mock_db(sub)
    check(len(db["kiosk_orders"]) == 1, "mock DB kiosk_orders 1행")
    row = db["kiosk_orders"][0]
    check(row["order_number"] == 1 and row["business_date"] == today_kst(), "row.order_number=1 · business_date=오늘(KST)", str({k: row[k] for k in ("order_number", "business_date")}))
    check(row["party_size"] == 2 and row["customer_name"] == "최유나" and row["status"] == "new", "row.party_size=2 · customer_name=최유나 · status=new")
    check(row["items"] == [{"id": "icetea", "name": "아이스티", "qty": 1}], "row.items JSONB = [{id, name, qty}]", str(row["items"]))
    check("type" not in row and "total_qty" not in row, "kiosk_orders에 type 컬럼 없음")
    check(db["kiosk_counters"][0]["last_no"] == 1, "kiosk_counters.last_no = 1")

    # --- 관리자: Supabase 데이터 로드 · Realtime 반영 ---
    print("\n[M3] 관리자 잠금 해제 · Supabase 주문 표시 · 상태 전이 실시간 반영")
    admin.goto(BASE + "/?mode=admin")
    admin.wait_for_selector(".view-pin", timeout=15000)
    press_pin(admin, "0209")
    admin.wait_for_selector(".view-admin", timeout=8000)
    admin.wait_for_selector(".kcol-new .kcard", timeout=8000)
    card = admin.locator(".kcol-new .kcard").first
    check("#001" in card.inner_text() and "2명" in card.locator(".kcard-party").inner_text() and "최유나" in card.locator(".kcard-name").inner_text(), "관리자 칸반에 Supabase 주문 #001 · 2명 · 최유나 표시")

    admin.click('.kcol-new .kcard [data-action="order-status"][data-status="making"]')
    admin.wait_for_selector(".kcol-making .kcard", timeout=6000)
    check(mock_db(admin)["kiosk_orders"][0]["status"] == "making", "상태 변경이 Supabase kiosk_orders.update 로 저장")
    wait_text(sub, "[data-order-status]", "제조중", timeout=3500)
    check(True, "Realtime UPDATE → 서브 완료 화면에 '제조중' 실시간 반영 (3.5초 내 · 폴링 아님)")

    # --- #002: 새 주문 도착 → 관리자 띵동 (Realtime INSERT) ---
    print("\n[M4] 주문 #002 — 새 주문 INSERT Realtime → 관리자 띵동")
    sub.click(".btn-white")
    sub.wait_for_selector(".view-welcome")
    sub.click(".cta-primary")
    sub.wait_for_selector(".view-party")
    sub.click('.party-opt[data-party="5"]')
    sub.click('[data-action="confirm-party"]')
    sub.wait_for_selector(".view-order")
    sub.click('.menu-card[data-id="gummy"]')
    sub.fill('[data-input="cart-name"]', "정하늘")
    chime_before = get_ui(admin)["chimeCount"]
    sub.click(".cart-submit")
    sub.wait_for_selector(".view-complete", timeout=10000)
    wait_text(sub, "[data-order-no]", "#002")
    admin.wait_for_function("(n) => window.__festivalKiosk.getUI().chimeCount > n", arg=chime_before, timeout=4000)
    check(get_ui(admin)["chimeCount"] > chime_before, "Realtime INSERT → 관리자에서 띵동 재생")
    admin.wait_for_function("() => [...document.querySelectorAll('.kcol-new .kcard')].some(c => c.innerText.includes('#002'))", timeout=4000)
    c2 = admin.locator('.kcol-new .kcard', has_text="#002").first
    check("5명" in c2.locator(".kcard-party").inner_text() and "정하늘" in c2.locator(".kcard-name").inner_text() and "하리보" in c2.inner_text(), "관리자 칸반 #002 (5명 · 정하늘) 실시간 등장")
    db = mock_db(sub)
    check([o["order_number"] for o in db["kiosk_orders"]] == [1, 2], "kiosk_orders 주문번호 [1, 2]")

    # --- 품절 토글 · 메뉴 반영 ---
    print("\n[M5] 메뉴·품절 — kiosk_menu update & Realtime → 서브 품절 표시")
    admin.click('[data-action="admin-tab"][data-tab="menu"]')
    admin.wait_for_selector(".menu-admin")
    wait_count(admin, ".ma-row", 5)
    admin.click('.ma-row[data-menu-row="strawberry"] .soldout-toggle')
    admin.wait_for_function("() => { const r = JSON.parse(localStorage.getItem('__mock_supa_db__')).kiosk_menu.find(m => m.id === 'strawberry'); return r && r.sold_out === true; }", timeout=5000)
    check(True, "품절 토글 → kiosk_menu.sold_out = true 저장")
    sub.goto(BASE + "/?mode=sub")
    sub.wait_for_selector(".view-welcome", timeout=15000)
    wait_text(sub, "[data-sync-pill]", "Supabase 실시간 연동", timeout=10000)
    sub.click(".cta-primary")
    sub.wait_for_selector(".view-party")
    sub.click('[data-action="confirm-party"]')
    sub.wait_for_selector(".view-order")
    wait_count(sub, ".menu-card", 5)
    sub.wait_for_selector('.menu-card[data-id="strawberry"].soldout', timeout=4000)
    check(True, "서브 주문 화면에 품절 표시 (Supabase 메뉴 조회)")
    admin.click('.ma-row[data-menu-row="strawberry"] .soldout-toggle')
    sub.wait_for_function("() => !document.querySelector('.menu-card[data-id=\"strawberry\"]').classList.contains('soldout')", timeout=4000)
    check(True, "품절 해제 Realtime → 서브 태블릿 즉시 판매 재개 (4초 내)")

    # --- 호출 현황판 · Realtime UPDATE → 띵동 + 이름 ---
    print("\n[M6] 호출 현황판 — 현황판에서도 Supabase Realtime · 호출 타일에 주문자 이름")
    board.goto(BASE + "/?mode=board")
    board.wait_for_selector(".view-pin", timeout=15000)
    press_pin(board, "0209")
    board.wait_for_selector(".view-board", timeout=8000)
    wait_text(board, ".board-pane .bp-body", "#002")
    bc0 = get_ui(board)["chimeCount"]
    admin.click('[data-action="admin-tab"][data-tab="orders"]')
    admin.wait_for_selector(".kanban")
    admin.click('.kcol-new .kcard:has-text("#002") [data-action="order-status"][data-status="making"]')
    admin.wait_for_function("() => [...document.querySelectorAll('.kcol-making .kcard')].some(c => c.innerText.includes('#002'))", timeout=5000)
    admin.click('.kcol-making .kcard:has-text("#002") [data-status="done"]')
    admin.wait_for_function("() => [...document.querySelectorAll('.kcol-done .kcard')].some(c => c.innerText.includes('#002'))", timeout=5000)
    board.wait_for_function("() => document.querySelectorAll('.bp-num.called').length === 1", timeout=4000)
    board.wait_for_function("(n) => window.__festivalKiosk.getUI().chimeCount > n", arg=bc0, timeout=4000)
    check(get_ui(board)["chimeCount"] > bc0, "Realtime UPDATE(완료·호출) → 현황판에서 띵동 재생")
    btxt = board.inner_text(".bp-num.called").replace("\n", " ")
    check("#002" in btxt and "정하늘" in btxt, "호출 타일 #002 + 정하늘", btxt)
    dbo = mock_db(admin)["kiosk_orders"]
    row2 = [o for o in dbo if o["order_number"] == 2][0]
    check(row2["status"] == "done" and row2["called_at"], "kiosk_orders.called_at 기록됨")

    # --- 주문번호 원자적 발급 (동시 호출) ---
    print("\n[M7] next_order_number 동시 호출 → 서로 다른 번호")
    res = admin.evaluate("""async () => {
        const c = window.supabase.createClient(location.origin, 'k');
        const d = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
        const rs = await Promise.all([c.rpc('next_order_number', { p_date: d }), c.rpc('next_order_number', { p_date: d })]);
        return rs.map(r => r.data);
    }""")
    check(len(set(res)) == 2 and sorted(res) == [3, 4], "동시 RPC 2회 → 번호 3, 4 (중복 없음)", str(res))

    # --- 부스 이름 변경 (settings Realtime) ---
    print("\n[M8] 부스 이름 변경 → kiosk_settings update → 서브 실시간 반영")
    sub.goto(BASE + "/?mode=sub")
    sub.wait_for_selector(".view-welcome", timeout=15000)
    wait_text(sub, "[data-sync-pill]", "Supabase 실시간 연동", timeout=10000)
    admin.click('[data-action="admin-tab"][data-tab="stats"]')
    admin.wait_for_selector(".stats-grid")
    admin.fill('[data-input="booth-name"]', "Se0pi 부스")
    admin.click('[data-action="save-booth"]')
    wait_text(admin, ".toast", "부스 이름을 저장했습니다", timeout=5000)
    db = mock_db(admin)
    check([s["value"] for s in db["kiosk_settings"] if s["key"] == "booth_name"] == ["Se0pi 부스"], "kiosk_settings.booth_name 저장")
    wait_text(sub, ".welcome-title", "Se0pi 부스", timeout=4000)
    check(True, "Realtime UPDATE → 서브 환영 화면 부스 이름 실시간 반영")
    try:
        admin.wait_for_function("() => !document.querySelector('.toast')", timeout=4000)
    except Exception:
        pass

    # --- 호출판 배경음악 (kiosk_settings key/value · SQL 변경 없이 동작) ---
    print("\n[M8b] 호출판 배경음악 — kiosk_settings key/value 저장 · Realtime으로 호출판 즉시 반영")
    admin.fill('[data-input="bgm-url"]', BGM_VIDEO_URL)
    admin.evaluate("""() => {
        const r = document.querySelector('[data-input="bgm-volume"]');
        r.value = '55'; r.dispatchEvent(new Event('input', { bubbles: true }));
    }""")
    admin.click('[data-action="save-bgm"]')
    wait_text(admin, ".toast", "호출판 배경음악을 저장했습니다", timeout=5000)
    db = mock_db(admin)
    smap = {s["key"]: s["value"] for s in db["kiosk_settings"]}
    check(smap.get("bgm_url") == BGM_VIDEO_URL and smap.get("bgm_enabled") == "1" and smap.get("bgm_volume") == "55", "kiosk_settings에 bgm_url · bgm_enabled='1' · bgm_volume='55' 행 저장 (새 컬럼 없음)", str({k: smap.get(k) for k in ("bgm_url", "bgm_enabled", "bgm_volume")}))
    check(all(set(r.keys()) <= {"key", "value", "updated_at"} for r in db["kiosk_settings"]), "kiosk_settings 행은 key/value/updated_at 만 사용 (스키마 변경 불필요)")
    board.wait_for_function("() => { const b = window.__festivalKiosk.getBgm(); return b.mounted === true && b.ready === true && b.kind === 'video' && b.videoId === 'dQw4w9WgXcQ'; }", timeout=8000)
    bg = get_bgm(board)
    check(bg["kind"] == "video" and bg["videoId"] == BGM_VIDEO_ID and bg["volume"] == 55, "호출판 Realtime 반영: 단일 영상 · 볼륨 55", str(bg))
    check(board.locator("#bgm-root [data-bgm-dock].single").count() == 1, "단일 영상 → single 도크")
    check(board.locator("#bgm-root .bgm-prev").is_hidden() and board.locator("#bgm-root .bgm-next").is_hidden(), "단일 영상에서는 이전/다음 곡 버튼 숨김")
    vcreate = board.evaluate("() => window.__ytMock.last('create')")
    check(vcreate.get("videoId") == BGM_VIDEO_ID and vcreate.get("loop") == 1 and vcreate.get("playlist") == BGM_VIDEO_ID, "YT.Player 단일 영상: videoId + loop=1 · playlist=videoId", str(vcreate))
    board.wait_for_function("() => window.__festivalKiosk.getBgm().state === 'blocked'", timeout=4000)
    check(board.inner_text("[data-bgm-status]").strip() == "대기 중 · 눌러서 켜기", "호출판 상태 = 대기 중 · 눌러서 켜기")
    board.click("#bgm-root [data-action=\"bgm-toggle\"]")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().state === 'playing'", timeout=4000)
    check(board.inner_text("[data-bgm-status]").strip() == "재생 중 · 단일 영상", "1-tap 재생 → 재생 중 · 단일 영상", board.inner_text("[data-bgm-status]"))
    nv0 = board.evaluate("() => window.__ytMock.count('nextVideo')")
    board.evaluate("() => window.__ytMock.emitError(150)")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().state === 'error'", timeout=2000)
    check("외부 재생이 제한" in board.inner_text("[data-bgm-status]"), "단일 영상 오류 150 → '이 영상은 외부 재생이 제한됩니다' 안내", board.inner_text("[data-bgm-status]"))
    check(board.evaluate("() => window.__ytMock.count('nextVideo')") == nv0, "단일 영상 오류 시 자동 다음 곡 넘김 없음")
    # 관리자에서 플레이리스트로 변경 → 호출판 도크 즉시 교체
    admin.fill('[data-input="bgm-url"]', BGM_PLAYLIST_URL)
    admin.click('[data-action="save-bgm"]')
    board.wait_for_function("(id) => { const b = window.__festivalKiosk.getBgm(); return b.mounted === true && b.kind === 'playlist' && b.listId === id && b.ready === true; }", arg=BGM_PLAYLIST_ID, timeout=8000)
    check(board.locator("#bgm-root [data-bgm-dock].single").count() == 0 and board.locator("#bgm-root .bgm-next").is_visible(), "플레이리스트로 변경 → 도크 교체 · 다음 곡 버튼 표시")
    check(board.evaluate("() => window.__ytMock.count('destroy') >= 1"), "URL 변경 시 이전 플레이어 destroy()")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().state === 'blocked'", timeout=4000)
    board.click("#bgm-root [data-action=\"bgm-toggle\"]")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().state === 'playing'", timeout=4000)
    check(board.inner_text("[data-bgm-status]").strip() == "재생 중 · 플레이리스트", "새 플레이리스트 1-tap 재생")
    # 관리자 OFF → Realtime으로 도크 제거
    admin.click('[data-action="toggle-bgm"]')
    admin.click('[data-action="save-bgm"]')
    board.wait_for_function("() => window.__festivalKiosk.getBgm().mounted === false", timeout=6000)
    check(board.locator("[data-bgm-dock]").count() == 0, "관리자 OFF → Realtime으로 호출판 도크 제거")
    db = mock_db(admin); smap = {s["key"]: s["value"] for s in db["kiosk_settings"]}
    check(smap.get("bgm_enabled") == "0", "kiosk_settings.bgm_enabled = '0'")
    # 다시 ON → 도크 재등장 → 링크 지우기
    admin.click('[data-action="toggle-bgm"]')
    admin.click('[data-action="save-bgm"]')
    board.wait_for_function("() => window.__festivalKiosk.getBgm().mounted === true", timeout=6000)
    check(True, "관리자 다시 ON → 도크 재등장")
    admin.click('[data-action="clear-bgm"]')
    wait_text(admin, ".toast", "호출판 배경음악 링크를 지웠습니다", timeout=5000)
    db = mock_db(admin); smap = {s["key"]: s["value"] for s in db["kiosk_settings"]}
    check(smap.get("bgm_url") == "", "링크 지우기 → kiosk_settings.bgm_url = ''")
    board.wait_for_function("() => window.__festivalKiosk.getBgm().mounted === false && document.getElementById('bgm-root').innerHTML === ''", timeout=5000)
    check(board.locator("[data-bgm-dock]").count() == 0, "링크 지우기 → 호출판 도크 즉시 제거 (Realtime)")
    try:
        admin.wait_for_function("() => !document.querySelector('.toast')", timeout=4000)
    except Exception:
        pass

    # --- PIN 변경 (settings admin_pin_hash) ---
    print("\n[M9] 스태프 PIN 변경 → kiosk_settings.admin_pin_hash 저장 · 새 PIN으로만 해제")
    admin.fill('[data-input="pin-new"]', "4321")
    admin.fill('[data-input="pin-new2"]', "4321")
    admin.click('[data-action="save-pin"]')
    admin.wait_for_selector(".view-welcome", timeout=6000)
    wait_text(admin, ".toast", "PIN을 변경했습니다", timeout=4000)
    db = mock_db(admin)
    ph = [s["value"] for s in db["kiosk_settings"] if s["key"] == "admin_pin_hash"]
    check(ph == [hashlib.sha256(b"4321").hexdigest()], "admin_pin_hash = SHA-256('4321') 만 저장")
    check("4321" not in json.dumps(db) and "0209" not in json.dumps(db), "mock DB에 평문 PIN 없음")
    admin.click(".admin-gear")
    admin.wait_for_selector(".view-pin")
    press_pin(admin, "0209")
    wait_text(admin, "[data-pin-error]", "PIN이 올바르지 않습니다")
    check(True, "이전 PIN 0209 거부")
    press_pin(admin, "4321")
    admin.wait_for_selector(".view-admin", timeout=6000)
    check(True, "새 PIN 4321로 관리자 진입")

    # --- 오늘 주문 초기화 (RPC reset_kiosk_day) ---
    print("\n[M10] 오늘 주문 초기화 — 상단 밴드 · 개수 모달 · RPC reset_kiosk_day → #001 재시작")
    admin.click('[data-action="admin-tab"][data-tab="stats"]')
    admin.wait_for_selector(".stats-grid")
    check(admin.evaluate("() => document.querySelector('.stats-grid').firstElementChild.classList.contains('reset-card')"), "Supabase 모드: 기록 초기화 밴드가 통계·설정 최상단")
    rpc_before = admin.evaluate("() => (window.__mockSupaRpcCalls || []).length")
    admin.click('[data-action="reset-today"]')
    admin.wait_for_selector(".modal-overlay .sheet")
    cnt = " ".join(admin.inner_text(".sheet-count").split())
    check(cnt == "삭제될 오늘 주문 2건", "모달에 삭제될 오늘 주문 2건 표시", cnt)
    check("2건" in admin.inner_text(".sheet-msg"), "안내문에 2건 포함")
    admin.click('[data-action="confirm-modal"]')
    admin.wait_for_function("() => JSON.parse(localStorage.getItem('__mock_supa_db__')).kiosk_orders.length === 0", timeout=6000)
    wait_text(admin, ".toast", "2건 초기화 완료 · 다음 주문 #001", timeout=4000)
    check(True, "토스트 '2건 초기화 완료 · 다음 주문 #001'")
    db = mock_db(admin)
    check(len(db["kiosk_orders"]) == 0 and len(db["kiosk_counters"]) == 0, "kiosk_orders·kiosk_counters 비워짐")
    calls = admin.evaluate("() => (window.__mockSupaRpcCalls || []).slice(%d)" % rpc_before)
    check([c["fn"] for c in calls] == ["reset_kiosk_day"] and calls[0]["params"].get("p_date") == today_kst(), "RPC reset_kiosk_day(오늘) 1회 호출", str(calls))
    wait_state(admin, "st.orders.length === 0")
    sub.click(".cta-primary")
    sub.wait_for_selector(".view-party")
    sub.click('[data-action="confirm-party"]')
    sub.wait_for_selector(".view-order")
    sub.click('.menu-card[data-id="choco"]')
    sub.fill('[data-input="cart-name"]', "오하늘")
    sub.click(".cart-submit")
    sub.wait_for_selector(".view-complete", timeout=10000)
    wait_text(sub, "[data-order-no]", "#001")
    check("오하늘" in sub.inner_text("[data-complete-meta]"), "초기화 후 다음 주문 #001 · 오하늘")
    dbo = mock_db(sub)["kiosk_orders"]
    check(len(dbo) == 1 and dbo[0]["order_number"] == 1, "초기화 후 첫 주문번호 1")

    # --- 주문 되돌리기 (Supabase 실시간) ---
    print("\n[M10b] 주문 되돌리기 — 되돌리기 토스트 · ← 대기로/← 제조중으로 · 최근 내역 → kiosk_orders update + Realtime")
    # PIN 변경(4321) 후 잠긴 호출 현황판을 새 PIN으로 다시 열어 둠
    if board.locator(".view-pin").count() > 0:
        press_pin(board, "4321")
        board.wait_for_selector(".view-board", timeout=6000)
    admin.click('[data-action="admin-tab"][data-tab="orders"]')
    admin.wait_for_selector('.kcol-new .kcard:has-text("#001")', timeout=6000)

    def db_order(no):
        rows = [o for o in mock_db(admin)["kiosk_orders"] if o["order_number"] == no]
        return rows[0] if rows else None

    # 1) 제조 시작 → 되돌리기 토스트 → 대기 복원 (새 주문 띵동 없음)
    chime0 = get_ui(admin)["chimeCount"]
    admin.click('.kcol-new .kcard:has-text("#001") [data-action="order-status"][data-status="making"]')
    admin.wait_for_selector('.kcol-making .kcard:has-text("#001")', timeout=6000)
    row = db_order(1)
    check(row["status"] == "making" and row["called_at"] is None, "제조 시작 → kiosk_orders.status=making · called_at null", str({k: row.get(k) for k in ("status", "called_at")}))
    wait_text(sub, "[data-order-status]", "제조중", timeout=3500)
    check(True, "Realtime UPDATE → 서브 완료 화면 '제조중' 실시간 반영")
    wait_text(admin, ".undo-toast", "#001 오하늘 제조 시작", timeout=3000)
    admin.click('.undo-toast [data-action="undo-last"]')
    admin.wait_for_selector('.kcol-new .kcard:has-text("#001")', timeout=6000)
    row = db_order(1)
    check(row["status"] == "new", "되돌리기 토스트 → kiosk_orders.status=new 복원", str(row.get("status")))
    check(get_ui(admin)["chimeCount"] == chime0, "되돌리기(대기 복귀) 시 새 주문 띵동 없음")

    # 2) 제조중 → ← 대기로
    admin.click('.kcol-new .kcard:has-text("#001") [data-action="order-status"][data-status="making"]')
    admin.wait_for_selector('.kcol-making .kcard:has-text("#001")', timeout=6000)
    check("← 대기로" in admin.inner_text('.kcol-making .kcard:has-text("#001") .kcard-actions'), "제조중 카드에 '← 대기로' 버튼")
    admin.click('.kcol-making .kcard:has-text("#001") [data-action="order-status"][data-status="new"]')
    admin.wait_for_selector('.kcol-new .kcard:has-text("#001")', timeout=6000)
    check(db_order(1)["status"] == "new", "← 대기로 → kiosk_orders.status=new")

    # 3) 제조중 → 완료(호출) → ← 제조중으로 → 완료 다시
    admin.click('.kcol-new .kcard:has-text("#001") [data-status="making"]')
    admin.wait_for_selector('.kcol-making .kcard:has-text("#001")', timeout=6000)
    admin.click('.kcol-making .kcard:has-text("#001") [data-status="done"]')
    admin.wait_for_selector('.kcol-done .kcard:has-text("#001")', timeout=6000)
    row = db_order(1)
    check(row["status"] == "done" and bool(row["called_at"]), "완료 · 호출 → status=done · called_at 기록")
    board.wait_for_function("() => [...document.querySelectorAll('.bp-num.called')].some(t => t.innerText.includes('#001') && t.innerText.includes('오하늘'))", timeout=6000)
    check(True, "Realtime UPDATE → 현황판에 #001 오하늘 호출 타일")
    done_txt = admin.inner_text('.kcol-done .kcard:has-text("#001") .kcard-actions')
    check("← 제조중으로" in done_txt and "취소" in done_txt, "완료 카드에 '← 제조중으로' · '취소' 버튼")
    admin.click('.kcol-done .kcard:has-text("#001") [data-action="order-status"][data-status="making"]')
    admin.wait_for_selector('.kcol-making .kcard:has-text("#001")', timeout=6000)
    row = db_order(1)
    check(row["status"] == "making" and row["called_at"] is None, "← 제조중으로 → status=making · called_at null", str({k: row.get(k) for k in ("status", "called_at")}))
    board.wait_for_function("() => document.querySelectorAll('.bp-num.called').length === 0", timeout=6000)
    check(True, "현황판 호출 타일 사라짐 (Realtime UPDATE)")
    admin.click('.kcol-making .kcard:has-text("#001") [data-status="done"]')
    admin.wait_for_selector('.kcol-done .kcard:has-text("#001")', timeout=6000)
    check(bool(db_order(1)["called_at"]), "다시 완료 · 호출 → called_at 재기록")

    # 4) 수령 완료 → 최근 수령 완료 패널 되돌리기 → 완료 복귀 + 현황판 복귀
    called_keep = db_order(1)["called_at"]
    admin.click('.kcol-done .kcard:has-text("#001") [data-status="picked_up"]')
    admin.wait_for_function("() => document.querySelectorAll('.kcol-done .kcard').length === 0", timeout=6000)
    check(db_order(1)["status"] == "picked_up", "수령 완료 → kiosk_orders.status=picked_up")
    admin.click('.recent-chip[data-group="picked"]')
    admin.wait_for_selector('.recent-panel[data-recent-panel="picked"] .recent-row', timeout=4000)
    ptxt = " ".join(admin.inner_text('.recent-panel[data-recent-panel="picked"]').split())
    check("#001" in ptxt and "오하늘" in ptxt and "되돌리기" in ptxt, "수령 완료 패널에 #001 오하늘 + 되돌리기", ptxt[:120])
    admin.click('.recent-panel[data-recent-panel="picked"] [data-action="restore-order"]')
    admin.wait_for_selector('.kcol-done .kcard:has-text("#001")', timeout=6000)
    row = db_order(1)
    check(row["status"] == "done" and row["called_at"] == called_keep, "패널 되돌리기 → status=done · called_at 유지", str({k: row.get(k) for k in ("status", "called_at")}))
    board.wait_for_function("() => [...document.querySelectorAll('.bp-num.called')].some(t => t.innerText.includes('#001'))", timeout=6000)
    check(True, "현황판 호출 타일에 #001 다시 표시")

    # 5) 완료 → 취소 → 토스트 되돌리기 → 완료
    admin.click('.kcol-done .kcard:has-text("#001") [data-action="order-cancel"]')
    admin.wait_for_selector(".modal-overlay .sheet")
    admin.click('[data-action="confirm-modal"]')
    admin.wait_for_function("() => document.querySelectorAll('.kcol-done .kcard').length === 0", timeout=6000)
    check(db_order(1)["status"] == "cancelled", "완료 카드 취소 → kiosk_orders.status=cancelled")
    wait_text(admin, ".undo-toast", "#001 오하늘 취소됨", timeout=3000)
    admin.click('.undo-toast [data-action="undo-last"]')
    admin.wait_for_selector('.kcol-done .kcard:has-text("#001")', timeout=6000)
    row = db_order(1)
    check(row["status"] == "done" and bool(row["called_at"]), "취소 되돌리기 → status=done · called_at 유지")

    # 6) 완료 → 취소 → 최근 취소 패널 되돌리기 → 완료 복원
    admin.click('.kcol-done .kcard:has-text("#001") [data-action="order-cancel"]')
    admin.wait_for_selector(".modal-overlay .sheet")
    admin.click('[data-action="confirm-modal"]')
    admin.wait_for_function("() => document.querySelectorAll('.kcol-done .kcard').length === 0", timeout=6000)
    admin.click('.recent-chip[data-group="cancelled"]')
    admin.wait_for_selector('.recent-panel[data-recent-panel="cancelled"] .recent-row', timeout=4000)
    ctxt = " ".join(admin.inner_text('.recent-panel[data-recent-panel="cancelled"]').split())
    check("#001" in ctxt and "오하늘" in ctxt and "되돌리기" in ctxt, "취소 패널에 #001 오하늘 + 되돌리기", ctxt[:120])
    admin.click('.recent-panel[data-recent-panel="cancelled"] [data-action="restore-order"]')
    admin.wait_for_selector('.kcol-done .kcard:has-text("#001")', timeout=6000)
    row = db_order(1)
    check(row["status"] == "done" and bool(row["called_at"]), "취소 패널 되돌리기 → 추적된 직전 상태(완료) 복원")

    # --- 전체 주문 기록 비우기 (새 RPC 없음 → reset_kiosk_day 날짜별 폴백) ---
    print("\n[M10c] 전체 주문 기록 비우기 — 새 RPC 미존재 시 reset_kiosk_day 날짜별 폴백 · 숨은 이전 날짜까지 삭제")
    seeded = admin.evaluate("""() => {
        const k = '__mock_supa_db__';
        const d = JSON.parse(localStorage.getItem(k));
        const now = new Date().toISOString();
        const base = { party_size: 2, customer_name: '어제손님', items: [{ id: 'icetea', name: '아이스티', qty: 1 }], created_at: now, updated_at: now, called_at: null };
        d.kiosk_orders.push(Object.assign({}, base, { id: d.nextOrderId++, order_number: 5, business_date: '2026-12-29', status: 'picked_up', customer_name: '어제수령' }));
        d.kiosk_orders.push(Object.assign({}, base, { id: d.nextOrderId++, order_number: 6, business_date: '2026-12-29', status: 'cancelled', customer_name: '어제취소' }));
        localStorage.setItem(k, JSON.stringify(d));
        return d.kiosk_orders.length;
    }""")
    check(seeded == 3, "mock DB에 오늘 1건 + 이전 날짜(숨은) 2건 = 3건", str(seeded))
    admin.click('[data-action="admin-tab"][data-tab="stats"]')
    admin.wait_for_selector(".stats-grid")
    rpc_before = admin.evaluate("() => (window.__mockSupaRpcCalls || []).length")
    admin.click('[data-action="reset-all"]')
    admin.wait_for_selector(".modal-overlay .sheet", timeout=5000)
    cnt = " ".join(admin.inner_text(".sheet-count").split())
    check(cnt == "삭제될 전체 주문 3건", "전체 비우기 모달에 숨은 이전 날짜 포함 3건 표시", cnt)
    check("3건" in admin.inner_text(".sheet-msg"), "안내문에 3건 포함")
    admin.click('[data-action="confirm-modal"]')
    admin.wait_for_function("() => JSON.parse(localStorage.getItem('__mock_supa_db__')).kiosk_orders.length === 0", timeout=8000)
    wait_text(admin, ".toast", "3건 초기화 완료 · 다음 주문 #001", timeout=5000)
    db = mock_db(admin)
    check(len(db["kiosk_orders"]) == 0 and len(db["kiosk_counters"]) == 0, "모든 날짜 주문·카운터 0")
    calls = admin.evaluate("() => (window.__mockSupaRpcCalls || []).slice(%d)" % rpc_before)
    fns = [c["fn"] for c in calls]
    day_calls = [c["params"].get("p_date") for c in calls if c["fn"] == "reset_kiosk_day"]
    check(fns[0] == "reset_all_kiosk_orders" and fns.count("reset_kiosk_day") == 2 and set(day_calls) == {"2026-12-29", today_kst()}, "reset_all_kiosk_orders 미존재 → reset_kiosk_day 를 날짜별(어제·오늘)로 폴백 호출", str(calls))
    board.wait_for_function("() => document.querySelectorAll('.bp-num.called').length === 0", timeout=6000)
    check(True, "전체 비우기 → 현황판도 비워짐")
    wait_state(admin, "st.orders.length === 0")

    # --- 새 스키마(reset_all_kiosk_orders 존재)에서는 RPC 1회 ---
    print("\n[M10d] 새 스키마(reset_all_kiosk_orders 존재) — 전체 비우기 RPC 1회 호출")
    admin.evaluate("""() => {
        localStorage.setItem('__mock_supa_has_reset_all__', '1');
        const k = '__mock_supa_db__';
        const d = JSON.parse(localStorage.getItem(k));
        const now = new Date().toISOString();
        const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
        for (let i = 1; i <= 2; i++) {
            d.kiosk_orders.push({ id: d.nextOrderId++, order_number: i, business_date: today, party_size: 1, customer_name: '테스트' + i, items: [{ id: 'icetea', name: '아이스티', qty: 1 }], memo: null, status: 'new', created_at: now, updated_at: now, called_at: null });
        }
        localStorage.setItem(k, JSON.stringify(d));
    }""")
    rpc_before = admin.evaluate("() => (window.__mockSupaRpcCalls || []).length")
    admin.click('[data-action="reset-all"]')
    admin.wait_for_selector(".modal-overlay .sheet", timeout=5000)
    cnt = " ".join(admin.inner_text(".sheet-count").split())
    check("2건" in cnt, "전체 비우기 모달 2건 표시", cnt)
    admin.click('[data-action="confirm-modal"]')
    admin.wait_for_function("() => JSON.parse(localStorage.getItem('__mock_supa_db__')).kiosk_orders.length === 0", timeout=6000)
    wait_text(admin, ".toast", "2건 초기화 완료 · 다음 주문 #001", timeout=4000)
    calls = admin.evaluate("() => (window.__mockSupaRpcCalls || []).slice(%d)" % rpc_before)
    check([c["fn"] for c in calls] == ["reset_all_kiosk_orders"], "reset_all_kiosk_orders RPC 1회로 전체 비우기", str(calls))
    db = mock_db(admin)
    check(len(db["kiosk_orders"]) == 0 and len(db["kiosk_counters"]) == 0, "새 RPC → 모든 주문·카운터 삭제")

    # --- 관리자 Supabase 설정 UI: 연결 해제 / 연결 테스트 ---
    print("\n[M11] 관리자 Supabase 설정 UI — 연결 해제 → 로컬 모드 · 연결 테스트 → 실시간 연동 재개")
    admin.click('[data-action="admin-tab"][data-tab="stats"]')
    admin.wait_for_selector(".stats-grid")
    check("연결됨 · Supabase 실시간 연동" in admin.inner_text(".supa-status"), "Supabase 카드 상태 '연결됨 · Supabase 실시간 연동'")
    check("config.js 기본 설정" in admin.inner_text(".supa-src"), "설정 출처 'config.js 기본 설정'")
    admin.click('[data-action="supa-disconnect"]')
    admin.wait_for_function("() => window.__festivalKiosk.getUI().mode === 'local'", timeout=5000)
    check(get_ui(admin)["mode"] == "local" and get_ui(admin)["sync"] == "local", "연결 해제 → 로컬 모드 전환")
    wait_text(admin, ".supa-status", "로컬 모드 · Supabase 미연결", timeout=3000)
    disabled = admin.evaluate("() => JSON.parse(localStorage.getItem('festival-kiosk-supabase-cfg') || 'null')")
    check(disabled and disabled.get("disabled") is True, "localStorage에 연결 해제 표시 저장")
    admin.reload()
    admin.wait_for_selector(".view-admin", timeout=8000)
    check(get_ui(admin)["mode"] == "local", "새로고침 후에도 연결 해제 상태 유지(로컬 모드 · 같은 탭 세션 유지)")
    admin.click('[data-action="admin-tab"][data-tab="stats"]')
    admin.wait_for_selector(".stats-grid")
    admin.fill('[data-input="supa-url"]', MOCK_URL)
    admin.fill('[data-input="supa-key"]', MOCK_KEY)
    admin.click('[data-action="supa-test"]')
    admin.wait_for_function("() => window.__festivalKiosk.getUI().mode === 'supabase'", timeout=6000)
    check(get_ui(admin)["mode"] == "supabase" and get_ui(admin)["sync"] == "supabase", "연결 테스트 성공 → Supabase 실시간 연동 모드")
    wait_text(admin, ".supa-status", "연결됨 · Supabase 실시간 연동", timeout=3000)
    check("이 브라우저에 저장된 설정" in admin.inner_text(".supa-src"), "설정 출처 '이 브라우저에 저장된 설정'")
    saved = admin.evaluate("() => JSON.parse(localStorage.getItem('festival-kiosk-supabase-cfg') || 'null')")
    check(saved and saved.get("url") == MOCK_URL and saved.get("key") == MOCK_KEY, "입력한 URL·Key가 localStorage에 저장")
    wait_text(admin, ".toast", "Supabase 연결 성공", timeout=3000)
    check(True, "'Supabase 연결 성공' 토스트")
    calls2 = admin.evaluate("() => (window.__mockSupaCalls || []).map(c => c.url)")
    check(MOCK_URL in calls2, "연결 테스트가 입력한 URL로 createClient 호출")

    check(not errors, "브라우저 JS 예외 없음 (Supabase mock)", str(errors[:3]))
    check(not console_errors, "콘솔 에러 없음 (Supabase mock)", str(console_errors[:4]))
    ctx.close()


def main():
    run_static()

    print("\n서버 시작…")
    local = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "--directory", str(PUBLIC), "--bind", "127.0.0.1"],
        cwd=str(ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        t0 = time.time()
        ok = False
        while time.time() - t0 < 15:
            try:
                with socket.create_connection(("127.0.0.1", PORT), timeout=0.5):
                    ok = True
                    break
            except OSError:
                time.sleep(0.15)
        if not ok:
            print("서버 시작 실패")
            sys.exit(2)
        with sync_playwright() as p:
            browser = p.chromium.launch()
            try:
                run_local(browser)
                run_supabase(browser)
            finally:
                browser.close()
    finally:
        try:
            local.terminate()
            local.wait(timeout=5)
        except Exception:
            try:
                local.kill()
            except Exception:
                pass

    # 스크린샷 규격 확인
    print("\n=== [P] 스크린샷 1280×800 확인 ===")
    for name in ("welcome.png", "party-size.png", "order.png", "order-name-error.png", "complete.png", "admin-pin.png", "admin-orders.png", "admin-orders-done.png", "admin-undo-toast.png", "admin-recent-history.png", "admin-menu.png", "admin-menu-edit.png", "admin-stats.png", "order-soldout.png", "board.png"):
        p = OUT / name
        if not p.exists():
            check(False, f"screenshots/{name} 생성")
            continue
        im = Image.open(p)
        check(im.size == (1280, 800), f"screenshots/{name} 1280×800", str(im.size))

    print(f"\n=== E2E 결과: {passed} passed, {failed} failed ===")
    if failures:
        print("실패 항목:")
        for f in failures:
            print("  -", f)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
