// tests/detail-rules.test.js — detail-view 分離リファクタ Task1 の純関数錠。
// finance-rules.test.js と同型（node --test）。detail-rules.js は FinanceRules に委譲するため
// node では global へ注入してから require する（classic-script の global 参照を満たす）。
const test = require("node:test");
const assert = require("node:assert/strict");
const FinanceRules = require("../finance-rules.js");
global.FinanceRules = FinanceRules;
// W2: benchFor が PortalPriceRules.marketOf に委譲するため、detail-rules.js より先に global へ注入する
//（FinanceRules と同じ classic-script global 参照の作法）。
global.PortalPriceRules = require("../portal-price-rules.js");
const D = require("../detail-rules.js");
const FORBIDDEN = require("./fixtures/forbidden_terms.js");
const F = FinanceRules; // alias（束D Task5-9 の TOYOTA fixture 呼出用）

// 実データ近似（トヨタ 2025 / 百万円）。tests/finance-rules.test.js の TOYOTA と同型（束D descriptor 検証用）。
const TOYOTA = {
  current_assets: 30000000, non_current_assets: 60000000,
  current_liabilities: 25000000, non_current_liabilities: 20000000,
  net_assets: 45000000, net_sales: 48036704, gross_profit: 10568074,
  operating_income: 4795586, ordinary_income: 6000000,
  income_before_taxes: 6965000, net_income: 4765000,
  operating_cf: 4000000, investing_cf: -3000000, financing_cf: -1000000,
  cf_cash_start: 6524000, cf_cash_end: 6524000,
};

// ── priceWindow: 表示期間の絞り込み（US=暦年 / JP=前年4月〜当年3月 / 0件は末尾200件）──
test("priceWindow: US は暦年で絞る", () => {
  const prices = [
    { time: "2022-12-31", close: 1 }, { time: "2023-06-01", close: 2 },
    { time: "2023-12-31", close: 3 }, { time: "2024-01-02", close: 4 },
  ];
  const r = D.priceWindow(prices, 2023, true);
  assert.deepEqual(r.displayPrices.map((p) => p.time), ["2023-06-01", "2023-12-31"]);
  assert.deepEqual(r.filteredPrices.map((p) => p.time), ["2023-06-01", "2023-12-31"]);
  assert.equal(r.startDate, "2023-01-01");
  assert.equal(r.endDate, "2023-12-31");
});
test("priceWindow: JP は前年4月〜当年3月", () => {
  const prices = [
    { time: "2022-03-31", close: 1 }, { time: "2022-04-01", close: 2 },
    { time: "2023-03-31", close: 3 }, { time: "2023-04-01", close: 4 },
  ];
  const r = D.priceWindow(prices, 2023, false);
  assert.deepEqual(r.displayPrices.map((p) => p.time), ["2022-04-01", "2023-03-31"]);
  assert.equal(r.startDate, "2022-04-01");
  assert.equal(r.endDate, "2023-03-31");
});
test("priceWindow: 0件は末尾200件フォールバック（filteredPrices は空のまま）", () => {
  const prices = Array.from({ length: 250 }, (_, i) => ({ time: "1999-01-01", close: i }));
  const r = D.priceWindow(prices, 2050, true);
  assert.equal(r.displayPrices.length, 200);
  assert.equal(r.filteredPrices.length, 0);
  assert.equal(r.displayPrices[0].close, 50); // slice(-200) = index 50..249
});

// ── rollingWindow: ローリング窓（アンカーは wall-clock でなく prices の最終バー日）──
const RW = [
  { time: "2024-02-29", close: 1 }, { time: "2025-01-06", close: 2 },
  { time: "2025-08-20", close: 3 }, { time: "2026-01-05", close: 4 },
  { time: "2026-03-30", close: 5 }, { time: "2026-08-20", close: 6 },
];

test("rollingWindow: MAX は全件・startDate は先頭バー", () => {
  const r = D.rollingWindow(RW, "MAX");
  assert.equal(r.startDate, "2024-02-29");
  assert.equal(r.endDate, "2026-08-20");
  assert.equal(r.displayPrices.length, 6);
  assert.equal(r.fallback, false);
});

test("rollingWindow: 1Y は最終バー日から1年（境界は含む）", () => {
  const r = D.rollingWindow(RW, "1Y");
  assert.equal(r.startDate, "2025-08-20");
  assert.deepEqual(r.displayPrices.map((p) => p.time), ["2025-08-20", "2026-01-05", "2026-03-30", "2026-08-20"]);
});

test("rollingWindow: YTD は最終バーの年の 1/1 起点", () => {
  const r = D.rollingWindow(RW, "YTD");
  assert.equal(r.startDate, "2026-01-01");
  assert.deepEqual(r.displayPrices.map((p) => p.time), ["2026-01-05", "2026-03-30", "2026-08-20"]);
});

test("rollingWindow: 月末クランプ（3/31 の1ヶ月前は 2/28・うるう年は 2/29）", () => {
  const p2025 = [{ time: "2025-02-28", close: 1 }, { time: "2025-03-31", close: 2 }];
  assert.equal(D.rollingWindow(p2025, "1M").startDate, "2025-02-28");
  const p2024 = [{ time: "2024-02-29", close: 1 }, { time: "2024-03-31", close: 2 }];
  assert.equal(D.rollingWindow(p2024, "1M").startDate, "2024-02-29");
});

test("rollingWindow: 窓が2本未満なら全件へフォールバックし fallback=true", () => {
  const r = D.rollingWindow(RW, "1M");     // 2026-07-20 以降は 1 本しかない
  assert.equal(r.fallback, true);
  assert.equal(r.displayPrices.length, 6);
  assert.equal(r.startDate, "2026-07-20");  // 起点は「求めた窓」を保持する（表示側が事情を説明できる）
});

test("rollingWindow: 空配列と未知キー", () => {
  const e = D.rollingWindow([], "1Y");
  assert.deepEqual(e.displayPrices, []);
  assert.equal(e.startDate, null);
  assert.equal(e.endDate, null);
  const u = D.rollingWindow(RW, "7X");
  assert.equal(u.displayPrices.length, 6);   // 未知キーは全件（壊さない）
  assert.equal(u.startDate, null);
});

// ── fitLogicalRange: 少数バー時の中央寄せパディング（spec §9・LWC v4.2.3 に maxBarSpacing が無いための手実装）──
test("fitLogicalRange: 十分な本数は素の fitContent（境界はちょうど幅一致も fit 側）", () => {
  assert.deepEqual(D.fitLogicalRange(300, 900), { fit: true });
  assert.deepEqual(D.fitLogicalRange(60, 900), { fit: true });   // 60*15 = 900（等号は fit）
});

test("fitLogicalRange: 境界の1本下はパディング分岐へ落ちる", () => {
  const r = D.fitLogicalRange(59, 900);
  assert.equal(r.fit, false);
  assert.equal(r.from, -0.5);      // (900/15 - 59)/2 = 0.5
  assert.equal(r.to, 58.5);        // barCount-1 + pad
});

test("fitLogicalRange: 少数バーは中央寄せ（pad 対称・全バーが必ず可視域に入る）", () => {
  const r = D.fitLogicalRange(35, 900);
  assert.deepEqual(r, { fit: false, from: -12.5, to: 46.5 });
  assert.equal(r.from + r.to, 34);            // 対称性: 中心 = (barCount-1)/2
  assert.ok(r.from <= 0 && r.to >= 34);       // 全バー可視
});

test("fitLogicalRange: maxBarSpacing は第3引数で上書きできる（既定 15）", () => {
  assert.deepEqual(D.fitLogicalRange(35, 900, 30), { fit: true });   // 35*30 = 1050 >= 900
  assert.equal(D.fitLogicalRange(35, 900, 10).from, -27.5);          // (900/10 - 35)/2 = 27.5
});

test("fitLogicalRange: 0本/幅0/無効入力は null（非表示時 skip の根拠）", () => {
  assert.equal(D.fitLogicalRange(0, 900), null);
  assert.equal(D.fitLogicalRange(35, 0), null);
  assert.equal(D.fitLogicalRange(35, -10), null);
  assert.equal(D.fitLogicalRange(null, 900), null);
  assert.equal(D.fitLogicalRange(35, 900, 0), null);
});

// ── periodLabel: stock-title 文言（絞り込みの有無で分岐）──
test("periodLabel: US 絞り込みあり", () => {
  assert.equal(
    D.periodLabel("Apple", "AAPL", 2023, true, true),
    "Apple (AAPL) - 歴史的ローソク足時系列 [2023年1月 〜 2023年12月 経営期間トレンド]",
  );
});
test("periodLabel: JP 絞り込みあり", () => {
  assert.equal(
    D.periodLabel("トヨタ", "7203.T", 2023, false, true),
    "トヨタ (7203.T) - 歴史的ローソク足時系列 [2022年4月 〜 2023年3月 経営期間トレンド]",
  );
});
test("periodLabel: 絞り込みなしは直近市場ラベル＋未収録注記（G2）", () => {
  assert.equal(
    D.periodLabel("トヨタ", "7203.T", 2023, false, false),
    "トヨタ (7203.T) - 直近市場ローソク足時系列 [2023FY の価格データ未収録のため直近200営業日を表示]",
  );
});

// ── displayName / periodLabelParts（G1/G2/G3・spec §6）──
test("displayName: 社名が既に (ticker) を含む場合は付加しない（SPY 型二重の解消）", () => {
  assert.equal(D.displayName("S&P 500 ETF (SPY)", "SPY"), "S&P 500 ETF (SPY)");
  assert.equal(D.displayName("Apple", "AAPL"), "Apple (AAPL)");
  // QQQ/GOOGL の括弧連鎖（括弧内が ticker でない）は情報として維持＝D14
  assert.equal(D.displayName("Invesco QQQ (NASDAQ 100)", "QQQ"), "Invesco QQQ (NASDAQ 100) (QQQ)");
});

test("periodLabelParts: US/JP は main（社名＋種別）と period（[...] 注記）を分離して返す", () => {
  const us = D.periodLabelParts("Apple", "AAPL", 2023, true, true, false);
  assert.equal(us.main, "Apple (AAPL) - 歴史的ローソク足時系列");
  assert.equal(us.period, "[2023年1月 〜 2023年12月 経営期間トレンド]");
  const jp = D.periodLabelParts("トヨタ", "7203.T", 2023, false, true, false);
  assert.equal(jp.main, "トヨタ (7203.T) - 歴史的ローソク足時系列");
  assert.equal(jp.period, "[2022年4月 〜 2023年3月 経営期間トレンド]");
});

test("periodLabelParts: フォールバック（窓0件）は実窓との不一致を注記で明示する", () => {
  const p = D.periodLabelParts("トヨタ", "7203.T", 2023, false, false, false);
  assert.equal(p.main, "トヨタ (7203.T) - 直近市場ローソク足時系列");
  assert.equal(p.period, "[2023FY の価格データ未収録のため直近200営業日を表示]");
});

test("periodLabelParts: ETF は「年間市場トレンド」・フォールバック注記は FY 表記を避ける", () => {
  const on = D.periodLabelParts("S&P 500 ETF (SPY)", "SPY", 2025, true, true, true);
  assert.equal(on.period, "[2025年1月 〜 2025年12月 年間市場トレンド]");
  assert.doesNotMatch(on.period, /経営期間/);
  const fb = D.periodLabelParts("S&P 500 ETF (SPY)", "SPY", 2025, true, false, true);
  assert.equal(fb.period, "[価格データ未収録のため直近200営業日を表示]");
  assert.doesNotMatch(fb.period, /FY/);
});

test("periodLabel: periodLabelParts の薄いラッパ（SPY 型でティッカーが二重にならない）", () => {
  const p = D.periodLabelParts("Apple", "AAPL", 2023, true, true, false);
  assert.equal(D.periodLabel("Apple", "AAPL", 2023, true, true, false), p.main + " " + p.period);
  assert.equal(
    D.periodLabel("S&P 500 ETF (SPY)", "SPY", 2025, true, true, true),
    "S&P 500 ETF (SPY) - 歴史的ローソク足時系列 [2025年1月 〜 2025年12月 年間市場トレンド]",
  );
});

// ── rollingLabelParts: ローリング窓の見出し（FY 用 periodLabelParts とは別関数）──
test("rollingLabelParts: 1Y は「直近1年」と実期間を書く", () => {
  const win = { periodKey: "1Y", startDate: "2025-08-20", endDate: "2026-08-20", displayPrices: [1, 2], fallback: false };
  const r = D.rollingLabelParts("トヨタ自動車", "7203.T", win, false);
  assert.equal(r.main, "トヨタ自動車 (7203.T) - 歴史的ローソク足時系列");
  assert.equal(r.period, "[直近1年 2025年8月 〜 2026年8月]");
});

