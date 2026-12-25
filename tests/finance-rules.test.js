const test = require("node:test");
const assert = require("node:assert/strict");
const F = require("../finance-rules.js");

// 実データ近似（トヨタ 2025 / 百万円）。inline 複製していた式の単一源を固定する。
const TOYOTA = {
  current_assets: 30000000, non_current_assets: 60000000,
  current_liabilities: 25000000, non_current_liabilities: 20000000,
  net_assets: 45000000, net_sales: 48036704, gross_profit: 10568074,
  operating_income: 4795586, ordinary_income: 6000000,
  income_before_taxes: 6965000, net_income: 4765000,
  operating_cf: 4000000, investing_cf: -3000000, financing_cf: -1000000,
  cf_cash_start: 6524000, cf_cash_end: 6524000,
};

test("ratio は分母>0 のとき numer/denom*100、分母<=0 は 0", () => {
  assert.equal(F.ratio(50, 200), 25);
  assert.equal(F.ratio(50, 0), 0);
  assert.equal(F.ratio(50, -10), 0);
  assert.equal(F.ratio(-10, 100), -10); // 赤字（負の numer）は通す
});

test("totalAssets = 流動資産 + 固定資産（欠損は 0 扱い）", () => {
  assert.equal(F.totalAssets(TOYOTA), 90000000);
  assert.equal(F.totalAssets({ current_assets: 5 }), 5);
  assert.equal(F.totalAssets({}), 0);
  assert.equal(F.totalAssets(null), 0);
});

test("equityRatio = 純資産 / 総資産 * 100", () => {
  assert.equal(F.equityRatio(TOYOTA), 50); // 45,000,000 / 90,000,000
  assert.equal(F.equityRatio({ net_assets: 100 }), 0); // 総資産0 → 0
});

test("currentRatio = 流動資産 / 流動負債 * 100", () => {
  assert.equal(F.currentRatio(TOYOTA), 120); // 30,000,000 / 25,000,000
  assert.equal(F.currentRatio({ current_assets: 100, current_liabilities: 0 }), 0);
});

test("opMargin / netMargin / roe / roa は既存 inline と同値", () => {
  assert.equal(F.opMargin({ operating_income: 200, net_sales: 1000 }), 20);
  assert.equal(F.netMargin({ net_income: 100, net_sales: 1000 }), 10);
  assert.equal(F.roe({ net_income: 100, net_assets: 500 }), 20);
  assert.equal(F.roa({ net_income: 100, current_assets: 400, non_current_assets: 600 }), 10);
  // 分母 0 / 欠損 → 0（"--" 表示は呼び出し側の hasFinData が司る）
  assert.equal(F.roe({ net_income: 100, net_assets: 0 }), 0);
  assert.equal(F.opMargin({}), 0);
});

test("clampScore は 0..100 にクランプ", () => {
  assert.equal(F.clampScore(15, -5, 15), 100);
  assert.equal(F.clampScore(-5, -5, 15), 0);
  assert.equal(F.clampScore(5, -5, 15), 50);
  assert.equal(F.clampScore(999, 0, 50), 100);
  assert.equal(F.clampScore(5, 10, 10), 0); // 同値域はゼロ除算回避
});

test("hasValue: null/undefined は欠損(false)・0 は有効値(true)（捏造防止ゲート）", () => {
  assert.equal(F.hasValue({ gross_profit: 0 }, "gross_profit"), true);
  assert.equal(F.hasValue({ gross_profit: 123 }, "gross_profit"), true);
  assert.equal(F.hasValue({ gross_profit: null }, "gross_profit"), false);
  assert.equal(F.hasValue({}, "gross_profit"), false);
  assert.equal(F.hasValue(null, "gross_profit"), false);
});

