"""GitHub Actions/手動用: yfinance → Neon market スキーマ更新。

純関数（map_*）は network 非依存で fixture テスト可能。IO(fetch/upsert)は下部。
--prices: 日次 EOD 株価バッチ＋info(marketCap/per/pbr)。
--financials: 週次 財務(yfinance)。既存 source='edinet' 行は upsert で保護。
"""
from __future__ import annotations
import math
import os
import sys
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

# yfinance 財務ラベル → schema 列名（欠損はそのまま None）。
# ⚠ ラベルは tests/fixtures/yf_financials_sample.json（実物の録音）と突き合わせること。
#   2026-08-25 まで "Total Current Assets" 等の**存在しないラベル**を書いていて、流動資産・流動負債・
#   固定負債が全 yfinance 行で null のまま1ヶ月気づかなかった（架空ラベルのテストは緑だった）。
#   旧版 yfinance の "Total ..." 表記は版ずれの予備として残す（同じ列へ落ちる・両方来ることはない）。
YF_TO_SCHEMA = {
    "Current Assets": "current_assets",
    "Total Current Assets": "current_assets",                                   # 旧ラベル
    "Total Non Current Assets": "non_current_assets",
    "Current Liabilities": "current_liabilities",
    "Total Current Liabilities": "current_liabilities",                         # 旧ラベル
    "Total Non Current Liabilities Net Minority Interest": "non_current_liabilities",
    "Total Non Current Liabilities": "non_current_liabilities",                 # 旧ラベル
    "Stockholders Equity": "net_assets",
    "Total Revenue": "net_sales",
    "Gross Profit": "gross_profit",
    "Operating Income": "operating_income",
    "Pretax Income": "income_before_taxes",
    "Net Income": "net_income",
    "Operating Cash Flow": "operating_cf",
    "Investing Cash Flow": "investing_cf",
    "Financing Cash Flow": "financing_cf",
    "Beginning Cash Position": "cf_cash_start",
    "End Cash Position": "cf_cash_end",
}

# 財務諸表の通貨が株価の通貨と違う銘柄。画面は finance-rules.js の FIN_CURRENCY で単位を読み替える。
FIN_CURRENCY = {"STLA": "EUR", "SPOT": "EUR"}


def warn_fin_currency(ticker, info):
    """表に無い「決算の通貨だけ違う」銘柄が入ってきたら知らせる（ユーロの額が「億ドル」と出るのを防ぐ）。"""
    cur, fin = info.get("currency"), info.get("financialCurrency")
    if cur and fin and fin != cur and FIN_CURRENCY.get(ticker) != fin:
        print(f"::warning::{ticker}: 財務は {fin} 建て（株価は {cur}）。FIN_CURRENCY に足すまで単位が誤って出る",
              file=sys.stderr)
        return True
    return False


# 中断耐性: 成功件数がこの倍数に達するたびに中間 commit（GHA timeout 等での kill でも
# 完了分は永続化。upsert は冪等なので部分 commit は安全）。
_COMMIT_EVERY = 25

_FIN_COLS = (
    "current_assets", "non_current_assets", "current_liabilities",
    "non_current_liabilities", "net_assets", "net_sales", "gross_profit",
    "operating_income", "ordinary_income", "income_before_taxes", "net_income",
    "operating_cf", "investing_cf", "financing_cf", "cf_cash_start", "cf_cash_end",
)


def _finite(v):
    try:
        f = float(v)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def map_ohlcv_rows(ticker: str, hist: list[dict]) -> list[tuple]:
    out = []
    for h in hist:
        o, hi, lo, c = _finite(h.get("open")), _finite(h.get("high")), _finite(h.get("low")), _finite(h.get("close"))
        if None in (o, hi, lo, c):
            continue
        vol = _finite(h.get("volume")) or 0
        out.append((ticker, h["date"], o, hi, lo, c, int(vol)))
    return out


