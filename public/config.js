/* ============================================================
   축제 부스 키오스크 · Supabase 설정 (공개용)
   ------------------------------------------------------------
   · 아래 SUPABASE_URL / SUPABASE_ANON_KEY 는 브라우저에 노출되는
     공개(publishable) 키입니다. 데이터는 Supabase RLS 정책으로 보호됩니다.
   · 절대 service_role / secret 키를 여기에 넣지 마세요.
   · 비워 두면 로컬 모드(localStorage)로 동작합니다.
   · 관리자 모드(?mode=admin → 통계·설정)에서도 다른 Supabase 프로젝트를
     입력해 이 브라우저에만 저장(localStorage)할 수 있습니다.
   ============================================================ */
window.KIOSK_CONFIG = {
  SUPABASE_URL: 'https://dnfiygcgohohriqgwjav.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_0JwqRn_-peR2Vp5axSE16w_Wdd6MDBm',
};
