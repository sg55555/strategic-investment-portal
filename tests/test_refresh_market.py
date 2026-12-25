import math
import pytest
from scripts.refresh_market import map_ohlcv_rows, map_info_fields, map_financials_rows


class _NullConn:
    def __enter__(self): return self
    def __exit__(self, *a): return False


def test_map_ohlcv_rows_filters_non_finite():
    hist = [
        {"date": "2026-07-10", "open": 100.0, "high": 110.0, "low": 99.0, "close": 105.0, "volume": 1000},
        {"date": "2026-07-11", "open": float("nan"), "high": 1, "low": 1, "close": 1, "volume": 1},  # 除外
    ]
    rows = map_ohlcv_rows("AAA.T", hist)
    assert rows == [("AAA.T", "2026-07-10", 100.0, 110.0, 99.0, 105.0, 1000)]


def test_map_info_fields_per_fallback():
    assert map_info_fields({"marketCap": 5e11, "trailingPE": None, "forwardPE": 18.2, "priceToBook": 1.4}) \
        == {"market_cap": 5e11, "per": 18.2, "pbr": 1.4}
    # 全欠損は None（0 で埋めない＝欠損を捏造しない）
    assert map_info_fields({}) == {"market_cap": None, "per": None, "pbr": None}


import json
from pathlib import Path

# 実物の yfinance 出力（2026-08-25 録音・生の通貨単位・直近2期）。架空ラベルで書いたテストは
# 本番で全滅していても緑になる（実際に流動資産が全行 null のまま1ヶ月気づかなかった）ので、
# ラベルは必ずこの録音と突き合わせる。yfinance のラベルが変わったらこのファイルを録音し直す。
_YF_SAMPLE = json.loads((Path(__file__).parent / "fixtures" / "yf_financials_sample.json").read_text())


def _cols():
    from scripts.refresh_market import _FIN_COLS
    return {c: i + 3 for i, c in enumerate(_FIN_COLS)}   # (ticker, fy, period) の後に並ぶ


def test_map_financials_rows_real_labels_and_million_units():
    """実物ラベルが全部拾われ、値が百万単位に換算される（テーブル規約＝百万円/百万ドル）。"""
    fin = {int(fy): items for fy, items in _YF_SAMPLE["tickers"]["7203.T"].items()}
    rows = map_financials_rows("7203.T", fin)
    by_fy = {r[1]: r for r in rows}
    r, c = by_fy[2026], _cols()
    assert r[c["net_sales"]] == 50684952.0             # 50,684,952,000,000 円 → 百万円
    assert r[c["current_assets"]] == 42824081.0        # 旧ラベル "Total Current Assets" では拾えなかった列
    assert r[c["current_liabilities"]] == 33605019.0
    assert r[c["non_current_liabilities"]] == 30897244.0
    assert r[c["non_current_assets"]] is not None and r[c["net_assets"]] is not None
    assert r[c["operating_cf"]] == 5472920.0
    assert r[c["ordinary_income"]] is None             # yfinance に経常利益は無い＝欠損は捏造しない
    # 実物ラベル15本のうち欠損なく拾えた列数（US も同じ写像で通ること）
    a = map_financials_rows("AAPL", {int(fy): it for fy, it in _YF_SAMPLE["tickers"]["AAPL"].items()})
    ra = {r[1]: r for r in a}[2025]
    assert ra[c["net_sales"]] == 416161.0 and ra[c["current_assets"]] == 147957.0
    assert all(r[-1] == "yfinance" for r in rows)     # source タグ


def test_map_financials_rows_accepts_legacy_labels():
    """旧 yfinance のラベル（"Total Current Assets" 系）でも同じ列に落ちる（版ずれの予備）。"""
    rows = map_financials_rows("X", {2025: {"Total Current Assets": 5e8, "Total Current Liabilities": 2e8,
                                             "Total Non Current Liabilities": 3e8, "Total Revenue": 1e9}})
    r, c = rows[0], _cols()
    assert r[c["current_assets"]] == 500.0 and r[c["current_liabilities"]] == 200.0
    assert r[c["non_current_liabilities"]] == 300.0 and r[c["net_sales"]] == 1000.0


def test_map_financials_rows_rejects_raw_unit_leak():
    """換算後もなお桁違い（百万単位で 1e9 以上＝1000兆円/1兆ドル超）なら書かずに落とす。
    どの企業も到達しない水準なので、これは「生単位が漏れた」以外に説明がつかない。"""
    with pytest.raises(ValueError):
        map_financials_rows("X", {2025: {"Total Revenue": 5e16}})   # 換算後 5e10 百万