test("fmtMagnitude: 百万単位→兆/十億/百万＋通貨（旧 fmtBillion 相当）", () => {
  assert.equal(F.fmtMagnitude(48036704, "JPY"), "48.04 兆円");
  assert.equal(F.fmtMagnitude(416161, "USD"), "416.2 十億ドル"); // $416B
  assert.equal(F.fmtMagnitude(500, "JPY"), "500 百万円");
  assert.equal(F.fmtMagnitude(0, "JPY"), "--");
  assert.equal(F.fmtMagnitude(null, "USD"), "--");
});

test("fmtAxis: 通貨・桁に応じ単位切替（C4: 旧『兆円』固定の誤単位是正）", () => {
  assert.equal(F.fmtAxis(48000000, "JPY"), "48.0兆円");
  assert.equal(F.fmtAxis(416161, "USD"), "416十億ドル"); // 兆ドルでなく十億ドル
  assert.equal(F.fmtAxis(300, "JPY"), "300百万円");
  assert.equal(F.fmtAxis(0, "JPY"), "0");   // 0点は単位なしで揃える
});

test("unitWord: USD→ドル / それ以外→円", () => {
  assert.equal(F.unitWord("USD"), "ドル");
  assert.equal(F.unitWord("JPY"), "円");
  assert.equal(F.unitWord(undefined), "円");
});

test("fmtUnit: 百万＋通貨語（6箇所の重複を集約・undefined は百万円）", () => {
  assert.equal(F.fmtUnit("USD"), "百万ドル");
  assert.equal(F.fmtUnit("JPY"), "百万円");
  assert.equal(F.fmtUnit(undefined), "百万円");
});

test("pickUnit: 会社規模で1単位を選定（JPY 兆/億/百万・USD 兆/十億/百万）", () => {
  // JPY: 1兆(=1e6百万)以上で兆円（小数1桁）
  assert.deepEqual(F.pickUnit(48036704, "JPY"), { div: 1000000, suffix: "兆円", dec: 1 });
  assert.deepEqual(F.pickUnit(1000000, "JPY"), { div: 1000000, suffix: "兆円", dec: 1 });
  // JPY: 100億(=1e4百万)以上の億は整数
  assert.deepEqual(F.pickUnit(520000, "JPY"), { div: 100, suffix: "億円", dec: 0 });
  // JPY: 1〜100億は小数1桁（0.数兆の見づらさ回避）
  assert.deepEqual(F.pickUnit(5000, "JPY"), { div: 100, suffix: "億円", dec: 1 });
  // JPY: 1億未満は百万円
  assert.deepEqual(F.pickUnit(50, "JPY"), { div: 1, suffix: "百万円", dec: 0 });
  // USD: 兆ドル / 億ドル / 百万ドル（十億層廃止・JPY鏡像）
  assert.deepEqual(F.pickUnit(416161, "USD"), { div: 100, suffix: "億ドル", dec: 0 });
  assert.deepEqual(F.pickUnit(1500000, "USD"), { div: 1000000, suffix: "兆ドル", dec: 1 });
  assert.deepEqual(F.pickUnit(500, "USD"), { div: 100, suffix: "億ドル", dec: 1 });
});

test("fmtUnitValue: pickUnit の単位でページ統一整形（千区切り／0点は単位なし）", () => {
  var jpyT = F.pickUnit(48036704, "JPY");      // 兆円
  assert.equal(F.fmtUnitValue(48036704, jpyT), "48.0兆円");
  assert.equal(F.fmtUnitValue(6524000, jpyT), "6.5兆円");  // 同ページの小さめ値も同単位
  assert.equal(F.fmtUnitValue(0, jpyT), "0");
  var jpyOku = F.pickUnit(520000, "JPY");        // 億円(整数)
  assert.equal(F.fmtUnitValue(520000, jpyOku), "5,200億円");
  var jpyOku1 = F.pickUnit(5000, "JPY");         // 億円(小数1桁)
  assert.equal(F.fmtUnitValue(5000, jpyOku1), "50.0億円");
  var usdB = F.pickUnit(416161, "USD");          // 億ドル
  assert.equal(F.fmtUnitValue(416161, usdB), "4,162億ドル");
});

