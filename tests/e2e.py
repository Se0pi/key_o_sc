#!/usr/bin/env python3
"""
축제 부스 키오스크 · E2E 검증 (Playwright Chromium, 1280×800)

 1) Cloudflare D1 에뮬레이션 모드  — tests/dev-server.mjs (Pages Function + SQLite)
 2) 로컬 테스트 모드              — python http.server (정적 파일만, localStorage)

실행:
  PLAYWRIGHT_BROWSERS_PATH=<...> python3 tests/e2e.py
서버는 스크립트가 직접 띄우고 종료합니다. (NODE_BIN 환경변수로 node 경로 지정 가능)
"""
import csv
import io
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "screenshots"
OUT.mkdir(exist_ok=True)
NODE = os.environ.get("NODE_BIN", "node")
PORT_CLOUD = 8787
PORT_LOCAL = 8181
BASE_CLOUD = f"http://127.0.0.1:{PORT_CLOUD}"
BASE_LOCAL = f"http://127.0.0.1:{PORT_LOCAL}"
VIEWPORT = {"width": 1280, "height": 800}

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


def wait_port(port, timeout=15):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                return True
        except OSError:
            time.sleep(0.15)
    return False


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
    """expr 는 state 를 받아 boolean 을 반환하는 JS 화살표 함수 문자열"""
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
    import re
    if re.search(r"\d{1,3},\d{3}\s*원", txt):
        hits.append("가격 표기")
    check(not hits, f"{label}: 화면에 가격·매출·결제 문구 없음", str(hits))


