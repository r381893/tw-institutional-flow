#!/usr/bin/env python3
"""
TWSE & TPEx Daily Three Major Institutional Investors Capital Flow Updater.

- Discovers official trading dates via TWSE FMTQIK monthly market stats.
- Backfills ~85 trading days into SQLite (`data/market_data.db`) so that the
  past ~2 months (~44 trading days) on the UI date slider all have:
    * Complete 25-day lookback for Y-axis acceleration (5d avg - prev 20d avg)
    * Complete 15-trading-day quadrant-colored trajectories
- Supports incremental daily updates after market close (only fetches missing dates).
- Exports `public/data/market_flow.json` for the interactive web frontend.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import logging
import re
import sqlite3
import ssl
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

BASE_DIR = Path(__file__).resolve().parent.parent
CONFIG_PATH = BASE_DIR / "config" / "sectors.json"
DB_PATH = BASE_DIR / "data" / "market_data.db"
EXPORT_PATH = BASE_DIR / "public" / "data" / "market_flow.json"
LOG_PATH = BASE_DIR / "data" / "update.log"

SSL_CTX = ssl.create_default_context()
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
}

RAW_LOOKBACK_TRADING_DAYS = 85
SLIDER_CALENDAR_DAYS = 62  # ~2 calendar months (~42-45 trading days)


def setup_logging() -> None:
    BASE_DIR.joinpath("data").mkdir(parents=True, exist_ok=True)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
        handlers=[
            logging.StreamHandler(sys.stdout),
            logging.FileHandler(LOG_PATH, encoding="utf-8"),
        ],
    )


def fetch_json(url: str, retries: int = 4, backoff: float = 2.0) -> Dict[str, Any]:
    last_err: Optional[Exception] = None
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=20, context=SSL_CTX) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                return json.loads(raw)
        except Exception as exc:
            last_err = exc
            wait = backoff * attempt
            logging.warning("Fetch retry %d/%d for %s: %s (sleep %.1fs)", attempt, retries, url, exc, wait)
            time.sleep(wait)
    raise RuntimeError(f"Failed to fetch {url}: {last_err}")


def parse_int(val: Any) -> int:
    if val is None:
        return 0
    s = str(val).strip().replace(",", "").replace(" ", "")
    if not s or s in ("--", "-", "---", "N/A"):
        return 0
    try:
        return int(float(s))
    except ValueError:
        return 0


def parse_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    s = re.sub(r"<[^>]+>", "", str(val)).strip().replace(",", "").replace(" ", "")
    if not s or s in ("--", "-", "---", "N/A", "除權息", "除息", "除權"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def roc_to_iso(roc_date: str) -> str:
    parts = roc_date.strip().split("/")
    year = int(parts[0]) + 1911
    return f"{year:04d}-{int(parts[1]):02d}-{int(parts[2]):02d}"


def discover_trading_dates(
    target_count: int = RAW_LOOKBACK_TRADING_DAYS,
    existing_dates: Optional[List[str]] = None,
) -> List[str]:
    """Discover actual Taiwan stock market trading dates using TWSE FMTQIK."""
    today = dt.date.today()
    months: List[str] = []
    cur = today.replace(day=1)

    if existing_dates and len(existing_dates) >= target_count:
        # Incremental mode: only query from the month of the latest synced date up to today
        latest_synced = dt.date.fromisoformat(existing_dates[-1]).replace(day=1)
        while cur >= latest_synced and len(months) < 7:
            months.append(cur.strftime("%Y%m01"))
            prev_month_end = cur - dt.timedelta(days=1)
            cur = prev_month_end.replace(day=1)
    else:
        for _ in range(7):
            months.append(cur.strftime("%Y%m01"))
            prev_month_end = cur - dt.timedelta(days=1)
            cur = prev_month_end.replace(day=1)

    dates_set = set(existing_dates or [])
    for idx, m_str in enumerate(reversed(months)):
        url = f"https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?date={m_str}&response=json"
        data = fetch_json(url)
        if data.get("stat") == "OK" and data.get("data"):
            for row in data["data"]:
                iso_d = roc_to_iso(row[0])
                dates_set.add(iso_d)
        if idx + 1 < len(months):
            time.sleep(0.8)

    all_dates = sorted(dates_set)
    if not all_dates:
        raise RuntimeError("Could not discover any trading dates from TWSE FMTQIK.")
    return all_dates[-target_count:]


def init_db(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS daily_stock_flow (
            date TEXT NOT NULL,
            code TEXT NOT NULL,
            name TEXT NOT NULL,
            market TEXT NOT NULL,
            close_price REAL,
            vwap_price REAL,
            change_price REAL,
            foreign_shares INTEGER NOT NULL,
            trust_shares INTEGER NOT NULL,
            dealer_shares INTEGER NOT NULL,
            total_shares INTEGER NOT NULL,
            foreign_amt REAL NOT NULL,
            trust_amt REAL NOT NULL,
            dealer_amt REAL NOT NULL,
            total_amt REAL NOT NULL,
            PRIMARY KEY (date, code)
        );
        CREATE INDEX IF NOT EXISTS idx_daily_code_date ON daily_stock_flow(code, date);

        CREATE TABLE IF NOT EXISTS synced_dates (
            date TEXT PRIMARY KEY,
            twse_count INTEGER NOT NULL,
            tpex_count INTEGER NOT NULL,
            synced_at TEXT NOT NULL
        );
        """
    )
    conn.commit()