def test_map_financials_rows_tags_source_and_keeps_none():
    rows = map_financials_rows("MSFT", {2025: {"Total Revenue": 1e9, "Gross Profit": 3e8}})
    r, c = rows[0], _cols()
    assert r[0] == "MSFT" and r[1] == 2025 and r[2] == "FY"
    assert r[c["net_sales"]] == 1000.0 and r[c["gross_profit"]] == 300.0
    assert r[c["net_income"]] is None                   # 無いラベルは None のまま（0 で埋めない）
    assert r[-1] == "yfinance"


def test_run_prices_partial_failure(monkeypatch):
    from scripts import refresh_market as R

    def fake_download(tickers):
        # AAA は成功・BBB は空（取得不能）を模す
        return {"AAA.T": [{"date": "2026-07-10", "open": 1, "high": 2, "low": 1, "close": 2, "volume": 5}],
                "BBB.T": []}

    def fake_info(tk):
        return {"marketCap": 1e9, "trailingPE": 10, "priceToBook": 1}

    calls = {"ohlcv": [], "info": []}
    class FakeConn:  # upsert を捕捉する軽量ダブル
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def commit(self): pass  # 中間commit(FIX3)を許容する no-op
    monkeypatch.setattr(R, "upsert_ohlcv", lambda conn, rows: calls["ohlcv"].append(rows) or len(rows))
    monkeypatch.setattr(R, "upsert_ticker_info", lambda conn, tk, f: calls["info"].append((tk, f)))

    res = R.run_prices(FakeConn(), ["AAA.T", "BBB.T"], download_fn=fake_download, info_fn=fake_info)
    assert res["ok"] == 1 and res["failed"] == ["BBB.T"]        # BBB は足0で失敗計上
    assert calls["info"][0][0] == "AAA.T"


def test_upsert_financials_protects_edinet(monkeypatch):
    from scripts import refresh_market as R
    captured = {}
    class Cur:
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def executemany(self, sql, rows): captured["sql"] = sql; captured["rows"] = rows
    class Conn:
        def cursor(self): return Cur()
    rows = R.map_financials_rows("NEW", {2025: {"Total Revenue": 100.0}})
    R.upsert_financials(Conn(), rows)
    # EDINET 行を守るガードが SQL に入っている
    assert "source='yfinance'" in captured["sql"].replace(" ", "") or \
           "source = 'yfinance'" in captured["sql"]
    assert captured["rows"][0][0] == "NEW"


def test_main_loud_fail_when_all_fail(monkeypatch):
    from scripts import refresh_market as R
    monkeypatch.setattr(R, "_connect", lambda: _NullConn())
    monkeypatch.setattr(R, "run_prices", lambda conn, tks, **k: {"ok": 0, "failed": tks})
    monkeypatch.setattr(R, "_load_tickers", lambda conn: ["X", "Y"])
    rc = R.main(["--prices"])
    assert rc != 0   # 全失敗は非ゼロ終了


def test_missing_holdings():
    from scripts.refresh_market import missing_holdings
    assert missing_holdings({"AAA", "BBB"}, {"AAA", "ZZZ"}) == ["ZZZ"]
    assert missing_holdings({"AAA"}, {"AAA"}) == []


def test_backfill_uses_max_period(monkeypatch):
    from scripts import refresh_market as R
    captured = {}
    monkeypatch.setattr(R, "_connect", lambda: _NullConn())
    monkeypatch.setattr(R, "_load_tickers", lambda conn: ["X"])
    monkeypatch.setattr(R, "run_prices",
                        lambda conn, tks, **k: captured.update(k) or {"ok": 1, "failed": []})
    rc = R.main(["--backfill"])
    assert captured.get("period") == "max"   # backfill は全履歴を取りに行く
    assert rc == 0


def test_prices_default_period_is_10d(monkeypatch):
    from scripts import refresh_market as R
    captured = {}
    monkeypatch.setattr(R, "_connect", lambda: _NullConn())
    monkeypatch.setattr(R, "_load_tickers", lambda conn: ["X"])
    monkeypatch.setattr(R, "run_prices",
                        lambda conn, tks, **k: captured.update(k) or {"ok": 1, "failed": []})
    R.main(["--prices"])
    assert captured.get("period") == "10d"   # 通常更新は直近のみ