test("fmtUnitValue: 小さな値の適応精度（兆円ページでCFを0.0に潰さない・符号付き0回避）", () => {
  var jpyT = F.pickUnit(48036704, "JPY");  // 兆円(dec1)
  assert.equal(F.fmtUnitValue(15000, jpyT), "0.01兆円");   // 150億 → 桁を増やし有効数字（0.015→toFixed(2)）
  assert.equal(F.fmtUnitValue(-15000, jpyT), "-0.01兆円"); // 符号付き0でなく実値
  assert.equal(F.fmtUnitValue(300000, jpyT), "0.3兆円");   // 3000億 → そのまま
  assert.equal(F.fmtUnitValue(1, jpyT), "0");              // 100万 ≒ 実質0（兆円スケール）
  var jpyOku = F.pickUnit(520000, "JPY");  // 億円(dec0)
  assert.equal(F.fmtUnitValue(-40, jpyOku), "-0.4億円");   // 40百万 → 符号付き0でなく小数で
  assert.equal(F.fmtUnitValue(300, jpyOku), "3億円");
});

test("unitLabel: ヘッダ用の単位文字列", () => {
  assert.equal(F.unitLabel(F.pickUnit(48036704, "JPY")), "兆円");
  assert.equal(F.unitLabel(F.pickUnit(520000, "JPY")), "億円");
  assert.equal(F.unitLabel(null), "");
});

test("totalLiabilities = 流動負債 + 固定負債（欠損→0）", () => {
  assert.equal(F.totalLiabilities({ current_liabilities: 300, non_current_liabilities: 200 }), 500);
  assert.equal(F.totalLiabilities({ current_liabilities: 300 }), 300); // 固定負債欠損→0
  assert.equal(F.totalLiabilities({}), 0);
  assert.equal(F.totalLiabilities(null), 0);
});

test("yoy: 正常な前年比", () => {
  assert.equal(F.yoy(100, 120), 20);
  assert.equal(F.yoy(200, 150), -25);
});
test("yoy: 基準0/欠測は null", () => {
  assert.equal(F.yoy(0, 100), null);
  assert.equal(F.yoy(null, 100), null);
});
test("yoy: 負基準は abs 分母（DetailRules.yoyBadge と同式）", () => {
  assert.equal(F.yoy(-100, -50), 50);   // 赤字が半減＝+50%
  assert.equal(F.yoy(-100, -150), -50); // 赤字が拡大＝-50%
});
test("cagr: 両端正・periods>=1 のみ", () => {
  assert.equal(Math.round(F.cagr(100, 121, 2) * 100) / 100, 10); // 10%
  assert.equal(F.cagr(-100, 100, 2), null); // 基準負→null
  assert.equal(F.cagr(100, -50, 2), null);  // 末尾負→null
  assert.equal(F.cagr(100, 121, 0), null);  // periods<1→null
});

test("growthRates: 3期 売上/純利益 独立", () => {
  const TREND3 = { "2023": { net_sales: 100, net_income: 10, year: 2023 },
                   "2024": { net_sales: 110, net_income: 8,  year: 2024 },
                   "2025": { net_sales: 121, net_income: 12, year: 2025 } };
  const g = F.growthRates(TREND3);
  assert.equal(Math.round(g.net_sales.cagr), 10);   // 100→121 / 2期
  assert.equal(Math.round(g.net_sales.yoy), 10);    // 110→121
  assert.equal(g.net_income.beginYear, 2023);
  assert.equal(Math.round(g.net_income.yoy), 50);   // 8→12
});

test("growthRates: 欠測年は非連続 yoy=null・cagr は span", () => {
  const t = { "2023": { net_sales: 100, year: 2023 }, "2025": { net_sales: 121, year: 2025 } };
  const g = F.growthRates(t, ["net_sales"]);
  assert.equal(g.net_sales.yoy, null);              // 2024 欠落＝連続でない
  assert.equal(Math.round(g.net_sales.cagr), 10);   // 100→121 / periods=2
});

