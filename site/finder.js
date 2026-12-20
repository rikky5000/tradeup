// Sökmotor för trade-ups: provar kombinationer av en "target"-skin och en
// filler-skin (1–10 av varje) och returnerar de bästa efter avkastning (ROI),
// inom användarens ramar. Samma regler som computeTradeUp/evaluate:
// chans = (inputs från collectionen / 10) / (antal skins i nästa rarity),
// outputfloat = min + snitt av normaliserade inputfloats × (max − min).

import { RARITIES, INPUT_COUNT, wearOf, normalizeFloat } from "./tradeup.js";

/**
 * @param {object} o
 * @param {Array} o.skins           alla skins {name, rarity, collection, min, max, stattrak}
 * @param {number} o.rarity         inputs rarity (0–4)
 * @param {boolean} o.stattrak
 * @param {{target:number, filler:number}} o.floats  antagna inputfloats
 * @param {"absolute"|"adjusted"} [o.floatMode="absolute"] om floats är absoluta eller
 *   omvandlade, (float − min) / (max − min) för varje skin
 * @param {(skin, wear) => number|null} o.buyPrice   inköpspris för en input
 * @param {(skin, wear) => number|null} o.sellValue  inbytesvärde för en outcome
 * @param {number} [o.maxInputPrice=Infinity]
 * @param {number} [o.maxCost=Infinity]       max total kostnad för 10 inputs
 * @param {number} [o.minChance=0]            minsta chans till vinst (0–1)
 * @param {string[]} [o.targetCollections]    begränsa target-skins till dessa
 * @param {number} [o.limit=25]
 * @param {"all"|"target"|"collections"} [o.groupBy="all"] hur liknande förslag slås ihop:
 *   "target" = varje target (skin + float) en gång med bästa filler,
 *   "collections" = ett förslag per collection eller par av collections
 * @param {boolean} [o.bestFillerOnly=false] äldre namn för groupBy "target"
 * @returns {{results: Array, tested: number}}
 */