# ── 過去の足の作り直し（株式分割・取り込みの空白）2026-12-25 ──
#  本番で実際に起きた2つ: ①分割後、直近10日だけ調整後の値になり、それより前が調整前のまま残る
#  （1321.T が 75101→629.7＝52週高値から −99.16%）②定期実行が 11/10〜12/10 に止まり、復旧後も
#  直近10日しか読まないので1か月分の足が全銘柄で抜けたまま。
from datetime import date as _date, timedelta as _td


def _days(start, n):
    """土日を除いた n 日分の日付（ISO）。"""
    d, out = _date.fromisoformat(start), []
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += _td(days=1)
    return out


def _hist(days, price):
    return [{"date": d, "open": price, "high": price, "low": price, "close": price, "volume": 1} for d in days]


def _rows(tk, days, price):
    from scripts.refresh_market import map_ohlcv_rows as m
    return m(tk, _hist(days, price))


def test_history_issue_normal_day_needs_nothing():
    from scripts.refresh_market import history_issue
    days = _days("2026-06-01", 100)
    assert history_issue([(d, 100.0) for d in days[:99]], _rows("A", days[-10:], 101.0)) is None
    # 配当の調整（数%）では全期間を取り直さない
    assert history_issue([(d, 100.0) for d in days[:99]], _rows("A", days[-10:], 97.0)) is None
    # 新規銘柄（保存なし）・取得なしは対象外
    assert history_issue([], _rows("A", days[-10:], 1.0)) is None
    assert history_issue([(days[0], 1.0)], []) is None


def test_history_issue_split_detected_on_first_day_and_later():
    from scripts.refresh_market import history_issue
    days = _days("2026-06-01", 100)
    # 分割した当日: 重なる9日の終値が 5 倍違う
    assert history_issue([(d, 100.0) for d in days[:99]], _rows("A", days[-10:], 20.0)) == "restated"
    # 直近だけ上書きされて段差になった後（いまの本番の姿）でも見つける
    seam = [(d, 100.0) for d in days[:60]] + [(d, 20.0) for d in days[60:99]]
    assert history_issue(seam, _rows("A", days[-10:], 20.0)) == "suspect"


def test_history_issue_ignores_intraday_last_stored_day():
    from scripts.refresh_market import history_issue
    days = _days("2026-06-01", 100)
    stored = [(d, 100.0) for d in days[:98]] + [(days[98], 92.0)]   # 最終日は場中の値だった
    assert history_issue(stored, _rows("A", days[-10:], 100.0)) is None


def test_history_issue_gap_in_the_past_and_no_overlap():
    from scripts.refresh_market import history_issue
    days = _days("2026-06-01", 140)
    hole = [(d, 100.0) for d in days[:100] + days[125:139]]         # 25営業日の欠け（本番と同じ形）
    assert history_issue(hole, _rows("A", days[-10:], 100.0)) == "gap"
    assert history_issue([(d, 100.0) for d in days[:100]], _rows("A", days[-10:], 100.0)) == "gap"


class _HealConn:
    """load_recent_closes / upsert_ohlcv / 残り行の確認だけに答える最小の DB 役。"""
    def __init__(self, stored):
        self.db = {(tk, d): c for tk, xs in stored.items() for d, c in xs}
    def commit(self): pass
    def cursor(self):
        conn = self
        class Cur:
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def execute(self, sql, params=()):   # ticker_master の UPDATE は受けるだけ
                if "count(*)" in sql:
                    tk, ds = params
                    self.res = [(sum(1 for t, d in conn.db if t == tk and d not in set(ds)),)]
                elif sql.startswith("SELECT ticker, date, close"):
                    since = (_date.fromisoformat(max(d for _, d in conn.db)) - _td(days=params[0])).isoformat()
                    self.res = [(t, _date.fromisoformat(d), c) for (t, d), c in sorted(conn.db.items()) if d >= since]
            def executemany(self, sql, rows):
                for r in rows:
                    conn.db[(r[0], r[1])] = r[5]
            def fetchall(self): return self.res
            def fetchone(self): return self.res[0]
        return Cur()