def fetch_twse_day(iso_date: str) -> Optional[Dict[str, Dict[str, Any]]]:
    """Fetch TWSE T86 institutional shares + MI_INDEX prices for a given YYYY-MM-DD."""
    ymd = iso_date.replace("-", "")
    t86_url = f"https://www.twse.com.tw/rwd/zh/fund/T86?date={ymd}&selectType=ALLBUT0999&response=json"
    t86 = fetch_json(t86_url)
    if t86.get("stat") != "OK" or not t86.get("data"):
        return None
    time.sleep(1.15)

    mi_url = f"https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date={ymd}&type=ALLBUT0999&response=json"
    mi = fetch_json(mi_url)
    quote_table = None
    for tb in mi.get("tables", []):
        if "證券代號" in tb.get("fields", []) and "收盤價" in tb.get("fields", []):
            quote_table = tb
            break
    if not quote_table or not quote_table.get("data"):
        return None

    quotes: Dict[str, Tuple[str, Optional[float], Optional[float], Optional[float]]] = {}
    for row in quote_table["data"]:
        code = row[0].strip()
        name = row[1].strip()
        vol_shares = parse_int(row[2])
        turnover = parse_int(row[4])
        close_p = parse_float(row[8])
        sign_str = re.sub(r"<[^>]+>", "", str(row[9])).strip()
        diff_p = parse_float(row[10])
        chg = None
        if diff_p is not None:
            chg = -diff_p if "-" in sign_str else diff_p
        vwap = (turnover / vol_shares) if (vol_shares > 0 and turnover > 0) else close_p
        quotes[code] = (name, close_p, vwap, chg)

    insti_map: Dict[str, Tuple[str, int, int, int, int]] = {}
    for row in t86["data"]:
        code = row[0].strip()
        name = row[1].strip()
        # row[4] = 外陸資(不含外資自營商), row[7] = 外資自營商
        foreign_sh = parse_int(row[4]) + parse_int(row[7])
        trust_sh = parse_int(row[10])
        dealer_sh = parse_int(row[11])
        total_sh = parse_int(row[18])
        insti_map[code] = (name, foreign_sh, trust_sh, dealer_sh, total_sh)

    all_codes = set(quotes.keys()) | set(insti_map.keys())
    records: Dict[str, Dict[str, Any]] = {}
    for code in all_codes:
        q_name, close_p, vwap, chg = quotes.get(code, ("", None, None, None))
        i_name, f_sh, t_sh, d_sh, tot_sh = insti_map.get(code, ("", 0, 0, 0, 0))
        records[code] = {
            "code": code,
            "name": q_name or i_name,
            "market": "TWSE",
            "close_price": close_p,
            "vwap_price": vwap,
            "change_price": chg,
            "foreign_shares": f_sh,
            "trust_shares": t_sh,
            "dealer_shares": d_sh,
            "total_shares": tot_sh,
        }
    return records