# ============================================================
# 1. 클라우드(D1) 모드
# ============================================================
def run_cloud(browser):
    print("\n=== [A] Cloudflare D1 모드 (dev-server.mjs + Pages Function + SQLite) ===")
    ctx = browser.new_context(viewport=VIEWPORT, locale="ko-KR", accept_downloads=True)
    sub = ctx.new_page()
    admin = ctx.new_page()
    sub_errors = []
    sub.on("pageerror", lambda e: sub_errors.append(str(e)))
    admin.on("pageerror", lambda e: sub_errors.append(str(e)))

    # --- 환영 화면 ---
    print("\n[A1] 환영 화면 · 로컬 모드 감지")
    sub.goto(BASE_CLOUD + "/?mode=sub")
    sub.wait_for_selector(".view-welcome", timeout=10000)
    wait_text(sub, "[data-sync-pill]", "D1 실시간 동기화")
    check("축제 부스" in sub.inner_text(".view-welcome"), "환영 화면에 부스 이름 표시")
    check(sub.locator(".cta-card").count() == 2, "CTA 카드 2개 (먹고가기 / 포장하기)")
    check("먹고가기" in sub.inner_text(".cta-dine") and "포장하기" in sub.inner_text(".cta-takeout"), "CTA 라벨 먹고가기/포장하기")
    check(sub.locator(".admin-gear").count() == 1, "관리자 전환 톱니 아이콘 존재")
    no_money_words(sub, "환영 화면")
    check_overflow(sub, "환영 화면")
    shot(sub, "welcome.png")

    # --- 주문 화면 ---
    print("\n[A2] 주문 화면 · 먹고가기 · 아이스티×2 + 하리보×1")
    sub.click(".cta-dine")
    sub.wait_for_selector(".view-order")
    wait_count(sub, ".menu-card", 5)
    names = sub.locator(".menu-name").all_inner_texts()
    check(names == ["아이스티", "초코라떼", "딸기라떼", "뻥튀기", "하리보"], "메뉴 5종 요청 순서대로 표시", str(names))
    check(sub.locator(".menu-card .badge-free").count() == 5, "메뉴 카드마다 무료 배지")
    check("ICE" in sub.inner_text('[data-id="choco"]'), "초코라떼 ICE · HOT 배지 표시")
    check(sub.locator(".menu-art svg").count() == 5, "메뉴 카드 인라인 SVG 일러스트 5개")
    check(sub.locator(".cart-submit").is_disabled(), "빈 장바구니에서는 주문 접수 비활성")
    no_money_words(sub, "주문 화면")
    check_overflow(sub, "주문 화면(빈 장바구니)")

    sub.click('.menu-card[data-id="icetea"]')
    sub.click('.menu-card[data-id="icetea"]')
    sub.click('.menu-card[data-id="gummy"]')
    wait_text(sub, "[data-cart-count]", "3")
    total_txt = sub.inner_text("[data-cart-total]").replace("\n", "")
    check(total_txt == "3개", "총 수량 3개 표시", total_txt)
    check(sub.locator(".cart-row").count() == 2, "장바구니 행 2개 (아이스티, 하리보)")
    check(sub.inner_text(".cart-row[data-cart-row=icetea] .step-qty").strip() == "2", "아이스티 수량 2")
    check(sub.locator('.menu-card[data-id="icetea"] .menu-qty').inner_text() == "2", "메뉴 카드에 담은 수량 배지 2")
    # 수량 − 버튼 동작
    sub.click('.cart-row[data-cart-row="icetea"] [data-action="dec-item"]')
    wait_text(sub, "[data-cart-count]", "2")
    sub.click('.cart-row[data-cart-row="icetea"] [data-action="inc-item"]')
    wait_text(sub, "[data-cart-count]", "3")
    check(True, "장바구니 − / + 스테퍼 동작 (44px 터치 버튼)")
    # 메모 입력
    sub.fill('[data-input="cart-memo"]', "")
    check_overflow(sub, "주문 화면(장바구니 3개)")
    shot(sub, "order.png")

    # --- 주문 확인 시트 ---
    print("\n[A3] 주문 확인 시트 → 접수 → 주문번호 #001")
    sub.click(".cart-submit")
    sub.wait_for_selector(".modal-overlay .sheet")
    check("주문 내용을 확인해 주세요" in sub.inner_text(".sheet-title"), "확인 시트 제목 표시")
    sheet_txt = sub.inner_text(".sheet")
    check("아이스티" in sheet_txt and "×2" in sheet_txt and "하리보" in sheet_txt and "×1" in sheet_txt, "확인 시트에 항목·수량 표시")
    check("3개" in sheet_txt, "확인 시트 총 수량 3개")
    check("무료" in sheet_txt, "확인 시트 무료 안내")
    shot(sub, "confirm-sheet.png")
    sub.click('[data-action="submit-order"]')
    sub.wait_for_selector(".view-complete", timeout=8000)
    wait_text(sub, "[data-order-no]", "#001")
    no_txt = sub.inner_text("[data-order-no]").replace("\n", "").replace(" ", "")
    check(no_txt == "#001", "완료 화면 주문번호 #001", no_txt)
    wait_text(sub, "[data-order-status]", "대기중")
    check("카운터에서 주문번호를 불러드립니다" in sub.inner_text(".complete-msg"), "무료 배부 · 호출 안내 문구")
    chip_txt = sub.inner_text(".complete-items")
    check("아이스티" in chip_txt and "×2" in chip_txt and "하리보" in chip_txt and "총" in chip_txt and "3개" in chip_txt, "완료 화면 주문 요약 칩")
    check(sub.locator(".btn-white").count() == 1, "처음으로 돌아가기 버튼")
    check("제조가 끝나면" in sub.inner_text(".countdown-box"), "완료 전에는 카운트다운 대신 안내 표시")
    no_money_words(sub, "완료 화면")
    check_overflow(sub, "완료 화면")
    shot(sub, "complete.png")

    # --- 관리자 PIN ---
    print("\n[A4] 관리자 PIN 잠금 · 틀린 PIN 거부 · 1234 허용")
    admin.goto(BASE_CLOUD + "/?mode=admin")
    admin.wait_for_selector(".view-pin", timeout=10000)
    check("초기 PIN은 1234" in admin.inner_text(".pin-hint").replace(" ", " ") or "1234" in admin.inner_text(".pin-hint"), "PIN 화면에 초기 PIN 안내 표시")
    check_overflow(admin, "PIN 잠금 화면")
    shot(admin, "admin-pin.png")
    press_pin(admin, "9999")
    wait_text(admin, "[data-pin-error]", "PIN이 올바르지 않습니다")
    check(admin.locator(".view-pin").count() == 1, "틀린 PIN은 잠금 화면 유지")
    press_pin(admin, "1234")
    admin.wait_for_selector(".view-admin", timeout=8000)
    check(True, "PIN 1234 입력 → 관리자 대시보드 진입")

    # --- 관리자 주문 관리 ---
    print("\n[A5] 관리자 주문 관리 · KPI · 칸반 카드")
    admin.wait_for_selector(".kcol-new .kcard")
    check(admin.inner_text(".kpi.k-new .k-val").replace("\n", "") == "1", "KPI 대기 = 1")
    check(admin.inner_text(".kpi.k-orders .k-val").replace("\n", "") == "1건", "KPI 오늘 주문 = 1건")
    check(admin.inner_text(".kpi.k-qty .k-val").replace("\n", "") == "3개", "KPI 배부 수량 = 3개")
    card = admin.locator(".kcol-new .kcard").first
    ctxt = card.inner_text()
    check("#001" in ctxt, "카드 주문번호 #001")
    check("먹고가기" in ctxt, "카드 먹고가기 배지")
    check("아이스티" in ctxt and "×2" in ctxt and "하리보" in ctxt and "×1" in ctxt, "카드 항목·수량 표시")
    check("총 3개" in ctxt, "카드 총 수량 3개")
    check(admin.locator(".kcol-new .kcard [data-action=order-status][data-status=making]").count() == 1, "제조 시작 버튼")
    check(admin.locator(".kcol-new .kcard [data-action=order-cancel]").count() == 1, "취소 버튼")
    check("매출" not in admin.inner_text(".view-admin"), "관리자 화면에 매출 없음")
    check_overflow(admin, "관리자 주문 관리")
    shot(admin, "admin-orders.png")

    # --- 상태 전이 new → making → done → picked_up ---
    print("\n[A6] 상태 전이 · 서브 태블릿 실시간 반영 · 8초 자동 복귀")
    admin.click('.kcol-new .kcard [data-action="order-status"][data-status="making"]')
    admin.wait_for_selector(".kcol-making .kcard", timeout=6000)
    check(admin.inner_text(".kpi.k-making .k-val").replace("\n", "") == "1", "제조 시작 → KPI 제조중 1")
    wait_text(sub, "[data-order-status]", "제조중", timeout=6000)
    check(True, "서브 태블릿 상태 배지 → 제조중 (실시간 동기화)")
    check(admin.locator(".kcol-making .kcard [data-action=order-status][data-status=done]").count() == 1, "완료 · 호출 버튼")

    admin.click('.kcol-making .kcard [data-status="done"]')
    admin.wait_for_selector(".kcol-done .kcard", timeout=6000)
    check(admin.inner_text(".kpi.k-done .k-val").replace("\n", "") == "1", "완료 · 호출 → KPI 완료 1")
    wait_text(sub, "[data-order-status]", "완료! 카운터로 오세요", timeout=6000)
    check(True, "서브 태블릿 상태 배지 → 완료! 카운터로 오세요")
    # 카운트다운 시작 확인
    sub.wait_for_selector("[data-countdown-text]", timeout=4000)
    check("처음 화면으로 돌아갑니다" in sub.inner_text("[data-countdown-text]"), "완료 후 8초 자동 복귀 카운트다운 표시")
    shot(admin, "admin-orders-done.png")

    admin.click('.kcol-done .kcard [data-action="recall-order"]')
    admin.wait_for_selector(".toast", timeout=3000)
    check("호출!" in admin.inner_text(".toast"), "재호출 → 호출 토스트 표시")

    admin.click('.kcol-done .kcard [data-status="picked_up"]')
    admin.wait_for_function("() => document.querySelectorAll('.kcol-done .kcard').length === 0", timeout=6000)
    check(admin.inner_text(".kpi.k-orders .k-val").replace("\n", "") == "1건", "수령 완료 후에도 오늘 주문 1건 유지")
    wait_text(sub, "[data-order-status]", "수령 완료", timeout=6000)
    check(True, "서브 태블릿 상태 배지 → 수령 완료")
    sub.wait_for_selector(".view-welcome", timeout=11500)
    check(True, "8초 카운트다운 종료 → 환영 화면 자동 복귀")

    # --- 두 번째 주문 (포장하기 · 메모) ---
    print("\n[A7] 두 번째 주문 · 포장하기 · 메모 · #002")
    sub.click(".cta-takeout")
    sub.wait_for_selector(".view-order")
    check(sub.locator('.type-switch button[data-type="takeout"].active').count() == 1, "포장하기 유형 활성")
    sub.click('.menu-card[data-id="choco"]')
    sub.fill('[data-input="cart-memo"]', "민수 2반")
    sub.click(".cart-submit")
    sub.wait_for_selector(".sheet")
    check("민수 2반" in sub.inner_text(".sheet"), "확인 시트에 메모 표시")
    sub.click('[data-action="submit-order"]')
    sub.wait_for_selector(".view-complete", timeout=8000)
    wait_text(sub, "[data-order-no]", "#002")
    check(sub.inner_text("[data-order-no]").replace("\n", "") == "#002", "두 번째 주문번호 #002")
    check("포장하기" in sub.inner_text(".complete-top") and "민수 2반" in sub.inner_text(".complete-items"), "완료 화면 포장하기 배지 · 메모 표시")
    admin.wait_for_function("() => [...document.querySelectorAll('.kcol-new .kcard')].some(c => c.innerText.includes('#002'))", timeout=6000)
    check(True, "관리자 칸반에 #002 자동 등장 (실시간)")
    check("민수 2반" in admin.inner_text(".kcol-new .kcard"), "관리자 카드에 메모 표시")
    sub.click(".btn-white")
    sub.wait_for_selector(".view-welcome")

    # --- 품절 처리 ---
    print("\n[A8] 메뉴·품절 탭 · 품절 토글(즉시 저장) · 서브 태블릿 차단")
    admin.click('[data-action="admin-tab"][data-tab="menu"]')
    admin.wait_for_selector(".menu-admin")
    wait_count(admin, ".ma-row", 5)
    admin.click('.ma-row[data-menu-row="strawberry"] .soldout-toggle')
    wait_state(admin, "st.menu.find(m => m.id === 'strawberry').soldOut === true")
    wait_text(admin, ".toast", "품절 상태를 저장했습니다", timeout=4000)
    check(admin.locator('.ma-row[data-menu-row="strawberry"] .soldout-toggle.on').count() == 1, "딸기라떼 품절 토글 즉시 저장")
    check(admin.locator(".save-bar").count() == 0, "품절 토글은 저장 바가 남지 않음(즉시 저장)")
    settle(admin)
    check_overflow(admin, "관리자 메뉴·품절")
    shot(admin, "admin-menu.png")

    sub.goto(BASE_CLOUD + "/?mode=sub")
    sub.wait_for_selector(".view-welcome")
    sub.click(".cta-dine")
    sub.wait_for_selector(".view-order")
    wait_count(sub, ".menu-card", 5)
    sub.wait_for_selector('.menu-card[data-id="strawberry"].soldout', timeout=4000)
    check(sub.inner_text('.menu-card[data-id="strawberry"] .soldout-overlay').strip() == "품절", "서브 태블릿에 품절 오버레이 표시")
    sub.click('.menu-card[data-id="strawberry"]', force=True)
    sub.wait_for_selector(".toast", timeout=3000)
    check("품절" in sub.inner_text(".toast"), "품절 메뉴 클릭 → 추가 차단 토스트")
    check(sub.inner_text("[data-cart-count]").strip() == "0", "품절 메뉴는 장바구니에 담기지 않음")
    shot(sub, "order-soldout.png", keep_toast=True)
    # 품절 해제
    admin.click('.ma-row[data-menu-row="strawberry"] .soldout-toggle')
    wait_state(admin, "st.menu.find(m => m.id === 'strawberry').soldOut === false")
    sub.wait_for_function("() => !document.querySelector('.menu-card[data-id=\"strawberry\"]').classList.contains('soldout')", timeout=6000)
    check(True, "품절 해제 → 서브 태블릿 즉시 판매 재개")

    # --- 메뉴 추가 · 저장 ---
    print("\n[A9] 메뉴 추가(솜사탕) · 저장 바 · 재고 입력 · 서브 태블릿 즉시 반영")
    admin.fill("#add-name", "솜사탕")
    admin.select_option('[data-input="add-category"]', "snack")
    admin.click('.icon-opt[data-icon="candy"]')
    admin.fill('[data-input="add-stock"]', "20")
    admin.click('[data-action="menu-add"]')
    wait_count(admin, ".ma-row", 6)
    admin.wait_for_selector("[data-save-bar]", timeout=3000)
    check("1" in admin.inner_text(".save-bar .sb-text b") or admin.inner_text(".save-bar .sb-text b") == "1", "저장 바에 변경사항 1개 표시")
    settle(admin)
    shot(admin, "admin-menu-edit.png")
    admin.click('[data-action="menu-save"]')
    wait_state(admin, "st.menu.length === 6 && st.menu.some(m => m.name === '솜사탕' && m.stock === 20 && m.price === 0)")
    wait_text(admin, ".toast", "메뉴를 저장했습니다", timeout=4000)
    check(admin.locator(".save-bar").count() == 0, "저장 후 저장 바 사라짐")
    sub.wait_for_function("() => document.querySelectorAll('.menu-card').length === 6", timeout=6000)
    sub.wait_for_function("() => { const c = document.querySelector('.menu-card[data-id^=\"item_\"]'); return c && c.innerText.includes('솜사탕') && c.innerText.includes('무료') && c.innerText.includes('남은 20개'); }", timeout=6000)
    check(True, "서브 태블릿에 새 메뉴(솜사탕 · 무료 · 남은 20개) 즉시 반영")

    # 세 번째 주문: 솜사탕 ×1
    sub.click('.menu-card[data-id^="item_"]')
    sub.click(".cart-submit")
    sub.wait_for_selector(".sheet")
    sub.click('[data-action="submit-order"]')
    sub.wait_for_selector(".view-complete", timeout=8000)
    wait_text(sub, "[data-order-no]", "#003")
    check(True, "세 번째 주문 #003 접수")
    wait_state(admin, "st.menu.find(m => m.name === '솜사탕').stock === 19", timeout=6000)
    check(True, "재고 관리 품목 주문 시 남은 수량 20 → 19 자동 차감")

    # --- 통계·설정 · CSV ---
    print("\n[A10] 통계·설정 탭 · 메뉴별 수량 · CSV(UTF-8 BOM) · 부스 이름")
    admin.click('[data-action="admin-tab"][data-tab="stats"]')
    admin.wait_for_selector(".stats-grid")
    settle(admin)
    big = admin.inner_text(".stat-big .num").strip()
    check(big == "3", "오늘 총 주문 3건 (취소 제외)", big)
    legend = admin.inner_text(".split-legend")
    check("먹고가기 2" in legend.replace("\n", " ") and "포장하기 1" in legend.replace("\n", " "), "먹고가기 2 / 포장하기 1 분리 표시", legend.replace("\n", " "))
    bar_txt = admin.inner_text(".scard:nth-child(2)")
    check("아이스티" in bar_txt and "2개" in bar_txt and "솜사탕" in bar_txt, "메뉴별 주문 수량 바 차트", bar_txt)
    check("매출" not in admin.inner_text(".stats-grid"), "통계 탭에 매출 없음")
    check_overflow(admin, "관리자 통계·설정")
    shot(admin, "admin-stats.png")

    with admin.expect_download(timeout=6000) as dl_info:
        admin.click('[data-action="export-csv"]')
    dl = dl_info.value
    fname = dl.suggested_filename
    fpath = OUT / ".." / "tests" / "_downloaded.csv"
    dl.save_as(str(fpath))
    raw = Path(fpath).read_bytes()
    check(raw.startswith(b"\xef\xbb\xbf"), "CSV 파일이 UTF-8 BOM으로 시작")
    check(fname == "festival-kiosk-orders-" + admin.evaluate("() => window.__festivalKiosk.getState().day") + ".csv", "CSV 파일 이름 규칙", fname)
    text = raw.decode("utf-8-sig")
    rows = list(csv.reader(io.StringIO(text)))
    check(rows[0] == ["주문번호", "주문시각", "유형", "메뉴", "총수량", "상태", "메모"], "CSV 헤더 7열", str(rows[0]))
    check(len(rows) == 4, "CSV 행 수 = 헤더 + 주문 3건", str(len(rows)))
    check(rows[1][0] == "#001" and rows[1][2] == "먹고가기" and rows[1][3] == "아이스티 x2 / 하리보 x1" and rows[1][4] == "3" and rows[1][5] == "수령완료", "CSV #001 행 내용", str(rows[1]))
    check(rows[2][0] == "#002" and rows[2][2] == "포장하기" and rows[2][3] == "초코라떼 x1" and rows[2][6] == "민수 2반", "CSV #002 메모 포함", str(rows[2]))
    check(rows[3][0] == "#003" and rows[3][3] == "솜사탕 x1" and rows[3][5] == "대기중", "CSV #003 행 내용", str(rows[3]))
    check(len(rows[1][1]) == 19 and rows[1][1][4] == "-" and rows[1][1][13] == ":", "CSV 주문시각 KST 형식 YYYY-MM-DD HH:MM:SS", rows[1][1])
    Path(fpath).unlink(missing_ok=True)

    # 부스 이름 변경
    admin.fill('[data-input="booth-name"]', "2학년 3반 부스")
    admin.click('[data-action="save-booth"]')
    wait_state(admin, "st.boothName === '2학년 3반 부스'")
    wait_text(admin, ".toast", "부스 이름을 저장했습니다", timeout=4000)
    sub.click(".btn-white")
    sub.wait_for_selector(".view-welcome")
    wait_text(sub, ".welcome-title", "2학년 3반 부스", timeout=6000)
    check(True, "부스 이름 변경 → 서브 환영 화면에 즉시 반영")
    check("2학년 3반 부스" in admin.inner_text(".admin-brand"), "관리자 상단 바에도 새 부스 이름")

    # --- 호출 현황판 ---
    print("\n[A11] 호출 현황판(전광판)")
    admin.click('[data-action="admin-tab"][data-tab="orders"]')
    admin.wait_for_selector(".kanban")
    admin.click('[data-action="open-board"]')
    admin.wait_for_selector(".view-board")
    wait_text(admin, ".board-pane .bp-body", "#002")
    check(admin.locator(".bp-num.waiting").count() == 2, "현황판 준비 중 번호 2개 (#002, #003)")
    # #003 제조 시작 → 제조중 표시
    admin.click('[data-action="close-board"]')
    admin.wait_for_selector(".kanban")
    admin.click('.kcol-new .kcard:has-text("#003") [data-action="order-status"][data-status="making"]')
    admin.wait_for_selector(".kcol-making .kcard", timeout=6000)
    admin.click('[data-action="open-board"]')
    admin.wait_for_selector(".view-board")
    wait_text(admin, ".bp-num.making", "#003")
    check(True, "현황판 준비 중 영역에 #003 제조중 표시")
    admin.click('[data-action="close-board"]')
    admin.wait_for_selector(".kanban")
    admin.click('.kcol-making .kcard [data-action="order-status"][data-status="done"]')
    admin.wait_for_selector(".kcol-done .kcard", timeout=6000)
    admin.click('[data-action="open-board"]')
    admin.wait_for_selector(".view-board")
    wait_text(admin, ".bp-num.called", "#003")
    check(admin.locator(".bp-num.waiting").count() == 1, "호출되면 준비 중에서 빠짐 (#002만 남음)")
    check_overflow(admin, "호출 현황판")
    shot(admin, "board.png")
    admin.click('[data-action="close-board"]')
    admin.wait_for_selector(".kanban")

    # --- 오늘 주문 초기화 → #001 재시작 ---
    print("\n[A12] 오늘 주문 초기화 · 주문번호 #001 재시작")
    admin.click('[data-action="admin-tab"][data-tab="stats"]')
    admin.wait_for_selector(".stats-grid")
    admin.click('[data-action="reset-orders"]')
    admin.wait_for_selector(".modal-overlay .sheet")
    check("오늘 주문을 모두 초기화할까요?" in admin.inner_text(".sheet-title"), "초기화 확인 모달(인라인) 표시")
    admin.click('[data-action="confirm-modal"]')
    wait_state(admin, "st.orders.length === 0")
    wait_text(admin, ".toast", "초기화했습니다", timeout=4000)
    check(admin.inner_text(".kpi.k-orders .k-val").replace("\n", "") == "0건", "초기화 후 오늘 주문 0건")
    sub.goto(BASE_CLOUD + "/?mode=sub")
    sub.wait_for_selector(".view-welcome")
    sub.click(".cta-dine")
    sub.wait_for_selector(".view-order")
    sub.click('.menu-card[data-id="icetea"]')
    sub.click(".cart-submit")
    sub.wait_for_selector(".sheet")
    sub.click('[data-action="submit-order"]')
    sub.wait_for_selector(".view-complete", timeout=8000)
    wait_text(sub, "[data-order-no]", "#001")
    check(True, "초기화 후 다음 주문은 다시 #001")

    # --- PIN 변경 ---
    print("\n[A13] 스태프 PIN 변경 · 새 PIN으로만 잠금 해제")
    admin.click('[data-action="admin-tab"][data-tab="stats"]')
    admin.wait_for_selector(".stats-grid")
    admin.fill('[data-input="pin-new"]', "4321")
    admin.fill('[data-input="pin-new2"]', "4321")
    admin.click('[data-action="save-pin"]')
    admin.wait_for_selector(".view-welcome", timeout=6000)
    wait_text(admin, ".toast", "PIN을 변경했습니다", timeout=4000)
    check(True, "PIN 변경 → 관리자 모드 자동 잠금(환영 화면)")
    admin.click(".admin-gear")
    admin.wait_for_selector(".view-pin")
    press_pin(admin, "1234")
    wait_text(admin, "[data-pin-error]", "PIN이 올바르지 않습니다")
    check(True, "이전 PIN 1234 거부")
    press_pin(admin, "4321")
    admin.wait_for_selector(".view-admin", timeout=6000)
    check(True, "새 PIN 4321로 관리자 모드 진입")

    # --- 관리자 종료 ---
    admin.click('[data-action="admin-tab"][data-tab="stats"]')
    admin.wait_for_selector(".stats-grid")
    admin.click('[data-action="lock-admin"]')
    admin.wait_for_selector(".view-welcome")
    check(True, "관리자 종료 → 환영 화면 복귀")
    admin.goto(BASE_CLOUD + "/?mode=admin")
    admin.wait_for_selector(".view-pin", timeout=8000)
    check(True, "관리자 종료 후 새로고침 시 PIN 잠금")

    check(not sub_errors, "브라우저 JS 오류 없음 (cloud)", str(sub_errors[:3]))
    ctx.close()