test("growthRates: 有効1対→両 null / 純利益赤字基準→cagr null", () => {
  assert.equal(F.growthRates({ "2025": { net_sales: 100, year: 2025 } }, ["net_sales"]).net_sales.cagr, null);
  assert.equal(F.growthRates({ "2025": { net_sales: 100, year: 2025 } }, ["net_sales"]).net_sales.yoy, null);
  const t = { "2023": { net_income: -5, year: 2023 }, "2025": { net_income: 10, year: 2025 } };
  assert.equal(F.growthRates(t, ["net_income"]).net_income.cagr, null);
});

test("ratioOrNull: 欠測キー/分母≤0 は null", () => {
  assert.equal(F.ratioOrNull({}, F.equityRatio, ["net_assets"], ["current_assets"]), null);
  assert.equal(F.ratioOrNull({ net_assets: 50, current_assets: 0, non_current_assets: 0 }, F.equityRatio,
    ["net_assets","current_assets","non_current_assets"], ["current_assets","non_current_assets"]), null);
  const ok = F.ratioOrNull({ net_assets: 45, current_assets: 30, non_current_assets: 60 }, F.equityRatio,
    ["net_assets","current_assets","non_current_assets"], ["current_assets","non_current_assets"]);
  assert.equal(Math.round(ok), 50); // 45/90
});

test("divOrNull は分母>0かつ両者有限のとき numer/denom、他は null（×1・負numer可）", () => {
  assert.equal(F.divOrNull(10, 2), 5);
  assert.equal(F.divOrNull(-10, 2), -5);      // 負の numer は通す
  assert.equal(F.divOrNull(10, 0), null);     // 分母0
  assert.equal(F.divOrNull(10, -2), null);    // 分母<0
  assert.equal(F.divOrNull(NaN, 2), null);
  assert.equal(F.divOrNull(10, Infinity), null);
});

test("assetTurnover = 売上/総資産（倍）・欠測/分母0は null", () => {
  assert.ok(Math.abs(F.assetTurnover(TOYOTA) - (48036704 / 90000000)) < 1e-9);
  assert.equal(F.assetTurnover({ net_sales: 100, current_assets: 50, non_current_assets: 50 }), 1);
  assert.equal(F.assetTurnover({ net_sales: 100, current_assets: 0, non_current_assets: 0 }), null); // 総資産0
  assert.equal(F.assetTurnover({ current_assets: 50, non_current_assets: 50 }), null); // 売上欠測
  assert.equal(F.assetTurnover(null), null);
});

test("equityMultiplier = 総資産/純資産（倍）・欠測/分母≤0は null", () => {
  assert.equal(F.equityMultiplier(TOYOTA), 2); // 90,000,000 / 45,000,000
  assert.equal(F.equityMultiplier({ current_assets: 50, non_current_assets: 50, net_assets: 0 }), null);
  assert.equal(F.equityMultiplier({ current_assets: 50, non_current_assets: 50 }), null); // 純資産欠測
});

test("dupont: 恒等式 netMargin%×assetTurnover×equityMultiplier ≈ roe%", () => {
  const d = F.dupont(TOYOTA);
  assert.ok(Math.abs(d.netMargin - F.netMargin(TOYOTA)) < 1e-9);
  assert.ok(Math.abs(d.roe - F.roe(TOYOTA)) < 1e-9);
  assert.equal(d.equityMultiplier, 2);
  // 恒等式（%スケール）が閉じる
  assert.ok(Math.abs(d.netMargin * d.assetTurnover * d.equityMultiplier - d.roe) < 1e-6);
});

test("dupont: 欠測因数は該当のみ null（他は算出）", () => {
  const d = F.dupont({ net_income: 100, net_sales: 1000, current_assets: 400, non_current_assets: 600 }); // net_assets欠測
  assert.equal(d.netMargin, 10);
  // 総資産=400+600=1,000・assetTurnover=1,000/1,000=1（plan原文の期待値0.1は算術不整合のため是正）
  assert.ok(Math.abs(d.assetTurnover - 1) < 1e-9);
  assert.equal(d.equityMultiplier, null); // 純資産欠測
  assert.equal(d.roe, null);              // 純資産欠測
});

