import {
  RARITIES, INPUT_COUNT, computeTradeUp, evaluate, wearOf, marketName, distanceToWearEdge,
  pickBuy, pickSell, cheapestVariant, souvenirName,
} from "./tradeup.js";
import {
  buildBookmarklet, sanitizePirateswap, isPirateswapOrigin, BOOKMARKLET_VERSION,
} from "./pirateswap.js";
import {
  buildSteamBookmarklet, sanitizeInventory, isSteamOrigin, summarizeInventory, STEAM_BOOKMARKLET_VERSION,
} from "./inventory.js";
import { decryptBlob, measureFactor } from "./crypto.js";
import { findTradeUps, collectionCounts } from "./finder.js";

const WEAR_SHORT = {
  "Factory New": "FN", "Minimal Wear": "MW", "Field-Tested": "FT", "Well-Worn": "WW", "Battle-Scarred": "BS",
};

const PS_KEY = "tu-pirateswap";
const INV_KEY = "tu-inventory";
const SITE_SHORT = { tradeit: "TI", pirateswap: "PS" };

const $ = (id) => document.getElementById(id);
const usd = (v) => (v == null ? "–" : `${v < 0 ? "−" : ""}$${Math.abs(v).toFixed(2)}`);
const signedUsd = (v) => (v == null ? "–" : `${v >= 0 ? "+" : ""}${usd(v)}`);
const pct = (v) => `${(v * 100).toFixed(1)}%`;
// Samma färger som i spelet, i samma ordning som RARITIES.
const RARITY_COLORS = ["#b0c3d9", "#5e98d9", "#4b69ff", "#8847ff", "#d32ce6", "#eb4b4b"];
const shortCollection = (c) => c.replace(/^The | Collection$/g, "");

let skins = [];
let byName = new Map();
let prices = {};
// Pirateswap-priser från bokmärket: {updated, prices}. Sparas i webbläsaren.
let ps = loadPirateswap();
// Pirateswap-kontantpriser från CS2Cap, dekrypterade med användarens lösenord:
// {updated, prices}. null tills lösenordet är angivet.
let cs2cap = null;
const CS_PASS_KEY = "tu-cs2cap-pass";
const CS_FACTOR_KEY = "tu-psfactor";
// rows[i] = {name, float, price (manuellt pris eller null)}
let rows = Array.from({ length: INPUT_COUNT }, () => ({ name: "", float: "", price: null }));

function loadPirateswap() {
  try {
    return JSON.parse(localStorage.getItem(PS_KEY)) || { updated: null, prices: {} };
  } catch {
    return { updated: null, prices: {} };
  }
}

// Pirateswap-pris: priser som bokmärket fångat är riktiga bytesvärden och vinner
// om de är nyare än CS2Cap-filen. Annars CS2Caps kontantpris × faktorn.
function pirateswapPrice(name) {
  const captured = ps.prices[name];
  const capturedIsNewer = !cs2cap || (ps.updated && ps.updated >= cs2cap.updated);
  if (typeof captured === "number" && capturedIsNewer) return captured;
  const cash = cs2cap?.prices[name];
  if (typeof cash === "number") return cash * psFactor();
  return typeof captured === "number" ? captured : null;
}

function sitePrices(name) {
  const t = prices[name];
  return {
    tradeit: typeof t === "number" ? t : null,
    pirateswap: pirateswapPrice(name),
  };
}

function stattrak() { return $("st").checked; }
function divisors() {
  return {
    tradeit: Number($("div").value) || 1.15,
    pirateswap: Number($("divps").value) || 1.12,
  };
}

// Inköpspris för en input. Utan StatTrak får souvenir användas som input
// (om allowSouvenir), och då väljs det billigaste av normal/souvenir per sajt.
function autoBuyFor(row, st, buy, allowSouvenir) {
  const skin = byName.get(row.name);
  const f = Number(row.float);
  if (!skin || row.float === "" || Number.isNaN(f)) return null;
  return buyFor(skin, wearOf(f), st, buy, allowSouvenir);
}

function buyFor(skin, wear, st, buy, allowSouvenir) {
  const normal = sitePrices(marketName(skin, wear, st));
  if (st || !allowSouvenir) return pickBuy(normal, buy);
  const v = cheapestVariant(normal, sitePrices(souvenirName(skin, wear)));
  const pick = pickBuy(v.prices, buy);
  return pick && { ...pick, souvenir: v.souvenir[pick.source] };
}

function allowSouvenir() { return $("souv").checked; }

function autoBuy(row) {
  return autoBuyFor(row, stattrak(), $("buy").value, allowSouvenir());
}

// Uppställningen som ett rent objekt (används för länken och för sparade trade-ups).
function currentState() {
  return {
    st: stattrak() ? 1 : 0,
    sv: allowSouvenir() ? 1 : 0,
    d: divisors().tradeit,
    dp: divisors().pirateswap,
    b: $("buy").value,
    s: $("sell").value,
    r: rows.map((r) => [r.name, r.float, r.price]),
  };
}

