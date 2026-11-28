/* alerts.js - level-touch alarm, siren, BUY/SELL signal engine */
(function () {
  'use strict';
  var SK = 'xl_alert', LK = 'xl_log';
  function gk() { return Data.asset === 'XAUUSD' ? 'xl_signal' : 'xl_signal_' + Data.asset; }
  var DEF = { zone: 0.10, buf: 0.15, rr: 1.5, vol: 80, vib: true, notif: true, ntfy: '',
    pts: { cw: 1, pw: 1, flip: 1, r1: 1, r2: 1, r3: 1, s1: 1, s2: 1, s3: 1, k1: 0, k2: 0, k3: 0, k4: 0, peak: 0, ivUp: 0, ivDn: 0 } };
  var PLIST = [['cw', 'Call wall'], ['pw', 'Put wall'], ['flip', 'Gamma flip'], ['r1', 'R1'], ['r2', 'R2'], ['r3', 'R3'], ['s1', 'S1'], ['s2', 'S2'], ['s3', 'S3'],
    ['k1', 'Key level 1'], ['k2', 'Key level 2'], ['k3', 'Key level 3'], ['k4', 'Key level 4'], ['peak', 'Peak GEX'], ['ivUp', 'IV wall above'], ['ivDn', 'IV wall below']];
  var cfg = JSON.parse(JSON.stringify(DEF));
  var armed = false, ringing = false, snoozeUntil = 0, cool = {}, lastCheck = null, first = true, pending = [], msgs = [];
  var active = null, lastSig = null, reason = '', log = [];
  var ac = null, osc = null, sirenT = null, vibT = null, titleT = null, wl = null, origTitle = document.title;
  function $(id) { return document.getElementById(id); }
  function A() { return window.APP; }

  function loadAll() {
    try { var s = JSON.parse(localStorage.getItem(SK) || 'null'); if (s) { cfg = Object.assign({}, DEF, s); cfg.pts = Object.assign({}, DEF.pts, s.pts || {}); } } catch (e) {}
    try { log = JSON.parse(localStorage.getItem(LK) || '[]') || []; } catch (e) { log = []; }
    active = null; lastSig = null; reason = '';
    try { var g = JSON.parse(localStorage.getItem(gk()) || 'null'); if (g) { active = g.active || null; lastSig = g.last || null; reason = g.reason || ''; } } catch (e) {}
  }
  function saveCfg() { try { localStorage.setItem(SK, JSON.stringify(cfg)); } catch (e) {} }
  function saveLog() { try { localStorage.setItem(LK, JSON.stringify(log)); } catch (e) {} }
  function saveSig() { try { localStorage.setItem(gk(), JSON.stringify({ active: active, last: lastSig, reason: reason })); } catch (e) {} }

  function logEvent(msg) { log.unshift({ t: Date.now(), msg: msg }); log = log.slice(0, 50); saveLog(); renderLog(); }
  function renderLog() {
    var el = $('alertLog'); if (!el) return;
    el.innerHTML = log.length ? log.map(function (x) { return '<div><span class="muted">' + KT.dt(x.t) + '</span> ' + x.msg + '</div>'; }).join('') : '<div class="muted">No events yet.</div>';
  }

  // ---------- points of interest ----------
  function points() {
    var l = A().levels, o = [];
    function push(id, label, price, kind) { if (isFinite(price) && price) o.push({ id: id, label: label, price: price, kind: kind }); }
    if (l) {
      push('cw', 'Call wall', l.call_wall && l.call_wall.price, 'res');
      push('pw', 'Put wall', l.put_wall && l.put_wall.price, 'sup');
      push('flip', 'Gamma flip', l.gamma_flip, 'flip');
      (l.resistances || []).forEach(function (r, i) { push('r' + (i + 1), 'R' + (i + 1), r.price, 'res'); });
      (l.supports || []).forEach(function (r, i) { push('s' + (i + 1), 'S' + (i + 1), r.price, 'sup'); });
    }
    var ip = window.Indicators ? Indicators.points() : { keys: [] };
    (ip.keys || []).forEach(function (k, i) { push('k' + (i + 1), k.label, k.price, 'other'); });
    if (ip.peak) push('peak', 'Peak GEX', ip.peak.price, 'other');
    if (ip.ivUp) push('ivUp', 'IV wall above', ip.ivUp.price, 'other');
    if (ip.ivDn) push('ivDn', 'IV wall below', ip.ivDn.price, 'other');
    return o;
  }

  // ---------- alarm: siren, vibration, notification, banner ----------
  function ensureAudio() {
    if (!ac) { var AC = window.AudioContext || window.webkitAudioContext; if (AC) { try { ac = new AC(); ac.onstatechange = renderStatus; } catch (e) {} } }
    if (ac && ac.state === 'suspended') ac.resume().then(renderStatus).catch(function () {});
    return ac;
  }
  function startSiren() {
    ensureAudio();
    if (ac && ac.state === 'running') {
      osc = ac.createOscillator(); var g = ac.createGain(); osc.type = 'square'; g.gain.value = Math.max(0.02, cfg.vol / 100 * 0.6);
      osc.frequency.value = 900; osc.connect(g); g.connect(ac.destination); osc.start();
      var hi = true; sirenT = setInterval(function () { hi = !hi; try { osc.frequency.setValueAtTime(hi ? 900 : 640, ac.currentTime); } catch (e) {} }, 450);
    }
    if (cfg.vib && navigator.vibrate) { var v = function () { try { navigator.vibrate([500, 200, 500]); } catch (e) {} }; v(); vibT = setInterval(v, 1500); }
    var on = false; titleT = setInterval(function () { on = !on; document.title = on ? 'ALERT - XAUUSD' : origTitle; }, 700);
  }
  function stopRing() {
    ringing = false; msgs = [];
    if (osc) { try { osc.stop(); } catch (e) {} osc = null; }
    clearInterval(sirenT); clearInterval(vibT); clearInterval(titleT);
    if (navigator.vibrate) try { navigator.vibrate(0); } catch (e) {}
    document.title = origTitle; $('alarmBanner').hidden = true;
  }
  function ring(msg, force) {
    if (!force && (!armed || Date.now() < snoozeUntil)) return;
    msgs.push(msg); $('alarmMsg').textContent = msgs.slice(-3).join(' | '); $('alarmBanner').hidden = false;
    if (!ringing) { ringing = true; startSiren(); }
    if (cfg.notif && window.Notification && Notification.permission === 'granted') { try { new Notification('XAUUSD alert', { body: msg, requireInteraction: true }); } catch (e) {} }
  }
  function ntfy(msg) {
    var t = (cfg.ntfy || '').trim(); if (!t) return;
    try { fetch('https://ntfy.sh/' + encodeURIComponent(t), { method: 'POST', body: msg }).catch(function () {}); } catch (e) {}
  }
  function lock() { try { if (navigator.wakeLock && armed) navigator.wakeLock.request('screen').then(function (s) { wl = s; }).catch(function () {}); } catch (e) {} }
  function renderStatus() {
    var el = $('alStatus'); if (!el) return;
    var blocked = armed && (!ac || ac.state !== 'running');
    el.textContent = !armed ? 'Not armed' : blocked ? 'Armed but sound blocked' : 'Armed';
    el.className = 'status ' + (!armed ? '' : blocked ? 'blk' : 'ok');
    $('alArm').textContent = armed ? 'Disarm alarms' : 'Arm alarms';
    $('alArm').className = 'btn ' + (armed ? '' : 'pri');
  }
  function arm() {
    if (armed) { armed = false; stopRing(); try { if (wl) wl.release(); } catch (e) {} wl = null; renderStatus(); return; }
    armed = true; ensureAudio(); lock();
    if (window.Notification && Notification.permission === 'default') { try { Notification.requestPermission(); } catch (e) {} }
    renderStatus();
  }

  // ---------- touch detection ----------
  function inZone(p, price) { var z = cfg.zone / 100; return price >= p * (1 - z) && price <= p * (1 + z); }
  function onTick(cs, price) {
    var now = Date.now(); A().price = price;
    if (!A().levels || !cs || !cs.length) { renderSignal(); return; }
    var pts = points();
    if (first) {
      pts.forEach(function (p) { if (inZone(p.price, price)) cool[p.id] = 1; });
      first = false; lastCheck = now;
    } else {
      pts.forEach(function (p) {
        var dist = Math.abs(price - p.price) / p.price * 100;
        if (cool[p.id] && dist >= 0.30) delete cool[p.id];
        if (cool[p.id] || !cfg.pts[p.id]) return;
        var z = cfg.zone / 100, lo = p.price * (1 - z), hi = p.price * (1 + z);
        var hit = cs.some(function (c) { return c.t + 60000 > lastCheck && c.l <= hi && c.h >= lo; });
        if (hit) touch(p, price, now);
      });
      lastCheck = now;
    }
    manageActive(cs, now);
    evalPending(now);
    renderSignal();
  }
  function touch(p, price, now) {
    cool[p.id] = 1;
    var msg = Data.asset + ' ' + p.label + ' touched at ' + Fmt.p(p.price) + ' (price ' + Fmt.p(price) + ')';
    logEvent(msg); ring(msg); ntfy(msg);
    if (p.kind === 'res' || p.kind === 'sup' || p.kind === 'flip') pending.push({ p: p, t: now });
  }

  // ---------- signal ----------
  function mainLevels(L) {
    var o = [];
    if (L.call_wall) o.push(L.call_wall.price); if (L.put_wall) o.push(L.put_wall.price); if (L.gamma_flip) o.push(L.gamma_flip);
    (L.resistances || []).forEach(function (r) { o.push(r.price); }); (L.supports || []).forEach(function (r) { o.push(r.price); });
    return o;
  }
  function setReason(t) { reason = t; saveSig(); }
  function evalPending(now) {
    if (!pending.length) return;
    var as = Data.asset;
    Data.klines('5m', 6).then(function (cs) {
      if (as !== Data.asset) return;
      var closed = cs.filter(function (c) { return c.t + 300000 <= now; });
      pending = pending.filter(function (pd) {
        if (now - pd.t > 1200000) return false;
        var c = null;
        for (var i = 0; i < closed.length; i++) if (closed[i].t + 300000 > pd.t) { c = closed[i]; break; }
        if (!c) return true;
        decide(pd, c); return false;
      });
    }).catch(function () {});
  }
  function decide(pd, c) {
    var L = A().levels; if (!L || active) return;
    var p = pd.p.price, kind = pd.p.kind, z = cfg.zone / 100, flip = L.gamma_flip, em = L.expected_move_1sd || p * 0.004;
    var zlo = p * (1 - z), zhi = p * (1 + z), rng = c.h - c.l, dir = null;
    var meanRev = flip ? c.c > flip : true;
    if (kind === 'flip') {
      if (c.c > p * (1 + 2 * z)) dir = 'BUY'; else if (c.c < p * (1 - 2 * z)) dir = 'SELL';
      else { setReason('Inside gamma flip zone, watch reaction'); return; }
    } else if (meanRev) {
      if (kind === 'sup' && rng > 0 && c.l <= zhi && c.c > zhi && (Math.min(c.o, c.c) - c.l) / rng >= 0.4) dir = 'BUY';
      if (kind === 'res' && rng > 0 && c.h >= zlo && c.c < zlo && (c.h - Math.max(c.o, c.c)) / rng >= 0.4) dir = 'SELL';
    } else {
      if (kind === 'sup' && c.c < zlo) dir = 'SELL';
      if (kind === 'res' && c.c > zhi) dir = 'BUY';
    }
    if (!dir) { setReason('No confirmation candle at ' + pd.p.label); return; }
    var entry = c.c, sl, tp1, tp2, lv = mainLevels(L), buf = cfg.buf / 100;
    if (dir === 'BUY') {
      sl = Math.min(p * (1 - buf), entry - 0.25 * em);
      var up = lv.filter(function (x) { return x > entry * 1.0005; }).sort(function (a, b) { return a - b; });
      tp1 = up[0] || entry + em; tp2 = up[1] || tp1 + em;
    } else {
      sl = Math.max(p * (1 + buf), entry + 0.25 * em);
      var dn = lv.filter(function (x) { return x < entry * 0.9995; }).sort(function (a, b) { return b - a; });
      tp1 = dn[0] || entry - em; tp2 = dn[1] || tp1 - em;
    }
    var rr = Math.abs(tp1 - entry) / Math.abs(entry - sl);
    if (rr < cfg.rr) { setReason('Risk to reward too low'); return; }
    active = { dir: dir, entry: entry, sl: sl, tp1: tp1, tp2: tp2, rr: rr, trigger: pd.p.label + ' ' + Fmt.p(p), t: c.t + 300000,
      regime: meanRev ? 'Mean-reverting, fade the levels' : 'Volatile, favor breakouts' };
    reason = ''; saveSig(); XChart.setSignal(active);
    var msg = Data.asset + ' ' + dir + ' signal at ' + Fmt.p(entry) + ' SL ' + Fmt.p(sl) + ' TP1 ' + Fmt.p(tp1) + ' (' + active.trigger + ')';
    logEvent(msg); ring(msg); ntfy(msg);
  }
  function manageActive(cs, now) {
    if (!active) return;
    var a = active, res = null;
    cs.slice().sort(function (x, y) { return x.t - y.t; }).forEach(function (c) {
      if (res || c.t < a.t) return;
      if (a.dir === 'BUY') { if (c.l <= a.sl) res = 'Stop loss hit'; else if (c.h >= a.tp1) res = 'TP1 hit'; }
      else { if (c.h >= a.sl) res = 'Stop loss hit'; else if (c.l <= a.tp1) res = 'TP1 hit'; }
    });
    if (!res && now - a.t > 4 * 3600000) res = 'Closed after 4 hours';
    if (res) {
      lastSig = { dir: a.dir, entry: a.entry, result: res, closedAt: now }; active = null; saveSig();
      XChart.setSignal(null); logEvent(Data.asset + ' ' + a.dir + ' signal closed: ' + res);
    }
  }
  function catchUp() {
    if (!active) return;
    var mins = Math.min(1000, Math.ceil((Date.now() - active.t) / 60000) + 3);
    var as = Data.asset;
    Data.klines('1m', Math.max(2, mins)).then(function (cs) { if (as !== Data.asset) return; manageActive(cs, Date.now()); renderSignal(); }).catch(function () {});
  }
  function renderSignal() {
    var el = $('signalCard'); if (!el) return;
    var L = A().levels, pr = A().price, a = active;
    var regime = a ? a.regime : (L && L.gamma_flip && pr ? (pr > L.gamma_flip ? 'Mean-reverting, fade the levels' : 'Volatile, favor breakouts') : '--');
    var h = '<div class="sig-head"><span class="badge ' + (a ? a.dir : 'WAIT') + '">' + (a ? a.dir : 'WAIT') + '</span><span class="muted">Regime: ' + regime + '</span></div>';
    if (a) {
      h += '<div class="sig-grid"><div><b>Entry</b>' + Fmt.p(a.entry) + '</div><div><b>Stop loss</b><span class="dn">' + Fmt.p(a.sl) + '</span></div>' +
        '<div><b>TP1</b><span class="up">' + Fmt.p(a.tp1) + '</span></div><div><b>TP2</b><span class="up">' + Fmt.p(a.tp2) + '</span></div>' +
        '<div><b>Risk to reward</b>' + a.rr.toFixed(2) + '</div><div><b>Trigger level</b>' + a.trigger + '</div>' +
        '<div><b>Fired</b>' + KT.dt(a.t) + ' EAT</div></div>';
    } else {
      h += '<div>' + (reason || 'Waiting for a level touch and a closed 5-minute confirmation candle.') + '</div>';
      if (lastSig) h += '<div class="muted sm" style="margin-top:6px">Last: ' + lastSig.dir + ' at ' + Fmt.p(lastSig.entry) + ' - ' + lastSig.result + ' (' + KT.dt(lastSig.closedAt) + ' EAT)</div>';
    }
    el.innerHTML = h;
  }

  // ---------- settings UI ----------
  function buildUi() {
    var h = '<h2>Alarms</h2><div class="ctl"><button id="alArm" class="btn pri">Arm alarms</button><button id="alTest" class="btn">Test alarm</button><span id="alStatus" class="status">Not armed</span></div>' +
      '<div class="muted sm" style="margin-bottom:6px">Alarms only ring while this page is open and the screen is on. Keep the tab open.</div>' +
      '<details><summary>Alert settings</summary><div class="grid2">';
    PLIST.forEach(function (x) { h += '<label class="chk"><input type="checkbox" data-p="' + x[0] + '"' + (cfg.pts[x[0]] ? ' checked' : '') + '> ' + x[1] + '</label>'; });
    h += '</div>';
    [['zone', 'Zone band (%)', 0.01, 2, 0.01], ['buf', 'Stop buffer (%)', 0.01, 2, 0.01], ['rr', 'Minimum risk to reward', 0.5, 10, 0.1], ['vol', 'Volume (1-100)', 1, 100, 1]].forEach(function (f) {
      h += '<label class="fld">' + f[1] + '<input type="number" inputmode="decimal" data-k="' + f[0] + '" min="' + f[2] + '" max="' + f[3] + '" step="' + f[4] + '" value="' + cfg[f[0]] + '"></label>';
    });
    h += '<label class="chk"><input type="checkbox" data-k="vib"' + (cfg.vib ? ' checked' : '') + '> Vibration</label>' +
      '<label class="chk"><input type="checkbox" data-k="notif"' + (cfg.notif ? ' checked' : '') + '> Browser notifications</label>' +
      '<label class="fld">ntfy.sh topic (optional, free push alerts)<input type="text" data-k="ntfy" value="' + cfg.ntfy.replace(/"/g, '') + '" placeholder="my-gold-alerts" autocapitalize="off" autocomplete="off"></label></details>';
    $('alertBox').innerHTML = h;
    $('alArm').addEventListener('click', arm);
    $('alTest').addEventListener('click', function () { ensureAudio(); ring('Test alarm', true); });
    $('alertBox').addEventListener('change', function (ev) {
      var el = ev.target, p = el.getAttribute('data-p'), k = el.getAttribute('data-k');
      if (p) cfg.pts[p] = el.checked ? 1 : 0;
      else if (k) {
        if (el.type === 'checkbox') { cfg[k] = el.checked; if (k === 'notif' && el.checked && window.Notification && Notification.permission === 'default') try { Notification.requestPermission(); } catch (e) {} }
        else if (el.type === 'number') { var v = parseFloat(el.value); if (isFinite(v)) cfg[k] = Math.max(+el.min, Math.min(+el.max, v)); el.value = cfg[k]; }
        else cfg[k] = el.value;
      }
      saveCfg();
    });
    $('alarmDismiss').addEventListener('click', function () { stopRing(); });
    $('alarmSnooze').addEventListener('click', function () { stopRing(); snoozeUntil = Date.now() + 15 * 60000; logEvent('Alarm snoozed for 15 minutes'); });
    $('logClear').addEventListener('click', function () { log = []; saveLog(); renderLog(); });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { lock(); ensureAudio(); renderStatus(); } });
    document.addEventListener('pointerdown', function () { if (armed) ensureAudio(); });
  }

  window.Alerts = {
    init: function () { origTitle = document.title; loadAll(); buildUi(); renderLog(); renderSignal(); renderStatus(); if (active) XChart.setSignal(active); catchUp(); setInterval(renderStatus, 2000); },
    // switch asset: reset touch state and load that asset's saved signal
    setAsset: function () {
      cool = {}; pending = []; first = true; lastCheck = null; origTitle = document.title;
      loadAll(); XChart.setSignal(active); renderSignal(); catchUp();
    },
    onTick: onTick,
    onLevels: function () { renderSignal(); }
  };
})();