# 取引が終わって値が固まる時刻（現地）。日本は 15:30 終了、米国は 16:00 終了に、配信の遅れの余裕を足す。
_SETTLED_JP = (ZoneInfo("Asia/Tokyo"), time(16, 0))
_SETTLED_US = (ZoneInfo("America/New_York"), time(16, 30))


def drop_unfinished(ticker: str, rows: list[tuple], now: datetime | None = None) -> list[tuple]:
    """まだ終わっていない日の足を除く（画面は「終値」「前日比」「出来高倍率」として出すため）。

    定期実行は UTC 21:00 の予約でも GitHub の都合で 22〜03 時に始まることが多く、JST 9 時を過ぎると
    日本株は場中の値を当日の終値として書いていた（2026-12-25 に本番で確認＝7203.T の当日の出来高が
    通常の約1割・出来高倍率の中央値 0.1）。手動で起こした時の米国株も同じ。
    """
    tz, settled = _SETTLED_JP if str(ticker).endswith(".T") else _SETTLED_US
    local = (now or datetime.now(timezone.utc)).astimezone(tz)
    last = local.date() if local.time() >= settled else local.date() - timedelta(days=1)
    return [r for r in rows if r[1] <= last.isoformat()]


def drop_broken(ticker: str, rows: list[tuple]) -> list[tuple]:
    """0 以下の株価を含む応答から、信じてよい行だけを残す（保存済みの良い値を壊さないため）。

    ・終値が 0 以下 … 調整の計算そのものが壊れている。その前後に紛れる「正だが誤った値」も見分けられない
      ので、最後におかしい日とそれより前は全部捨てる（1321.T の全期間は 2009-01-05〜2015-07-07 の
      1,348 日が負で、2014 年には本来の約 1/30 の正の値も混じる。2026-12-25 に確認）。
    ・始値・高値・安値だけが 0 以下 … その日の足だけの欠け（8766.T 2003-08-15 など）なので、その日だけ捨てる。
    捨てた日は書かない＝保存済みの値が残る。
    """
    bad = max((r[1] for r in rows if r[5] <= 0), default=None)
    if bad is not None:
        kept = [r for r in rows if r[1] > bad]
        print(f"::warning::{ticker}: 取得元の終値が 0 以下（〜{bad}）。そこまでの {len(rows) - len(kept)} 日は書かない",
              file=sys.stderr)
        rows = kept
    return [r for r in rows if min(r[2:6]) > 0]


def usable_rows(ticker: str, hist: list[dict]) -> list[tuple]:
    """取得した足 → 書いてよい行。日次・取り直し・--backfill のどれもここを通す。"""
    return drop_unfinished(ticker, drop_broken(ticker, map_ohlcv_rows(ticker, hist)))


def map_info_fields(info: dict) -> dict:
    per = info.get("trailingPE")
    if per is None:
        per = info.get("forwardPE")
    return {
        "market_cap": _finite(info.get("marketCap")),
        "per": _finite(per),
        "pbr": _finite(info.get("priceToBook")),
    }


# market.financials_annual は **百万単位**（百万円/百万ドル・investment.db financial_data_v2 と 1:1）。
# yfinance は生の通貨単位（円/ドル）を返すので必ず割る。2026-08-25 までこの換算が無く、
# 333行/146銘柄が100万倍で入りチャートが「39918854.0兆円」を描いた（表示側は単位規約どおり動いていた）。
_MILLION = 1_000_000.0
# 換算後の上限（百万単位）。1e9 百万＝1000兆円/1兆ドルはどの企業も到達しない＝超えていたら
# 「生単位が漏れた」以外に説明がつかないので、書かずに落とす（loud-fail・該当銘柄は WARN で skip）。
_RAW_LEAK_LIMIT = 1e9


