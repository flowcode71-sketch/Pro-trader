#!/usr/bin/env python3
"""Options-derived XAUUSD levels from the GLD ETF options chain (runs once per day in GitHub Actions).
On any failure the script exits with an error and leaves the old levels.json untouched."""
import json, math, os, sys, time, traceback
import urllib.request
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd

RISK_FREE = 0.04
KENYA = timezone(timedelta(hours=3))
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "levels.json")
PREV = os.path.join(HERE, "data_prev.json")


def retry(fn, tries=3, wait=4):
    last = None
    for i in range(tries):
        try:
            return fn()
        except Exception as e:  # network or data hiccup
            last = e
            print(f"attempt {i + 1}/{tries} failed: {e}", file=sys.stderr)
            time.sleep(wait)
    raise last


def http_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read())


def atomic_write(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(obj, f, indent=2)
    os.replace(tmp, path)


ASSETS = {
    "xau": {"sym": "XAUUSD", "out": "levels.json", "prev": "data_prev.json", "yf": "GC=F", "etf": "GLD",
            "srcs": [("binance-futures-XAUUSDT", "https://fapi.binance.com/fapi/v1/klines?symbol=XAUUSDT&interval=1m&limit=1"),
                     ("binance-spot-PAXGUSDT", "https://api.binance.com/api/v3/klines?symbol=PAXGUSDT&interval=1m&limit=1")]},
    "btc": {"sym": "BTCUSD", "out": "levels_btc.json", "prev": "data_prev_btc.json", "yf": "BTC-USD", "etf": "IBIT",
            "srcs": [("binance-futures-BTCUSDT", "https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1m&limit=1"),
                     ("binance-spot-BTCUSDT", "https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=1")]},
    # Nasdaq: US 100 perpetual (xyz:XYZ100) from the Hyperliquid public API for price, QQQ options for levels
    "nas": {"sym": "NASDAQ", "out": "levels_nasdaq.json", "prev": "data_prev_nasdaq.json", "yf": "^NDX", "etf": "QQQ",
            "hl": "xyz:XYZ100", "srcs": []},
}


def hl_spot(coin):
    """Latest 1-minute close from the Hyperliquid public API (HIP-3 coins carry the dex prefix, e.g. xyz:XYZ100)."""
    now = int(time.time() * 1000)
    body = json.dumps({"type": "candleSnapshot", "req": {"coin": coin, "interval": "1m", "startTime": now - 15 * 60000, "endTime": now}}).encode()
    req = urllib.request.Request("https://api.hyperliquid.xyz/info", data=body, headers={"Content-Type": "application/json", "User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=15) as r:
        arr = json.loads(r.read())
    if not arr:
        raise RuntimeError("no Hyperliquid candles")
    return float(sorted(arr, key=lambda k: k["t"])[-1]["c"])


def spot_price(cfg):
    if cfg.get("hl"):
        try:
            return retry(lambda: hl_spot(cfg["hl"]), 3, 2), "hyperliquid-" + cfg["hl"]
        except Exception as e:
            print(f"hyperliquid unavailable: {e}", file=sys.stderr)
    for name, url in cfg["srcs"]:
        try:
            k = retry(lambda: http_json(url), 3, 2)
            return float(k[-1][4]), name
        except Exception as e:
            print(f"{name} unavailable: {e}", file=sys.stderr)
    import yfinance as yf

    def fut():
        h = yf.Ticker(cfg["yf"]).history(period="5d")["Close"].dropna()
        if h.empty:
            raise RuntimeError("no yfinance data")
        return float(h.iloc[-1])
    return retry(fut), "yfinance-" + cfg["yf"]


# ---------- Black-Scholes ----------
def _phi(x):
    return np.exp(-0.5 * x * x) / math.sqrt(2 * math.pi)


def _Phi(x):
    return 0.5 * (1 + np.vectorize(math.erf)(np.asarray(x, dtype=float) / math.sqrt(2)))


def greeks(S, K, T, sig, is_call):
    sq = np.sqrt(T)
    d1 = (np.log(S / K) + (RISK_FREE + 0.5 * sig ** 2) * T) / (sig * sq)
    gamma = _phi(d1) / (S * sig * sq)
    delta = np.where(is_call, _Phi(d1), _Phi(d1) - 1)
    vega = S * _phi(d1) * sq / 100.0
    return delta, gamma, vega


def load_chain(gld, today):
    exps = retry(lambda: list(gld.options))
    sel = []
    for e in exps:
        d = (datetime.strptime(e, "%Y-%m-%d").date() - today).days
        if 0 <= d <= 30:
            sel.append((e, d))
    sel = sel[:8]  # nearest 8 expiries only: fewer Yahoo requests, less rate limiting
    if not sel:
        raise RuntimeError("no options expiries within 30 days")
    frames = []
    for e, d in sel:
        oc = retry(lambda: gld.option_chain(e))
        time.sleep(0.5)  # be gentle with Yahoo
        for typ, df in (("C", oc.calls), ("P", oc.puts)):
            df = df[["strike", "openInterest", "impliedVolatility", "bid", "ask"]].copy()
            df["type"], df["expiry"], df["dte"] = typ, e, d
            frames.append(df)
    df = pd.concat(frames, ignore_index=True)
    for c in ["strike", "openInterest", "impliedVolatility", "bid", "ask"]:
        df[c] = pd.to_numeric(df[c], errors="coerce")
    df = df.dropna()
    raw = len(df)
    strict = df[(df.openInterest > 0) & (df.impliedVolatility > 0.05) & (df.bid > 0) & (df.ask > 0)]
    if len(strict) < 20:  # Yahoo often returns zero bid/ask when the US market is closed
        print(f"warning: only {len(strict)} rows have bid and ask, relaxing the bid/ask rule", file=sys.stderr)
        strict = df[(df.openInterest > 0) & (df.impliedVolatility > 0.05)]
    df = strict.reset_index(drop=True)
    print(f"options rows: {raw} loaded, {len(df)} kept, expiries {[e for e, _ in sel]}")
    if df.empty:
        raise RuntimeError("options chain empty after cleaning")
    return df, [e for e, _ in sel]


COLS = ["call_oi", "put_oi", "call_gex", "put_gex", "net", "delta", "vega", "iv"]


def agg(df):
    if df.empty:
        return pd.DataFrame(columns=COLS, dtype=float)
    c = df[df.type == "C"].groupby("strike")
    p = df[df.type == "P"].groupby("strike")
    t = pd.DataFrame({"call_oi": c.openInterest.sum(), "put_oi": p.openInterest.sum(),
                      "call_gex": c.gex.sum(), "put_gex": p.gex.sum()})
    idx = sorted(df.strike.unique())
    t = t.reindex(idx).fillna(0.0)
    t["net"] = t.call_gex + t.put_gex
    t["delta"] = df.assign(a=df.delta_exp.abs()).groupby("strike").a.sum().reindex(idx).fillna(0.0)
    t["vega"] = df.groupby("strike").vega_exp.sum().reindex(idx).fillna(0.0)
    t["iv"] = df.groupby("strike").impliedVolatility.mean().reindex(idx)
    return t


def gamma_flip(df, S, mult=100):
    xs = np.linspace(-0.05, 0.05, 201)
    K, T, sig = df.strike.values, df["T"].values, df.impliedVolatility.values
    sign = np.where(df.type.values == "C", 1.0, -1.0)
    oi = df.openInterest.values
    vals = []
    for x in xs:
        S2 = S * (1 + x)
        _, g, _ = greeks(S2, K, T, sig, df.type.values == "C")
        vals.append(float(np.sum(sign * g * oi * mult * S2 ** 2 * 0.01)))
    best = None
    for i in range(len(xs) - 1):
        a, b = vals[i], vals[i + 1]
        if a == 0 or a * b < 0:
            f = 0 if a == b else a / (a - b)
            s = S * (1 + xs[i] + f * (xs[i + 1] - xs[i]))
            if best is None or abs(s - S) < abs(best - S):
                best = s
    if best is None:  # no crossing: use the grid point closest to zero
        best = S * (1 + xs[int(np.argmin(np.abs(vals)))])
    return float(best)


def build(df, spot_x, gld_spot, today_kenya, prev_state, mult=100):
    ratio = spot_x / gld_spot
    oi_fmt = (lambda x: int(x)) if mult == 100 else (lambda x: round(float(x), 1))
    S = gld_spot
    df = df.copy()
    df["T"] = np.maximum(df.dte.values, 0.5) / 365.0
    is_call = (df.type.values == "C")
    delta, gamma, vega = greeks(S, df.strike.values, df["T"].values, df.impliedVolatility.values, is_call)
    sign = np.where(is_call, 1.0, -1.0)
    df["gex"] = sign * gamma * df.openInterest * mult * S ** 2 * 0.01
    df["delta_exp"] = delta * df.openInterest * mult * S
    df["vega_exp"] = vega * df.openInterest * mult

    exps = sorted(df.expiry.unique())
    front, nxt = exps[0], (exps[1] if len(exps) > 1 else None)
    ta = agg(df)
    tf = agg(df[df.expiry == front])
    tn = agg(df[df.expiry == nxt]) if nxt else agg(df.iloc[0:0])

    # ATM implied volatility and expected 1 SD daily move
    fr = df[df.expiry == front]
    ref = fr if not fr.empty else df
    k_atm = ref.iloc[(ref.strike - S).abs().argsort()[:1]].strike.iloc[0]
    atm_iv = float(ref[ref.strike == k_atm].impliedVolatility.mean())
    em = spot_x * atm_iv * math.sqrt(1 / 252)

    # walls and flip
    above = ta[ta.index > S]
    below = ta[ta.index < S]
    above = above if not above.empty else ta
    below = below if not below.empty else ta
    k_cw = float(above.call_gex.idxmax())
    k_pw = float(below.put_gex.idxmin())
    flip_g = gamma_flip(df, S, mult)
    cw, pw, flip = k_cw * ratio, k_pw * ratio, flip_g * ratio

    # support / resistance candidates in XAUUSD terms
    strikes_x = {float(k): float(k) * ratio for k in ta.index}
    cands = [p for p in strikes_x.values() if abs(p - spot_x) / spot_x <= 0.04]
    for m in (-2, -1, 1, 2):
        cands.append(spot_x + m * em)

    def nearest_row(p):
        k = min(ta.index, key=lambda q: abs(q * ratio - p))
        return ta.loc[k]

    def pick3(side):
        items = [p for p in cands if (p > spot_x if side == "res" else p < spot_x)]
        if not items:
            return []
        rows = [nearest_row(p) for p in items]
        oi = [r.call_oi if side == "res" else r.put_oi for r in rows]
        gx = [abs(r.call_gex) if side == "res" else abs(r.put_gex) for r in rows]
        dv = [0.5 * r.delta for r in rows]
        vg = [r.vega for r in rows]
        sk = [max((r.iv if pd.notna(r.iv) else atm_iv) - atm_iv, 0) for r in rows]
        mx = lambda a: max(max(a), 1e-9)
        scored = []
        for i, p in enumerate(items):
            dvv = 0.5 * (rows[i].delta / mx([r.delta for r in rows])) + 0.5 * (vg[i] / mx(vg))
            d_em = min(abs(abs(p - spot_x) - k * em) for k in (1, 2))
            vol = 0.5 * (sk[i] / mx(sk)) + 0.5 * max(0, 1 - d_em / (0.5 * em))
            wd = min(abs(p - cw), abs(p - pw), abs(p - flip)) / spot_x
            wl = max(0, 1 - wd / 0.01)
            score = 100 * (0.35 * oi[i] / mx(oi) + 0.25 * gx[i] / mx(gx) + 0.15 * dvv + 0.15 * vol + 0.10 * wl)
            scored.append((score, p, oi[i], (rows[i].call_gex if side == "res" else rows[i].put_gex)))
        scored.sort(reverse=True)
        picked = []
        for s, p, o, g in scored:
            if all(abs(p - q[1]) / spot_x >= 0.0015 for q in picked):
                picked.append((s, p, o, g))
            if len(picked) == 3:
                break
        picked.sort(key=lambda q: abs(q[1] - spot_x))
        return [{"price": round(p, 2), "score": round(s, 1), "open_interest": oi_fmt(o), "gex": round(float(g), 0)} for s, p, o, g in picked]

    resistances, supports = pick3("res"), pick3("sup")

    # previous-run comparison for change_1d
    cur = {f"{k:.2f}": float(v) for k, v in ta.net.items()}
    if prev_state is None:
        base, new_state = None, {"date": today_kenya, "net_all": cur, "prev_net_all": None}
    elif prev_state.get("date") == today_kenya:  # second run on the same Kenya date: keep the older base
        base = prev_state.get("prev_net_all")
        new_state = {"date": today_kenya, "net_all": cur, "prev_net_all": base}
    else:
        base = prev_state.get("net_all")
        new_state = {"date": today_kenya, "net_all": cur, "prev_net_all": base}

    def chg(k):
        key = f"{k:.2f}"
        if base is None or key not in base:
            return None
        return round(cur[key] - base[key], 0)

    gs = []
    for k in ta.index:
        if abs(float(k) * ratio - spot_x) / spot_x > 0.08:
            continue
        gs.append({"strike": round(float(k) * ratio, 2), "net_gex": round(float(ta.net[k]), 0),
                   "front_gex": round(float(tf.net.get(k, 0.0)), 0), "next_gex": round(float(tn.net.get(k, 0.0)), 0),
                   "call_oi": oi_fmt(ta.call_oi[k]), "put_oi": oi_fmt(ta.put_oi[k]),
                   "vega_exposure": round(float(ta.vega[k]), 0), "change_1d": chg(k)})

    def peak(t):
        if t.empty:
            return None
        k = t.net.abs().idxmax()
        return {"price": round(float(k) * ratio, 2), "net_gex": round(float(t.net[k]), 0)}

    def ivwall(t, up):
        sub = t[t.index > S] if up else t[t.index < S]
        if sub.empty:
            return None
        k = sub.vega.idxmax()
        return {"price": round(float(k) * ratio, 2), "vega_exposure": round(float(sub.vega[k]), 0)}

    def top(t, n):
        if t.empty:
            return []
        s = t.net.reindex(t.net.abs().sort_values(ascending=False).index).head(n)
        return [{"rank": i + 1, "price": round(float(k) * ratio, 2), "net_gex": round(float(v), 0)} for i, (k, v) in enumerate(s.items())]

    def wall(k, t, col):
        return {"price": round(k * ratio, 2), "open_interest": oi_fmt(t.call_oi[k] if col == "call_gex" else t.put_oi[k]), "gex": round(float(t[col][k]), 0)}

    now_k = datetime.now(KENYA)
    levels = {
        "sample": False,
        "analyzed_at": now_k.isoformat(timespec="seconds"),
        "analyzed_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "spot_source": None,
        "gld_ratio": round(ratio, 4), "gld_spot": round(gld_spot, 2), "xauusd_spot_at_analysis": round(spot_x, 2), "spot_at_analysis": round(spot_x, 2),
        "atm_iv": round(atm_iv, 4), "expected_move_1sd": round(em, 2),
        "call_wall": wall(k_cw, ta, "call_gex"), "put_wall": wall(k_pw, ta, "put_gex"),
        "gamma_flip": round(flip, 2),
        "resistances": resistances, "supports": supports,
        "front_expiry": front, "next_expiry": nxt,
        "gex_strikes": gs,
        "peak_gex": {"front": peak(tf), "all": peak(ta)},
        "iv_wall_above": {"front": ivwall(tf, True), "all": ivwall(ta, True)},
        "iv_wall_below": {"front": ivwall(tf, False), "all": ivwall(ta, False)},
        "top_front": top(tf, 10), "top_next": top(tn, 5), "top_all": top(ta, 10),
    }
    return levels, new_state


def main(asset="xau"):
    cfg = ASSETS[asset]
    out, prev_path = os.path.join(HERE, cfg["out"]), os.path.join(HERE, cfg["prev"])
    spot_x, src = spot_price(cfg)
    import yfinance as yf
    etf = yf.Ticker(cfg["etf"])  # GLD for gold, IBIT for bitcoin

    def espot():
        h = etf.history(period="5d")["Close"].dropna()
        if h.empty:
            raise RuntimeError("no " + cfg["etf"] + " price")
        return float(h.iloc[-1])
    g = retry(espot)
    df, _ = load_chain(etf, datetime.now(timezone.utc).date())
    prev = None
    if os.path.exists(prev_path):
        try:
            with open(prev_path) as f:
                prev = json.load(f)
        except Exception:
            prev = None
    levels, state = build(df, spot_x, g, datetime.now(KENYA).strftime("%Y-%m-%d"), prev)
    levels["spot_source"] = src
    if asset != "xau":
        levels["asset"] = cfg["sym"]
        levels["etf"] = cfg["etf"]
        levels.pop("xauusd_spot_at_analysis", None)  # generic spot_at_analysis is used for bitcoin
    atomic_write(out, levels)
    atomic_write(prev_path, state)
    print(cfg["sym"], "written:", levels["analyzed_at"], "spot", spot_x, "ratio", levels["gld_ratio"])


if __name__ == "__main__":
    try:
        a = sys.argv[sys.argv.index("--asset") + 1].lower() if "--asset" in sys.argv else "xau"
        if a not in ASSETS:
            raise ValueError("unknown asset " + a + " (use xau, btc or nas)")
        main(a)
    except Exception as e:
        traceback.print_exc()  # full reason shows in the Actions log
        print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(1)  # old levels.json stays untouched
