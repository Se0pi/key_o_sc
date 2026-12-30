/* ============================================================
   E2E 테스트 전용 — @supabase/supabase-js v2 브라우저 번들 대체 목(mock)
   ------------------------------------------------------------
   실제 Supabase 프로젝트 없이도 앱의 Supabase 코드 경로 전체를 검증합니다.
     · from(table).select/insert/update/upsert/delete + eq/in/or/order/limit/single
     · rpc('next_order_number') / rpc('reset_kiosk_day')
     · channel().on('postgres_changes').subscribe()  ← BroadcastChannel 로 페이지 간 실시간 전파
   데이터는 localStorage('__mock_supa_db__')에 저장되어 같은 브라우저의 여러 탭(서브·메인·현황판)이
   실제 Supabase 처럼 같은 데이터를 공유합니다.
   ============================================================ */
(function () {
  'use strict';
  var DB_KEY = '__mock_supa_db__';
  var BC_NAME = '__mock_supa_rt__';

  function nowIso() { return new Date().toISOString(); }
  function clone(x) { return x === null || x === undefined ? x : JSON.parse(JSON.stringify(x)); }

  function seedMenu() {
    var t = nowIso();
    return [
      { id: 'icetea', name: '아이스티', category: 'drink', description: '시원한 레몬 아이스티', image_url: 'images/iced-tea.jpg', badge: 'ICE', sold_out: false, stock: null, sort_order: 1, updated_at: t },
      { id: 'choco', name: '초코라떼', category: 'drink', description: '진하고 부드러운 초코 라떼', image_url: 'images/choco-latte.jpg', badge: 'ICE · HOT', sold_out: false, stock: null, sort_order: 2, updated_at: t },
      { id: 'strawberry', name: '딸기라떼', category: 'drink', description: '달콤한 딸기 크림 라떼', image_url: 'images/strawberry-latte.jpg', badge: 'ICE', sold_out: false, stock: null, sort_order: 3, updated_at: t },
      { id: 'puffed', name: '뻥튀기', category: 'snack', description: '바삭한 옛날 뻥튀기', image_url: 'images/ppungtwigi.jpg', badge: null, sold_out: false, stock: null, sort_order: 4, updated_at: t },
      { id: 'gummy', name: '하리보', category: 'snack', description: '알록달록 젤리 하리보', image_url: 'images/haribo.jpg', badge: null, sold_out: false, stock: null, sort_order: 5, updated_at: t },
    ];
  }

  function seedDb() {
    // admin_pin_hash 는 일부러 넣지 않습니다 → 앱의 기본 PIN 해시(DEFAULT_PIN_HASH)로 검증됩니다.
    return {
      nextOrderId: 1,
      kiosk_menu: seedMenu(),
      kiosk_orders: [],
      kiosk_settings: [{ key: 'booth_name', value: '축제 부스', updated_at: nowIso() }],
      kiosk_counters: [],
    };
  }

  function loadDb() {
    var d = null;
    try { d = JSON.parse(localStorage.getItem(DB_KEY) || 'null'); } catch (_) { d = null; }
    if (!d || !Array.isArray(d.kiosk_menu)) {
      d = seedDb();
      localStorage.setItem(DB_KEY, JSON.stringify(d));
    }
    return d;
  }
  function saveDb(d) { localStorage.setItem(DB_KEY, JSON.stringify(d)); }

  function postEvent(table, event, row) {
    try {
      var bc = new BroadcastChannel(BC_NAME);
      bc.postMessage({ table: table, event: event, row: clone(row), ts: Date.now() });
      bc.close();
    } catch (_) {}
  }

  function eqMatch(rowVal, wanted) {
    if (rowVal === null || rowVal === undefined) return wanted === null || wanted === 'null';
    return String(rowVal) === String(wanted);
  }

  function matchOr(row, expr) {
    var clauses = String(expr || '').split(/,(?![^(]*\))/);
    for (var i = 0; i < clauses.length; i++) {
      var c = clauses[i].trim();
      var m = c.match(/^([a-zA-Z0-9_]+)\.(eq|in)\.(.+)$/);
      if (!m) continue;
      var col = m[1], op = m[2], val = m[3];
      if (op === 'eq') { if (eqMatch(row[col], val)) return true; }
      else if (op === 'in') {
        var list = val.replace(/^\(/, '').replace(/\)$/, '').split(',');
        for (var j = 0; j < list.length; j++) if (eqMatch(row[col], list[j].trim())) return true;
      }
    }
    return false;
  }

  function Builder(client, table, op, payload) {
    this.client = client;
    this.table = table;
    this.op = op;
    this.payload = payload;
    this.filters = [];
    this._order = null;
    this._limit = null;
    this._single = false;
    this._returning = false;
    this._error = null;
  }
  Builder.prototype.select = function () { this._returning = true; return this; };
  Builder.prototype.order = function (col, opts) { this._order = { col: col, asc: !opts || opts.ascending !== false }; return this; };
  Builder.prototype.limit = function (n) { this._limit = n; return this; };
  Builder.prototype.eq = function (col, val) { this.filters.push({ kind: 'eq', col: col, val: val }); return this; };
  Builder.prototype.in = function (col, arr) { this.filters.push({ kind: 'in', col: col, arr: arr }); return this; };
  Builder.prototype.or = function (expr) { this.filters.push({ kind: 'or', expr: expr }); return this; };
  Builder.prototype.single = function () { this._single = true; return this; };
  Builder.prototype.match = function (row) {
    for (var i = 0; i < this.filters.length; i++) {
      var f = this.filters[i];
      if (f.kind === 'eq' && !eqMatch(row[f.col], f.val)) return false;
      if (f.kind === 'in' && f.arr.indexOf(row[f.col]) === -1 && f.arr.map(String).indexOf(String(row[f.col])) === -1) return false;
      if (f.kind === 'or' && !matchOr(row, f.expr)) return false;
    }
    return true;
  };
  Builder.prototype.run = function () {
    var db = loadDb();
    var rows = db[this.table] || (db[this.table] = []);
    var out = { data: null, error: null };
    var self = this;

    if (this.op === 'select') {
      var list = rows.filter(function (r) { return self.match(r); });
      if (this._order) {
        (function (o) {
          list = list.slice().sort(function (a, b) {
            var av = a[o.col], bv = b[o.col];
            if (av === bv) return 0;
            var cmp = av > bv ? 1 : -1;
            return o.asc ? cmp : -cmp;
          });
        })(this._order);
      }
      if (this._limit !== null) list = list.slice(0, this._limit);
      list = list.map(clone);
      if (this._single) {
        if (list.length !== 1) out.error = { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' };
        else out.data = list[0];
      } else out.data = list;
      return out;
    }

    if (this.op === 'insert') {
      var items = Array.isArray(this.payload) ? this.payload : [this.payload];
      var inserted = [];
      for (var i = 0; i < items.length; i++) {
        var row = clone(items[i]);
        row.updated_at = row.updated_at || nowIso();
        if (this.table === 'kiosk_orders') {
          if (rows.some(function (r) { return r.business_date === row.business_date && r.order_number === row.order_number; })) {
            out.error = { code: '23505', message: 'duplicate key value violates unique constraint "kiosk_orders_date_no_uidx"' };
            return out;
          }
          row.id = db.nextOrderId++;
          row.created_at = nowIso();
          row.called_at = row.called_at === undefined ? null : row.called_at;
        } else if (this.table === 'kiosk_menu') {
          if (rows.some(function (r) { return r.id === row.id; })) {
            out.error = { code: '23505', message: 'duplicate key value violates unique constraint "kiosk_menu_pkey"' };
            return out;
          }
        } else if (this.table === 'kiosk_settings') {
          if (rows.some(function (r) { return r.key === row.key; })) {
            out.error = { code: '23505', message: 'duplicate key value violates unique constraint "kiosk_settings_pkey"' };
            return out;
          }
        }
        rows.push(row);
        inserted.push(row);
      }
      saveDb(db);
      inserted.forEach(function (r) { postEvent(self.table, 'INSERT', r); });
      if (this._returning) {
        out.data = this._single ? clone(inserted[0]) : inserted.map(clone);
      }
      return out;
    }

    if (this.op === 'update') {
      var patched = [];
      rows.forEach(function (r) {
        if (self.match(r)) {
          Object.keys(self.payload).forEach(function (k) { r[k] = clone(self.payload[k]); });
          r.updated_at = nowIso();
          patched.push(r);
        }
      });
      saveDb(db);
      patched.forEach(function (r) { postEvent(self.table, 'UPDATE', r); });
      if (this._returning) out.data = patched.map(clone);
      return out;
    }

    if (this.op === 'upsert') {
      var list2 = Array.isArray(this.payload) ? this.payload : [this.payload];
      var conflict = (this.table === 'kiosk_settings') ? 'key' : 'id';
      list2.forEach(function (item) {
        var row = clone(item);
        var idx = rows.findIndex(function (r) { return r[conflict] === row[conflict]; });
        if (idx >= 0) {
          Object.keys(row).forEach(function (k) { rows[idx][k] = row[k]; });
          rows[idx].updated_at = nowIso();
          postEvent(self.table, 'UPDATE', rows[idx]);
        } else {
          row.updated_at = row.updated_at || nowIso();
          rows.push(row);
          postEvent(self.table, 'INSERT', row);
        }
      });
      saveDb(db);
      return out;
    }

    if (this.op === 'delete') {
      var removed = [];
      db[this.table] = rows.filter(function (r) {
        if (self.match(r)) { removed.push(r); return false; }
        return true;
      });
      saveDb(db);
      removed.forEach(function (r) { postEvent(self.table, 'DELETE', r); });
      return out;
    }

    out.error = { message: 'unsupported op ' + this.op };
    return out;
  };
  Builder.prototype.then = function (resolve, reject) {
    var res;
    try { res = this.run(); } catch (e) { res = { data: null, error: { message: String(e), code: 'MOCK' } }; }
    return Promise.resolve(res).then(resolve, reject);
  };
  Builder.prototype.catch = function (reject) { return this.then(undefined, reject); };

  function runRpc(client, fn, params) {
    var db = loadDb();
    var result = { data: null, error: null };
    window.__mockSupaRpcCalls = window.__mockSupaRpcCalls || [];
    window.__mockSupaRpcCalls.push({ fn: fn, params: clone(params) });
    if (fn === 'next_order_number') {
      var date = params.p_date;
      var maxNo = 0;
      db.kiosk_orders.forEach(function (o) { if (o.business_date === date && o.order_number > maxNo) maxNo = o.order_number; });
      var c = db.kiosk_counters.find(function (x) { return x.business_date === date; });
      if (!c) { c = { business_date: date, last_no: 0 }; db.kiosk_counters.push(c); }
      c.last_no = Math.max(c.last_no + 1, maxNo + 1);
      saveDb(db);
      result.data = c.last_no;
      return Promise.resolve(result);
    }
    if (fn === 'reset_kiosk_day') {
      var d2 = params.p_date;
      var before = db.kiosk_orders.length;
      db.kiosk_orders.forEach(function (o) { if (o.business_date === d2) postEvent('kiosk_orders', 'DELETE', o); });
      db.kiosk_orders = db.kiosk_orders.filter(function (o) { return o.business_date !== d2; });
      db.kiosk_counters = db.kiosk_counters.filter(function (x) { return x.business_date !== d2; });
      saveDb(db);
      result.data = before - db.kiosk_orders.length;
      return Promise.resolve(result);
    }
    if (fn === 'reset_all_kiosk_orders') {
      // 실제 Supabase 스키마에 아직 이 RPC가 없는 경우를 기본으로 재현합니다.
      // (localStorage.__mock_supa_has_reset_all__ = '1' 이면 새 스키마처럼 동작)
      if (localStorage.getItem('__mock_supa_has_reset_all__') !== '1') {
        result.error = { message: 'Could not find the function public.reset_all_kiosk_orders without parameters in the schema cache', code: 'PGRST202' };
        return Promise.resolve(result);
      }
      var beforeAll = db.kiosk_orders.length;
      db.kiosk_orders.forEach(function (o) { postEvent('kiosk_orders', 'DELETE', o); });
      db.kiosk_orders = [];
      db.kiosk_counters = [];
      saveDb(db);
      result.data = beforeAll;
      return Promise.resolve(result);
    }
    result.error = { message: 'function ' + fn + ' does not exist', code: 'PGRST202' };
    return Promise.resolve(result);
  }

  function Channel(name, client) {
    this.name = name;
    this.client = client;
    this.handlers = [];
    this.bc = null;
  }
  Channel.prototype.on = function (type, filter, cb) {
    if (type === 'postgres_changes') this.handlers.push({ table: filter && filter.table, event: filter && filter.event, cb: cb });
    return this;
  };
  Channel.prototype.subscribe = function (cb) {
    var self = this;
    try {
      this.bc = new BroadcastChannel(BC_NAME);
      this.bc.onmessage = function (ev) {
        var msg = ev.data || {};
        self.handlers.forEach(function (h) {
          if (h.table && msg.table && h.table !== msg.table) return;
          if (h.event && h.event !== '*' && h.event !== msg.event) return;
          try { h.cb({ eventType: msg.event, schema: 'public', table: msg.table, new: msg.row || {}, old: msg.row || {} }); } catch (_) {}
        });
      };
    } catch (_) {}
    if (cb) setTimeout(function () { cb('SUBSCRIBED'); }, 15);
    return this;
  };

  function createClient(url, key, opts) {
    if (!url || !key) throw new Error('supabaseUrl and supabaseKey are required');
    window.__mockSupaCalls = window.__mockSupaCalls || [];
    window.__mockSupaCalls.push({ url: String(url), key: String(key) });
    var client = {
      _url: url, _key: key, _channels: [],
      from: function (table) { return new Builder(client, table, 'select', null); },
      rpc: function (fn, params) { return runRpc(client, fn, params || {}); },
      channel: function (name) { var ch = new Channel(name, client); client._channels.push(ch); return ch; },
      removeChannel: function (ch) {
        if (ch && ch.bc) { try { ch.bc.close(); } catch (_) {} }
        client._channels = client._channels.filter(function (c) { return c !== ch; });
        return Promise.resolve('ok');
      },
      removeAllChannels: function () {
        client._channels.forEach(function (ch) { if (ch.bc) { try { ch.bc.close(); } catch (_) {} } });
        client._channels = [];
        return Promise.resolve([]);
      },
    };
    // insert/update/upsert/delete 는 op 를 바꿔 끼우는 프록시로 진입합니다.
    client.from = function (table) {
      var base = new Builder(client, table, 'select', null);
      return {
        select: function () { return base.select.apply(base, arguments); },
        insert: function (payload) { base.op = 'insert'; base.payload = payload; return base; },
        update: function (payload) { base.op = 'update'; base.payload = payload; return base; },
        upsert: function (payload) { base.op = 'upsert'; base.payload = payload; return base; },
        delete: function () { base.op = 'delete'; base.payload = null; return base; },
      };
    };
    return client;
  }

  window.supabase = { createClient: createClient };
})();
