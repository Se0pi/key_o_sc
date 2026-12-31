/* ============================================================
   E2E 테스트 전용 — YouTube IFrame Player API 목(mock)
   ------------------------------------------------------------
   앱이 https://www.youtube.com/iframe_api 를 실제로 요청할 때만
   이 스크립트로 응답합니다. 실제 YouTube 네트워크 없이
   플레이어 생성 · 재생/일시정지 · 볼륨 · 다음/이전 곡 · 오류(101/150/100)
   콜백을 결정적으로 검증합니다.
   ============================================================ */
(function () {
  'use strict';
  var STATE = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
  var mock = window.__ytMock = {
    instances: [],
    calls: [],
    created: 0,
    blockedAttempts: 0,
    cfg: { blockFirstPlay: true, autoPlayOnNext: true },
    frameCount: function () { return document.querySelectorAll('iframe.__mock_yt_frame').length; },
  };

  function log(fn, inst, extra) {
    var rec = { fn: fn, time: Date.now() };
    if (extra) Object.keys(extra).forEach(function (k) { rec[k] = extra[k]; });
    mock.calls.push(rec);
    if (inst) inst.log.push(rec);
  }

  function Player(el, opts) {
    if (typeof el === 'string') el = document.getElementById(el);
    this.el = el;
    this.opts = opts || {};
    this.videoId = opts.videoId || null;
    var pv = opts.playerVars || {};
    this.listId = pv.list || null;
    this.listType = pv.listType || null;
    this.loop = pv.loop || null;
    this.state = STATE.UNSTARTED;
    this.volume = 100;
    this.muted = false;
    this.index = 0;
    this.destroyed = false;
    this.log = [];
    this.playCalls = 0;
    mock.instances.push(this);
    mock.created += 1;
    log('create', this, {
      videoId: this.videoId, list: this.listId, listType: this.listType,
      loop: this.loop, playlist: pv.playlist || null, autoplay: pv.autoplay,
    });
    var frame = document.createElement('iframe');
    frame.className = '__mock_yt_frame';
    frame.setAttribute('title', 'mock youtube player');
    frame.width = 200;
    frame.height = 112;
    if (el) el.appendChild(frame);
    this.frame = frame;
    var self = this;
    setTimeout(function () {
      if (self.destroyed) return;
      log('ready', self);
      if (opts.events && opts.events.onReady) opts.events.onReady({ target: self });
    }, 25);
  }
  Player.prototype._setState = function (s) {
    if (this.destroyed) return;
    this.state = s;
    log('stateChange', this, { state: s });
    if (this.opts.events && this.opts.events.onStateChange) this.opts.events.onStateChange({ target: this, data: s });
  };
  Player.prototype.playVideo = function () {
    log('playVideo', this);
    this.playCalls += 1;
    var self = this;
    if (mock.cfg.blockFirstPlay && this.playCalls === 1) {
      mock.blockedAttempts += 1;
      log('blocked', this);
      return;
    }
    setTimeout(function () { if (!self.destroyed) self._setState(STATE.PLAYING); }, 15);
  };
  Player.prototype.pauseVideo = function () { log('pauseVideo', this); this._setState(STATE.PAUSED); };
  Player.prototype.setVolume = function (v) { this.volume = v; log('setVolume', this, { volume: v }); };
  Player.prototype.getVolume = function () { return this.volume; };
  Player.prototype.mute = function () { this.muted = true; log('mute', this); };
  Player.prototype.unMute = function () { this.muted = false; log('unMute', this); };
  Player.prototype.isMuted = function () { return this.muted; };
  Player.prototype.getPlayerState = function () { return this.state; };
  Player.prototype.getPlaylist = function () { return this.listId ? [this.listId] : null; };
  Player.prototype.getPlaylistIndex = function () { return this.index; };
  Player.prototype.nextVideo = function () {
    log('nextVideo', this);
    this.index += 1;
    var self = this;
    if (mock.cfg.autoPlayOnNext && this.listId) {
      setTimeout(function () { if (!self.destroyed) self._setState(STATE.PLAYING); }, 15);
    }
  };
  Player.prototype.previousVideo = function () {
    log('previousVideo', this);
    this.index = Math.max(0, this.index - 1);
    var self = this;
    if (mock.cfg.autoPlayOnNext && this.listId) {
      setTimeout(function () { if (!self.destroyed) self._setState(STATE.PLAYING); }, 15);
    }
  };
  Player.prototype.loadVideoById = function (id) { this.videoId = id; log('loadVideoById', this, { videoId: id }); };
  Player.prototype.loadPlaylist = function (o) {
    o = o || {};
    this.listId = o.list || this.listId;
    this.index = o.index || 0;
    log('loadPlaylist', this, { list: this.listId, index: this.index });
  };
  Player.prototype.destroy = function () {
    this.destroyed = true;
    log('destroy', this);
    if (this.frame && this.frame.parentNode) this.frame.parentNode.removeChild(this.frame);
  };

  mock.current = function () {
    for (var i = mock.instances.length - 1; i >= 0; i--) if (!mock.instances[i].destroyed) return mock.instances[i];
    return null;
  };
  mock.emitError = function (code, inst) {
    inst = inst || mock.current();
    if (!inst || inst.destroyed) return;
    log('emitError', inst, { code: code });
    if (inst.opts.events && inst.opts.events.onError) inst.opts.events.onError({ target: inst, data: code });
  };
  mock.emitState = function (s, inst) {
    inst = inst || mock.current();
    if (inst && !inst.destroyed) inst._setState(s);
  };
  mock.last = function (fn) {
    for (var i = mock.calls.length - 1; i >= 0; i--) if (mock.calls[i].fn === fn) return mock.calls[i];
    return null;
  };
  mock.count = function (fn) { return mock.calls.filter(function (c) { return c.fn === fn; }).length; };
  mock.marker = function () { return mock.calls.length; };
  mock.since = function (n) { return mock.calls.slice(n); };

  window.YT = { Player: Player, PlayerState: STATE, loaded: 1 };
  setTimeout(function () { if (typeof window.onYouTubeIframeAPIReady === 'function') window.onYouTubeIframeAPIReady(); }, 0);
})();
