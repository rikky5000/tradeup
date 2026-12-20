import { test } from "node:test";
import assert from "node:assert/strict";
import { findTradeUps } from "../site/finder.js";
import { computeTradeUp, evaluate, marketName, wearOf } from "../site/tradeup.js";

// Påhittade skins och priser.
const S = (name, collection, rarity, min = 0, max = 1, stattrak = true) =>
  ({ name, collection, rarity, min, max, stattrak });
const SKINS = [
  S("A in", "A", 2, 0, 0.8), S("A in 2", "A", 2, 0, 1),
  S("A out 1", "A", 3), S("A out 2", "A", 3, 0.1, 0.6),
  S("B in", "B", 2, 0.06, 0.8), S("B out", "B", 3, 0, 1, false),
  S("C in", "C", 2), // C saknar nästa rarity -> aldrig kandidat
];
const BUY = { "A in": 1.0, "A in 2": 0.8, "B in": 0.3, "C in": 0.05 };
const SELL = {
  "A out 1": { "Field-Tested": 12, "Well-Worn": 8 },
  "A out 2": { "Field-Tested": 3, "Minimal Wear": 4 },
  "B out": { "Field-Tested": 2, "Well-Worn": 1.5 },
};
const base = {
  skins: SKINS, rarity: 2, floats: { target: 0.2, filler: 0.3 },
  buyPrice: (s) => BUY[s.name] ?? null,
  sellValue: (o, wear) => SELL[o.name]?.[wear] ?? null,
};

test("sökningen hittar trade-ups sorterade efter ROI", () => {
  const { results, tested } = findTradeUps(base);
  assert.ok(tested > 0 && results.length > 0);
  for (let i = 1; i < results.length; i++) assert.ok(results[i - 1].roi >= results[i].roi);
  assert.ok(results.every((r) => r.inputs.every((x) => x.skin.name !== "C in")));
  assert.ok(results.every((r) => r.inputs.reduce((a, x) => a + x.count, 0) === 10));
});

test("motorns siffror stämmer med kalkylatorns computeTradeUp + evaluate", () => {
  const { results } = findTradeUps(base);
  for (const r of results.slice(0, 10)) {
    const inputs = r.inputs.flatMap((x) => Array.from({ length: x.count }, () => ({ skin: x.skin, float: x.float })));
    const res = computeTradeUp(inputs, SKINS);
    assert.deepEqual(res.errors, []);
    const costs = inputs.map((i) => BUY[i.skin.name]);
    const e = evaluate(res, costs, (n) => {
      const o = SKINS.find((s) => n.startsWith(`${s.name} (`));
      const wear = n.slice(o.name.length + 2, -1);
      const v = SELL[o.name][wear];
      return v == null ? null : { list: v, value: v };
    });
    assert.ok(Math.abs(e.cost - r.cost) < 1e-9);
    assert.ok(Math.abs(e.ev - r.ev) < 1e-9, `${e.ev} vs ${r.ev}`);
    assert.ok(Math.abs(e.chanceProfit - r.chance) < 1e-9);
  }
});

test("ramar: maxpris, maxkostnad, minsta vinstchans, target-collection", () => {
  const cheap = findTradeUps({ ...base, maxInputPrice: 0.5 }).results;
  assert.ok(cheap.every((r) => r.inputs.every((x) => x.price <= 0.5)));
  const budget = findTradeUps({ ...base, maxCost: 5 }).results;
  assert.ok(budget.every((r) => r.cost <= 5));
  const safe = findTradeUps({ ...base, minChance: 0.5 }).results;
  assert.ok(safe.every((r) => r.chance >= 0.5));
  const onlyB = findTradeUps({ ...base, targetCollections: ["B"] }).results;
  assert.ok(onlyB.length && onlyB.every((r) => r.inputs[0].skin.collection === "B"));
});

test("outcome utan pris utesluter kombinationen", () => {
  const { results } = findTradeUps({ ...base, sellValue: (o, w) => (o.name === "B out" ? null : base.sellValue(o, w)) });
  assert.ok(results.every((r) => r.inputs.every((x) => x.skin.collection === "A")));
});

