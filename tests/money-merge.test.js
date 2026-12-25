// 圏外で直した分と、その間に別の端末で直した分をまとめる純関数（mergeStates）。
const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../money-rules.js");
const base = () => R.migrate({ monthlyExpense: 100, bufferMonths: 6, buckets: { buffer: { amount: 1 }, core: { amount: 2 } },
  reserves: [{ id: "a", label: "登記", target: 10, saved: 1 }, { id: "b", label: "車検", target: 20 }],
  goals: [{ id: "g", label: "旅行", targetAmount: 5 }], updatedAt: 1000,
  nisa: { source: "history", history: [{ year: 2025, tsumitate: 5 }, { year: 2026, tsumitate: 7 }] } });
const edit = (f, ts) => { const s = base(); f(s); s.updatedAt = ts; return s; };

test("mergeStates: 別々の欄・別々の行はどちらも残る", () => {
  const l = edit((s) => { s.buckets.core.amount = 704; s.reserves[0].saved = 9; s.reserves.push({ id: "c", label: "新", target: 3, saved: 0, deadline: "", monthlyOverride: 0 }); s.nisa.history[1].growth = 8; }, 2000);
  const c = edit((s) => { s.monthlyExpense = 222; s.reserves[1].target = 99; s.goals = []; s.nisa.history[0].growth = 4; }, 3000);
  const m = R.mergeStates(base(), l, c);
  assert.equal(m.state.buckets.core.amount, 704);
  assert.equal(m.state.monthlyExpense, 222);
  assert.deepEqual(m.state.reserves.map((r) => [r.id, r.saved, r.target]), [["a", 9, 10], ["b", 0, 99], ["c", 0, 3]]);
  assert.deepEqual(m.state.goals, []);                       // 相手が消した物は消えたまま
  assert.deepEqual(m.state.nisa.history.map((h) => [h.year, h.tsumitate, h.growth]), [[2025, 5, 4], [2026, 7, 8]]);
  assert.equal(m.lost.length, 0);
  assert.ok(m.kept > 0);
});
test("mergeStates: 同じ欄は相手の値にして、手元の値を lost に残す", () => {
  const m = R.mergeStates(base(), edit((s) => { s.monthlyExpense = 111; }, 2000), edit((s) => { s.monthlyExpense = 222; }, 3000));
  assert.equal(m.state.monthlyExpense, 222);
  assert.deepEqual(m.lost, [{ path: "monthlyExpense", value: 111 }]);
});
test("mergeStates: 手元で消した行は消える・相手が直していたら残して知らせる", () => {
  const del = edit((s) => { s.reserves = s.reserves.filter((r) => r.id !== "a"); }, 2000);
  assert.deepEqual(R.mergeStates(base(), del, edit((s) => { s.monthlyExpense = 1; }, 3000)).state.reserves.map((r) => r.id), ["b"]);
  const m = R.mergeStates(base(), del, edit((s) => { s.reserves[0].target = 50; }, 3000));
  assert.deepEqual(m.state.reserves.map((r) => r.id), ["a", "b"]);
  assert.equal(m.lost.length, 1);
});
test("mergeStates: 同じ値に直した・片方だけ直した時は食い違いにしない／入力を書き換えない", () => {
  const same = edit((s) => { s.monthlyExpense = 5; }, 2000), b = base(), frozen = JSON.stringify([b, same]);
  const m = R.mergeStates(b, same, edit((s) => { s.monthlyExpense = 5; }, 3000));
  assert.equal(m.lost.length + m.kept, 0);
  assert.equal(JSON.stringify([b, same]), frozen);
  assert.deepEqual(R.migrate(m.state), m.state);
});