function stateRows(state) {
  return Array.from({ length: INPUT_COUNT }, (_, i) => {
    const [name, float, price] = (state.r || [])[i] || [];
    return { name: byName.has(name) ? name : "", float: float ?? "", price: price ?? null };
  });
}

/**
 * Räknar en uppställning med dagens priser, oberoende av vad som visas på
 * sidan. Samma funktion används för huvudvyn och för sparade trade-ups.
 */
function evalState(state) {
  const st = !!state.st;
  const buy = state.b || "tradeit";
  const div = { tradeit: Number(state.d) || 1.15, pirateswap: Number(state.dp) || 1.12 };
  const rs = stateRows(state);
  const inputs = rs.map((r) => ({ skin: byName.get(r.name), float: r.float === "" ? NaN : Number(r.float) }));
  const result = computeTradeUp(inputs, skins, { stattrak: st });
  if (result.errors.length) return { result, e: null };
  // Äldre sparade uppställningar saknar sv – då gäller standard (souvenir tillåten).
  const sv = state.sv !== 0;
  const costs = rs.map((r) => (r.price != null ? r.price : autoBuyFor(r, st, buy, sv)?.price ?? null));
  const e = evaluate(result, costs, (n) => pickSell(sitePrices(n), div, state.s || "tradeit"), { stattrak: st });
  return { result, e };
}

function updateDatalist() {
  const first = rows.map((r) => byName.get(r.name)).find(Boolean);
  const col = $("fcol").value;
  const rar = $("frar").value;
  const list = skins
    .filter((s) => (!first || s.rarity === first.rarity) && s.rarity < RARITIES.length - 1)
    .filter((s) => !stattrak() || s.stattrak)
    .filter((s) => !col || s.collection === col)
    .filter((s) => rar === "" || s.rarity === Number(rar))
    .sort((a, b) => a.rarity - b.rarity || a.name.localeCompare(b.name));
  const dl = $("skinlist");
  dl.replaceChildren(...list.map((s) => {
    const o = document.createElement("option");
    o.value = s.name;
    o.label = `${RARITIES[s.rarity]} · ${shortCollection(s.collection)}`;
    return o;
  }));
}

function buildFilters() {
  const cols = [...new Set(skins.map((s) => s.collection))].sort();
  $("fcol").replaceChildren(
    new Option("Alla collections", ""),
    ...cols.map((c) => new Option(shortCollection(c), c)),
  );
  $("frar").replaceChildren(
    new Option("Alla rarities", ""),
    ...RARITIES.slice(0, -1).map((r, i) => {
      const o = new Option(r, String(i));
      o.style.color = RARITY_COLORS[i];
      return o;
    }),
  );
  const paint = () => {
    const v = $("frar").value;
    $("frar").style.color = v === "" ? "" : RARITY_COLORS[Number(v)];
  };
  $("fcol").addEventListener("change", updateDatalist);
  $("frar").addEventListener("change", () => { paint(); updateDatalist(); });
}

function buildInputs() {
  const wrap = $("inputs");
  wrap.replaceChildren();
  rows.forEach((row, i) => {
    const el = document.createElement("div");
    el.className = "in-row";

    const idx = document.createElement("span");
    idx.className = "idx";
    idx.textContent = i + 1;

    const name = document.createElement("input");
    name.className = "skin";
    name.setAttribute("list", "skinlist");
    name.placeholder = "Sök skin…";
    name.value = row.name;

    const fl = document.createElement("input");
    fl.className = "num fl";
    fl.type = "number";
    fl.step = "0.0001";
    fl.min = "0";
    fl.max = "1";
    fl.placeholder = "float";
    fl.value = row.float;

    const meta = document.createElement("span");
    meta.className = "meta";

    const price = document.createElement("input");
    price.className = "num price";
    price.type = "number";
    price.step = "0.01";
    price.min = "0";

    const copy = document.createElement("button");
    copy.className = "copy";
    copy.textContent = "↓";
    copy.title = "Kopiera raden till nästa tomma rad nedanför";

    const del = document.createElement("button");
    del.className = "del";
    del.textContent = "×";
    del.title = "Töm raden";

    const refresh = () => {
      const skin = byName.get(row.name);
      const f = Number(row.float);
      const parts = [];
      if (skin && row.float !== "" && !Number.isNaN(f)) parts.push(wearOf(f));
      if (skin) parts.push(shortCollection(skin.collection));
      if (skin) parts.push(`${skin.min}–${skin.max}`);
      meta.textContent = parts.join(" · ");
      meta.title = skin ? `${RARITIES[skin.rarity]} · ${meta.textContent}` : "";
      const color = skin ? RARITY_COLORS[skin.rarity] : "";
      name.style.borderLeftColor = color;
      name.style.color = color;
      const auto = autoBuy(row);
      price.classList.toggle("manual", row.price != null);
      if (row.price == null) {
        price.value = auto ? auto.price.toFixed(2) : "";
        price.placeholder = skin && row.float !== "" ? "saknas" : "";
        price.title = auto ? `Pris från ${auto.source}${auto.souvenir ? " (souvenir)" : ""}` : "";
        if (auto) meta.textContent += ` · ${SITE_SHORT[auto.source]}${auto.souvenir ? " Souv." : ""}`;
      } else {
        price.title = "Eget pris";
      }
    };
    el.refresh = refresh;

    name.addEventListener("change", () => {
      row.name = byName.has(name.value) ? name.value : "";
      if (!row.name) name.value = "";
      updateDatalist();
      refreshAll();
    });
    fl.addEventListener("input", () => { row.float = fl.value; refresh(); recalc(); });
    price.addEventListener("input", () => {
      row.price = price.value === "" ? null : Number(price.value);
      refresh();
      recalc();
    });
    copy.addEventListener("click", () => {
      if (!row.name || i === rows.length - 1) return;
      // Första tomma raden nedanför, annars raden direkt under. Upprepade
      // tryck på rad 3 fyller alltså rad 4, 5, 6 ...
      let target = rows.findIndex((r, j) => j > i && !r.name);
      if (target === -1) target = i + 1;
      rows[target] = { ...row };
      buildInputs();
      recalc();
    });
    del.addEventListener("click", () => {
      Object.assign(row, { name: "", float: "", price: null });
      buildInputs();
      updateDatalist();
      recalc();
    });

    if (row.price != null) price.value = row.price;
    el.append(idx, name, fl, meta, price, copy, del);
    wrap.append(el);
    refresh();
  });
}