test("rollingLabelParts: YTD / MAX の呼び名", () => {
  const ytd = { periodKey: "YTD", startDate: "2026-01-01", endDate: "2026-08-20", fallback: false };
  assert.equal(D.rollingLabelParts("A", "A", ytd, false).period, "[年初来 2026年1月 〜 2026年8月]");
  const max = { periodKey: "MAX", startDate: "2009-01-05", endDate: "2026-08-20", fallback: false };
  assert.equal(D.rollingLabelParts("A", "A", max, false).period, "[全期間 2009年1月 〜 2026年8月]");
});

test("rollingLabelParts: fallback は理由を書く（FINAL-m5: 英字キー生埋め禁止・ROLL_NAME で和名に引き直す）", () => {
  const win = { periodKey: "1M", startDate: "2026-07-20", endDate: "2026-08-20", fallback: true };
  assert.equal(D.rollingLabelParts("A", "A", win, false).period, "[直近1ヶ月のデータが不足のため全期間を表示]");
});

test("rollingLabelParts: 社名が (ticker) を含むなら二重にしない", () => {
  const win = { periodKey: "1Y", startDate: "2025-08-20", endDate: "2026-08-20", fallback: false };
  assert.equal(D.rollingLabelParts("S&P 500 ETF (SPY)", "SPY", win, true).main, "S&P 500 ETF (SPY) - 歴史的ローソク足時系列");
});

// ── marketBasisFor: 市場別バリュエーション基準（MARKET_BASIS 単一ソース）──
test("marketBasisFor: US / JP の基準値", () => {
  assert.deepEqual(D.marketBasisFor(true),
    { perLow: 20.0, perHigh: 40.0, pbrLow: 2.0, pbrHigh: 15.0, label: "米国市場基準", equityMin: 30, currentLow: 150, currentHigh: null });
  assert.deepEqual(D.marketBasisFor(false),
    { perLow: 15.0, perHigh: 28.0, pbrLow: 1.0, pbrHigh: 3.0, label: "プロ基準", equityMin: 40, currentLow: 100, currentHigh: 150 });
});

test("marketBasisFor: 財務健全性の数値閾値を露出 (equityMin/currentLow/currentHigh)", () => {
  const jp = D.marketBasisFor(false), us = D.marketBasisFor(true);
  assert.equal(jp.equityMin, 40);
  assert.equal(jp.currentLow, 100);
  assert.equal(jp.currentHigh, 150); // JP: 100-150 帯
  assert.equal(us.equityMin, 30);
  assert.equal(us.currentLow, 150);
  assert.equal(us.currentHigh, null); // US: 単線
  // desc 文言は同一源(marketBasisFor)から生成され従来と一致（回帰固定）
  assert.equal(D.equityRatioDesc(false), "▶ 中長期安全性基準: 40.0% 以上で健全企業水準");
  assert.equal(D.currentRatioDesc(false), "▶ 短期支払能力基準: 100.0% 〜 150.0% 以上で安全圏");
  assert.equal(D.equityRatioDesc(true), "▶ 米国基準: 30.0% 以上 (自社株買い等で低下しやすい)");
  assert.equal(D.currentRatioDesc(true), "▶ 短期支払能力基準: 150.0% 以上で安全圏 (米国基準)");
});

// ── perStatus: PER 評価カード（しきい値・色・文言を verbatim 固定）──
test("perStatus: 0 はデータなし中立", () => {
  const b = D.marketBasisFor(false);
  assert.deepEqual(D.perStatus(0, b),
    { cardClass: "", valColor: "#cfe0f5", statusText: "▶ 収益評価: データなし" });
});
test("perStatus: 割安は green", () => {
  const b = D.marketBasisFor(false);
  assert.deepEqual(D.perStatus(b.perLow, b),
    { cardClass: "green", valColor: "#00e676", statusText: `▶ 収益評価: 割安圏 (${b.label}: ${b.perLow}倍以下)` });
});
test("perStatus: 割高は red", () => {
  const b = D.marketBasisFor(false);
  assert.deepEqual(D.perStatus(b.perHigh, b),
    { cardClass: "red", valColor: "#ff5c7a", statusText: `▶ 収益評価: 割高・過熱圏 (${b.label}: ${b.perHigh}倍以上)` });
});
test("perStatus: 中間は適正中立", () => {
  const b = D.marketBasisFor(false);
  assert.deepEqual(D.perStatus(20, b),
    { cardClass: "", valColor: "#cfe0f5", statusText: "▶ 収益評価: 適正水準 (標準レンジ内)" });
});

// ── pbrStatus: PBR 評価カード（gold/red/blue・US/JP 分岐）──
test("pbrStatus: 0 はデータなし中立", () => {
  const b = D.marketBasisFor(false);
  assert.deepEqual(D.pbrStatus(0, b, false),
    { cardClass: "", valColor: "#cfe0f5", statusText: "▶ 資産評価: データなし" });
});
test("pbrStatus: 解散価値以下は gold", () => {
  const b = D.marketBasisFor(false);
  assert.deepEqual(D.pbrStatus(b.pbrLow, b, false),
    { cardClass: "gold", valColor: "#ffd84d", statusText: `▶ 資産評価: 解散価値以下 (${b.label}: ${b.pbrLow}倍以下)` });
});
test("pbrStatus: 高プレミアムは red", () => {
  const b = D.marketBasisFor(false);
  assert.deepEqual(D.pbrStatus(b.pbrHigh, b, false),
    { cardClass: "red", valColor: "#ff5c7a", statusText: `▶ 資産評価: 高プレミアム評価 (${b.label}: ${b.pbrHigh}倍以上)` });
});
test("pbrStatus: 中間 blue は US/JP で文言分岐", () => {
  const jp = D.marketBasisFor(false), us = D.marketBasisFor(true);
  assert.deepEqual(D.pbrStatus(2, jp, false),
    { cardClass: "blue", valColor: "#38bdf8", statusText: "▶ 資産評価: 適正な資産評価水準" });
  assert.deepEqual(D.pbrStatus(5, us, true),
    { cardClass: "blue", valColor: "#38bdf8", statusText: "▶ 資産評価: 米国成長株水準 (標準レンジ内)" });
});

// ── equityRatioDesc / currentRatioDesc: 市場別の基準テキスト ──
test("equityRatioDesc / currentRatioDesc は US/JP で文言分岐", () => {
  assert.equal(D.equityRatioDesc(true), "▶ 米国基準: 30.0% 以上 (自社株買い等で低下しやすい)");
  assert.equal(D.equityRatioDesc(false), "▶ 中長期安全性基準: 40.0% 以上で健全企業水準");
  assert.equal(D.currentRatioDesc(true), "▶ 短期支払能力基準: 150.0% 以上で安全圏 (米国基準)");
  assert.equal(D.currentRatioDesc(false), "▶ 短期支払能力基準: 100.0% 〜 150.0% 以上で安全圏");
});

// ── yoyBadge: 前年比バッジ HTML（up/down/flat・欠損は空）──
test("yoyBadge: 増減・横ばい・欠損", () => {
  assert.equal(D.yoyBadge(110, 100), '<span class="kpi-yoy up">▲10.0%</span>');
  assert.equal(D.yoyBadge(90, 100), '<span class="kpi-yoy down">▼10.0%</span>');
  assert.equal(D.yoyBadge(100.2, 100), '<span class="kpi-yoy flat">▲0.2%</span>'); // |pct|<=0.5 は flat だが sign は正
  assert.equal(D.yoyBadge(100, 0), "");
  assert.equal(D.yoyBadge(100, null), "");
});

// ── cfFlowStatus: 営業/投資/財務CF のカード状態（符号→文言/色/クラス）──
test("cfFlowStatus: operating の +/-", () => {
  assert.deepEqual(D.cfFlowStatus(100, "operating"),
    { cardClass: "green", signText: "プラス", signColor: "#00e676", descText: "【本業が順調】" });
  assert.deepEqual(D.cfFlowStatus(-1, "operating"),
    { cardClass: "red", signText: "マイナス", signColor: "#ff1744", descText: "【本業が苦戦】" });
});
test("cfFlowStatus: investing は負が「攻めの経営」（緑赤が反転）", () => {
  assert.deepEqual(D.cfFlowStatus(-50, "investing"),
    { cardClass: "red", signText: "マイナス", signColor: "#ff1744", descText: "【攻めの経営】" });
  assert.deepEqual(D.cfFlowStatus(0, "investing"),
    { cardClass: "green", signText: "プラス", signColor: "#00e676", descText: "【守りの経営】" });
});
test("cfFlowStatus: financing の +/-", () => {
  assert.deepEqual(D.cfFlowStatus(0, "financing"),
    { cardClass: "green", signText: "プラス", signColor: "#00e676", descText: "【導入・成長期】" });
  assert.deepEqual(D.cfFlowStatus(-30, "financing"),
    { cardClass: "red", signText: "マイナス", signColor: "#ff1744", descText: "【成熟・衰退期】" });
});

// ── cfCompanyType: 3CF 符号の組合せ→企業タイプ（5分類）──
test("cfCompanyType: 5分類（type/icon/label）", () => {
  assert.deepEqual(D.cfCompanyType(100, -50, -30), { cfType: "excellent", icon: "crown", label: "優良企業タイプ" });
  assert.deepEqual(D.cfCompanyType(100, -50, 30), { cfType: "aggressive", icon: "rocket", label: "積極投資タイプ" });
  assert.deepEqual(D.cfCompanyType(-100, -50, 30), { cfType: "venture", icon: "flask", label: "ベンチャータイプ" });
  assert.deepEqual(D.cfCompanyType(-100, 50, 30), { cfType: "warn", icon: "warn", label: "ジリ脚タイプ" });
  assert.deepEqual(D.cfCompanyType(100, 50, -30), { cfType: "pivot", icon: "bars", label: "転換期・変革タイプ" });
});

// ── plSteps: 損益の段（core は常出・その他は hasValue ゲート）──
test("plSteps: 欠損項目(gross_profit)は段を出さない", () => {
  const fin = {
    net_sales: 1000, operating_income: 200, net_income: 100,
    income_before_taxes: 150, ordinary_income: 180, gross_profit: null,
  };
  const steps = D.plSteps(fin);
  assert.deepEqual(steps.map((s) => s.label),
    ["当期純利益", "税金等調整前当期純利益", "経常利益", "営業利益", "売上高"]);
  assert.deepEqual(steps.map((s) => s.val), [100, 150, 180, 200, 1000]);
  // gross_profit=0（実在値）は段を出す（hasValue は 0 を有効値扱い）
  assert.ok(D.plSteps({ ...fin, gross_profit: 0 }).some((s) => s.label === "売上総利益"));
});

test("plSteps: IFRS 型（経常0×税引前≠0）は経常段を省略する", () => {
  const ifrs = { net_sales: 6000000, operating_income: 0, ordinary_income: 0,
                 income_before_taxes: 3086701, net_income: 2000000, gross_profit: null };  // 9984.T FY2025 型
  assert.deepEqual(D.plSteps(ifrs).map((s) => s.label),
    ["当期純利益", "税金等調整前当期純利益", "営業利益", "売上高"]);
  // 税引前も0（＝実質欠測）なら従来どおり段を出す（省略条件を広げない錠）
  assert.ok(D.plSteps({ ...ifrs, income_before_taxes: 0 }).some((s) => s.label === "経常利益"));
});

// ── radarScores: 5指標スコア（0..100 clamp）＋ roe/roa 実値 ──
test("radarScores: スコア配列と roe/roa（持株会社は税引前利益で収益性評価）", () => {
  const fin = {
    net_income: 100, net_assets: 500, current_assets: 400, non_current_assets: 600,
    operating_income: 120, income_before_taxes: 240, net_sales: 1000,
    current_liabilities: 200,
  };
  const r = D.radarScores(fin, "7203.T"); // 通常銘柄=営業利益
  assert.equal(r.roe, 20);   // 100/500*100
  assert.equal(r.roa, 10);   // 100/1000*100
  assert.equal(r.scores.length, 5);
  // 収益性は opMargin=12% → clampScore(12,0,12)=100
  assert.equal(r.scores[2], 100);
  const h = D.radarScores(fin, "9984.T"); // 持株会社=税引前利益 24% → clamp(24,0,12)=100 も同様に100
  assert.equal(h.scores[2], 100);
});

// ── isFinancialPL: 金融（銀行・保険・証券）の PL 判定（値ベース単独・D16）──
test("isFinancialPL: 営業利益0×経常>0 の金融型だけ true", () => {
  assert.equal(D.isFinancialPL({ operating_income: 0, ordinary_income: 1500000 }), true);   // 8306.T 型（実DB 金融12銘柄36行）
  assert.equal(D.isFinancialPL({ operating_income: 0, ordinary_income: 0, income_before_taxes: 3086701 }), false); // 9984.T 型（経常0で自動排除）
  assert.equal(D.isFinancialPL({ operating_income: 4795586, ordinary_income: 6000000 }), false); // 通常銘柄
  assert.equal(D.isFinancialPL(null), false);
});