def map_financials_rows(ticker: str, fin: dict) -> list[tuple]:
    rows = []
    for fy, items in fin.items():
        vals = {col: None for col in _FIN_COLS}
        for label, v in items.items():
            col = YF_TO_SCHEMA.get(label)
            if not col:
                continue
            f = _finite(v)
            vals[col] = None if f is None else f / _MILLION
        if all(v is None for v in vals.values()):
            continue        # 中身の無い年度（古い列の空欄）は行を作らない
        leaked = [(c, x) for c, x in vals.items() if x is not None and abs(x) >= _RAW_LEAK_LIMIT]
        if leaked:
            raise ValueError(f"{ticker} FY{fy}: 百万換算後も桁違い（生単位の漏れ？）: {leaked[:3]}")
        rows.append((ticker, int(fy), "FY", *[vals[c] for c in _FIN_COLS], "yfinance"))
    return rows


def fetch_prices(tickers, download_fn=None, period="10d"):
    if download_fn is None:
        import yfinance as yf
        def download_fn(tks):
            df = yf.download(tks, period=period, group_by="ticker", threads=True,
                             progress=False, auto_adjust=True)
            out = {}
            for tk in tks:
                try:
                    # 銘柄が1つでも新しい yfinance は (銘柄, 項目) の2段の列で返す（1段の版もある）。
                    # 件数で見分けると1銘柄の取得が必ず空になるので、列の段数で見分ける。
                    sub = df[tk] if getattr(df.columns, "nlevels", 1) > 1 else df
                    hist = []
                    for idx, row in sub.dropna().iterrows():
                        hist.append({"date": idx.strftime("%Y-%m-%d"),
                                     "open": row["Open"], "high": row["High"],
                                     "low": row["Low"], "close": row["Close"],
                                     "volume": row.get("Volume", 0)})
                except Exception as e:  # noqa: BLE001 - 部分/空フレームで1銘柄が KeyError 等でも他銘柄を継続
                    print(f"[WARN] fetch_prices reshape {tk}: {e}", file=sys.stderr)
                    hist = []
                out[tk] = hist
            return out
    return download_fn(tickers)


def upsert_ohlcv(conn, rows):
    if not rows:
        return 0
    with conn.cursor() as cur:
        cur.executemany(
            "INSERT INTO market.ohlcv (ticker,date,open,high,low,close,volume) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (ticker,date) DO UPDATE SET "
            "open=EXCLUDED.open, high=EXCLUDED.high, low=EXCLUDED.low, "
            "close=EXCLUDED.close, volume=EXCLUDED.volume", rows)
    return len(rows)


def upsert_ticker_info(conn, ticker, fields):
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE market.ticker_master SET market_cap=%s, per=%s, pbr=%s, updated_at=now() "
            "WHERE ticker=%s",
            (fields["market_cap"], fields["per"], fields["pbr"], ticker))


# ── 過去の足の作り直し（株式分割・取り込みの空白）──
# 日次は直近10日しか読まない。yfinance の値は「今日から見て調整した値」なので、株式分割があると
# 10日より前の行だけ調整前の値で残り、チャート・52週高値・移動平均に −80〜−99% の段差ができる
# （2026-12-25 に本番で 1321.T・8766.T・8035.T などを確認）。定期実行が 10 日より長く止まった時は、
# その間の足が抜けたままになる（同日・11/10〜12/10 が全銘柄で欠けていた）。どちらも日次の中で
# 見つけて、その銘柄だけ長い期間で取り直す。
_CHECK_DAYS = 400        # 確かめる範囲（api/market/list.py の 52週集計と同じ 400 暦日）
_GAP_DAYS = 14           # 足の間がこれより空いたら欠け（日本の最長の連休＝2019年の10連休でも 11 日）
_RESTATE_TOL = 0.05      # 同じ日の終値がこれより食い違えば「過去が調整し直された」（配当の調整は通常この中）
_SEAM_RATIO = 1.6        # 隣り合う終値の比がこれを超えたら段差の疑い（本当の急落もあるので取り直して確かめる）
_HISTORY_CHUNK = 25      # 長い期間は少しずつ取る（全銘柄 × 全期間を一度にメモリへ載せない）