function refreshAll() {
  for (const el of $("inputs").children) el.refresh();
  recalc();
}

function card(k, v, cls = "") {
  const d = document.createElement("div");
  d.className = "card";
  const a = document.createElement("div");
  a.className = "k";
  a.textContent = k;
  const b = document.createElement("div");
  b.className = `v ${cls}`;
  b.textContent = v;
  d.append(a, b);
  return d;
}

function cell(tr, text, cls = "") {
  const td = document.createElement("td");
  td.textContent = text;
  if (cls) td.className = cls;
  tr.append(td);
  return td;
}

function recalc() {
  saveHash();
  renderSaved();
  const body = $("resultBody");
  body.replaceChildren();
  if (!rows.some((r) => byName.has(r.name))) {
    body.innerHTML = '<p class="small">Välj 10 inputs.</p>';
    return;
  }
  const { result, e } = evalState(currentState());
  if (result.errors.length) {
    const ul = document.createElement("ul");
    ul.className = "errors";
    for (const e of result.errors) {
      const li = document.createElement("li");
      li.textContent = e;
      ul.append(li);
    }
    body.append(ul);
    return;
  }

  const saveBtn = document.createElement("button");
  saveBtn.textContent = "💾 Spara trade-up";
  saveBtn.style.marginBottom = "12px";
  saveBtn.addEventListener("click", () => saveCurrent(e));
  body.append(saveBtn);

  const cards = document.createElement("div");
  cards.className = "cards";
  cards.append(
    card("Kostnad (10 inputs)", usd(e.cost)),
    card("Förväntat värde (EV)", usd(e.ev)),
    card("Förväntad vinst", signedUsd(e.profit), e.profit >= 0 ? "good" : "bad"),
    card("Avkastning", e.roi == null ? "–" : `${e.roi >= 0 ? "+" : "−"}${pct(Math.abs(e.roi))}`,
      e.roi >= 0 ? "good" : "bad"),
    card("Chans till vinst", pct(e.chanceProfit)),
    card("Snitt normaliserad float", result.avgNorm.toFixed(5)),
  );
  body.append(cards);

  const notes = [];
  if (e.missingInputPrices) notes.push(`${e.missingInputPrices} input(s) saknar pris – kostnaden är för låg.`);
  if (e.pricedShare < 0.9999) {
    notes.push(`Outcomes motsvarande ${pct(1 - e.pricedShare)} sannolikhet saknar tradeit-pris – EV är för lågt räknat.`);
  }
  for (const n of notes) {
    const p = document.createElement("p");
    p.className = "note";
    p.textContent = `⚠ ${n}`;
    body.append(p);
  }

  const wrap = document.createElement("div");
  wrap.className = "tablewrap";
  wrap.style.marginTop = "14px";
  const t = document.createElement("table");
  t.innerHTML = "<thead><tr><th>Outcome</th><th>Chans</th><th>Float</th><th>Wear</th>"
    + "<th>Tradeit</th><th>Pirateswap</th><th>Inbytesvärde</th><th>Vinst</th></tr></thead>";
  const tb = document.createElement("tbody");
  for (const r of e.rows) {
    const tr = document.createElement("tr");
    const first = cell(tr, r.name);
    first.style.color = RARITY_COLORS[r.skin.rarity];
    first.style.borderLeft = `3px solid ${RARITY_COLORS[r.skin.rarity]}`;
    const sub = document.createElement("div");
    sub.className = "small";
    sub.textContent = `${RARITIES[r.skin.rarity]} · ${shortCollection(r.skin.collection)}`;
    first.append(sub);
    const c = cell(tr, pct(r.prob));
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.style.width = `${Math.max(2, r.prob * 100)}%`;
    c.append(bar);
    const near = distanceToWearEdge(r.float) < 0.001;
    cell(tr, `${r.float.toFixed(5)}${near ? " ⚠" : ""}`, near ? "warn" : "").title = near
      ? "Mycket nära en wear-gräns – avrundning kan ge en annan wear." : "";
    cell(tr, r.wear);
    const sp = sitePrices(r.name);
    cell(tr, usd(sp.tradeit), r.source === "tradeit" ? "picked" : "");
    cell(tr, usd(sp.pirateswap), r.source === "pirateswap" ? "picked" : "");
    cell(tr, r.value == null ? "–" : `${usd(r.value)} ${SITE_SHORT[r.source]}`);
    cell(tr, signedUsd(r.profit),
      r.profit == null ? "" : r.profit >= 0 ? "good" : "bad");
    tb.append(tr);
  }
  t.append(tb);
  wrap.append(t);
  body.append(wrap);
}