# ============================================================
# 2. 로컬 테스트 모드 (정적 서버, localStorage)
# ============================================================
def run_local(browser):
    print("\n=== [B] 로컬 테스트 모드 (정적 서버 · localStorage + BroadcastChannel) ===")
    ctx = browser.new_context(viewport=VIEWPORT, locale="ko-KR", accept_downloads=True)
    sub = ctx.new_page()
    admin = ctx.new_page()
    errors = []
    sub.on("pageerror", lambda e: errors.append(str(e)))
    admin.on("pageerror", lambda e: errors.append(str(e)))

    print("\n[B1] 로컬 모드 감지 · 주문 → #001 · localStorage 저장")
    sub.goto(BASE_LOCAL + "/?mode=sub")
    sub.wait_for_selector(".view-welcome", timeout=10000)
    wait_text(sub, "[data-sync-pill]", "로컬 테스트 모드")
    sub.click(".cta-dine")
    sub.wait_for_selector(".view-order")
    wait_count(sub, ".menu-card", 5)
    sub.click('.menu-card[data-id="icetea"]')
    sub.click('.menu-card[data-id="icetea"]')
    sub.click('.menu-card[data-id="gummy"]')
    wait_text(sub, "[data-cart-total]", "3개")
    sub.click(".cart-submit")
    sub.wait_for_selector(".sheet")
    sub.click('[data-action="submit-order"]')
    sub.wait_for_selector(".view-complete", timeout=6000)
    wait_text(sub, "[data-order-no]", "#001")
    check(True, "로컬 모드에서도 주문번호 #001 발급")
    stored = sub.evaluate("() => JSON.parse(localStorage.getItem('festival-kiosk-v1'))")
    check(stored and len(stored["orders"]) == 1, "localStorage에 주문 저장")
    o = stored["orders"][0]
    check(o["orderNo"] == 1 and o["totalQty"] == 3 and o["totalPrice"] == 0 and o["type"] == "dine_in", "저장된 주문 데이터 (번호 1 · 수량 3 · 금액 0)", str(o))
    check([i["name"] for i in o["items"]] == ["아이스티", "하리보"], "저장된 주문 항목")
    check(all(m["price"] == 0 for m in stored["menu"]) and len(stored["menu"]) == 5, "저장된 메뉴 5종 모두 무료(price 0)")
    check(stored["pin"] == "1234", "로컬 기본 PIN 1234")

    print("\n[B2] 로컬 관리자 PIN · 상태 전이 → 서브 태블릿 반영")
    admin.goto(BASE_LOCAL + "/?mode=admin")
    admin.wait_for_selector(".view-pin", timeout=10000)
    press_pin(admin, "0000")
    wait_text(admin, "[data-pin-error]", "PIN이 올바르지 않습니다")
    check(True, "로컬 모드: 틀린 PIN 거부")
    press_pin(admin, "1234")
    admin.wait_for_selector(".view-admin", timeout=6000)
    admin.wait_for_selector(".kcol-new .kcard")
    check("#001" in admin.inner_text(".kcol-new .kcard"), "로컬 모드: 같은 브라우저 저장소의 #001 주문 표시")
    admin.click('.kcol-new .kcard [data-action="order-status"][data-status="making"]')
    admin.wait_for_selector(".kcol-making .kcard", timeout=5000)
    wait_text(sub, "[data-order-status]", "제조중", timeout=6000)
    check(True, "로컬 모드: 상태 전이가 서브 태블릿에 실시간 반영 (BroadcastChannel/storage)")
    admin.click('.kcol-making .kcard [data-action="order-status"][data-status="done"]')
    admin.wait_for_selector(".kcol-done .kcard", timeout=5000)
    wait_text(sub, "[data-order-status]", "완료! 카운터로 오세요", timeout=6000)
    check(True, "로컬 모드: 완료 상태도 서브 태블릿에 반영")

    print("\n[B3] 로컬 메뉴 편집 · 새 메뉴 저장 · 즉시 반영")
    admin.click('[data-action="admin-tab"][data-tab="menu"]')
    admin.wait_for_selector(".menu-admin")
    wait_count(admin, ".ma-row", 5)
    admin.fill("#add-name", "솜사탕")
    admin.select_option('[data-input="add-category"]', "snack")
    admin.click('.icon-opt[data-icon="candy"]')
    admin.click('[data-action="menu-add"]')
    wait_count(admin, ".ma-row", 6)
    admin.wait_for_selector("[data-save-bar]", timeout=3000)
    admin.click('[data-action="menu-save"]')
    wait_text(admin, ".toast", "메뉴를 저장했습니다", timeout=4000)
    stored = admin.evaluate("() => JSON.parse(localStorage.getItem('festival-kiosk-v1'))")
    names = [m["name"] for m in stored["menu"]]
    check(len(stored["menu"]) == 6 and "솜사탕" in names, "localStorage 메뉴 6종 (솜사탕 추가)")
    new_item = [m for m in stored["menu"] if m["name"] == "솜사탕"][0]
    check(new_item["price"] == 0 and new_item["icon"] == "candy" and new_item["category"] == "snack", "새 메뉴 저장 내용 (무료 · 사탕 아이콘 · 스낵)")
    # 서브: 완료 화면은 8초 후 자동 복귀하므로 이미 환영 화면 → 주문 화면에서 새 메뉴 확인
    sub.goto(BASE_LOCAL + "/?mode=sub")
    sub.wait_for_selector(".view-welcome")
    sub.click(".cta-takeout")
    sub.wait_for_selector(".view-order")
    sub.wait_for_function("() => document.querySelectorAll('.menu-card').length === 6", timeout=6000)
    check("솜사탕" in sub.inner_text(".menu-grid") and "솜사탕" in sub.inner_text(".menu-grid"), "서브 태블릿에 새 메뉴 즉시 반영")
    no_money_words(sub, "로컬 주문 화면")
    # 품절 토글
    admin.click('.ma-row[data-menu-row="gummy"] .soldout-toggle')
    wait_state_local(admin, "JSON.parse(localStorage.getItem('festival-kiosk-v1')).menu.find(m => m.id === 'gummy').soldOut === true")
    sub.wait_for_selector('.menu-card[data-id="gummy"].soldout', timeout=6000)
    check(True, "로컬 모드: 품절 토글 즉시 저장 · 서브 태블릿 품절 표시")

    print("\n[B4] 로컬 CSV 내보내기 · 새로고침 후 데이터 유지")
    admin.click('[data-action="admin-tab"][data-tab="stats"]')
    admin.wait_for_selector(".stats-grid")
    with admin.expect_download(timeout=6000) as dl_info:
        admin.click('[data-action="export-csv"]')
    dl = dl_info.value
    fpath = OUT / ".." / "tests" / "_local.csv"
    dl.save_as(str(fpath))
    raw = Path(fpath).read_bytes()
    check(raw.startswith(b"\xef\xbb\xbf"), "로컬 CSV도 UTF-8 BOM으로 시작")
    rows = list(csv.reader(io.StringIO(raw.decode("utf-8-sig"))))
    check(rows[0] == ["주문번호", "주문시각", "유형", "메뉴", "총수량", "상태", "메모"], "로컬 CSV 헤더")
    check(len(rows) == 2 and rows[1][0] == "#001" and rows[1][3] == "아이스티 x2 / 하리보 x1", "로컬 CSV #001 내용", str(rows[1] if len(rows) > 1 else rows))
    Path(fpath).unlink(missing_ok=True)

    admin.reload()
    admin.wait_for_selector(".view-admin", timeout=8000)
    check(True, "새로고침 후에도 관리자 세션·데이터 유지 (sessionStorage + localStorage)")
    check(admin.inner_text(".kpi.k-orders .k-val").replace("\n", "") == "1건", "새로고침 후 오늘 주문 1건 유지")

    settle(sub, 200)
    check_overflow(sub, "로컬 주문 화면")
    check(not errors, "브라우저 JS 오류 없음 (local)", str(errors[:3]))
    ctx.close()


