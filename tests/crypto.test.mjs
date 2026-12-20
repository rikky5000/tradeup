import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decryptBlob, measureFactor } from "../site/crypto.js";

// Krypterad av scripts/fetch_cs2cap.py med testlösenordet "test-lösen" (påhittat pris).
const blob = JSON.parse(readFileSync(new URL("./fixtures/ps-cs2cap.test.json", import.meta.url)));

test("Python-krypterad fil går att dekryptera i JavaScript", async () => {
  const data = await decryptBlob(blob, "test-lösen");
  assert.equal(data.prices["M4A1-S | Rose Hex (Field-Tested)"], 0.14);
});

test("fel lösenord ger fel", async () => {
  await assert.rejects(() => decryptBlob(blob, "fel"));
});

test("faktor mäts som median av bytespris / kontantpris", () => {
  const trade = { a: 1.37, b: 1.35, c: 1.4, d: 1.36, e: 3.0, x: 9 };
  const cash = { a: 1, b: 1, c: 1, d: 1, e: 1 };
  assert.deepEqual(measureFactor(trade, cash), { factor: 1.37, count: 5 });
  assert.equal(measureFactor({ a: 1 }, { a: 1 }), null); // för få
});