def load_recent_closes(conn, days=_CHECK_DAYS):
    """銘柄 → [(YYYY-MM-DD, 終値), ...] 日付の昇順。直近 days 暦日。"""
    out: dict[str, list[tuple[str, float]]] = {}
    with conn.cursor() as cur:
        cur.execute(
            "SELECT ticker, date, close FROM market.ohlcv "
            "WHERE date >= (SELECT MAX(date) FROM market.ohlcv) - %s::int "
            "ORDER BY ticker, date", (days,))
        for tk, d, close in cur.fetchall():
            c = _finite(close)
            if c is None:
                continue
            out.setdefault(tk, []).append((d.isoformat() if hasattr(d, "isoformat") else str(d), c))
    return out


def _day_gap(a: str, b: str) -> int:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def count_leftovers(conn, ticker, rows) -> int:
    """全期間を書き直した後も、取れた期間に無い日付のまま残っている（＝調整前の値の）行の数。"""
    with conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM market.ohlcv WHERE ticker = %s AND NOT (date = ANY(%s::date[]))",
                    (ticker, [r[1] for r in rows]))
        return cur.fetchone()[0]


def is_restated(stored, rows) -> bool:
    """同じ日の終値が _RESTATE_TOL より食い違うか。保存済みの最終日は場中の値のことがあるので見ない。"""
    if not stored:
        return False
    last = stored[-1][0]
    fetched = {r[1]: r[5] for r in rows}
    for d, close in stored:
        new = fetched.get(d)
        if d == last or not new or not close:
            continue
        if abs(close / new - 1) > _RESTATE_TOL:
            return True
    return False


def history_issue(stored, rows):
    """保存済みの足と今回取れた足から、過去の取り直しが要るかを決める（純関数）。

    None       … そのまま直近だけ書けばよい（保存が無い新規銘柄も。初回の全履歴は --backfill）
    "restated" … 重なる日の値が違う＝全期間を取り直す
    "suspect"  … 保存済みの中に段差がある／"gap" … 足が抜けている＝2年分を取って確かめる
    """
    if not stored or not rows:
        return None
    if is_restated(stored, rows):
        return "restated"
    for (_, a), (_, b) in zip(stored, stored[1:]):
        if a > 0 and b > 0 and not (1 / _SEAM_RATIO <= b / a <= _SEAM_RATIO):
            return "suspect"
    if rows[0][1] > stored[-1][0]:      # 1日も重ならない＝間に抜けがあるかもしれない
        return "gap"
    if any(_day_gap(a, b) > _GAP_DAYS for (a, _), (b, _) in zip(stored, stored[1:])):
        return "gap"
    return None


def fetch_repairs(stored_map, rows_map, history_fn):
    """取り直しが要る銘柄 → 書くべき行。取れなかった銘柄は unhealed に入れる（黙って済ませない）。

    history_fn(tickers, period) は fetch_prices と同じ形（銘柄 → [{date, open, ...}]）を返す。
    戻り値 = (repairs, full, unhealed)。full は全期間を取り直した銘柄（repairs の一部）。
    """
    issues = {tk: history_issue(stored_map.get(tk, []), rows) for tk, rows in rows_map.items()}
    repairs: dict[str, list[tuple]] = {}
    unhealed: list[str] = []

    def _get(tks, period):
        for i in range(0, len(tks), _HISTORY_CHUNK):
            chunk = tks[i:i + _HISTORY_CHUNK]
            try:
                got = history_fn(chunk, period)
            except Exception as e:  # noqa: BLE001 - 取り直しの失敗で日次の更新を止めない
                print(f"[WARN] history {period} {chunk}: {e}", file=sys.stderr)
                got = {}
            for tk in chunk:
                yield tk, usable_rows(tk, got.get(tk) or [])

    full = [tk for tk, why in issues.items() if why == "restated"]
    for tk, rows in _get([tk for tk, why in issues.items() if why in ("suspect", "gap")], "2y"):
        stored = stored_map[tk]
        if not rows:
            unhealed.append(tk)
        elif is_restated(stored, rows):
            full.append(tk)
        else:
            have = {d for d, _ in stored}
            recent = rows_map[tk][0][1]     # ここから先は日次の分が書く
            if any(r[1] not in have for r in rows if stored[0][0] <= r[1] < recent):
                repairs[tk] = rows      # 抜けていた日がある。無ければ本当の値動き＝直近だけ書く
    for tk, rows in _get(full, "max"):
        # 今回の直近分より短い応答は「全期間」ではない＝古い行が調整前のまま残るので直ったことにしない。
        if not rows or rows[0][1] > stored_map[tk][0][0]:
            unhealed.append(tk)
        else:
            repairs[tk] = rows
    return repairs, set(full) & set(repairs), unhealed


