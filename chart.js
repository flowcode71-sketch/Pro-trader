/* chart.js - hand-drawn candlestick chart with a layer system (no libraries) */
(function () {
  'use strict';
  var MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  // Kenya time (UTC+3, no daylight saving) done with UTC math
  var KT = window.KT = {
    hm: function (ms) { var d = new Date(ms + 10800000); return p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()); },
    hms: function (ms) { var d = new Date(ms + 10800000); return p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()) + ':' + p2(d.getUTCSeconds()); },
    d: function (ms) { var d = new Date(ms + 10800000); return d.getUTCDate() + ' ' + MON[d.getUTCMonth()]; },
    dt: function (ms) { return KT.d(ms) + ' ' + KT.hm(ms); }
  };
  window.Fmt = {
    p: function (x) { return Number(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); },
    p1: function (x) { return Number(x).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }); },
    m: function (v) { var a = Math.abs(v), s = v < 0 ? '-' : '+'; if (a >= 1e9) return s + (a / 1e9).toFixed(1) + 'B'; if (a >= 1e6) return s + (a / 1e6).toFixed(1) + 'M'; if (a >= 1e3) return s + (a / 1e3).toFixed(1) + 'K'; return s + a.toFixed(0); },
    usd: function (v) { var t = window.Fmt.m(v); return t[0] + '$' + t.slice(1); }
  };

  var RED = '#ef5350', GREEN = '#26a69a', AMBER = '#f5b942', BG = '#0e1116', MUTED = '#8b949e', GRID = '#1c232c';
  var AXIS = 70, TIMEH = 24, PAD = 5, FONT = 'system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif';
  var cv, wrap, ctx, jump;
  var S = { tf: '5m', candles: [], cw: 8, right: 0, following: true, levels: null, price: null, signal: null,
            layers: [], cross: null, status: 'loading', W: 0, H: 0, dpr: 1, sched: false, env: null, token: 0 };

  function isOn(l) { return typeof l.enabled === 'function' ? !!l.enabled() : !!l.enabled; }
  function redraw() { if (S.sched) return; S.sched = true; requestAnimationFrame(draw); }

  function panelW() {
    var w = 0;
    S.layers.forEach(function (l) {
      if (!l.panelWidth || !isOn(l)) return;
      var v = typeof l.panelWidth === 'function' ? l.panelWidth(S.W) : l.panelWidth;
      if (v > w) w = v;
    });
    return Math.min(w, S.W * 0.6);
  }

  function baseLines() {
    var L = S.levels, o = [];
    if (!L) return o;
    function add(x, label, color, dash, w) { if (x && x.price) o.push({ price: x.price, label: label, color: color, dash: dash, width: w }); }
    add(L.call_wall, 'Call wall', RED, null, 2);
    add(L.put_wall, 'Put wall', GREEN, null, 2);
    if (L.gamma_flip) o.push({ price: L.gamma_flip, label: 'Gamma flip', color: AMBER, dash: null, width: 2 });
    (L.resistances || []).forEach(function (r, i) { add(r, 'R' + (i + 1), RED, [6, 4], 1.2); });
    (L.supports || []).forEach(function (r, i) { add(r, 'S' + (i + 1), GREEN, [6, 4], 1.2); });
    return o;
  }

  function collectLines() {
    var o = baseLines();
    S.layers.forEach(function (l) {
      if (!l.lines || !isOn(l)) return;
      try { (l.lines() || []).forEach(function (x) { if (x && isFinite(x.price)) o.push(x); }); } catch (e) {}
    });
    var g = S.signal;
    if (g) {
      o.push({ price: g.entry, label: 'ENTRY', color: '#ffffff', width: 1.5, tag: true });
      o.push({ price: g.sl, label: 'SL', color: RED, dash: [2, 3], width: 1.5, tag: true });
      o.push({ price: g.tp1, label: 'TP1', color: GREEN, dash: [2, 3], width: 1.5, tag: true });
      o.push({ price: g.tp2, label: 'TP2', color: GREEN, dash: [2, 3], width: 1.5, tag: true });
    }
    return o;
  }

  function makeEnv() {
    var pw = panelW(), n = S.candles.length;
    var plot = { x: 0, y: 0, w: Math.max(60, S.W - AXIS - pw), h: S.H - TIMEH };
    if (S.following) S.right = n - 1 + PAD;
    var cw = S.cw, first = Math.max(0, Math.floor(S.right - plot.w / cw)), last = Math.min(n - 1, Math.ceil(S.right));
    var lines = collectLines(), lo = Infinity, hi = -Infinity, i;
    for (i = first; i <= last; i++) { var c = S.candles[i]; if (c.l < lo) lo = c.l; if (c.h > hi) hi = c.h; }
    var pr = S.price || (n ? S.candles[n - 1].c : null);
    if (pr) {
      // keep the nearest levels (within 3 percent of price) in view
      lines.forEach(function (l) { if (Math.abs(l.price - pr) / pr <= 0.03) { if (l.price < lo) lo = l.price; if (l.price > hi) hi = l.price; } });
      if (pr < lo) lo = pr; if (pr > hi) hi = pr;
    }
    if (!isFinite(lo)) { if (pr) { lo = pr * 0.998; hi = pr * 1.002; } else { lo = 0; hi = 1; } }
    var span = hi - lo; if (span <= 0) span = Math.max(1, (pr || 1) * 0.002);
    lo -= span * 0.07; hi += span * 0.07;
    var e = { W: S.W, H: S.H, plot: plot, panel: { x: plot.w, y: 0, w: pw, h: plot.h }, axisX: plot.w + pw,
              lo: lo, hi: hi, cw: cw, first: first, last: last, candles: S.candles, price: pr, lines: lines, levels: S.levels };
    e.yOf = function (p) { return plot.y + (hi - p) / (hi - lo) * plot.h; };
    e.priceAt = function (y) { return hi - (y - plot.y) / plot.h * (hi - lo); };
    e.xOf = function (k) { return plot.w - (S.right - k) * cw; };
    return e;
  }

  function nudge(items, minH, top, bot) {
    items.sort(function (a, b) { return a.y - b.y; });
    var i;
    for (i = 0; i < items.length; i++) { if (items[i].y < top) items[i].y = top; if (i && items[i].y - items[i - 1].y < minH) items[i].y = items[i - 1].y + minH; }
    for (i = items.length - 1; i >= 0; i--) { if (items[i].y > bot) items[i].y = bot; if (i < items.length - 1 && items[i + 1].y - items[i].y < minH) items[i].y = items[i + 1].y - minH; }
  }

  function niceStep(range, target) {
    var raw = range / target, pw = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10)), f = raw / pw;
    return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * pw;
  }

  function tag(c, x, y, w, text, bg, fg) {
    c.fillStyle = bg; c.fillRect(x, y - 9, w, 18);
    c.fillStyle = fg; c.textAlign = 'left'; c.textBaseline = 'middle'; c.fillText(text, x + 4, y + 0.5);
  }

  function draw() {
    S.sched = false;
    if (!S.W || !S.H) return;
    var c = ctx, i, e;
    c.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
    c.fillStyle = BG; c.fillRect(0, 0, S.W, S.H);
    e = S.env = makeEnv();
    var P = e.plot;
    jump.hidden = S.following;

    c.save(); c.beginPath(); c.rect(0, 0, P.w, P.h); c.clip();
    // grid
    var step = niceStep(e.hi - e.lo, P.h / 50), dec = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
    c.strokeStyle = GRID; c.lineWidth = 1; c.beginPath();
    for (var gv = Math.ceil(e.lo / step) * step; gv < e.hi; gv += step) { var gy = Math.round(e.yOf(gv)) + 0.5; c.moveTo(0, gy); c.lineTo(P.w, gy); }
    c.stroke();
    // back layers and zones
    S.layers.forEach(function (l) { if (l.draw && isOn(l)) { try { c.save(); l.draw(c, e, 'back'); c.restore(); } catch (x) { c.restore(); } } });
    e.lines.forEach(function (l) {
      if (!l.zone) return;
      var y1 = e.yOf(l.zone.hi), y2 = e.yOf(l.zone.lo);
      c.fillStyle = l.color; c.globalAlpha = 0.14; c.fillRect(0, y1, P.w, Math.max(2, y2 - y1)); c.globalAlpha = 1;
    });
    // candles
    var bw = Math.max(1, Math.floor(e.cw * 0.7));
    for (i = e.first; i <= e.last; i++) {
      var k = S.candles[i], x = Math.round(e.xOf(i)), up = k.c >= k.o, col = up ? GREEN : RED;
      c.strokeStyle = col; c.fillStyle = col; c.lineWidth = 1;
      c.beginPath(); c.moveTo(x + 0.5, e.yOf(k.h)); c.lineTo(x + 0.5, e.yOf(k.l)); c.stroke();
      var y1 = e.yOf(Math.max(k.o, k.c)), y2 = e.yOf(Math.min(k.o, k.c));
      c.fillRect(Math.round(x - bw / 2), y1, bw, Math.max(1, y2 - y1));
    }
    // level lines
    var labs = [], tags = [];
    e.lines.forEach(function (l) {
      var y = e.yOf(l.price);
      if (y < -4 || y > P.h + 4) return;
      c.strokeStyle = l.color; c.lineWidth = l.width || 1; c.setLineDash(l.dash || []);
      c.beginPath(); c.moveTo(0, Math.round(y) + 0.5); c.lineTo(P.w, Math.round(y) + 0.5); c.stroke(); c.setLineDash([]);
      if (l.label) labs.push({ y: y, l: l });
      if (l.tag) tags.push({ y: y, l: l });
    });
    c.font = 'bold 11px ' + FONT;
    nudge(labs, 15, 9, P.h - 9);
    labs.forEach(function (o) {
      var t = o.l.label, tw = c.measureText(t).width + 8;
      c.fillStyle = 'rgba(14,17,22,.78)'; c.fillRect(P.w - tw - 4, o.y - 8, tw, 16);
      c.fillStyle = o.l.color; c.textAlign = 'right'; c.textBaseline = 'middle'; c.fillText(t, P.w - 8, o.y + 0.5);
    });
    // front layers
    S.layers.forEach(function (l) { if (l.draw && isOn(l)) { try { c.save(); l.draw(c, e, 'front'); c.restore(); } catch (x) { c.restore(); } } });
    // current price line
    if (e.price) {
      var py = Math.round(e.yOf(e.price)) + 0.5;
      c.strokeStyle = '#ffffff'; c.lineWidth = 1; c.setLineDash([2, 4]);
      c.beginPath(); c.moveTo(0, py); c.lineTo(P.w, py); c.stroke(); c.setLineDash([]);
    }
    c.restore();

    // side panel layers
    if (e.panel.w > 0) {
      S.layers.forEach(function (l) { if (l.draw && l.panelWidth && isOn(l)) { try { c.save(); c.beginPath(); c.rect(e.panel.x, 0, e.panel.w, P.h); c.clip(); l.draw(c, e, 'panel'); c.restore(); } catch (x) { c.restore(); } } });
    }

    // price axis
    c.fillStyle = BG; c.fillRect(e.axisX, 0, AXIS, S.H);
    c.strokeStyle = '#2a323c'; c.beginPath(); c.moveTo(e.axisX + 0.5, 0); c.lineTo(e.axisX + 0.5, P.h); c.stroke();
    c.font = '11px ' + FONT; c.fillStyle = MUTED; c.textAlign = 'left'; c.textBaseline = 'middle';
    for (var av = Math.ceil(e.lo / step) * step; av < e.hi; av += step) {
      var ay = e.yOf(av); if (ay < 8 || ay > P.h - 8) continue;
      c.fillText(av.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec }), e.axisX + 5, ay);
    }
    c.font = 'bold 11px ' + FONT;
    nudge(tags, 18, 9, P.h - 9);
    tags.forEach(function (o) { tag(c, e.axisX + 1, o.y, AXIS - 2, Fmt.p(o.l.price), o.l.color, '#0e1116'); });
    if (e.price) { var ty = Math.max(9, Math.min(P.h - 9, e.yOf(e.price))); tag(c, e.axisX + 1, ty, AXIS - 2, Fmt.p(e.price), '#ffffff', '#0e1116'); }

    // time axis (Kenya time)
    c.fillStyle = BG; c.fillRect(0, P.h, S.W, TIMEH);
    c.font = '11px ' + FONT; c.fillStyle = MUTED; c.textAlign = 'center'; c.textBaseline = 'middle';
    var kk = Math.max(1, Math.ceil(84 / e.cw));
    for (i = e.first; i <= e.last; i++) {
      if (i % kk) continue;
      var tx = e.xOf(i); if (tx < 22 || tx > P.w - 22) continue;
      var kd = new Date(S.candles[i].t + 10800000), lab = (kd.getUTCHours() === 0 && kd.getUTCMinutes() === 0) ? KT.d(S.candles[i].t) : KT.hm(S.candles[i].t);
      c.fillText(lab, tx, P.h + 13);
    }

    drawCross(c, e);

    if (!S.candles.length) {
      c.fillStyle = '#c9d1d9'; c.font = '15px ' + FONT; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(S.status === 'fail' ? 'Chart data unavailable, retrying' : 'Loading chart...', P.w / 2, P.h / 2);
    }
  }

  function drawCross(c, e) {
    var X = S.cross; if (!X) return;
    var P = e.plot, x = Math.max(0, Math.min(P.w, X.x)), y = Math.max(0, Math.min(P.h, X.y));
    c.save(); c.strokeStyle = 'rgba(200,210,220,.6)'; c.lineWidth = 1; c.setLineDash([4, 4]);
    c.beginPath(); c.moveTo(Math.round(x) + 0.5, 0); c.lineTo(Math.round(x) + 0.5, P.h); c.moveTo(0, Math.round(y) + 0.5); c.lineTo(P.w, Math.round(y) + 0.5); c.stroke(); c.setLineDash([]);
    c.font = 'bold 11px ' + FONT;
    tag(c, e.axisX + 1, y, AXIS - 2, Fmt.p(e.priceAt(y)), '#3a4452', '#fff');
    var idx = Math.round(S.right - (P.w - x) / e.cw), k = S.candles[idx];
    if (k) {
      var tw = 54; c.fillStyle = '#3a4452'; c.fillRect(Math.max(0, Math.min(P.w - tw, x - tw / 2)), P.h + 3, tw, 18);
      c.fillStyle = '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(KT.hm(k.t), Math.max(tw / 2, Math.min(P.w - tw / 2, x)), P.h + 12.5);
      var l1 = KT.dt(k.t) + ' EAT', l2 = 'O ' + Fmt.p(k.o) + '  H ' + Fmt.p(k.h), l3 = 'L ' + Fmt.p(k.l) + '  C ' + Fmt.p(k.c);
      c.font = '12px ' + FONT; var bw = Math.max(c.measureText(l1).width, c.measureText(l2).width, c.measureText(l3).width) + 16;
      c.fillStyle = 'rgba(22,27,34,.94)'; c.fillRect(8, 56, bw, 58); c.strokeStyle = '#333d49'; c.strokeRect(8.5, 56.5, bw, 58);
      c.fillStyle = MUTED; c.textAlign = 'left'; c.textBaseline = 'top'; c.fillText(l1, 16, 61);
      c.fillStyle = k.c >= k.o ? GREEN : RED; c.fillText(l2, 16, 78); c.fillText(l3, 16, 95);
    }
    c.restore();
  }

  // ---------- sizing ----------
  function resize() {
    var r = wrap.getBoundingClientRect();
    if (!r.width || !r.height) return;
    S.W = Math.floor(r.width); S.H = Math.floor(r.height); S.dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(S.W * S.dpr); cv.height = Math.round(S.H * S.dpr);
    redraw();
  }

  // ---------- interaction ----------
  function clampRight() {
    var n = S.candles.length, mx = n - 1 + PAD, mn = Math.min(n - 1, 10);
    if (S.right > mx) S.right = mx; if (S.right < mn) S.right = mn;
    S.following = S.right >= mx - 0.01;
  }
  function zoomAt(x, ncw) {
    ncw = Math.max(2, Math.min(40, ncw));
    var pw = S.env ? S.env.plot.w : S.W - AXIS;
    if (S.following) { S.cw = ncw; }
    else { var idx = S.right - (pw - x) / S.cw; S.cw = ncw; S.right = idx + (pw - x) / ncw; clampRight(); }
    redraw();
  }
  function bind() {
    var ptrs = {}, pinch = null, lp = null, crossOn = false;
    function pos(ev) { var r = cv.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; }
    function ids() { return Object.keys(ptrs); }
    cv.addEventListener('pointerdown', function (ev) {
      try { cv.setPointerCapture(ev.pointerId); } catch (x) {}
      var p = pos(ev); p.px = p.x; p.py = p.y; p.sx = p.x; p.sy = p.y; p.type = ev.pointerType; ptrs[ev.pointerId] = p;
      if (ids().length === 2) {
        clearTimeout(lp); crossOn = false; S.cross = null;
        var a = ptrs[ids()[0]], b = ptrs[ids()[1]]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, cw: S.cw };
      } else if (ev.pointerType !== 'mouse') {
        clearTimeout(lp);
        lp = setTimeout(function () { crossOn = true; S.cross = { x: p.x, y: p.y }; if (navigator.vibrate) try { navigator.vibrate(15); } catch (x) {} redraw(); }, 380);
      }
    });
    cv.addEventListener('pointermove', function (ev) {
      var p = ptrs[ev.pointerId], q = pos(ev);
      if (!p) { if (ev.pointerType === 'mouse') { S.cross = q; redraw(); } return; }
      p.x = q.x; p.y = q.y;
      if (pinch && ids().length === 2) {
        var a = ptrs[ids()[0]], b = ptrs[ids()[1]], d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        zoomAt((a.x + b.x) / 2, pinch.cw * d / pinch.d); return;
      }
      if (crossOn) { S.cross = { x: q.x, y: q.y }; redraw(); return; }
      var dx = q.x - p.px; p.px = q.x; p.py = q.y;
      if (Math.abs(q.x - p.sx) > 8 || Math.abs(q.y - p.sy) > 8) clearTimeout(lp);
      if (ev.pointerType === 'mouse' && !(ev.buttons & 1)) { S.cross = q; redraw(); return; }
      if (ev.pointerType === 'mouse') S.cross = null;
      if (dx) { S.right -= dx / S.cw; clampRight(); redraw(); }
    });
    function up(ev) {
      delete ptrs[ev.pointerId]; clearTimeout(lp);
      if (ids().length < 2) pinch = null;
      if (crossOn && !ids().length) { crossOn = false; S.cross = null; redraw(); }
    }
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('pointerleave', function (ev) { if (ev.pointerType === 'mouse') { S.cross = null; redraw(); } });
    cv.addEventListener('wheel', function (ev) {
      ev.preventDefault(); zoomAt(pos(ev).x, S.cw * (ev.deltaY < 0 ? 1.12 : 0.89));
    }, { passive: false });
    jump.addEventListener('click', function () { S.following = true; redraw(); });
  }

  // ---------- data ----------
  var retryT = null;
  function load() {
    var tok = ++S.token, tf = S.tf;
    clearTimeout(retryT); S.status = 'loading'; redraw();
    Data.klines(tf, 300).then(function (a) {
      if (tok !== S.token) return;
      S.candles = a; S.status = 'ok'; S.following = true; redraw();
    }).catch(function () {
      if (tok !== S.token) return;
      S.status = 'fail'; redraw(); retryT = setTimeout(load, 5000);
    });
  }
  function poll() {
    if (S.status !== 'ok') return;
    var tf = S.tf, tok = S.token;
    Data.klines(tf, 2).then(function (a) {
      if (tf !== S.tf || tok !== S.token) return;
      var cs = S.candles;
      a.forEach(function (k) {
        var L = cs[cs.length - 1];
        if (L && k.t === L.t) cs[cs.length - 1] = k;
        else if (!L || k.t > L.t) { cs.push(k); if (cs.length > 500) { cs.shift(); if (!S.following) S.right--; } }
      });
      redraw();
    }).catch(function () {});
  }

  window.XChart = {
    init: function () {
      cv = document.getElementById('chartCanvas'); wrap = document.getElementById('chartWrap'); jump = document.getElementById('jumpBtn');
      ctx = cv.getContext('2d');
      bind();
      document.getElementById('tfbar').addEventListener('click', function (ev) {
        var b = ev.target.closest('button[data-tf]'); if (!b) return;
        S.tf = b.getAttribute('data-tf'); S.candles = [];
        [].forEach.call(this.querySelectorAll('button'), function (x) { x.classList.toggle('on', x === b); });
        load();
      });
      if (window.ResizeObserver) new ResizeObserver(resize).observe(wrap);
      window.addEventListener('resize', resize);
      window.addEventListener('orientationchange', function () { setTimeout(resize, 250); });
      resize(); load(); setInterval(poll, 5000);
    },
    addLayer: function (l) { S.layers.push(l); redraw(); },
    setPrice: function (p) { S.price = p; redraw(); },
    setLevels: function (l) { S.levels = l; redraw(); },
    setSignal: function (s) { S.signal = s; redraw(); },
    reset: function () { S.candles = []; S.levels = null; S.price = null; S.signal = null; S.cross = null; S.following = true; load(); },
    redraw: redraw, resize: resize,
    tf: function () { return S.tf; }
  };
})();
