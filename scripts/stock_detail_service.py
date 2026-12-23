#!/usr/bin/env python3
"""
Individual Stock Deep-Dive Data Aggregator & Cache Service.

Combines:
  1. FinMind `TaiwanStockPER` (5Y official daily PER, PBR, dividend yield)
  2. FinMind `TaiwanStockMonthRevenue` (4Y official monthly revenue -> MoM%, YoY%)
  3. FinMind `TaiwanStockFinancialStatements` (5Y quarterly EPS, Revenue, Margins)
  4. `yfinance` (`auto_adjust=False` 5Y unadjusted daily prices + fundamental ratios: ROE, Forward PE, Market Cap, 52W High/Low, Debt/Equity)
  5. Google News Taiwan RSS (`hl=zh-TW&gl=TW&ceid=TW:zh-Hant` real-time Traditional Chinese news)
  6. Local SQLite `daily_stock_flow` (85-trading-day Foreign / Trust / Dealer daily net buy/sell flows)

Cached in SQLite table `stock_detail_cache` (default TTL: 4 hours).
"""

from __future__ import annotations

import concurrent.futures
import datetime as dt
import email.utils
import json
import math
import re
import sqlite3
import time
import urllib.parse
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import requests
import yfinance as yf

BASE_DIR = Path(__file__).resolve().parent.parent
DB_PATH = BASE_DIR / "data" / "market_data.db"
CONFIG_PATH = BASE_DIR / "config" / "sectors.json"

FINMIND_URL = "https://api.finmindtrade.com/api/v4/data"
CACHE_TTL_SECONDS = 4 * 3600
HTTP_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    )
}


def _clean_num(val: Any, digits: int = 2) -> Optional[float]:
    if val is None:
        return None
    try:
        f = float(val)
        if math.isnan(f) or math.isinf(f):
            return None
        return round(f, digits)
    except (ValueError, TypeError):
        return None


