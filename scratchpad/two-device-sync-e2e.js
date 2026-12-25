// scratchpad/two-device-sync-e2e.js — 2台で司令室を開いたままにした時の同期（1台の編集がもう1台に消されない）。
//   NODE_PATH=/home/shugo/node_modules node scratchpad/two-device-sync-e2e.js
// 実 index.html＋money.js を配信し、/api/* だけを共有のメモリ状態に差し替える（外へは送らない）。
const { spawn } = require("child_process");
const path = require("path");
const { chromium } = require("playwright");
const PORT = 8232, BASE = "http://127.0.0.1:" + PORT, ROOT = path.resolve(__dirname, "..");
const results = [];
const check = (name, pass, detail) => { results.push(pass); console.log((pass ? "PASS " : "FAIL ") + name + (detail !== undefined ? "  [" + detail + "]" : "")); };

let cloud = { version: 2, currency: "JPY", monthlyExpense: 150000, bufferMonths: 6, satelliteCapPct: 10,
  buckets: { buffer: { amount: 1 }, core: { amount: 100 }, satellite: { amount: 0 } }, goals: [], reserves: [], updatedAt: 1000 };
let failPut = false;
async function device(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1600 } });
  const json = (r, b, s) => r.fulfill({ status: s || 200, contentType: "application/json", body: JSON.stringify(b) });
  await ctx.route("**/api/auth/session", (r) => json(r, { ok: true }));
  await ctx.route("**/api/me/state", (r) => {
    if (r.request().method() !== "PUT") return json(r, { state: cloud });
    if (failPut) return json(r, { error: "internal" }, 500);
    cloud = JSON.parse(r.request().postData()).state; return json(r, { ok: true });
  });
  await ctx.route("**/api/me/cashflow", (r) => json(r, { cashflow: [] }));
  await ctx.route("**/api/me/investment", (r) => json(r, { investment: [] }));
  await ctx.route("**/api/market/**", (r) => json(r, { stocks: {}, updated_at: "" }));
  const p = await ctx.newPage();
  p.errs = []; p.on("pageerror", (e) => p.errs.push(e.message));
  await p.goto(BASE + "/?diag=off", { waitUntil: "domcontentloaded" });
  await p.evaluate(() => MCC.show()); await p.waitForTimeout(500);
  return p;
}
const vis = (p, v) => p.evaluate((v) => {
  Object.defineProperty(document, "visibilityState", { get: () => v, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}, v);
const local = (p) => p.evaluate(() => JSON.parse(localStorage.getItem("mcc_state")));

(async () => {
  const srv = spawn("python3", ["-m", "http.server", String(PORT), "--bind", "127.0.0.1", "--directory", ROOT], { stdio: "ignore" });
  let browser;
  try {
    await new Promise((r) => setTimeout(r, 900));
    browser = await chromium.launch();
    const phone = await device(browser), pc = await device(browser);
    // スマホは開いたまま伏せる → PC で月の生活費を直す → スマホに戻って別の欄を直す
    await vis(phone, "hidden");
    await pc.evaluate(() => MCC.setField("monthlyExpense", "222000")); await pc.waitForTimeout(1200);
    check("PC の編集がクラウドに届く", cloud.monthlyExpense === 222000, cloud.monthlyExpense);
    await vis(phone, "visible"); await phone.waitForTimeout(400);
    check("スマホに戻ると PC の編集が見える", (await local(phone)).monthlyExpense === 222000, (await local(phone)).monthlyExpense);
    await phone.evaluate(() => MCC.setField("buckets.core.amount", "777")); await phone.waitForTimeout(1200);
    check("スマホで別の欄を直しても PC の編集が消えない", cloud.monthlyExpense === 222000 && cloud.buckets.core.amount === 777,
      cloud.monthlyExpense + "/" + cloud.buckets.core.amount);

    // ポータルへ出て戻る（再読み込みなし）経路でも取り直す
    await pc.evaluate(() => MCC.backToPortal()); await pc.evaluate(() => MCC.show()); await pc.waitForTimeout(400);
    check("司令室を開き直すと最新になる", (await local(pc)).buckets.core.amount === 777, (await local(pc)).buckets.core.amount);

    // 入力の途中で戻ってきた描き直しに、打ちかけの文字を消されない
    await pc.evaluate(() => MCC.switchTab("config"));
    await pc.focus('input[data-mcc-focus="bufferMonths"]').catch(() => pc.focus("#mcc-tab-config input[data-mcc-focus]"));
    await pc.evaluate(() => { document.activeElement.value = "9"; });
    cloud = Object.assign({}, cloud, { satelliteCapPct: 12, updatedAt: Date.now() + 5 });
    await vis(pc, "visible"); await pc.waitForTimeout(400);
    check("打ちかけの入力が残る", (await pc.evaluate(() => document.activeElement.value)) === "9",
      await pc.evaluate(() => document.activeElement.value));
    check("その間も他の欄は最新を持つ", (await local(pc)).satelliteCapPct === 12);

    // 保存に失敗した編集は、戻ってきた時に送り直す
    failPut = true;
    await phone.waitForTimeout(20);
    await vis(phone, "visible"); await phone.waitForTimeout(300);
    await phone.evaluate(() => MCC.setField("buckets.core.amount", "888")); await phone.waitForTimeout(1200);
    failPut = false;
    await vis(phone, "visible"); await phone.waitForTimeout(500);
    check("失敗した保存が復帰時に届く", cloud.buckets.core.amount === 888, cloud.buckets.core.amount);

    // 別のファイルを読み込んでも、司令室の中身を既定値で上書きしない
    const before = JSON.stringify(await local(phone));
    phone.on("dialog", (d) => d.accept());
    await phone.evaluate(() => MCC.importJSON(new File(['{"name":"別のアプリの設定"}'], "x.json"))); await phone.waitForTimeout(400);
    check("関係のない JSON の読み込みでは何も変わらない", JSON.stringify(await local(phone)) === before);
    const good = Object.assign({}, cloud, { monthlyExpense: 333000 });
    await phone.evaluate((t) => MCC.importJSON(new File([t], "mcc_state.json")), JSON.stringify(good)); await phone.waitForTimeout(400);
    check("書き出したファイルは従来どおり読める", (await local(phone)).monthlyExpense === 333000);
    // ── 独立レビューの D: 足す欄（確保枠・目標・貯蓄の基準）の打ちかけが、戻った時に消えない ──
    const pcEdit = async (path, v) => { await pc.evaluate(([p, v]) => MCC.setField(p, v), [path, v]); await pc.waitForTimeout(1100); };
    await phone.evaluate(() => MCC.switchTab("config"));
    await vis(pc, "visible"); await pc.waitForTimeout(400);
    await phone.evaluate(() => {
      const set = (id, v) => { document.getElementById(id).value = v; };
      set("mcc-rsv-label", "登記費用"); set("mcc-rsv-target", "300000"); set("mcc-rsv-deadline", "2027-06-30");
      set("mcc-goal-label", "旅行"); set("mcc-goal-amount", "500000");
      set("mcc-anchor-month", "2026-12"); set("mcc-anchor-amount", "1234");
      document.getElementById("mcc-rsv-target").focus();
    });
    await vis(phone, "hidden"); await pcEdit("monthlyExpense", "244000"); await vis(phone, "visible"); await phone.waitForTimeout(500);
    const drafts = await phone.evaluate(() => ["mcc-rsv-label", "mcc-rsv-target", "mcc-rsv-deadline", "mcc-goal-label", "mcc-goal-amount",
      "mcc-anchor-month", "mcc-anchor-amount"].map((id) => document.getElementById(id).value).join("|") + "|" + document.activeElement.id);
    check("D 足す欄の打ちかけとカーソルが残る", drafts === "登記費用|300000|2027-06-30|旅行|500000|2026-12|1234|mcc-rsv-target", drafts);
    check("D 画面は最新になっている", (await phone.evaluate(() => document.querySelector('input[data-mcc-focus="monthlyExpense"]').value)) === "244000");
    await phone.evaluate(() => MCC.addReserve()); await phone.waitForTimeout(1100);
    check("D そのまま足せて、足した後は欄が空になる", cloud.reserves.some((r) => r.label === "登記費用" && r.target === 300000) &&
      cloud.monthlyExpense === 244000 && (await phone.evaluate(() => document.getElementById("mcc-rsv-label").value)) === "");

    // ── 独立レビューの F: 圏外で直した分が、相手の編集の後に戻っても残る ──
    await vis(pc, "visible"); await pc.waitForTimeout(400);
    failPut = true; await phone.evaluate(() => MCC.setField("buckets.core.amount", "704")); await phone.waitForTimeout(1100);
    await vis(phone, "hidden"); failPut = false; await pcEdit("monthlyExpense", "255000");
    await vis(phone, "visible"); await phone.waitForTimeout(1300);
    check("F 別々の欄は両方残る", cloud.buckets.core.amount === 704 && cloud.monthlyExpense === 255000, cloud.buckets.core.amount + "/" + cloud.monthlyExpense);
    const note = () => phone.evaluate(() => (document.getElementById("mcc-sync-note") || {}).innerText || "");
    check("F まとめたことを知らせる", /まとめました/.test(await note()), await note());
    await vis(pc, "visible"); await pc.waitForTimeout(400);
    // 同じ欄を両方で直した時は、相手の値にして、手元の値を画面に残す
    failPut = true; await phone.evaluate(() => MCC.setField("monthlyExpense", "111000")); await phone.waitForTimeout(1100);
    await vis(phone, "hidden"); failPut = false; await pcEdit("monthlyExpense", "266000");
    await vis(phone, "visible"); await phone.waitForTimeout(1300);
    check("F 同じ欄は相手の値になり、手元の値を知らせる", cloud.monthlyExpense === 266000 && /月の生活費/.test(await note()) && /111,?000/.test(await note()), await note());
    await phone.evaluate(() => MCC.closeSyncNote());
    check("F 知らせは閉じられる", (await note()) === "");
    // 圏外で直したまま再読み込みしても同じ
    failPut = true; await phone.evaluate(() => MCC.setField("buckets.core.amount", "905")); await phone.waitForTimeout(1100);
    failPut = false; await vis(pc, "visible"); await pc.waitForTimeout(400); await pcEdit("monthlyExpense", "277000");
    await phone.reload({ waitUntil: "domcontentloaded" }); await phone.evaluate(() => MCC.show()); await phone.waitForTimeout(1500);
    check("F 再読み込みを挟んでも両方残る", cloud.buckets.core.amount === 905 && cloud.monthlyExpense === 277000, cloud.buckets.core.amount + "/" + cloud.monthlyExpense);

    check("pageerror 0", phone.errs.length + pc.errs.length === 0, phone.errs.concat(pc.errs).join("|"));
  } catch (e) { check("最後まで走った", false, e.stack); }
  finally { if (browser) await browser.close(); srv.kill(); }
  const ng = results.filter((x) => !x).length;
  console.log(ng ? ng + " FAILED" : "ALL PASS (" + results.length + ")"); process.exit(ng ? 1 : 0);
})();