def run_prices(conn, tickers, download_fn=None, info_fn=None, period="10d",
               heal=False, history_fn=None):
    hist_map = fetch_prices(tickers, download_fn, period)
    rows_map = {tk: usable_rows(tk, hist_map.get(tk, [])) for tk in tickers}
    repairs, full, unhealed = {}, set(), []
    if heal:
        repairs, full, unhealed = fetch_repairs(
            load_recent_closes(conn), rows_map,
            history_fn or (lambda tks, p: fetch_prices(tks, None, p)))
        if repairs:
            print(f"[prices] 過去の足を取り直した銘柄 {len(repairs)}: {sorted(repairs)[:40]}", file=sys.stderr)
        if unhealed:
            print(f"::warning::過去の足を直せなかった銘柄 {len(unhealed)}: {sorted(unhealed)[:40]}",
                  file=sys.stderr)
    ok, failed = 0, []
    for tk in tickers:
        try:
            rows = rows_map[tk]
            if not rows:
                failed.append(tk); continue
            # 取り直した行を先に、直近の行を後に書く（同じ日は直近の取得を正とする）。
            upsert_ohlcv(conn, repairs.get(tk, []))
            upsert_ohlcv(conn, rows)
            if tk in full:
                left = count_leftovers(conn, tk, repairs[tk] + rows)
                if left:      # 消しはしない（取得元が古い日付を返さなくなっただけのこともある）
                    print(f"::warning::{tk}: 調整前の値のまま残った行が {left} 件", file=sys.stderr)
            info = info_fn(tk) if info_fn else _live_info(tk)
            warn_fin_currency(tk, info)
            upsert_ticker_info(conn, tk, map_info_fields(info))
            ok += 1
            if ok % _COMMIT_EVERY == 0:
                conn.commit()
        except Exception as e:  # noqa: BLE001
            print(f"[WARN] prices {tk}: {e}", file=sys.stderr)
            failed.append(tk)
    return {"ok": ok, "failed": failed, "repaired": sorted(repairs), "unhealed": sorted(unhealed)}


def _live_info(ticker):
    import yfinance as yf
    return yf.Ticker(ticker).info


def upsert_financials(conn, rows):
    if not rows:
        return 0
    cols = ("ticker,fiscal_year,fiscal_period,current_assets,non_current_assets,"
            "current_liabilities,non_current_liabilities,net_assets,net_sales,"
            "gross_profit,operating_income,ordinary_income,income_before_taxes,"
            "net_income,operating_cf,investing_cf,financing_cf,cf_cash_start,"
            "cf_cash_end,source")
    # 取れた値だけで上書きする。yfinance は新しい決算が出ると古い年度の列を空で返し、3表のどれかの取得に
    # 失敗した時もその列が空になる。空をそのまま入れると前に取れていた値が消える。yfinance の版によっても
    # 起きる（1.4.1 は "Total Revenue" の行を返さない＝全年度の売上高が空になる。1.9.0 は返す）。
    setexpr = ", ".join(f"{c}=COALESCE(EXCLUDED.{c}, financials_annual.{c})" for c in
                        cols.split(",")[3:19])  # 財務16列のみ更新（PK/source は除外）
    sql = (f"INSERT INTO market.financials_annual ({cols}) VALUES "
           f"({','.join(['%s']*20)}) "
           f"ON CONFLICT (ticker,fiscal_year,fiscal_period) DO UPDATE SET {setexpr} "
           f"WHERE financials_annual.source='yfinance'")   # EDINET 行は保護
    with conn.cursor() as cur:
        cur.executemany(sql, rows)
    return len(rows)


