/* indicators.js - five chart indicators built on XChart.addLayer */
(function () {
  'use strict';
  var KEY = 'xl_ind', PURPLE = '#9b7bd6';
  var DEF = {
    gamma: { on: true, expiry: 'front', iv: true },
    gex: { on: false, nf: 10, nn: 5, all: false },
    key: { on: true, max: 8, dist: 3, merge: 0.10, need: 1, s_dealer: true, s_profile: true, s_prior: true, s_em: true },
    ladder: { on: false },
    heat: { on: false, intensity: 60, expiry: 'all' }
  };
  var NAMES = { gamma: 'Gamma levels', gex: 'GEX 1-10', key: 'Key levels', ladder: 'Options ladder', heat: 'GEX heatmap' };
  var ORDER = ['gamma', 'gex', 'key', 'ladder', 'heat'];
  var FIELDS = {
    gamma: [{ k: 'expiry', l: 'Expiry', t: 'sel', o: [['front', 'Front expiry'], ['all', 'All expiries']] }, { k: 'iv', l: 'Show IV walls', t: 'bool' }],
    gex: [{ k: 'nf', l: 'Front strikes (1-10)', t: 'num', min: 1, max: 10, step: 1 }, { k: 'nn', l: 'Next expiry strikes (0-10)', t: 'num', min: 0, max: 10, step: 1 }, { k: 'all', l: 'Use all expiries', t: 'bool' }],
    key: [{ k: 'max', l: 'Levels shown (1-8)', t: 'num', min: 1, max: 8, step: 1 }, { k: 'dist', l: 'Max distance from price (%)', t: 'num', min: 0.2, max: 10, step: 0.1 },
          { k: 'merge', l: 'Merge distance (%)', t: 'num', min: 0.01, max: 1, step: 0.01 }, { k: 'need', l: 'Sources needed (1-4)', t: 'num', min: 1, max: 4, step: 1 },
          { k: 's_dealer', l: 'Source: dealer positioning', t: 'bool' }, { k: 's_profile', l: 'Source: market profile', t: 'bool' },
          { k: 's_prior', l: 'Source: prior highs/lows, Monday open', t: 'bool' }, { k: 's_em', l: 'Source: expected move', t: 'bool' }],
    ladder: [],
    heat: [{ k: 'intensity', l: 'Intensity (10-100)', t: 'num', min: 10, max: 100, step: 5 }, { k: 'expiry', l: 'Expiry', t: 'sel', o: [['front', 'Front expiry'], ['next', 'Next expiry'], ['all', 'All expiries']] }]
  };
  var cfg = clone(DEF);
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function load() {
    try {
      var s = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (s) ORDER.forEach(function (k) { cfg[k] = Object.assign({}, DEF[k], s[k] || {}); });
    } catch (e) {}
  }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) {} }
  function L() { return window.APP && window.APP.levels; }
  function hasGex() { var l = L(); return !!(l && Array.isArray(l.gex_strikes) && l.gex_strikes.length); }
  function pick(o, k) { return o && o[k] && isFinite(o[k].price) ? o[k] : null; }

  // ---------- market profile and prior levels (refresh every 15 minutes) ----------
  var prof = [], prior = [], ver = 0;
  function profile(cs) {
    var lo = 1e18, hi = 0, tot = 0, i;
    cs.forEach(function (c) { if (c.l < lo) lo = c.l; if (c.h > hi) hi = c.h; });
    var nb = 80, bs = (hi - lo) / nb; if (!(bs > 0)) return null;
    var v = []; for (i = 0; i < nb; i++) v.push(0);
    cs.forEach(function (c) {
      var a = Math.min(nb - 1, Math.floor((c.l - lo) / bs)), b = Math.min(nb - 1, Math.floor((c.h - lo) / bs)), n = b - a + 1;
      for (var j = a; j <= b; j++) v[j] += c.v / n;
      tot += c.v;
    });
    var pi = 0; for (i = 1; i < nb; i++) if (v[i] > v[pi]) pi = i;
    var a2 = pi, b2 = pi, acc = v[pi];
    while (acc < 0.7 * tot && (a2 > 0 || b2 < nb - 1)) {
      var up = b2 < nb - 1 ? v[b2 + 1] : -1, dn = a2 > 0 ? v[a2 - 1] : -1;
      if (up >= dn) { b2++; acc += v[b2]; } else { a2--; acc += v[a2]; }
    }
    var mean = tot / nb, lv = [];
    for (i = 1; i < nb - 1; i++) if (v[i] > 0 && v[i] < v[i - 1] && v[i] < v[i + 1] && v[i] < 0.45 * mean) lv.push({ p: lo + (i + 0.5) * bs, v: v[i] });
    lv.sort(function (a, b) { return a.v - b.v; });
    return { poc: lo + (pi + 0.5) * bs, vah: lo + (b2 + 1) * bs, val: lo + a2 * bs, lvn: lv.slice(0, 3).map(function (x) { return x.p; }) };
  }
  function nakedPoc(cs, price) {
    var days = {}, keys = [], res = null;
    cs.forEach(function (c) { var d = Math.floor(c.t / 864e5); if (!days[d]) { days[d] = []; keys.push(d); } days[d].push(c); });
    for (var q = 0; q < keys.length - 1; q++) {
      var pr = profile(days[keys[q]]); if (!pr) continue;
      var touched = false;
      for (var r = q + 1; r < keys.length && !touched; r++) days[keys[r]].forEach(function (c) { if (c.l <= pr.poc && c.h >= pr.poc) touched = true; });
      if (!touched && (res === null || Math.abs(pr.poc - price) < Math.abs(res - price))) res = pr.poc;
    }
    return res;
  }
  function refreshMarket() {
    var as = Data.asset;
    Data.klines('15m', 480).then(function (cs) {
      if (as !== Data.asset) return;
      var p = profile(cs); if (!p) return;
      var it = [{ p: p.poc, tag: 'POC', src: 'profile' }, { p: p.vah, tag: 'VAH', src: 'profile' }, { p: p.val, tag: 'VAL', src: 'profile' }];
      p.lvn.forEach(function (x) { it.push({ p: x, tag: 'LVN', src: 'profile' }); });
      var np = nakedPoc(cs, cs[cs.length - 1].c); if (np) it.push({ p: np, tag: 'nPOC', src: 'profile' });
      prof = it; ver++; XChart.redraw();
    }).catch(function () {});
    Promise.all([Data.klines('1d', 12), Data.klines('1w', 3), Data.klines('1M', 3)]).then(function (r) {
      if (as !== Data.asset) return;
      var d = r[0], w = r[1], m = r[2], it = [];
      function hl(c, a, b) { if (c) { it.push({ p: c.h, tag: a, src: 'prior' }); it.push({ p: c.l, tag: b, src: 'prior' }); } }
      hl(d[d.length - 2], 'PDH', 'PDL'); hl(w[w.length - 2], 'PWH', 'PWL'); hl(m[m.length - 2], 'PMH', 'PML');
      for (var i = d.length - 1; i >= 0; i--) if (new Date(d[i].t).getUTCDay() === 1) { it.push({ p: d[i].o, tag: 'MON', src: 'prior' }); break; }
      prior = it; ver++; XChart.redraw();
    }).catch(function () {});
  }

  // ---------- key levels ----------
  function dealerItems() {
    var l = L(), o = [], k = cfg.gamma.expiry === 'all' ? 'all' : 'front'; if (!l) return o;
    if (l.call_wall) o.push({ p: l.call_wall.price, tag: 'CW', src: 'dealer', g: Math.abs(l.call_wall.gex || 0) });
    if (l.put_wall) o.push({ p: l.put_wall.price, tag: 'PW', src: 'dealer', g: Math.abs(l.put_wall.gex || 0) });
    if (l.gamma_flip) o.push({ p: l.gamma_flip, tag: 'FLIP', src: 'dealer', g: 0 });
    var pk = pick(l.peak_gex, k); if (pk) o.push({ p: pk.price, tag: 'PEAK', src: 'dealer', g: Math.abs(pk.net_gex || 0) });
    var a = pick(l.iv_wall_above, k), b = pick(l.iv_wall_below, k);
    if (a) o.push({ p: a.price, tag: 'IV+', src: 'dealer', g: 0 });
    if (b) o.push({ p: b.price, tag: 'IV-', src: 'dealer', g: 0 });
    return o;
  }
  function emItems() {
    var l = L(), sp = l && (l.spot_at_analysis || l.xauusd_spot_at_analysis); if (!sp || !l.expected_move_1sd) return [];
    return [{ p: sp + l.expected_move_1sd, tag: 'EM+', src: 'em' }, { p: sp - l.expected_move_1sd, tag: 'EM-', src: 'em' }];
  }
  var memo = { k: '', v: [] };
  function keyLevels() {
    var pr = window.APP && window.APP.price; if (!pr) return [];
    var mk = [Math.round(pr), ver, JSON.stringify(cfg.key), cfg.gamma.expiry, L() ? L().analyzed_at_utc : ''].join('|');
    if (memo.k === mk) return memo.v;
    var k = cfg.key, items = [];
    if (k.s_dealer) items = items.concat(dealerItems());
    if (k.s_profile) items = items.concat(prof);
    if (k.s_prior) items = items.concat(prior);
    if (k.s_em) items = items.concat(emItems());
    items.sort(function (a, b) { return a.p - b.p; });
    var cl = [];
    items.forEach(function (it) {
      var c = cl[cl.length - 1];
      if (c && (it.p - c.last) / pr * 100 <= k.merge) { c.items.push(it); c.last = it.p; } else cl.push({ items: [it], last: it.p });
    });
    cl = cl.map(function (c) {
      var ps = c.items.map(function (i) { return i.p; }), srcs = {}, tags = [], g = 0;
      c.items.forEach(function (i) { srcs[i.src] = 1; if (tags.indexOf(i.tag) < 0) tags.push(i.tag); g = Math.max(g, i.g || 0); });
      return { price: ps.reduce(function (a, b) { return a + b; }, 0) / ps.length, lo: Math.min.apply(null, ps), hi: Math.max.apply(null, ps), tags: tags, n: Object.keys(srcs).length, g: g };
    }).filter(function (c) { return Math.abs(c.price - pr) / pr * 100 <= k.dist && c.n >= k.need; });
    cl.sort(function (a, b) { return b.n - a.n || b.g - a.g || Math.abs(a.price - pr) - Math.abs(b.price - pr); });
    memo = { k: mk, v: cl.slice(0, k.max) };
    return memo.v;
  }

  // ---------- layers ----------
  function addLayers() {
    XChart.addLayer({ // 1. gamma levels
      enabled: function () { return cfg.gamma.on; },
      lines: function () {
        var l = L(), o = []; if (!l) return o;
        var k = cfg.gamma.expiry === 'all' ? 'all' : 'front', pk = pick(l.peak_gex, k);
        if (pk) o.push({ price: pk.price, label: 'Peak GEX', color: '#ff9f43', width: 1.5, tag: true });
        if (cfg.gamma.iv) {
          var a = pick(l.iv_wall_above, k), b = pick(l.iv_wall_below, k);
          if (a) o.push({ price: a.price, label: 'IV wall above', color: '#e57373', dash: [3, 4], width: 1.5, tag: true });
          if (b) o.push({ price: b.price, label: 'IV wall below', color: '#80cbc4', dash: [3, 4], width: 1.5, tag: true });
        }
        return o;
      }
    });
    XChart.addLayer({ // 2. GEX 1-10
      enabled: function () { return cfg.gex.on; },
      lines: function () {
        var l = L(), o = []; if (!l) return o;
        function add(arr, n, name, dash) {
          (arr || []).slice(0, n).forEach(function (r) {
            o.push({ price: r.price, label: name + ' #' + r.rank + ' ' + Fmt.usd(r.net_gex), color: r.net_gex >= 0 ? '#26a69a' : '#ef5350', dash: dash, width: 1.5 });
          });
        }
        if (cfg.gex.all) add(l.top_all, cfg.gex.nf, 'ALL', null);
        else { add(l.top_front, cfg.gex.nf, 'FRONT', null); add(l.top_next, cfg.gex.nn, 'NEXT', [6, 4]); }
        return o;
      }
    });
    XChart.addLayer({ // 3. key levels
      enabled: function () { return cfg.key.on; },
      lines: function () {
        return keyLevels().map(function (c, i) {
          var half = c.price * 0.0005;
          return { price: c.price, label: '#' + (i + 1) + ' ' + c.tags.join('+'), color: PURPLE, width: 1.5, tag: true, zone: { lo: Math.min(c.lo, c.price - half), hi: Math.max(c.hi, c.price + half) } };
        });
      }
    });
    XChart.addLayer({ // 4. options ladder (side panel)
      enabled: function () { return cfg.ladder.on && hasGex(); },
      panelWidth: function (w) { return w < 700 ? 150 : 200; },
      draw: function (c, e, stage) { if (stage === 'panel') drawLadder(c, e); }
    });
    XChart.addLayer({ // 5. GEX heatmap (behind candles)
      enabled: function () { return cfg.heat.on && hasGex(); },
      draw: function (c, e, stage) { if (stage === 'back') drawHeat(c, e); }
    });
    XChart.addLayer({ // quiet note when GEX fields are missing
      enabled: function () { return !hasGex() && (cfg.gamma.on || cfg.gex.on || cfg.ladder.on || cfg.heat.on); },
      draw: function (c, e, stage) {
        if (stage !== 'front') return;
        c.font = '12px system-ui,sans-serif'; c.fillStyle = '#8b949e'; c.textAlign = 'left'; c.textBaseline = 'bottom';
        c.fillText('No GEX data yet, run the workflow', 8, e.plot.h - 8);
      }
    });
  }

  function rowH(e, s, i) {
    var a = s[i + 1] ? Math.abs(e.yOf(s[i + 1].strike) - e.yOf(s[i].strike)) : 99, b = s[i - 1] ? Math.abs(e.yOf(s[i].strike) - e.yOf(s[i - 1].strike)) : 99;
    return Math.max(12, Math.min(20, Math.min(a, b) - 1));
  }
  function drawLadder(c, e) {
    var l = L(), P = e.panel, s = l.gex_strikes.slice().sort(function (a, b) { return a.strike - b.strike; }), i;
    c.fillStyle = '#10151b'; c.fillRect(P.x, 0, P.w, P.h);
    var mx = 1, mc = 1, near = null, flipS = null;
    s.forEach(function (r) {
      mx = Math.max(mx, Math.abs(r.net_gex)); if (r.change_1d != null) mc = Math.max(mc, Math.abs(r.change_1d));
      if (e.price && (!near || Math.abs(r.strike - e.price) < Math.abs(near.strike - e.price))) near = r;
      if (l.gamma_flip && (!flipS || Math.abs(r.strike - l.gamma_flip) < Math.abs(flipS.strike - l.gamma_flip))) flipS = r;
    });
    var w1 = P.w * 0.39, w2 = P.w * 0.33, w3 = P.w - w1 - w2;
    c.font = '11px system-ui,sans-serif'; c.textBaseline = 'middle';
    function cell(x, y, w, h, val, mxv, txt) {
      if (val != null) { c.fillStyle = val >= 0 ? 'rgba(38,166,154,' + (0.1 + 0.55 * Math.abs(val) / mxv) + ')' : 'rgba(239,83,80,' + (0.1 + 0.55 * Math.abs(val) / mxv) + ')'; c.fillRect(x, y, w - 1, h); }
      c.fillStyle = '#e6edf3'; c.textAlign = 'right'; c.fillText(txt, x + w - 4, y + h / 2 + 0.5);
    }
    s.forEach(function (r, k) {
      var y = e.yOf(r.strike), h = rowH(e, s, k); if (y < 22 || y > P.h) return;
      var top = y - h / 2;
      c.fillStyle = '#1b222b'; c.fillRect(P.x, top, w1 - 1, h);
      c.fillStyle = '#c9d1d9'; c.textAlign = 'right'; c.fillText(String(Math.round(r.strike)), P.x + w1 - 4, y + 0.5);
      cell(P.x + w1, top, w2, h, r.net_gex, mx, Fmt.m(r.net_gex));
      cell(P.x + w1 + w2, top, w3, h, r.change_1d, mc, r.change_1d == null ? '-' : Fmt.m(r.change_1d));
      if (r === near) { c.strokeStyle = '#ffffff'; c.lineWidth = 1.5; c.strokeRect(P.x + 0.75, top + 0.75, P.w - 1.5, h - 1.5); }
      if (r === flipS) { c.fillStyle = '#f5b942'; c.fillRect(P.x + 1, top + 1, 28, 11); c.fillStyle = '#2a1d00'; c.font = 'bold 10px system-ui,sans-serif'; c.textAlign = 'left'; c.fillText('FLIP', P.x + 4, top + 6.5); c.font = '11px system-ui,sans-serif'; }
    });
    c.fillStyle = '#10151b'; c.fillRect(P.x, 0, P.w, 20);
    c.fillStyle = '#8b949e'; c.textAlign = 'right'; c.fillText('Strike', P.x + w1 - 4, 10); c.fillText('GEX', P.x + w1 + w2 - 4, 10); c.fillText('Chg 1d', P.x + P.w - 4, 10);
  }
  function drawHeat(c, e) {
    var l = L(), s = l.gex_strikes.slice().sort(function (a, b) { return a.strike - b.strike; }), f = cfg.heat.expiry === 'front' ? 'front_gex' : cfg.heat.expiry === 'next' ? 'next_gex' : 'net_gex';
    var mx = 1, big = [], I = cfg.heat.intensity / 100;
    s.forEach(function (r) { mx = Math.max(mx, Math.abs(r[f] || 0)); });
    s.forEach(function (r, i) {
      var v = r[f] || 0, y = e.yOf(r.strike), sp = Math.max(Math.abs((s[i + 1] ? e.yOf(s[i + 1].strike) : y + 30) - y), 14);
      var a = Math.min(0.7, I * 0.6 * Math.abs(v) / mx), rgb = v >= 0 ? '38,166,154' : '239,83,80', half = sp * 0.75;
      var g = c.createLinearGradient(0, y - half, 0, y + half);
      g.addColorStop(0, 'rgba(' + rgb + ',0)'); g.addColorStop(0.5, 'rgba(' + rgb + ',' + a + ')'); g.addColorStop(1, 'rgba(' + rgb + ',0)');
      c.fillStyle = g; c.fillRect(0, y - half, e.plot.w, half * 2);
      big.push({ y: y, v: v });
    });
    big.sort(function (a, b) { return Math.abs(b.v) - Math.abs(a.v); });
    c.font = '11px system-ui,sans-serif'; c.textAlign = 'left'; c.textBaseline = 'middle';
    big.slice(0, 5).forEach(function (b) { if (b.y > 10 && b.y < e.plot.h - 10) { c.fillStyle = b.v >= 0 ? 'rgba(130,220,210,.9)' : 'rgba(255,150,148,.9)'; c.fillText(Fmt.usd(b.v), 6, b.y - 8); } });
  }

  // ---------- list and settings dialog ----------
  var panel, dlgKey = null, snap = null;
  function renderList() {
    var h = '';
    ORDER.forEach(function (k) {
      h += '<div class="irow"><span class="iname">' + NAMES[k] + '</span><button class="btn sm' + (cfg[k].on ? ' on' : '') + '" data-t="' + k + '">' + (cfg[k].on ? 'On' : 'Off') + '</button><button class="btn sm" data-s="' + k + '">Set</button></div>';
    });
    if (!hasGex()) h += '<div class="inote">No GEX data yet, run the workflow</div>';
    h += '<div class="inote">Delayed ETF options data (GLD for gold, IBIT for bitcoin, QQQ for Nasdaq) converted to the asset price. Levels are estimates.</div>';
    panel.innerHTML = h;
  }
  function renderDlg() {
    var k = dlgKey, f = FIELDS[k], h = '';
    if (!f.length) h = '<div class="muted">This indicator has no settings.</div>';
    f.forEach(function (x) {
      var v = cfg[k][x.k];
      if (x.t === 'bool') h += '<label class="chk"><input type="checkbox" data-f="' + x.k + '"' + (v ? ' checked' : '') + '> ' + x.l + '</label>';
      else if (x.t === 'num') h += '<label class="fld">' + x.l + '<input type="number" inputmode="decimal" data-f="' + x.k + '" min="' + x.min + '" max="' + x.max + '" step="' + x.step + '" value="' + v + '"></label>';
      else h += '<label class="fld">' + x.l + '<select data-f="' + x.k + '">' + x.o.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === v ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label>';
    });
    document.getElementById('dlgTitle').textContent = NAMES[k];
    document.getElementById('dlgBody').innerHTML = h;
  }
  function changed() { memo.k = ''; save(); renderList(); XChart.redraw(); }
  function bindUi() {
    var btn = document.getElementById('indBtn'), dlg = document.getElementById('dlg');
    panel = document.getElementById('indPanel');
    btn.addEventListener('click', function () { panel.hidden = !panel.hidden; if (!panel.hidden) renderList(); });
    panel.addEventListener('click', function (ev) {
      var t = ev.target.closest('[data-t]'), s = ev.target.closest('[data-s]');
      if (t) { var k = t.getAttribute('data-t'); cfg[k].on = !cfg[k].on; changed(); }
      if (s) { dlgKey = s.getAttribute('data-s'); snap = clone(cfg[dlgKey]); renderDlg(); dlg.hidden = false; }
    });
    document.getElementById('dlgBody').addEventListener('change', function (ev) {
      var el = ev.target, k = el.getAttribute('data-f'); if (!k || !dlgKey) return;
      var x = FIELDS[dlgKey].filter(function (q) { return q.k === k; })[0], v;
      if (x.t === 'bool') v = el.checked;
      else if (x.t === 'num') { v = parseFloat(el.value); if (!isFinite(v)) v = DEF[dlgKey][k]; v = Math.max(x.min, Math.min(x.max, v)); el.value = v; }
      else v = el.value;
      cfg[dlgKey][k] = v; changed();
    });
    document.getElementById('dlgDef').addEventListener('click', function () { cfg[dlgKey] = Object.assign({}, DEF[dlgKey], { on: cfg[dlgKey].on }); renderDlg(); changed(); });
    document.getElementById('dlgRev').addEventListener('click', function () { cfg[dlgKey] = clone(snap); renderDlg(); changed(); });
    document.getElementById('dlgDone').addEventListener('click', function () { dlg.hidden = true; dlgKey = null; save(); });
  }

  window.Indicators = {
    init: function () { load(); addLayers(); bindUi(); refreshMarket(); setInterval(refreshMarket, 15 * 60000); },
    reset: function () { prof = []; prior = []; ver++; memo.k = ''; refreshMarket(); XChart.redraw(); },
    onLevels: function () { memo.k = ''; if (panel && !panel.hidden) renderList(); XChart.redraw(); },
    // prices that alerts.js can watch
    points: function () {
      var l = L(), k = cfg.gamma.expiry === 'all' ? 'all' : 'front', o = { keys: [] };
      if (l) { o.peak = pick(l.peak_gex, k); o.ivUp = pick(l.iv_wall_above, k); o.ivDn = pick(l.iv_wall_below, k); }
      keyLevels().slice(0, 4).forEach(function (c, i) { o.keys.push({ price: c.price, label: 'Key level ' + (i + 1) + ' (' + c.tags.join('+') + ')' }); });
      return o;
    }
  };
})();