def test_run_prices_heals_split_and_gap(capsys):
    from scripts import refresh_market as R
    days = _days("2026-05-01", 160)
    conn = _HealConn({
        "SPLIT": [(d, 100.0) for d in days[:80]] + [(d, 20.0) for d in days[80:159]],
        "HOLE": [(d, 50.0) for d in days[:120] + days[145:159]],
        "CRASH": [(d, 100.0) for d in days[:80]] + [(d, 50.0) for d in days[80:159]],   # 本当の急落
        "OK": [(d, 10.0) for d in days[:159]],
    })
    truth = {"SPLIT": lambda i: 20.0, "HOLE": lambda i: 50.0,
             "CRASH": lambda i: 100.0 if i < 80 else 50.0, "OK": lambda i: 10.0}
    def series(tk, idx):
        return [h for i in idx for h in _hist([days[i]], truth[tk](i))]
    asked = []
    def history(tks, period):
        asked.append((period, sorted(tks)))
        return {tk: series(tk, range(160)) for tk in tks}
    res = R.run_prices(conn, ["SPLIT", "HOLE", "CRASH", "OK"],
                       download_fn=lambda tks: {tk: series(tk, range(150, 160)) for tk in tks},
                       info_fn=lambda tk: {}, heal=True, history_fn=history)
    assert res["ok"] == 4 and res["repaired"] == ["HOLE", "SPLIT"] and res["unhealed"] == []
    assert asked == [("2y", ["CRASH", "HOLE", "SPLIT"]), ("max", ["SPLIT"])]    # 要る銘柄だけ取り直す
    for tk in ("SPLIT", "HOLE", "CRASH", "OK"):
        got = [conn.db.get((tk, d)) for d in days]
        assert got == [truth[tk](i) for i in range(160)], tk
    assert "::warning::" not in capsys.readouterr().err


def test_heal_reports_when_history_is_unavailable(capsys):
    from scripts import refresh_market as R
    days = _days("2026-05-01", 160)
    conn = _HealConn({"SPLIT": [(d, 100.0) for d in days[:159]]})
    res = R.run_prices(conn, ["SPLIT"], download_fn=lambda tks: {"SPLIT": _hist(days[-10:], 20.0)},
                       info_fn=lambda tk: {}, heal=True, history_fn=lambda tks, p: {})
    assert res["ok"] == 1 and res["unhealed"] == ["SPLIT"]      # 直近の更新は止めない・黙って済ませない
    assert "::warning::" in capsys.readouterr().err


def test_prices_mode_heals_but_backfill_does_not(monkeypatch):
    from scripts import refresh_market as R
    seen = []
    monkeypatch.setattr(R, "_connect", lambda: _NullConn())
    monkeypatch.setattr(R, "_load_tickers", lambda conn: ["X"])
    monkeypatch.setattr(R, "run_prices",
                        lambda conn, tks, **k: seen.append(k["heal"]) or {"ok": 1, "failed": []})
    R.main(["--prices"]); R.main(["--backfill"])
    assert seen == [True, False]


def test_fetch_prices_single_ticker_two_level_columns(monkeypatch):
    """1銘柄だけの取得でも新しい yfinance は (銘柄, 項目) の2段の列で返す。"""
    pd = pytest.importorskip("pandas")
    import sys as _sys, types
    from scripts import refresh_market as R
    df = pd.DataFrame([[1.0, 2.0, 0.5, 1.5, 10]], index=pd.to_datetime(["2026-12-24"]),
                      columns=pd.MultiIndex.from_product([["AAA"], ["Open", "High", "Low", "Close", "Volume"]]))
    monkeypatch.setitem(_sys.modules, "yfinance", types.SimpleNamespace(download=lambda *a, **k: df))
    assert R.fetch_prices(["AAA"])["AAA"][0]["close"] == 1.5


def test_map_financials_rows_skips_empty_year():
    """yfinance は古い年度を全部空で返すことがある。中身ゼロの行（空の「2021 FY」ボタンの元）を作らない。"""
    nan = float("nan")
    rows = map_financials_rows("X", {2021: {"Total Revenue": nan, "Net Income": nan}, 2022: {"Net Income": 5e6}})
    assert [r[1] for r in rows] == [2022]