def fetch_tpex_day(iso_date: str) -> Optional[Dict[str, Dict[str, Any]]]:
    """Fetch TPEx institutional shares + OTC daily quotes for a given YYYY-MM-DD."""
    slash_date = iso_date.replace("-", "/")
    inst_url = (
        f"https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade"
        f"?type=Daily&sect=EW&date={slash_date}&id=&response=json"
    )
    inst = fetch_json(inst_url)
    inst_tables = inst.get("tables", [])
    if not inst_tables or not inst_tables[0].get("data"):
        return None
    time.sleep(0.65)

    otc_url = f"https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?date={slash_date}&type=EW&response=json"
    otc = fetch_json(otc_url)
    otc_tables = otc.get("tables", [])
    if not otc_tables or not otc_tables[0].get("data"):
        return None

    quotes: Dict[str, Tuple[str, Optional[float], Optional[float], Optional[float]]] = {}
    for row in otc_tables[0]["data"]:
        code = row[0].strip()
        name = row[1].strip()
        close_p = parse_float(row[2])
        chg = parse_float(row[3])
        vol_shares = parse_int(row[7])
        turnover = parse_int(row[8])
        vwap = (turnover / vol_shares) if (vol_shares > 0 and turnover > 0) else close_p
        quotes[code] = (name, close_p, vwap, chg)

    insti_map: Dict[str, Tuple[str, int, int, int, int]] = {}
    for row in inst_tables[0]["data"]:
        code = row[0].strip()
        name = row[1].strip()
        if len(row) >= 24:
            # 24-col format (with foreign dealer split): [10]=外資合計, [13]=投信, [22]=自營商合計, [23]=三大法人合計
            f_sh = parse_int(row[10])
            t_sh = parse_int(row[13])
            d_sh = parse_int(row[22])
            tot_sh = parse_int(row[23])
        else:
            # Legacy 16-col format fallback
            f_sh = parse_int(row[4])
            t_sh = parse_int(row[7])
            d_sh = parse_int(row[14])
            tot_sh = parse_int(row[15])
        insti_map[code] = (name, f_sh, t_sh, d_sh, tot_sh)

    all_codes = set(quotes.keys()) | set(insti_map.keys())
    records: Dict[str, Dict[str, Any]] = {}
    for code in all_codes:
        q_name, close_p, vwap, chg = quotes.get(code, ("", None, None, None))
        i_name, f_sh, t_sh, d_sh, tot_sh = insti_map.get(code, ("", 0, 0, 0, 0))
        records[code] = {
            "code": code,
            "name": q_name or i_name,
            "market": "TPEX",
            "close_price": close_p,
            "vwap_price": vwap,
            "change_price": chg,
            "foreign_shares": f_sh,
            "trust_shares": t_sh,
            "dealer_shares": d_sh,
            "total_shares": tot_sh,
        }
    return records