test("fcf = 営業CF+投資CF（負値保持・どちらか欠測は null）", () => {
  assert.equal(F.fcf(TOYOTA), 1000000);                          // 4,000,000 + (-3,000,000)
  assert.equal(F.fcf({ operating_cf: 100, investing_cf: -300 }), -200); // 負のFCFは正当
  assert.equal(F.fcf({ operating_cf: 100 }), null);              // 投資CF欠測
  assert.equal(F.fcf(null), null);
});

test("fcfMargin = FCF/売上*100（売上≤0/欠測は null・負可）", () => {
  assert.ok(Math.abs(F.fcfMargin(TOYOTA) - (1000000 / 48036704 * 100)) < 1e-9);
  assert.equal(F.fcfMargin({ operating_cf: 100, investing_cf: -300, net_sales: 0 }), null); // 売上0
  assert.equal(F.fcfMargin({ operating_cf: 100, investing_cf: -300 }), null);               // 売上欠測
});

test("cashConversion = 営業CF/純利益*100（純利益≤0/欠測は null）", () => {
  assert.ok(Math.abs(F.cashConversion(TOYOTA) - (4000000 / 4765000 * 100)) < 1e-9);
  assert.equal(F.cashConversion({ operating_cf: 100, net_income: 0 }), null);   // 純利益0
  assert.equal(F.cashConversion({ operating_cf: 100, net_income: -50 }), null); // 赤字年
  assert.equal(F.cashConversion({ net_income: 100 }), null);                    // 営業CF欠測（n()の0化に頼らない）
});

test("hasFinSubstance: 全ゼロFY行（ETL未確定）を欠測扱いにする単一源述語", () => {
  const allZero = { net_sales: 0, current_assets: 0, non_current_assets: 0, net_assets: 0, net_income: 0, operating_cf: 0 };
  assert.equal(F.hasFinSubstance(allZero), false);       // 全ゼロ行（18列すべて0）
  assert.equal(F.hasFinSubstance(null), false);          // 行なし
  assert.equal(F.hasFinSubstance(undefined), false);
  const bank = { net_sales: 6838439, current_assets: 0, non_current_assets: 413113501, net_assets: 18000000 };
  assert.equal(F.hasFinSubstance(bank), true);           // 銀行: current_assets=0 でも総資産>0（誤除外なし）
  const normal = { net_sales: 48036704, current_assets: 100, non_current_assets: 200, net_assets: 150 };
  assert.equal(F.hasFinSubstance(normal), true);
  const negEquityOnly = { net_sales: 0, current_assets: 0, non_current_assets: 0, net_assets: -500 };
  assert.equal(F.hasFinSubstance(negEquityOnly), true);  // 純資産のみ負値＝実質データあり
});