export function findTradeUps({
  skins, rarity, stattrak = false, floats, buyPrice, sellValue,
  maxInputPrice = Infinity, maxCost = Infinity, minChance = 0, targetCollections = null, limit = 25,
  bestFillerOnly = false, groupBy = bestFillerOnly ? "target" : "all", floatMode = "absolute",
}) {
  if (rarity < 0 || rarity >= RARITIES.length - 1) return { results: [], tested: 0 };

  // Nästa rarity per collection (samma regel som computeTradeUp).
  const next = new Map();
  for (const s of skins) {
    if (s.rarity !== rarity + 1 || (stattrak && !s.stattrak)) continue;
    if (!next.has(s.collection)) next.set(s.collection, []);
    next.get(s.collection).push(s);
  }

  // Kandidater: skin + antagen float + pris. Bara skins vars collection har en nästa rarity.
  // Faktisk float för ett skin. "adjusted": f är omvandlad float, dvs. andel av
  // skinnets intervall – samma svårighet att hitta oavsett skin. Avrundas till
  // 4 decimaler så att kalkylatorn räknar exakt likadant när förslaget öppnas.
  const actualFloat = (s, f) => (floatMode === "adjusted"
    ? Math.round((s.min + f * (s.max - s.min)) * 1e4) / 1e4
    : f);
  const candidates = (f, onlyCols) => skins
    .filter((s) => s.rarity === rarity && next.has(s.collection) && (!stattrak || s.stattrak))
    .filter((s) => !onlyCols || onlyCols.includes(s.collection))
    .map((s) => ({ s, af: actualFloat(s, f) }))
    .filter(({ s, af }) => af >= s.min && af <= s.max)
    .map(({ s, af }) => ({
      skin: s, float: af, adjusted: normalizeFloat(s, af), norm: normalizeFloat(s, af),
      price: buyPrice(s, wearOf(af)),
    }))
    .filter((c) => c.price > 0 && c.price <= maxInputPrice);
  const targets = candidates(floats.target, targetCollections && targetCollections.length ? targetCollections : null);
  const fillers = candidates(floats.filler, null);

  const valueCache = new Map();
  const valueOf = (o, wear) => {
    const k = `${o.name}|${wear}`;
    if (!valueCache.has(k)) valueCache.set(k, sellValue(o, wear));
    return valueCache.get(k);
  };

  const results = [];
  let tested = 0;
  const consider = (a, k, b) => {
    tested++;
    const nb = INPUT_COUNT - k;
    const cost = k * a.price + (b ? nb * b.price : 0);
    if (cost > maxCost) return;
    const avgNorm = (k * a.norm + (b ? nb * b.norm : 0)) / INPUT_COUNT;
    const counts = new Map([[a.skin.collection, k]]);
    if (b) counts.set(b.skin.collection, (counts.get(b.skin.collection) || 0) + nb);
    let ev = 0;
    let chance = 0;
    let worst = Infinity;
    let best = 0;
    const outcomes = [];
    for (const [col, n] of counts) {
      const list = next.get(col);
      for (const o of list) {
        const prob = n / INPUT_COUNT / list.length;
        const f = o.min + avgNorm * (o.max - o.min);
        const wear = wearOf(f);
        const value = valueOf(o, wear);
        if (value == null) return; // outcome utan pris – EV går inte att lita på
        ev += prob * value;
        if (value > cost) chance += prob;
        worst = Math.min(worst, value);
        best = Math.max(best, value);
        outcomes.push({ skin: o, prob, float: f, wear, value });
      }
    }
    if (chance + 1e-9 < minChance) return;
    results.push({
      inputs: b ? [{ ...a, count: k }, { ...b, count: nb }] : [{ ...a, count: k }],
      cost, ev, roi: ev / cost - 1, chance, worst, best, avgNorm, outcomes,
    });
  };

  for (const a of targets) {
    consider(a, INPUT_COUNT, null);
    for (const b of fillers) {
      if (b.skin === a.skin && b.float === a.float) continue;
      for (let k = 1; k < INPUT_COUNT; k++) consider(a, k, b);
    }
  }

  // Bäst ROI först; vid lika resultat den som är lättast att köpa ihop (högst
  // snittfloat på inputs – låga floats är svårare att hitta).
  const avgFloat = (r) => r.inputs.reduce((a, i) => a + i.count * i.float, 0) / INPUT_COUNT;
  results.sort((x, y) => y.roi - x.roi || avgFloat(y) - avgFloat(x));
  // Samma skins med samma utfall (t.ex. 8 vs 9 på låg float när båda ger samma
  // wear på outcomes) är i praktiken samma förslag – behåll bara det första.
  const seen = new Set();
  const unique = [];
  for (const r of results) {
    const skinsKey = [...new Set(r.inputs.map((i) => i.skin.name))].sort().join("+");
    // Listan är redan sorterad på ROI, så första träffen per nyckel är den bästa.
    // inputs[0] är alltid target-skinnet.
    const target = r.inputs[0];
    let key;
    if (groupBy === "target") key = `${target.skin.name}@${target.float}`;
    else if (groupBy === "collections") key = collectionKey(r);
    else key = `${skinsKey}|${r.cost.toFixed(4)}|${r.ev.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(r);
    if (unique.length >= limit) break;
  }
  return { results: unique, tested };
}

/**
 * Antal inputs per collection, t.ex. [["The Gallery Collection", 4], ["The Dreams …", 6]],
 * störst först. Används för rubriken "Gallery ×4 + Dreams & Nightmares ×6".
 */
export function collectionCounts(r) {
  const m = new Map();
  for (const i of r.inputs) m.set(i.skin.collection, (m.get(i.skin.collection) || 0) + i.count);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// Samma collections oavsett vilken som är target eller filler, och oavsett fördelning.
function collectionKey(r) {
  return [...new Set(r.inputs.map((i) => i.skin.collection))].sort().join("+");
}