def sync_missing_dates(conn: sqlite3.Connection, target_dates: List[str]) -> int:
    cur = conn.execute("SELECT date FROM synced_dates")
    existing = {r[0] for r in cur.fetchall()}
    missing = [d for d in target_dates if d not in existing]
    if not missing:
        logging.info("All %d target trading dates are already synced in SQLite.", len(target_dates))
        return 0

    logging.info("Need to sync %d trading dates (%s .. %s)...", len(missing), missing[0], missing[-1])

    # Load last known price per stock for rare suspended-trading fallback
    price_cache: Dict[str, float] = {}
    for code, cp in conn.execute(
        "SELECT code, close_price FROM daily_stock_flow WHERE close_price IS NOT NULL ORDER BY date ASC"
    ):
        price_cache[code] = float(cp)

    def worker_twse(dates: List[str]) -> Dict[str, Optional[Dict[str, Dict[str, Any]]]]:
        out: Dict[str, Optional[Dict[str, Dict[str, Any]]]] = {}
        for idx, d in enumerate(dates, 1):
            out[d] = fetch_twse_day(d)
            if idx % 5 == 0 or idx == len(dates):
                logging.info("[TWSE] Fetched %d/%d (%s)", idx, len(dates), d)
            time.sleep(1.15)
        return out

    def worker_tpex(dates: List[str]) -> Dict[str, Optional[Dict[str, Dict[str, Any]]]]:
        out: Dict[str, Optional[Dict[str, Dict[str, Any]]]] = {}
        for idx, d in enumerate(dates, 1):
            out[d] = fetch_tpex_day(d)
            if idx % 10 == 0 or idx == len(dates):
                logging.info("[TPEx] Fetched %d/%d (%s)", idx, len(dates), d)
            time.sleep(0.65)
        return out

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        fut_twse = pool.submit(worker_twse, missing)
        fut_tpex = pool.submit(worker_tpex, missing)
        twse_results = fut_twse.result()
        tpex_results = fut_tpex.result()

    synced_count = 0
    now_str = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    for d in missing:
        tw_day = twse_results.get(d)
        tp_day = tpex_results.get(d)
        if not tw_day or not tp_day:
            logging.warning(
                "Skipping %s because institutional/quote data is not yet complete (TWSE=%s, TPEx=%s).",
                d,
                bool(tw_day),
                bool(tp_day),
            )
            continue

        rows_to_insert = []
        for day_dict in (tw_day, tp_day):
            for code, rec in day_dict.items():
                cp = rec["close_price"]
                vp = rec["vwap_price"]
                if cp is not None and cp > 0:
                    price_cache[code] = cp
                eff_price = vp if (vp is not None and vp > 0) else (cp if (cp is not None and cp > 0) else price_cache.get(code, 0.0))
                f_amt = rec["foreign_shares"] * eff_price
                t_amt = rec["trust_shares"] * eff_price
                d_amt = rec["dealer_shares"] * eff_price
                tot_amt = rec["total_shares"] * eff_price
                rows_to_insert.append(
                    (
                        d,
                        code,
                        rec["name"],
                        rec["market"],
                        cp,
                        eff_price,
                        rec["change_price"],
                        rec["foreign_shares"],
                        rec["trust_shares"],
                        rec["dealer_shares"],
                        rec["total_shares"],
                        f_amt,
                        t_amt,
                        d_amt,
                        tot_amt,
                    )
                )

        with conn:
            conn.executemany(
                """
                INSERT OR REPLACE INTO daily_stock_flow (
                    date, code, name, market, close_price, vwap_price, change_price,
                    foreign_shares, trust_shares, dealer_shares, total_shares,
                    foreign_amt, trust_amt, dealer_amt, total_amt
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows_to_insert,
            )
            conn.execute(
                "INSERT OR REPLACE INTO synced_dates (date, twse_count, tpex_count, synced_at) VALUES (?, ?, ?, ?)",
                (d, len(tw_day), len(tp_day), now_str),
            )
        synced_count += 1

    logging.info("Successfully saved %d new trading dates into SQLite.", synced_count)
    return synced_count


def export_frontend_json(conn: sqlite3.Connection) -> None:
    cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))

    # Resolve categories and automatically assign extra colors if new categories were added
    extra_palette: List[str] = cfg.get(
        "extra_palette",
        ["#14B8A6", "#6366F1", "#84CC16", "#D946EF", "#0EA5E9", "#FB7185", "#FBBF24"],
    )
    categories_out: List[Dict[str, str]] = []
    seen_cat_names: Dict[str, Dict[str, str]] = {}
    used_colors = set()

    for c in cfg.get("categories", []):
        color = c.get("color")
        if not color:
            color = next((p for p in extra_palette if p not in used_colors), "#64748B")
        used_colors.add(color)
        obj = {"id": c.get("id", c["name"]), "name": c["name"], "color": color}
        categories_out.append(obj)
        seen_cat_names[c["name"]] = obj

    # Check if any sector uses a newly added category not listed in `categories`
    extra_idx = 0
    for sec in cfg["sectors"]:
        cname = sec["category"]
        if cname not in seen_cat_names:
            avail = [p for p in extra_palette if p not in used_colors]
            color = avail[0] if avail else extra_palette[extra_idx % len(extra_palette)]
            extra_idx += 1
            used_colors.add(color)
            obj = {"id": f"cat_{len(categories_out)+1}", "name": cname, "color": color}
            categories_out.append(obj)
            seen_cat_names[cname] = obj

    # Query latest RAW_LOOKBACK_TRADING_DAYS synced dates
    raw_dates = [
        r[0]
        for r in conn.execute(
            "SELECT date FROM synced_dates ORDER BY date DESC LIMIT ?",
            (RAW_LOOKBACK_TRADING_DAYS,),
        ).fetchall()
    ]
    raw_dates.sort()
    if len(raw_dates) < 26:
        raise RuntimeError(f"Not enough trading dates in DB ({len(raw_dates)} < 26) to compute 20d baseline + 5d flow.")

    latest_dt = dt.date.fromisoformat(raw_dates[-1])
    two_months_ago = (latest_dt - dt.timedelta(days=SLIDER_CALENDAR_DAYS)).isoformat()

    # Determine slider_start_idx: ~2 calendar months back, and >= 24 so every slider date has full 25d lookback
    slider_start_idx = 24
    for idx, d in enumerate(raw_dates):
        if d >= two_months_ago and idx >= 24:
            slider_start_idx = idx
            break

    # Collect unique stock codes across all configured sectors
    unique_codes = sorted({st["code"] for sec in cfg["sectors"] for st in sec["stocks"]})
    date_to_idx = {d: i for i, d in enumerate(raw_dates)}
    n_days = len(raw_dates)

    # Initialize compact arrays per stock (amounts in integer 萬元 = 10,000 NTD for compact precision)
    stock_daily: Dict[str, Dict[str, Any]] = {}
    stock_meta: Dict[str, Dict[str, str]] = {}
    for sec in cfg["sectors"]:
        for st in sec["stocks"]:
            code = st["code"]
            if code not in stock_daily:
                stock_daily[code] = {
                    "c": [None] * n_days,   # close price
                    "p": [0.0] * n_days,    # daily price change (NTD)
                    "f": [0] * n_days,      # foreign net amount (萬元)
                    "t": [0] * n_days,      # trust net amount (萬元)
                    "d": [0] * n_days,      # dealer net amount (萬元)
                    "a": [0] * n_days,      # three-majors total net amount (萬元)
                }
                stock_meta[code] = {"name": st["name"], "market": "TWSE"}

    placeholders = ",".join("?" for _ in unique_codes)
    query = f"""
        SELECT date, code, name, market, close_price, change_price,
               foreign_amt, trust_amt, dealer_amt, total_amt
        FROM daily_stock_flow
        WHERE date >= ? AND date <= ? AND code IN ({placeholders})
        ORDER BY date ASC
    """
    params = [raw_dates[0], raw_dates[-1], *unique_codes]
    for row in conn.execute(query, params):
        d, code, name, market, cp, chg, f_amt, t_amt, d_amt, tot_amt = row
        idx = date_to_idx.get(d)
        if idx is None:
            continue
        entry = stock_daily[code]
        if cp is not None:
            entry["c"][idx] = round(float(cp), 2)
        if chg is not None:
            entry["p"][idx] = round(float(chg), 2)
        entry["f"][idx] = int(round(f_amt / 10000.0))
        entry["t"][idx] = int(round(t_amt / 10000.0))
        entry["d"][idx] = int(round(d_amt / 10000.0))
        entry["a"][idx] = int(round(tot_amt / 10000.0))
        stock_meta[code] = {"name": name or stock_meta[code]["name"], "market": market}

    # Forward-fill missing close prices if a stock had a brief suspension
    for code, entry in stock_daily.items():
        last_c = None
        for i in range(n_days):
            if entry["c"][i] is not None:
                last_c = entry["c"][i]
            elif last_c is not None:
                entry["c"][i] = last_c

    sectors_out = []
    for sec in cfg["sectors"]:
        sectors_out.append(
            {
                "id": sec["id"],
                "name": sec["name"],
                "category": sec["category"],
                "stocks": [
                    {
                        "code": st["code"],
                        "name": stock_meta[st["code"]]["name"],
                        "market": stock_meta[st["code"]]["market"],
                    }
                    for st in sec["stocks"]
                ],
            }
        )

    payload = {
        "meta": {
            "version": cfg.get("version", "1.0"),
            "updated_at": dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "latest_date": raw_dates[-1],
            "slider_start_date": raw_dates[slider_start_idx],
            "slider_start_idx": slider_start_idx,
            "slider_days_count": n_days - slider_start_idx,
            "raw_days_count": n_days,
            "trail_days": 15,
            "unit": "萬元",
            "disclaimer": cfg.get("disclaimer", "板塊為自建分類，僅供資金流向參考，不構成買賣建議"),
        },
        "categories": categories_out,
        "sectors": sectors_out,
        "dates": raw_dates,
        "stock_daily": stock_daily,
    }

    EXPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    EXPORT_PATH.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size_kb = EXPORT_PATH.stat().st_size / 1024.0
    logging.info(
        "Exported %s (%.1f KB) | Latest date: %s | Slider window: %s .. %s (%d trading days)",
        EXPORT_PATH,
        size_kb,
        raw_dates[-1],
        raw_dates[slider_start_idx],
        raw_dates[-1],
        n_days - slider_start_idx,
    )


def seed_db_from_exported_json(conn: sqlite3.Connection) -> None:
    """If SQLite DB is empty (e.g., fresh CI runner), seed from existing public/data/market_flow.json."""
    existing_cnt = conn.execute("SELECT COUNT(*) FROM synced_dates").fetchone()[0]
    if existing_cnt > 0 or not EXPORT_PATH.exists():
        return

    try:
        payload = json.loads(EXPORT_PATH.read_text(encoding="utf-8"))
        dates = payload.get("dates", [])
        stock_daily = payload.get("stock_daily", {})
        sectors = payload.get("sectors", [])
        if not dates or not stock_daily:
            return

        meta_map: Dict[str, Tuple[str, str]] = {}
        for sec in sectors:
            for st in sec.get("stocks", []):
                meta_map[st["code"]] = (st.get("name", st["code"]), st.get("market", "TWSE"))

        rows_to_insert = []
        for idx, d in enumerate(dates):
            for code, arrs in stock_daily.items():
                name, market = meta_map.get(code, (code, "TWSE"))
                cp = arrs["c"][idx]
                chg = arrs["p"][idx]
                f_amt = float(arrs["f"][idx]) * 10000.0
                t_amt = float(arrs["t"][idx]) * 10000.0
                d_amt = float(arrs["d"][idx]) * 10000.0
                tot_amt = float(arrs["a"][idx]) * 10000.0
                eff_p = cp if (cp and cp > 0) else 1.0
                rows_to_insert.append(
                    (
                        d,
                        code,
                        name,
                        market,
                        cp,
                        cp,
                        chg,
                        int(round(f_amt / eff_p)),
                        int(round(t_amt / eff_p)),
                        int(round(d_amt / eff_p)),
                        int(round(tot_amt / eff_p)),
                        f_amt,
                        t_amt,
                        d_amt,
                        tot_amt,
                    )
                )

        now_str = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        with conn:
            conn.executemany(
                """
                INSERT OR REPLACE INTO daily_stock_flow (
                    date, code, name, market, close_price, vwap_price, change_price,
                    foreign_shares, trust_shares, dealer_shares, total_shares,
                    foreign_amt, trust_amt, dealer_amt, total_amt
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows_to_insert,
            )
            conn.executemany(
                "INSERT OR REPLACE INTO synced_dates (date, twse_count, tpex_count, synced_at) VALUES (?, ?, ?, ?)",
                [(d, len(stock_daily), 0, now_str) for d in dates],
            )
        logging.info("Seeded SQLite from existing %s (%d trading dates, %d stocks).", EXPORT_PATH.name, len(dates), len(stock_daily))
    except Exception as exc:
        logging.warning("Could not seed SQLite from %s: %s", EXPORT_PATH, exc)


def main() -> None:
    parser = argparse.ArgumentParser(description="Update TWSE/TPEx institutional flow data.")
    parser.add_argument(
        "--recompute-only",
        action="store_true",
        help="Re-export market_flow.json from existing SQLite data without network calls.",
    )
    parser.add_argument(
        "--days",
        type=int,
        default=RAW_LOOKBACK_TRADING_DAYS,
        help="Number of raw trading days to maintain in history (default: 85).",
    )
    args = parser.parse_args()

    setup_logging()
    conn = sqlite3.connect(DB_PATH)
    try:
        init_db(conn)
        seed_db_from_exported_json(conn)
        if not args.recompute_only:
            existing_dates = [
                r[0] for r in conn.execute("SELECT date FROM synced_dates ORDER BY date ASC").fetchall()
            ]
            target_dates = discover_trading_dates(
                target_count=args.days,
                existing_dates=existing_dates,
            )
            logging.info(
                "Discovered %d official trading dates: %s .. %s",
                len(target_dates),
                target_dates[0],
                target_dates[-1],
            )
            sync_missing_dates(conn, target_dates)
        export_frontend_json(conn)
    finally:
        conn.close()


if __name__ == "__main__":
    main()