test("radarScores: 金融型は収益性を経常利益で代替評価（営業利益0の0点固定を解消）", () => {
  const bank = { net_income: 100, net_assets: 500, current_assets: 0, non_current_assets: 1000,
                 operating_income: 0, ordinary_income: 200, income_before_taxes: 210,
                 net_sales: 1000, current_liabilities: 0 };
  assert.equal(D.radarScores(bank, "8306.T").scores[2], 100);   // 経常率 20% → clampScore(20,0,12)=100（従来は 0 点）
  // 非金融は営業利益のまま（経常で代替していないことの錠: 経常24% でなく 営業6% が使われる）
  const normal = { net_income: 100, net_assets: 500, current_assets: 400, non_current_assets: 600,
                   operating_income: 60, ordinary_income: 240, income_before_taxes: 240,
                   net_sales: 1000, current_liabilities: 200 };
  assert.equal(D.radarScores(normal, "7203.T").scores[2], 50);  // opMargin 6% → clampScore(6,0,12)=50
  // 持株会社は従来どおり税引前利益（HOLDING 特例が先・非衝突）
  const holding = { net_income: 100, net_assets: 500, current_assets: 400, non_current_assets: 600,
                    operating_income: 0, ordinary_income: 0, income_before_taxes: 240,
                    net_sales: 1000, current_liabilities: 200 };
  assert.equal(D.radarScores(holding, "9984.T").scores[2], 100);
});

// ── volumeColorData: 出来高バーの色（陽線/陰線）──
test("volumeColorData: close>=open は赤系 / < は青系", () => {
  const out = D.volumeColorData([
    { time: "a", volume: 10, close: 5, open: 4 },
    { time: "b", volume: 20, close: 3, open: 4 },
    { time: "c", close: 5, open: 5 },
  ]);
  assert.deepEqual(out, [
    { time: "a", value: 10, color: "rgba(218,10,55,0.32)" },
    { time: "b", value: 20, color: "rgba(20,80,215,0.32)" },
    { time: "c", value: 0, color: "rgba(218,10,55,0.32)" }, // 同値=赤系, volume 欠損=0
  ]);
});