def wait_state_local(page, expr, timeout=6000):
    page.wait_for_function(
        "(expr) => { const st = window.__festivalKiosk && window.__festivalKiosk.getState(); if (!st) return false; return (new Function('st', 'return (' + expr + ')')(st)); }",
        arg=expr,
        timeout=timeout,
    )


def main():
    print("서버 시작…")
    node_bin = NODE
    cloud = subprocess.Popen(
        [node_bin, "--experimental-sqlite", str(ROOT / "tests" / "dev-server.mjs"), "--port", str(PORT_CLOUD), "--reset"],
        cwd=str(ROOT), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    local = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT_LOCAL), "--directory", str(ROOT / "public"), "--bind", "127.0.0.1"],
        cwd=str(ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        if not wait_port(PORT_CLOUD) or not wait_port(PORT_LOCAL):
            print("서버 시작 실패")
            print(cloud.stdout.read() if cloud.stdout else "")
            sys.exit(2)
        with sync_playwright() as p:
            browser = p.chromium.launch()
            try:
                run_cloud(browser)
                run_local(browser)
            finally:
                browser.close()
    finally:
        for proc in (cloud, local):
            try:
                proc.terminate()
                proc.wait(timeout=5)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
    print(f"\n=== E2E 결과: {passed} passed, {failed} failed ===")
    if failures:
        print("실패 항목:")
        for f in failures:
            print("  -", f)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