// Spara uppställningen i adressen så att den går att bokmärka och dela.
function saveHash() {
  const s = btoa(unescape(encodeURIComponent(JSON.stringify(currentState()))));
  history.replaceState(null, "", `#${s}`);
}

function applyState(state) {
  $("st").checked = !!state.st;
  $("souv").checked = state.sv !== 0;
  if (state.d) $("div").value = state.d;
  if (state.dp) $("divps").value = state.dp;
  if (state.b) $("buy").value = state.b;
  if (state.s) $("sell").value = state.s;
  rows = stateRows(state);
}

function loadHash() {
  if (!location.hash || location.hash === "#ps-import" || location.hash === "#inv-import") return;
  try {
    applyState(JSON.parse(decodeURIComponent(escape(atob(location.hash.slice(1))))));
  } catch {
    // Trasig länk – börja tomt.
  }
}

// ---- Sparade trade-ups (i den här webbläsaren) ----
const SAVED_KEY = "tu-saved";

function loadSaved() {
  try {
    const list = JSON.parse(localStorage.getItem(SAVED_KEY));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function storeSaved(list) {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(list));
  } catch {
    alert("Kunde inte spara – webbläsaren tillåter inte lagring (privat läge?).");
  }
  renderSaved();
}

function snapshot(e) {
  return { cost: e.cost, ev: e.ev, profit: e.profit, chance: e.chanceProfit };
}

// Förslag på namn: "7× Galil AR | Sky Mandala + 3× MP9 | Bee-Tron".
function defaultName() {
  const counts = new Map();
  for (const r of rows) if (r.name) counts.set(r.name, (counts.get(r.name) || 0) + 1);
  return [...counts].map(([n, c]) => `${c}× ${n}`).join(" + ");
}

function saveCurrent(e) {
  const name = prompt("Namn på trade-upen:", defaultName());
  if (name === null) return;
  const list = loadSaved();
  list.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: name.trim() || defaultName(),
    savedAt: new Date().toISOString(),
    state: currentState(),
    then: snapshot(e),
  });
  storeSaved(list);
}