def test_upsert_financials_keeps_existing_value_when_new_is_missing():
    """2 回目の取得で空になった欄が、前に取れていた値を消さない（SQL を実際に動かして確かめる）。

    この文は SQLite でも同じ意味で動く（ON CONFLICT … DO UPDATE … WHERE・COALESCE）。
    """
    import sqlite3
    from scripts import refresh_market as R
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE financials_annual (ticker TEXT, fiscal_year INT, fiscal_period TEXT, "
               + ", ".join(f"{c} REAL" for c in R._FIN_COLS)
               + ", source TEXT, PRIMARY KEY (ticker, fiscal_year, fiscal_period))")

    class Conn:
        def cursor(self): return self
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def executemany(self, sql, rows):
            db.executemany(sql.replace("market.", "").replace("%s", "?"), rows)

    def get(tk):
        return db.execute("SELECT net_sales, net_income FROM financials_annual WHERE ticker=? AND fiscal_year=2022",
                          (tk,)).fetchone()

    R.upsert_financials(Conn(), map_financials_rows("AVGO", {2022: {"Total Revenue": 33203e6, "Net Income": 11495e6}}))
    # 新しい決算が出た後の応答: 売上高は空、純利益は訂正後の値
    R.upsert_financials(Conn(), map_financials_rows(
        "AVGO", {2022: {"Total Revenue": float("nan"), "Net Income": 11496e6}}))
    assert get("AVGO") == (33203.0, 11496.0)        # 空は無視・新しい値は入る
    # EDINET の行は従来どおり守られる
    db.execute("INSERT INTO financials_annual (ticker, fiscal_year, fiscal_period, net_sales, net_income, source) "
               "VALUES ('7203.T', 2022, 'FY', 1, 2, 'edinet')")
    R.upsert_financials(Conn(), map_financials_rows("7203.T", {2022: {"Total Revenue": 9e6}}))
    assert get("7203.T") == (1.0, 2.0)


def test_drop_unfinished_keeps_only_settled_days():
    """場中の値を「終値」として書かない。時刻は実際の定期実行（2026-12-25 01:00 UTC ＝ JST 10:00）。"""
    from datetime import datetime, timezone
    from scripts.refresh_market import drop_unfinished
    def kept(tk, days, *utc):
        return [r[1] for r in drop_unfinished(tk, _rows(tk, days, 1.0), datetime(*utc, tzinfo=timezone.utc))]
    jp = ["2026-12-24", "2026-12-25"]
    assert kept("7203.T", jp, 2026, 12, 25, 1, 0) == ["2026-12-24"]       # JST 10:00＝場中
    assert kept("7203.T", jp, 2026, 12, 25, 6, 40) == ["2026-12-24"]      # JST 15:40＝終わったばかり
    assert kept("7203.T", jp, 2026, 12, 25, 7, 0) == jp                   # JST 16:00
    assert kept("7203.T", jp, 2026, 12, 25, 21, 0) == jp                  # 予約どおりの時刻（翌 JST 6:00）
    us = ["2026-12-23", "2026-12-24"]
    assert kept("AAPL", us, 2026, 12, 24, 15, 59) == ["2026-12-23"]       # 手動で起こした時＝ET 10:59
    assert kept("AAPL", us, 2026, 12, 24, 21, 40) == us                   # ET 16:40（冬時間）
    assert kept("AAPL", ["2026-07-10"], 2026, 7, 10, 20, 40) == ["2026-07-10"]   # 夏時間は 1 時間早い
    assert kept("AAPL", ["2026-07-10"], 2026, 7, 10, 20, 10) == []


def test_run_prices_does_not_write_todays_unfinished_bar(monkeypatch):
    from datetime import datetime, timezone, timedelta
    from scripts import refresh_market as R
    from zoneinfo import ZoneInfo
    written = []
    monkeypatch.setattr(R, "upsert_ohlcv", lambda conn, rows: written.extend(r[1] for r in rows))
    monkeypatch.setattr(R, "upsert_ticker_info", lambda *a: None)
    tomorrow = (datetime.now(ZoneInfo("Asia/Tokyo")) + timedelta(days=1)).date().isoformat()   # まだ終わっていない日
    R.run_prices(None, ["7203.T"], download_fn=lambda t: {"7203.T": _hist(["2026-07-10", tomorrow], 1.0)},
                 info_fn=lambda t: {})
    assert written == ["2026-07-10"]


def test_fin_currency_table_is_the_same_in_three_places(capsys):
    import re
    from scripts.refresh_market import FIN_CURRENCY, warn_fin_currency
    from api.me.insight import FIN_CURRENCY as INSIGHT
    root = Path(__file__).parent.parent
    js = re.search(r"var FIN_CURRENCY = \{(.*?)\}", (root / "finance-rules.js").read_text()).group(1)
    assert dict(re.findall(r'(\w+): "(\w+)"', js)) == FIN_CURRENCY == INSIGHT
    assert warn_fin_currency("STLA", {"currency": "USD", "financialCurrency": "EUR"}) is False   # 登録済み
    assert warn_fin_currency("AAPL", {"currency": "USD", "financialCurrency": "USD"}) is False
    assert warn_fin_currency("ASML", {"currency": "USD", "financialCurrency": "EUR"}) is True     # 未登録＝知らせる
    assert "::warning::ASML" in capsys.readouterr().err


