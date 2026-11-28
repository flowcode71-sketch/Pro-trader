/* app.js - data helpers, tabs, header, banners, countdown, levels ladder */
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  window.APP = { levels: null, price: null };

  // ---------- assets and Binance data (futures first, spot fallback) ----------
  var ASSETS = {
    XAUUSD: { name: 'XAUUSD', fut: 'XAUUSDT', spot: 'PAXGUSDT', file: 'levels.json', etf: 'GLD' },
    BTCUSD: { name: 'BTCUSD', fut: 'BTCUSDT', spot: 'BTCUSDT', file: 'levels_btc.json', etf: 'IBIT' },
    NASDAQ: { name: 'NASDAQ', hl: 'xyz:XYZ100', file: 'levels_nasdaq.json', etf: 'QQQ',
              note: 'US 100 perpetual (XYZ100) from Hyperliquid, may differ from broker NAS100' }
  };
  var asset = 'XAUUSD';
  try { var sv = localStorage.getItem('xl_asset'); if (ASSETS[sv]) asset = sv; } catch (e) {}
  if (/btc/i.test(location.hash)) asset = 'BTCUSD'; else if (/nas/i.test(location.hash)) asset = 'NASDAQ';
  var pref = { XAUUSD: 0, BTCUSD: 0, NASDAQ: 0 };
  function getJson(u) {
    var ac = new AbortController(), tm = setTimeout(function () { ac.abort(); }, 8000);
    return fetch(u, { signal: ac.signal, cache: 'no-store' }).then(function (r) { clearTimeout(tm); if (!r.ok) throw new Error(r.status); return r.json(); })
      .catch(function (e) { clearTimeout(tm); throw e; });
  }
  function parse(k) { return { t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }; }
  // Nasdaq comes from the Hyperliquid public API (US 100 perpetual, xyz:XYZ100), not Binance
  var IVMS = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '1h': 36e5, '4h': 144e5, '1d': 864e5, '1w': 6048e5, '1M': 2678400000 };
  function hlKlines(coin, iv, limit) {
    var ms = IVMS[iv]; if (!ms) return Promise.reject(new Error('interval'));
    var now = Date.now(), ac = new AbortController(), tm = setTimeout(function () { ac.abort(); }, 8000);
    var body = JSON.stringify({ type: 'candleSnapshot', req: { coin: coin, interval: iv, startTime: now - (limit + 2) * ms, endTime: now } });
    return fetch('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, signal: ac.signal, cache: 'no-store' })
      .then(function (r) { clearTimeout(tm); if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (a) {
        if (!Array.isArray(a) || !a.length) throw new Error('empty');
        a = a.map(function (k) { return { t: +k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v }; }).sort(function (x, y) { return x.t - y.t; });
        Data.src = 'hyperliquid ' + coin; return a.slice(-limit);
      }).catch(function (e) { clearTimeout(tm); throw e; });
  }
  window.Data = {
    asset: asset, src: '',
    klines: function (iv, limit) {
      var as = Data.asset, A = ASSETS[as];
      if (A.hl) return hlKlines(A.hl, iv, limit);
      var SRC = [{ name: 'binance-futures ' + A.fut, url: 'https://fapi.binance.com/fapi/v1/klines?symbol=' + A.fut },
                 { name: 'binance-spot ' + A.spot, url: 'https://api.binance.com/api/v3/klines?symbol=' + A.spot }];
      var order = [pref[as], 1 - pref[as]];
      function attempt(i) {
        var s = SRC[order[i]];
        return getJson(s.url + '&interval=' + iv + '&limit=' + limit).then(function (a) {
          if (!Array.isArray(a) || !a.length) throw new Error('empty');
          pref[as] = order[i]; Data.src = s.name; return a.map(parse);
        });
      }
      return attempt(0).catch(function () { return attempt(1); });
    }
  };
  window.ASSETS = ASSETS;

  // ---------- tabs ----------
  var curTab = 'dashboard';
  function setHash() {
    var p = []; if (Data.asset === 'BTCUSD') p.push('btc'); else if (Data.asset === 'NASDAQ') p.push('nas'); if (curTab === 'chart') p.push('chart');
    if (history.replaceState) history.replaceState(null, '', p.length ? '#' + p.join('-') : location.pathname + location.search);
  }
  function showTab(name) {
    curTab = name;
    [].forEach.call(document.querySelectorAll('#tabs button'), function (b) { b.classList.toggle('on', b.getAttribute('data-tab') === name); });
    $('tab-dashboard').hidden = name !== 'dashboard';
    $('tab-chart').hidden = name !== 'chart';
    if (name === 'chart') { requestAnimationFrame(function () { XChart.resize(); }); }
  }
  function fromHash() { showTab(/chart/.test(location.hash) ? 'chart' : 'dashboard'); }

  // ---------- schedule (UTC math, device time zone does not matter) ----------
  function nextRun(now) {
    var d = new Date(now), t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 1, 0, 0);
    if (t <= now) t += 864e5;
    while ([0, 6].indexOf(new Date(t).getUTCDay()) >= 0) t += 864e5;
    return t;
  }
  function tickCountdown() {
    var now = Date.now(), t = nextRun(now), s = Math.max(0, Math.floor((t - now) / 1000));
    var d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    function p(n) { return (n < 10 ? '0' : '') + n; }
    $('cd').textContent = (d ? d + 'd ' : '') + p(h) + ':' + p(m) + ':' + p(x);
    $('cdAt').textContent = KT.d(t) + ', 04:00 EAT';
  }

  // ---------- banners ----------
  function renderBanners() {
    var L = APP.levels, h = '';
    if (!L) h += '<div class="banner err">Could not load the levels file. Retrying.</div>';
    else {
      if (L.sample) h += '<div class="banner warn">Sample data. Run the GitHub workflow once to replace it with real levels.</div>';
      var at = Date.parse(L.analyzed_at_utc), now = Date.now();
      if (isFinite(at)) {
        var dow = new Date(now).getUTCDay(), limit = (dow >= 2 && dow <= 5) ? 26 : 74, age = (now - at) / 3600000;
        if (age > limit) h += '<div class="banner warn">Levels are ' + Math.floor(age) + ' hours old. The latest analysis may have failed. Showing the last good levels.</div>';
      }
    }
    $('banners').innerHTML = h;
  }

  // ---------- levels ladder ----------
  function renderLadder() {
    var L = APP.levels, el = $('ladder'), pr = APP.price;
    if (!L) { el.innerHTML = '<div class="muted">Loading levels...</div>'; return; }
    var rows = [];
    function add(o, label, cls) { if (o && o.price) rows.push({ p: o.price, label: label, cls: cls, oi: o.open_interest }); }
    add(L.call_wall, 'Call wall', 'res'); add(L.put_wall, 'Put wall', 'sup');
    if (L.gamma_flip) rows.push({ p: L.gamma_flip, label: 'Gamma flip', cls: 'flip', oi: null });
    (L.resistances || []).forEach(function (r, i) { add(r, 'R' + (i + 1), 'res'); });
    (L.supports || []).forEach(function (r, i) { add(r, 'S' + (i + 1), 'sup'); });
    rows.sort(function (a, b) { return b.p - a.p; });
    var m = [];
    rows.forEach(function (r) {
      var l = m[m.length - 1];
      if (l && Math.abs(l.p - r.p) < 0.005) { l.label += ' + ' + r.label; if (l.oi == null) l.oi = r.oi; } else m.push(r);
    });
    var h = '', placed = !pr;
    function nowRow() { return '<div class="lrow now"><span class="a">Price now</span><span class="b">' + Fmt.p(pr) + '</span></div>'; }
    m.forEach(function (r) {
      if (!placed && pr > r.p) { h += nowRow(); placed = true; }
      var d = r.p - (pr || r.p), pc = pr ? d / pr * 100 : 0;
      h += '<div class="lrow ' + r.cls + '"><span class="a">' + r.label + '</span><span class="b">' + Fmt.p(r.p) + '</span><span class="c">' +
        (pr ? (d >= 0 ? '+' : '-') + '$' + Fmt.p(Math.abs(d)) + ' (' + (pc >= 0 ? '+' : '-') + Math.abs(pc).toFixed(2) + '%)' : '') +
        (r.oi != null ? '  Open interest ' + Number(r.oi).toLocaleString('en-US') : '') + '</span></div>';
    });
    if (!placed) h += nowRow();
    el.innerHTML = h;
  }

  function renderInfo() {
    var L = APP.levels; if (!L) return;
    var at = Date.parse(L.analyzed_at_utc);
    $('anTime').textContent = isFinite(at) ? KT.dt(at) + ' EAT' : '--';
    $('ratio').textContent = L.gld_ratio ? Number(L.gld_ratio).toFixed(4) : '--';
  }

  // ---------- levels.json (written by the workflow, never recalculated here) ----------
  function loadLevels() {
    var as = Data.asset;
    fetch(ASSETS[as].file + '?ts=' + Date.now(), { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (L) {
        if (as !== Data.asset) return;
        APP.levels = L; XChart.setLevels(L); Indicators.onLevels(); Alerts.onLevels();
        renderInfo(); renderLadder(); renderBanners();
      }).catch(function () { if (as !== Data.asset) return; renderBanners(); setTimeout(loadLevels, 15000); });
  }

  // ---------- live price every 5 seconds ----------
  var busy = false;
  function tick() {
    if (busy) return; busy = true;
    var as = Data.asset;
    Data.klines('1m', 2).then(function (cs) {
      if (as !== Data.asset) return;
      var pr = cs[cs.length - 1].c; APP.price = pr;
      $('price').textContent = Fmt.p(pr); $('dot').className = 'dot ok';
      $('upd').textContent = 'Updated ' + KT.hms(Date.now()) + ' EAT';
      XChart.setPrice(pr); renderLadder(); Alerts.onTick(cs, pr);
    }).catch(function () {
      if (as !== Data.asset) return;
      $('dot').className = 'dot bad'; $('upd').textContent = 'Connection lost, retrying';
    }).then(function () { busy = false; });
  }

  function applyAsset(a, init) {
    var A = ASSETS[a];
    Data.asset = a; APP.levels = null; APP.price = null;
    try { localStorage.setItem('xl_asset', a); } catch (e) {}
    [].forEach.call(document.querySelectorAll('#assets button'), function (b) { b.classList.toggle('on', b.getAttribute('data-a') === a); });
    $('ttl').textContent = A.name + ' Levels'; document.title = A.name + ' Levels';
    $('ratioLbl').textContent = A.etf + ' ratio'; $('assetNote').textContent = A.note || '';
    $('price').textContent = '--'; $('dot').className = 'dot'; $('upd').textContent = 'Connecting...';
    $('anTime').textContent = '--'; $('ratio').textContent = '--';
    if (!init) {
      busy = false; setHash();
      XChart.reset(); Indicators.reset(); Alerts.setAsset(a);
      renderLadder(); renderBanners(); loadLevels(); tick();
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    applyAsset(asset, true);
    $('assets').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-a]'); if (!b) return;
      var a = b.getAttribute('data-a'); if (a !== Data.asset) applyAsset(a, false);
    });
    $('tabs').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-tab]'); if (!b) return;
      var t = b.getAttribute('data-tab');
      showTab(t); setHash();
    });
    window.addEventListener('hashchange', fromHash);
    XChart.init(); Indicators.init(); Alerts.init();
    fromHash(); renderLadder(); tickCountdown();
    loadLevels(); tick();
    setInterval(tick, 5000); setInterval(tickCountdown, 1000);
    setInterval(renderBanners, 60000); setInterval(loadLevels, 10 * 60000);
  });
})();
