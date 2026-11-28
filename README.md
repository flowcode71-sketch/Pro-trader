# XAUUSD, BTCUSD and NASDAQ Levels

A free static site for gold (XAUUSD), bitcoin (BTCUSD) and Nasdaq (NASDAQ). Use the three buttons in the header to switch asset. Once per day a GitHub Actions job calculates options-derived levels from GLD options data and saves them in `levels.json`. The page reads that file, adds live Binance price and candles in your browser, and gives you a chart, indicators, alarms and a BUY/SELL signal card.

No paid server, no paid API, no chart library, no CDN, no external scripts.

## Setup on GitHub

1. Sign in to GitHub and create a new repository (for example `xauusd-levels`). Public is fine and needed for free Pages on most plans.
2. Upload these files to the repo root: `index.html`, `style.css`, `app.js`, `chart.js`, `alerts.js`, `indicators.js`, `levels.json`, `levels_btc.json`, `levels_nasdaq.json`, `make_levels.py`, `requirements.txt`, `README.md`.
3. Create the workflow file at exactly `.github/workflows/analyze.yml` (use "Add file > Create new file" and type the full path so the folders are created). Paste in the contents of `analyze.yml`.
4. Open **Settings > Actions > General > Workflow permissions**, choose **Read and write permissions**, and save.
5. Open **Settings > Pages**. Under Source choose **Deploy from a branch**, pick the **main** branch and the **/ (root)** folder, and save. Your site appears at `https://YOUR-NAME.github.io/REPO-NAME/` after a minute or two. Add `#chart` to the address to open the gold Chart tab directly, or `#btc-chart` for bitcoin (`#btc` opens the bitcoin Dashboard). For Nasdaq use `#nas-chart` or `#nas`.
6. Open the **Actions** tab, choose **Analyze gold levels**, click **Run workflow**. When it finishes (about a minute) it commits real `levels.json`, `levels_btc.json` and `levels_nasdaq.json` (plus the matching `data_prev` files), and the "Sample data" banner disappears after you reload the site.

## Schedule

- The Asian session opens with Tokyo at 09:00 Tokyo time = 00:00 UTC = 03:00 Kenya time.
- The analysis runs 1 hour later: 01:00 UTC = 04:00 Kenya time. None of these zones uses daylight saving, so this never shifts.
- Cron is `0 1 * * 1-5`: Monday to Friday. Monday's run covers the Monday Tokyo open. You can also start a run any time with **Run workflow**.
- All options values (walls, flip, supports, resistances, GEX data, IV walls) stay frozen until the next run. The page never recalculates them. Only live price, distances, and levels computed from Binance candles (market profile, prior highs and lows) keep updating.
- GitHub cron can start several minutes late. The page shows the real analysis time, not the scheduled time.
- The stale-data banner appears when `levels.json` is older than 26 hours (Tuesday to Friday) or 74 hours (Monday and weekend), so the weekend gap does not cause a false warning.
- If a run fails, the script exits with an error and the previous `levels.json` stays untouched.

## Two assets

- XAUUSD uses GLD options (`levels.json`). BTCUSD uses IBIT options, the bitcoin ETF (`levels_btc.json`), converted with ratio = BTCUSD spot / IBIT spot. NASDAQ uses QQQ options (`levels_nasdaq.json`) converted to the Nasdaq-100 level with ratio = XYZ100 spot / QQQ spot (about 41), so its levels are in index points like the chart. The workflow runs all three on the same schedule, each one independently.
- Live price and candles: XAUUSDT futures (fallback PAXGUSDT) for gold, BTCUSDT futures (fallback BTCUSDT spot) for bitcoin, and the Hyperliquid US 100 perpetual (`xyz:XYZ100`, the same one used on your My Charts site) for Nasdaq. It may differ from your broker's NAS100. The workflow falls back to the ^NDX index price from yfinance if Hyperliquid is unreachable.
- The page works on one asset at a time. Alarms and signals watch the asset you have selected. Each asset keeps its own saved signal.
- IBIT options only trade during US market hours, and the bitcoin levels are frozen from the daily run like the gold ones.

## How the levels are made

`make_levels.py` loads the ETF options chain (GLD for gold, `--asset btc` uses IBIT, `--asset nas` uses QQQ) (expiries within 30 days) with yfinance, converts every strike with GLD ratio = XAUUSD spot / GLD spot, and computes Black-Scholes delta, gamma and vega (risk-free rate 4 percent). GEX per option = gamma x open interest x 100 x GLD spot squared x 0.01, calls positive and puts negative. Walls, gamma flip, expected move, scored supports and resistances, and per-strike GEX data are written to `levels.json`. `change_1d` compares with the previous run, stored in `data_prev.json`.

## Alarms

Browsers block sound until you tap, so press **Arm alarms** once. Alarms only ring while the page is open and the screen is on, so keep the tab open. The page asks the screen to stay awake while armed. Optional free push alerts: enter an ntfy.sh topic in the alert settings.

## Notes

- Data is delayed GLD options data converted to XAUUSD. Levels are estimates. Information only, not financial advice.
- Binance may block some regions. The page tries XAUUSDT futures first and falls back to PAXGUSDT spot. If the workflow runner cannot reach Binance, it falls back to gold futures through yfinance.