# ── 取得元の値が壊れている時に、保存済みの良い値を壊さない（独立レビューの指摘・2026-12-25）──
#  1321.T の全期間（max）は、取得元の調整の誤りで 2009-01-05〜2015-07-07 の 1,348 日の終値が負になる。
def _broken_1321(days):
    """実物の形: 負 → 途中に正の小さな値 → また負 → 正しい値。"""
    return (_hist(days[:20], -0.66) + _hist(days[20:30], 3.75) + _hist(days[30:40], -18.79)
            + _hist(days[40:], 20.0))


def test_heal_never_writes_non_positive_prices(capsys):
    from scripts import refresh_market as R
    days = _days("2024-06-03", 600)                 # おかしい 40 日は、毎日確かめる範囲（400 日）より古い
    conn = _HealConn({"1321.T": [(d, 100.0) for d in days[:599]]})
    res = R.run_prices(conn, ["1321.T"], download_fn=lambda t: {"1321.T": _hist(days[-10:], 20.0)},
                       info_fn=lambda t: {}, heal=True, history_fn=lambda t, p: {"1321.T": _broken_1321(days)})
    got = [conn.db[("1321.T", d)] for d in days]
    assert got == [100.0] * 40 + [20.0] * 560      # 最後の負の日までは保存済みのまま・間の 3.75 も書かない
    assert res["repaired"] == ["1321.T"] and "::warning::1321.T" in capsys.readouterr().err


def test_heal_gives_up_when_recent_history_is_broken(capsys):
    """直近 400 日の中がおかしい時は取り直さず、直せなかったと知らせる（古い値は残る）。"""
    from scripts import refresh_market as R
    days = _days("2026-05-01", 160)
    conn = _HealConn({"X": [(d, 100.0) for d in days[:159]]})
    res = R.run_prices(conn, ["X"], download_fn=lambda t: {"X": _hist(days[-10:], 20.0)},
                       info_fn=lambda t: {}, heal=True, history_fn=lambda t, p: {"X": _broken_1321(days)})
    assert res["unhealed"] == ["X"] and res["repaired"] == []
    assert [conn.db[("X", d)] for d in days] == [100.0] * 150 + [20.0] * 10


def test_backfill_never_writes_non_positive_prices(capsys):
    """--backfill（全期間を書く経路）にも同じ守りが効く。"""
    from scripts import refresh_market as R
    days = _days("2026-05-01", 160)
    conn = _HealConn({"1321.T": [(d, 100.0) for d in days[:159]]})
    R.run_prices(conn, ["1321.T"], download_fn=lambda t: {"1321.T": _broken_1321(days)},
                 info_fn=lambda t: {}, period="max", heal=False)
    assert [conn.db[("1321.T", d)] for d in days] == [100.0] * 40 + [20.0] * 120
    assert "::warning::1321.T" in capsys.readouterr().err


def test_one_bar_with_zero_open_or_low_is_skipped_alone():
    """終値は正しく始値・安値だけ 0 の日（8766.T 2003-08-15・1343.T 2009-08-06 など）は、その日だけ書かない。"""
    from scripts import refresh_market as R
    days = _days("2026-05-01", 30)
    hist = _hist(days, 20.0)
    hist[5]["low"] = 0.0
    hist[9]["open"] = 0.0
    conn = _HealConn({"8766.T": [(d, 7.0) for d in days]})
    R.run_prices(conn, ["8766.T"], download_fn=lambda t: {"8766.T": hist}, info_fn=lambda t: {}, period="max")
    assert [i for i, d in enumerate(days) if conn.db[("8766.T", d)] == 7.0] == [5, 9]


def test_all_broken_rows_count_as_failed_not_written():
    from scripts import refresh_market as R
    days = _days("2026-05-01", 5)
    conn = _HealConn({"X": [(d, 7.0) for d in days]})
    res = R.run_prices(conn, ["X"], download_fn=lambda t: {"X": _hist(days, -1.0)}, info_fn=lambda t: {})
    assert res["failed"] == ["X"] and set(conn.db.values()) == {7.0}