test("StatTrak: collections där nästa rarity saknar StatTrak hoppas över", () => {
  const { results } = findTradeUps({ ...base, stattrak: true });
  assert.ok(results.every((r) => r.inputs.every((x) => x.skin.collection !== "B")));
});

test("float utanför skinnets intervall används inte", () => {
  const { results } = findTradeUps({ ...base, floats: { target: 0.9, filler: 0.9 } });
  // Bara "A in 2" (0–1) tillåter 0.9 bland skins med nästa rarity.
  assert.ok(results.every((r) => r.inputs.every((x) => x.skin.name === "A in 2")));
  assert.equal(wearOf(0.9), "Battle-Scarred");
});

test("bara bästa filler per target: varje target en gång, bästa ROI", () => {
  const all = findTradeUps({ ...base, limit: 1000 }).results;
  const best = findTradeUps({ ...base, limit: 1000, bestFillerOnly: true }).results;
  const key = (r) => `${r.inputs[0].skin.name}@${r.inputs[0].float}`;
  assert.equal(new Set(best.map(key)).size, best.length); // inga dubbletter
  assert.ok(best.length < all.length);
  for (const b of best) {
    const top = Math.max(...all.filter((r) => key(r) === key(b)).map((r) => r.roi));
    assert.ok(Math.abs(b.roi - top) < 1e-12);
  }
});

test("omvandlad float: faktisk float = min + omv × (max − min) per skin", () => {
  // Som MAC-10 | Sakkaku: intervall 0.21–0.79.
  const sak = S("Sak in", "A", 2, 0.21, 0.79);
  const skins = [...SKINS, sak];
  const opts = {
    ...base, skins, floatMode: "adjusted", floats: { target: 0.15, filler: 0.3 },
    buyPrice: (s) => (s === sak ? 0.5 : BUY[s.name] ?? null), limit: 1000,
  };
  const { results } = findTradeUps(opts);
  const sakIn = results.flatMap((r) => r.inputs).find((i) => i.skin === sak && Math.abs(i.adjusted - 0.15) < 1e-3);
  assert.ok(sakIn, "Sakkaku som target med omv. 0.15");
  assert.equal(sakIn.float, 0.297); // 0.21 + 0.15 × 0.58
  // Absolut 0.22 skulle betyda omv. ~0.017 – i omvandlat läge blir det aldrig så.
  assert.ok(results.every((r) => r.inputs.every((i) => i.skin !== sak || i.adjusted > 0.1)));
  // Kalkylatorn ger samma EV för den faktiska floaten.
  for (const r of results.slice(0, 5)) {
    const inputs = r.inputs.flatMap((x) => Array.from({ length: x.count }, () => ({ skin: x.skin, float: x.float })));
    const res = computeTradeUp(inputs, skins);
    assert.ok(Math.abs(res.avgNorm - r.avgNorm) < 1e-12);
  }
});

test("bästa per collection-kombination: ett förslag per collection/par, bästa ROI", async () => {
  const { collectionCounts } = await import("../site/finder.js");
  const all = findTradeUps({ ...base, limit: 1000 }).results;
  const grouped = findTradeUps({ ...base, limit: 1000, groupBy: "collections" }).results;
  const key = (r) => [...new Set(r.inputs.map((i) => i.skin.collection))].sort().join("+");
  assert.equal(new Set(grouped.map(key)).size, grouped.length);
  assert.ok(grouped.length < all.length);
  for (const g of grouped) {
    const top = Math.max(...all.filter((r) => key(r) === key(g)).map((r) => r.roi));
    assert.ok(Math.abs(g.roi - top) < 1e-12);
  }
  // A+B och B+A räknas som samma kombination.
  assert.ok(grouped.filter((r) => key(r) === "A+B").length <= 1);
  const mixed = grouped.find((r) => key(r) === "A+B");
  if (mixed) {
    const counts = collectionCounts(mixed);
    assert.equal(counts.reduce((a, [, n]) => a + n, 0), 10);
    assert.ok(counts[0][1] >= counts[1][1]);
  }
});