// ── finUnitSuspect: 桁が「百万単位」の規約からあり得ないほど外れた行を検知する ──
//  2026-08-25 に ETL が yfinance の生の円/ドルを百万単位のテーブルへ書き（100万倍）、チャートが
//  「39918854.0兆円」を事実として描いた。しきい値は通貨別（百万単位で JPY 1e9=1000兆円 / USD 1e7=10兆ドル）。
//  正当な最大級（MUFG 総資産 ≈4e8 百万円・JPMorgan ≈4e6 百万ドル）を必ず通し、生単位の漏れ
//  （小型株でも JPY ≥1e10・USD ≥1e8）を必ず捕まえる位置に置く。
test("finUnitSuspect: 通貨別しきい値で生単位の漏れだけを拾う（正当な巨大企業は通す）", () => {
  const toyotaRaw = { net_sales: 50684952000000, net_assets: 39918854000000, non_current_assets: 62698249000000 };
  assert.equal(F.finUnitSuspect(toyotaRaw, "JPY"), true);      // 100万倍の漏れ（実際に起きた行）
  const toyota = { net_sales: 50684952, net_assets: 39918854, non_current_assets: 62698249 };
  assert.equal(F.finUnitSuspect(toyota, "JPY"), false);
  const mufg = { net_sales: 6838439, non_current_assets: 413113501, net_assets: 18000000 };
  assert.equal(F.finUnitSuspect(mufg, "JPY"), false);          // 413兆円の総資産は正当
  const appleRaw = { net_sales: 416161000000, current_assets: 147957000000 };
  assert.equal(F.finUnitSuspect(appleRaw, "USD"), true);
  const apple = { net_sales: 416161, current_assets: 147957 };
  assert.equal(F.finUnitSuspect(apple, "USD"), false);
  const jpm = { non_current_assets: 4000000, net_assets: 330000 };
  assert.equal(F.finUnitSuspect(jpm, "USD"), false);           // 4兆ドルの総資産は正当
  const microcapRaw = { net_sales: 120000000, net_assets: 40000000 };
  assert.equal(F.finUnitSuspect(microcapRaw, "USD"), true);    // 売上 $1.2億の生単位も捕まえる
  assert.equal(F.finUnitSuspect(toyotaRaw, undefined), true);  // 通貨不明は JPY のしきい値（緩い側）で判定
  assert.equal(F.finUnitSuspect(null, "JPY"), false);          // 行なしは「疑い」ではない（hasFinSubstance が担う）
  assert.equal(F.finUnitSuspect({ net_sales: -50684952000000 }, "JPY"), true);   // 負値も絶対値で見る
});

test("hasFinSubstance: 単位不整合の行は実質値ありと見なさない（既定年の選択から外れる）", () => {
  const toyotaRaw = { net_sales: 50684952000000, net_assets: 39918854000000 };
  assert.equal(F.hasFinSubstance(toyotaRaw, "JPY"), false);
  assert.equal(F.hasFinSubstance({ net_sales: 50684952, net_assets: 39918854 }, "JPY"), true);
  // 通貨を渡さない既存呼び出しも壊れない（JPY しきい値で判定）
  assert.equal(F.hasFinSubstance(toyotaRaw), false);
  assert.equal(F.hasFinSubstance({ net_sales: 48036704, current_assets: 100, non_current_assets: 200, net_assets: 150 }), true);
});

test("fmtTickValue: 軸目盛は目盛間隔から小数桁を動的算出（0.1兆×4連の重複と桁不揃いを同時に防ぐ）", () => {
  var t = { div: 1000000, suffix: "兆ドル", dec: 1 };
  var ticks = [{ value: 0 }, { value: 20000 }, { value: 40000 }];   // step=0.02兆
  assert.equal(F.fmtTickValue(20000, t, ticks), "0.02兆ドル");
  assert.equal(F.fmtTickValue(40000, t, ticks), "0.04兆ドル");
  assert.equal(F.fmtTickValue(0, t, ticks), "0");
  assert.equal(F.fmtTickValue(20000, t, null), "0.02兆ドル");        // ticks 無しは値単体で桁算出
  var oku = { div: 100, suffix: "億円", dec: 0 };
  var ticks2 = [{ value: 0 }, { value: 100000 }];                    // step=1000億
  assert.equal(F.fmtTickValue(100000, oku, ticks2), "1,000億円");    // dec0 保持・千区切り
  assert.equal(F.fmtTickValue(100000, null, ticks2), "100000");      // unit 無しは素通し
});

test("finCurrency: 決算がユーロ建ての米国上場銘柄は、財務の金額だけユーロと出す", () => {
  assert.equal(F.finCurrency("STLA", "USD"), "EUR");
  assert.equal(F.finCurrency("AAPL", "USD"), "USD");
  assert.equal(F.finCurrency("7203.T", "JPY"), "JPY");
  assert.equal(F.finCurrency("constructor", "USD"), "USD");
  assert.equal(F.fmtMagnitude(153508, F.finCurrency("STLA", "USD")), "153.5 十億ユーロ");   // 本番の値（旧: 十億ドル）
  assert.equal(F.pickUnit(153508, "EUR").suffix, "億ユーロ");
});
