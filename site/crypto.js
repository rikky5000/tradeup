// Dekrypterar filer som scripts/fetch_cs2cap.py har krypterat
// (AES-256-GCM, nyckel via PBKDF2-SHA256). Fungerar i webbläsaren och i node.

const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Returnerar det dekrypterade innehållet, eller kastar fel vid fel lösenord. */
export async function decryptBlob(blob, password) {
  const subtle = globalThis.crypto.subtle;
  const base = await subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  const key = await subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: b64(blob.salt), iterations: blob.iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const plain = await subtle.decrypt({ name: "AES-GCM", iv: b64(blob.iv) }, key, b64(blob.ct));
  return JSON.parse(new TextDecoder().decode(plain));
}

/**
 * Räknar fram en faktor kontantpris → bytesvärde ur skins som finns både bland
 * fångade bytespriser (bokmärket) och CS2Caps kontantpriser. Median, för att
 * enstaka udda priser inte ska dra iväg. Kräver minst minCount skins.
 */
export function measureFactor(tradePrices, cashPrices, minCount = 5) {
  const ratios = [];
  for (const [name, trade] of Object.entries(tradePrices)) {
    const cash = cashPrices[name];
    if (cash > 0 && trade > 0) ratios.push(trade / cash);
  }
  if (ratios.length < minCount) return null;
  ratios.sort((a, b) => a - b);
  const mid = Math.floor(ratios.length / 2);
  const median = ratios.length % 2 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2;
  return { factor: median, count: ratios.length };
}