// ── テクニカル純関数: verbatim relocate の同値確認（代表挙動）──
test("calcMA: 期間平均", () => {
  const out = D.calcMA([{ time: "a", close: 2 }, { time: "b", close: 4 }, { time: "c", close: 6 }], 2);
  assert.equal(out.length, 2);
  assert.equal(out[out.length - 1].value, 5);
  assert.deepEqual(out[0], { time: "b", value: 3 });
});
test("calcBB: upper/mid/lower（mid=移動平均）", () => {
  const prices = Array.from({ length: 5 }, (_, i) => ({ time: String(i), close: i + 1 }));
  const r = D.calcBB(prices, 3, 2);
  assert.equal(r.mid[0].value, 2);   // (1+2+3)/3
  assert.ok(r.upper[0].value > r.mid[0].value && r.lower[0].value < r.mid[0].value);
});
test("calcRSI: 一貫上昇は 100 近傍 / 短すぎは空", () => {
  assert.deepEqual(D.calcRSI([{ time: "a", close: 1 }], 14), []);
  const up = Array.from({ length: 20 }, (_, i) => ({ time: String(i), close: i + 1 }));
  const r = D.calcRSI(up, 14);
  assert.equal(r[r.length - 1].value, 99.01); // avgLoss=0 → rs=100 → 100-100/101=99.01
});
test("calcEMA: 先頭 period-1 は null, period-1 は単純平均", () => {
  const out = D.calcEMA([1, 2, 3, 4], 2);
  assert.equal(out[0], null);
  assert.equal(out[1], 1.5); // (1+2)/2
});
test("calcMACD: line/signal/histogram を返す（histogram に色）", () => {
  const prices = Array.from({ length: 60 }, (_, i) => ({ time: String(i), close: 100 + Math.sin(i) * 5 }));
  const r = D.calcMACD(prices);
  assert.ok(Array.isArray(r.macdLine) && Array.isArray(r.signalLine) && Array.isArray(r.histogram));
  if (r.histogram.length) assert.ok(/^rgba\(/.test(r.histogram[0].color));
});
test("calcZigZag / autoZigZagDeviation: pivots と自動閾値レンジ", () => {
  assert.deepEqual(D.calcZigZag([{ time: "a", close: 1, high: 1, low: 1 }], 0.03), []);
  const dev = D.autoZigZagDeviation(Array.from({ length: 5 }, (_, i) => ({ close: i })));
  assert.equal(dev, 0.03); // length<10 は既定 0.03
  const dev2 = D.autoZigZagDeviation(Array.from({ length: 20 }, (_, i) => ({ close: 100 + i })));
  assert.ok(dev2 >= 0.025 && dev2 <= 0.08);
});
test("detectSR: resistance / support クラスタを返す", () => {
  const prices = Array.from({ length: 40 }, (_, i) => ({ high: 100 + (i % 5), low: 90 - (i % 5) }));
  const r = D.detectSR(prices);
  assert.ok(Array.isArray(r.resistance) && Array.isArray(r.support));
});

// ── 定数 export（Task2 の detail-charts が参照）──
test("定数を verbatim で同梱 export する", () => {
  assert.deepEqual(D.COMPARE_COLORS,
    ["#5cf0ff", "#ff5ca8", "#ffd84d", "#a35cff", "#34f5cf", "#ff8a2a", "#3aa6ff", "#ff4d6d"]);
  assert.ok(D.HOLDING_COMPANIES instanceof Set && D.HOLDING_COMPANIES.has("9984.T"));
  assert.deepEqual(D.FIN_COLORS.bs.eq, ["#ffd84d", "#c87600"]);
  assert.deepEqual(D.CF_BADGE_PAIR.excellent, ["#ffd84d", "#c87600"]);
});

// ── INDICATOR_GLOSSARY / ANALYSIS_DISCLAIMER: 分析グロッサリ・免責データ（規制安全＝中立・売買/予測語なし）──
test("INDICATOR_GLOSSARY: shape and required terms", () => {
  assert.ok(Array.isArray(D.INDICATOR_GLOSSARY));
  const required = ["ma", "bb", "rsi", "macd", "sr", "zigzag", "volume", "percent-b",
    "keltner", "obv", "vwap",
    "equity-ratio", "current-ratio", "roe", "roa", "op-margin", "net-margin", "per", "pbr"];
  const terms = new Set(D.INDICATOR_GLOSSARY.map((g) => g.term));
  for (const t of required) assert.ok(terms.has(t), `missing term: ${t}`);
  assert.equal(terms.size, D.INDICATOR_GLOSSARY.length, "duplicate term");
  for (const g of D.INDICATOR_GLOSSARY) {
    assert.equal(typeof g.term, "string");
    assert.ok(g.read && typeof g.read === "string");
    assert.ok(g.def && typeof g.def === "string");
  }
});

test("INDICATOR_GLOSSARY: def/read contain no trade/forecast words", () => {
  for (const g of D.INDICATOR_GLOSSARY) {
    const txt = g.read + "　" + g.def;
    for (const re of FORBIDDEN.ALL) {
      assert.ok(!re.test(txt), `forbidden word in "${g.term}": ${re} :: ${txt}`);
    }
  }
});

test("INDICATOR_GLOSSARY has cross-section terms", () => {
  const terms = D.INDICATOR_GLOSSARY.map(g => g.term);
  ["パーセンタイル", "中央値", "四分位", "同市場比較"].forEach(t => assert.ok(terms.includes(t), t));
});

test("ANALYSIS_DISCLAIMER: nonempty education-frame string", () => {
  assert.equal(typeof D.ANALYSIS_DISCLAIMER, "string");
  assert.ok(D.ANALYSIS_DISCLAIMER.length > 20);
});

// ── signalDigest（テクニカル現在地サマリ・Feature#2）──────────────────
//  規制安全（no-score 構造固定・売買/予測語彙非命中）と time-index 整合・no-data 畳みを錠。
const STATE_ENUM = new Set([
  'MA5>MA25>MA75の並び', 'MA75>MA25>MA5の並び', '並びは混在',
  '買われ過ぎの目安圏(70以上)', '売られ過ぎの目安圏(30以下)', '中立圏',
  'MACD線がシグナル線の上', 'MACD線がシグナル線の下',
  '上限バンドの外側', '下限バンドの外側', 'バンド内側',
  '算出済み', '直近の確定区間はトレンド', '直近の確定区間はレンジ',
  '陽線(終値≥始値)', '陰線', 'データ不足',
  // Task4(adx/atr descriptor 追加分)の中立状態語（_adxState/_atrVolState の閉集合）
  '方向感が強い', 'やや方向感あり', '弱い・レンジ気味',
  '振れ大きめ', '通常', '静穏',
  // Task(keltner/obv/vwap descriptor)の中立状態語
  '上限チャネルの外側', 'チャネル内側', '下限チャネルの外側',
  '終値がVWAPの上', 'VWAP近辺', '終値がVWAPの下',
  '直近20日で上向き', 'ほぼ横ばい', '直近20日で低下',
]);

function synthPrices(n) {
  const out = []; let p = 100;
  for (let i = 0; i < n; i++) {
    const d = new Date(2020, 0, 1 + i); const t = d.toISOString().slice(0, 10);
    const o = p; p = p * (1 + (Math.sin(i / 7) * 0.01)); const c = p;
    out.push({ time: t, open: o, high: Math.max(o, c) * 1.01, low: Math.min(o, c) * 0.99, close: c, volume: 1000 + i });
  }
  return out;
}

test("signalDigest: 12 descriptors, no numeric score fields, state in closed enum", () => {
  const all = synthPrices(300);
  const disp = all.slice(-120);
  const ds = D.signalDigest(disp, all);
  // Task4(adx/atr)で 7→9、本Task(keltner/vwap/obv)で 9→12。
  assert.equal(ds.length, 12);
  for (const d of ds) {
    assert.ok(typeof d.key === "string" && typeof d.label === "string" && typeof d.term === "string");
    assert.ok(STATE_ENUM.has(d.state), `state not in enum: ${d.state}`);
    // no-score 構造固定: numeric スコア用フィールドを持たない
    assert.equal(d.value, undefined);
    assert.equal(d.score, undefined);
    assert.equal(d.weight, undefined);
    assert.equal(typeof d.readout, "string");
  }
});

// FINAL-B（本人決定）: VWAP は表示ウィンドウ先頭を基準にする指標のため、窓が1年を超えると乖離%が
//  指標として意味を持たなくなる（実測: 1Y −1.3%・5Y +25.3%・MAX +220.3%）。「事実の表示」という
//  立て付け上、意味を失った数値を他の行と同じ顔で並べない＝行自体を descriptor から省く。
//  境界は displayPrices の実日付スパン（暦日）> 366 で判定（selectedPeriod の文字列に依存しない）。
test("signalDigest: 窓の実日付スパンが1年(366日)を超えると VWAP 行を丸ごと省く（FINAL-B・本人決定）", () => {
  const within = synthPrices(367);   // 連日366本 = 先頭〜末尾スパン366日（境界＝1Y相当・非表示にしない）
  const over = synthPrices(368);     // 連日368本 = スパン367日（1Y超・非表示にする）
  const dsWithin = D.signalDigest(within, within);
  const dsOver = D.signalDigest(over, over);
  assert.equal(dsWithin.length, 12);
  assert.ok(dsWithin.some((d) => d.key === "vwap"), "366日以内は VWAP 行を出す");
  assert.equal(dsOver.length, 11);
  assert.ok(!dsOver.some((d) => d.key === "vwap"), "367日超は VWAP 行を出さない");
});

test("signalDigest: labels/states contain no trade/forecast words", () => {
  const all = synthPrices(300);
  const ds = D.signalDigest(all.slice(-120), all);
  for (const d of ds) {
    const txt = [d.label, d.state, d.readout, d.note || ""].join("　");
    for (const re of FORBIDDEN.ALL) assert.ok(!re.test(txt), `forbidden in ${d.key}: ${re} :: ${txt}`);
  }
});

test("signalDigest: current value indexed to display window end, not allPrices tail (H7)", () => {
  const all = synthPrices(300);
  const disp = all.slice(0, 120); // 過去窓（末尾=all[119]・all 末尾=all[299] とは別日）
  const ds = D.signalDigest(disp, all);
  const rsi = ds.find((d) => d.key === "rsi");

  // フル履歴 RSI 系列から「disp 末尾の日付」の値と「all 末尾（今日）」の値を取り出す。
  const rsiSeries = D.calcRSI(all, 14);
  const dispEndTime = disp[disp.length - 1].time;
  const atDispEnd = rsiSeries.find((r) => r.time === dispEndTime);
  const atToday = rsiSeries[rsiSeries.length - 1];
  assert.ok(atDispEnd, "RSI series should cover disp end date");

  // H7 不変条件: readout は disp 末尾日の RSI 値であり、all 末尾（今日）の値ではない。
  // （恒真アサートでなく実値で照合する＝allPrices-tail indexing への回帰を検出できる）
  assert.equal(rsi.readout, "RSI " + atDispEnd.value);
  assert.notEqual(atDispEnd.value, atToday.value, "test data must make disp-end and today differ");
  assert.notEqual(rsi.readout, "RSI " + atToday.value);
});

test("signalDigest: thin history folds to データ不足, no crash", () => {
  const ds = D.signalDigest(synthPrices(5), synthPrices(5));
  // Task4(adx/atr)で 7→9、本Task(keltner/vwap/obv)で 9→12。新規3件のうち keltner/obv は データ不足 に畳む（vwap は窓最小長を要求しないため実値が出ることがある）。
  assert.equal(ds.length, 12);
  assert.ok(ds.some((d) => d.state === "データ不足"));
});

// S/R 用の決定論ピーク列: 谷=100。近い抵抗=122(count1)・遠い抵抗=150/160/170(各count3)・末尾close=120。
// これで「count 降順 top-3(150/160/170)」は近い 122 を脱落させる＝M7 の反例になる。
function synthSRSeries() {
  const A = []; let t = 0;
  const bar = (o, h, l, c) => { const d = new Date(2020, 0, 1 + t++); return { time: d.toISOString().slice(0, 10), open: o, high: h, low: l, close: c, volume: 1000 }; };
  const valley = () => A.push(bar(100, 100.8, 99.2, 100));
  const peak = (lvl) => A.push(bar(100, lvl, 99, 100.5));
  const valleys = (n) => { for (let i = 0; i < n; i++) valley(); };
  valleys(4);
  peak(122); valleys(4);
  peak(150); valleys(4); peak(150); valleys(4); peak(150); valleys(4);
  peak(160); valleys(4); peak(160); valleys(4); peak(160); valleys(4);
  peak(170); valleys(4); peak(170); valleys(4); peak(170); valleys(4);
  for (let i = 0; i < 5; i++) A.push(bar(120, 120.5, 119.5, 120)); // 末尾=現在地 close 120（ピボット検出外）
  return A;
}

test("detectSR: maxPerSide caps per side (default 3) and Infinity returns all clusters (M7)", () => {
  const A = synthSRSeries();
  const def = D.detectSR(A);
  const all = D.detectSR(A, Infinity);
  assert.ok(def.resistance.length <= 3, "default caps resistance to top-3");
  assert.ok(all.resistance.length > def.resistance.length, "Infinity returns more clusters");
  assert.ok(!def.resistance.some((r) => r.price === 122), "near 122 dropped by default top-3-by-count");
  assert.ok(all.resistance.some((r) => r.price === 122), "near 122 present with Infinity");
});

test("signalDigest S/R: picks nearest-by-distance level, not top-3-by-count (M7)", () => {
  const A = synthSRSeries();
  const sr = D.signalDigest(A, A).find((d) => d.key === "sr");
  assert.equal(sr.state, "算出済み");
  // close=120 に最も近い抵抗は 122(+1.7%)。top-3(150/160/170)しか見なければ +25.0% になってしまう。
  assert.match(sr.readout, /直近の抵抗まで \+1\.7%/);
  assert.doesNotMatch(sr.readout, /\+25\.0%/);
});

test("signalDigest S/R: computed from display window (dp), independent of allPrices tail (window-aware)", () => {
  const disp = synthSRSeries(); // close ~120・抵抗 122 近傍（2020 の日付）
  // all = disp ＋ はるかに高い直近水準(500)の後続 bar（2022）。S/R が ap を使うなら巨大な%になるはず。
  const tail = [];
  for (let i = 0; i < 300; i++) { const d = new Date(2022, 0, 1 + i); tail.push({ time: d.toISOString().slice(0, 10), open: 500, high: 505, low: 495, close: 500, volume: 1000 }); }
  const all = disp.concat(tail);
  const srDispOnly = D.signalDigest(disp, disp).find((d) => d.key === "sr");
  const srWithHugeAll = D.signalDigest(disp, all).find((d) => d.key === "sr");
  // S/R は dp（第1引数=表示期間）から算出されるので allPrices 末尾(500)に影響されず一致する。
  assert.equal(srWithHugeAll.readout, srDispOnly.readout);
  assert.match(srWithHugeAll.readout, /直近の抵抗まで \+1\.7%/);
});

// 近接マージ検証用の決定論 builder（synthSRSeries と同じ谷=100・末尾 close=120・ピーク間は谷4本）。
function srSeriesFromPeaks(peaks) {
  const A = []; let t = 0;
  const bar = (o, h, l, c) => { const d = new Date(2020, 0, 1 + t++); return { time: d.toISOString().slice(0, 10), open: o, high: h, low: l, close: c, volume: 1000 }; };
  const valley = () => A.push(bar(100, 100.8, 99.2, 100));
  const peak = (lvl) => A.push(bar(100, lvl, 99, 100.5));
  const valleys = (n) => { for (let i = 0; i < n; i++) valley(); };
  valleys(4);
  peaks.forEach((p) => { peak(p); valleys(4); });
  for (let i = 0; i < 5; i++) A.push(bar(120, 120.5, 119.5, 120));
  return A;
}

test("detectSR: 近接クラスタ(<1%)を count 加重平均＋count 合算でマージ", () => {
  // 一次帯1.5% の greedy 分割で {150,151.5,152.1}(avg 151.2・count3) と {152.4}(count1) に割れる。
  // 隣接ギャップ 0.79% < 1% → マージ後 price=(151.2*3+152.4*1)/4=151.5・count=4。
  const A = srSeriesFromPeaks([150, 151.5, 152.1, 152.4]);
  const r = D.detectSR(A, Infinity).resistance;
  assert.equal(r.length, 1);
  assert.ok(Math.abs(r[0].price - 151.5) < 1e-9);
  assert.equal(r[0].count, 4);
});

test("detectSR: ≥1% 離れたクラスタはマージしない（一次帯の断片是正に閉じる）", () => {
  const A = srSeriesFromPeaks([150, 150, 153.5, 153.5]);   // 隣接 2.33%
  const r = D.detectSR(A, Infinity).resistance;
  assert.deepEqual(r.map((x) => [x.price, x.count]), [[150, 2], [153.5, 2]]);
});

test("signalDigest S/R: マージ後の強度（合算 count）が readout に出る（単一源）", () => {
  const A = srSeriesFromPeaks([150, 151.5, 152.1, 152.4]);
  const sr = D.signalDigest(A, A).find((d) => d.key === "sr");
  assert.match(sr.readout, /直近の抵抗まで \+\d+\.\d%（強度4）/);   // マージ前は 強度3
});

test("srNearest: 終値の直上/直下の最寄りレベルを返す（digest と同一源）", () => {
  const A = synthSRSeries();                    // close=120・抵抗 122(×1)/150/160/170・支持 99
  const nr = D.srNearest(D.detectSR(A, Infinity), 120);
  assert.equal(nr.up.price, 122);
  assert.equal(nr.up.count, 1);
  assert.equal(nr.dn.price, 99);
  const sd = D.signalDigest(A, A).find((d) => d.key === "sr");
  assert.match(sd.readout, new RegExp("直近の抵抗まで \\+" + (((nr.up.price - 120) / 120) * 100).toFixed(1) + "%"));
});

test("srNearest: 片側不在は null・側は close との大小だけで決まる（R が下側になり得る）", () => {
  const nr = D.srNearest({ resistance: [{ price: 90, count: 1 }], support: [{ price: 80, count: 2 }] }, 100);
  assert.equal(nr.up, null);
  assert.equal(nr.dn.price, 90);      // R クラスタでも close 未満なら「直近の支持」側（M7 既存仕様＝§8.4 の用語集注記の根拠）
  assert.deepEqual(D.srNearest({ resistance: [], support: [] }, 100), { up: null, dn: null });
  assert.deepEqual(D.srNearest(null, 100), { up: null, dn: null });
});

test("srLabelPlan: 終値±1% のレベルはラベルを抑制（終値バッジ埋没の解消）", () => {
  const plan = D.srLabelPlan(
    [{ price: 100.5, count: 9 }, { price: 120, count: 4 }],
    [{ price: 99.6, count: 8 }, { price: 80, count: 3 }],
    100);
  assert.deepEqual(plan.resistance, [false, true]);   // 100.5=+0.5% は抑制
  assert.deepEqual(plan.support, [false, true]);      // 99.6=-0.4% は抑制
});

test("srLabelPlan: 既採用と <1% は cross-side でも抑制（count 降順に採用）", () => {
  const plan = D.srLabelPlan(
    [{ price: 120, count: 5 }, { price: 120.5, count: 4 }],
    [{ price: 119.5, count: 3 }],
    100);
  assert.deepEqual(plan.resistance, [true, false]);   // 120.5 は 120 と 0.42%
  assert.deepEqual(plan.support, [false]);            // 119.5 も 120 と 0.42%（cross-side）
});

test("srLabelPlan: ラベルは各側 top-2 まで（3本目以降は常に false）＋縮退入力", () => {
  const plan = D.srLabelPlan(
    [{ price: 120, count: 5 }, { price: 130, count: 4 }, { price: 140, count: 3 }], [], 100);
  assert.deepEqual(plan.resistance, [true, true, false]);
  assert.deepEqual(plan.support, []);
  assert.deepEqual(D.srLabelPlan([], [], 100), { resistance: [], support: [] });
  assert.deepEqual(D.srLabelPlan([{ price: 120, count: 1 }], [], 0),
    { resistance: [false], support: [] });            // close 不正は全 false（決定論の縮退）
});

test("srLabelPlan: tie-break は count 降順 → 終値に近い順 → R 優先（決定論）", () => {
  const plan = D.srLabelPlan([{ price: 110, count: 3 }], [{ price: 109, count: 3 }], 100);
  assert.deepEqual(plan.support, [true]);       // 同 count なら終値に近い S(109・距離9) が先
  assert.deepEqual(plan.resistance, [false]);   // 110 は 109 と 0.92% → 抑制
  const same = D.srLabelPlan([{ price: 110, count: 3 }], [{ price: 90, count: 3 }], 100);
  assert.deepEqual(same.resistance, [true]);    // 距離同値(10)なら R 優先・互いに ≥1% で共存
  assert.deepEqual(same.support, [true]);
});

// ── healthTrendSeries（財務健全性トレンド・Feature#3）──────────────────
test("healthTrendSeries: per-ratio missing gate → null (not 0%)", () => {
  const data = { currency: "JPY", financials_trend: {
    "2021": { net_assets: 500, current_assets: 300, non_current_assets: 700, current_liabilities: 200, non_current_liabilities: 300, cf_cash_end: 120 },
    "2022": { current_assets: 300, non_current_assets: 700 }, // net_assets/負債/現金 欠損
  }};
  const s = D.healthTrendSeries(data, false);
  assert.deepEqual(s.years, ["2021", "2022"]);
  assert.equal(typeof s.equityRatio[0], "number");
  assert.equal(s.equityRatio[1], null);   // net_assets 欠損 → 0% でなく null
  assert.equal(s.currentRatio[1], null);  // current_liabilities 欠損 → null
  assert.equal(s.cash[1], null);          // cf_cash_end 欠損 → null
  assert.equal(s.totalLiab[1], null);     // 負債両方欠損 → null
  assert.equal(s.cash[0], 120);
  assert.equal(s.totalLiab[0], 500);      // 200 + 300
  assert.equal(s.basis.equityMin, 40);
  assert.equal(s.basis.currentHigh, 150);
});

test("healthTrendSeries: ETF (financials_trend={}) → 空系列", () => {
  const s = D.healthTrendSeries({ currency: "JPY", financials_trend: {} }, false);
  assert.deepEqual(s.years, []);
  assert.deepEqual(s.equityRatio, []);
  assert.equal(s.basis.equityMin, 40);
});

test("healthTrendSeries: 流動負債0（銀行型）は流動比率を null 欠測化（0% 偽実線の根絶）", () => {
  const data = { currency: "JPY", financials_trend: {
    "2024": { net_sales: 6838439, current_assets: 0, non_current_assets: 413113501,
              current_liabilities: 0, non_current_liabilities: 390000000,
              net_assets: 18000000, cf_cash_end: 50000000 },
    "2025": { net_sales: 7000000, current_assets: 30000000, non_current_assets: 60000000,
              current_liabilities: 25000000, non_current_liabilities: 20000000,
              net_assets: 45000000, cf_cash_end: 6524000 },
  }};
  const s = D.healthTrendSeries(data, false);
  assert.equal(s.currentRatio[0], null);              // 分母0 → 0.0% でなく欠測点
  assert.equal(typeof s.currentRatio[1], "number");   // 通常年は従来どおり実値（非退行）
  assert.equal(typeof s.equityRatio[0], "number");    // 自己資本比率は銀行でも算出可＝巻き込み禁止
  assert.equal(s.cash[0], 50000000);                  // 現金系列も巻き込まない
});

// ── dupontFactorSeries / fcfTrendSeries（財務系列・束D Task5）──────────────
test("dupontFactorSeries: 全年・欠測null点・ETF空", () => {
  const data = { financials_trend: {
    "2023": { net_income: 100, net_sales: 1000, current_assets: 400, non_current_assets: 600, net_assets: 500 },
    "2024": { net_income: 120, net_sales: 1100, current_assets: 400, non_current_assets: 600 }, // net_assets欠測
  }};
  const s = D.dupontFactorSeries(data);
  assert.deepEqual(s.years, ["2023", "2024"]);
  assert.equal(s.equityMultiplier[0], 2);      // 1000/500
  assert.equal(s.equityMultiplier[1], null);   // 欠測
  assert.equal(s.roe[1], null);
  assert.deepEqual(D.dupontFactorSeries({ financials_trend: {} }).years, []); // ETF空
});

test("fcfTrendSeries: fcf/margin/conversion と 内訳CF・欠測null点", () => {
  const data = { financials_trend: {
    "2024": { operating_cf: 4000000, investing_cf: -3000000, net_sales: 48036704, net_income: 4765000 },
    "2025": { net_sales: 50000000 }, // CF欠測
  }};
  const s = D.fcfTrendSeries(data);
  assert.equal(s.fcf[0], 1000000);
  assert.equal(s.fcf[1], null);
  assert.equal(s.cashConversion[1], null);
  assert.equal(s.operatingCf[0], 4000000);
  assert.equal(s.investingCf[1], null);
});

// ── dupontDescriptor（中立driver句・束D Task7）────────────────────
// 注: 計画書は本テストローカルに `const FORBIDDEN = [...]`(文字列配列) を定義するが、本ファイルは
// 冒頭で `const FORBIDDEN = require("./fixtures/forbidden_terms.js")`（regex 版・既存2テストが使用）
// を既に束縛済みのため名前が衝突する（再宣言は SyntaxError）。同じ規制安全の意図（売買/予測語彙ゼロ）を
// 単一源の共有 fixture（FORBIDDEN.ALL）で満たす形に寄せる。
test("dupontDescriptor: 3因数+ROE+中立driver・純資産ベース明示・禁止語彙0", () => {
  const d = D.dupontDescriptor(TOYOTA);
  assert.equal(d.factors.length, 3);
  assert.equal(d.factors[0].termKey, "net-margin");
  assert.equal(d.factors[1].termKey, "asset-turnover");
  assert.equal(d.factors[2].termKey, "financial-leverage");
  assert.ok(Math.abs(d.roe.value - F.roe(TOYOTA)) < 1e-9);
  assert.match(d.driver.text, /純資産ベース/);
  for (const re of FORBIDDEN.ALL) assert.ok(!re.test(d.driver.text), "禁止語: " + re);
  // 黒字年（TOYOTA・roe>=0）は従来どおり「押し上げ」句を維持（両分岐を固定・findings#1）。
  assert.ok(d.driver.text.includes("レバレッジはROEを押し上げますが財務リスクも高めます"));
  // findings#2: factors[i].value がラベルどおりの指標に束縛されていることを固定
  // （renderDuPont はインデックス依存でラベル/値を描画するため、値↔ラベルの取り違えを検知できるよう
  //   区別可能な非null値[純利益率0.53?/回転率/レバレッジ2倍]で個別に錠を掛ける）。
  assert.ok(Math.abs(d.factors[0].value - F.netMargin(TOYOTA)) < 1e-9);
  assert.ok(Math.abs(d.factors[1].value - F.assetTurnover(TOYOTA)) < 1e-9);
  assert.equal(d.factors[2].value, F.equityMultiplier(TOYOTA));
});

// findings#1: 赤字年（net_income<0・全4因数非null・roe<0）の driver 句は「押し上げ」を使わない。
// DuPont恒等式 roe = netMargin×assetTurnover×equityMultiplier より
// ∂roe/∂equityMultiplier = netMargin×assetTurnover は netMargin<0 のとき負＝レバレッジ上昇でROEはより負に
// 振れる（"押し上げ"は方向が逆）。赤字年は符号ゲートで「押し上げ」を回避し、マイナス幅の拡大を中立に記述する。
test("dupontDescriptor: 赤字年（roe<0）は「レバレッジはROEを押し上げます」を使わない・符号ゲート", () => {
  const LOSS = { net_income: -50, net_sales: 1000, current_assets: 400, non_current_assets: 600, net_assets: 500 };
  const d = D.dupontDescriptor(LOSS);
  assert.ok(d.roe.value < 0, "前提: 赤字年で ROE<0 のはず");
  assert.ok(!d.driver.text.includes("レバレッジはROEを押し上げます"), "赤字年に方向誤りの「押し上げ」句が残存: " + d.driver.text);
  assert.match(d.driver.text, /純資産ベース/);
  for (const re of FORBIDDEN.ALL) assert.ok(!re.test(d.driver.text), "禁止語: " + re);
});

test("dupontDescriptor: 欠測は値null・参考値フォールバック句", () => {
  const d = D.dupontDescriptor({ net_income: 100, net_sales: 1000 }); // 資産系欠測
  assert.equal(d.factors[1].value, null); // 回転率null
  assert.match(d.driver.text, /参考値|欠損/);
});

// ── fcfQualityDescriptor（中立quality句・束D Task8）────────────────
test("fcfQualityDescriptor: 概算FCF定義明示・中立・禁止語彙0", () => {
  const data = { financials_trend: {
    "2023": { operating_cf: 5000, investing_cf: -2000, net_sales: 100000, net_income: 4000 },
    "2024": { operating_cf: 4000, investing_cf: -6000, net_sales: 100000, net_income: 4500 }, // FCF負
  }};
  const q = D.fcfQualityDescriptor(data);
  assert.match(q.text, /概算FCF/);
  for (const re of FORBIDDEN.ALL) assert.ok(!re.test(q.text), "禁止語: " + re);
});

test("fcfQualityDescriptor: 全欠測はフォールバック句", () => {
  const q = D.fcfQualityDescriptor({ financials_trend: { "2024": { net_sales: 100 } } });
  assert.match(q.text, /概算FCF/);
});

// ── INDICATOR_GLOSSARY 束D新語（束D Task9）─────────────────────────
test("INDICATOR_GLOSSARY に束Dの新語が中立defで存在する", () => {
  const glo = D.INDICATOR_GLOSSARY;
  const keys = glo.map((g) => g.term);
  const newTerms = ["dupont", "asset-turnover", "financial-leverage", "fcf", "fcf-margin", "cash-conversion"];
  newTerms.forEach((k) => {
    assert.ok(keys.includes(k), "欠語: " + k);
  });
  glo.forEach((g) => {                                   // 全語 def は非空
    assert.ok(typeof g.def === "string" && g.def.length > 5);
    for (const re of FORBIDDEN.ALL) assert.ok(!re.test(g.def), g.term + " に禁止語: " + re);
  });
});

// ── sparklineSVG（純SVGビルダー・束D Task6）───────────────────────
test("sparklineSVG: 有効点>=2で polyline・null除外・<2は空svg", () => {
  const svg = D.sparklineSVG([1, null, 3, 4], { w: 60, h: 18 });
  assert.match(svg, /<svg/);
  assert.match(svg, /<polyline/);
  // 有効3点（index 0,2,3）が反映される＝points に3座標
  assert.equal((svg.match(/,/g) || []).length, 3); // "x,y" が3組
  const empty = D.sparklineSVG([null, 5], {});
  assert.match(empty, /<svg/);
  assert.doesNotMatch(empty, /<polyline/); // 有効1点→線なし
});

test("INDICATOR_GLOSSARY: cagr/growth-rate は read 付きで存在（売買/予測語なし）", () => {
  const g = require("../detail-rules.js").INDICATOR_GLOSSARY;
  const by = {}; g.forEach((e) => (by[e.term] = e));
  assert.ok(by["cagr"] && by["cagr"].read && by["cagr"].def);
  assert.ok(by["growth-rate"] && by["growth-rate"].read && by["growth-rate"].def);
  assert.doesNotMatch(by["cagr"].def + by["growth-rate"].def, /買い|売り|推奨|割安|割高/);
});

// ── calcATR: Wilder ATR（絶対値 + ATR%）──
test("calcATR: 長さ不足は空配列", () => {
  assert.deepEqual(D.calcATR([{ time: "d1", high: 1, low: 1, close: 1 }], 14), []);
});
test("calcATR: 一定TRなら ATR=TR・pct=TR/close*100", () => {
  // 毎バー high-low=10, gap無し（close=100固定）→ TR=10, ATR=10, pct=10
  const prices = [];
  for (let i = 0; i < 20; i++) prices.push({ time: "d" + i, high: 105, low: 95, close: 100 });
  const r = D.calcATR(prices, 5);
  assert.ok(r.length > 0);
  const last = r[r.length - 1];
  assert.equal(Math.round(last.value), 10);
  assert.equal(Math.round(last.pct), 10);
});
test("calcATR: フラット価格で NaN/Inf を出さない", () => {
  const prices = [];
  for (let i = 0; i < 20; i++) prices.push({ time: "d" + i, high: 50, low: 50, close: 50 });
  const r = D.calcATR(prices, 14);
  r.forEach((o) => { assert.ok(Number.isFinite(o.value)); assert.ok(Number.isFinite(o.pct)); });
});

// ── calcADX: Wilder ADX/DMI ──
test("calcADX: 長さ不足は空配列", () => {
  const short = [];
  for (let i = 0; i < 10; i++) short.push({ time: "d" + i, high: 2, low: 1, close: 1.5 });
  assert.deepEqual(D.calcADX(short, 14), []);
});
test("calcADX: 一貫上昇では +DI>-DI かつ ADX が高い", () => {
  const prices = [];
  let p = 100;
  for (let i = 0; i < 60; i++) { p += 2; prices.push({ time: "d" + i, high: p + 1, low: p - 1, close: p }); }
  const r = D.calcADX(prices, 14);
  assert.ok(r.length > 0);
  const last = r[r.length - 1];
  assert.ok(last.plusDI > last.minusDI);
  assert.ok(last.adx > 25);
  [last.adx, last.plusDI, last.minusDI].forEach((v) => assert.ok(Number.isFinite(v)));
});
test("calcADX: フラット価格で NaN/Inf を出さない（分母0ガード）", () => {
  const prices = [];
  for (let i = 0; i < 60; i++) prices.push({ time: "d" + i, high: 50, low: 50, close: 50 });
  const r = D.calcADX(prices, 14);
  r.forEach((o) => [o.adx, o.plusDI, o.minusDI].forEach((v) => assert.ok(Number.isFinite(v))));
});

// ── calcKeltner: EMA中心 ± mult×ATR チャネル ──
test("calcKeltner: 長さ不足は空の{upper,mid,lower}", () => {
  assert.deepEqual(D.calcKeltner([{ time: "d0", high: 1, low: 1, close: 1 }]), { upper: [], mid: [], lower: [] });
});
test("calcKeltner: ATR=0（定数価格）なら upper=mid=lower=価格", () => {
  const prices = [];
  for (let i = 0; i < 40; i++) prices.push({ time: "d" + i, high: 100, low: 100, close: 100, volume: 1000 });
  const r = D.calcKeltner(prices, 20, 2, 14);
  assert.ok(r.mid.length > 0);
  const lm = r.mid[r.mid.length - 1], lu = r.upper[r.upper.length - 1], ll = r.lower[r.lower.length - 1];
  assert.equal(lm.value, 100);
  assert.equal(lu.value, 100);
  assert.equal(ll.value, 100);
});
test("calcKeltner: バンド幅 = 2×ATR（既知値）", () => {
  // high=110 low=90 close=100 一定 → TR=20 → ATR=20 → band=2×20=40, mid=EMA(100)=100
  const prices = [];
  for (let i = 0; i < 40; i++) prices.push({ time: "d" + i, high: 110, low: 90, close: 100, volume: 1000 });
  const r = D.calcKeltner(prices, 20, 2, 14);
  const lm = r.mid[r.mid.length - 1], lu = r.upper[r.upper.length - 1], ll = r.lower[r.lower.length - 1];
  assert.equal(lm.value, 100);
  assert.equal(lu.value, 140);
  assert.equal(ll.value, 60);
  // time 整列: 3系列の末尾は同一 time
  assert.equal(lu.time, lm.time);
  assert.equal(ll.time, lm.time);
});
test("calcKeltner: フラット価格で NaN/Inf を出さない", () => {
  const prices = [];
  for (let i = 0; i < 40; i++) prices.push({ time: "d" + i, high: 50, low: 50, close: 50, volume: 0 });
  const r = D.calcKeltner(prices, 20, 2, 14);
  [...r.upper, ...r.mid, ...r.lower].forEach((o) => assert.ok(Number.isFinite(o.value)));
});

// ── calcOBV: On-Balance Volume（累計） ──
test("calcOBV: 長さ不足は空配列", () => {
  assert.deepEqual(D.calcOBV([{ time: "d0", close: 1, volume: 100 }]), []);
});
test("calcOBV: up=+vol / down=−vol / eq=±0 の累計", () => {
  const prices = [
    { time: "d0", close: 10, volume: 100 },
    { time: "d1", close: 11, volume: 50 },  // up  → +50 → 50
    { time: "d2", close: 10, volume: 40 },  // down → −40 → 10
    { time: "d3", close: 10, volume: 30 },  // eq  → ±0 → 10
    { time: "d4", close: 12, volume: 20 },  // up  → +20 → 30
  ];
  const r = D.calcOBV(prices);
  assert.equal(r.length, 4);
  assert.deepEqual(r.map((o) => o.value), [50, 10, 10, 30]);
  assert.equal(r[3].time, "d4");
});
test("calcOBV: 全バー出来高0でも NaN を出さず 0 累計", () => {
  const prices = [
    { time: "d0", close: 10, volume: 0 },
    { time: "d1", close: 11, volume: 0 },
    { time: "d2", close: 9, volume: 0 },
  ];
  const r = D.calcOBV(prices);
  r.forEach((o) => assert.ok(Number.isFinite(o.value)));
  assert.equal(r[r.length - 1].value, 0);
});

// ── calcVWAP: 期間アンカー（prices[0]起点）出来高加重平均 ──
test("calcVWAP: 空・総出来高0は空配列", () => {
  assert.deepEqual(D.calcVWAP([]), []);
  const zv = [
    { time: "d0", high: 1, low: 1, close: 1, volume: 0 },
    { time: "d1", high: 1, low: 1, close: 1, volume: 0 },
  ];
  assert.deepEqual(D.calcVWAP(zv), []);
});
test("calcVWAP: Σ(typical×vol)/Σvol の累積（既知値）", () => {
  const prices = [
    { time: "d0", high: 12, low: 8, close: 10, volume: 100 },  // tp=10 → cum=1000/100=10
    { time: "d1", high: 24, low: 16, close: 20, volume: 100 }, // tp=20 → cum=3000/200=15
  ];
  const r = D.calcVWAP(prices);
  assert.equal(r.length, 2);
  assert.deepEqual(r.map((o) => o.value), [10, 15]);
});
test("calcVWAP: 先頭の出来高0バーはスキップし出来高が付くバーから開始", () => {
  const prices = [
    { time: "d0", high: 10, low: 10, close: 10, volume: 0 },   // cumV=0 skip
    { time: "d1", high: 20, low: 20, close: 20, volume: 100 }, // tp=20 → 20
  ];
  const r = D.calcVWAP(prices);
  assert.equal(r.length, 1);
  assert.equal(r[0].time, "d1");
  assert.equal(r[0].value, 20);
});

// ── 状態ヘルパ ＆ グロッサリ ──（FORBIDDEN は regex オブジェクト {TRADE,FORECAST,ALL}）
test("adx/atr グロッサリが存在し中立文言（売買/予測語なし）", () => {
  const g = D.INDICATOR_GLOSSARY;
  const adx = g.find((x) => x.term === "adx"), atr = g.find((x) => x.term === "atr");
  assert.ok(adx && atr, "adx/atr glossary missing");
  assert.ok(adx.read && adx.def && atr.read && atr.def);
  [adx, atr].forEach((e) => FORBIDDEN.ALL.forEach((re) =>
    assert.ok(!re.test(e.read + "　" + e.def), e.term + " に禁止語: " + re)));
});

test("signalDigest: adx/atr descriptor を含み score フィールドなし・中立状態", () => {
  const prices = [];
  let p = 100;
  for (let i = 0; i < 80; i++) { p += (i < 50 ? 2 : 0); prices.push({ time: "2024-" + String((i % 12) + 1).padStart(2, "0") + "-01", high: p + 1, low: p - 1, close: p, open: p, volume: 1000 }); }
  const ds = D.signalDigest(prices, prices);
  const adx = ds.find((d) => d.key === "adx"), atr = ds.find((d) => d.key === "atr");
  assert.ok(adx && atr);
  assert.equal(adx.term, "adx"); assert.equal(atr.term, "atr");
  // no-score: value/score/weight を持たない
  [adx, atr].forEach((d) => ["value", "score", "weight"].forEach((k) => assert.ok(!(k in d))));
  // 中立状態語（禁止語なし・FORBIDDEN.ALL は regex 配列）
  const text = [adx, atr].map((d) => (d.state || "") + (d.readout || "")).join(" ");
  FORBIDDEN.ALL.forEach((re) => assert.ok(!re.test(text), "禁止語: " + re));
});

test("disciplineDigest: 状態語と note を返し score なし・データ不足で ok:false", () => {
  assert.equal(D.disciplineDigest([], []).ok, false);
  const prices = [];
  let p = 100;
  for (let i = 0; i < 80; i++) { p += (i < 50 ? 2 : 0); prices.push({ time: "2024-" + String((i % 12) + 1).padStart(2, "0") + "-15", high: p + 1, low: p - 1, close: p, open: p, volume: 1 }); }
  const d = D.disciplineDigest(prices, prices);
  assert.equal(d.ok, true);
  assert.ok(["方向感が強い", "やや方向感あり", "弱い・レンジ気味"].includes(d.trend));
  assert.ok(["振れ大きめ", "通常", "静穏"].includes(d.vol));
  ["value", "score", "weight"].forEach((k) => assert.ok(!(k in d)));
  // trend/vol/dir/range.state と note をまとめて禁止語スキャン（range 経路も規制ゲートに含める）
  const discText = [d.trend, d.vol, d.dir, (d.range && d.range.state) || "", d.note || ""].join("　");
  FORBIDDEN.ALL.forEach((re) => assert.ok(!re.test(discText), "禁止語: " + re));
});

// ── ZigZag レンジ帯検出（zigzagSegments / autoClusterTol）───────────────
function pxOf(pivots, n) {
  // pivots の最大 idx をカバーする最小限の prices（zigzagSegments は pivots 主体・prices は autoClusterTol 用）
  const out = []; const maxIdx = pivots.reduce((m, p) => Math.max(m, p.idx), 0);
  for (let i = 0; i <= Math.max(maxIdx, n - 1); i++) out.push({ time: "2024-01-01", open: 100, high: 101, low: 99, close: 100 });
  return out;
}
const OPT = { trendPct: 0.03, minTouches: 2, clusterTol: 0.025 };

test("zigzagSegments: 明確な横ばい→1つの range 帯（複数ピボットを束ねる）", () => {
  const pivots = [
    { idx: 2, value: 104, type: "low" }, { idx: 8, value: 121, type: "high" },
    { idx: 14, value: 105, type: "low" }, { idx: 20, value: 120, type: "high" },
    { idx: 26, value: 104, type: "low" },
  ];
  const segs = D.zigzagSegments(pxOf(pivots, 30), pivots, OPT);
  const ranges = segs.filter((s) => s.type === "range");
  assert.equal(ranges.length, 1);
  assert.equal(ranges[0].startIdx, 2);
  assert.equal(ranges[0].endIdx, 26);
  assert.ok(ranges[0].resistance > ranges[0].support);
  assert.equal(ranges[0].touchHigh + ranges[0].touchLow, 5);
});

test("zigzagSegments: 連続切り上げ→trend のみ・range 0（誤帯化しない）", () => {
  const pivots = [
    { idx: 0, value: 100, type: "low" }, { idx: 5, value: 112, type: "high" },
    { idx: 10, value: 108, type: "low" }, { idx: 15, value: 125, type: "high" },
    { idx: 20, value: 120, type: "low" }, { idx: 25, value: 140, type: "high" },
  ];
  const segs = D.zigzagSegments(pxOf(pivots, 30), pivots, OPT);
  assert.equal(segs.filter((s) => s.type === "range").length, 0);
  assert.ok(segs.some((s) => s.type === "trend"));
});

test("zigzagSegments: 帯→ブレイクの reconciliation（[range, trend]）", () => {
  const pivots = [
    { idx: 2, value: 104, type: "low" }, { idx: 8, value: 121, type: "high" },
    { idx: 14, value: 105, type: "low" }, { idx: 20, value: 120, type: "high" },
    { idx: 26, value: 104, type: "low" }, { idx: 40, value: 150, type: "high" },
  ];
  const segs = D.zigzagSegments(pxOf(pivots, 44), pivots, OPT);
  assert.equal(segs[0].type, "range");
  assert.equal(segs[segs.length - 1].type, "trend");
  assert.equal(segs[segs.length - 1].endIdx, 40);
});

test("zigzagSegments: ピボット不足(<2*minTouches)→range なし", () => {
  const pivots = [{ idx: 0, value: 100, type: "low" }, { idx: 5, value: 120, type: "high" }, { idx: 10, value: 101, type: "low" }];
  const segs = D.zigzagSegments(pxOf(pivots, 12), pivots, OPT);
  assert.equal(segs.filter((s) => s.type === "range").length, 0);
});

test("autoClusterTol: [0.02,0.045] にクランプ", () => {
  const flat = []; for (let i = 0; i < 30; i++) flat.push({ close: 100, high: 100.5, low: 99.5 });
  const t = D.autoClusterTol(flat);
  assert.ok(t >= 0.02 && t <= 0.045, "in range: " + t);
});

// ── Task 2: signalDigest ZigZag 行の zigzagSegments 消費テスト ──
function mkBar(base, i, close) {
  const d = new Date(base + i * 86400000).toISOString().slice(0, 10);
  return { time: d, open: close, high: close * 1.01, low: close * 0.99, close: close, volume: 1000 + i };
}

test("signalDigest zigzag 行: 末尾が横ばい帯なら readout に帯幅・state は既存 enum 値", () => {
  // 明確な横ばい帯を生成：100-110 の範囲で複数往復するデータ
  // calcZigZag で小幅ピボットを複数検出し、zigzagSegments で帯化される
  const prices = []; const base = Date.UTC(2024, 0, 1);

  // シンプルな横ばい帯: 100-110 を中心に ±5 で5往復
  // 5往復すれば十分に複数ピボット（high/low が各5回）が確定レンジとなる
  for (let i = 0; i < 50; i++) {
    const basePrice = 105;
    const amplitude = 5;
    const c = basePrice + amplitude * Math.sin((2 * Math.PI * i) / 10);
    prices.push(mkBar(base, i, c));
  }

  const ds = D.signalDigest(prices, prices);
  const z = ds.find((d) => d.key === "zigzag");
  assert.ok(z);
  // state は閉じた enum 値のみ
  assert.ok(["直近の確定区間はレンジ", "直近の確定区間はトレンド", "データ不足"].includes(z.state));
  // 末尾が帯なら readout に帯幅パーセンテージが明示される（新実装で追加される）
  // ガード条件撤去＝crafted横ばいデータは確実に range state に着地し帯幅を出すべき（回帰ロック強化）
  assert.equal(z.state, "直近の確定区間はレンジ");
  assert.ok(/帯幅/.test(z.readout), `帯幅が readout に含まれるべき、実際: ${z.readout}`);
});

// ── Task 3: disciplineDigest.range（recency 二重錠）───────────────
test("disciplineDigest.range: 末尾が横ばい帯なら ok:true・横ばい帯の中・通貨非依存", () => {
  const prices = []; const base = Date.UTC(2024, 0, 1);
  for (let i = 0; i < 30; i++) prices.push(mkBar(base, i, 100 + i * 0.4)); // 立ち上がり
  for (let i = 30; i < 90; i++) prices.push(mkBar(base, i, 120 + 120 * 0.07 * Math.sin((2 * Math.PI * 3 * (i - 30)) / 60))); // 末尾=横ばい
  const d = D.disciplineDigest(prices, prices);
  assert.equal(d.ok, true);
  assert.ok(d.range && d.range.ok === true);
  assert.ok(["横ばい帯の中", "上抜け（直近）", "下抜け（直近）"].includes(d.range.state));
  assert.equal(typeof d.range.widthPct, "number");
  assert.equal(typeof d.range.touches, "number");
  // 通貨非依存＝絶対価格キーを含まない
  ["support", "resistance", "price"].forEach((k) => assert.ok(!(k in d.range)));
  // FORBIDDEN 拡張スキャンが range.state 経路を実際に検査することの直接ロック（Task3 review Finding2）＝
  // 既存の disciplineDigest 汎用テスト（770行）は range.ok:false データのため range.state="" で素通りする。
  // ここは range.ok:true・range.state 非空のデータなので、range.state 自体に禁止語スキャンをかける。
  assert.ok(d.range.state && d.range.state.length > 0);
  FORBIDDEN.ALL.forEach((re) => assert.ok(!re.test(d.range.state), "禁止語: " + re));
});

test("disciplineDigest.range: 窓前半で横ばい帯（真に検出）→その後ずっと単調上昇（帯が古い）なら ok:false（recency 錠・C1・bar距離錠の真の回帰ロック）", () => {
  // Task3 review Finding1 の修正＝旧データは band が一度も検出されず（zigzagSegments が trend 1本のみを
  // 返す）ok:false になっていたため、bar-distance 錠を外しても FAIL しない vacuous test だった
  // （mutation で実証：距離錠を無条件で無効化しても ok:false のまま＝距離錠を一度も通過していない）。
  //
  // 差し替え後のデータは以下をローカルで実測確認済（デバッグ出力・mutation は確認後に削除しクリーンな
  // テストのみ残す）:
  //   (a) この構成で d.range.ok === false（本アサーション）。
  //   (b) zigzagSegments(dp, calcZigZag(dp, autoZigZagDeviation(dp))) の末尾が
  //       [...,{type:'range', startIdx:2, endIdx:37, touchHigh:4, touchLow:4}, {type:'trend', startIdx:37, endIdx:139}]
  //       ＝band は prevSeg（range）経由で真に検出される（band=null で ok:false になっているのではない）。
  //   (c) bar-distance 錠を一時的に無効化する（recencyBars を巨大化 or 条件を外す）と、同じ band で
  //       closeV(242.6) > band.resistance(110.6) のため ok:true・state:'上抜け（直近）' になる
  //       （＝月遅れブレイクを"上抜け（直近）"にしない、という距離錠が実際に効いていることの証明）。
  //       dp.length=140・recencyBars=max(10,round(140*0.2))=28・band.endIdx=37・distance=139-37=102>28。
  const prices = []; const base = Date.UTC(2024, 0, 1);
  // 前半=横ばい帯（center±10%=20%級の振幅・4往復）。autoZigZagDeviation は全体レンジが大きいと上限0.08に
  // 張り付くため、振幅を大きめにして確実にピボット化させる。クラスタは各往復の高値/安値が同一水準で
  // ノイズなくクリーンに揃うため autoClusterTol（≈0.04）内に収まる。
  const rangeLen = 40, cycles = 4, amp = 10;
  for (let i = 0; i < rangeLen; i++) {
    prices.push(mkBar(base, i, 100 + amp * Math.sin((2 * Math.PI * cycles * i) / rangeLen)));
  }
  // 後半=1本の連続単調上昇トレンドで窓末尾まで（calcZigZag が「range 終端の低値→末尾高値」の2ピボット＝
  // trend 1本になるよう単調増加）。帯の終端（endIdx=37）から dp 末尾まで十分離れる＝bar-distance 錠が効く。
  const startTrend = 100 + amp * Math.sin((2 * Math.PI * cycles * (rangeLen - 1)) / rangeLen);
  for (let i = 0; i < 100; i++) {
    prices.push(mkBar(base, rangeLen + i, startTrend + i * 1.5 + 0.01));
  }
  const d = D.disciplineDigest(prices, prices);
  assert.equal(d.ok, true);
  assert.equal(d.range.ok, false); // band は検出済（古い横ばい帯）だが距離錠で"上抜け（直近）"にしない
});

test("healthTrendSeries/fcfTrendSeries: 全ゼロFY行は全系列 null 欠測点（偽0実点を排除）", () => {
  const data = { currency: "JPY", financials_trend: {
    2025: { net_sales: 1000, current_assets: 500, non_current_assets: 500, net_assets: 400,
            current_liabilities: 300, non_current_liabilities: 300, cf_cash_end: 200,
            operating_cf: 100, investing_cf: -50, net_income: 80 },
    2026: { net_sales: 0, current_assets: 0, non_current_assets: 0, net_assets: 0,
            current_liabilities: 0, non_current_liabilities: 0, cf_cash_end: 0,
            operating_cf: 0, investing_cf: 0, net_income: 0 },
  } };
  const h = D.healthTrendSeries(data, false);
  const zi = h.years.indexOf("2026"), oi = h.years.indexOf("2025");
  assert.equal(h.equityRatio[zi], null);   // 比率2系列: 0%急落を欠測化
  assert.equal(h.currentRatio[zi], null);
  assert.equal(h.cash[zi], null);          // 金額2系列: 現金0/総負債0の偽実点も欠測化
  assert.equal(h.totalLiab[zi], null);
  assert.notEqual(h.equityRatio[oi], null);
  assert.notEqual(h.cash[oi], null);
  const fc = D.fcfTrendSeries(data);
  const fzi = fc.years.indexOf("2026");
  assert.equal(fc.fcf[fzi], null);         // FCF=0 の偽実点を排除
  assert.equal(fc.operatingCf[fzi], null);
  assert.equal(fc.investingCf[fzi], null);
  assert.notEqual(fc.fcf[fc.years.indexOf("2025")], null);
});

// ── benchRebase: ベンチを主銘柄の軸へリベース（アンカーは両者が揃う最初の日）──
const MAIN = [
  { time: "2026-01-05", close: 1000 }, { time: "2026-02-05", close: 1100 }, { time: "2026-03-05", close: 900 },
];
const BENCH = [
  { time: "2026-01-05", close: 200 }, { time: "2026-02-05", close: 210 }, { time: "2026-03-05", close: 190 },
];

test("benchRebase: 窓先頭で揃うとき covered=true・先頭が主銘柄の終値に一致", () => {
  const r = D.benchRebase(BENCH, MAIN);
  assert.equal(r.covered, true);
  assert.equal(r.anchorTime, "2026-01-05");
  assert.equal(r.points[0].value, 1000);
  assert.equal(r.points[1].value, 1050);        // 1000 * 210/200
});

test("benchRebase: ベンチの履歴が窓より短いとき、共通開始日へアンカーをずらし covered=false", () => {
  const shortBench = [{ time: "2026-02-05", close: 210 }, { time: "2026-03-05", close: 190 }];
  const r = D.benchRebase(shortBench, MAIN);
  assert.equal(r.covered, false);
  assert.equal(r.anchorTime, "2026-02-05");
  assert.equal(r.points[0].value, 1100);        // 窓先頭(1000)ではなく共通開始日の主銘柄終値に貼る
});

test("benchRebase: 営業日がズレてもアンカー以降の最初のバー同士で貼る", () => {
  const jpHoliday = [{ time: "2026-01-06", close: 200 }, { time: "2026-02-05", close: 220 }];
  const r = D.benchRebase(jpHoliday, MAIN);
  assert.equal(r.anchorTime, "2026-01-06");
  assert.equal(r.points[0].value, 1100);        // 主銘柄は 01-06 以降の最初＝02-05 の 1100
  assert.equal(r.covered, false);
});

test("benchRebase: 描けない入力は空を返す", () => {
  for (const bad of [[], [{ time: "2026-01-05", close: 200 }], null]) {
    const r = D.benchRebase(bad, MAIN);
    assert.deepEqual(r.points, []);
    assert.equal(r.covered, false);
  }
  assert.deepEqual(D.benchRebase(BENCH, [MAIN[0]]).points, []);          // 主銘柄が1本
  assert.deepEqual(D.benchRebase([{ time: "2026-01-05", close: 0 }, { time: "2026-02-05", close: 1 }], MAIN).points, []);
});

test("benchRebase: 外れ値は落とさない（データを黙って捨てない＝軸側で守る）", () => {
  const spiked = [
    { time: "2026-01-05", close: 200 }, { time: "2026-02-05", close: 20 }, { time: "2026-03-05", close: 190 },
  ];
  const r = D.benchRebase(spiked, MAIN);
  assert.equal(r.points.length, 3);
  assert.equal(r.points[1].value, 100);         // 1000 * 20/200 ＝ 異常値がそのまま出る
});

// ── benchFor: 市場からベンチ銘柄を選ぶ ──
test("benchFor: JP は TOPIX / US は S&P500", () => {
  assert.deepEqual(D.benchFor("7203.T", { country: "JP" }), { ticker: "1306.T", label: "vs TOPIX" });
  assert.deepEqual(D.benchFor("AAPL", { country: "US" }), { ticker: "SPY", label: "vs S&P500" });
});

test("benchFor: country 欠落は末尾 .T で判定（PortalPriceRules.marketOf に委譲）", () => {
  assert.equal(D.benchFor("6758.T", {}).ticker, "1306.T");
  assert.equal(D.benchFor("NVDA", {}).ticker, "SPY");
});

test("benchFor: ベンチ自身を開いているときは null", () => {
  assert.equal(D.benchFor("1306.T", { country: "JP" }), null);
  assert.equal(D.benchFor("SPY", { country: "US" }), null);
});

// ── CF ウォーターフォール: 残高がフローを圧倒するとき（銀行など）の「フロー内訳モード」 ──
//  2026-09-10 実測（小工数 #14）: 8306.T FY2025 は期首 109.9兆円に対し最大フローが 8,611億円で、
//  営業CF の棒が 0.0px（描画不能）。フロー最大 / 残高 が閾値未満なら残高段を畳んでフローだけを
//  0 基準で描き、期首→期末は注記（cashNote）へ逃がす。
const MUFG_FY2025 = {   // 実 DB 値（百万円）
  operating_cf: 6415, investing_cf: -186948, financing_cf: -861116,
  cf_cash_start: 109875097, cf_cash_end: 109095437,
};

test("cfWaterfall: 通常企業はこれまでどおり期首→期末の連結ウォーターフォール", () => {
  const r = D.cfWaterfall(TOYOTA);
  assert.equal(r.flowMode, false);
  assert.equal(r.cashNote, null);
  assert.equal(r.cfLabels[0], "期首現金残高");
  assert.equal(r.cfLabels[r.cfLastIdx], "期末現金残高");
  assert.deepEqual(r.waterfallData[0], [0, 6524000]);          // 期首は 0 基準
  assert.deepEqual(r.waterfallData[1], [6524000, 10524000]);   // 営業は期首の上に積む
});

test("cfWaterfall: 銀行はフロー内訳モード（残高段を畳み・0 基準・注記へ逃がす）", () => {
  const r = D.cfWaterfall(MUFG_FY2025);
  assert.equal(r.flowMode, true);
  assert.deepEqual(r.cfLabels, ["営業活動CF", "投資活動CF", "財務活動CF", "その他・調整"]);
  assert.deepEqual(r.waterfallData[0], [0, 6415]);             // 各段は 0 基準の独立棒
  assert.deepEqual(r.waterfallData[2], [0, -861116]);
  assert.equal(r.cashNote.start, 109875097);
  assert.equal(r.cashNote.end, 109095437);
  assert.equal(r.cashNote.delta, 109095437 - 109875097);
  // 軸スケールは残高でなくフロー最大 ＝ 単位が兆円でなく億円側に落ちて数字が読める
  assert.equal(r.maxCfScale, 861116);
});

test("cfWaterfall: フロー内訳モードでも段の合計は期末−期首に一致する（嘘をつかない）", () => {
  const r = D.cfWaterfall(MUFG_FY2025);
  const sum = r.cfDiffs.reduce((a, b) => a + b, 0);
  assert.equal(sum, r.cashNote.delta);
});

test("cfWaterfall: 期首現金が無い銘柄はフローモードにしない（0 基準の現行動作）", () => {
  const r = D.cfWaterfall({ operating_cf: 100, investing_cf: -50, financing_cf: -20 });
  assert.equal(r.flowMode, false);
  assert.equal(r.cfLabels[0], "期首（0基準）");
});

test("cfWaterfall: 閾値の境界（フロー最大が残高の 15% 以上なら通常モード）", () => {
  const on = D.cfWaterfall({ operating_cf: 149, investing_cf: 0, financing_cf: 0, cf_cash_start: 1000, cf_cash_end: 1149 });
  const off = D.cfWaterfall({ operating_cf: 150, investing_cf: 0, financing_cf: 0, cf_cash_start: 1000, cf_cash_end: 1150 });
  assert.equal(on.flowMode, true);
  assert.equal(off.flowMode, false);
});

// ── cfLabelPlan: 棒上ラベルの表示計画（plan パターン＝srLabelPlan と同型） ──
//  段名は x 軸に出ているので棒上は値だけにする（これだけで幅がほぼ半分になり衝突が消える）。
//  それでも重なる場合は優先度（期首/期末 > フロー > その他・調整）の低い方を落とす。
const M8 = (s) => String(s).length * 8;   // 決定論ダミー（1文字 8px）

test("cfLabelPlan: 棒上は値だけ（段名は x 軸と重複するので出さない）", () => {
  const items = [
    { label: "期首現金残高", valueText: "6.5兆円", x: 100, diff: 6524000, priority: 2 },
    { label: "営業活動CF", valueText: "+4.0兆円", x: 300, diff: 4000000, priority: 1 },
  ];
  const p = D.cfLabelPlan(items, { canvasW: 800, measure: M8 });
  assert.deepEqual(p.texts, ["6.5兆円", "+4.0兆円"]);
  assert.deepEqual(p.visible, [true, true]);
  assert.deepEqual(p.hidden, []);
});

test("cfLabelPlan: 狭いと優先度の低い段（その他・調整）が落ちる", () => {
  const items = [
    { label: "その他・調整", valueText: "+3.7兆円", x: 100, diff: 3700000, priority: 0 },
    { label: "期末現金残高", valueText: "10.4兆円", x: 150, diff: 10415170, priority: 2 },
  ];
  const p = D.cfLabelPlan(items, { canvasW: 300, measure: M8 });
  assert.deepEqual(p.visible, [false, true]);
  assert.deepEqual(p.hidden, ["その他・調整"]);
});

test("cfLabelPlan: 同じ優先度なら値の小さい段を落とす", () => {
  const items = [
    { label: "投資活動CF", valueText: "-4.5兆円", x: 100, diff: -4500000, priority: 1 },
    { label: "財務活動CF", valueText: "-0.6兆円", x: 140, diff: -600000, priority: 1 },
  ];
  const p = D.cfLabelPlan(items, { canvasW: 400, measure: M8 });
  assert.deepEqual(p.hidden, ["財務活動CF"]);
});

test("cfLabelPlan: 端のラベルは canvas 内へクランプされる（はみ出さない）", () => {
  const items = [{ label: "期末現金残高", valueText: "109.1兆円", x: 495, diff: 1, priority: 2 }];
  const p = D.cfLabelPlan(items, { canvasW: 500, measure: M8 });
  const w = M8("109.1兆円") + 8;
  assert.equal(p.boxes[0].x2 <= 500, true);
  assert.equal(p.boxes[0].x1 >= 0, true);
  assert.equal(Math.round(p.boxes[0].x2 - p.boxes[0].x1), w);
});

test("cfLabelPlan: measure 未指定でも落ちない（既定の概算幅で計画する）", () => {
  const p = D.cfLabelPlan([{ label: "営業活動CF", valueText: "+64億円", x: 50, diff: 6415, priority: 1 }], { canvasW: 400 });
  assert.equal(p.visible[0], true);
  assert.equal(p.texts[0], "+64億円");
});

test("cfWaterfall: フロー内訳モードでは差分ゼロの段を作らない（最小棒高さで 0 を水増ししない）", () => {
  // 2026-09-10 実測: Chart.js の minBarLength は差分 0 の棒にも下限を適用する（0 が 3px の棒になる）。
  // フローモードでだけ下限を使うので、0 の段はそもそも段にしない＝欠損/ゼロを棒として描かない。
  const r = D.cfWaterfall({
    operating_cf: 0, investing_cf: -186948, financing_cf: -861116,
    cf_cash_start: 109875097, cf_cash_end: 108827033,
  });
  assert.equal(r.flowMode, true);
  assert.equal(r.cfLabels.includes("営業活動CF"), false);
  assert.deepEqual(r.cfLabels, ["投資活動CF", "財務活動CF"]);
  const sum = r.cfDiffs.reduce((a, b) => a + b, 0);
  assert.equal(sum, r.cashNote.delta);
});

// ── plLabelPlan: PL 棒上ラベルの表示計画（plan パターン＝cfLabelPlan と同型・小工数 PL5・2026-09-10） ──
//  営業利益/当期純利益の 3 行ラベル（値・率・基準値）は 768〜900px で 1 段の幅を越え、隣の値が近い
//  銘柄（AAPL/MCD）で隣のラベルと縦にもぶつかる。ぶつかる時だけ行を末尾から畳む（基準値→率→値だけ）。
//  それでも重なれば優先度（core=2 > 補助段=1）の低い方、同点なら |値| の小さい方を落とす。
const LH = 16.8;   // 14px × line-height 1.2（datalabels 既定）
const plItem = (label, x, y, val, lines, extra) => Object.assign({ label, x, y, val, lines }, extra || {});

test("plLabelPlan: 余裕があれば 3 行のまま（1440px 相当）", () => {
  const items = [
    plItem("当期純利益", 200, 346, 112000, ["1,120億ドル", "当期純利益率: 26.9%", "(基準値3-4%前後)"], { priority: 2 }),
    plItem("税金等調整前当期純利益", 420, 330, 132700, ["1,327億ドル"], { priority: 1 }),
  ];
  const p = D.plLabelPlan(items, { canvasW: 1350, measure: M8, lineH: LH });
  assert.deepEqual(p.lines[0], ["1,120億ドル", "当期純利益率: 26.9%", "(基準値3-4%前後)"]);
  assert.deepEqual(p.visible, [true, true]);
  assert.deepEqual(p.trimmed, []);
});

test("plLabelPlan: 隣とぶつかる 3 行ラベルは末尾の行から畳む（基準値→率）", () => {
  // 768px 相当（M8 換算で段幅 80px）: 当期純利益（3行・率の行が 104px）と税引前（1行 72px）の高さがほぼ同じ
  const items = [
    plItem("当期純利益", 120, 160, 112000, ["1,120億ドル", "当期純利益率: 26.9%", "(基準値3-4%前後)"], { priority: 2 }),
    plItem("税金等調整前当期純利益", 200, 155, 132700, ["1,327億ドル"], { priority: 1 }),
  ];
  const p = D.plLabelPlan(items, { canvasW: 718, measure: M8, lineH: LH });
  assert.deepEqual(p.visible, [true, true]);
  // 率の行（104px）が畳まれ、値だけ（72px）になれば隣（72px・中心 200）と重ならない
  assert.deepEqual(p.lines[0], ["1,120億ドル"]);
  assert.deepEqual(p.lines[1], ["1,327億ドル"]);
  assert.deepEqual(p.trimmed, ["当期純利益"]);
});

test("plLabelPlan: slotW 未指定なら高さが離れている限り幅が重なっても畳まない", () => {
  const items = [
    plItem("当期純利益", 120, 114, 4800000, ["4.8兆円", "当期純利益率: 9.9%", "(基準値3-4%前後)"], { priority: 2 }),
    plItem("税金等調整前当期純利益", 200, 200, 6400000, ["6.4兆円"], { priority: 1 }),   // 幅は重なるが高さが 28px 離れている
  ];
  const p = D.plLabelPlan(items, { canvasW: 718, measure: M8, lineH: LH });
  assert.equal(p.lines[0].length, 3);
  assert.deepEqual(p.trimmed, []);
});

test("plLabelPlan: 段幅（slotW）に収まらない行は隣とぶつからなくても畳む（851〜900px 帯の本人指摘）", () => {
  // AAPL@890 の型: 営業利益 3 行（率の行 104px）が 1 段幅 80px を越え、隣の棒の上まで張り出す（高さは隣と別）
  const items = [
    plItem("経常利益", 120, 200, 132700, ["1,327億ドル"], { priority: 1 }),
    plItem("営業利益", 200, 120, 133100, ["1,331億ドル", "営業利益率: 32.0%", "(基準値4-5%前後)"], { priority: 2 }),
    plItem("売上総利益", 280, 60, 195200, ["1,952億ドル"], { priority: 1 }),
  ];
  const p = D.plLabelPlan(items, { canvasW: 718, slotW: 80, measure: M8, lineH: LH });
  assert.deepEqual(p.lines[1], ["1,331億ドル"]);   // 72px ≤ 80px
  assert.deepEqual(p.trimmed, ["営業利益"]);
  // 段幅に余裕があれば（1440px 相当）3 行のまま
  const wide = D.plLabelPlan(items, { canvasW: 1350, slotW: 225, measure: M8, lineH: LH });
  assert.equal(wide.lines[1].length, 3);
});

test("plLabelPlan: canvas の端からはみ出す行も畳む", () => {
  const items = [plItem("当期純利益", 40, 150, 100, ["1,120億ドル", "当期純利益率: 26.9%", "(基準値3-4%前後)"], { priority: 2 })];
  const p = D.plLabelPlan(items, { canvasW: 400, slotW: 200, measure: M8, lineH: LH });
  assert.deepEqual(p.lines[0], ["1,120億ドル"]);   // 率の行（104px）は中心 40 から左へ 52px はみ出す
  assert.equal(p.boxes[0].x1 >= 0, true);
});

test("plLabelPlan: 値だけにしても重なるなら優先度の低い段（補助段）を落とす", () => {
  const items = [
    plItem("当期純利益", 40, 150, 100, ["1,120億ドル"], { priority: 2 }),
    plItem("税金等調整前当期純利益", 60, 150, 200, ["1,327億ドル"], { priority: 1 }),
  ];
  const p = D.plLabelPlan(items, { canvasW: 300, measure: M8, lineH: LH });
  assert.deepEqual(p.visible, [true, false]);
  assert.deepEqual(p.hidden, ["税金等調整前当期純利益"]);
});

test("plLabelPlan: fixedLines の段（N/A 注記）は行を畳まない", () => {
  const items = [
    plItem("経常利益", 100, 150, 100, ["1,327億ドル"], { priority: 1 }),
    // val=0 → top/12 なので箱は y=200 の上 146〜188 に来て、経常（150〜175）と縦にも重なる
    plItem("営業利益", 160, 200, 0, ["N/A", "(銀行・金融)"], { priority: 2, fixedLines: true }),
  ];
  const p = D.plLabelPlan(items, { canvasW: 400, measure: M8, lineH: LH });
  assert.deepEqual(p.lines[1], ["N/A", "(銀行・金融)"]);
  assert.deepEqual(p.visible, [false, true]);   // 畳めないので優先度の低い経常が落ちる
});

test("plLabelPlan: align/offset は従来規則（0 は top/12・小さい段は top/6・それ以外 bottom/0）", () => {
  const items = [
    plItem("営業利益", 100, 150, 0, ["N/A"], { priority: 2, fixedLines: true }),
    plItem("当期純利益", 300, 150, 5, ["5億円"], { priority: 2 }),
    plItem("売上高", 500, 20, 1000, ["1,000億円"], { priority: 2 }),
  ];
  const p = D.plLabelPlan(items, { canvasW: 800, measure: M8, lineH: LH });
  assert.deepEqual(p.align, ["top", "top", "bottom"]);
  assert.deepEqual(p.offset, [12, 6, 0]);
});

test("plLabelPlan: 空入力・measure 未指定でも落ちない", () => {
  assert.deepEqual(D.plLabelPlan([], {}).visible, []);
  const p = D.plLabelPlan([plItem("売上高", 10, 10, 1, ["1億円"])], { canvasW: 200 });
  assert.deepEqual(p.visible, [true]);
});

// ── fcfBarValues: FCF 推移の棒に渡す値（最小棒高さとゼロの二段構え・小工数 FCF5・2026-09-10） ──
//  Chart.js の minBarLength はゼロの棒にも下限を適用する（cf-minbar-probe.js 実測）。
//  8411.T 2025 の FCF −277 億円（最大 15.5 兆円の 0.18%）が 0.2px で見えないのを最小棒高さで救う代わりに、
//  ちょうど 0 の年は棒にしない（null）＝0 が 3px の棒に化けない。欠測 null はそのまま。
test("fcfBarValues: 単位で割り、null は null のまま", () => {
  assert.deepEqual(D.fcfBarValues([15472913, null, -27708], 1e6), [15.472913, null, -0.027708]);
});
test("fcfBarValues: ちょうど 0 は棒にしない（最小棒高さで水増ししない）", () => {
  assert.deepEqual(D.fcfBarValues([0, 100, -0], 100), [null, 1, null]);
});
test("fcfBarValues: div が不正なら 1 で割る（NaN を返さない）", () => {
  assert.deepEqual(D.fcfBarValues([5], 0), [5]);
  assert.deepEqual(D.fcfBarValues(null, 10), []);
});

// ── 欠けている財務値を 0 とみなして断定しない（2026-12-25・本番 AVGO FY2026 は売上高だけが入っている）──
test("yoyBadge: 今期が欠けていれば前年比を出さない（▼100% にしない）", () => {
  assert.equal(D.yoyBadge(null, 100), "");
  assert.equal(D.yoyBadge(undefined, 100), "");
  assert.match(D.yoyBadge(0, 100), /▼100\.0%/);   // 本当の 0 は従来どおり
});
test("cfFlowStatus / cfCompanyType: CF が無い年は判定しない（プラス・本業が順調 と断定しない）", () => {
  ["operating", "investing", "financing"].forEach((k) => {
    const s = D.cfFlowStatus(null, k);
    assert.equal(s.signText, "--");
    assert.equal(s.cardClass, "");
    assert.match(s.descText, /データなし/);
  });
  assert.match(D.cfCompanyType(null, null, null).label, /判定なし/);
  assert.match(D.cfCompanyType(100, null, -5).label, /判定なし/);
  assert.equal(D.cfFlowStatus(0, "operating").signText, "プラス");       // 値がある年は不変
  assert.equal(D.cfCompanyType(1, -1, -1).cfType, "excellent");
});