def run_financials(conn, tickers, fin_fn=None):
    ok, failed = 0, []
    for tk in tickers:
        try:
            fin = fin_fn(tk) if fin_fn else _live_financials(tk)
            rows = map_financials_rows(tk, fin)
            if not rows:
                failed.append(tk); continue
            upsert_financials(conn, rows)
            ok += 1
            if ok % _COMMIT_EVERY == 0:
                conn.commit()
        except Exception as e:  # noqa: BLE001
            print(f"[WARN] financials {tk}: {e}", file=sys.stderr)
            failed.append(tk)
    return {"ok": ok, "failed": failed}


def _live_financials(ticker):
    import yfinance as yf
    t = yf.Ticker(ticker)
    fin = {}
    def _absorb(df, orient):
        for col in df.columns:
            fy = getattr(col, "year", None)
            if fy is None:
                continue
            fin.setdefault(fy, {})
            for label in df.index:
                fin[fy][str(label)] = df.loc[label, col]
    for df in (t.income_stmt, t.balance_sheet, t.cashflow):
        if df is not None and not df.empty:
            _absorb(df, None)
    return fin


def _connect():
    url = os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL")
    if not url:
        raise SystemExit("DATABASE_URL not set")
    import psycopg
    return psycopg.connect(url)


def _load_tickers(conn):
    with conn.cursor() as cur:
        cur.execute("SELECT ticker FROM market.ticker_master ORDER BY ticker")
        return [r[0] for r in cur.fetchall()]


def main(argv=None):
    argv = argv if argv is not None else sys.argv[1:]
    do_backfill = "--backfill" in argv          # 初回フル履歴（新規銘柄の5年チャート用）
    do_prices = "--prices" in argv or "--all" in argv or do_backfill
    do_fin = "--financials" in argv or "--all" in argv
    if not (do_prices or do_fin):
        print("usage: refresh_market.py [--prices|--financials|--all|--backfill]", file=sys.stderr)
        return 2
    with _connect() as conn:
        tickers = _load_tickers(conn)
        total_ok = 0
        if do_prices:
            period = "max" if do_backfill else "10d"   # backfill=全履歴 / 通常=直近10日
            r = run_prices(conn, tickers, period=period, heal=not do_backfill)
            label = "prices backfill" if do_backfill else "prices"
            print(f"[{label}] ok={r['ok']} failed={len(r['failed'])}", file=sys.stderr)
            total_ok += r["ok"]
        if do_fin:
            r = run_financials(conn, tickers)
            print(f"[financials] ok={r['ok']} failed={len(r['failed'])}", file=sys.stderr)
            total_ok += r["ok"]
        # psycopg3 の `with connection:` は正常終了時に自動 commit（例外時は rollback）するため
        # 明示的 conn.commit() は不要（テストダブル _NullConn は commit を持たない前提とも整合）。
    return 0 if total_ok > 0 else 1   # loud-fail: 全失敗は非ゼロ


def missing_holdings(universe: set, holdings: set) -> list:
    """保有(holdings)だがユニバース(universe)に無い ticker を昇順で返す。
    nexus のウォッチ/保有をユニバースへ自動追加はしない（人手判断・spec §3.7）。"""
    return sorted(holdings - universe)


if __name__ == "__main__":
    raise SystemExit(main())