function renderSaved() {
  const body = $("savedBody");
  if (!body) return;
  const list = loadSaved();
  body.replaceChildren();
  if (!list.length) {
    body.innerHTML = '<p class="small">Inga sparade än. Räkna fram en trade-up och tryck på 💾 Spara trade-up.</p>';
    return;
  }
  const wrap = document.createElement("div");
  wrap.className = "tablewrap";
  const t = document.createElement("table");
  t.innerHTML = "<thead><tr><th>Trade-up</th><th>Kostnad då → nu</th><th>EV då → nu</th>"
    + "<th>Vinst då → nu</th><th>Ändring</th><th>Chans nu</th><th></th></tr></thead>";
  const tb = document.createElement("tbody");
  for (const item of list) {
    const now = evalState(item.state).e;
    const tr = document.createElement("tr");
    const first = cell(tr, item.name);
    first.className = "saved-name";
    const sub = document.createElement("div");
    sub.className = "small";
    sub.textContent = `Sparad ${new Date(item.savedAt).toLocaleString("sv-SE")}`;
    first.append(sub);
    const arrow = (a, b, fmt) => (b == null ? `${fmt(a)} → –` : `${fmt(a)} → ${fmt(b)}`);
    cell(tr, arrow(item.then.cost, now?.cost, usd));
    cell(tr, arrow(item.then.ev, now?.ev, usd));
    cell(tr, arrow(item.then.profit, now?.profit, signedUsd), now ? (now.profit >= 0 ? "good" : "bad") : "");
    const delta = now ? now.profit - item.then.profit : null;
    cell(tr, delta == null ? "kan inte räknas" : signedUsd(delta),
      delta == null ? "warn" : delta > 0.005 ? "good" : delta < -0.005 ? "bad" : "");
    cell(tr, now ? pct(now.chanceProfit) : "–");
    const actions = document.createElement("td");
    actions.className = "saved-actions";
    const btn = (label, title, fn) => {
      const b = document.createElement("button");
      b.textContent = label;
      b.title = title;
      b.addEventListener("click", fn);
      actions.append(b);
    };
    btn("Öppna", "Ladda in den här trade-upen i kalkylatorn", () => {
      applyState(item.state);
      buildInputs();
      updateDatalist();
      refreshAll();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    btn("↻", "Spara om med dagens värden som ny jämförelsepunkt", () => {
      if (!now) return;
      storeSaved(loadSaved().map((x) => (x.id === item.id
        ? { ...x, savedAt: new Date().toISOString(), then: snapshot(now) } : x)));
    });
    btn("×", "Ta bort", () => {
      if (confirm(`Ta bort "${item.name}"?`)) storeSaved(loadSaved().filter((x) => x.id !== item.id));
    });
    tr.append(actions);
    tb.append(tr);
  }
  t.append(tb);
  wrap.append(t);
  body.append(wrap);
}

function savePirateswap(next) {
  ps = next;
  try {
    localStorage.setItem(PS_KEY, JSON.stringify(ps));
  } catch {
    // Privat läge e.d. – priserna gäller då bara tills sidan laddas om.
  }
  showPirateswapStatus();
  showCs2capStatus();
  refreshAll();
}

// Nya priser ersätter gamla för samma skin; övriga ligger kvar.
function mergePirateswap(clean) {
  savePirateswap({ updated: clean.updated, prices: { ...ps.prices, ...clean.prices } });
}

function showPirateswapStatus() {
  const n = Object.keys(ps.prices).length;
  const el = $("psStatus");
  if (!n) {
    el.textContent = "Inga Pirateswap-priser inlästa än.";
    el.className = "small";
    return;
  }
  const when = new Date(ps.updated);
  const hours = (Date.now() - when.getTime()) / 36e5;
  el.textContent = `${n} Pirateswap-priser, hämtade ${when.toLocaleString("sv-SE")}`
    + (hours > 24 ? ` – över ${Math.floor(hours / 24)} dygn gamla, hämta nya.` : "");
  el.className = hours > 24 ? "warn" : "small";
}

function psFactor() {
  return Number($("psfactor").value) || 1.36;
}

function store(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* privat läge – gäller bara tills sidan laddas om */ }
}

function showCs2capStatus() {
  if (!cs2cap) return;
  const n = Object.keys(cs2cap.prices).length;
  $("csStatus").textContent = `${n} Pirateswap-priser från CS2Cap, uppdaterade `
    + `${new Date(cs2cap.updated).toLocaleString("sv-SE")} (kontantpris × faktor = bytesvärde).`;
  const m = measureFactor(ps.prices, cs2cap.prices);
  $("csMeasured").textContent = m
    ? `Uppmätt mot dina fångade bytespriser: × ${m.factor.toFixed(2)} (${m.count} skins)`
    : "Fånga några skins med bokmärket så kan faktorn mätas upp.";
  $("csUseMeasured").hidden = !m;
  $("csUseMeasured").onclick = () => {
    $("psfactor").value = m.factor.toFixed(2);
    store(CS_FACTOR_KEY, $("psfactor").value);
    refreshAll();
  };
}

async function unlockCs2cap(blob, password) {
  try {
    const data = await decryptBlob(blob, password);
    cs2cap = { updated: data.updated, prices: data.prices || {} };
    store(CS_PASS_KEY, password);
    $("csPassRow").hidden = true;
    $("csLock").hidden = false;
    showCs2capStatus();
    refreshAll();
    return true;
  } catch {
    $("csStatus").textContent = "Fel lösenord – försök igen.";
    return false;
  }
}

// Krypterade Pirateswap-priser (ps-cs2cap.json). Finns inte filen syns inget.
async function setupCs2cap() {
  let blob;
  try {
    const res = await fetch("ps-cs2cap.json", { cache: "no-cache" });
    if (!res.ok) return;
    blob = await res.json();
  } catch {
    return;
  }
  $("csBox").hidden = false;
  try {
    const f = localStorage.getItem(CS_FACTOR_KEY);
    if (f) $("psfactor").value = f;
  } catch { /* ingen lagring */ }
  $("psfactor").addEventListener("input", () => {
    store(CS_FACTOR_KEY, $("psfactor").value);
    refreshAll();
  });
  $("csStatus").textContent = "Krypterade Pirateswap-priser finns. Ange lösenordet för att använda dem.";
  $("csUnlock").addEventListener("click", () => unlockCs2cap(blob, $("csPass").value));
  $("csPass").addEventListener("keydown", (e) => { if (e.key === "Enter") unlockCs2cap(blob, $("csPass").value); });
  $("csLock").addEventListener("click", () => {
    store(CS_PASS_KEY, null);
    cs2cap = null;
    $("csPassRow").hidden = false;
    $("csLock").hidden = true;
    $("csStatus").textContent = "Lösenordet är glömt på den här enheten.";
    refreshAll();
  });
  let saved = null;
  try { saved = localStorage.getItem(CS_PASS_KEY); } catch { /* ingen lagring */ }
  if (saved) await unlockCs2cap(blob, saved);
}

function setupPirateswap() {
  const calcUrl = `${location.origin}${location.pathname}`;
  $("psLink").href = buildBookmarklet(skins, calcUrl);
  $("psVersion").textContent = `v${BOOKMARKLET_VERSION}`;
  $("psLink").addEventListener("click", (e) => {
    e.preventDefault();
    alert("Dra länken till bokmärkesfältet i stället för att klicka. "
      + "Öppna sedan pirateswap.com och klicka på bokmärket där.");
  });
  showPirateswapStatus();

  // Priser från bokmärket på pirateswap.com.
  window.addEventListener("message", (e) => {
    if (!isPirateswapOrigin(e.origin)) return;
    const clean = sanitizePirateswap(e.data);
    if (!clean) return;
    mergePirateswap(clean);
    e.source?.postMessage({ type: "tradeup-imported", count: Object.keys(ps.prices).length }, e.origin);
  });
  // Öppnades sidan av bokmärket? Säg till att vi är redo att ta emot.
  if (window.opener) {
    try { window.opener.postMessage({ type: "tradeup-ready" }, "*"); } catch { /* stängt fönster */ }
  }

  $("psImport").addEventListener("click", () => {
    let data;
    try {
      data = JSON.parse($("psPaste").value);
    } catch {
      alert("Texten är inte giltig – kopiera igen från bokmärkets ruta.");
      return;
    }
    const clean = sanitizePirateswap(data);
    if (!clean) {
      alert("Hittade inga Pirateswap-priser i texten.");
      return;
    }
    $("psPaste").value = "";
    mergePirateswap(clean);
  });
  $("psClear").addEventListener("click", () => savePirateswap({ updated: null, prices: {} }));
}

// ---- Hitta trade-ups (sökmotorn i finder.js) ----
function runFinder() {
  const num = (id, fallback) => {
    const v = Number($(id).value);
    return $(id).value === "" || Number.isNaN(v) ? fallback : v;
  };
  const st = stattrak();
  const buy = $("buy").value;
  const sell = $("sell").value;
  const souv = allowSouvenir();
  const div = divisors();
  const col = $("fTarget").value;
  const started = performance.now();
  const { results, tested } = findTradeUps({
    skins,
    rarity: Number($("fRarity").value),
    stattrak: st,
    floats: { target: num("fFloatT", 0.15), filler: num("fFloatF", 0.3) },
    floatMode: $("fFloatMode").value,
    buyPrice: (s, wear) => buyFor(s, wear, st, buy, souv)?.price ?? null,
    sellValue: (o, wear) => pickSell(sitePrices(marketName(o, wear, st)), div, sell)?.value ?? null,
    maxInputPrice: num("fMaxIn", Infinity),
    maxCost: num("fMaxCost", Infinity),
    minChance: num("fMinChance", 0) / 100,
    targetCollections: col ? [col] : null,
    groupBy: $("fGroup").value,
    limit: 25,
  });
  const ms = Math.round(performance.now() - started);
  renderFinder(results, tested, ms, st);
}

function renderFinder(results, tested, ms, st) {
  const body = $("finderBody");
  body.replaceChildren();
  const info = document.createElement("p");
  info.className = "small";
  info.textContent = `${st ? "StatTrak™-läge" : "Normalläge (ej StatTrak)"} · `
    + `Provade ${tested.toLocaleString("sv-SE")} kombinationer på ${ms} ms. `
    + (results.length ? `Visar de ${results.length} bästa efter ROI.` : "Inga trade-ups klarade ramarna – lätta på dem.");
  body.append(info);
  if (!results.length) return;
  const wrap = document.createElement("div");
  wrap.className = "tablewrap";
  const t = document.createElement("table");
  t.innerHTML = "<thead><tr><th>Inputs</th><th>Kostnad</th><th>EV</th><th>ROI</th>"
    + "<th>Chans till vinst</th><th>Sämsta / bästa</th><th></th></tr></thead>";
  const tb = document.createElement("tbody");
  for (const r of results) {
    const tr = document.createElement("tr");
    const first = document.createElement("td");
    first.className = "saved-name";
    const byCollection = $("fGroup").value === "collections";
    if (byCollection) {
      // Rubrik: "Gallery ×4 + Dreams & Nightmares ×6"; skinsen står under i liten text.
      const h = document.createElement("div");
      h.className = "finder-head";
      h.textContent = collectionCounts(r).map(([c, n]) => `${shortCollection(c)} ×${n}`).join(" + ");
      first.append(h);
    }
    for (const i of r.inputs) {
      const d = document.createElement("div");
      d.style.color = RARITY_COLORS[i.skin.rarity];
      if (byCollection) d.className = "small";
      d.textContent = `${i.count}× ${st ? "StatTrak™ " : ""}${i.skin.name} · ${WEAR_SHORT[wearOf(i.float)]}`
        + ` @ ${i.float} (omv. ${i.adjusted.toFixed(2)})`;
      const sub = document.createElement("span");
      sub.className = "small";
      sub.textContent = byCollection ? ` · ${usd(i.price)}`
        : ` · ${shortCollection(i.skin.collection)} · ${usd(i.price)}`;
      d.append(sub);
      first.append(d);
    }
    tr.append(first);
    cell(tr, usd(r.cost));
    cell(tr, usd(r.ev));
    cell(tr, `${r.roi >= 0 ? "+" : "−"}${pct(Math.abs(r.roi))}`, r.roi >= 0 ? "good" : "bad");
    cell(tr, pct(r.chance));
    cell(tr, `${usd(r.worst)} / ${usd(r.best)}`);
    const act = document.createElement("td");
    const open = document.createElement("button");
    open.textContent = "Öppna";
    open.title = "Lägg in den här trade-upen i kalkylatorn";
    open.addEventListener("click", () => {
      rows = r.inputs.flatMap((i) => Array.from({ length: i.count },
        () => ({ name: i.skin.name, float: String(i.float), price: null })));
      buildInputs();
      updateDatalist();
      refreshAll();
      $("inputsPanel").scrollIntoView({ behavior: "smooth" });
    });
    act.append(open);
    tr.append(act);
    tb.append(tr);
  }
  t.append(tb);
  wrap.append(t);
  body.append(wrap);
}

// Target-collection: i StatTrak-läge bara collections som finns i StatTrak.
function fillFinderTargets() {
  const st = stattrak();
  const keep = $("fTarget").value;
  const cols = [...new Set(skins.filter((s) => !st || s.stattrak).map((s) => s.collection))].sort();
  $("fTarget").replaceChildren(new Option(st ? "Alla StatTrak-collections" : "Alla collections", ""),
    ...cols.map((c) => new Option(shortCollection(c), c)));
  $("fTarget").value = cols.includes(keep) ? keep : "";
}

function setupFinder() {
  $("fRarity").replaceChildren(...RARITIES.slice(0, -1).map((r, i) => {
    const o = new Option(r, String(i));
    o.style.color = RARITY_COLORS[i];
    return o;
  }));
  $("fRarity").value = "2";
  fillFinderTargets();
  $("fRun").addEventListener("click", () => {
    $("fRun").disabled = true;
    $("finderBody").innerHTML = '<p class="small">Söker…</p>';
    // Låt sidan rita "Söker…" innan räknandet börjar.
    setTimeout(() => {
      try { runFinder(); } finally { $("fRun").disabled = false; }
    }, 20);
  });
}

// ---- Mitt inventory (från Steam-bokmärket, sparas i webbläsaren) ----
function loadInventory() {
  try {
    return JSON.parse(localStorage.getItem(INV_KEY));
  } catch {
    return null;
  }
}

function saveInventory(inv) {
  try {
    if (inv) localStorage.setItem(INV_KEY, JSON.stringify(inv));
    else localStorage.removeItem(INV_KEY);
  } catch {
    alert("Kunde inte spara inventoryt – webbläsaren tillåter inte lagring (privat läge?).");
  }
  renderInventory();
}

function rarityChip(r, text) {
  const s = document.createElement("span");
  s.className = "chip";
  s.style.color = RARITY_COLORS[r];
  s.style.borderColor = RARITY_COLORS[r];
  s.textContent = text;
  return s;
}

function renderInventory() {
  const inv = loadInventory();
  const body = $("invBody");
  body.replaceChildren();
  if (!inv || !Object.keys(inv.items || {}).length) {
    $("invStatus").textContent = "Inget inventory inläst än.";
    return;
  }
  const total = Object.values(inv.items).reduce((a, it) => a + it.n, 0);
  $("invStatus").textContent = `${total} vapenskins, hämtade ${new Date(inv.updated).toLocaleString("sv-SE")}`;
  const sum = summarizeInventory(inv.items);

  // Per rarity: hur många fulla trade-ups det räcker till.
  const wrap = document.createElement("div");
  wrap.className = "tablewrap";
  const t = document.createElement("table");
  t.innerHTML = "<thead><tr><th>Rarity</th><th>Antal</th><th>Fulla trade-ups</th><th>Rest</th>"
    + "<th>Saknas till nästa</th><th>StatTrak</th><th>ST trade-ups</th><th>ST saknas</th></tr></thead>";
  const tb = document.createElement("tbody");
  sum.byRarity.normal.forEach((n, r) => {
    const s = sum.byRarity.stattrak[r];
    const tr = document.createElement("tr");
    const first = cell(tr, RARITIES[r]);
    first.style.color = RARITY_COLORS[r];
    cell(tr, String(n.count));
    cell(tr, String(n.full), n.full ? "good" : "");
    cell(tr, String(n.rest));
    cell(tr, n.missing ? String(n.missing) : "–", n.missing ? "warn" : "");
    cell(tr, String(s.count));
    cell(tr, String(s.full), s.full ? "good" : "");
    cell(tr, s.missing ? String(s.missing) : "–");
    tb.append(tr);
  });
  t.append(tb);
  wrap.append(t);
  body.append(wrap);
  const note = document.createElement("p");
  note.className = "small";
  note.textContent = "Normal och souvenir räknas ihop (souvenir får vara input). StatTrak kan bara kombineras "
    + "med StatTrak. Trade-ups kan blanda collections, så siffrorna ovan gäller per rarity totalt.";
  body.append(note);

  // Per collection, med skinlistan i en utfällbar rad.
  const h = document.createElement("h3");
  h.textContent = "Per collection";
  body.append(h);
  const known = new Set(skins.map((s) => s.collection));
  for (const [col, c] of sum.byCollection) {
    const d = document.createElement("details");
    d.className = "inv-col";
    const s = document.createElement("summary");
    const name = document.createElement("span");
    name.className = "inv-name";
    name.textContent = shortCollection(col) + (known.has(col) ? "" : " (ej i kalkylatorn)");
    if (!known.has(col)) name.style.color = "var(--muted)";
    s.append(name);
    RARITIES.forEach((_, r) => {
      const n = c.normal[r];
      const st = c.stattrak[r];
      const text = [n ? String(n) : "", st ? `${st} ST` : ""].filter(Boolean).join(" + ");
      if (text) s.append(rarityChip(r, text));
    });
    d.append(s);
    const ul = document.createElement("ul");
    for (const sk of c.skins) {
      const li = document.createElement("li");
      li.style.color = RARITY_COLORS[sk.rarity];
      const locked = sk.count - sk.tradable;
      li.textContent = `${sk.count}× ${sk.name}${locked ? ` (${locked} låsta)` : ""}`;
      ul.append(li);
    }
    d.append(ul);
    body.append(d);
  }
}

function setupInventory() {
  const calcUrl = `${location.origin}${location.pathname}`;
  $("invLink").href = buildSteamBookmarklet(calcUrl);
  $("invVersion").textContent = `v${STEAM_BOOKMARKLET_VERSION}`;
  $("invLink").addEventListener("click", (e) => {
    e.preventDefault();
    alert("Dra länken till bokmärkesfältet i stället för att klicka. "
      + "Öppna sedan ditt inventory på steamcommunity.com och klicka på bokmärket där.");
  });
  window.addEventListener("message", (e) => {
    if (!isSteamOrigin(e.origin)) return;
    const clean = sanitizeInventory(e.data);
    if (!clean) return;
    saveInventory(clean);
    e.source?.postMessage({ type: "tradeup-inventory-imported", count: Object.keys(clean.items).length }, e.origin);
  });
  $("invClear").addEventListener("click", () => {
    if (confirm("Rensa inventoryt från kalkylatorn?")) saveInventory(null);
  });
  renderInventory();
}

async function init() {
  try {
    const res = await fetch("data.json", { cache: "no-cache" });
    const data = await res.json();
    skins = data.skins;
    byName = new Map(skins.map((s) => [s.name, s]));
    prices = data.prices || {};
    const when = new Date(data.updated);
    $("status").textContent = Number.isNaN(when.getTime())
      ? `${Object.keys(prices).length} priser`
      : `Priser från tradeit.gg, uppdaterade ${when.toLocaleString("sv-SE")} · ${Object.keys(prices).length} priser`;
  } catch (err) {
    $("status").textContent = `Kunde inte ladda data.json (${err}).`;
    return;
  }
  buildFilters();
  loadHash();
  buildInputs();
  updateDatalist();
  recalc();

  $("st").addEventListener("change", () => {
    $("fSt").checked = $("st").checked; // StatTrak-rutan i "Hitta trade-ups" följer med
    fillFinderTargets();
    updateDatalist();
    refreshAll();
  });
  $("fSt").checked = $("st").checked;
  $("fSt").addEventListener("change", () => {
    $("st").checked = $("fSt").checked;
    $("st").dispatchEvent(new Event("change"));
  });
  $("souv").addEventListener("change", refreshAll);
  setupInventory();
  $("div").addEventListener("input", recalc);
  $("divps").addEventListener("input", recalc);
  $("buy").addEventListener("change", refreshAll);
  $("sell").addEventListener("change", recalc);
  setupPirateswap();
  setupCs2cap();
  setupFinder();
  $("copy1").addEventListener("click", () => {
    rows = rows.map(() => ({ ...rows[0] }));
    buildInputs();
    recalc();
  });
  $("clear").addEventListener("click", () => {
    rows = rows.map(() => ({ name: "", float: "", price: null }));
    buildInputs();
    updateDatalist();
    recalc();
  });
}

init();