def _ensure_cache_table(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS stock_detail_cache (
            code TEXT PRIMARY KEY,
            fetched_at REAL NOT NULL,
            payload TEXT NOT NULL
        )
        """
    )
    conn.commit()


def _lookup_stock_meta(conn: sqlite3.Connection, code: str) -> Dict[str, Any]:
    row = conn.execute(
        "SELECT name, market, close_price, change_price FROM daily_stock_flow WHERE code = ? ORDER BY date DESC LIMIT 1",
        (code,),
    ).fetchone()
    name = row[0] if row else code
    market = row[1] if row else "TWSE"
    last_close = row[2] if row else None
    last_chg = row[3] if row else None

    sectors_belong: List[Dict[str, Any]] = []
    if CONFIG_PATH.exists():
        try:
            cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            for sec in cfg.get("sectors", []):
                codes = [st["code"] for st in sec.get("stocks", [])]
                if code in codes:
                    sectors_belong.append(
                        {
                            "id": sec["id"],
                            "name": sec["name"],
                            "category": sec["category"],
                            "peers": sec.get("stocks", []),
                        }
                    )
        except Exception:
            pass

    return {
        "code": code,
        "name": name,
        "market": market,
        "yf_symbol": f"{code}.TWO" if market == "TPEX" else f"{code}.TW",
        "last_close": last_close,
        "last_chg": last_chg,
        "sectors": sectors_belong,
    }


def _fetch_finmind(dataset: str, code: str, start_date: str) -> List[Dict[str, Any]]:
    try:
        resp = requests.get(
            FINMIND_URL,
            params={"dataset": dataset, "data_id": code, "start_date": start_date},
            headers=HTTP_HEADERS,
            timeout=15,
        )
        if resp.status_code == 200:
            js = resp.json()
            return js.get("data", []) or []
    except Exception:
        pass
    return []


def _calc_tw_limit_prices(prev_close: float) -> Tuple[float, float]:
    """Approximate TWSE/TPEx +-10% daily price limits."""
    return round(prev_close * 1.10, 2), round(prev_close * 0.90, 2)


def _fetch_yfinance(
    yf_symbol: str, alt_symbol: str
) -> Tuple[Dict[str, Any], Dict[str, float], List[List[Any]], Dict[str, Any]]:
    """Return (info_dict, {iso_date: unadjusted_close}, ohlcv_5y, intraday_dict)."""
    for sym in (yf_symbol, alt_symbol):
        try:
            tk = yf.Ticker(sym)
            hist = tk.history(period="5y", auto_adjust=False)
            price_map: Dict[str, float] = {}
            ohlcv_5y: List[List[Any]] = []
            if not hist.empty and "Close" in hist:
                for ts, row in hist.iterrows():
                    cp = _clean_num(row.get("Close"), 2)
                    if cp is None or cp <= 0:
                        continue
                    iso_d = ts.strftime("%Y-%m-%d")
                    op = _clean_num(row.get("Open"), 2) or cp
                    hi = _clean_num(row.get("High"), 2) or cp
                    lo = _clean_num(row.get("Low"), 2) or cp
                    vol_sh = row.get("Volume")
                    vol_lots = int(round(float(vol_sh) / 1000.0)) if (vol_sh and not math.isnan(float(vol_sh))) else 0
                    price_map[iso_d] = cp
                    ohlcv_5y.append([iso_d, op, hi, lo, cp, vol_lots])

            # Fetch 1-minute intraday bars (last 5 trading days -> pick latest trading day + prev_close)
            intraday: Dict[str, Any] = {}
            try:
                m1 = tk.history(period="5d", interval="1m", auto_adjust=False)
                if not m1.empty and "Close" in m1:
                    day_groups: Dict[str, List[Tuple[str, Any]]] = {}
                    for ts, row in m1.iterrows():
                        d_str = ts.strftime("%Y-%m-%d")
                        t_str = ts.strftime("%H:%M")
                        day_groups.setdefault(d_str, []).append((t_str, row))
                    sorted_days = sorted(day_groups.keys())
                    if sorted_days:
                        target_day = sorted_days[-1]
                        prev_close = None
                        if len(ohlcv_5y) >= 2 and ohlcv_5y[-1][0] == target_day:
                            prev_close = ohlcv_5y[-2][4]
                        elif len(ohlcv_5y) >= 1 and ohlcv_5y[-1][0] < target_day:
                            prev_close = ohlcv_5y[-1][4]
                        elif len(sorted_days) >= 2:
                            prev_rows = day_groups[sorted_days[-2]]
                            prev_close = _clean_num(prev_rows[-1][1].get("Close"), 2)

                        bars: List[List[Any]] = []
                        cum_pv = 0.0
                        cum_v = 0.0
                        for t_str, r in day_groups[target_day]:
                            p = _clean_num(r.get("Close"), 2)
                            if p is None or p <= 0:
                                continue
                            v_sh = r.get("Volume")
                            v_num = float(v_sh) if (v_sh and not math.isnan(float(v_sh)) and float(v_sh) > 0) else 0.0
                            cum_pv += p * v_num
                            cum_v += v_num
                            vwap = round(cum_pv / cum_v, 2) if cum_v > 0 else p
                            v_lots = int(round(v_num / 1000.0))
                            bars.append([t_str, p, vwap, v_lots])

                        # Append 13:30 closing call auction if daily close exists for target_day
                        if bars and target_day in price_map and bars[-1][0] < "13:30":
                            official_close = price_map[target_day]
                            last_vwap = bars[-1][2]
                            bars.append(["13:30", official_close, last_vwap, 0])

                        if not prev_close and bars:
                            prev_close = bars[0][1]
                        lim_up, lim_dn = _calc_tw_limit_prices(prev_close) if prev_close else (None, None)
                        intraday = {
                            "date": target_day,
                            "prev_close": prev_close,
                            "limit_up": lim_up,
                            "limit_down": lim_dn,
                            "bars": bars,
                        }
            except Exception:
                intraday = {}

            info = {}
            try:
                info = tk.info or {}
            except Exception:
                info = {}
            if price_map or info:
                return info, price_map, ohlcv_5y, intraday
        except Exception:
            continue
    return {}, {}, [], {}


def _fetch_google_news_tw(code: str, name: str) -> List[Dict[str, str]]:
    clean_name = name.replace("*", "").strip()
    query = urllib.parse.quote(f"{code} {clean_name}")
    url = f"https://news.google.com/rss/search?q={query}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant"
    items_out: List[Dict[str, Any]] = []
    try:
        resp = requests.get(url, headers=HTTP_HEADERS, timeout=10)
        if resp.status_code != 200:
            return []
        root = ET.fromstring(resp.content)
        for item in root.findall("./channel/item"):
            raw_title = (item.findtext("title") or "").strip()
            link = (item.findtext("link") or "").strip()
            pub_raw = (item.findtext("pubDate") or "").strip()
            source = (item.findtext("source") or "").strip()

            # Strip trailing " - Source" from Google News title
            title = raw_title
            if source and title.endswith(f" - {source}"):
                title = title[: -len(f" - {source}")].strip()
            elif " - " in title:
                parts = title.rsplit(" - ", 1)
                if not source:
                    source = parts[1].strip()
                title = parts[0].strip()

            ts = 0.0
            pub_str = pub_raw
            if pub_raw:
                try:
                    dt_obj = email.utils.parsedate_to_datetime(pub_raw)
                    ts = dt_obj.timestamp()
                    tw_dt = dt_obj.astimezone(dt.timezone(dt.timedelta(hours=8)))
                    pub_str = tw_dt.strftime("%Y-%m-%d %H:%M")
                except Exception:
                    pass

            if title and link:
                items_out.append(
                    {
                        "title": title,
                        "source": source or "財經新聞",
                        "published_at": pub_str,
                        "_ts": ts,
                        "url": link,
                    }
                )
    except Exception:
        return []

    items_out.sort(key=lambda x: x["_ts"], reverse=True)
    # Deduplicate near-identical titles
    seen_titles = set()
    deduped = []
    for it in items_out:
        norm = re.sub(r"\s+", "", it["title"])[:28]
        if norm in seen_titles:
            continue
        seen_titles.add(norm)
        deduped.append(
            {
                "title": it["title"],
                "source": it["source"],
                "published_at": it["published_at"],
                "url": it["url"],
            }
        )
        if len(deduped) >= 22:
            break
    return deduped


def _quarter_release_date(q_date_str: str) -> str:
    """Approximate statutory Taiwan IFRS financial statement deadline for quarter end."""
    y, m, _ = map(int, q_date_str.split("-"))
    if m == 3:
        return f"{y:04d}-05-15"
    if m == 6:
        return f"{y:04d}-08-14"
    if m == 9:
        return f"{y:04d}-11-14"
    return f"{y + 1:04d}-03-31"


def _quarter_label(q_date_str: str) -> str:
    y, m, _ = map(int, q_date_str.split("-"))
    q = {3: 1, 6: 2, 9: 3, 12: 4}.get(m, (m - 1) // 3 + 1)
    return f"{y}Q{q}"


def _build_quarterly_fundamentals(fin_rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    by_date: Dict[str, Dict[str, float]] = {}
    for r in fin_rows:
        d = r.get("date")
        t = r.get("type")
        v = r.get("value")
        if not d or not t or v is None:
            continue
        by_date.setdefault(d, {})[t] = float(v)

    quarters = []
    sorted_dates = sorted(by_date.keys())
    for idx, d in enumerate(sorted_dates):
        m = by_date[d]
        rev = m.get("Revenue")
        gp = m.get("GrossProfit")
        op = m.get("OperatingIncome")
        ni = m.get("EquityAttributableToOwnersOfParent", m.get("IncomeAfterTaxes"))
        eps = m.get("EPS")

        gross_margin = (gp / rev * 100.0) if (rev and rev > 0 and gp is not None) else None
        op_margin = (op / rev * 100.0) if (rev and rev > 0 and op is not None) else None
        net_margin = (ni / rev * 100.0) if (rev and rev > 0 and ni is not None) else None

        # Compute 4-quarter rolling TTM EPS
        ttm_eps = None
        if idx >= 3:
            last4 = [by_date[sorted_dates[k]].get("EPS") for k in range(idx - 3, idx + 1)]
            if all(v is not None for v in last4):
                ttm_eps = sum(last4)  # type: ignore[arg-type]

        # YoY EPS & Revenue comparison (4 quarters back)
        eps_yoy = None
        rev_yoy = None
        prev_label = _quarter_label(d)
        target_prev_q = f"{int(d[:4]) - 1}{prev_label[4:]}"
        for pd_str in sorted_dates[:idx]:
            if _quarter_label(pd_str) == target_prev_q:
                pm = by_date[pd_str]
                p_eps = pm.get("EPS")
                p_rev = pm.get("Revenue")
                if eps is not None and p_eps and abs(p_eps) > 0.01:
                    eps_yoy = (eps - p_eps) / abs(p_eps) * 100.0
                if rev is not None and p_rev and p_rev > 0:
                    rev_yoy = (rev - p_rev) / p_rev * 100.0
                break

        quarters.append(
            {
                "date": d,
                "quarter": _quarter_label(d),
                "release_date": _quarter_release_date(d),
                "revenue_yi": _clean_num(rev / 1e8, 2) if rev is not None else None,
                "op_income_yi": _clean_num(op / 1e8, 2) if op is not None else None,
                "net_income_yi": _clean_num(ni / 1e8, 2) if ni is not None else None,
                "eps": _clean_num(eps, 2),
                "ttm_eps": _clean_num(ttm_eps, 2),
                "gross_margin": _clean_num(gross_margin, 2),
                "op_margin": _clean_num(op_margin, 2),
                "net_margin": _clean_num(net_margin, 2),
                "eps_yoy": _clean_num(eps_yoy, 2),
                "rev_yoy": _clean_num(rev_yoy, 2),
            }
        )
    return quarters


def _build_monthly_revenue(rev_rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    by_ym: Dict[Tuple[int, int], float] = {}
    for r in rev_rows:
        ry = r.get("revenue_year")
        rm = r.get("revenue_month")
        val = r.get("revenue")
        if ry and rm and val is not None:
            by_ym[(int(ry), int(rm))] = float(val)

    sorted_keys = sorted(by_ym.keys())
    out = []
    for y, m in sorted_keys:
        val = by_ym[(y, m)]
        prev_m_key = (y - 1, 12) if m == 1 else (y, m - 1)
        prev_y_key = (y - 1, m)
        mom = None
        yoy = None
        if prev_m_key in by_ym and by_ym[prev_m_key] > 0:
            mom = (val - by_ym[prev_m_key]) / by_ym[prev_m_key] * 100.0
        if prev_y_key in by_ym and by_ym[prev_y_key] > 0:
            yoy = (val - by_ym[prev_y_key]) / by_ym[prev_y_key] * 100.0

        # Cumulative YTD YoY
        ytd_cur = [by_ym.get((y, km)) for km in range(1, m + 1)]
        ytd_old = [by_ym.get((y - 1, km)) for km in range(1, m + 1)]
        ytd_yoy = None
        if all(v is not None for v in ytd_cur) and all(v is not None for v in ytd_old):
            s_cur = sum(ytd_cur)  # type: ignore[arg-type]
            s_old = sum(ytd_old)  # type: ignore[arg-type]
            if s_old > 0:
                ytd_yoy = (s_cur - s_old) / s_old * 100.0

        out.append(
            {
                "ym": f"{y:04d}-{m:02d}",
                "revenue_yi": _clean_num(val / 1e8, 3),
                "mom_pct": _clean_num(mom, 2),
                "yoy_pct": _clean_num(yoy, 2),
                "ytd_yoy_pct": _clean_num(ytd_yoy, 2),
            }
        )
    return out[-30:]  # Keep latest 30 months


def _build_valuation_series(
    price_map: Dict[str, float],
    per_rows: List[Dict[str, Any]],
    quarters: List[Dict[str, Any]],
    local_prices: Dict[str, float],
) -> List[Dict[str, Any]]:
    merged_prices = dict(price_map)
    for d, cp in local_prices.items():
        if cp and cp > 0:
            merged_prices[d] = cp

    per_map: Dict[str, Tuple[Optional[float], Optional[float], Optional[float]]] = {}
    for r in per_rows:
        d = r.get("date")
        if not d:
            continue
        pe = _clean_num(r.get("PER"), 2)
        pbr = _clean_num(r.get("PBR"), 2)
        dy = _clean_num(r.get("dividend_yield"), 2)
        if pe is not None and pe <= 0:
            pe = None
        per_map[d] = (pe, pbr, dy)

    # Build step-function TTM EPS lookup from quarterly statements
    q_ttm_steps = [
        (q["release_date"], q["ttm_eps"])
        for q in quarters
        if q.get("ttm_eps") is not None
    ]
    q_ttm_steps.sort(key=lambda x: x[0])

    all_dates = sorted(set(merged_prices.keys()) | set(per_map.keys()))
    series_out = []
    last_pbr = None
    last_dy = None

    for d in all_dates:
        cp = merged_prices.get(d)
        if cp is None or cp <= 0:
            continue
        pe, pbr, dy = per_map.get(d, (None, None, None))
        if pbr is not None:
            last_pbr = pbr
        if dy is not None:
            last_dy = dy

        # Find latest released quarterly TTM EPS as of date `d`
        stmt_ttm = None
        for rel_d, t_eps in q_ttm_steps:
            if rel_d <= d:
                stmt_ttm = t_eps
            else:
                break

        # Prefer official step TTM EPS for clean step-function river bands; fallback to Close / PER
        implied_ttm = (cp / pe) if (pe and pe > 0) else None
        eff_ttm = stmt_ttm if (stmt_ttm is not None and stmt_ttm > 0) else implied_ttm
        eff_pe = pe if (pe and pe > 0) else ((cp / eff_ttm) if (eff_ttm and eff_ttm > 0) else None)

        series_out.append(
            {
                "d": d,
                "c": _clean_num(cp, 2),
                "pe": _clean_num(eff_pe, 2),
                "eps": _clean_num(eff_ttm, 2),
                "pb": last_pbr,
                "dy": last_dy,
            }
        )
    return series_out


def get_stock_detail(code: str, force_refresh: bool = False) -> Dict[str, Any]:
    code = code.strip().upper()
    conn = sqlite3.connect(DB_PATH)
    try:
        _ensure_cache_table(conn)
        meta = _lookup_stock_meta(conn, code)

        # Load 85-day institutional history from our local SQLite DB (always live)
        inst_rows = conn.execute(
            """
            SELECT date, close_price, change_price, foreign_amt, trust_amt, dealer_amt, total_amt
            FROM daily_stock_flow
            WHERE code = ?
            ORDER BY date ASC
            """,
            (code,),
        ).fetchall()

        local_prices: Dict[str, float] = {}
        inst_history = []
        for d, cp, chg, f_a, t_a, d_a, tot_a in inst_rows:
            if cp and cp > 0:
                local_prices[d] = round(float(cp), 2)
            inst_history.append(
                {
                    "d": d,
                    "c": _clean_num(cp, 2),
                    "chg": _clean_num(chg, 2),
                    "f": _clean_num(f_a / 1e8, 3),   # 億元
                    "t": _clean_num(t_a / 1e8, 3),
                    "dl": _clean_num(d_a / 1e8, 3),
                    "tot": _clean_num(tot_a / 1e8, 3),
                }
            )

        if not force_refresh:
            cached = conn.execute(
                "SELECT fetched_at, payload FROM stock_detail_cache WHERE code = ?",
                (code,),
            ).fetchone()
            now_tw = dt.datetime.now()
            is_market_open = (
                now_tw.weekday() < 5
                and dt.time(9, 0) <= now_tw.time() <= dt.time(13, 40)
            )
            eff_ttl = 120 if is_market_open else CACHE_TTL_SECONDS
            if cached and (time.time() - float(cached[0])) < eff_ttl:
                payload = json.loads(cached[1])
                if "ohlcv_5y" in payload and "intraday" in payload:
                    payload["institutional"] = inst_history
                    payload["sectors"] = meta["sectors"]
                    return payload

        today = dt.date.today()
        five_years_ago = (today - dt.timedelta(days=365 * 5 + 45)).isoformat()
        four_years_ago = (today - dt.timedelta(days=365 * 4)).isoformat()
        alt_yf = f"{code}.TW" if meta["yf_symbol"].endswith(".TWO") else f"{code}.TWO"

        with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
            fut_per = pool.submit(_fetch_finmind, "TaiwanStockPER", code, five_years_ago)
            fut_rev = pool.submit(_fetch_finmind, "TaiwanStockMonthRevenue", code, four_years_ago)
            fut_fin = pool.submit(_fetch_finmind, "TaiwanStockFinancialStatements", code, five_years_ago)
            fut_yf = pool.submit(_fetch_yfinance, meta["yf_symbol"], alt_yf)
            fut_news = pool.submit(_fetch_google_news_tw, code, meta["name"])

            per_rows = fut_per.result()
            rev_rows = fut_rev.result()
            fin_rows = fut_fin.result()
            yf_info, price_map, ohlcv_5y, intraday = fut_yf.result()
            news_list = fut_news.result()

        # Patch intraday prev_close / 13:30 close from official TWSE/TPEx SQLite if available
        if intraday and inst_rows:
            last_db_d, last_db_cp, last_db_chg = inst_rows[-1][0], inst_rows[-1][1], inst_rows[-1][2]
            if intraday.get("date") == last_db_d and last_db_cp and last_db_chg is not None:
                exact_prev = round(float(last_db_cp) - float(last_db_chg), 2)
                if exact_prev > 0:
                    intraday["prev_close"] = exact_prev
                    intraday["limit_up"], intraday["limit_down"] = _calc_tw_limit_prices(exact_prev)

        quarters = _build_quarterly_fundamentals(fin_rows)
        monthly_rev = _build_monthly_revenue(rev_rows)
        val_series = _build_valuation_series(price_map, per_rows, quarters, local_prices)

        latest_val = val_series[-1] if val_series else {}
        latest_q = quarters[-1] if quarters else {}

        # Extract quality & quote metrics from yfinance + FinMind official values
        cur_price = meta["last_close"] or latest_val.get("c") or _clean_num(yf_info.get("currentPrice"), 2)
        cur_chg = meta["last_chg"]
        cur_pe = latest_val.get("pe") or _clean_num(yf_info.get("trailingPE"), 2)
        fwd_pe = _clean_num(yf_info.get("forwardPE"), 2)
        cur_pb = latest_val.get("pb") or _clean_num(yf_info.get("priceToBook"), 2)
        cur_dy = latest_val.get("dy")
        if cur_dy is None and yf_info.get("dividendYield") is not None:
            raw_dy = float(yf_info["dividendYield"])
            cur_dy = _clean_num(raw_dy * 100.0 if raw_dy < 0.4 else raw_dy, 2)

        roe_pct = (
            _clean_num(float(yf_info["returnOnEquity"]) * 100.0, 2)
            if yf_info.get("returnOnEquity") is not None
            else None
        )
        # Convert debtToEquity (D/E * 100) to approximate Debt-to-Assets ratio D/(D+E) if present
        debt_to_eq = _clean_num(yf_info.get("debtToEquity"), 1)
        debt_ratio_pct = None
        if debt_to_eq is not None and debt_to_eq >= 0:
            de = debt_to_eq / 100.0
            debt_ratio_pct = _clean_num((de / (1.0 + de)) * 100.0, 1)

        gross_m = latest_q.get("gross_margin") or (
            _clean_num(float(yf_info["grossMargins"]) * 100.0, 2)
            if yf_info.get("grossMargins") is not None
            else None
        )
        op_m = latest_q.get("op_margin") or (
            _clean_num(float(yf_info["operatingMargins"]) * 100.0, 2)
            if yf_info.get("operatingMargins") is not None
            else None
        )
        net_m = latest_q.get("net_margin") or (
            _clean_num(float(yf_info["profitMargins"]) * 100.0, 2)
            if yf_info.get("profitMargins") is not None
            else None
        )

        mcap_yi = (
            _clean_num(float(yf_info["marketCap"]) / 1e8, 1)
            if yf_info.get("marketCap")
            else None
        )

        # Compute 52-week high/low from unadjusted valuation series (last ~252 trading days)
        last_1y_prices = [pt["c"] for pt in val_series[-252:] if pt.get("c")]
        high_52w = max(last_1y_prices) if last_1y_prices else _clean_num(yf_info.get("fiftyTwoWeekHigh"), 2)
        low_52w = min(last_1y_prices) if last_1y_prices else _clean_num(yf_info.get("fiftyTwoWeekLow"), 2)

        payload = {
            "ok": True,
            "code": code,
            "name": meta["name"],
            "market": meta["market"],
            "symbol": meta["yf_symbol"],
            "fetched_at": dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "sectors": meta["sectors"],
            "quote": {
                "price": cur_price,
                "change": _clean_num(cur_chg, 2),
                "change_pct": (
                    _clean_num((cur_chg / (cur_price - cur_chg)) * 100.0, 2)
                    if (cur_price and cur_chg is not None and (cur_price - cur_chg) > 0)
                    else None
                ),
                "market_cap_yi": mcap_yi,
                "high_52w": high_52w,
                "low_52w": low_52w,
                "current_pe": cur_pe,
                "forward_pe": fwd_pe,
                "pbr": cur_pb,
                "dividend_yield": cur_dy,
                "ttm_eps": latest_val.get("eps") or latest_q.get("ttm_eps"),
            },
            "quality": {
                "roe_pct": roe_pct,
                "debt_ratio_pct": debt_ratio_pct,
                "debt_to_equity": debt_to_eq,
                "gross_margin": gross_m,
                "op_margin": op_m,
                "net_margin": net_m,
                "pbr": cur_pb,
                "dividend_yield": cur_dy,
            },
            "valuation_series": val_series,
            "ohlcv_5y": ohlcv_5y,
            "intraday": intraday,
            "quarterly": quarters[-16:],  # Last 4 years (16 quarters)
            "monthly_revenue": monthly_rev,
            "news": news_list,
            "institutional": inst_history,
        }

        conn.execute(
            "INSERT OR REPLACE INTO stock_detail_cache (code, fetched_at, payload) VALUES (?, ?, ?)",
            (code, time.time(), json.dumps(payload, ensure_ascii=False, separators=(",", ":"))),
        )
        conn.commit()
        return payload
    finally:
        conn.close()


if __name__ == "__main__":
    import sys

    test_code = sys.argv[1] if len(sys.argv) > 1 else "2548"
    res = get_stock_detail(test_code, force_refresh=True)
    print(
        f"Code={res['code']} {res['name']} ({res['symbol']}) | price={res['quote']['price']} PE={res['quote']['current_pe']} "
        f"| ohlcv_5y={len(res['ohlcv_5y'])} intraday={len(res['intraday'].get('bars', []))} "
        f"| quarters={len(res['quarterly'])} months={len(res['monthly_revenue'])} news={len(res['news'])}"
    )
